import { zeroAddress, type Address } from 'viem';
import { AddInput, RemoveInput } from '../../actions/range';
import { BatchOrderSizeDistribution, ScaledLimitOrderInput } from '../../actions/scaledLimitOrder';
import { MAX_SQRT_RATIO, MAX_TICK, MIN_SQRT_RATIO, MIN_TICK, Q96, WAD } from '../../constants';
import {
    MAX_PRICE_WAD,
    MIN_PRICE_WAD,
    mulDiv,
    ratioToWad,
    sqrt,
    sqrtX96ToDisplayWad,
    sqrtX96ToTick,
    sqrtX96ToWad,
    tickToDisplayWad,
    tickToSqrtX96,
    tickToWad,
    wadToSqrtX96,
    wadToTick,
    wdivUp,
    wmulInt,
    wmulUp,
} from '../../math';
import {
    Condition,
    MAX_ORDER_OR_RANGE,
    Order,
    PairSnapshot,
    PERP_EXPIRY,
    Position,
    QuoteType,
    Range,
    Side,
    Status,
    TICK_DELTA_MAX,
    UserSetting,
    type Amm,
    type Portfolio,
    type Setting,
} from '../../types';

const TRADER = '0x0000000000000000000000000000000000001001' as Address;
const INSTRUMENT = '0x0000000000000000000000000000000000002002' as Address;
const USDC_SCALER = 10n ** 12n;

function buildS4Snapshot(options?: {
    decimals?: number;
    imr?: number;
    mmr?: number;
    ammTick?: number;
    ammSqrtPX96?: bigint;
    markPrice?: bigint;
    expiry?: number;
    status?: Status;
    placePaused?: boolean;
    orderSpacing?: number;
    rangeSpacing?: number;
    minMarginAmount?: bigint;
    portfolio?: Portfolio;
    ammOverrides?: Partial<Amm>;
    blockTimestamp?: number;
}): PairSnapshot {
    const expiry = options?.expiry ?? PERP_EXPIRY;
    const ammTick = options?.ammTick ?? 0;
    const ammSqrtPX96 = options?.ammSqrtPX96 ?? tickToSqrtX96(ammTick);
    const markPrice = options?.markPrice ?? tickToWad(ammTick);

    const setting: Setting = {
        symbol: 'ETH-USDC',
        config: zeroAddress,
        gate: zeroAddress,
        market: zeroAddress,
        quote: zeroAddress,
        decimals: options?.decimals ?? 6,
        param: {
            minMarginAmount: options?.minMarginAmount ?? 1n * WAD,
            tradingFeeRatio: 5,
            protocolFeeRatio: 0,
            qtype: QuoteType.STABLE,
            tip: 0n,
        },
        initialMarginRatio: options?.imr ?? 1000, // 10%
        maintenanceMarginRatio: options?.mmr ?? 500, // 5%
        placePaused: options?.placePaused ?? false,
        fundingHour: 8,
        disableOrderRebate: false,
    };

    const amm: Amm = {
        expiry,
        timestamp: 1_700_000_000,
        status: options?.status ?? Status.TRADING,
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
            order: options?.orderSpacing ?? 5,
            range: options?.rangeSpacing ?? 50,
        },
        amm,
        priceData: {
            instrument: INSTRUMENT,
            expiry,
            markPrice,
            spotPrice: markPrice,
            benchmarkPrice: markPrice,
            feeder0: zeroAddress,
            feeder1: zeroAddress,
            feeder0UpdatedAt: 0n,
            feeder1UpdatedAt: 0n,
        },
        portfolio: options?.portfolio ?? PairSnapshot.emptyPortfolio(),
        quoteState: PairSnapshot.emptyQuoteState(zeroAddress, setting.decimals, 'USDC'),
        blockInfo: {
            timestamp: options?.blockTimestamp ?? 1_700_000_000,
            height: 12_345_678,
        },
    });
}

describe('S4.3 math.ts contract-exact LibMath vs display round-trip helpers', () => {
    it('matches LibMath.sqrtX96ToWad, LibMath.wadToSqrtX96, and LibMath.getTickAtSqrtRatio (<= MAX_SQRT_RATIO)', () => {
        expect(sqrtX96ToWad(Q96)).toBe(WAD);
        expect(tickToWad(0)).toBe(WAD);
        expect(tickToWad(MIN_TICK)).toBe(MIN_PRICE_WAD);
        expect(tickToWad(MAX_TICK)).toBe(MAX_PRICE_WAD);

        // Inclusive MAX_SQRT_RATIO upper bound matching LibMath.getTickAtSqrtRatio
        expect(sqrtX96ToTick(MAX_SQRT_RATIO)).toBe(MAX_TICK);
        expect(sqrtX96ToTick(MIN_SQRT_RATIO)).toBe(MIN_TICK);
        expect(() => sqrtX96ToTick(MAX_SQRT_RATIO + 1n)).toThrow('SQRT_RATIO');
        expect(() => sqrtX96ToTick(MIN_SQRT_RATIO - 1n)).toThrow('SQRT_RATIO');

        // Single mulDiv(spot, Q96 * Q96, WAD) before sqrt preserves full 96-bit sub-WAD precision
        const subWadSpot = 3n;
        const expectedContractSqrt = sqrt(mulDiv(subWadSpot, Q96 * Q96, WAD));
        const truncatedLegacySqrt = sqrt(((subWadSpot * Q96) / WAD) * Q96);
        expect(wadToSqrtX96(subWadSpot)).toBe(expectedContractSqrt);
        expect(expectedContractSqrt === truncatedLegacySqrt).toBe(false);

        // CrazySpot bounds
        expect(wadToSqrtX96(0n)).toBe(0n);
        expect(() => wadToSqrtX96(-1n)).toThrow('PRICE_WAD');
        expect(() => wadToSqrtX96(MAX_PRICE_WAD + 1n)).toThrow('PRICE_WAD');
    });

    it.each([MIN_TICK, -50_000, -12_345, -1, 0, 1, 120, 345, 50_000])(
        'round-trips tick %i via tickToDisplayWad -> wadToTick without biasing tick 0',
        (tick) => {
            const displayWad = tickToDisplayWad(tick);
            if (tick === 0) {
                expect(displayWad).toBe(WAD);
            }
            expect(wadToTick(displayWad)).toBe(tick);
            expect(sqrtX96ToDisplayWad(tickToSqrtX96(tick))).toBe(displayWad);
        }
    );
});

describe('S4.1 Range.toPosition, asymmetric Range.minMargin, AddInput & RemoveInput', () => {
    it('computes Range.toPosition with signed wmulInt, no -1n bias, and dated-futures funding index = 0', () => {
        // Construct range entered at tick = 0, removed at tick = 500 (price moved up -> LP is net SHORT, size < 0)
        // Pick fair price with odd wei so wmulInt(negative, fair) vs unsigned wmul differ and no -1n is subtracted
        const range = new Range(100n * WAD, 0n, 50n * WAD, tickToSqrtX96(0), -1000, 1000);
        const removeSqrt = tickToSqrtX96(500);
        const fair = sqrtX96ToWad(removeSqrt);

        const perpSnap = buildS4Snapshot({
            ammTick: 500,
            ammSqrtPX96: removeSqrt,
            ammOverrides: {
                feeIndex: 20_000_000_000_000_000n, // 0.02 WAD per liquidity => 2 WAD fee on 100 WAD liquidity
                longFundingIndex: 111n,
                shortFundingIndex: -222n,
                longSocialLossIndex: 333n,
                shortSocialLossIndex: 444n,
            },
        });
        const perpPos = range.toPosition(perpSnap.amm);

        const entryDeltaBase = range.entryDeltaBase();
        const entryDeltaQuote = range.entryDeltaQuote();
        const removeDeltaBase = range.deltaBase(removeSqrt, tickToSqrtX96(1000));
        const removeDeltaQuote = range.deltaQuote(tickToSqrtX96(-1000), removeSqrt);
        const expectedSize = removeDeltaBase - entryDeltaBase;
        const expectedPnl = wmulInt(expectedSize, fair) + (removeDeltaQuote - entryDeltaQuote);
        const expectedFee = 2n * WAD;

        expect(perpPos.size).toBe(expectedSize);
        expect(perpPos.balance).toBe(expectedFee + 50n * WAD + expectedPnl);
        expect(perpPos.entryFundingIndex).toBe(-222n);
        expect(perpPos.entrySocialLossIndex).toBe(444n);

        // Dated futures (expiry !== PERP_EXPIRY) must leave entryFundingIndex === 0n per LibRange.sol:56-58
        const datedSnap = buildS4Snapshot({
            expiry: 1_800_000_000,
            ammTick: 500,
            ammSqrtPX96: removeSqrt,
            ammOverrides: {
                longFundingIndex: 111n,
                shortFundingIndex: -222n,
            },
        });
        expect(range.toPosition(datedSnap.amm).entryFundingIndex).toBe(0n);
    });

    it('enforces both tickLower and tickUpper in asymmetric Range.minMargin with quote-decimal rounding and forward entryDelta check', () => {
        const sqrtEntry = tickToSqrtX96(0);
        const targetLiquidity = 250n * WAD;
        const imr = 1000; // 10%

        // Lower bound much tighter than upper bound (`tickLower = -1000`, `tickUpper = +8000`)
        const marginLowerTight = Range.minMargin(-1000, 8000, sqrtEntry, targetLiquidity, imr, 6);
        expect(marginLowerTight % USDC_SCALER).toBe(0n);
        const rangeLowerTight = new Range(0n, 0n, 0n, sqrtEntry, -1000, 8000);
        const forwardAtMin = rangeLowerTight.calcEntryDelta(sqrtEntry, marginLowerTight, imr).liquidity;
        const forwardBelowMin = rangeLowerTight.calcEntryDelta(
            sqrtEntry,
            marginLowerTight - USDC_SCALER,
            imr
        ).liquidity;
        expect(forwardAtMin >= targetLiquidity).toBe(true);
        expect(forwardBelowMin < targetLiquidity).toBe(true);

        // Upper bound much tighter than lower bound (`tickLower = -8000`, `tickUpper = +1000`)
        const marginUpperTight = Range.minMargin(-8000, 1000, sqrtEntry, targetLiquidity, imr, 6);
        expect(marginUpperTight % USDC_SCALER).toBe(0n);
        const rangeUpperTight = new Range(0n, 0n, 0n, sqrtEntry, -8000, 1000);
        expect(rangeUpperTight.calcEntryDelta(sqrtEntry, marginUpperTight, imr).liquidity >= targetLiquidity).toBe(
            true
        );
        expect(
            rangeUpperTight.calcEntryDelta(sqrtEntry, marginUpperTight - USDC_SCALER, imr).liquidity < targetLiquidity
        ).toBe(true);
    });

    it('enforces TICK_DELTA_MAX (16096), AddTrivial, RangeOccupied, RangeFull (30), and pullMargin rounding in AddInput', () => {
        const snapshot = buildS4Snapshot({ decimals: 6, imr: 1000, minMarginAmount: 10n * WAD });
        const userSetting = new UserSetting({ deadlineSeconds: 600, slippageBps: 50, leverageWad: 3n * WAD });

        // 1. TICK_DELTA_MAX = 16096
        expect(() => new AddInput(TRADER, 500n * WAD, -16100, 1000).simulate(snapshot, userSetting)).toThrow(
            `AddInvalidTickDelta`
        );
        expect(() => new AddInput(TRADER, 500n * WAD, -1000, 16100).simulate(snapshot, userSetting)).toThrow(
            `AddInvalidTickDelta`
        );
        // Right below TICK_DELTA_MAX (16050 aligned to 50) succeeds with sufficient margin
        const [validMaxParam, validMaxSim] = new AddInput(TRADER, 1000n * WAD + 1n, -16050, 16050).simulate(
            snapshot,
            userSetting
        );
        expect(validMaxParam.tickDeltaLower).toBe(16050);
        expect(validMaxParam.tickDeltaUpper).toBe(16050);
        expect(validMaxParam.amount).toBe(1000n * WAD + USDC_SCALER);
        expect(validMaxSim.range.balance).toBe(1000n * WAD + USDC_SCALER);

        // 2. AddTrivial when liquidity < minLiquidity
        const minLiq = snapshot.instrumentSetting.minLiquidity(snapshot.amm.sqrtPX96);
        const exactMinMargin = Range.minMargin(-1000, 1000, snapshot.amm.sqrtPX96, minLiq, 1000, 6);
        expect(() =>
            new AddInput(TRADER, exactMinMargin - USDC_SCALER, -1000, 1000).simulate(snapshot, userSetting)
        ).toThrow('AddTrivial');

        // 3. RangeOccupied when same [lowerTick, upperTick] already exists
        const occupiedKey = Range.packKey(-1000, 1000);
        const occupiedSnap = snapshot.with({
            portfolio: {
                ...PairSnapshot.emptyPortfolio(),
                rids: [occupiedKey],
                ranges: [new Range(minLiq, 0n, exactMinMargin, snapshot.amm.sqrtPX96, -1000, 1000)],
            },
        });
        expect(() => new AddInput(TRADER, exactMinMargin, -1000, 1000).simulate(occupiedSnap, userSetting)).toThrow(
            'RangeOccupied'
        );

        // 4. RangeFull when portfolio already holds 30 ranges
        const fullRids = Array.from({ length: MAX_ORDER_OR_RANGE }, (_, idx) =>
            Range.packKey(-1000 - idx * 50, 1000 + idx * 50)
        );
        const fullRanges = fullRids.map((rid) => {
            const { tickLower, tickUpper } = Range.unpackKey(rid);
            return new Range(minLiq, 0n, exactMinMargin, snapshot.amm.sqrtPX96, tickLower, tickUpper);
        });
        const fullSnap = snapshot.with({
            portfolio: {
                ...PairSnapshot.emptyPortfolio(),
                rids: fullRids,
                ranges: fullRanges,
            },
        });
        expect(() => new AddInput(TRADER, exactMinMargin, -3000, 3000).simulate(fullSnap, userSetting)).toThrow(
            'RangeFull'
        );
    });

    it('advances AMM funding and realizes funding + socialLoss on existing position in RemoveInput, enforcing PositionBankrupt', () => {
        const range = new Range(50n * WAD, 0n, 10n * WAD, tickToSqrtX96(0), -1000, 1000);
        const rid = Range.packKey(-1000, 1000);
        const existingPos = new Position(20n * WAD, 2n * WAD, 2n * WAD, 0n, 0n);

        // Fair > Mark so longs pay funding over 8 hours, plus 1 WAD socialLoss index => 2 WAD social loss
        const fairSqrt = wadToSqrtX96((102n * WAD) / 100n);
        const snapshot = buildS4Snapshot({
            ammTick: 198,
            ammSqrtPX96: fairSqrt,
            markPrice: WAD,
            blockTimestamp: 1_700_000_000 + 8 * 3600,
            ammOverrides: {
                longSocialLossIndex: 1n * WAD,
                totalLong: 10n * WAD,
                totalShort: 10n * WAD,
            },
            portfolio: {
                ...PairSnapshot.emptyPortfolio(),
                position: existingPos,
                rids: [rid],
                ranges: [range],
            },
        });

        const updatedAmm = snapshot.updateAmmFundingIndex();
        const userSetting = new UserSetting({ deadlineSeconds: 600, slippageBps: 50, leverageWad: 3n * WAD });
        const [, removeSim] = new RemoveInput(TRADER, -1000, 1000).simulate(snapshot, userSetting);

        const expectedRemoved = range.toPosition(updatedAmm);
        const expectedExistingFunding = existingPos.fundingFee(updatedAmm);
        const expectedExistingSocial = 2n * WAD;
        const realizedExisting = new Position(
            existingPos.balance + expectedExistingFunding - expectedExistingSocial,
            existingPos.size,
            existingPos.entryNotional,
            updatedAmm.longSocialLossIndex,
            updatedAmm.longFundingIndex
        );
        const expectedCombined = Position.combine(updatedAmm, expectedRemoved, realizedExisting).position;

        expect(removeSim.removedPosition).toEqual(expectedRemoved);
        expect(removeSim.postPosition).toEqual(expectedCombined);

        // Insolvent full close on remove (range removed at tick=0 => removedPosition.size = 0, existingPos has size = 0? No:
        // let range be removed above tickUpper? Or range has size = -2 WAD canceling +2 WAD existing position with huge socialLoss!)
        const bankruptRange = new Range(0n, 0n, 1n * WAD, tickToSqrtX96(0), -1000, 1000);
        const bankruptPos = new Position(-5n * WAD, 0n, 0n, 0n, 0n);
        const bankruptSnap = buildS4Snapshot({
            ammTick: 0,
            portfolio: {
                ...PairSnapshot.emptyPortfolio(),
                position: bankruptPos,
                rids: [rid],
                ranges: [bankruptRange],
            },
        });
        expect(() => new RemoveInput(TRADER, -1000, 1000).simulate(bankruptSnap, userSetting)).toThrow(
            'PositionBankrupt'
        );
    });
});

describe('S4.2 ScaledLimitOrderInput Broker.sol sizing, no markPriceBuffer, sequential evolution & batchPlaceParam', () => {
    it('matches Broker.calcBatchPlaceOrders wmulInt sizing, ignores markPriceBufferInBps, and returns exact batchPlaceParam', () => {
        // Choose baseQuantity = 10_000_000_000_000_000_007n across 3 FLAT orders (ratios [3333, 3333, 3334]):
        // 10_000_000_000_000_000_007 * 3333 = ...23331 => / 10000 floor = ...002, whereas wmulInt (+5000 / 10000) = ...002;
        // Pick baseQuantity = 10_000_000_000_000_000_002n across [3333, 3333, 3334]:
        // 2 * 3334 = 6668 >= 5000 => floor is ...000, whereas wmulInt rounds half-up to ...001!
        const baseQuantity = 10_000_000_000_000_000_002n;
        const snapshot = buildS4Snapshot({
            decimals: 18,
            imr: 1000,
            orderSpacing: 5,
            minMarginAmount: 1_000_000_000_000_000n,
            ammTick: 0,
            markPrice: WAD,
        });
        const userSettingWithBuffer = new UserSetting({
            deadlineSeconds: 600,
            slippageBps: 50,
            leverageWad: 5n * WAD,
            markPriceBufferInBps: 500, // 5% buffer MUST be ignored by batchPlace!
        });

        const ticks = [-15, -10, -5];
        const sim = new ScaledLimitOrderInput(
            TRADER,
            Side.LONG,
            baseQuantity,
            { ticks },
            BatchOrderSizeDistribution.FLAT
        ).simulate(snapshot, userSettingWithBuffer);

        expect(sim.failures).toEqual([]);
        expect(sim.batchPlaceParam).toEqual({
            expiry: PERP_EXPIRY,
            ticks: [-15, -10, -5],
            ratios: [3333, 3333, 3334],
            size: baseQuantity,
            leverage: 5n * WAD,
            deadline: 1_700_000_600,
        });

        const expectedSize2 = wmulInt(baseQuantity, ratioToWad(3334));
        const floorSize2 = (baseQuantity * 3334n) / 10_000n;
        expect(expectedSize2).toBe(floorSize2 + 1n);
        expect(sim.orders[2]?.param.size).toBe(expectedSize2);

        // Verify exact Broker.sol:92 margin formula without markPriceBufferInBps:
        // max(mark = WAD, tickToWad(-5) < WAD) = WAD => wdivUp(wmulUp(WAD, expectedSize2), 5 * WAD)
        const expectedAmount2 = wdivUp(wmulUp(WAD, expectedSize2), 5n * WAD);
        expect(sim.orders[2]?.param.amount).toBe(expectedAmount2);
    });

    it('evolves occupied ticks and order count sequentially matching Instrument._batchPlace try/catch', () => {
        const existing29Oids = Array.from({ length: MAX_ORDER_OR_RANGE - 1 }, (_, idx) =>
            Order.packKey(-500 - idx * 5, 1)
        );
        const existing29Orders = existing29Oids.map((oid) => {
            const { tick } = Order.unpackKey(oid);
            return new Order(1n * WAD, 2n * WAD, tick, 1);
        });

        // 1. Duplicate aligned tick `[-20, -21 -> -20, -10]`: level 0 succeeds, level 1 fails OrderOccupied, level 2 succeeds
        const dupSnapshot = buildS4Snapshot({
            decimals: 6,
            orderSpacing: 5,
            minMarginAmount: 1_000_000_000_000_000n,
            ammTick: 0,
            markPrice: WAD,
        });
        const setting = new UserSetting({ deadlineSeconds: 600, slippageBps: 50, leverageWad: 5n * WAD });
        const dupResult = new ScaledLimitOrderInput(
            TRADER,
            Side.LONG,
            9n * WAD,
            { ticks: [-20, -21, -10] },
            BatchOrderSizeDistribution.FLAT
        ).simulate(dupSnapshot, setting);

        expect(dupResult.orders[0]).not.toBeNull();
        expect(dupResult.orders[1]).toBeNull();
        expect(dupResult.orders[2]).not.toBeNull();
        expect(dupResult.failures).toEqual([
            expect.objectContaining({
                index: 1,
                tick: -20,
                reason: expect.stringContaining('OrderOccupied'),
            }),
        ]);
        // Exact batchPlaceParam preserves original aligned ticks & ratios without redistributing ratios across survivors
        expect(dupResult.batchPlaceParam.ticks).toEqual([-20, -20, -10]);
        expect(dupResult.batchPlaceParam.ratios).toEqual([3333, 3333, 3334]);

        // 2. Starting with 29 orders: level 0 (30th order) succeeds, level 1 (31st order) fails OrderFull
        const nearFullSnapshot = dupSnapshot.with({
            portfolio: {
                ...PairSnapshot.emptyPortfolio(),
                oids: existing29Oids,
                orders: existing29Orders,
                ordersTaken: existing29Oids.map(() => 0n),
            },
        });
        const nearFullResult = new ScaledLimitOrderInput(
            TRADER,
            Side.LONG,
            6n * WAD,
            { ticks: [-20, -10] },
            BatchOrderSizeDistribution.FLAT
        ).simulate(nearFullSnapshot, setting);

        expect(nearFullResult.orders[0]).not.toBeNull();
        expect(nearFullResult.orders[1]).toBeNull();
        expect(nearFullResult.failures).toEqual([
            expect.objectContaining({
                index: 1,
                tick: -10,
                reason: expect.stringContaining('OrderFull'),
            }),
        ]);
    });
});
