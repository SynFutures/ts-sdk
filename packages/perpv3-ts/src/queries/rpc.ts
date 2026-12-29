import { buildDepthLevels } from '../utils/depth';
import type { Address } from 'viem';
import { parseAbi, zeroAddress } from 'viem';
import { getABI } from '../abis';
import type { IFuturesOrderBook, IFuturesOrderBookAllSteps, OrderDataFromApi } from '../apis/interfaces';
import { alphaWadToTickDelta, ratioToWad } from '../math';
import { MAX_UINT_64, RATIO_BASE, WAD } from '../constants';
import {
    Order,
    PairSnapshot,
    Position,
    Range,
    type LiquidityDetails,
    type MinimalPearl,
    type OnchainContext,
    type Portfolio,
    type PriceData,
    type Quotation,
    type QuoteState,
    type SettingWithStability,
} from '../types';
import type { ReadOptions, RpcConfig, SnapshotReadOptions } from './config';
import { createObservedSnapshot } from '../types/snapshot';

const BASE_MAINNET_LEGACY_GATE = '0x208b443983d8bcc8578e9d86db23fba547071270';
const QUERY_SETTING_ABI = parseAbi(['function querySetting(uint256[]) view returns (uint256[])']);

function rpcClient({ publicClient, chainId }: RpcConfig) {
    if (publicClient.chain && publicClient.chain.id !== chainId) {
        throw new Error(`RPC client chain ${publicClient.chain.id} does not match configured chain ${chainId}`);
    }
    return publicClient;
}

function currentObserverAbi(config: RpcConfig) {
    if (config.observer.version !== 'current') throw new Error('This query requires a current Observer deployment');
    return getABI('current', 'Observer');
}

export type { OnchainContext, PairSnapshot } from '../types';

/**
 * Fetches OnchainContext from Observer contract (1:1 mapping with contract OnchainContext struct)
 * All fields are returned as required by the contract, even if empty/default values
 */
export async function fetchOnchainContext(
    instrumentAddress: Address,
    expiry: number,
    config: RpcConfig,
    traderAddress?: Address,
    signedSize?: bigint,
    options?: SnapshotReadOptions
): Promise<PairSnapshot> {
    const { blockNumber, blockTag } = options ?? {};
    const client = rpcClient(config);
    const observer = { address: config.observer.address, abi: currentObserverAbi(config) } as const;
    const contextCall = {
        ...observer,
        functionName: 'fetchOnChainContext',
        args: [instrumentAddress, expiry, traderAddress ?? zeroAddress, signedSize ?? 0n],
    } as const;
    const ticks = [...new Set(options?.pearlTicks)];
    const pearlCall = { ...observer, functionName: 'getPearls', args: [instrumentAddress, expiry, ticks] } as const;
    let pearls: readonly { nonce: number }[] | undefined;

    let ctx: OnchainContext;
    let setting: SettingWithStability;
    if (blockTag === 'pending' && config.chainId === 8453 && typeof client.multicall === 'function') {
        const multicallAddress = client.chain?.contracts?.multicall3?.address;
        const request = {
            ...(multicallAddress ? { multicallAddress } : { deployless: true }),
            allowFailure: true,
            batchSize: 0,
            blockTag,
        } as const;
        const baseCalls = [
            contextCall,
            {
                address: instrumentAddress,
                abi: QUERY_SETTING_ABI,
                functionName: 'querySetting',
                args: [[5n]],
            },
        ] as const;
        const [contextResult, settingResult, pearlResult] = ticks.length
            ? await client.multicall({ ...request, contracts: [...baseCalls, pearlCall] })
            : await client.multicall({ ...request, contracts: baseCalls });
        if (pearlResult) {
            if (pearlResult.status === 'failure') throw pearlResult.error;
            pearls = pearlResult.result;
        }
        if (contextResult.status === 'failure') {
            throw contextResult.error;
        }
        ctx = contextResult.result as OnchainContext;
        setting = ctx.setting;
        if (setting.param.stabilityFeeRatioParam === undefined) {
            if (settingResult.status === 'failure') {
                throw settingResult.error;
            }
            const [slot5] = settingResult.result;
            if (slot5 === undefined) throw new Error('Base querySetting returned no QuoteParam word at offset 5');
            setting = {
                ...setting,
                param: { ...setting.param, stabilityFeeRatioParam: (slot5 >> 160n) & MAX_UINT_64 },
            };
        }
    } else {
        if (ticks.length) {
            const [rawContext, currentPearls] = await client.multicall({
                contracts: [contextCall, pearlCall],
                allowFailure: false,
                batchSize: 0,
                deployless: !client.chain?.contracts?.multicall3,
                blockNumber,
                blockTag,
            });
            ctx = rawContext as OnchainContext;
            pearls = currentPearls;
        } else {
            ctx = (await client.readContract({ ...contextCall, blockNumber, blockTag })) as OnchainContext;
        }
        setting = ctx.setting;
        if (
            setting.param.stabilityFeeRatioParam === undefined &&
            (config.chainId === 8453 || setting.gate.toLowerCase() === BASE_MAINNET_LEGACY_GATE)
        ) {
            // Base packs the uint64 rate parameters into bits 160..223 of QuoteParam at offset 5.
            const snapshotBlock =
                blockTag === 'pending'
                    ? undefined
                    : (blockNumber ?? (ctx.blockInfo.height > 0 ? BigInt(ctx.blockInfo.height) : undefined));
            const [slot5] = await client.readContract({
                address: instrumentAddress,
                abi: QUERY_SETTING_ABI,
                functionName: 'querySetting',
                args: [[5n]],
                ...(snapshotBlock !== undefined ? { blockNumber: snapshotBlock } : { blockTag }),
            });
            if (slot5 === undefined) throw new Error('Base querySetting returned no QuoteParam word at offset 5');
            setting = {
                ...setting,
                param: { ...setting.param, stabilityFeeRatioParam: (slot5 >> 160n) & MAX_UINT_64 },
            };
        }
    }

    // Normalize portfolio arrays
    const includePortfolio = traderAddress !== undefined && traderAddress !== zeroAddress;
    const rawPortfolio = ctx.portfolio!;
    const rids = Array.from(rawPortfolio.rids ?? [], Number);
    const oids = Array.from(rawPortfolio.oids ?? [], Number);
    const portfolio: Portfolio = includePortfolio
        ? {
              oids,
              rids,
              position: rawPortfolio.position
                  ? new Position(
                        rawPortfolio.position.balance,
                        rawPortfolio.position.size,
                        rawPortfolio.position.entryNotional,
                        rawPortfolio.position.entrySocialLossIndex,
                        rawPortfolio.position.entryFundingIndex
                    )
                  : Position.empty(),
              orders: Array.from(rawPortfolio.orders ?? []).map((order, index) => {
                  const oid = oids[index];
                  if (oid === undefined) {
                      throw new Error('Order oid is missing');
                  }
                  const { tick, nonce } = Order.unpackKey(oid);
                  return new Order(order.balance, order.size, tick, nonce);
              }),
              ranges: Array.from(rawPortfolio.ranges ?? []).map((range, index) => {
                  const rid = rids[index];
                  if (rid === undefined) {
                      throw new Error('Range rid is missing');
                  }
                  const { tickLower, tickUpper } = Range.unpackKey(rid);
                  return new Range(
                      range.liquidity,
                      range.entryFeeIndex,
                      range.balance,
                      range.sqrtEntryPX96,
                      tickLower,
                      tickUpper
                  );
              }),
              ordersTaken: Array.from(rawPortfolio.ordersTaken ?? [], BigInt),
          }
        : PairSnapshot.emptyPortfolio();

    // Normalize quoteState
    const rawQuoteState = ctx.quoteState!;
    const quoteState: QuoteState = {
        quote: rawQuoteState.quote,
        decimals: Number(rawQuoteState.decimals),
        symbol: String(rawQuoteState.symbol),
        threshold: rawQuoteState.threshold,
        reserve: rawQuoteState.reserve,
        balance: rawQuoteState.balance,
        allowance: rawQuoteState.allowance,
        fundFlow: {
            totalIn: rawQuoteState.fundFlow.totalIn,
            totalOut: rawQuoteState.fundFlow.totalOut,
        },
        pending: {
            timestamp: Number(rawQuoteState.pending.timestamp),
            native: Boolean(rawQuoteState.pending.native),
            amount: rawQuoteState.pending.amount,
            exemption: rawQuoteState.pending.exemption,
        },
    };

    // Normalize priceData
    const priceData: PriceData = {
        instrument: ctx.priceData.instrument,
        expiry: Number(ctx.priceData.expiry),
        markPrice: ctx.priceData.markPrice,
        spotPrice: ctx.priceData.spotPrice,
        benchmarkPrice: ctx.priceData.benchmarkPrice,
        feeder0: ctx.priceData.feeder0,
        feeder1: ctx.priceData.feeder1,
        feeder0UpdatedAt: ctx.priceData.feeder0UpdatedAt,
        feeder1UpdatedAt: ctx.priceData.feeder1UpdatedAt,
    };

    if (pearls && pearls.length !== ticks.length) throw new Error('Observer returned an unexpected number of pearls');
    const pearlNonces = pearls && new Map(pearls.map((pearl, i) => [ticks[i], pearl.nonce]));
    return createObservedSnapshot(
        {
            chainId: config.chainId,
            setting,
            condition: ctx.condition,
            amm: ctx.amm,
            priceData,
            spacing: ctx.spacing,
            blockInfo: ctx.blockInfo,
            portfolio,
            quotation: signedSize !== undefined ? ctx.quotation : undefined,
            quoteState: includePortfolio ? quoteState : null,
            isPendingBlock: blockTag === 'pending',
        },
        pearlNonces
    );
}

export async function inquireByTick(
    instrumentAddress: Address,
    expiry: number,
    tick: number,
    config: RpcConfig,
    options?: ReadOptions
): Promise<{ size: bigint; quotation: Quotation }> {
    const { blockNumber, blockTag } = options ?? {};
    const [size, quotation] = await rpcClient(config).readContract({
        address: config.observer.address,
        abi: currentObserverAbi(config),
        functionName: 'inquireByTick',
        args: [instrumentAddress, expiry, tick],
        blockNumber,
        blockTag,
    });
    return {
        size,
        quotation,
    };
}

export async function inquireByBaseSize(
    instrumentAddress: Address,
    expiry: number,
    signedSize: bigint,
    config: RpcConfig,
    options?: ReadOptions
): Promise<Quotation> {
    const { blockNumber, blockTag } = options ?? {};
    const [quotation] = (await rpcClient(config).readContract({
        address: config.observer.address,
        abi: currentObserverAbi(config),
        functionName: 'inquireByBase',
        args: [instrumentAddress, expiry, signedSize],
        blockNumber,
        blockTag,
    })) as [Quotation, { timestamp: number; height: number }];

    return quotation;
}

export async function fetchLiquidityDetails(
    instrumentAddress: Address,
    expiry: number,
    tickDelta: number,
    config: RpcConfig,
    options?: ReadOptions
): Promise<LiquidityDetails> {
    const { blockNumber, blockTag } = options ?? {};

    const [rawAmm, rawTids, rawPearls, rawBlockInfo] = (await rpcClient(config).readContract({
        address: config.observer.address,
        abi: getABI(config.observer, 'Observer'),
        functionName: 'liquidityDetails',
        args: [instrumentAddress, expiry, tickDelta],
        blockNumber,
        blockTag,
    })) as [
        { sqrtPX96: bigint; tick: number; liquidity: bigint },
        readonly number[],
        readonly { liquidityNet: bigint; left: bigint }[],
        { timestamp: number; height: number },
    ];

    const tids = rawTids.map((tid) => Number(tid));
    const pearls: MinimalPearl[] = rawPearls.map((pearl) => ({
        liquidityNet: pearl.liquidityNet,
        left: pearl.left,
    }));

    const tick2Pearl = new Map<number, MinimalPearl>();
    tids.forEach((tick, index) => {
        const pearl = pearls[index];
        if (pearl) {
            tick2Pearl.set(tick, pearl);
        }
    });

    return {
        amm: {
            sqrtPX96: rawAmm.sqrtPX96,
            tick: Number(rawAmm.tick),
            liquidity: rawAmm.liquidity,
        },
        tids,
        pearls,
        tick2Pearl,
        blockInfo: {
            timestamp: Number(rawBlockInfo.timestamp),
            height: Number(rawBlockInfo.height),
        },
    };
}

export interface FetchOrderBookOptions extends ReadOptions {
    length?: number;
}

export async function fetchOrderBookFromObserver(
    instrumentAddress: Address,
    expiry: number,
    config: RpcConfig,
    options?: FetchOrderBookOptions
): Promise<IFuturesOrderBookAllSteps | null> {
    const { length = 10, ...readOptions } = options ?? {};
    if (readOptions.blockTag === 'pending') throw new Error('A pending order book cannot be pinned to a mined block');
    const context = await fetchOnchainContext(instrumentAddress, expiry, config, undefined, undefined, readOptions);
    const pinned = { blockNumber: readOptions.blockNumber ?? BigInt(context.blockInfo.height) };
    const imr = context.instrumentSetting.initialMarginRatio;
    const ratios = getImrStepRatios(imr);

    const ratioConfigs = ratios.map((ratio) => {
        const { tickDelta, size } = calcTickDeltaAndSize(ratio);
        return { ratio, tickDelta, size };
    });

    const liquidityDetailsList = await Promise.all(
        ratioConfigs.map(({ tickDelta }) =>
            tickDelta > 0
                ? fetchLiquidityDetails(instrumentAddress, expiry, tickDelta, config, pinned)
                : Promise.resolve(null)
        )
    );

    const orderBook: IFuturesOrderBookAllSteps = {};
    ratioConfigs.forEach(({ ratio, tickDelta, size }, index) => {
        const details = liquidityDetailsList[index];
        if (!details || size <= 0 || tickDelta <= 0) {
            return;
        }
        const orderbookForRatio = calcOrderBookFromLiquidityDetails(details, size, tickDelta, length);
        orderBook[ratio.toString()] = {
            asks: sortByTickAsc(orderbookForRatio.asks),
            bids: sortByTickDesc(orderbookForRatio.bids),
        };
    });

    return Object.keys(orderBook).length > 0 ? orderBook : null;
}

function sortByTickAsc(side: OrderDataFromApi[]): OrderDataFromApi[] {
    return [...side].sort((a, b) => a.tick - b.tick);
}

function sortByTickDesc(side: OrderDataFromApi[]): OrderDataFromApi[] {
    return [...side].sort((a, b) => b.tick - a.tick);
}

// ============================================================================
// Order Book Calculation Functions
// ============================================================================

const DEFAULT_ORDERBOOK_LENGTH = 10;

function getImrStepRatios(imr: number): number[] {
    if (imr <= 100) {
        return [1, 10, 20, 40];
    }
    if (imr >= 1000) {
        return [1, 10, 100, 200];
    }
    return [1, 10, Math.floor((imr * 10) / 100), Math.floor((imr * 20) / 100)];
}

function calcTickDeltaAndSize(ratio: number): { tickDelta: number; size: number } {
    const alphaInput = Math.max(0, Math.round(1.1 * ratio * 10 + RATIO_BASE));
    const tickDeltaRaw = alphaWadToTickDelta(ratioToWad(alphaInput));
    const tickDelta = tickDeltaRaw <= 0 ? 0 : Math.ceil(tickDeltaRaw / 10) * 10;

    const base = Math.max(0, Math.round(ratio + RATIO_BASE));
    const size = alphaWadToTickDelta(ratioToWad(base));

    return { tickDelta, size };
}

function calcOrderBookFromLiquidityDetails(
    liquidityDetails: LiquidityDetails | null | undefined,
    size: number,
    tickDelta: number,
    length: number = DEFAULT_ORDERBOOK_LENGTH
): IFuturesOrderBook {
    if (!liquidityDetails || !liquidityDetails.amm || size <= 0 || tickDelta <= 0) {
        return { asks: [], bids: [] };
    }

    const pageAdjustmentDelta =
        liquidityDetails.amm.tick % size === 0
            ? 0
            : liquidityDetails.amm.tick > 0
              ? liquidityDetails.amm.tick % size
              : size - (-liquidityDetails.amm.tick % size);

    const asks = buildOrderBookSide(
        liquidityDetails.amm.sqrtPX96,
        liquidityDetails.amm.liquidity,
        liquidityDetails.amm.tick,
        tickDelta,
        liquidityDetails.tick2Pearl,
        size,
        length,
        pageAdjustmentDelta,
        true
    );

    const bids = buildOrderBookSide(
        liquidityDetails.amm.sqrtPX96,
        liquidityDetails.amm.liquidity,
        liquidityDetails.amm.tick,
        tickDelta,
        liquidityDetails.tick2Pearl,
        size,
        length,
        pageAdjustmentDelta,
        false
    );

    return { asks, bids };
}

function buildOrderBookSide(
    currPX96: bigint,
    startingLiquidity: bigint,
    currTick: number,
    tickDelta: number,
    tick2Pearl: Map<number, MinimalPearl>,
    size: number,
    length: number,
    pageAdjustmentDelta: number,
    right: boolean
): OrderDataFromApi[] {
    const items: OrderDataFromApi[] = buildDepthLevels(
        currPX96,
        startingLiquidity,
        currTick,
        tickDelta,
        tick2Pearl,
        size,
        length,
        pageAdjustmentDelta,
        right
    ).map((level) => ({ ...level, quoteSize: (level.price * level.baseQuantity) / WAD, baseSum: 0n, quoteSum: 0n }));

    items.sort((a, b) => (right ? a.tick - b.tick : b.tick - a.tick));

    let baseSum = 0n;
    let quoteSum = 0n;
    return items.map((item) => {
        baseSum += item.baseQuantity;
        quoteSum += item.quoteSize;
        return {
            ...item,
            baseSum,
            quoteSum,
        };
    });
}
