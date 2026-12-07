import type { Address } from 'viem';
import {
    abs,
    mulDiv,
    ratioToWad,
    sqrtX96ToTick,
    tickToSqrtX96,
    tickToWad,
    wadToTick,
    wdiv,
    wdivUp,
    wmul,
    wmulDown,
} from '../math';
import {
    DEFAULT_DEADLINE_SECONDS,
    DEFAULT_FUNDING_HOUR,
    MAX_TICK,
    MIN_SQRT_RATIO,
    MAX_SQRT_RATIO,
    MAX_UINT_16,
    MAX_UINT_24,
    MAX_UINT_64,
    MIN_TICK,
    ONE_RATIO,
    Q96,
    RATIO_BASE,
    RATIO_SCALER,
    WAD,
} from '../constants';
import { tickToDisplayWad } from '../math';
import { Errors, ErrorCode } from './error';
import { Condition, Side, sideSign, type QuoteParam, type Setting } from './contract';
import { TICK_DELTA_MAX } from './range';

const STABILITY_PARAM_SCALER = 10n ** 16n;

function contractTickToWad(tick: number): bigint {
    const sqrtPX96 = tickToSqrtX96(tick);
    const px96 = mulDiv(sqrtPX96, sqrtPX96, Q96);
    return mulDiv(px96, WAD, Q96);
}

export interface StabilityFeeRatioParam {
    a: bigint;
    b: bigint;
    c: bigint;
    d: bigint;
}

export type QuoteParamWithStability = QuoteParam & {
    /**
     * Optional packed uint64 Base stability fee parameter `(d:uint8 << 56) | (c:uint16 << 40) | (b:uint16 << 24) | a:uint24`.
     * Leave `undefined` when the deployment or query does not expose Base's 6-field `QuoteParam`.
     */
    stabilityFeeRatioParam?: bigint | number;
};

/**
 * Unpack Base's uint64 `stabilityFeeRatioParam` into WAD-scaled polynomial coefficients,
 * matching `LibParam.extractFeeRatioParams` (`LibMath.s2w(x) = x * 10^16`).
 */
export function extractStabilityFeeRatioParam(stabilityFeeRatioParam: bigint | number): StabilityFeeRatioParam {
    const packed = typeof stabilityFeeRatioParam === 'number' ? BigInt(stabilityFeeRatioParam) : stabilityFeeRatioParam;
    if (typeof stabilityFeeRatioParam === 'number' && !Number.isSafeInteger(stabilityFeeRatioParam)) {
        throw Errors.validation('stabilityFeeRatioParam must be a safe integer or bigint', ErrorCode.INVALID_PARAM, {
            stabilityFeeRatioParam,
        });
    }
    if (packed < 0n || packed > MAX_UINT_64) {
        throw Errors.validation('stabilityFeeRatioParam out of uint64 range', ErrorCode.INVALID_PARAM, {
            stabilityFeeRatioParam: packed.toString(),
        });
    }
    const a = (packed & MAX_UINT_24) * STABILITY_PARAM_SCALER;
    const b = ((packed >> 24n) & MAX_UINT_16) * STABILITY_PARAM_SCALER;
    const c = ((packed >> 40n) & MAX_UINT_16) * STABILITY_PARAM_SCALER;
    const d = ((packed >> 56n) & 0xffn) * STABILITY_PARAM_SCALER;
    return { a, b, c, d };
}

/**
 * Compute Base's `stabilityFeeRatio` (in basis points, uint16) from post-trade deviation in WAD,
 * matching `Oyster.stabilityFeeRatio` (`Oyster.sol`).
 */
export function calcStabilityFeeRatio(deviationRatioWad: bigint, param: StabilityFeeRatioParam): number {
    const tempStabilityRatio = wmul(deviationRatioWad, param.c) - param.d;
    const clamped = tempStabilityRatio >= 0n ? tempStabilityRatio : 0n;
    const stabilityRatio = (clamped + RATIO_SCALER - 1n) / RATIO_SCALER;
    if (stabilityRatio > MAX_UINT_16) {
        throw Errors.validation('CrazyDeviation: stability fee ratio overflows uint16', ErrorCode.INVALID_PARAM, {
            deviationRatioWad: deviationRatioWad.toString(),
            stabilityRatio: stabilityRatio.toString(),
        });
    }
    return Number(stabilityRatio);
}

const MAX_DEADLINE = 0xffff_ffff;
export const MAX_SLIPPAGE = RATIO_BASE;

export class UserSetting {
    /**
     * Deadline duration offset, in seconds
     */
    private readonly deadlineSeconds: number;
    /**
     * slippage tolerance, in basis points
     */
    public readonly slippage: number;
    /**
     * Target leverage for trades and orders (in WAD, e.g., 3e18 for 3x leverage)
     */
    public readonly leverage: bigint;
    /**
     * Buffer for mark price adjustment in basis points to account for price changes, default: 0
     */
    public readonly markPriceBufferInBps: number;
    public readonly strictMode?: boolean;

    constructor({
        deadlineSeconds,
        slippageBps,
        leverageWad,
        markPriceBufferInBps = 0,
        strictMode,
    }: {
        deadlineSeconds: number;
        slippageBps: number;
        leverageWad: bigint;
        markPriceBufferInBps?: number;
        strictMode?: boolean;
    }) {
        if (!Number.isSafeInteger(deadlineSeconds) || deadlineSeconds > MAX_DEADLINE) {
            throw Errors.invalidDeadline(deadlineSeconds);
        }
        if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > MAX_SLIPPAGE) {
            throw Errors.invalidSlippage(slippageBps, MAX_SLIPPAGE);
        }
        if (!Number.isSafeInteger(markPriceBufferInBps) || markPriceBufferInBps < 0) {
            throw Errors.validation(
                'markPriceBufferInBps must be a non-negative safe integer',
                ErrorCode.INVALID_PARAM
            );
        }
        if (leverageWad <= 0n) {
            throw Errors.invalidLeverage(leverageWad);
        }

        this.deadlineSeconds = deadlineSeconds;
        this.slippage = slippageBps;
        this.leverage = leverageWad;
        this.markPriceBufferInBps = markPriceBufferInBps;
        this.strictMode = strictMode;
    }

    /**
     * Returns the configured deadline offset in seconds.
     * Useful for diagnostics; not intended for direct calldata use.
     */
    get deadlineOffset(): number {
        return this.deadlineSeconds;
    }

    /**
     * Gets a valid deadline timestamp.
     * If deadline is provided and positive, returns currentTimestamp + deadline.
     * Otherwise, returns currentTimestamp + DEFAULT_DEADLINE_SECONDS (10 minutes).
     *
     * @param currentTimestamp - Current timestamp in seconds (defaults to Date.now() / 1000)
     */
    getDeadline(currentTimestamp?: number): number {
        const now = currentTimestamp ?? Math.floor(Date.now() / 1000);
        const deadline = now + (this.deadlineSeconds > 0 ? this.deadlineSeconds : DEFAULT_DEADLINE_SECONDS);
        if (!Number.isSafeInteger(now) || now < 0 || deadline > MAX_DEADLINE) throw Errors.invalidDeadline(deadline);
        return deadline;
    }

    /**
     * Gets the limit tick for a trade based on trade price and side.
     * Uses the slippage tolerance from this UserSetting.
     */
    getTradeLimitTick(tradePrice: bigint, side: Side): number {
        const sign = sideSign(side);
        if (sign === 0) {
            throw Errors.validation('Trade side must be LONG or SHORT', ErrorCode.INVALID_PARAM, { side });
        }
        if (tradePrice <= 0n) {
            throw Errors.validation('Trade price must be positive', ErrorCode.INVALID_PARAM, {
                tradePrice: tradePrice.toString(),
            });
        }
        if (sign < 0 && this.slippage === MAX_SLIPPAGE) return MIN_TICK;
        const limitPrice = (tradePrice * (ONE_RATIO + BigInt(sign * this.slippage))) / ONE_RATIO;
        if (sign < 0 && limitPrice <= contractTickToWad(MIN_TICK)) return MIN_TICK;
        if (sign > 0 && limitPrice >= contractTickToWad(MAX_TICK)) return MAX_TICK;

        const limitTick = wadToTick(limitPrice);
        if (sign > 0) {
            return limitTick < MAX_TICK && contractTickToWad(limitTick + 1) <= limitPrice ? limitTick + 1 : limitTick;
        }
        return contractTickToWad(limitTick) < limitPrice ? Math.min(MAX_TICK, limitTick + 1) : limitTick;
    }

    /**
     * Gets encoded liquidity limit ticks from sqrt price.
     * Uses the slippage tolerance from this UserSetting.
     */
    getEncodedLiquidityLimitTicks(sqrtPX96: bigint, currentTick = sqrtX96ToTick(sqrtPX96)): bigint {
        const delta = wmulDown(sqrtPX96, ratioToWad(this.slippage));
        let lower = currentTick;
        let upper = currentTick;
        if (delta > 0n) {
            const lowerPrice = sqrtPX96 - delta;
            const upperPrice = sqrtPX96 + delta;
            if (lowerPrice <= MIN_SQRT_RATIO) {
                lower = MIN_TICK;
            } else {
                const floor = sqrtX96ToTick(lowerPrice);
                // Round inward, including an exact boundary and the observed AMM tick.
                lower = Math.min(currentTick, tickToSqrtX96(floor) === lowerPrice ? floor : floor + 1);
            }
            upper = upperPrice >= MAX_SQRT_RATIO ? MAX_TICK : Math.max(currentTick, sqrtX96ToTick(upperPrice));
        }
        return (BigInt.asUintN(24, BigInt(lower)) << 24n) | BigInt.asUintN(24, BigInt(upper));
    }

    /**
     * Validate this UserSetting's leverage against maximum allowed leverage.
     * Basic validation (leverage > 0) is done in constructor.
     * This method only validates against instrument-specific maximum leverage.
     *
     * @param maxLeverage - Maximum allowed leverage from instrument setting
     * @throws {ValidationError} If leverage exceeds maximum
     */
    validateLeverage(maxLeverage: bigint): void {
        if (maxLeverage > 0n && this.leverage > maxLeverage) {
            throw Errors.validation('Leverage exceeds maximum allowed', ErrorCode.INVALID_LEVERAGE, {
                leverage: this.leverage.toString(),
                maxLeverage: maxLeverage.toString(),
            });
        }
    }
}

const MIN_ORDER_MULTIPLIER = 2;
const MIN_RANGE_MULTIPLIER = 10;
export const MAX_CANCEL_ORDER_COUNT = 8;

export class InstrumentSetting {
    // Basic instrument info
    public readonly symbol: string;
    public readonly configAddress: Address;
    public readonly gateAddress: Address;
    public readonly marketAddress: Address;

    // Quote-related fields (grouped together)
    public readonly quoteAddress: Address;
    public readonly quoteDecimals: number;
    public readonly quoteParam: QuoteParamWithStability;
    public readonly stabilityFeeRatioParam?: bigint;

    // Margin ratios
    public readonly initialMarginRatio: number;
    public readonly maintenanceMarginRatio: number;

    // Flags and status
    public readonly condition: Condition;
    public readonly placePaused: boolean;
    public readonly fundingHour: number;
    public readonly disableOrderRebate: boolean;

    // Spacing
    public readonly pearlSpacing: number;
    public readonly orderSpacing: number;
    public readonly rangeSpacing: number;

    constructor(
        setting: Omit<Setting, 'param'> & { param: QuoteParamWithStability },
        condition: Condition,
        pearlSpacing: number,
        orderSpacing: number,
        rangeSpacing: number
    ) {
        // Basic instrument info
        this.symbol = setting.symbol;
        this.configAddress = setting.config;
        this.gateAddress = setting.gate;
        this.marketAddress = setting.market;

        // Quote-related fields (grouped together)
        this.quoteAddress = setting.quote;
        this.quoteDecimals = setting.decimals;
        const quoteParamWithStability = setting.param as QuoteParamWithStability;
        if (quoteParamWithStability.stabilityFeeRatioParam !== undefined) {
            const rawParam = quoteParamWithStability.stabilityFeeRatioParam;
            if (typeof rawParam === 'number' && !Number.isSafeInteger(rawParam)) {
                throw Errors.validation(
                    'stabilityFeeRatioParam must be a safe integer or bigint',
                    ErrorCode.INVALID_PARAM,
                    {
                        stabilityFeeRatioParam: rawParam,
                    }
                );
            }
            const normalizedParam = BigInt(rawParam);
            if (normalizedParam < 0n || normalizedParam > MAX_UINT_64) {
                throw Errors.validation('stabilityFeeRatioParam out of uint64 range', ErrorCode.INVALID_PARAM, {
                    stabilityFeeRatioParam: normalizedParam.toString(),
                });
            }
            this.stabilityFeeRatioParam = normalizedParam;
            this.quoteParam = { ...setting.param, stabilityFeeRatioParam: normalizedParam };
        } else {
            this.stabilityFeeRatioParam = undefined;
            this.quoteParam = setting.param;
        }

        // Margin ratios
        this.initialMarginRatio = setting.initialMarginRatio;
        this.maintenanceMarginRatio = setting.maintenanceMarginRatio;

        // Flags and status
        this.condition = condition;
        this.placePaused = setting.placePaused;
        this.fundingHour = setting.fundingHour;
        this.disableOrderRebate = setting.disableOrderRebate;

        // Spacing
        this.pearlSpacing = pearlSpacing;
        this.orderSpacing = orderSpacing;
        this.rangeSpacing = rangeSpacing;
    }

    get imr(): number {
        return this.initialMarginRatio;
    }

    get mmr(): number {
        return this.maintenanceMarginRatio;
    }

    /**
     * Funding interval in seconds.
     * Uses fundingHour from setting, or DEFAULT_FUNDING_HOUR if not set.
     */
    get fundingSeconds(): number {
        const effectiveFundingHour = this.fundingHour > 0 ? this.fundingHour : DEFAULT_FUNDING_HOUR;
        return effectiveFundingHour * 3600;
    }

    /**
     * Minimum trade value based on initial margin ratio
     */
    get minTradeValue(): bigint {
        return (this.quoteParam.minMarginAmount * BigInt(RATIO_BASE)) / BigInt(this.initialMarginRatio);
    }

    /**
     * Minimum order value (2x minimum trade value)
     */
    get minOrderValue(): bigint {
        return this.minTradeValue * BigInt(MIN_ORDER_MULTIPLIER);
    }

    /**
     * Minimum range value (10x minimum trade value)
     */
    get minRangeValue(): bigint {
        return this.minTradeValue * BigInt(MIN_RANGE_MULTIPLIER);
    }

    /// liquidity = (margin * boost)/(2 * sqrt(fairPrice))
    /// boost = 2 * liquidity * sqrt(fairPrice) / margin
    /// margin * boost >= (param.minMarginAmount / IMR * 10)->
    ///         2 * liquidity * sqrt(fairPrice) >= (param.minMarginAmount / IMR * 10)
    /// that is liquidity >= (param.minMarginAmount / IMR * 10) / (2 * sqrt(fairPrice))
    minLiquidity(sqrtPX96: bigint): bigint {
        // Returns minRangeValue * Q96 / (2n * sqrtPX96)
        return (this.minRangeValue * Q96) / (2n * sqrtPX96);
    }

    /**
     * Minimum tick delta based on initial margin ratio
     */
    get minTickDelta(): number {
        // Formula: wadToTick(ratioToWad(initialMarginRatio) + WAD)
        return wadToTick(ratioToWad(this.initialMarginRatio) + WAD);
    }

    /**
     *  Order fee rebate ratio
     */
    get orderFeeRebateRatio(): number {
        return this.disableOrderRebate ? 0 : this.quoteParam.tradingFeeRatio;
    }

    /**
     * Align order tick to the nearest order spacing
     */
    alignOrderTick(tick: number): number {
        return this.orderSpacing * Math.round(tick / this.orderSpacing);
    }

    /**
     * Align tick to order spacing, ensuring it is strictly below the given reference tick.
     * Used for LONG limit orders that must be placed below the current AMM tick.
     *
     * @param referenceTick - The reference tick (e.g., post-trade AMM tick)
     * @returns Aligned tick that is strictly below the reference tick
     */
    alignTickStrictlyBelow(referenceTick: number): number {
        return this.orderSpacing * Math.floor((referenceTick - 1) / this.orderSpacing);
    }

    /**
     * Align tick to order spacing, ensuring it is strictly above the given reference tick.
     * Used for SHORT limit orders that must be placed above the current AMM tick.
     *
     * @param referenceTick - The reference tick (e.g., post-trade AMM tick)
     * @returns Aligned tick that is strictly above the reference tick
     */
    alignTickStrictlyAbove(referenceTick: number): number {
        return this.orderSpacing * Math.ceil((referenceTick + 1) / this.orderSpacing);
    }

    /**
     * Round a positive WAD margin amount up to whole quote-token atoms, matching `LibAccount.pullMargin`.
     * For example, for 6-decimal USDC (`scaler = 10^12`), `1` wei WAD rounds up to `10^12` WAD (`1` atom).
     */
    roundUpMarginPull(amountWad: bigint): bigint {
        if (amountWad <= 0n) {
            return 0n;
        }
        if (this.quoteDecimals >= 18) {
            return amountWad;
        }
        const scaler = 10n ** BigInt(18 - this.quoteDecimals);
        return ((amountWad + scaler - 1n) / scaler) * scaler;
    }

    /**
     * Align limit order target price to the nearest order spacing tick
     */
    alignLimitOrderTargetPrice(price: bigint): { alignedTick: number; alignedPrice: bigint } {
        const floorTick = wadToTick(price);
        const exactOrFloorTick = floorTick < MAX_TICK && tickToWad(floorTick + 1) <= price ? floorTick + 1 : floorTick;
        const alignedTick = this.alignOrderTick(exactOrFloorTick);
        const alignedPrice = tickToDisplayWad(alignedTick);
        return { alignedTick, alignedPrice };
    }

    /**
     * Align limit order target tick to the nearest order spacing tick
     */
    alignLimitOrderTargetTick(tick: number): { alignedTick: number; alignedPrice: bigint } {
        const alignedTick = this.alignOrderTick(tick);
        const alignedPrice = tickToDisplayWad(alignedTick);
        return { alignedTick, alignedPrice };
    }

    /**
     * Get limit order boundaries based on mark price and IMR
     */
    getLimitOrderBoundaries(markPrice: bigint): { maxTickUpper: number; minTickLower: number } {
        const limit = ratioToWad(this.imr) * 2n;
        // Search the aligned ticks themselves, including plateaus introduced by WAD rounding.
        const firstMatchingTick = (matches: (deviation: bigint) => boolean) => {
            let lo = Math.ceil(MIN_TICK / this.orderSpacing);
            let hi = Math.floor(MAX_TICK / this.orderSpacing) + 1;
            while (lo < hi) {
                const mid = Math.floor((lo + hi) / 2);
                if (matches(this.orderPriceDeviation(mid * this.orderSpacing, markPrice))) hi = mid;
                else lo = mid + 1;
            }
            return lo * this.orderSpacing;
        };
        return {
            minTickLower: firstMatchingTick((deviation) => deviation >= -limit),
            maxTickUpper: firstMatchingTick((deviation) => deviation > limit) - this.orderSpacing,
        };
    }

    /**
     * Align range tick lower bound
     */
    alignRangeTickLower(tickLower: number): number {
        if (tickLower > 0) {
            return this.rangeSpacing * Math.trunc(tickLower / this.rangeSpacing);
        }
        return this.rangeSpacing * Math.trunc((tickLower - (this.rangeSpacing - 1)) / this.rangeSpacing);
    }

    /**
     * Align range tick upper bound
     */
    alignRangeTickUpper(tickUpper: number): number {
        if (tickUpper < 0) {
            return this.rangeSpacing * Math.trunc(tickUpper / this.rangeSpacing);
        }
        return this.rangeSpacing * Math.trunc((tickUpper + (this.rangeSpacing - 1)) / this.rangeSpacing);
    }

    get maxLeverage(): bigint {
        return (WAD * BigInt(RATIO_BASE)) / BigInt(this.initialMarginRatio);
    }

    /**
     * Check if a leverage value is within the instrument's maximum allowed leverage.
     */
    isLeverageValid(leverage: bigint): boolean {
        return leverage > 0n && leverage <= this.maxLeverage;
    }

    /**
     * Calculate the minimum base quantity required for a LimitOrder at a specific tick.
     */
    minOrderSizeAtTick(tick: number): bigint {
        return wdivUp(this.minOrderValue, tickToWad(tick));
    }

    /**
     * Get the feasible tick range for placing LimitOrders of a given side.
     */
    getFeasibleLimitOrderTickRange(
        side: Side,
        ammTick: number,
        markPrice: bigint
    ): { minTick: number; maxTick: number } | null {
        const { minTickLower, maxTickUpper } = this.getLimitOrderBoundaries(markPrice);
        const minTick =
            side === Side.SHORT ? Math.max(minTickLower, this.alignTickStrictlyAbove(ammTick)) : minTickLower;
        const maxTick =
            side === Side.LONG ? Math.min(maxTickUpper, this.alignTickStrictlyBelow(ammTick)) : maxTickUpper;
        return minTick <= maxTick ? { minTick, maxTick } : null;
    }

    private orderPriceDeviation(tick: number, markPrice: bigint): bigint {
        const delta = tickToWad(tick) - markPrice;
        const magnitude = wdiv(abs(delta), markPrice);
        return delta < 0n ? -magnitude : magnitude;
    }

    /**
     * Check if a specific tick is valid for placing a LimitOrder of the given side.
     *
     * This performs lower-level tick validation without checking market state or order slots:
     * - Tick bounds (MIN_TICK to MAX_TICK)
     * - Tick spacing alignment (orderSpacing)
     * - Side constraint (LONG < ammTick, SHORT > ammTick)
     * - Price deviation from mark price (within 2×IMR)
     *
     * **Comparison with PairSnapshot.isTickFeasibleForLimitOrder():**
     * - `InstrumentSetting.isTickValidForLimitOrder()` (this method): Pure tick validation
     *   without market state or order slot checks. Use for theoretical calculations.
     * - `PairSnapshot.isTickFeasibleForLimitOrder()`: Full feasibility check including
     *   market state, pause status, and existing orders. Use for actual order placement.
     *
     * @param tick - The tick to validate
     * @param side - Order side (LONG or SHORT)
     * @param ammTick - Current AMM tick
     * @param markPrice - Current mark price in WAD
     * @returns Object with `valid` boolean and optional `reason` string if invalid
     *
     * @example
     * ```typescript
     * const setting = snapshot.instrumentSetting;
     * const result = setting.isTickValidForLimitOrder(
     *   1000,
     *   Side.LONG,
     *   snapshot.amm.tick,
     *   snapshot.priceData.markPrice
     * );
     * ```
     */
    isTickValidForLimitOrder(
        tick: number,
        side: Side,
        ammTick: number,
        markPrice: bigint
    ): { valid: boolean; reason?: string } {
        if (tick < MIN_TICK || tick > MAX_TICK) {
            return {
                valid: false,
                reason: `Tick must be within [${MIN_TICK}, ${MAX_TICK}]`,
            };
        }

        // Check tick alignment
        if (Math.abs(tick) % this.orderSpacing !== 0) {
            return {
                valid: false,
                reason: `Tick must be multiple of order spacing ${this.orderSpacing}`,
            };
        }

        // Check side constraint
        if (side === Side.LONG && tick >= ammTick) {
            return {
                valid: false,
                reason: `LONG orders must be placed at ticks < current AMM tick (${ammTick})`,
            };
        }
        if (side === Side.SHORT && tick <= ammTick) {
            return {
                valid: false,
                reason: `SHORT orders must be placed at ticks > current AMM tick (${ammTick})`,
            };
        }

        // Check price deviation (within 2 * IMR)
        const imr = ratioToWad(this.imr);
        const priceDeviation = abs(this.orderPriceDeviation(tick, markPrice));
        if (priceDeviation > imr * 2n) {
            return {
                valid: false,
                reason: `Order too far from mark price (deviation: ${priceDeviation.toString()}, max: ${(imr * 2n).toString()})`,
            };
        }

        return { valid: true };
    }

    /**
     * Get the feasible tick range for creating liquidity ranges.
     */
    getFeasibleRangeTickRange(): { minTick: number; maxTick: number } {
        // For range bounds we must return *aligned ticks within* [MIN_TICK, MAX_TICK].
        // Note: `alignRangeTickLower(MIN_TICK)` may underflow below MIN_TICK when MIN_TICK
        // is not a multiple of `rangeSpacing`, and `alignRangeTickUpper(MAX_TICK)` may overflow
        // above MAX_TICK. Use the opposite aligners to stay in-bounds.
        const alignedMinTick = this.alignRangeTickUpper(MIN_TICK);
        const alignedMaxTick = this.alignRangeTickLower(MAX_TICK);
        return { minTick: alignedMinTick, maxTick: alignedMaxTick };
    }

    /**
     * Resolve contract calldata deltas (`tickDeltaLower`, `tickDeltaUpper`) for `Liquidity.add`,
     * verifying both `[minTickDelta, TICK_DELTA_MAX]` bounds and outward alignment back to `[lowerTick, upperTick]`.
     */
    resolveAddRangeTickDeltas(
        tickLower: number,
        tickUpper: number,
        ammTick: number
    ): { lowerTick: number; upperTick: number; tickDeltaLower: number; tickDeltaUpper: number } | null {
        if (!Number.isInteger(tickLower) || !Number.isInteger(tickUpper) || tickLower >= tickUpper) {
            return null;
        }
        const lowerTick = this.alignRangeTickLower(tickLower);
        const upperTick = this.alignRangeTickUpper(tickUpper);
        if (lowerTick < MIN_TICK || upperTick > MAX_TICK) {
            return null;
        }
        if (lowerTick >= ammTick || upperTick <= ammTick) {
            return null;
        }

        // Liquidity.add floors the lower tick and ceils the upper tick after validating calldata deltas.
        // Each aligned distance is the largest delta that can reach its edge, so a smaller cap can still round to it.
        const tickDeltaLower = Math.min(ammTick - lowerTick, TICK_DELTA_MAX);
        const tickDeltaUpper = Math.min(upperTick - ammTick, TICK_DELTA_MAX);
        const effectiveTickDeltaLower = tickDeltaLower === 0 ? tickDeltaUpper : tickDeltaLower;
        if (
            effectiveTickDeltaLower < this.minTickDelta ||
            tickDeltaUpper < this.minTickDelta ||
            this.alignRangeTickLower(ammTick - effectiveTickDeltaLower) !== lowerTick ||
            this.alignRangeTickUpper(ammTick + tickDeltaUpper) !== upperTick
        ) {
            return null;
        }

        return { lowerTick, upperTick, tickDeltaLower, tickDeltaUpper };
    }

    /**
     * Validate a tick pair for a liquidity range.
     */
    isRangeTickPairValid(tickLower: number, tickUpper: number, ammTick: number): boolean {
        if (
            !Number.isInteger(tickLower) ||
            !Number.isInteger(tickUpper) ||
            tickLower % this.rangeSpacing !== 0 ||
            tickUpper % this.rangeSpacing !== 0
        ) {
            return false;
        }
        return this.resolveAddRangeTickDeltas(tickLower, tickUpper, ammTick) !== null;
    }
}
