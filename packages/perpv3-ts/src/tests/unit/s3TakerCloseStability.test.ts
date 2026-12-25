import { zeroAddress, type Address, type PublicClient } from 'viem';
import { AdjustInput } from '../../actions/adjust';
import { CrossLimitOrderInput } from '../../actions/crossLimitOrder';
import { TradeInput } from '../../actions/trade';
import { contractCallEncoder } from '../../frontend/calldata';
import { CURRENT_INSTRUMENT_ABI } from '../../abis';
import { decodeFunctionData, type Hex } from 'viem';
import { MAX_INT_24, MAX_TICK, MIN_INT_24, MIN_TICK, Q96, WAD, ZERO } from '../../constants';
import { abs, mulDiv, ratioToWad, tickToSqrtX96, wadToSqrtX96, wmul, wmulInt, wmulUp } from '../../math';
import type { RpcConfig } from '../../queries/config';
import {
    calcStabilityFeeRatio,
    Condition,
    extractStabilityFeeRatioParam,
    PairSnapshot,
    PERP_EXPIRY,
    Position,
    QuotationWithSize,
    QuoteType,
    Side,
    Status,
    UserSetting,
    type Amm,
    type Quotation,
    type SettingWithStability,
} from '../../types';
import { decodeTradeParam } from '../../utils/decode';
import { encodeTradeParam } from '../../utils/encode';

const TRADER = '0x0000000000000000000000000000000000001001' as Address;
const INSTRUMENT = '0x0000000000000000000000000000000000002002' as Address;
const BASE_LEGACY_GATE = '0x208B443983D8BcC8578e9D86Db23FbA547071270' as Address;
const USDC_SCALER = 10n ** 12n; // 6-decimal USDC -> 10^12 WAD wei per atom

function contractTickToWad(tick: number): bigint {
    const sqrtPX96 = tickToSqrtX96(tick);
    return mulDiv(mulDiv(sqrtPX96, sqrtPX96, Q96), WAD, Q96);
}

function packStabilityFeeParam(a: number, b: number, c: number, d: number): bigint {
    return (BigInt(d) << 56n) | (BigInt(c) << 40n) | (BigInt(b) << 24n) | BigInt(a);
}

function buildSnapshot(options?: {
    decimals?: number;
    imr?: number;
    mmr?: number;
    ammTick?: number;
    ammSqrtPX96?: bigint;
    markPrice?: bigint;
    benchmarkPrice?: bigint;
    position?: Position;
    gate?: Address;
    stabilityFeeRatioParam?: bigint | number;
    tradingFeeRatio?: number;
    protocolFeeRatio?: number;
    hasStabilityFee?: boolean;
    ammOverrides?: Partial<Amm>;
    blockTimestamp?: number;
    blockHeight?: number;
}): PairSnapshot {
    const ammTick = options?.ammTick ?? 0;
    const ammSqrtPX96 = options?.ammSqrtPX96 ?? tickToSqrtX96(ammTick);
    const markPrice = options?.markPrice ?? contractTickToWad(ammTick);
    const benchmarkPrice = options?.benchmarkPrice ?? markPrice;

    const setting: SettingWithStability = {
        symbol: 'ETH-USDC',
        config: zeroAddress,
        gate: options?.gate ?? zeroAddress,
        market: zeroAddress,
        quote: zeroAddress,
        decimals: options?.decimals ?? 6,
        param: {
            minMarginAmount: 1_000_000_000_000_000n, // 0.001 quote WAD
            tradingFeeRatio: options?.tradingFeeRatio ?? 4,
            protocolFeeRatio: options?.protocolFeeRatio ?? 3,
            qtype: QuoteType.STABLE,
            tip: 0n,
            ...(options?.stabilityFeeRatioParam !== undefined
                ? { stabilityFeeRatioParam: options.stabilityFeeRatioParam }
                : {}),
        },
        initialMarginRatio: options?.imr ?? 1000, // 10% (10x max)
        maintenanceMarginRatio: options?.mmr ?? 500, // 5%
        placePaused: false,
        fundingHour: 8,
        disableOrderRebate: false,
    };

    const amm: Amm = {
        expiry: PERP_EXPIRY,
        timestamp: 1_700_000_000,
        status: Status.TRADING,
        tick: ammTick,
        sqrtPX96: ammSqrtPX96,
        liquidity: 100_000n * WAD,
        totalLiquidity: 100_000n * WAD,
        totalShort: 50n * WAD,
        openInterests: 50n * WAD,
        totalLong: 50n * WAD,
        involvedFund: 500_000n * WAD,
        feeIndex: 0n,
        protocolFee: 0n,
        longSocialLossIndex: 0n,
        shortSocialLossIndex: 0n,
        longFundingIndex: 0n,
        shortFundingIndex: 0n,
        insuranceFund: 10_000n * WAD,
        settlementPrice: 0n,
        ...options?.ammOverrides,
    };

    return new PairSnapshot({
        setting,
        condition: Condition.NORMAL,
        spacing: {
            pearl: 5,
            order: 5,
            range: 50,
        },
        amm,
        priceData: {
            instrument: INSTRUMENT,
            expiry: PERP_EXPIRY,
            markPrice,
            spotPrice: markPrice,
            benchmarkPrice,
            feeder0: zeroAddress,
            feeder1: zeroAddress,
            feeder0UpdatedAt: 0n,
            feeder1UpdatedAt: 0n,
        },
        portfolio: {
            ...PairSnapshot.emptyPortfolio(),
            position: options?.position ?? Position.empty(),
        },
        quoteState: PairSnapshot.emptyQuoteState(zeroAddress, setting.decimals, 'USDC'),
        blockInfo: {
            timestamp: options?.blockTimestamp ?? 1_700_000_000,
            height: options?.blockHeight ?? 12_345_678,
        },
        hasStabilityFee: options?.hasStabilityFee,
    });
}

function buildQuotation(snapshot: PairSnapshot, signedSize: bigint, overrides?: Partial<Quotation>): QuotationWithSize {
    const absSize = abs(signedSize);
    const strikePrice = contractTickToWad(snapshot.amm.tick);
    const entryNotional = overrides?.entryNotional ?? wmul(strikePrice, absSize);
    const baseFeeRatio =
        snapshot.instrumentSetting.quoteParam.tradingFeeRatio + snapshot.instrumentSetting.quoteParam.protocolFeeRatio;
    const fee = overrides?.fee ?? wmulUp(entryNotional, ratioToWad(baseFeeRatio));

    return new QuotationWithSize(signedSize, {
        benchmark: snapshot.priceData.benchmarkPrice,
        sqrtFairPX96: snapshot.amm.sqrtPX96,
        tick: snapshot.amm.tick,
        mark: snapshot.priceData.markPrice,
        entryNotional,
        fee,
        minAmount: 0n,
        sqrtPostFairPX96: snapshot.amm.sqrtPX96,
        postTick: snapshot.amm.tick,
        ...overrides,
    });
}

describe('S3.1 UserSetting.getTradeLimitTick exact boundary parity', () => {
    it('keeps exact 1.0 WAD zero-slippage SHORT at tick 0 instead of tick +1', () => {
        const zeroSlippage = new UserSetting({
            deadlineSeconds: 600,
            slippageBps: 0,
            leverageWad: 3n * WAD,
        });

        expect(zeroSlippage.getTradeLimitTick(WAD, Side.SHORT)).toBe(0);
        expect(zeroSlippage.getTradeLimitTick(WAD, Side.LONG)).toBe(0);

        // Verify a zero-slippage SHORT at tick 0 passes Oyster.swap strike check in TradeInput.simulate
        const snapshot = buildSnapshot({ ammTick: 0, markPrice: WAD, benchmarkPrice: WAD });
        const quote = buildQuotation(snapshot, -2n * WAD, { entryNotional: 2n * WAD });
        const [tradeParam] = new TradeInput(TRADER, 2n * WAD, Side.SHORT).simulate(snapshot, quote, zeroSlippage);
        expect(tradeParam.limitTick).toBe(0);
    });

    it.each([-500, -1, 0, 1, 500])('preserves exact on-chain tick %i for zero-slippage LONG and SHORT', (tick) => {
        const zeroSlippage = new UserSetting({
            deadlineSeconds: 600,
            slippageBps: 0,
            leverageWad: 3n * WAD,
        });
        const exactOnChainPrice = contractTickToWad(tick);

        expect(zeroSlippage.getTradeLimitTick(exactOnChainPrice, Side.LONG)).toBe(tick);
        expect(zeroSlippage.getTradeLimitTick(exactOnChainPrice, Side.SHORT)).toBe(tick);
    });

    it('clamps extreme slippage to MIN_TICK and MAX_TICK and rejects invalid side or non-positive price', () => {
        const maxSlippage = new UserSetting({
            deadlineSeconds: 600,
            slippageBps: 10_000,
            leverageWad: WAD,
        });
        expect(maxSlippage.getTradeLimitTick(WAD, Side.SHORT)).toBe(MIN_TICK);
        expect(maxSlippage.getTradeLimitTick(contractTickToWad(MAX_TICK), Side.LONG)).toBe(MAX_TICK);

        expect(() => maxSlippage.getTradeLimitTick(WAD, Side.FLAT)).toThrow('Trade side must be LONG or SHORT');
        expect(() => maxSlippage.getTradeLimitTick(0n, Side.LONG)).toThrow('Trade price must be positive');
    });
});

describe('S3.2 Position equity/maxWithdrawable, pullMargin rounding, reduceOnly close, ForbidNegativeAdjust & PositionBankrupt', () => {
    it('rounds 1 wei WAD shortfall up to 1 USDC atom (10^12 WAD) on full close and open', () => {
        // Position has preEquity = fee - 1 wei WAD so full close at tick=0 has a 1-wei WAD shortfall
        const tradeSize = -1n * WAD;
        const baseSnap = buildSnapshot({ ammTick: 0, markPrice: WAD, benchmarkPrice: WAD, decimals: 6 });
        const quote = buildQuotation(baseSnap, tradeSize, { entryNotional: 1n * WAD });
        const fee = quote.quotation.fee; // 7 bps of 1e18 = 7e14
        const position = new Position(fee - 1n, 1n * WAD, 1n * WAD, 0n, 0n);
        const snapshot = baseSnap.with({
            portfolio: { ...baseSnap.portfolio, position },
        });

        const zeroSlippage = new UserSetting({ deadlineSeconds: 600, slippageBps: 0, leverageWad: 3n * WAD });
        const [closeParam, closeSim] = TradeInput.forClose(TRADER, 1n * WAD, Side.SHORT).simulate(
            snapshot,
            quote,
            zeroSlippage
        );

        expect(closeParam.amount).toBe(USDC_SCALER);
        expect(closeSim.postPosition.size).toBe(ZERO);
        expect(closeSim.postPosition.balance).toBe(USDC_SCALER - 1n);
    });

    it('rejects insolvent explicit-zero-margin full close with PositionBankrupt', () => {
        const position = new Position(0n, 1n * WAD, 1n * WAD, 0n, 0n);
        const snapshot = buildSnapshot({ position, ammTick: 0, markPrice: WAD, benchmarkPrice: WAD });
        const quote = buildQuotation(snapshot, -1n * WAD, { entryNotional: 1n * WAD });
        const userSetting = new UserSetting({ deadlineSeconds: 600, slippageBps: 0, leverageWad: 3n * WAD });

        expect(() => new TradeInput(TRADER, 1n * WAD, Side.SHORT, 0n).simulate(snapshot, quote, userSetting)).toThrow(
            'PositionBankrupt'
        );
    });

    it.each([4n * WAD, 8n * WAD])('budgets buy-to-close fees at the slippage boundary for position size %s', (size) => {
        const quantity = 4n * WAD;
        const position = new Position(WAD / 10n, -size, size, 0n, 0n);
        const snapshot = buildSnapshot({ position, decimals: 18 });
        const quotation = buildQuotation(snapshot, quantity);
        const setting = new UserSetting({ deadlineSeconds: 600, slippageBps: 2000, leverageWad: 3n * WAD });
        const [param] = TradeInput.forClose(TRADER, quantity, Side.LONG).simulate(snapshot, quotation, setting);

        // With four WAD of size, a fill one wei above price * size still rounds to the limit price.
        const limitPrice = contractTickToWad(param.limitTick);
        const boundaryFill = buildQuotation(snapshot, quantity, { entryNotional: wmul(limitPrice, quantity) + 1n });
        expect(boundaryFill.tradePrice).toBe(limitPrice);
        expect(boundaryFill.quotation.fee).toBeGreaterThan(quotation.quotation.fee);
        const limit = { limitTick: param.limitTick };
        const [, simulation] = TradeInput.forClose(TRADER, quantity, Side.LONG, param.amount, limit).simulate(
            snapshot,
            boundaryFill,
            setting
        );
        const remainingSize = size - quantity;
        expect(simulation.postPosition.size).toBe(-remainingSize);
        expect(simulation.postPosition.equity(snapshot.amm, WAD)).toBe(wmulUp(remainingSize, ratioToWad(500)));
        expect(() =>
            TradeInput.forClose(TRADER, quantity, Side.LONG, param.amount - 1n, limit).simulate(
                snapshot,
                boundaryFill,
                setting
            )
        ).toThrow(remainingSize === 0n ? 'PositionBankrupt' : /insufficient margin/i);
    });

    it.each([
        [Side.LONG, 3n * WAD, Number(MAX_INT_24)],
        [Side.SHORT, -3n * WAD, Number(MIN_INT_24)],
    ] as const)('sizes automatic open and close margins with no-limit side %s', (side, size, limitTick) => {
        const snapshot = buildSnapshot({ decimals: 18 });
        const quote = buildQuotation(snapshot, size);
        const quantity = abs(size);
        const setting = new UserSetting({ deadlineSeconds: 600, slippageBps: 0, leverageWad: 3n * WAD });
        const [open] = new TradeInput(TRADER, quantity, side, undefined, { limitTick }).simulate(
            snapshot,
            quote,
            setting
        );
        expect(open.limitTick).toBe(limitTick);
        expect(open.amount).toBe(WAD + quote.quotation.fee);

        const closing = snapshot.with({
            portfolio: { ...snapshot.portfolio, position: new Position(0n, -size, quantity, 0n, 0n) },
        });
        const [close, sim] = TradeInput.forClose(TRADER, quantity, side, undefined, { limitTick }).simulate(
            closing,
            quote,
            setting
        );
        expect(close.limitTick).toBe(limitTick);
        expect(close.amount).toBe(quote.quotation.fee);
        expect(sim.postPosition.size).toBe(0n);
        expect(sim.postPosition.balance).toBe(0n);
    });

    it('does not re-target userSetting.leverage on partial closes in reduceOnly mode unless requested', () => {
        // Case A: 8x leveraged LONG (size = 10, balance = 1.25), userSetting.leverage = 3x
        const highLevPosition = new Position(1_250_000_000_000_000_000n, 10n * WAD, 10n * WAD, 0n, 0n);
        const snapshotHighLev = buildSnapshot({
            position: highLevPosition,
            ammTick: 0,
            markPrice: WAD,
            benchmarkPrice: WAD,
        });
        const partialQuote = buildQuotation(snapshotHighLev, -4n * WAD, { entryNotional: 4n * WAD, fee: 0n });
        const setting3x = new UserSetting({ deadlineSeconds: 600, slippageBps: 0, leverageWad: 3n * WAD });

        const [reduceParam, reduceSim] = TradeInput.forClose(TRADER, 4n * WAD, Side.SHORT).simulate(
            snapshotHighLev,
            partialQuote,
            setting3x
        );
        expect(reduceParam.amount).toBe(0n);
        expect(reduceSim.postPosition.size).toBe(6n * WAD);

        // Default leverage-targeting mode deposits extra margin to bring remaining 6 WAD notional down to 3x (2 WAD equity)
        const [retargetParam] = new TradeInput(TRADER, 4n * WAD, Side.SHORT).simulate(
            snapshotHighLev,
            partialQuote,
            setting3x
        );
        expect(retargetParam.amount).toBe(750_000_000_000_000_000n);

        // Case B: 2x over-collateralized LONG (size = 10, balance = 5), userSetting.leverage = 5x
        const lowLevPosition = new Position(5n * WAD, 10n * WAD, 10n * WAD, 0n, 0n);
        const snapshotLowLev = buildSnapshot({
            position: lowLevPosition,
            ammTick: 0,
            markPrice: WAD,
            benchmarkPrice: WAD,
        });
        const [reduceLowLevParam] = TradeInput.forClose(TRADER, 4n * WAD, Side.SHORT).simulate(
            snapshotLowLev,
            partialQuote,
            new UserSetting({ deadlineSeconds: 600, slippageBps: 0, leverageWad: 5n * WAD })
        );
        expect(reduceLowLevParam.amount).toBe(0n);

        // Opting into reTargetLeverage: true withdraws excess margin to reach 5x
        const [retargetLowLevParam] = TradeInput.forClose(TRADER, 4n * WAD, Side.SHORT, undefined, {
            reTargetLeverage: true,
        }).simulate(
            snapshotLowLev,
            partialQuote,
            new UserSetting({ deadlineSeconds: 600, slippageBps: 0, leverageWad: 5n * WAD })
        );
        expect(retargetLowLevParam.amount).toBe((6n * WAD) / 5n - 5n * WAD);
    });

    it.each([
        { decimals: 6, cash: 3n * WAD + 1n, paid: 3n * WAD },
        { decimals: 6, cash: 20n * WAD, paid: 10n * WAD },
        { decimals: 8, cash: 20n * WAD, paid: 10n * WAD + 10n ** 10n },
        { decimals: 18, cash: 20n * WAD, paid: 10n * WAD + 10n ** 10n + 1n },
        { decimals: 6, cash: 0n, paid: 0n },
    ])(
        'debits only the Gate credit on a partial close ($decimals decimals, cash $cash)',
        ({ decimals, cash, paid }) => {
            const snapshot = buildSnapshot({
                decimals,
                position: new Position(30n * WAD, -6n * WAD, 6n * WAD, 0n, 0n),
                ammOverrides: { involvedFund: cash },
            });
            const quote = buildQuotation(snapshot, 3n * WAD);
            const settings = new UserSetting({ deadlineSeconds: 600, slippageBps: 0, leverageWad: 3n * WAD });
            // The same request pays a different amount at each precision.
            const request = -(10n * WAD + 10n ** 10n + 1n);
            const [param, result] = new TradeInput(TRADER, 3n * WAD, Side.LONG, request).simulate(
                snapshot,
                quote,
                settings
            );

            expect(param.amount).toBe(request);
            expect(result.marginAdjusted).toBe(false);
            expect(result.postPosition.size).toBe(-3n * WAD);
            expect(result.postPosition.balance).toBe(30n * WAD - quote.quotation.fee - paid);
            expect(snapshot.amm.involvedFund).toBe(cash);
        }
    );

    it('applies the position withdrawal limit before the market cash cap on a partial close', () => {
        const snapshot = buildSnapshot({
            position: new Position(5n * WAD, -6n * WAD, 6n * WAD, 0n, 0n),
            tradingFeeRatio: 0,
            protocolFeeRatio: 0,
            ammOverrides: { involvedFund: WAD },
        });
        const quote = buildQuotation(snapshot, 3n * WAD);
        const input = new TradeInput(TRADER, 3n * WAD, Side.LONG, -5n * WAD);
        const settings = { deadlineSeconds: 600, slippageBps: 0, leverageWad: 3n * WAD };
        expect(() => input.simulate(snapshot, quote, new UserSetting({ ...settings, strictMode: true }))).toThrow(
            'Withdrawal amount exceeds maximum withdrawable margin'
        );

        const [param, result] = input.simulate(snapshot, quote, new UserSetting(settings));
        // Of the requested 5, IMR reserves 0.3 for the remaining 3 units. Gate can only credit 1.
        expect(param.amount).toBe(-(47n * WAD) / 10n);
        expect(result.marginAdjusted).toBe(true);
        expect(result.postPosition.balance).toBe(4n * WAD);
    });

    it('pulls rounded MMR shortfall on underwater partial close in reduceOnly mode and allows closing after IMR raise', () => {
        // Remaining size = 6 WAD, MMR = 5% => mmrRequirement = 0.30 WAD.
        // Pre-equity = 0.299999999999999999 WAD (1 wei short of 0.30 WAD) -> pulls 1 USDC atom (10^12 WAD)!
        const underwaterPos = new Position(300_000_000_000_000_000n - 1n, 10n * WAD, 10n * WAD, 0n, 0n);
        const snapshot = buildSnapshot({
            position: underwaterPos,
            imr: 2000, // Market raised IMR to 20% (5x max), while userSetting still has 10x!
            mmr: 500,
            ammTick: 0,
            markPrice: WAD,
            benchmarkPrice: WAD,
        });
        const quote = buildQuotation(snapshot, -4n * WAD, { entryNotional: 4n * WAD, fee: 0n });
        const staleHighLeverageSetting = new UserSetting({
            deadlineSeconds: 600,
            slippageBps: 0,
            leverageWad: 10n * WAD,
        });

        const [param, sim] = TradeInput.forClose(TRADER, 4n * WAD, Side.SHORT).simulate(
            snapshot,
            quote,
            staleHighLeverageSetting
        );
        expect(param.amount).toBe(USDC_SCALER);
        expect(sim.postPosition.isMmrSafe(snapshot.amm, snapshot.instrumentSetting.mmr, WAD)).toBe(true);
    });

    it('enforces ForbidNegativeAdjust using post-swap fair price when marginDelta < 0', () => {
        const position = new Position(5n * WAD, 10n * WAD, 10n * WAD, 0n, 0n);
        // Pre-swap fair == mark == WAD, but post-swap fair moves 12% away from mark (> 10% IMR),
        // while benchmark matches post-swap fair so trade deviation check passes.
        const postFair = (112n * WAD) / 100n;
        const snapshot = buildSnapshot({
            position,
            imr: 1000, // 10%
            mmr: 2000, // 20% so benchmark deviation passes
            ammTick: 0,
            markPrice: WAD,
            benchmarkPrice: postFair,
        });
        const quote = buildQuotation(snapshot, -4n * WAD, {
            entryNotional: 4n * WAD,
            fee: 0n,
            sqrtPostFairPX96: wadToSqrtX96(postFair),
            postTick: 1133,
        });
        const setting5x = new UserSetting({ deadlineSeconds: 600, slippageBps: 0, leverageWad: 5n * WAD });

        expect(() => new TradeInput(TRADER, 4n * WAD, Side.SHORT).simulate(snapshot, quote, setting5x)).toThrow(
            'ForbidNegativeAdjust'
        );
        // Meanwhile reduceOnly partial close has marginDelta = 0 and succeeds without hitting ForbidNegativeAdjust!
        const [reduceParam] = TradeInput.forClose(TRADER, 4n * WAD, Side.SHORT).simulate(snapshot, quote, setting5x);
        expect(reduceParam.amount).toBe(0n);
    });

    it('separates equity(..., increase = true) from maxWithdrawable with fundingFee and socialLoss', () => {
        const snapshot = buildSnapshot({
            imr: 1000, // 10%
            ammTick: 0,
            markPrice: 120n * WAD, // +20 WAD pricePnl on 1 WAD LONG entered at 100 WAD
            ammOverrides: {
                longSocialLossIndex: 5n * WAD, // 5 WAD socialLoss
                longFundingIndex: -2n * WAD, // -2 WAD fundingFee
            },
        });
        const pos = new Position(30n * WAD, 1n * WAD, 100n * WAD, 0n, 0n);

        // pricePnl = +20, socialLoss = 5 => pricePnl - socialLoss = +15 > 0 => unrealizedLoss = 0
        // equity(..., true) = balance (30) + 0 + fundingFee (-2) = 28 WAD
        expect(pos.equity(snapshot.amm, 120n * WAD, true)).toBe(28n * WAD);
        // full equity(..., false) = 30 + 20 - 2 - 5 = 43 WAD
        expect(pos.equity(snapshot.amm, 120n * WAD, false)).toBe(43n * WAD);

        // maxWithdrawable (`LibPosition.maxWithdrawableMargin`):
        // unrealizedLoss = -socialLoss (-5) + min(0, +20) = -5
        // imRequirement = 120 * 10% = 12 WAD
        // withdrawable = 30 - 5 - 2 - 12 = 11 WAD (NOT 28 - 12 = 16 WAD!)
        expect(pos.maxWithdrawable(snapshot.amm, 1000, 120n * WAD)).toBe(11n * WAD);
    });
});

describe('S3.3 AdjustInput PositionNotExist, updateAmmFundingIndex, and funding/socialLoss realization', () => {
    it('keeps the withdrawal request but settles only available whole quote units across adjustments', () => {
        const mark = 1_400n * WAD;
        const snapshot = buildSnapshot({
            position: new Position(200n * WAD, WAD, mark, 0n, 0n),
            ammSqrtPX96: wadToSqrtX96(mark),
            markPrice: mark,
            ammOverrides: {
                involvedFund: 402n * WAD + 1n,
                longFundingIndex: 450n * WAD,
                longSocialLossIndex: 5n * WAD,
            },
        });
        const settings = new UserSetting({ deadlineSeconds: 600, slippageBps: 0, leverageWad: 8n * WAD });
        const [request, first] = new AdjustInput(TRADER, 450n * WAD, false).simulate(snapshot, settings);
        expect(request.net).toBe(-450n * WAD);
        // 200 + 450 funding - 5 social loss - 402 paid. The sub-atom remainder stays in the market.
        expect(first.postPosition.balance).toBe(243n * WAD);
        expect(first.updatedAmm.involvedFund).toBe(1n);
        expect(snapshot.amm.involvedFund).toBe(402n * WAD + 1n);
        expect(snapshot.portfolio.position.balance).toBe(200n * WAD);

        const next = snapshot.with({
            amm: first.updatedAmm,
            portfolio: { ...snapshot.portfolio, position: first.postPosition },
        });
        const [target, second] = new AdjustInput(TRADER).simulate(next, settings);
        // The 8x target requires 175, but no further whole quote unit can be paid.
        expect(target.net).toBe(-68n * WAD);
        expect(second.postPosition).toEqual(first.postPosition);
        expect(second.updatedAmm.involvedFund).toBe(1n);
    });

    it('keeps withdrawal validation ahead of the market cash cap', () => {
        const snapshot = buildSnapshot({
            position: new Position(2n * WAD, 10n * WAD, 10n * WAD, 0n, 0n),
            ammOverrides: { involvedFund: 0n },
        });
        const settings = new UserSetting({ deadlineSeconds: 600, slippageBps: 0, leverageWad: 5n * WAD });
        expect(() => new AdjustInput(TRADER, WAD + 1n, false).simulate(snapshot, settings)).toThrow(
            'Withdrawal for margin adjustment exceeds maximum withdrawable margin'
        );
    });

    it('throws PositionNotExist when adjusting an empty position', () => {
        const snapshot = buildSnapshot({ position: Position.empty() });
        const setting = new UserSetting({ deadlineSeconds: 600, slippageBps: 0, leverageWad: 3n * WAD });

        expect(() => new AdjustInput(TRADER, 10n * WAD, true).simulate(snapshot, setting)).toThrow('PositionNotExist');
    });

    it('advances AMM funding index, realizes funding + socialLoss, and rounds deposit up to quote atoms', () => {
        const position = new Position(20n * WAD, 2n * WAD, 200n * WAD, 0n, 0n);
        // Fair > Mark so longs pay shorts over 8 hours (1 full funding interval)
        const fairPrice = 102n * WAD;
        const markPrice = 100n * WAD;
        const snapshot = buildSnapshot({
            decimals: 6,
            position,
            ammSqrtPX96: wadToSqrtX96(fairPrice),
            markPrice,
            benchmarkPrice: markPrice,
            ammOverrides: {
                timestamp: 1_700_000_000,
                longSocialLossIndex: 1n * WAD, // 2 WAD social loss on size = 2 WAD
                totalLong: 10n * WAD,
                totalShort: 10n * WAD,
            },
            blockTimestamp: 1_700_000_000 + 8 * 3600,
        });
        const setting = new UserSetting({ deadlineSeconds: 600, slippageBps: 0, leverageWad: 3n * WAD });

        const updatedAmm = snapshot.updateAmmFundingIndex();
        expect(updatedAmm.longFundingIndex).toBeLessThan(0n);

        // Deposit 1 wei WAD -> rounds up to 1 USDC atom (10^12 WAD)
        const [adjustParam, adjustSim] = new AdjustInput(TRADER, 1n, true).simulate(snapshot, setting);
        expect(adjustParam.net).toBe(USDC_SCALER);
        expect(adjustSim.postPosition.entryFundingIndex).toBe(updatedAmm.longFundingIndex);
        expect(adjustSim.postPosition.entrySocialLossIndex).toBe(1n * WAD);

        const expectedFunding = wmulInt(updatedAmm.longFundingIndex, 2n * WAD); // negative
        expect(adjustSim.postPosition.balance).toBe(20n * WAD + expectedFunding - 2n * WAD + USDC_SCALER);
        expect(adjustSim.updatedAmm).toEqual({ ...updatedAmm, involvedFund: updatedAmm.involvedFund + USDC_SCALER });
        // Post-adjust metrics on adjustSim.updatedAmm must not double-accrue or reverse funding
        expect(adjustSim.postPosition.fundingFee(adjustSim.updatedAmm)).toBe(0n);
        expect(adjustSim.postPosition.socialLoss(adjustSim.updatedAmm)).toBe(0n);
    });
});

describe('S3.4 CrossLimitOrderInput tighter limitTick and opt-in allowMarketOnly', () => {
    it('computes tighter limitTick before TradeInput margin sizing and validates strike <= limitPrice', () => {
        const snapshot = buildSnapshot({ ammTick: 0, markPrice: WAD, benchmarkPrice: WAD, decimals: 18 });
        // targetTick = 10, while slippage = 100 bps (~tick 99) -> tighter limitTick for LONG is targetTick (10)!
        const targetTick = 10;
        const userSetting = new UserSetting({ deadlineSeconds: 600, slippageBps: 100, leverageWad: 5n * WAD });
        const input = new CrossLimitOrderInput(TRADER, Side.LONG, 5n * WAD, targetTick);

        const goodQuote = buildQuotation(snapshot, 2n * WAD, {
            entryNotional: 2n * contractTickToWad(5),
            postTick: 15,
            sqrtPostFairPX96: tickToSqrtX96(15),
        });
        const twoLeg = input.simulate(snapshot, goodQuote, userSetting);
        expect(twoLeg.tradeParam.limitTick).toBe(targetTick);

        // Compare against unrestricted TradeInput which would pick slippage tick (~105 > 10) and larger worst-case margin
        const [unrestrictedParam] = new TradeInput(TRADER, 2n * WAD, Side.LONG).simulate(
            snapshot,
            goodQuote,
            userSetting
        );
        expect(unrestrictedParam.limitTick).toBeGreaterThan(targetTick);
        expect(twoLeg.tradeParam.amount).toBeLessThan(unrestrictedParam.amount);

        // Quoted strike above targetTick limitPrice must fail TradeSlippage
        const badStrikeQuote = buildQuotation(snapshot, 2n * WAD, {
            entryNotional: 2n * contractTickToWad(12),
            postTick: 15,
            sqrtPostFairPX96: tickToSqrtX96(15),
        });
        expect(() => input.simulate(snapshot, badStrikeQuote, userSetting)).toThrow('TradeSlippage');
    });

    it('preserves two-leg error by default and supports allowMarketOnly at equality and < sizeToTarget at same block', async () => {
        const snapshot = buildSnapshot({
            ammTick: 0,
            markPrice: WAD,
            benchmarkPrice: WAD,
            blockHeight: 9_999_123,
        });
        const userSetting = new UserSetting({ deadlineSeconds: 600, slippageBps: 50, leverageWad: 3n * WAD });
        const unpinnedTarget = buildQuotation(snapshot, 4n * WAD, {
            entryNotional: 4n * contractTickToWad(5),
            postTick: 11,
            sqrtPostFairPX96: tickToSqrtX96(11),
        });

        const quoteToTarget = new QuotationWithSize(
            unpinnedTarget.size,
            unpinnedTarget.quotation,
            BigInt(snapshot.blockInfo.height)
        );

        // 1. Default without allowMarketOnly still throws when totalBase <= sizeToTarget
        const equalInput = new CrossLimitOrderInput(TRADER, Side.LONG, 4n * WAD, 10);
        expect(() => equalInput.simulate(snapshot, quoteToTarget, userSetting)).toThrow(
            'No remaining size for limit order after market trade'
        );

        // 2. At equality (`4 == 4`), allowMarketOnly reuses quotationWithSize with zero RPC calls
        const readContract = jest.fn();
        const rpcConfig: RpcConfig = {
            chainId: 8453,
            publicClient: { readContract } as unknown as PublicClient,
            observer: { address: zeroAddress, version: 'legacy' },
        };
        const apiConfig = { chainId: 8453 };
        const unknownHeight = snapshot.with({ blockInfo: { ...snapshot.blockInfo, height: 0 } });
        const equalResult = await equalInput.simulateWithInquire(unknownHeight, quoteToTarget, userSetting, apiConfig, {
            limitStabilityFeeRatio: 120,
        });
        expect(readContract).not.toHaveBeenCalled();
        expect(equalResult.isMarketOnly).toBe(true);
        if (equalResult.isMarketOnly) {
            expect(equalResult.tradeParam.size).toBe(4n * WAD);
            expect(equalResult.tradeParam.limitTick).toBe(10);
            expect(equalResult.tradeParam.limitStabilityFeeRatio).toBe(120);
            expect(equalResult.marketQuotation).toBe(quoteToTarget);
            expect(equalResult.placeParam).toBeUndefined();
        }

        // 3. When totalBase < sizeToTarget (`2.5 < 4`), simulateWithInquire re-quotes exact totalBase at snapshot.blockInfo.height
        //    - Legacy Observer (Base 8453): calls `Instrument.inquire(expiry, signedTotalBase)` at `blockNumber`
        //    - Current Observer (Monad 143): calls `Observer.inquireByBase(instrument, expiry, signedTotalBase)` at `blockNumber`
        const smallerInput = new CrossLimitOrderInput(TRADER, Side.LONG, 2_500_000_000_000_000_000n, 10);
        const exactSmallerQuote: Quotation = {
            ...quoteToTarget.quotation,
            entryNotional: wmul(contractTickToWad(3), 2_500_000_000_000_000_000n),
            postTick: 6,
            sqrtPostFairPX96: tickToSqrtX96(6),
        };
        await expect(smallerInput.simulateWithInquire(snapshot, quoteToTarget, userSetting, apiConfig)).rejects.toThrow(
            'Market-only re-quoting requires RpcConfig with a positive mined snapshot.blockInfo.height'
        );
        await expect(
            smallerInput.simulateWithInquire(unknownHeight, quoteToTarget, userSetting, rpcConfig)
        ).rejects.toThrow('positive mined snapshot.blockInfo.height');
        // Pending snapshot with positive unmined height must NOT re-quote via blockNumber
        const pendingSnap = snapshot.with({ isPendingBlock: true });
        await expect(
            smallerInput.simulateWithInquire(pendingSnap, quoteToTarget, userSetting, rpcConfig)
        ).rejects.toThrow('positive mined snapshot.blockInfo.height');
        // Stale quotationWithSize must be rejected BEFORE branching on equality reuse
        expect(() =>
            equalInput.simulate(
                snapshot,
                new QuotationWithSize(4n * WAD, { ...quoteToTarget.quotation, mark: WAD + 1n }),
                userSetting,
                {
                    allowMarketOnly: true,
                }
            )
        ).toThrow('Stale or mismatched block on quotationWithSize');
        const explicit = await smallerInput.simulateWithInquire(snapshot, quoteToTarget, userSetting, apiConfig, {
            marketOnlyQuotation: exactSmallerQuote,
        });
        expect(explicit.isMarketOnly).toBe(true);
        expect(readContract).not.toHaveBeenCalled();

        readContract.mockResolvedValueOnce(exactSmallerQuote);

        const smallerLegacyResult = await smallerInput.simulateWithInquire(
            snapshot,
            quoteToTarget,
            userSetting,
            rpcConfig
        );
        expect(readContract).toHaveBeenCalledTimes(1);
        expect(readContract).toHaveBeenCalledWith(
            expect.objectContaining({
                address: INSTRUMENT,
                functionName: 'inquire',
                args: [PERP_EXPIRY, 2_500_000_000_000_000_000n],
                blockNumber: BigInt(snapshot.blockInfo.height),
            })
        );
        expect(smallerLegacyResult.isMarketOnly).toBe(true);
        if (smallerLegacyResult.isMarketOnly) {
            expect(smallerLegacyResult.tradeParam.size).toBe(2_500_000_000_000_000_000n);
            expect(smallerLegacyResult.tradeParam.limitTick).toBe(10);
        }

        const currentRpcConfig: RpcConfig = {
            chainId: 143,
            publicClient: { readContract } as unknown as PublicClient,
            observer: { address: zeroAddress, version: 'current' },
        };
        readContract.mockResolvedValueOnce([
            exactSmallerQuote,
            { timestamp: snapshot.blockInfo.timestamp, height: snapshot.blockInfo.height },
        ]);
        const smallerCurrentResult = await smallerInput.simulateWithInquire(
            snapshot,
            quoteToTarget,
            userSetting,
            currentRpcConfig
        );
        expect(readContract).toHaveBeenCalledTimes(2);
        expect(readContract).toHaveBeenLastCalledWith(
            expect.objectContaining({
                functionName: 'inquireByBase',
                args: [INSTRUMENT, PERP_EXPIRY, 2_500_000_000_000_000_000n],
                blockNumber: BigInt(snapshot.blockInfo.height),
            })
        );
        expect(smallerCurrentResult.isMarketOnly).toBe(true);

        readContract.mockClear();
        readContract.mockResolvedValueOnce([
            1n * WAD,
            { ...quoteToTarget.quotation, postTick: 10 },
            snapshot.blockInfo,
        ]);
        readContract.mockResolvedValueOnce([quoteToTarget.size, quoteToTarget.quotation, snapshot.blockInfo]);
        const staleBoundary = new QuotationWithSize(1n, quoteToTarget.quotation, BigInt(snapshot.blockInfo.height - 1));
        const pinned = await equalInput.simulateWithInquire(snapshot, staleBoundary, userSetting, currentRpcConfig);
        expect(pinned.isMarketOnly).toBe(true);
        expect(readContract.mock.calls.map(([call]) => [call.args[2], call.blockNumber])).toEqual([
            [11, BigInt(snapshot.blockInfo.height)],
            [12, BigInt(snapshot.blockInfo.height)],
        ]);

        for (const change of [
            { tick: 2 },
            { sqrtFairPX96: tickToSqrtX96(2) },
            { mark: WAD + 1n },
            { benchmark: WAD + 1n },
        ]) {
            expect(() =>
                smallerInput.simulate(snapshot, quoteToTarget, userSetting, {
                    allowMarketOnly: true,
                    marketOnlyQuotation: { ...exactSmallerQuote, ...change },
                })
            ).toThrow('Stale or mismatched block on marketOnlyQuotation');
        }

        readContract.mockResolvedValueOnce([{ ...exactSmallerQuote, mark: WAD + 1n }, snapshot.blockInfo]);
        await expect(
            smallerInput.simulateWithInquire(snapshot, quoteToTarget, userSetting, currentRpcConfig)
        ).rejects.toThrow('oracle prices differ from snapshot');
    });
});

describe('S3.5 PairSnapshot wdivUp deviation and Base stabilityFee simulation', () => {
    it('keeps funding indices unchanged when the contract fair price equals mark', () => {
        const snapshot = buildSnapshot({ ammSqrtPX96: Q96, markPrice: WAD });
        const amm = snapshot.updateAmmFundingIndex(snapshot.amm.timestamp + snapshot.instrumentSetting.fundingSeconds);

        expect(amm.longFundingIndex).toBe(snapshot.amm.longFundingIndex);
        expect(amm.shortFundingIndex).toBe(snapshot.amm.shortFundingIndex);
    });

    it('uses wdivUp(max - min, min(fair, benchmark)) matching Oyster.deviationRatioWad', () => {
        // mmr = 500 bps (0.05 WAD). Let benchmark = 100 WAD and postFair < benchmark such that:
        // (benchmark - postFair) / benchmark <= 0.05 (old formula would ALLOW!),
        // while (benchmark - postFair) / postFair > 0.05 (contract wdivUp(diff, min) REVERTS!).
        // Pick postFair = 95.2 WAD: diff = 4.8 WAD.
        // 4.8 / 100 = 0.048 <= 0.05, whereas 4.8 / 95.2 = 0.05042... > 0.05!
        const benchmark = 100n * WAD;
        const postFair = 95_200_000_000_000_000_000n;
        const snapshot = buildSnapshot({
            mmr: 500,
            ammSqrtPX96: wadToSqrtX96(benchmark),
            markPrice: benchmark,
            benchmarkPrice: benchmark,
        });
        const quote = buildQuotation(snapshot, -1n * WAD, {
            benchmark,
            sqrtFairPX96: wadToSqrtX96(benchmark),
            sqrtPostFairPX96: wadToSqrtX96(postFair),
            postTick: -492,
        });

        expect(() => snapshot.validateTradeContext(quote)).toThrow('Trade crosses benchmark with excessive deviation');
    });

    it('distinguishes undefined stabilityFeeRatioParam from 0n and enforces default limitStabilityFeeRatio = 0', () => {
        // Base 10% IMR polynomial: y = 40x - 2 => c = 4000 (40 * 1e18 via * 1e16), d = 200 (2 * 1e18 via * 1e16)
        const packedParam = packStabilityFeeParam(0, 0, 4000, 200);
        const unpacked = extractStabilityFeeRatioParam(packedParam);
        expect(unpacked.c).toBe(40n * WAD);
        expect(unpacked.d).toBe(2n * WAD);

        const benchmark = 100n * WAD;
        const postFair = 106n * WAD; // 6% deviation > 5% MMR => 40 * 0.06 - 2 = 0.40 WAD? Wait: 40x - 2 in ratio?
        // Note in Oyster.sol: c = 40 (packed c = 4 -> 0.04 WAD), d = 2 (packed d = 0 -> wait: 1bp = 1e14 WAD):
        // Let's test exact packed values: packed c = 4 (0.04 WAD), packed d = 0 => temp = 0.06 * 0.04 = 0.0024 WAD = 24 bps!
        const realisticPacked = packStabilityFeeParam(0, 0, 4, 0);
        expect(calcStabilityFeeRatio((6n * WAD) / 100n, extractStabilityFeeRatioParam(realisticPacked))).toBe(24);

        // 1. `stabilityFeeRatioParam === 0n` on Base allows >MMR trade with 0 stability fee
        const zeroParamSnapshot = buildSnapshot({
            decimals: 18,
            imr: 1000,
            mmr: 500,
            markPrice: benchmark,
            benchmarkPrice: benchmark,
            stabilityFeeRatioParam: 0n,
        });
        const postSqrt = wadToSqrtX96(postFair);
        const deviatedQuote = buildQuotation(zeroParamSnapshot, 1n * WAD, {
            benchmark,
            sqrtFairPX96: wadToSqrtX96(benchmark),
            sqrtPostFairPX96: postSqrt,
            entryNotional: 103n * WAD,
            postTick: 583,
        });
        expect(zeroParamSnapshot.validateTradeContext(deviatedQuote)).toBeUndefined();
        expect(zeroParamSnapshot.evaluateTradeStabilityFee(deviatedQuote)).toEqual({
            stabilityFee: 0n,
            stabilityFeeRatio: 0,
            totalFee: deviatedQuote.quotation.fee,
        });

        // Explicit hasStabilityFee: false opt-out enforces hard checkDeviation even when stabilityFeeRatioParam: 0n is present
        const optedOutSnapshot = zeroParamSnapshot.with({ hasStabilityFee: false });
        expect(() => optedOutSnapshot.validateTradeContext(deviatedQuote)).toThrow(
            'Trade would increase price deviation beyond limit'
        );

        // 2. Non-zero `stabilityFeeRatioParam` blocks by default (`limitStabilityFeeRatio = 0`) and succeeds when opted in
        const activeBaseSnapshot = buildSnapshot({
            decimals: 18,
            imr: 1000,
            mmr: 500,
            markPrice: benchmark,
            benchmarkPrice: benchmark,
            stabilityFeeRatioParam: realisticPacked,
        });
        expect(() => activeBaseSnapshot.validateTradeContext(deviatedQuote)).toThrow('TradeStabilityFeeLimit');

        expect(
            activeBaseSnapshot.validateTradeContext(deviatedQuote, undefined, {
                limitStabilityFeeRatio: 30,
            })
        ).toBeUndefined();
        const evalOptIn = activeBaseSnapshot.evaluateTradeStabilityFee(deviatedQuote, {
            limitStabilityFeeRatio: 30,
        });
        expect(evalOptIn.stabilityFeeRatio).toBe(24);
        expect(evalOptIn.stabilityFee).toBe(247_200_000_000_000_000n);
        expect(evalOptIn.totalFee).toBe(deviatedQuote.quotation.fee + 247_200_000_000_000_000n);

        // Verify no double-counting when live Base Observer.inquire already included stabilityFee in quotation.fee
        const alreadyIncludedQuote = new QuotationWithSize(deviatedQuote.size, {
            ...deviatedQuote.quotation,
            fee: evalOptIn.totalFee,
        });
        const evalLiveRpc = activeBaseSnapshot.evaluateTradeStabilityFee(alreadyIncludedQuote, {
            limitStabilityFeeRatio: 30,
        });
        expect(evalLiveRpc.stabilityFee).toBe(evalOptIn.stabilityFee);
        expect(evalLiveRpc.totalFee).toBe(evalOptIn.totalFee);

        // Verify TradeInput exposes stabilityFee and includes it in margin without double-counting
        const userSetting = new UserSetting({ deadlineSeconds: 600, slippageBps: 1000, leverageWad: 5n * WAD });
        const [paramSynthetic, simSynthetic] = new TradeInput(TRADER, 1n * WAD, Side.LONG, undefined, {
            limitStabilityFeeRatio: 30,
        }).simulate(activeBaseSnapshot, deviatedQuote, userSetting);
        const [paramLiveRpc, simLiveRpc] = new TradeInput(TRADER, 1n * WAD, Side.LONG, undefined, {
            limitStabilityFeeRatio: 30,
        }).simulate(activeBaseSnapshot, alreadyIncludedQuote, userSetting);

        expect(simSynthetic.stabilityFee).toBe(evalOptIn.stabilityFee);
        expect(simLiveRpc.stabilityFee).toBe(evalOptIn.stabilityFee);
        expect(paramSynthetic.amount).toBe(paramLiveRpc.amount);
        expect(paramSynthetic.limitStabilityFeeRatio).toBe(30);
        const [page0, page1] = encodeTradeParam(paramSynthetic);
        expect(Number((BigInt(page0) >> 88n) & 0xffffn)).toBe(30);
        expect(decodeTradeParam([page0, page1])).toEqual(paramSynthetic);

        // Bounded max-leverage open with higher limitStabilityFeeRatio (120) budgets worst-case stability fee
        // while still charging actual totalFee in the quoted simulation
        const maxLevSetting = new UserSetting({ deadlineSeconds: 600, slippageBps: 500, leverageWad: 10n * WAD });
        const [openWithCapParam, openWithCapSim] = new TradeInput(TRADER, 1n * WAD, Side.LONG, undefined, {
            limitStabilityFeeRatio: 120,
        }).simulate(activeBaseSnapshot, deviatedQuote, maxLevSetting);
        expect(openWithCapSim.stabilityFee).toBe(evalOptIn.stabilityFee);
        const worsePostFair = 108n * WAD; // 8% deviation -> higher stability fee within 120 bps cap
        const worseFillQuote = buildQuotation(activeBaseSnapshot, 1n * WAD, {
            benchmark,
            sqrtFairPX96: wadToSqrtX96(benchmark),
            sqrtPostFairPX96: wadToSqrtX96(worsePostFair),
            entryNotional: 103n * WAD,
            postTick: 770,
        });
        const worseStabilityEval = activeBaseSnapshot.evaluateTradeStabilityFee(worseFillQuote, {
            limitStabilityFeeRatio: 120,
        });
        expect(worseStabilityEval.stabilityFeeRatio).toBe(32);
        const [, worseOpenSim] = new TradeInput(TRADER, 1n * WAD, Side.LONG, openWithCapParam.amount, {
            limitTick: openWithCapParam.limitTick,
            limitStabilityFeeRatio: 120,
        }).simulate(activeBaseSnapshot, worseFillQuote, maxLevSetting);
        expect(worseOpenSim.postPosition.isImrSafe(activeBaseSnapshot.amm, 1000, true, benchmark)).toBe(true);

        // Verify ContractCallEncoder forwards limitStabilityFeeRatio for both market and cross-limit orders
        const instrumentDeployment = { address: INSTRUMENT, version: 'current' } as const;
        const marketCalldata = contractCallEncoder.encodeMarketOrder({
            instrument: instrumentDeployment,
            expiry: PERP_EXPIRY,
            side: Side.LONG,
            baseQuantity: 1n * WAD,
            margin: paramSynthetic.amount,
            limitTick: paramSynthetic.limitTick,
            userSetting,
            limitStabilityFeeRatio: 120,
        });
        const decodedMarket = decodeFunctionData({ abi: CURRENT_INSTRUMENT_ABI, data: marketCalldata.data });
        expect(decodedMarket.functionName).toBe('trade');
        const [encodedMarketArgs] = decodedMarket.args as readonly [readonly [Hex, Hex]];
        expect(decodeTradeParam(encodedMarketArgs).limitStabilityFeeRatio).toBe(120);

        const crossCalldata = contractCallEncoder.encodeCrossLimitOrder({
            instrument: instrumentDeployment,
            expiry: PERP_EXPIRY,
            side: Side.LONG,
            tradeSize: 1n * WAD,
            tradeMargin: paramSynthetic.amount,
            tradeLimitTick: paramSynthetic.limitTick,
            orderSize: 2n * WAD,
            orderMargin: 1n * WAD,
            orderTick: -50,
            userSetting,
            limitStabilityFeeRatio: 120,
        });
        const decodedCross = decodeFunctionData({ abi: CURRENT_INSTRUMENT_ABI, data: crossCalldata.data });
        expect(decodedCross.functionName).toBe('multicall');
        const [innerCalls] = decodedCross.args as readonly [readonly Hex[]];
        const decodedTradeLeg = decodeFunctionData({ abi: CURRENT_INSTRUMENT_ABI, data: innerCalls[0] });
        const [encodedCrossTradeArgs] = decodedTradeLeg.args as readonly [readonly [Hex, Hex]];
        expect(decodeTradeParam(encodedCrossTradeArgs).limitStabilityFeeRatio).toBe(120);

        // 3. Legacy Base Gate fallback when 5-field QuoteParam omits stabilityFeeRatioParam
        const legacyGateSnapshot = buildSnapshot({
            decimals: 18,
            gate: BASE_LEGACY_GATE,
            markPrice: benchmark,
            benchmarkPrice: benchmark,
        });
        // Provably-zero Base stability fee (`quotation.fee === baseFee` with `entryNotional >= 10_000n`) succeeds above MMR
        expect(legacyGateSnapshot.evaluateTradeStabilityFee(deviatedQuote)).toEqual({
            stabilityFee: 0n,
            stabilityFeeRatio: 0,
            totalFee: deviatedQuote.quotation.fee,
        });
        expect(() => legacyGateSnapshot.validateTradeContext(alreadyIncludedQuote)).toThrow('TradeStabilityFeeLimit');
        const legacyOptIn = legacyGateSnapshot.evaluateTradeStabilityFee(alreadyIncludedQuote, {
            limitStabilityFeeRatio: 30,
        });
        expect(legacyOptIn.stabilityFee).toBe(evalOptIn.stabilityFee);

        // Ambiguous rounded fee without stabilityFeeRatioParam: entryNotional = 1000n, baseFeeRatio = 7 -> baseFee = 1n,
        // fee = 4n corresponds to totalRatio in [31, 40], i.e. stabilityFeeRatio in [24, 33].
        const tinyAmbiguousQuote = buildQuotation(legacyGateSnapshot, 1000n, {
            benchmark,
            sqrtFairPX96: wadToSqrtX96(benchmark),
            sqrtPostFairPX96: postSqrt,
            entryNotional: 1000n,
            fee: 4n,
            postTick: 583,
        });
        expect(() =>
            legacyGateSnapshot.evaluateTradeStabilityFee(tinyAmbiguousQuote, { limitStabilityFeeRatio: 30 })
        ).toThrow('ambiguous rounded stability fee ratio [24, 33] may exceed limit 30');
        expect(
            legacyGateSnapshot.evaluateTradeStabilityFee(tinyAmbiguousQuote, { limitStabilityFeeRatio: 33 })
                .stabilityFeeRatio
        ).toBe(24);

        // Subclass overriding `validateTradeContext(): void` remains type-compatible
        class CustomPairSnapshot extends PairSnapshot {
            public checked = false;
            override validateTradeContext(
                q: QuotationWithSize,
                prePosition?: Position,
                options?: { limitStabilityFeeRatio?: number }
            ): void {
                this.checked = true;
                super.validateTradeContext(q, prePosition, options);
            }
        }
        const subSnap = new CustomPairSnapshot({
            setting: {
                symbol: 'ETH-USDC',
                config: zeroAddress,
                gate: zeroAddress,
                market: zeroAddress,
                quote: zeroAddress,
                decimals: 18,
                param: zeroParamSnapshot.instrumentSetting.quoteParam,
                initialMarginRatio: 1000,
                maintenanceMarginRatio: 500,
                placePaused: false,
                fundingHour: 8,
                disableOrderRebate: false,
            },
            condition: Condition.NORMAL,
            spacing: { pearl: 5, order: 5, range: 50 },
            amm: zeroParamSnapshot.amm,
            priceData: zeroParamSnapshot.priceData,
            portfolio: zeroParamSnapshot.portfolio,
            quoteState: zeroParamSnapshot.quoteState,
            blockInfo: zeroParamSnapshot.blockInfo,
        });
        subSnap.validateTradeContext(deviatedQuote);
        expect(subSnap.checked).toBe(true);
    });

    it.each([Side.LONG, Side.SHORT] as const)(
        'budgets marginForClose for higher stability fee permitted by limitTick and limitStabilityFeeRatio (%s)',
        (closeSide) => {
            const benchmark = 100n * WAD;
            const realisticPacked = packStabilityFeeParam(0, 0, 4, 0); // c = 0.04 WAD, d = 0
            const isBuyClose = closeSide === Side.LONG;
            const positionSize = isBuyClose ? -4n * WAD : 4n * WAD;
            const tradeSize = -positionSize;
            const position = new Position(10n * WAD, positionSize, 400n * WAD, 0n, 0n);
            const snapshot = buildSnapshot({
                decimals: 18,
                imr: 1000,
                mmr: 500, // 5% MMR
                ammSqrtPX96: wadToSqrtX96(benchmark),
                markPrice: benchmark,
                benchmarkPrice: benchmark,
                position,
                stabilityFeeRatioParam: realisticPacked,
            });
            // Initial quote has 0% deviation -> stabilityFeeRatio = 0!
            const initialQuote = buildQuotation(snapshot, tradeSize, {
                benchmark,
                sqrtFairPX96: wadToSqrtX96(benchmark),
                sqrtPostFairPX96: wadToSqrtX96(benchmark),
                entryNotional: 400n * WAD,
            });
            expect(
                snapshot.evaluateTradeStabilityFee(initialQuote, { limitStabilityFeeRatio: 50 }).stabilityFeeRatio
            ).toBe(0);

            // Even with tight slippage (e.g. 4% -> limitTick below 5% MMR), a curve sweep averaging <= limitTick
            // can end at a higher post-trade fair price incurring up to limitStabilityFeeRatio (50 bps).
            const setting = new UserSetting({ deadlineSeconds: 600, slippageBps: 400, leverageWad: 3n * WAD });
            const [closeParam] = TradeInput.forClose(TRADER, 4n * WAD, closeSide, undefined, {
                limitStabilityFeeRatio: 50,
            }).simulate(snapshot, initialQuote, setting);

            const limitFair = contractTickToWad(closeParam.limitTick);
            const boundaryNotional = isBuyClose
                ? (limitFair * (4n * WAD) + (4n * WAD - 1n) / 2n) / WAD
                : (limitFair * (4n * WAD) - (4n * WAD) / 2n + WAD - 1n) / WAD;
            // Post-trade fair price at 12.5% deviation incurs exactly 50 bps stability fee (matching cap = 50)
            const sweptPostFair = isBuyClose ? (1125n * WAD) / 10n : (800n * WAD) / 9n;
            const boundaryQuote = buildQuotation(snapshot, tradeSize, {
                benchmark,
                sqrtFairPX96: wadToSqrtX96(benchmark),
                sqrtPostFairPX96: wadToSqrtX96(sweptPostFair),
                postTick: isBuyClose ? 1178 : -1178,
                entryNotional: boundaryNotional,
            });
            const boundaryEval = snapshot.evaluateTradeStabilityFee(boundaryQuote, { limitStabilityFeeRatio: 50 });
            expect(boundaryEval.stabilityFeeRatio).toBe(50);

            const replayOpts = { limitTick: closeParam.limitTick, limitStabilityFeeRatio: 50 };
            const [, replaySim] = TradeInput.forClose(
                TRADER,
                4n * WAD,
                closeSide,
                closeParam.amount,
                replayOpts
            ).simulate(snapshot, boundaryQuote, setting);
            expect(replaySim.postPosition.size).toBe(0n);
            expect(replaySim.postPosition.balance).toBe(0n);
            expect(() =>
                TradeInput.forClose(TRADER, 4n * WAD, closeSide, closeParam.amount - 1n, replayOpts).simulate(
                    snapshot,
                    boundaryQuote,
                    setting
                )
            ).toThrow('PositionBankrupt');
        }
    );

    it.each([false, true])('includes protocol fees in the uint16 cap (legacy quote fallback: %s)', (legacy) => {
        const makeSnapshot = (protocolFeeRatio: number) =>
            buildSnapshot({
                tradingFeeRatio: 65510,
                protocolFeeRatio,
                ...(legacy
                    ? { gate: BASE_LEGACY_GATE }
                    : { stabilityFeeRatioParam: packStabilityFeeParam(0, 0, 4, 0) }),
            });
        for (const protocolFeeRatio of [1, 2]) {
            const snapshot = makeSnapshot(protocolFeeRatio);
            const quote = buildQuotation(snapshot, WAD, {
                sqrtPostFairPX96: wadToSqrtX96((106n * WAD) / 100n),
                ...(legacy ? { fee: wmulUp(WAD, ratioToWad(65510 + protocolFeeRatio + 24)) } : {}),
            });
            const evaluate = () => snapshot.evaluateTradeStabilityFee(quote, { limitStabilityFeeRatio: 120 });
            if (protocolFeeRatio === 1) {
                expect(evaluate().stabilityFeeRatio).toBe(24);
            } else {
                expect(evaluate).toThrow('total fee ratio overflows uint16');
            }
        }
    });

    it('keeps the final automatic IMR top-up safe at the permitted Base fee with unrealized profit', () => {
        const mark = 100n * WAD;
        const snapshot = buildSnapshot({
            markPrice: mark,
            benchmarkPrice: mark,
            ammSqrtPX96: wadToSqrtX96(mark),
            position: new Position(20n * WAD, 2n * WAD, 150n * WAD, 0n, 0n),
            stabilityFeeRatioParam: packStabilityFeeParam(0, 0, 4, 0),
            decimals: 6,
        });
        const quote = buildQuotation(snapshot, WAD, { entryNotional: mark });
        const settings = new UserSetting({ leverageWad: 10n * WAD, slippageBps: 0, deadlineSeconds: 600 });
        const opts = { limitTick: Number(MAX_INT_24), limitStabilityFeeRatio: 50 };
        const [param, initial] = new TradeInput(TRADER, WAD, Side.LONG, undefined, opts).simulate(
            snapshot,
            quote,
            settings
        );
        expect(initial.marginAdjusted).toBe(true);
        const boundaryQuote = buildQuotation(snapshot, WAD, {
            entryNotional: mark,
            sqrtPostFairPX96: wadToSqrtX96((mark * 1125n) / 1000n),
        });
        expect(snapshot.evaluateTradeStabilityFee(boundaryQuote, opts).stabilityFeeRatio).toBe(50);
        const strict = new UserSetting({
            leverageWad: 10n * WAD,
            slippageBps: 0,
            deadlineSeconds: 600,
            strictMode: true,
        });
        const [replayed, simulation] = new TradeInput(TRADER, WAD, Side.LONG, param.amount, {
            ...opts,
            limitTick: param.limitTick,
        }).simulate(snapshot, boundaryQuote, strict);
        expect(replayed.amount).toBe(param.amount);
        expect(simulation.postPosition.isImrSafe(snapshot.amm, 1000, true, mark)).toBe(true);
    });

    it('budgets bounded buy fee at limitTick even without extra stability fee, honors cap on no-limit, advances amm.timestamp, and bounds tiny Base legacy fees', () => {
        const benchmark = 100n * WAD;
        const snapshot = buildSnapshot({
            decimals: 18,
            imr: 1000,
            mmr: 500,
            tradingFeeRatio: 50,
            markPrice: benchmark,
            benchmarkPrice: benchmark,
            stabilityFeeRatioParam: packStabilityFeeParam(0, 0, 4, 0),
        });
        const baseQuote = buildQuotation(snapshot, 1n * WAD, {
            benchmark,
            sqrtFairPX96: wadToSqrtX96(benchmark),
            sqrtPostFairPX96: wadToSqrtX96(benchmark),
            entryNotional: 100n * WAD,
            postTick: 0,
        });

        // 1. Bounded max-leverage buy with limitStabilityFeeRatio = 0 still budgets worst-case trading fee at limitTick
        const maxLevWithSlippage = new UserSetting({ deadlineSeconds: 600, slippageBps: 500, leverageWad: 10n * WAD });
        const [boundedOpenParam] = new TradeInput(TRADER, 1n * WAD, Side.LONG).simulate(
            snapshot,
            baseQuote,
            maxLevWithSlippage
        );
        const worstBuyNotional = wmul(contractTickToWad(boundedOpenParam.limitTick), 1n * WAD);
        const worstBuyQuote = buildQuotation(snapshot, 1n * WAD, {
            benchmark,
            sqrtFairPX96: wadToSqrtX96(benchmark),
            sqrtPostFairPX96: wadToSqrtX96(benchmark),
            entryNotional: worstBuyNotional,
            postTick: 0,
        });
        const [, worstBuySim] = new TradeInput(TRADER, 1n * WAD, Side.LONG, boundedOpenParam.amount, {
            limitTick: boundedOpenParam.limitTick,
        }).simulate(snapshot, worstBuyQuote, maxLevWithSlippage);
        expect(worstBuySim.postPosition.isImrSafe(snapshot.amm, 1000, true, benchmark)).toBe(true);

        // 2. No-limit sentinel (MAX_INT_24) still respects limitStabilityFeeRatio in maxPermittedStabilityFeeRatio
        const noLimitParam = {
            expiry: PERP_EXPIRY,
            size: 1n * WAD,
            amount: 0n,
            limitTick: Number(MAX_INT_24),
            deadline: 1_700_000_600,
        };
        expect(snapshot.maxPermittedStabilityFeeRatio(baseQuote, noLimitParam, 0, { limitStabilityFeeRatio: 50 })).toBe(
            50
        );

        // 3. updateAmmFundingIndex advances amm.timestamp so consecutive calls at the same block don't double-charge funding
        const fundedSnap = buildSnapshot({
            decimals: 18,
            markPrice: WAD,
            benchmarkPrice: WAD,
            ammTick: 100,
            blockTimestamp: 1_700_003_600,
            position: new Position(50n * WAD, 1n * WAD, WAD, 0n, 0n),
        });
        const fundedSnapWithOi = fundedSnap.with({
            amm: { ...fundedSnap.amm, totalLong: 10n * WAD, totalShort: 10n * WAD },
        });
        const [, firstAdjust] = new AdjustInput(TRADER, 1n * WAD, true).simulate(fundedSnapWithOi, maxLevWithSlippage);
        expect(firstAdjust.updatedAmm.timestamp).toBe(1_700_003_600);
        const secondSnap = fundedSnapWithOi.with({
            amm: firstAdjust.updatedAmm,
            portfolio: { ...fundedSnapWithOi.portfolio, position: firstAdjust.postPosition },
        });
        const [, secondAdjust] = new AdjustInput(TRADER, 1n * WAD, true).simulate(secondSnap, maxLevWithSlippage);
        expect(secondAdjust.updatedAmm.longFundingIndex).toBe(firstAdjust.updatedAmm.longFundingIndex);
        expect(secondAdjust.postPosition.balance).toBe(firstAdjust.postPosition.balance + 1n * WAD);

        // 4. Tiny Base legacy trade (entryNotional < 10_000n) with quotation.fee === baseFee applies rounded-fee upper bound
        const legacyBaseSnap = buildSnapshot({
            decimals: 18,
            imr: 1000,
            mmr: 500,
            tradingFeeRatio: 5,
            protocolFeeRatio: 0,
            markPrice: benchmark,
            benchmarkPrice: benchmark,
            gate: BASE_LEGACY_GATE,
        });
        const tinyQuote = buildQuotation(legacyBaseSnap, 1n, {
            benchmark,
            sqrtFairPX96: wadToSqrtX96(benchmark),
            sqrtPostFairPX96: wadToSqrtX96(106n * WAD),
            entryNotional: 100n,
            fee: 1n, // wmulUp(100, 5e14) === 1n, upper-bound total ratio = (1 * 10_000) / 100 = 100 -> max stability = 95
            postTick: 583,
        });
        expect(() => legacyBaseSnap.evaluateTradeStabilityFee(tinyQuote, { limitStabilityFeeRatio: 50 })).toThrow(
            'ambiguous rounded stability fee ratio [0, 95]'
        );
        expect(legacyBaseSnap.evaluateTradeStabilityFee(tinyQuote, { limitStabilityFeeRatio: 95 })).toEqual({
            stabilityFee: 0n,
            stabilityFeeRatio: 0,
            totalFee: 1n,
        });
    });
});
