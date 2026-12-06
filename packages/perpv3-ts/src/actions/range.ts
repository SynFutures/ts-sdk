import type { Address } from 'viem';
import { ZERO } from '../constants';
import {
    Errors,
    ErrorCode,
    MAX_ORDER_OR_RANGE,
    PERP_EXPIRY,
    Position,
    Range,
    Status,
    TICK_DELTA_MAX,
    UserSetting,
    type AddParam,
    type Amm,
    type PairSnapshot,
    type RemoveParam,
} from '../types';

function roundUpMarginPull(amountWad: bigint, quoteDecimals: number): bigint {
    if (amountWad <= ZERO) {
        return ZERO;
    }
    if (quoteDecimals >= 18) {
        return amountWad;
    }
    const scaler = 10n ** BigInt(18 - quoteDecimals);
    return ((amountWad + scaler - 1n) / scaler) * scaler;
}

function realizePosition(amm: Amm, position: Position): Position {
    if (position.size === ZERO) {
        return new Position(
            position.balance,
            position.size,
            position.entryNotional,
            position.entrySocialLossIndex,
            position.entryFundingIndex
        );
    }
    const fundingFee = amm.expiry === PERP_EXPIRY ? position.fundingFee(amm) : ZERO;
    const socialLoss = position.socialLoss(amm);
    const nextFundingIndex =
        amm.expiry === PERP_EXPIRY
            ? position.size > ZERO
                ? amm.longFundingIndex
                : amm.shortFundingIndex
            : position.entryFundingIndex;
    const nextSocialLossIndex = position.size > ZERO ? amm.longSocialLossIndex : amm.shortSocialLossIndex;

    return new Position(
        position.balance + fundingFee - socialLoss,
        position.size,
        position.entryNotional,
        nextSocialLossIndex,
        nextFundingIndex
    );
}

// ============================================================================
// Range Input Classes
// ============================================================================

export class AddInput {
    public readonly traderAddress: Address;
    public readonly marginAmount: bigint;
    public readonly tickLower: number;
    public readonly tickUpper: number;

    constructor(traderAddress: Address, marginAmount: bigint, tickLower: number, tickUpper: number) {
        this.traderAddress = traderAddress;
        this.marginAmount = marginAmount;
        this.tickLower = tickLower;
        this.tickUpper = tickUpper;
    }

    /**
     * Simulate adding liquidity with full validation and parameter conversion, matching `Liquidity.add`:
     * - Advances AMM funding indices via `snapshot.updateAmmFundingIndex()` (or derives init AMM when `DORMANT`)
     * - Enforces `minTickDelta <= tickDeltaLower, tickDeltaUpper <= TICK_DELTA_MAX (16096)`
     * - Enforces `RangeOccupied` and `RangeFull (30)`
     * - Rounds `marginAmount` up to whole quote-token atoms (`LibAccount.pullMargin`)
     * - Enforces `AddTrivial` (`liquidity >= instrumentSetting.minLiquidity(amm.sqrtPX96)`)
     */
    simulate(snapshot: PairSnapshot, userSetting: UserSetting): [AddParam, AddSimulation] {
        const { instrumentSetting, portfolio } = snapshot;

        // Check if adding liquidity is allowed
        const allowAdd = snapshot.isAddLiquidityAllowed();
        if (!allowAdd.allowed) {
            throw Errors.simulation(allowAdd.reason || 'Instrument not tradable', ErrorCode.SIMULATION_FAILED);
        }

        const effectiveSnapshot =
            snapshot.amm.status === Status.DORMANT
                ? snapshot
                : snapshot.with({ amm: snapshot.updateAmmFundingIndex() });
        const ammForAdd = effectiveSnapshot.getAmmForAddLiquidity();

        // Validate margin amount
        if (this.marginAmount <= 0n) {
            throw Errors.validation('Margin amount must be positive', ErrorCode.INVALID_SIZE, {
                amount: this.marginAmount.toString(),
            });
        }

        // Validate range tick pair (includes bounds, spacing, side constraints, and minTickDelta)
        if (!instrumentSetting.isRangeTickPairValid(this.tickLower, this.tickUpper, ammForAdd.tick)) {
            throw Errors.validation('Invalid range tick pair', ErrorCode.INVALID_TICK, {
                tickLower: this.tickLower,
                tickUpper: this.tickUpper,
                ammTick: ammForAdd.tick,
            });
        }

        // Align ticks to range spacing
        const upperTick = instrumentSetting.alignRangeTickUpper(this.tickUpper);
        const lowerTick = instrumentSetting.alignRangeTickLower(this.tickLower);

        const tickDeltaLower = ammForAdd.tick - lowerTick;
        const tickDeltaUpper = upperTick - ammForAdd.tick;
        if (
            tickDeltaLower < instrumentSetting.minTickDelta ||
            tickDeltaUpper < instrumentSetting.minTickDelta ||
            tickDeltaLower > TICK_DELTA_MAX ||
            tickDeltaUpper > TICK_DELTA_MAX
        ) {
            throw Errors.validation(
                `AddInvalidTickDelta: tick deltas (${tickDeltaLower}, ${tickDeltaUpper}) must be within [${instrumentSetting.minTickDelta}, ${TICK_DELTA_MAX}]`,
                ErrorCode.INVALID_TICK,
                {
                    tickDeltaLower,
                    tickDeltaUpper,
                    minTickDelta: instrumentSetting.minTickDelta,
                    maxTickDelta: TICK_DELTA_MAX,
                }
            );
        }

        // LibAccount.addRange: check RangeOccupied & RangeFull (30)
        const rangeKey = Range.packKey(lowerTick, upperTick);
        const existingIdx = portfolio.rids.indexOf(rangeKey);
        if (
            existingIdx !== -1 &&
            (portfolio.ranges[existingIdx] === undefined || portfolio.ranges[existingIdx].liquidity > ZERO)
        ) {
            throw Errors.validation(
                `RangeOccupied: range already exists at [${lowerTick}, ${upperTick}]`,
                ErrorCode.INVALID_TICK,
                { tickLower: lowerTick, tickUpper: upperTick }
            );
        }
        if (portfolio.rids.length >= MAX_ORDER_OR_RANGE) {
            throw Errors.validation(
                `RangeFull: portfolio already holds maximum ${MAX_ORDER_OR_RANGE} ranges`,
                ErrorCode.INVALID_PARAM,
                { rangeCount: portfolio.rids.length, maxRanges: MAX_ORDER_OR_RANGE }
            );
        }

        // Liquidity.add (Liquidity.sol:74-87): pullMargin atom rounding + AddTrivial check
        const roundedAmount = roundUpMarginPull(this.marginAmount, instrumentSetting.quoteDecimals);
        const imr = instrumentSetting.imr;
        const tempRange = new Range(0n, 0n, 0n, ammForAdd.sqrtPX96, lowerTick, upperTick);
        const { liquidity } = tempRange.calcEntryDelta(ammForAdd.sqrtPX96, roundedAmount, imr);

        const minLiquidity = instrumentSetting.minLiquidity(ammForAdd.sqrtPX96);
        if (liquidity < minLiquidity) {
            throw Errors.validation(
                `AddTrivial: range liquidity ${liquidity.toString()} below minimum ${minLiquidity.toString()}`,
                ErrorCode.INVALID_SIZE,
                {
                    liquidity: liquidity.toString(),
                    minLiquidity: minLiquidity.toString(),
                }
            );
        }

        const rangeWithTicks = new Range(
            liquidity,
            ammForAdd.feeIndex,
            roundedAmount,
            ammForAdd.sqrtPX96,
            lowerTick,
            upperTick
        );

        const simulation: AddSimulation = {
            range: rangeWithTicks,
        };

        const addParam: AddParam = {
            expiry: snapshot.expiry,
            tickDeltaLower,
            tickDeltaUpper,
            amount: roundedAmount,
            limitTicks: Number(userSetting.getEncodedLiquidityLimitTicks(ammForAdd.sqrtPX96, ammForAdd.tick)),
            deadline: userSetting.getDeadline(snapshot.blockInfo.timestamp),
        };

        return [addParam, simulation];
    }
}

export class RemoveInput {
    public readonly traderAddress: Address;
    public readonly tickLower: number;
    public readonly tickUpper: number;

    constructor(traderAddress: Address, tickLower: number, tickUpper: number) {
        this.traderAddress = traderAddress;
        this.tickLower = tickLower;
        this.tickUpper = tickUpper;
    }

    /**
     * Simulate removing liquidity with full validation and parameter conversion, matching `Liquidity.remove`:
     * - Advances AMM perpetual funding via `snapshot.updateAmmFundingIndex()`
     * - Converts range to position via contract-exact `Range.toPosition(updatedAmm)`
     * - Realizes funding and social loss on the trader's existing position when combining
     * - Enforces `PositionBankrupt` when net post-remove position closes with negative balance
     */
    simulate(snapshot: PairSnapshot, userSetting: UserSetting): [RemoveParam, RemoveSimulation] {
        const { instrumentSetting, portfolio } = snapshot;

        // Validate basic constraints first
        if (this.tickLower >= this.tickUpper) {
            throw Errors.validation('tickLower must be less than tickUpper', ErrorCode.INVALID_TICK, {
                tickLower: this.tickLower,
                tickUpper: this.tickUpper,
            });
        }
        if (
            this.tickLower % instrumentSetting.rangeSpacing !== 0 ||
            this.tickUpper % instrumentSetting.rangeSpacing !== 0
        ) {
            throw Errors.validation(
                `Ticks must be multiples of range spacing ${instrumentSetting.rangeSpacing}`,
                ErrorCode.INVALID_TICK,
                {
                    tickLower: this.tickLower,
                    tickUpper: this.tickUpper,
                    rangeSpacing: instrumentSetting.rangeSpacing,
                }
            );
        }

        // Check if removing liquidity is feasible (checks tradability and range existence)
        const feasibility = snapshot.isRemoveLiquidityFeasible(this.tickLower, this.tickUpper);
        if (!feasibility.feasible) {
            throw Errors.simulation(
                feasibility.reason || `Range not found for tickLower: ${this.tickLower}, tickUpper: ${this.tickUpper}`,
                ErrorCode.SIMULATION_FAILED,
                { tickLower: this.tickLower, tickUpper: this.tickUpper }
            );
        }

        // Find range by matching tickLower and tickUpper
        let foundRange: Range | undefined;
        for (let i = 0; i < portfolio.ranges.length; i++) {
            const rid = portfolio.rids[i];
            if (rid === undefined) continue;
            const { tickLower, tickUpper } = Range.unpackKey(rid);
            if (tickLower === this.tickLower && tickUpper === this.tickUpper) {
                foundRange = portfolio.ranges[i];
                break;
            }
        }

        if (!foundRange) {
            throw Errors.simulation(
                `Range not found for tickLower: ${this.tickLower}, tickUpper: ${this.tickUpper}`,
                ErrorCode.SIMULATION_FAILED,
                { tickLower: this.tickLower, tickUpper: this.tickUpper }
            );
        }

        // Liquidity.remove (Liquidity.sol:114-117): advance AMM perpetual funding first
        const updatedAmm = snapshot.updateAmmFundingIndex();
        const plainRange = foundRange as {
            liquidity: bigint;
            entryFeeIndex: bigint;
            balance: bigint;
            sqrtEntryPX96: bigint;
        };
        const rangeWithTicks =
            foundRange instanceof Range
                ? foundRange
                : new Range(
                      plainRange.liquidity,
                      plainRange.entryFeeIndex,
                      plainRange.balance,
                      plainRange.sqrtEntryPX96,
                      this.tickLower,
                      this.tickUpper
                  );

        const removedPosition = rangeWithTicks.toPosition(updatedAmm);
        const existingPosition = realizePosition(updatedAmm, Position.ensureInstance(portfolio.position));
        const postPosition = Position.combine(updatedAmm, removedPosition, existingPosition).position;

        if (postPosition.size === ZERO && postPosition.balance < ZERO) {
            throw Errors.simulation(
                'PositionBankrupt: removing range leaves closed position with negative balance',
                ErrorCode.INSUFFICIENT_MARGIN,
                {
                    balance: postPosition.balance.toString(),
                    deficit: (-postPosition.balance).toString(),
                }
            );
        }

        const simulation: RemoveSimulation = {
            removedPosition,
            postPosition,
        };

        const removeParam: RemoveParam = {
            expiry: snapshot.expiry,
            target: this.traderAddress,
            tickLower: this.tickLower,
            tickUpper: this.tickUpper,
            limitTicks: Number(userSetting.getEncodedLiquidityLimitTicks(updatedAmm.sqrtPX96, updatedAmm.tick)),
            deadline: userSetting.getDeadline(snapshot.blockInfo.timestamp),
        };

        return [removeParam, simulation];
    }
}

// ============================================================================
// Range Result Types
// ============================================================================

export interface AddSimulation {
    range: Range;
}

export interface RemoveSimulation {
    removedPosition: Position;
    postPosition: Position;
}
