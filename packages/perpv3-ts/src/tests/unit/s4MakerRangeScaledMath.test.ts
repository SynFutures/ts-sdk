import { encodeFunctionData, zeroAddress, type Address } from 'viem';
import { CURRENT_INSTRUMENT_ABI } from '../../abis';
import { contractCallEncoder } from '../../frontend/calldata';
import { encodeBatchPlaceParam } from '../../utils/encode';
import { createObservedSnapshot } from '../../types/snapshot';
import { PlaceInput } from '../../actions/order';
import { AddInput, RemoveInput } from '../../actions/range';
import { BatchOrderSizeDistribution, ScaledLimitOrderInput } from '../../actions/scaledLimitOrder';
import { buildDepthLevels } from '../../utils/depth';
import { getDepthRangeDataByLiquidityDetails } from '../../frontend/chart';
import { MAX_SQRT_RATIO, MAX_TICK, MAX_UINT_128, MIN_SQRT_RATIO, MIN_TICK, Q96, WAD } from '../../constants';
import {
    abs,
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
    wmul,
    wmulInt,
    wmulUp,
} from '../../math';
import {
    Condition,
    ErrorCode,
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
    pearlNonces?: ReadonlyMap<number, number>;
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

    return createObservedSnapshot(
        {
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
        },
        options?.pearlNonces
    );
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

    it('caps the display price at MAX_PRICE_WAD for MAX_TICK', () => {
        expect(sqrtX96ToDisplayWad(MAX_SQRT_RATIO)).toBe(MAX_PRICE_WAD);
        expect(tickToDisplayWad(MAX_TICK)).toBe(MAX_PRICE_WAD);
        expect(wadToTick(MAX_PRICE_WAD)).toBe(MAX_TICK - 1);
    });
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
        expect(() => new AddInput(TRADER, 500n * WAD, -16150, 1000).simulate(snapshot, userSetting)).toThrow(
            `AddInvalidTickDelta`
        );
        expect(() => new AddInput(TRADER, 500n * WAD, -1000, 16150).simulate(snapshot, userSetting)).toThrow(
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

    it.each([
        { ammTick: 3, tickLower: -16100, tickUpper: 16100, lowerTick: -16100, upperTick: 16100 },
        { ammTick: -3, tickLower: -16100, tickUpper: 16100, lowerTick: -16100, upperTick: 16100 },
        { ammTick: 17147, tickLower: 1051, tickUpper: 33249, lowerTick: 1050, upperTick: 33250 },
        { ammTick: -17147, tickLower: -33249, tickUpper: -1051, lowerTick: -33250, upperTick: -1050 },
    ])('rounds capped calldata deltas outward at AMM tick $ammTick', (testCase) => {
        const { ammTick, tickLower, tickUpper, lowerTick, upperTick } = testCase;
        const snapshot = buildS4Snapshot({ ammTick });
        const userSetting = new UserSetting({ deadlineSeconds: 600, slippageBps: 50, leverageWad: 3n * WAD });
        const [param, simulation] = new AddInput(TRADER, 1000n * WAD, tickLower, tickUpper).simulate(
            snapshot,
            userSetting
        );

        expect(param.tickDeltaLower).toBe(TICK_DELTA_MAX);
        expect(param.tickDeltaUpper).toBe(TICK_DELTA_MAX);
        const { rangeSpacing } = snapshot.instrumentSetting;
        expect(Math.floor((ammTick - param.tickDeltaLower) / rangeSpacing) * rangeSpacing).toBe(lowerTick);
        expect(Math.ceil((ammTick + param.tickDeltaUpper) / rangeSpacing) * rangeSpacing).toBe(upperTick);
        expect(simulation.range.tickLower).toBe(lowerTick);
        expect(simulation.range.tickUpper).toBe(upperTick);
    });

    it.each([
        { ammTick: 4, tickLower: -1000, tickUpper: 16150 },
        { ammTick: -4, tickLower: -16150, tickUpper: 1000 },
        { ammTick: 2, tickLower: -950, tickUpper: 1000 },
        { ammTick: -2, tickLower: -1000, tickUpper: 950 },
        { ammTick: 0, tickLower: 0, tickUpper: 1000 },
        { ammTick: 0, tickLower: -1000, tickUpper: 0 },
    ])(
        'rejects unreachable edges [$tickLower, $tickUpper] at AMM tick $ammTick',
        ({ ammTick, tickLower, tickUpper }) => {
            const snapshot = buildS4Snapshot({ ammTick });
            const userSetting = new UserSetting({ deadlineSeconds: 600, slippageBps: 50, leverageWad: 3n * WAD });
            expect(() =>
                new AddInput(TRADER, 1000n * WAD, tickLower, tickUpper).simulate(snapshot, userSetting)
            ).toThrow('AddInvalidTickDelta');
        }
    );

    it.each([3, -3])('accepts an aligned LP edge at the minimum delta at AMM tick %i', (ammTick) => {
        const snapshot = buildS4Snapshot({ ammTick });
        const userSetting = new UserSetting({ deadlineSeconds: 600, slippageBps: 50, leverageWad: 3n * WAD });
        const lowerTick = ammTick > 0 ? -950 : -1000;
        const upperTick = ammTick < 0 ? 950 : 1000;
        const [{ tickDeltaLower, tickDeltaUpper }] = new AddInput(TRADER, 1000n * WAD, lowerTick, upperTick).simulate(
            snapshot,
            userSetting
        );
        expect(Math.min(tickDeltaLower, tickDeltaUpper)).toBe(snapshot.instrumentSetting.minTickDelta);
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

    it('rejects a missing mark before advancing perpetual funding on remove', () => {
        const snapshot = buildS4Snapshot({
            markPrice: 0n,
            blockTimestamp: 1_700_000_000 + 8 * 3600,
            ammOverrides: { openInterests: 50n * WAD },
            portfolio: {
                ...PairSnapshot.emptyPortfolio(),
                position: new Position(20n * WAD, 2n * WAD, 2n * WAD, 0n, 0n),
                rids: [Range.packKey(-1000, 1000)],
                ranges: [new Range(50n * WAD, 0n, 10n * WAD, Q96, -1000, 1000)],
            },
        });
        const updateFunding = jest.spyOn(snapshot, 'updateAmmFundingIndex');
        const userSetting = new UserSetting({ deadlineSeconds: 600, slippageBps: 50, leverageWad: 3n * WAD });

        expect(() => new RemoveInput(TRADER, -1000, 1000).simulate(snapshot, userSetting)).toThrow(
            expect.objectContaining({
                name: 'SimulationError',
                message: 'Mark price unavailable',
                code: ErrorCode.MISSING_MARK_PRICE,
            })
        );
        expect(updateFunding).not.toHaveBeenCalled();

        // Dated futures (expiry !== PERP_EXPIRY) do not read markPrice in Liquidity.remove (Liquidity.sol:114-117)
        const datedZeroMark = buildS4Snapshot({
            expiry: 1_800_000_000,
            markPrice: 0n,
            blockTimestamp: 1_700_000_000 + 8 * 3600,
            portfolio: {
                ...PairSnapshot.emptyPortfolio(),
                rids: [Range.packKey(-1000, 1000)],
                ranges: [new Range(50n * WAD, 0n, 10n * WAD, Q96, -1000, 1000)],
            },
        });
        const [datedRemoveParam, datedRemoveSim] = new RemoveInput(TRADER, -1000, 1000).simulate(
            datedZeroMark,
            userSetting
        );
        expect(datedRemoveParam.expiry).toBe(1_800_000_000);
        expect(datedRemoveSim.removedPosition.balance).toBe(10n * WAD);
        expect(datedRemoveSim.postPosition).toEqual(Position.empty());
    });

    it('matches InstrumentSetting.isRangeTickPairValid with AddInput TICK_DELTA_MAX and rejects uint96 overflow', () => {
        const snapshot = buildS4Snapshot({ ammTick: 0, rangeSpacing: 50, imr: 1000 });
        const { instrumentSetting } = snapshot;
        const userSetting = new UserSetting({ deadlineSeconds: 600, slippageBps: 50, leverageWad: 3n * WAD });

        // Beyond TICK_DELTA_MAX (16096): both isRangeTickPairValid and AddInput reject
        expect(instrumentSetting.isRangeTickPairValid(-16150, 1000, 0)).toBe(false);
        expect(instrumentSetting.isRangeTickPairValid(-1000, 16150, 0)).toBe(false);
        // Outward-aligned edge reachable via tickDelta = 16096 -> alignRangeTickUpper(16096) = 16100
        expect(instrumentSetting.isRangeTickPairValid(-16100, 16100, 0)).toBe(true);
        // Unaligned ticks are rejected by isRangeTickPairValid
        expect(instrumentSetting.isRangeTickPairValid(-1001, 1000, 0)).toBe(false);

        const maxUint96 = (1n << 96n) - 1n;
        expect(() => new AddInput(TRADER, maxUint96 + 1n, -1000, 1000).simulate(snapshot, userSetting)).toThrow(
            expect.objectContaining({
                name: 'ValidationError',
                code: ErrorCode.OVERFLOW,
                message: 'Add margin amount exceeds uint96',
            })
        );

        // AddLiquidityExceedMax: large uint96 margin at low tick overflows MAX_LIQUIDITY_PER_TICK
        const maxAlignedUint96 = maxUint96 - (maxUint96 % 10n ** 12n);
        const lowPriceSnap = buildS4Snapshot({ ammTick: -200_000, rangeSpacing: 50, imr: 1000 });
        expect(() =>
            new AddInput(TRADER, maxAlignedUint96, -201_000, -199_000).simulate(lowPriceSnap, userSetting)
        ).toThrow(
            expect.objectContaining({
                name: 'ValidationError',
                code: ErrorCode.OVERFLOW,
                message: expect.stringContaining('AddLiquidityExceedMax'),
            })
        );
    });
});

describe('Base LP price checks', () => {
    const settings = new UserSetting({ deadlineSeconds: 600, slippageBps: 500, leverageWad: 4n * WAD });

    it.each([
        [-950, -1n],
        [1000, 1n],
    ] as const)('includes aligned tick %i but rejects one wei beyond it', (tick, direction) => {
        const input = new AddInput(TRADER, 1000n * WAD, -949, 999);
        const price = tickToWad(tick);
        const at = (markPrice: bigint) => buildS4Snapshot({ ammTick: 3, markPrice }).with({ chainId: 8453 });
        const [, { range }] = input.simulate(at(price), settings);
        expect([range.tickLower, range.tickUpper]).toEqual([-950, 1000]);
        const outside = at(price + direction);
        expect(() => input.simulate(outside, settings)).toThrow('AddMarkOutOfRange');
        expect(() => input.simulate(outside.with({ chainId: 143 }), settings)).not.toThrow();
    });

    it.each([
        ['below', 95n, -1000, 300],
        ['above', 105n, -300, 1000],
    ] as const)('refills an empty pool with mark 5% %s fair and 3% IMR', (_, percent, lower, upper) => {
        const snapshot = buildS4Snapshot({
            imr: 300,
            mmr: 200,
            markPrice: (percent * WAD) / 100n,
            ammOverrides: { liquidity: 0n, totalLiquidity: 0n },
        }).with({ chainId: 8453 });
        const [param, { range }] = new AddInput(TRADER, 1000n * WAD, lower, upper).simulate(snapshot, settings);
        expect([param.tickDeltaLower, param.tickDeltaUpper]).toEqual([-lower, upper]);
        expect([range.tickLower, range.tickUpper]).toEqual([lower, upper]);
        expect(range.liquidity).toBeGreaterThan(0n);
    });

    it('rejects a range excluding the mark without widening it', () => {
        const snapshot = buildS4Snapshot({ imr: 300, mmr: 200, markPrice: (95n * WAD) / 100n }).with({ chainId: 8453 });
        const narrow = new AddInput(TRADER, 1000n * WAD, -300, 300);
        expect(() => narrow.simulate(snapshot, settings)).toThrow('AddMarkOutOfRange');
    });

    it('allows a covered add with active liquidity but keeps the order and withdrawal price guards', () => {
        const snapshot = buildS4Snapshot({ imr: 300, mmr: 200, markPrice: tickToWad(-500) }).with({ chainId: 8453 });
        const input = new AddInput(TRADER, 1000n * WAD, -1000, 300);
        const [, { range }] = input.simulate(snapshot, settings);
        expect(range.sqrtEntryPX96).toBe(snapshot.amm.sqrtPX96);

        const bid = new PlaceInput(TRADER, -500, 1000n * WAD, Side.LONG);
        expect(() => bid.simulate(snapshot, settings)).toThrow('Fair price deviation too large');
        expect(() => snapshot.validateNegativeAdjustFairDeviation()).toThrow('ForbidNegativeAdjust');
    });

    it('rejects a zero mark on an initialized pool even when spot is available', () => {
        const pool = buildS4Snapshot();
        const snapshot = pool.with({ chainId: 8453, priceData: { ...pool.priceData, markPrice: 0n } });
        const input = new AddInput(TRADER, 1000n * WAD, -1000, 1000);
        expect(() => input.simulate(snapshot, settings)).toThrow(
            expect.objectContaining({
                code: ErrorCode.INVALID_TICK,
                message: expect.stringContaining('AddMarkOutOfRange'),
            })
        );
    });

    it.each([PERP_EXPIRY, 1_700_604_800])('uses the initial mark for a dormant pool with expiry %i', (expiry) => {
        const pool = buildS4Snapshot({ expiry, status: Status.DORMANT, ammSqrtPX96: 0n, markPrice: 0n });
        const snapshot = pool.with({
            chainId: 8453,
            priceData: {
                ...pool.priceData,
                spotPrice: expiry === PERP_EXPIRY ? WAD : 2n * WAD,
                benchmarkPrice: expiry === PERP_EXPIRY ? 2n * WAD : WAD,
            },
        });
        const [param] = new AddInput(TRADER, 1000n * WAD, -1000, 1000).simulate(snapshot, settings);
        expect([param.tickDeltaLower, param.tickDeltaUpper]).toEqual([1000, 1000]);
    });
});

describe('Base limit orders at full fill', () => {
    const settings = new UserSetting({ deadlineSeconds: 600, slippageBps: 0, leverageWad: 10n * WAD });

    // Prices and USDC atom debits from a one-ETH order on each side of tick 72445.
    it.each([
        [Side.LONG, 72440, 1390n, 148174675325479944440n, 148174676n],
        [Side.SHORT, 72450, 1410n, 150425520202660331916n, 150425521n],
        [Side.LONG, 72440, 1410n, 141n * WAD, 141000000n],
        [Side.SHORT, 72450, 1390n, 140057447979733966809n, 140057448n],
    ] as const)('funds side %s at tick %i and mark %s', (side, tick, mark, minimum, atoms) => {
        const snapshot = buildS4Snapshot({ ammTick: 72445, markPrice: mark * WAD }).with({ chainId: 8453 });
        const [param, sim] = new PlaceInput(TRADER, tick, WAD, side).simulate(snapshot, settings);
        expect(param.amount).toBe(atoms * USDC_SCALER);
        expect(sim.order.balance).toBe(param.amount);
        // Broker.place checks the actual pull after rounding up to a whole quote unit.
        expect(() => snapshot.validatePlaceParam({ ...param, amount: minimum - 1n })).not.toThrow();
        expect(() => snapshot.validatePlaceParam({ ...param, amount: param.amount - USDC_SCALER })).toThrow(
            expect.objectContaining({ code: ErrorCode.INVALID_AMOUNT })
        );
        const precise = buildS4Snapshot({ ammTick: 72445, markPrice: mark * WAD, decimals: 18 }).with({
            chainId: 8453,
        });
        expect(new PlaceInput(TRADER, tick, WAD, side).simulate(precise, settings)[0].amount).toBe(minimum);
        expect(() => precise.validatePlaceParam({ ...param, amount: minimum - 1n })).toThrow(/below minimum/);
    });

    it('buffers a bid after including its loss and leaves the other deployment unchanged', () => {
        const state = buildS4Snapshot({ ammTick: 72445, markPrice: 1390n * WAD, decimals: 18 });
        const buffered = new UserSetting({
            deadlineSeconds: 600,
            slippageBps: 0,
            leverageWad: 4n * WAD,
            markPriceBufferInBps: 100,
        });
        const bid = new PlaceInput(TRADER, 72440, WAD, Side.LONG);
        const entry = 1399174675325479944440n;
        const fullFill = (1390n * WAD) / 4n + (entry - 1390n * WAD);
        expect(bid.simulate(state.with({ chainId: 8453 }), buffered)[0].amount).toBe((fullFill * 101n + 99n) / 100n);
        expect(bid.simulate(state.with({ chainId: 143 }), buffered)[0].amount).toBe(((entry / 4n) * 101n + 99n) / 100n);
    });

    it('uses exact IMR at the rounded maximum leverage without changing the trade limit', () => {
        const snapshot = buildS4Snapshot({ ammTick: 5, imr: 333, mmr: 150, decimals: 18, markPrice: WAD }).with({
            chainId: 8453,
        });
        const max = (10_000n * WAD + 332n) / 333n;
        const atLeverage = (leverageWad: bigint) =>
            new UserSetting({ deadlineSeconds: 60, slippageBps: 0, leverageWad });
        const bid = new PlaceInput(TRADER, 0, 10_000n * WAD, Side.LONG);
        expect(snapshot.instrumentSetting.maxLeverage).toBe(max - 1n);
        expect(bid.simulate(snapshot, atLeverage(max))[0].amount).toBe(333n * WAD);
        expect(() => bid.simulate(snapshot, atLeverage(max + 1n))).toThrow(
            expect.objectContaining({ code: ErrorCode.INVALID_LEVERAGE })
        );
    });
});

describe('S4.2 ScaledLimitOrderInput Broker.sol sizing, no markPriceBuffer, sequential evolution & batchPlaceParam', () => {
    it.each([
        [Side.LONG, 1390n, [72440, 72435], [148174676n, 147475298n]],
        [Side.SHORT, 1410n, [72450, 72455], [150425521n, 149725093n]],
    ] as const)('matches the Base batch debits for side %s at mark %s', (side, spot, ticks, atoms) => {
        const snapshot = buildS4Snapshot({ ammTick: 72445, markPrice: spot * WAD }).with({ chainId: 8453 });
        const settings = new UserSetting({
            deadlineSeconds: 600,
            slippageBps: 0,
            leverageWad: 10n * WAD,
            markPriceBufferInBps: 500,
        });
        const input = new ScaledLimitOrderInput(TRADER, side, 2n * WAD, { ticks }, BatchOrderSizeDistribution.FLAT);
        const result = input.simulate(snapshot, settings);
        expect(result.failures).toEqual([]);
        const balances = atoms.map((quantity) => quantity * USDC_SCALER);
        expect(result.orders.map((leg) => leg?.param.amount)).toEqual(balances);
        expect(result.orders.map((leg) => leg?.simulation.order.balance)).toEqual(balances);
        expect(result.batchPlaceParam.ratios).toEqual([5000, 5000]);
        expect(result.batchPlaceParam.leverage).toBe(10n * WAD);
    });

    it('rounds each Base batch size and both notionals independently before applying the leverage', () => {
        const snapshot = buildS4Snapshot({ ammTick: 72445, markPrice: 1390n * WAD, decimals: 18 }).with({
            chainId: 8453,
        });
        const settings = new UserSetting({ deadlineSeconds: 600, slippageBps: 0, leverageWad: 4n * WAD });
        const ticks = [72440, 72435];
        const input = new ScaledLimitOrderInput(
            TRADER,
            Side.LONG,
            2n * WAD + 1n,
            { ticks },
            BatchOrderSizeDistribution.FLAT
        );
        const result = input.simulate(snapshot, settings);
        expect(result.failures).toEqual([]);
        for (const [i, tick] of ticks.entries()) {
            const size = WAD + 1n;
            const entry = (tickToWad(tick) * size + WAD / 2n) / WAD;
            const mark = 1390n * size;
            expect(result.orders[i]?.param.size).toBe(size);
            expect(result.orders[i]?.param.amount).toBe((mark + 3n) / 4n + (entry - mark));
        }
    });

    it('charges the exact Base IMR at the upper leverage endpoint and rejects the next wei before placing any leg', () => {
        const snapshot = buildS4Snapshot({ ammTick: 5, markPrice: WAD, imr: 333, mmr: 150, decimals: 18 }).with({
            chainId: 8453,
        });
        const input = new ScaledLimitOrderInput(
            TRADER,
            Side.LONG,
            20_000n * WAD,
            { ticks: [-5, 0] },
            BatchOrderSizeDistribution.FLAT
        );
        const run = (leverageWad: bigint) =>
            input.simulate(snapshot, new UserSetting({ deadlineSeconds: 60, slippageBps: 0, leverageWad }));
        const max = (10_000n * WAD + 332n) / 333n;
        expect(run(max).orders.map((leg) => leg?.param.amount)).toEqual([333n * WAD, 333n * WAD]);
        expect(() => run(max + 1n)).toThrow(expect.objectContaining({ code: ErrorCode.INVALID_LEVERAGE }));
    });

    it('round-trips aligned display prices through InstrumentSetting and scaled order placement', () => {
        const snapshot = buildS4Snapshot({ ammTick: 0, orderSpacing: 1 });
        const { instrumentSetting } = snapshot;
        const target = instrumentSetting.alignLimitOrderTargetTick(1);
        expect(wadToTick(tickToWad(1))).toBe(0);
        expect(target).toEqual({ alignedTick: 1, alignedPrice: tickToDisplayWad(1) });
        expect(instrumentSetting.alignLimitOrderTargetPrice(target.alignedPrice)).toEqual(target);

        const userSetting = new UserSetting({ deadlineSeconds: 600, slippageBps: 50, leverageWad: 3n * WAD });
        const result = new ScaledLimitOrderInput(
            TRADER,
            Side.SHORT,
            100n * WAD,
            { pricesWad: [target.alignedPrice, tickToDisplayWad(2)] },
            BatchOrderSizeDistribution.FLAT
        ).simulate(snapshot, userSetting);
        expect(result.failures).toEqual([]);
        expect(result.batchPlaceParam.ticks).toEqual([1, 2]);
        expect(result.orders[0]?.param.tick).toBe(1);
    });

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

        const instrument = { address: INSTRUMENT, version: 'current' } as const;
        const preview = { instrument, batchPlaceParam: sim.batchPlaceParam };
        const packed = encodeBatchPlaceParam(sim.batchPlaceParam);
        expect(contractCallEncoder.encodeBatchPlaceScaledLimitOrder(preview)).toEqual({
            to: INSTRUMENT,
            value: 0n,
            data: encodeFunctionData({ abi: CURRENT_INSTRUMENT_ABI, functionName: 'batchPlace', args: [packed] }),
        });
        expect(
            contractCallEncoder.encodeBatchPlaceScaledLimitOrder(preview, { route: 'for', traderAddress: TRADER })
        ).toEqual({
            to: INSTRUMENT,
            value: 0n,
            data: encodeFunctionData({
                abi: CURRENT_INSTRUMENT_ABI,
                functionName: 'batchPlaceFor',
                args: [TRADER, packed],
            }),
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
        expect(dupResult.orders[0]?.simulation.order.nonce).toBeUndefined();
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

        // 2. Without observed pearl nonces, an unclaimed order stays conservatively occupied even when aggregate ordersTaken >= order.size
        //    (Observer._buildPortfolio reports aggregate pearl.taken across all makers on the same nonce).
        //    Observing an advanced nonce releases the tick while all 29 oids still count toward OrderFull (30).
        const nearFullOptions = {
            decimals: 6,
            orderSpacing: 5,
            minMarginAmount: 1_000_000_000_000_000n,
            portfolio: {
                ...PairSnapshot.emptyPortfolio(),
                oids: existing29Oids,
                orders: existing29Orders,
                ordersTaken: existing29Orders.map((order, index) => (index === 0 ? order.size : 0n)),
            },
        };
        const nearFullSnapshot = buildS4Snapshot(nearFullOptions);
        const reusedTick = existing29Orders[0].tick;
        const nearFullInput = new ScaledLimitOrderInput(
            TRADER,
            Side.LONG,
            6n * WAD,
            { ticks: [reusedTick, -10] },
            BatchOrderSizeDistribution.FLAT
        );
        const conservativeResult = nearFullInput.simulate(nearFullSnapshot, setting);
        expect(conservativeResult.orders[0]).toBeNull();
        expect(conservativeResult.orders[1]).toBeNull();
        expect(conservativeResult.failures).toEqual([
            expect.objectContaining({
                index: 0,
                tick: reusedTick,
                reason: expect.stringContaining('OrderOccupied'),
            }),
            expect.objectContaining({
                index: 1,
                tick: -10,
                reason: expect.stringContaining('OrderFull'),
            }),
        ]);

        // Same pearl nonce (1) with aggregate ordersTaken >= order.size MUST still fail OrderOccupied,
        // and disambiguating the nonce lets level 1 succeed into slot 30.
        const sameNonceResult = nearFullInput.simulate(
            buildS4Snapshot({ ...nearFullOptions, pearlNonces: new Map([[reusedTick, 1]]) }),
            setting
        );
        expect(sameNonceResult.orders[0]).toBeNull();
        expect(sameNonceResult.orders[1]?.param.tick).toBe(-10);
        expect(sameNonceResult.failures).toEqual([
            expect.objectContaining({
                index: 0,
                tick: reusedTick,
                reason: expect.stringContaining('OrderOccupied'),
            }),
        ]);

        // Advanced pearl nonce (2 != 1) frees the tick while all 29 unclaimed oids still consume 29/30 slots -> level 1 hits OrderFull
        const advancedNonceResult = nearFullInput.simulate(
            buildS4Snapshot({ ...nearFullOptions, pearlNonces: new Map([[reusedTick, 2]]) }),
            setting
        );

        expect(advancedNonceResult.orders[0]?.param.tick).toBe(reusedTick);
        expect(advancedNonceResult.orders[0]?.simulation.order.nonce).toBe(2);
        expect(advancedNonceResult.orders[1]).toBeNull();
        expect(advancedNonceResult.failures).toEqual([
            expect.objectContaining({
                index: 1,
                tick: -10,
                reason: expect.stringContaining('OrderFull'),
            }),
        ]);
    });

    it.each([-1, 0, 1])('discards a separately observed lower nonce at block offset %i', (blockOffset) => {
        const tick = -20;
        const earlier = buildS4Snapshot({ minMarginAmount: 0n, pearlNonces: new Map([[tick, 6]]) });
        const snapshot = earlier.with({
            blockInfo: { ...earlier.blockInfo, height: earlier.blockInfo.height + blockOffset },
            portfolio: {
                ...PairSnapshot.emptyPortfolio(),
                oids: [Order.packKey(tick, 7)],
                orders: [new Order(WAD, 2n * WAD, tick, 7)],
                ordersTaken: [0n],
            },
        });
        const setting = new UserSetting({ deadlineSeconds: 600, slippageBps: 50, leverageWad: 3n * WAD });
        const input = new ScaledLimitOrderInput(
            TRADER,
            Side.LONG,
            10n * WAD,
            { ticks: [tick, -10] },
            BatchOrderSizeDistribution.FLAT
        );
        const result = input.simulate(snapshot, setting);
        expect(earlier.getPearlNonce(tick)).toBe(6);
        expect(snapshot.getPearlNonce(tick)).toBeUndefined();
        expect(result.failures).toEqual([{ index: 0, tick, reason: expect.stringContaining('OrderOccupied') }]);
        expect(result.orders[1]?.param.tick).toBe(-10);
        expect(result.orders[1]?.simulation.order.nonce).toBeUndefined();
    });

    it.each([-1, 2 ** 24, 0.5])('treats an invalid observed nonce %s as unknown', (nonce) => {
        const snapshot = buildS4Snapshot({ pearlNonces: new Map([[-20, nonce]]) });
        expect(snapshot.getPearlNonce(-20)).toBeUndefined();
    });

    it('reuses a tick when an atomic read observes the uint24 nonce wrapping to zero', () => {
        const tick = -20;
        const lastNonce = 2 ** 24 - 1;
        const snapshot = buildS4Snapshot({
            minMarginAmount: 0n,
            portfolio: {
                ...PairSnapshot.emptyPortfolio(),
                oids: [Order.packKey(tick, lastNonce)],
                orders: [new Order(WAD, 2n * WAD, tick, lastNonce)],
                ordersTaken: [0n],
            },
            pearlNonces: new Map([[tick, 0]]),
        });
        const setting = new UserSetting({ deadlineSeconds: 600, slippageBps: 50, leverageWad: 3n * WAD });
        const input = new ScaledLimitOrderInput(
            TRADER,
            Side.LONG,
            10n * WAD,
            { ticks: [tick, -10] },
            BatchOrderSizeDistribution.FLAT
        );
        const result = input.simulate(snapshot, setting);
        expect(result.failures).toEqual([]);
        expect(result.orders[0]?.simulation.order.nonce).toBe(0);
    });

    it.each([0n, -WAD])('rejects an occupied current nonce with taken size %s', (taken) => {
        const tick = 5;
        const size = -2n * WAD;
        const snapshot = buildS4Snapshot({
            minMarginAmount: 0n,
            portfolio: {
                ...PairSnapshot.emptyPortfolio(),
                oids: [Order.packKey(tick, 1), Order.packKey(tick, 2)],
                orders: [new Order(WAD, size, tick, 1), new Order(WAD, size, tick, 2)],
                ordersTaken: [size, taken],
            },
        });
        const userSetting = new UserSetting({ deadlineSeconds: 600, slippageBps: 50, leverageWad: 3n * WAD });
        const result = new ScaledLimitOrderInput(
            TRADER,
            Side.SHORT,
            10n * WAD,
            { ticks: [tick, 10] },
            BatchOrderSizeDistribution.FLAT
        ).simulate(snapshot, userSetting);

        expect(result.orders[0]).toBeNull();
        expect(result.orders[1]?.param.tick).toBe(10);
        expect(result.failures).toEqual([{ index: 0, tick, reason: expect.stringContaining('OrderOccupied') }]);
    });

    it.each([0n, -1n])('rejects unavailable batch mark price %s with a simulation error', (markPrice) => {
        const snapshot = buildS4Snapshot({ markPrice });
        const userSetting = new UserSetting({ deadlineSeconds: 600, slippageBps: 50, leverageWad: 3n * WAD });
        const input = new ScaledLimitOrderInput(
            TRADER,
            Side.LONG,
            10n * WAD,
            { ticks: [-10, -5] },
            BatchOrderSizeDistribution.FLAT
        );

        expect(() => input.simulate(snapshot, userSetting)).toThrow(
            expect.objectContaining({
                name: 'SimulationError',
                message: 'Mark price unavailable',
                code: ErrorCode.MISSING_MARK_PRICE,
            })
        );
    });

    it('rejects the whole batch when a later level has a uint128 margin overflow', () => {
        const ammTick = 300_000;
        const snapshot = buildS4Snapshot({ ammTick, orderSpacing: 1, decimals: 18 });
        const userSetting = new UserSetting({ deadlineSeconds: 600, slippageBps: 50, leverageWad: WAD });
        const targetSize = (MAX_UINT_128 * WAD) / snapshot.priceData.markPrice;
        const simulate = (baseQuantity: bigint) =>
            new ScaledLimitOrderInput(
                TRADER,
                Side.SHORT,
                baseQuantity,
                { ticks: [ammTick + 1, ammTick + 2] },
                BatchOrderSizeDistribution.UPPER
            ).simulate(snapshot, userSetting);

        expect(simulate(targetSize / 2n).failures).toEqual([]);
        expect(() => simulate(2n * targetSize)).toThrow(
            expect.objectContaining({
                name: 'SimulationError',
                code: ErrorCode.OVERFLOW,
                details: expect.objectContaining({ index: 1 }),
            })
        );
    });

    it.each([0n, 1_000_000_000_000_000n])('inverts half-up order sizing at minimum margin %s', (minMarginAmount) => {
        const snapshot = buildS4Snapshot({ minMarginAmount, decimals: 18 });
        const userSetting = new UserSetting({ deadlineSeconds: 600, slippageBps: 50, leverageWad: 3n * WAD });
        const { minBase, batchPlaceParam } = new ScaledLimitOrderInput(
            TRADER,
            Side.SHORT,
            10n * WAD,
            { ticks: [5, 10, 15] },
            BatchOrderSizeDistribution.FLAT
        ).simulate(snapshot, userSetting);
        const targets = batchPlaceParam.ticks.map((tick) => {
            const minSize = snapshot.instrumentSetting.minOrderSizeAtTick(tick);
            return minSize > 1n ? minSize : 1n;
        });
        const failsMinimum = (total: bigint) =>
            batchPlaceParam.ratios.some((ratio, i) => abs(wmulInt(-total, ratioToWad(ratio))) < targets[i]);

        expect(failsMinimum(minBase)).toBe(false);
        expect(failsMinimum(minBase - 1n)).toBe(true);
    });

    it('rejects signedTotalSize exceeding int128 upfront before previewing levels', () => {
        const snapshot = buildS4Snapshot({ ammTick: 0, orderSpacing: 5, decimals: 18 });
        const userSetting = new UserSetting({ deadlineSeconds: 600, slippageBps: 50, leverageWad: 3n * WAD });
        const maxInt128 = (1n << 127n) - 1n;

        expect(() =>
            new ScaledLimitOrderInput(
                TRADER,
                Side.LONG,
                maxInt128 + 1n,
                { ticks: [-10, -5] },
                BatchOrderSizeDistribution.FLAT
            ).simulate(snapshot, userSetting)
        ).toThrow(
            expect.objectContaining({
                name: 'ValidationError',
                code: ErrorCode.OVERFLOW,
                message: 'Batch order total size exceeds int128',
            })
        );
    });

    it('rejects per-level int96 pearl size overflow and running amm.involvedFund uint128 overflow', () => {
        const snapshot = buildS4Snapshot({ ammTick: 0, orderSpacing: 5, decimals: 18 });
        const userSetting = new UserSetting({ deadlineSeconds: 600, slippageBps: 50, leverageWad: 3n * WAD });

        // Flat two-level batch with total size 2^96 - 1 -> per-level wmulInt = 2^95 > MAX_INT_96
        const int96OverflowBatch = new ScaledLimitOrderInput(
            TRADER,
            Side.LONG,
            (1n << 96n) - 1n,
            { ticks: [-10, -5] },
            BatchOrderSizeDistribution.FLAT
        ).simulate(snapshot, userSetting);
        expect(int96OverflowBatch.orders).toEqual([null, null]);
        expect(int96OverflowBatch.failures).toEqual([
            expect.objectContaining({ index: 0, tick: -10, reason: expect.stringContaining('int96') }),
            expect.objectContaining({ index: 1, tick: -5, reason: expect.stringContaining('int96') }),
        ]);

        // Running amm.involvedFund overflow: level 0 fits within uint128, level 1 overflows involvedFund
        const perLevelMargin = wdivUp(wmulUp(WAD, 5n * WAD), 3n * WAD);
        const nearFullFundSnap = buildS4Snapshot({
            ammTick: 0,
            orderSpacing: 5,
            decimals: 18,
            minMarginAmount: 1_000_000_000_000_000n,
            ammOverrides: { involvedFund: MAX_UINT_128 - perLevelMargin },
        });
        const fundBatch = new ScaledLimitOrderInput(
            TRADER,
            Side.LONG,
            10n * WAD,
            { ticks: [-10, -5] },
            BatchOrderSizeDistribution.FLAT
        ).simulate(nearFullFundSnap, userSetting);
        expect(fundBatch.orders[0]?.param.tick).toBe(-10);
        expect(fundBatch.orders[1]).toBeNull();
        expect(fundBatch.failures).toEqual([
            expect.objectContaining({ index: 1, tick: -5, reason: expect.stringContaining('involvedFund') }),
        ]);
    });

    it('returns display targetPrice on Order while keeping contract tickToWad for value and margin', () => {
        const order = new Order(100n * WAD, 10n * WAD, 1, 0);
        expect(order.targetPrice).toBe(tickToDisplayWad(1));
        expect(order.targetPrice).not.toBe(tickToWad(1));
        expect(order.value).toBe(wmul(tickToWad(1), 10n * WAD));
        expect(order.marginForLeverage(WAD, 5n * WAD)).toBe(wdivUp(wmulUp(tickToWad(1), 10n * WAD), 5n * WAD));
    });

    it.each([true, false])(
        'includes the final AMM interval and resting order with a partial last bucket (asks=%s)',
        (right) => {
            const liquidity = 1_000_000n * WAD;
            const endTick = right ? 2 : -2;
            const end = tickToSqrtX96(endTick);
            const delta = (from: bigint, to: bigint) => {
                const numerator = liquidity * Q96 * abs(to - from);
                const denominator = from * to;
                return right ? numerator / denominator : (numerator + denominator - 1n) / denominator;
            };
            const first = right ? tickToSqrtX96(1) : Q96;
            const ammBase = delta(Q96, first) + delta(first, end);
            const noOrder = buildDepthLevels(Q96, liquidity, 0, 2, new Map(), 5, 1, 0, right);
            expect(noOrder).toEqual([{ tick: endTick, price: tickToWad(endTick), baseQuantity: ammBase }]);
            const pearls = new Map([[endTick, { liquidityNet: 0n, left: right ? -WAD : WAD }]]);
            expect(buildDepthLevels(Q96, liquidity, 0, 2, pearls, 5, 1, 0, right)[0]?.baseQuantity).toBe(ammBase + WAD);
        }
    );

    it('preserves ask/bid depth and boundary resting order quantity in getDepthRangeDataByLiquidityDetails', () => {
        const ammTick = 49;
        const baseLiquidityDetails = {
            amm: { sqrtPX96: tickToSqrtX96(ammTick), tick: ammTick, liquidity: 1_000_000n * WAD },
            tids: [-100, 50],
            blockInfo: { height: 1, timestamp: 1 },
            length: 10,
            size: 1,
            stepRatio: 1,
            tickDelta: 150,
        };
        const depthWithoutOrder = getDepthRangeDataByLiquidityDetails(
            {
                ...baseLiquidityDetails,
                pearls: [
                    { liquidityNet: 0n, left: 0n },
                    { liquidityNet: 0n, left: 0n },
                ],
                tick2Pearl: new Map([
                    [-100, { liquidityNet: 0n, left: 0n }],
                    [50, { liquidityNet: 0n, left: 0n }],
                ]),
            },
            1,
            1
        );
        const depth = getDepthRangeDataByLiquidityDetails(
            {
                ...baseLiquidityDetails,
                pearls: [
                    { liquidityNet: 0n, left: 0n },
                    { liquidityNet: 0n, left: -2n * WAD },
                ],
                tick2Pearl: new Map([
                    [-100, { liquidityNet: 0n, left: 0n }],
                    [50, { liquidityNet: 0n, left: -2n * WAD }],
                ]),
            },
            1,
            1
        );

        expect(depth.right.map((level) => level.tick)).toEqual([50]);
        expect(depth.left.map((level) => level.tick)).toEqual([48, 47]);
        expect(depth.right[0]!.base - depthWithoutOrder.right[0]!.base).toBeCloseTo(2, 12);

        // Adding a 1-base ask at endTick when size > tickDelta increases depth by exactly 1 WAD (no extra AMM interval)
        const baseAt0 = {
            amm: { sqrtPX96: tickToSqrtX96(0), tick: 0, liquidity: 1_000_000n * WAD },
            tids: [-3, 2],
            blockInfo: { height: 1, timestamp: 1 },
            length: 1,
            size: 5,
            stepRatio: 1,
            tickDelta: 2,
        };
        const noOrderAt2 = getDepthRangeDataByLiquidityDetails(
            {
                ...baseAt0,
                pearls: [
                    { liquidityNet: 0n, left: 0n },
                    { liquidityNet: 0n, left: 0n },
                ],
                tick2Pearl: new Map([
                    [-3, { liquidityNet: 0n, left: 0n }],
                    [2, { liquidityNet: 0n, left: 0n }],
                ]),
            },
            5,
            1
        );
        const with1AskAt2 = getDepthRangeDataByLiquidityDetails(
            {
                ...baseAt0,
                pearls: [
                    { liquidityNet: 0n, left: 0n },
                    { liquidityNet: 0n, left: -1n * WAD },
                ],
                tick2Pearl: new Map([
                    [-3, { liquidityNet: 0n, left: 0n }],
                    [2, { liquidityNet: 0n, left: -1n * WAD }],
                ]),
            },
            5,
            1
        );
        expect(with1AskAt2.right[0]!.base - noOrderAt2.right[0]!.base).toBeCloseTo(1, 12);

        // Authorized liquidators can batch-place while placePaused is true.
        const pausedSnap = buildS4Snapshot({
            ammTick: 0,
            orderSpacing: 5,
            minMarginAmount: 1_000_000_000_000_000n,
            placePaused: true,
            pearlNonces: new Map([[-10, 3]]),
        });
        const liquidatorSetting = new UserSetting({ deadlineSeconds: 600, slippageBps: 50, leverageWad: 5n * WAD });
        const pausedBatch = new ScaledLimitOrderInput(
            TRADER,
            Side.LONG,
            6n * WAD,
            { ticks: [-10, -5] },
            BatchOrderSizeDistribution.FLAT
        );
        expect(() => pausedBatch.simulate(pausedSnap, liquidatorSetting)).toThrow('Placing orders is paused');
        const liqResult = pausedBatch.simulate(pausedSnap, liquidatorSetting, { isAuthorizedLiquidator: true });
        expect(liqResult.failures).toEqual([]);
        expect(liqResult.orders[0]?.simulation.order.nonce).toBe(3);
    });
});
