import type { Address } from 'viem';
import { abs } from '../math';
import { ZERO } from '../constants';
import { Errors, ErrorCode, Position, UserSetting, type AdjustParam, type Amm, type PairSnapshot } from '../types';
import { settledMarginDelta } from './margin';

// ============================================================================
// Adjust Input Classes
// ============================================================================

/**
 * Unified input class for margin and leverage adjustments.
 * Supports two modes:
 * - Margin adjustment: Provide `amount` and `transferIn` to adjust by a specific margin amount
 * - Leverage adjustment: Omit `amount` and `transferIn` to adjust to target leverage from `userSetting.leverage`
 */
export class AdjustInput {
    public readonly traderAddress: Address;

    public readonly amount?: bigint;
    public readonly transferIn?: boolean;

    constructor(traderAddress: Address, amount?: bigint, transferIn?: boolean) {
        this.traderAddress = traderAddress;
        this.amount = amount;
        this.transferIn = transferIn;

        // Validate that if amount is provided, transferIn must also be provided
        if (amount !== undefined && transferIn === undefined) {
            throw Errors.validation('transferIn must be provided when amount is specified', ErrorCode.INVALID_PARAM);
        }
    }

    /**
     * Simulate adjusting margin or leverage with full validation and parameter conversion.
     * Matches `Oyster.trade(..., size = 0, ...)` -> `LibAmm.updatePerpetual` + `Oyster.adjust`:
     * - Enforces `PositionNotExist` when `position.size === 0n`
     * - Advances AMM funding indices via `snapshot.updateAmmFundingIndex()`
     * - Realizes accrued funding fee (for perpetuals) and social loss onto `postPosition`
     * - Rounds positive deposits up to whole quote-token atoms via `LibAccount.pullMargin`
     * - Enforces `ForbidNegativeAdjust` and `maxWithdrawableMargin` on negative adjustments
     * - Debits only the whole quote units that the market can pay to Gate
     */
    simulate(snapshot: PairSnapshot, userSetting: UserSetting): [AdjustParam, AdjustSimulation & { updatedAmm: Amm }] {
        const { instrumentSetting, portfolio } = snapshot;
        const markPrice = snapshot.priceData.markPrice;
        const initialPosition = Position.ensureInstance(portfolio.position);

        // Check if instrument is tradable
        const tradability = snapshot.isTradable();
        if (!tradability.tradable) {
            throw Errors.simulation(tradability.reason || 'Instrument not tradable', ErrorCode.SIMULATION_FAILED);
        }

        // Oyster.adjust (Oyster.sol:467): `if (pic.size == 0) revert PositionNotExist();`
        if (initialPosition.size === ZERO) {
            throw Errors.simulation('PositionNotExist: no open position to adjust', ErrorCode.MISSING_POSITION);
        }

        // Oyster.trade (Oyster.sol:320): advance AMM perpetual funding before realizing onto position
        const updatedAmm = snapshot.updateAmmFundingIndex();
        const { position: realizedPosition } = initialPosition.realize(updatedAmm);
        const updatedSnapshot = snapshot.with({
            amm: updatedAmm,
            portfolio: { ...portfolio, position: realizedPosition },
        });

        const imr = instrumentSetting.initialMarginRatio;

        let marginDelta: bigint;

        if (this.amount !== undefined) {
            // Mode 1: Margin adjustment by amount
            if (this.amount <= 0n) {
                throw Errors.validation('Margin amount must be positive', ErrorCode.INVALID_SIZE, {
                    amount: this.amount.toString(),
                });
            }
            if (this.transferIn) {
                marginDelta = instrumentSetting.roundUpMarginPull(this.amount);
            } else {
                marginDelta = -this.amount;
                this.validateWithdrawal(updatedSnapshot, realizedPosition, marginDelta);
            }
        } else {
            // Mode 2: Leverage adjustment
            userSetting.validateLeverage(instrumentSetting.maxLeverage);

            const rawDelta = realizedPosition.transferAmountFromTargetLeverage(
                updatedAmm,
                userSetting.leverage,
                markPrice
            );

            if (rawDelta < ZERO) {
                // Check ForbidNegativeAdjust first, matching Oyster.adjust (Oyster.sol:475-476)
                updatedSnapshot.validateNegativeAdjustFairDeviation();
                if (!realizedPosition.canAdjustToLeverage(userSetting.leverage, updatedAmm, markPrice, imr)) {
                    throw Errors.simulation('Cannot adjust to target leverage', ErrorCode.SIMULATION_FAILED);
                }
                this.validateWithdrawal(updatedSnapshot, realizedPosition, rawDelta, 'leverage adjustment');
                marginDelta = rawDelta;
            } else {
                marginDelta = rawDelta > ZERO ? instrumentSetting.roundUpMarginPull(rawDelta) : ZERO;
            }
        }

        const settled = settledMarginDelta(marginDelta, updatedAmm.involvedFund, instrumentSetting.quoteDecimals);

        const adjustParam: AdjustParam = {
            expiry: snapshot.expiry,
            net: marginDelta,
            deadline: userSetting.getDeadline(snapshot.blockInfo.timestamp),
        };

        const simulation: AdjustSimulation & { updatedAmm: Amm } = {
            postPosition: realizedPosition.withBalanceDelta(settled),
            updatedAmm: { ...updatedAmm, involvedFund: updatedAmm.involvedFund + settled },
        };

        return [adjustParam, simulation];
    }

    /**
     * Validate withdrawal amount against fair-mark deviation (`ForbidNegativeAdjust`) and maximum withdrawable margin.
     */
    private validateWithdrawal(
        snapshot: PairSnapshot,
        position: Position,
        marginDelta: bigint,
        context: string = 'margin adjustment'
    ): void {
        snapshot.validateNegativeAdjustFairDeviation();

        if (position.size !== ZERO) {
            const maxWithdrawable = snapshot.getMaxWithdrawableMargin();
            const absMargin = abs(marginDelta);
            if (absMargin > maxWithdrawable) {
                throw Errors.simulation(
                    `Withdrawal for ${context} exceeds maximum withdrawable margin`,
                    ErrorCode.SIMULATION_FAILED
                );
            }
        }
    }
}

/**
 * Simulation result for margin and leverage adjustments.
 * Contains the position state after the adjustment.
 *
 * Use postPosition for the projected balance and leverage. AdjustParam.net is the signed
 * request sent to the contract. A withdrawal may pay less than the request.
 * - positionMargin: postPosition.balance
 * - leverage: postPosition.leverage(amm, markPrice)
 * - liquidationPrice: postPosition.liquidationPrice(amm, maintenanceMarginRatio)
 */
export interface AdjustSimulation {
    /** Position state after the margin/leverage adjustment */
    postPosition: Position;
    /** AMM after advancing funding indices and applying the projected transfer to involvedFund. */
    updatedAmm?: Amm;
}
