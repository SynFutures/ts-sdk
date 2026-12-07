import type { Address } from 'viem';
import { getABI } from '../abis';
import { ZERO } from '../constants';
import { inquireByBaseSize } from '../queries';
import { isApiConfig, type ApiConfig, type RpcConfig } from '../queries/config';
import {
    Errors,
    ErrorCode,
    PairSnapshot,
    QuotationWithSize,
    buildInquireByTickResult,
    Side,
    sideSign,
    UserSetting,
    type PlaceParam,
    type Quotation,
    type TradeParam,
} from '../types';
import { PlaceInput, type PlaceSimulation } from './order';
import { TradeInput, type TradeSimulation } from './trade';

// ============================================================================
// Cross Limit Order
// ============================================================================

export interface CrossLimitOrderSimulateOptions {
    /**
     * When `true` and `baseQuantity <= quotationWithSize.baseQuantity` (`totalBase <= sizeToTarget`),
     * returns a single-leg market-only result (`isMarketOnly: true`) instead of throwing
     * `'No remaining size for limit order after market trade'`.
     */
    allowMarketOnly?: boolean;
    /**
     * Exact same-block quotation for `baseQuantity` when `allowMarketOnly` is `true`
     * and `baseQuantity < quotationWithSize.baseQuantity`.
     * Fetched at `snapshot.blockInfo.height` by `simulateWithInquire(...)` with a block-pinned RPC config.
     */
    marketOnlyQuotation?: Quotation | QuotationWithSize;
    /**
     * Optional Base `limitStabilityFeeRatio` cap forwarded to the market leg `TradeInput`.
     */
    limitStabilityFeeRatio?: number;
}

/**
 * CrossLimitOrderInput simulates a cross limit order that combines:
 * 1. A market trade leg (executed immediately at current price, capped at the tighter of `targetTick` and slippage)
 * 2. A limit order leg (placed at target tick after market execution), or an opt-in market-only execution
 *    when `baseQuantity <= quotationWithSize.baseQuantity` (`allowMarketOnly: true`).
 */
export class CrossLimitOrderInput {
    public readonly traderAddress: Address;

    public readonly side: Side;
    public readonly baseQuantity: bigint;
    public readonly targetTick: number;

    constructor(traderAddress: Address, side: Side, baseQuantity: bigint, targetTick: number) {
        if (baseQuantity <= 0n) {
            throw Errors.validation('baseQuantity must be positive', ErrorCode.INVALID_SIZE, {
                baseQuantity: baseQuantity.toString(),
            });
        }
        if (sideSign(side) === 0) {
            throw Errors.validation('Order side must be LONG or SHORT', ErrorCode.INVALID_PARAM, {
                side,
            });
        }

        this.traderAddress = traderAddress;
        this.side = side;
        this.baseQuantity = baseQuantity;
        this.targetTick = targetTick;
    }

    /**
     * Simulate the cross limit order synchronously.
     *
     * - Default (`allowMarketOnly` omitted or `false`): preserves the two-leg `CrossLimitOrderSimulation` API
     *   and throws when `baseQuantity <= quotationWithSize.baseQuantity`.
     * - Opt-in (`allowMarketOnly: true`): when `baseQuantity <= quotationWithSize.baseQuantity`, simulates a
     *   single-leg market trade for `baseQuantity` (reusing `quotationWithSize` at equality or requiring
     *   same-block `marketOnlyQuotation` when `baseQuantity < quotationWithSize.baseQuantity`).
     */
    simulate(
        snapshot: PairSnapshot,
        quotationWithSize: QuotationWithSize,
        userSetting: UserSetting,
        options?: CrossLimitOrderSimulateOptions & { allowMarketOnly?: false }
    ): CrossLimitOrderSimulation;
    simulate(
        snapshot: PairSnapshot,
        quotationWithSize: QuotationWithSize,
        userSetting: UserSetting,
        options: CrossLimitOrderSimulateOptions & { allowMarketOnly: true }
    ): CrossLimitOrderResult;
    simulate(
        snapshot: PairSnapshot,
        quotationWithSize: QuotationWithSize,
        userSetting: UserSetting,
        options?: CrossLimitOrderSimulateOptions
    ): CrossLimitOrderResult;
    simulate(
        snapshot: PairSnapshot,
        quotationWithSize: QuotationWithSize,
        userSetting: UserSetting,
        options?: CrossLimitOrderSimulateOptions
    ): CrossLimitOrderResult {
        const { instrumentSetting, portfolio } = snapshot;

        // Validate leverage
        userSetting.validateLeverage(instrumentSetting.maxLeverage);

        // Validate cross limit order feasibility
        const feasibility = snapshot.isCrossLimitOrderFeasible(this.side, this.targetTick);
        if (!feasibility.feasible) {
            throw Errors.validation(feasibility.reason || 'Cross limit order not feasible', ErrorCode.INVALID_TICK, {
                targetTick: this.targetTick,
                ammTick: snapshot.amm.tick,
            });
        }

        const isLong = this.side === Side.LONG;

        // Validate quotation matches expected side
        if (isLong ? quotationWithSize.size <= ZERO : quotationWithSize.size >= ZERO) {
            throw Errors.validation('Swap quote returned opposite side', ErrorCode.INVALID_SIZE, {
                swapSize: quotationWithSize.size.toString(),
            });
        }

        if (options?.allowMarketOnly || quotationWithSize.blockNumber !== undefined) {
            this.assertQuotationMatchesSnapshot(snapshot, quotationWithSize, 'quotationWithSize');
        }

        // Opt-in market-only boundary when totalBase <= sizeToTarget
        if (options?.allowMarketOnly && this.baseQuantity <= quotationWithSize.baseQuantity) {
            const activeQuotation = this.resolveMarketOnlyQuotation(snapshot, quotationWithSize, options);
            const effectiveLimitTick = this.computeTighterLimitTick(activeQuotation, userSetting);

            const marketTradeInput = new TradeInput(
                this.traderAddress,
                activeQuotation.baseQuantity,
                this.side,
                undefined,
                {
                    limitTick: effectiveLimitTick,
                    limitStabilityFeeRatio: options.limitStabilityFeeRatio,
                }
            );
            const [marketTradeParam, marketSimulation] = marketTradeInput.simulate(
                snapshot,
                activeQuotation,
                userSetting
            );

            if (
                portfolio.position.size === ZERO &&
                activeQuotation.quotation.entryNotional < instrumentSetting.minTradeValue
            ) {
                throw Errors.validation(
                    'Market trade size too small for opening new position',
                    ErrorCode.INVALID_SIZE,
                    {
                        entryNotional: activeQuotation.quotation.entryNotional.toString(),
                        minTradeValue: instrumentSetting.minTradeValue.toString(),
                    }
                );
            }

            return {
                isMarketOnly: true,
                tradeParam: marketTradeParam,
                tradeSimulation: marketSimulation,
                marketQuotation: activeQuotation,
            };
        }

        // Two-leg path: compute tighter limitTick BEFORE TradeInput computes margin and validates strike <= / >= limitPrice
        const effectiveLimitTick = this.computeTighterLimitTick(quotationWithSize, userSetting);
        const marketTradeInput = new TradeInput(
            this.traderAddress,
            quotationWithSize.baseQuantity,
            this.side,
            undefined,
            {
                limitTick: effectiveLimitTick,
                limitStabilityFeeRatio: options?.limitStabilityFeeRatio,
            }
        );

        const [marketTradeParam, marketSimulation] = marketTradeInput.simulate(
            snapshot,
            quotationWithSize,
            userSetting
        );

        // Validate market leg meets minimum trade value requirement (only for opening new positions)
        if (
            portfolio.position.size === ZERO &&
            quotationWithSize.quotation.entryNotional < instrumentSetting.minTradeValue
        ) {
            throw Errors.validation('Market trade size too small for opening new position', ErrorCode.INVALID_SIZE, {
                entryNotional: quotationWithSize.quotation.entryNotional.toString(),
                minTradeValue: instrumentSetting.minTradeValue.toString(),
            });
        }

        // Calculate remaining base quantity for limit leg
        const remainingBase = this.baseQuantity - quotationWithSize.baseQuantity;
        if (remainingBase <= ZERO) {
            throw Errors.validation('No remaining size for limit order after market trade', ErrorCode.INVALID_SIZE, {
                totalBase: this.baseQuantity.toString(),
                marketBase: quotationWithSize.baseQuantity.toString(),
                remainingBase: remainingBase.toString(),
            });
        }

        // Update snapshot with post-trade AMM tick and sqrtPX96
        const amm = snapshot.amm;
        const postAmmTick = quotationWithSize.quotation.postTick;
        const updatedAmm = { ...amm, tick: postAmmTick, sqrtPX96: quotationWithSize.quotation.sqrtPostFairPX96 };
        const updatedSnapshot = snapshot.with({
            amm: updatedAmm,
            portfolio: { ...snapshot.portfolio, position: marketSimulation.postPosition },
        });

        let limitOrderTick = instrumentSetting.alignOrderTick(this.targetTick);
        if (isLong) {
            if (limitOrderTick >= postAmmTick) {
                limitOrderTick = instrumentSetting.alignTickStrictlyBelow(postAmmTick);
            }
        } else {
            if (limitOrderTick <= postAmmTick) {
                limitOrderTick = instrumentSetting.alignTickStrictlyAbove(postAmmTick);
            }
        }

        const limitOrderPlaceInput = new PlaceInput(this.traderAddress, limitOrderTick, remainingBase, this.side);
        const [limitPlaceParam, limitSimulation] = limitOrderPlaceInput.simulate(updatedSnapshot, userSetting);

        const result: CrossLimitOrderSimulation = {
            tradeParam: marketTradeParam,
            tradeSimulation: marketSimulation,
            placeParam: limitPlaceParam,
            placeSimulation: limitSimulation,
        };

        return result;
    }

    /**
     * Async cross-limit simulation helper that supports opt-in market-only execution (`allowMarketOnly: true` by default):
     * Reads the size to the target tick and any exact-size quote at the mined snapshot block.
     * A caller-supplied quote from that block can be reused.
     */
    async simulateWithInquire(
        snapshot: PairSnapshot,
        suppliedQuote: QuotationWithSize | undefined,
        userSetting: UserSetting,
        config: ApiConfig | RpcConfig,
        options?: Omit<CrossLimitOrderSimulateOptions, 'allowMarketOnly'> & { allowMarketOnly?: boolean }
    ): Promise<CrossLimitOrderResult> {
        let quotationWithSize = suppliedQuote;
        if (!isApiConfig(config)) {
            if (snapshot.isPendingBlock || !(snapshot.blockInfo.height > 0)) {
                throw Errors.validation(
                    'Cross-limit pricing requires a positive mined snapshot.blockInfo.height',
                    ErrorCode.INVALID_PARAM
                );
            }
            const blockNumber = BigInt(snapshot.blockInfo.height);
            if (quotationWithSize?.blockNumber !== blockNumber) {
                if (config.observer.version === 'legacy') {
                    throw Errors.validation(
                        'A legacy Observer requires a target quote pinned to the snapshot block',
                        ErrorCode.INVALID_PARAM
                    );
                }
                quotationWithSize = await buildInquireByTickResult(
                    snapshot.instrumentAddress,
                    snapshot.expiry,
                    this.side,
                    this.targetTick,
                    config,
                    { blockNumber }
                );
            }
        }
        if (!quotationWithSize) {
            throw Errors.validation('A target quote is required with an API configuration', ErrorCode.INVALID_PARAM);
        }

        const allowMarketOnly = options?.allowMarketOnly ?? true;
        if (!allowMarketOnly || this.baseQuantity > quotationWithSize.baseQuantity) {
            return this.simulate(snapshot, quotationWithSize, userSetting, {
                ...options,
                allowMarketOnly,
            });
        }

        const exactQuote = options?.marketOnlyQuotation;
        const reuseExact =
            exactQuote !== undefined &&
            (isApiConfig(config) ||
                (exactQuote instanceof QuotationWithSize &&
                    exactQuote.blockNumber === BigInt(snapshot.blockInfo.height)));
        if (this.baseQuantity === quotationWithSize.baseQuantity || reuseExact) {
            return this.simulate(snapshot, quotationWithSize, userSetting, {
                ...options,
                allowMarketOnly: true,
            });
        }

        if (isApiConfig(config) || snapshot.isPendingBlock || !(snapshot.blockInfo.height > 0)) {
            throw Errors.validation(
                'Market-only re-quoting requires RpcConfig with a positive mined snapshot.blockInfo.height or an explicit same-block marketOnlyQuotation',
                ErrorCode.INVALID_PARAM
            );
        }

        const signedTotalBase = this.baseQuantity * BigInt(sideSign(this.side));
        const readOptions = { blockNumber: BigInt(snapshot.blockInfo.height) };
        let exactQuotation: Quotation;
        if (config.observer.version === 'legacy') {
            if (config.publicClient.chain && config.publicClient.chain.id !== config.chainId) {
                throw new Error(
                    `RPC client chain ${config.publicClient.chain.id} does not match configured chain ${config.chainId}`
                );
            }
            const rawQuotation = (await config.publicClient.readContract({
                address: snapshot.instrumentAddress,
                abi: getABI('legacy', 'Instrument'),
                functionName: 'inquire',
                args: [snapshot.expiry, signedTotalBase],
                ...readOptions,
            })) as Quotation;
            exactQuotation = {
                ...rawQuotation,
                tick: Number(rawQuotation.tick),
                postTick: Number(rawQuotation.postTick),
            };
        } else {
            exactQuotation = await inquireByBaseSize(
                snapshot.instrumentAddress,
                snapshot.expiry,
                signedTotalBase,
                config,
                readOptions
            );
        }

        return this.simulate(snapshot, quotationWithSize, userSetting, {
            ...options,
            allowMarketOnly: true,
            marketOnlyQuotation: new QuotationWithSize(signedTotalBase, exactQuotation, readOptions.blockNumber),
        });
    }

    private computeTighterLimitTick(quotationWithSize: QuotationWithSize, userSetting: UserSetting): number {
        const slippageLimitTick = userSetting.getTradeLimitTick(quotationWithSize.tradePrice, this.side);
        return this.side === Side.LONG
            ? Math.min(this.targetTick, slippageLimitTick)
            : Math.max(this.targetTick, slippageLimitTick);
    }

    private resolveMarketOnlyQuotation(
        snapshot: PairSnapshot,
        quotationWithSize: QuotationWithSize,
        options: CrossLimitOrderSimulateOptions
    ): QuotationWithSize {
        const signedTotalBase = this.baseQuantity * BigInt(sideSign(this.side));

        if (this.baseQuantity === quotationWithSize.baseQuantity) {
            return quotationWithSize;
        }
        if (options.marketOnlyQuotation === undefined) {
            throw Errors.validation(
                'Exact marketOnlyQuotation is required when baseQuantity < quotationWithSize.baseQuantity in sync simulate(); pass marketOnlyQuotation or use simulateWithInquire()',
                ErrorCode.INVALID_PARAM,
                {
                    totalBase: this.baseQuantity.toString(),
                    sizeToTarget: quotationWithSize.baseQuantity.toString(),
                }
            );
        }

        const normalized =
            options.marketOnlyQuotation instanceof QuotationWithSize
                ? options.marketOnlyQuotation
                : new QuotationWithSize(signedTotalBase, options.marketOnlyQuotation);

        if (normalized.size !== signedTotalBase) {
            throw Errors.validation(
                'marketOnlyQuotation size and direction must match total baseQuantity',
                ErrorCode.INVALID_SIZE,
                {
                    expectedSize: signedTotalBase.toString(),
                    quotationSize: normalized.size.toString(),
                }
            );
        }

        this.assertQuotationMatchesSnapshot(snapshot, normalized, 'marketOnlyQuotation');

        return normalized;
    }

    private assertQuotationMatchesSnapshot(
        snapshot: PairSnapshot,
        quotationWithSize: QuotationWithSize,
        label: string
    ): void {
        if (
            (quotationWithSize.blockNumber !== undefined &&
                snapshot.blockInfo.height > 0 &&
                quotationWithSize.blockNumber !== BigInt(snapshot.blockInfo.height)) ||
            quotationWithSize.quotation.sqrtFairPX96 !== snapshot.amm.sqrtPX96 ||
            quotationWithSize.quotation.tick !== snapshot.amm.tick ||
            quotationWithSize.quotation.mark !== snapshot.priceData.markPrice ||
            quotationWithSize.quotation.benchmark !== snapshot.priceData.benchmarkPrice
        ) {
            throw Errors.simulation(
                `Stale or mismatched block on ${label}: pre-trade AMM state or oracle prices differ from snapshot`,
                ErrorCode.SIMULATION_FAILED,
                {
                    snapshotTick: snapshot.amm.tick,
                    quotationTick: quotationWithSize.quotation.tick,
                    snapshotSqrtPX96: snapshot.amm.sqrtPX96.toString(),
                    quotationSqrtFairPX96: quotationWithSize.quotation.sqrtFairPX96.toString(),
                    snapshotMark: snapshot.priceData.markPrice.toString(),
                    quotationMark: quotationWithSize.quotation.mark.toString(),
                    snapshotBenchmark: snapshot.priceData.benchmarkPrice.toString(),
                    quotationBenchmark: quotationWithSize.quotation.benchmark.toString(),
                }
            );
        }
    }
}

/**
 * Two-leg simulation result for CrossLimitOrderInput.
 */
export interface CrossLimitOrderSimulation {
    /** Discriminator (`undefined` or `false` on two-leg simulations) */
    isMarketOnly?: false;
    /** Parameters for the market leg trade */
    tradeParam: TradeParam;
    /** Simulation result for the market leg trade */
    tradeSimulation: TradeSimulation;
    /** Parameters for the limit leg order */
    placeParam: PlaceParam;
    /** Simulation result for the limit leg order */
    placeSimulation: PlaceSimulation;
}

/**
 * Single-leg market-only simulation result when `allowMarketOnly: true` and `baseQuantity <= sizeToTarget`.
 */
export interface CrossLimitOrderMarketOnlySimulation {
    /** Discriminator (`true` on single-leg market-only simulations) */
    isMarketOnly: true;
    /** Parameters for the single-leg market trade */
    tradeParam: TradeParam;
    /** Simulation result for the single-leg market trade */
    tradeSimulation: TradeSimulation;
    /** Exact same-block quotation used for the single-leg market trade */
    marketQuotation: QuotationWithSize;
    placeParam?: undefined;
    placeSimulation?: undefined;
}

export type CrossLimitOrderResult = CrossLimitOrderSimulation | CrossLimitOrderMarketOnlySimulation;
