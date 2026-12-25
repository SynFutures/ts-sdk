import type { Address } from 'viem';
import { abs, max, mulDiv, ratioToWad, tickToSqrtX96, wmul, wmulUp } from '../math';
import { MAX_INT_24, MAX_TICK, MIN_INT_24, MIN_TICK, Q96, WAD, ZERO } from '../constants';
import {
    Errors,
    ErrorCode,
    Position,
    QuotationWithSize,
    UserSetting,
    Side,
    sideSign,
    type PairSnapshot,
    type TradeParam,
} from '../types';
import { settledMarginDelta } from './margin';

function contractTickToWad(tick: number): bigint {
    const sqrtPX96 = tickToSqrtX96(tick);
    const px96 = mulDiv(sqrtPX96, sqrtPX96, Q96);
    return mulDiv(px96, WAD, Q96);
}

// ============================================================================
// Trade Input Classes
// ============================================================================

export interface TradeInputOptions {
    /**
     * Explicit close/reduce mode: enforces that an opposing position exists and `baseQuantity <= abs(position.size)`,
     * and avoids re-targeting `userSetting.leverage` on partial closes unless `reTargetLeverage: true`.
     */
    reduceOnly?: boolean;
    /**
     * When `reduceOnly` is `true` on a partial close, set `reTargetLeverage: true` to opt into re-targeting
     * `userSetting.leverage` via `Position.marginForTargetLeverage`. Defaults to `false`.
     */
    reTargetLeverage?: boolean;
    /**
     * Optional explicit `limitTick` override (e.g., tighter tick bound from `CrossLimitOrderInput`).
     * Computed before margin calculations and validated against the quoted strike price.
     */
    limitTick?: number;
    /**
     * Optional Base `limitStabilityFeeRatio` cap in basis points (`uint16`).
     * Defaults to `0`, matching Base `TradeStabilityFeeLimit` without stability-fee opt-in.
     */
    limitStabilityFeeRatio?: number;
}

export class TradeInput {
    public readonly traderAddress: Address;

    public readonly side: Side;
    public readonly baseQuantity: bigint;

    /**
     * If provided, uses this margin directly (WAD). If omitted, margin is computed from `userSetting.leverage`
     * (or `Position.marginForClose` when `options.reduceOnly` is `true` without `reTargetLeverage`).
     */
    public readonly margin?: bigint;
    public readonly options?: TradeInputOptions;

    constructor(
        traderAddress: Address,
        baseQuantity: bigint,
        side: Side,
        margin?: bigint,
        options?: TradeInputOptions
    ) {
        if (baseQuantity <= 0n) {
            throw Errors.validation('Trade quantity must be positive', ErrorCode.INVALID_SIZE, {
                baseQuantity: baseQuantity.toString(),
            });
        }
        if (sideSign(side) === 0) {
            throw Errors.validation('Trade side must be LONG or SHORT', ErrorCode.INVALID_PARAM, {
                side,
            });
        }
        if (
            options?.limitTick !== undefined &&
            (!Number.isInteger(options.limitTick) ||
                BigInt(options.limitTick) < MIN_INT_24 ||
                BigInt(options.limitTick) > MAX_INT_24)
        ) {
            throw Errors.validation('limitTick must be an int24 integer', ErrorCode.INVALID_TICK, {
                limitTick: options.limitTick,
            });
        }
        this.traderAddress = traderAddress;
        this.baseQuantity = baseQuantity;
        this.side = side;
        this.margin = margin;
        this.options = options;
    }

    /**
     * Convenience factory for closing or partially reducing an existing position without re-targeting leverage.
     */
    static forClose(
        traderAddress: Address,
        baseQuantity: bigint,
        side: Side,
        margin?: bigint,
        options?: Omit<TradeInputOptions, 'reduceOnly'>
    ): TradeInput {
        return new TradeInput(traderAddress, baseQuantity, side, margin, {
            ...options,
            reduceOnly: true,
        });
    }

    /**
     * Simulate a market trade with full validation.
     * Returns [TradeParam, TradeSimulation] tuple.
     * Access quotation-related fields via the QuotationWithSize parameter.
     *
     * Note: Use the returned TradeParam for calldata encoding. Its `amount` is finalized by simulation
     * (it may be adjusted to satisfy quote-token rounding or margin/leverage constraints).
     */
    simulate(
        snapshot: PairSnapshot,
        quotationWithSize: QuotationWithSize,
        userSetting: UserSetting,
        overrideOptions?: Partial<TradeInputOptions>
    ): [TradeParam, TradeSimulation] {
        const effectiveOptions: TradeInputOptions = {
            ...this.options,
            ...overrideOptions,
        };
        const signedSize = this.baseQuantity * BigInt(sideSign(this.side));
        if (quotationWithSize.size !== signedSize) {
            throw Errors.validation('Quotation size and direction must match the trade input', ErrorCode.INVALID_SIZE, {
                expectedSize: signedSize.toString(),
                quotationSize: quotationWithSize.size.toString(),
            });
        }

        // Step 1: Extract context and validate inputs as early as possible
        const { instrumentSetting } = snapshot;
        const currentPosition = Position.ensureInstance(snapshot.portfolio.position);
        const markPrice = snapshot.priceData.markPrice;

        if (effectiveOptions.reduceOnly) {
            if (currentPosition.size === ZERO) {
                throw Errors.simulation('PositionNotExist: no open position to close', ErrorCode.MISSING_POSITION);
            }
            if (currentPosition.size * signedSize >= ZERO) {
                throw Errors.validation('Close trade direction must oppose current position', ErrorCode.INVALID_SIZE, {
                    positionSize: currentPosition.size.toString(),
                    tradeSize: signedSize.toString(),
                });
            }
            if (this.baseQuantity > abs(currentPosition.size)) {
                throw Errors.validation('Close trade size exceeds current position size', ErrorCode.INVALID_SIZE, {
                    positionSize: currentPosition.size.toString(),
                    tradeSize: signedSize.toString(),
                });
            }
        }

        // Validate leverage when leverage is used to size post-trade margin
        const skipLeverageValidation = Boolean(effectiveOptions.reduceOnly) && !effectiveOptions.reTargetLeverage;
        if (!skipLeverageValidation) {
            userSetting.validateLeverage(instrumentSetting.maxLeverage);
        }

        // Validate trade context (condition, status, price deviation / Base stability fee, min trade value)
        snapshot.validateTradeContext(quotationWithSize, currentPosition, effectiveOptions);
        const { stabilityFee, stabilityFeeRatio, totalFee } = snapshot.evaluateTradeStabilityFee(
            quotationWithSize,
            effectiveOptions
        );

        // Step 2: Update AMM funding indices (after validations pass)
        const updatedAmm = snapshot.updateAmmFundingIndex();

        // Step 3: Build trade parameters (resolving limitTick BEFORE margin calculation) and validate strike vs limitPrice
        const tradeParam = this.toTradeParam(
            quotationWithSize,
            snapshot.expiry,
            userSetting,
            snapshot.blockInfo.timestamp,
            effectiveOptions
        );
        this.validateTradeSlippage(quotationWithSize, tradeParam);

        const isLong = tradeParam.size >= ZERO;

        // Step 4: Calculate required margin delta (positive = deposit rounded up via LibAccount.pullMargin, negative = withdraw)
        let marginDelta: bigint;
        let marginAdjusted = false;
        let feeReserve = ZERO;
        if (this.margin !== undefined) {
            if (this.margin > ZERO) {
                const pulled = instrumentSetting.roundUpMarginPull(this.margin);
                marginAdjusted = pulled !== this.margin;
                marginDelta = pulled;
            } else {
                marginDelta = this.margin;
            }
        } else if (
            currentPosition.size + tradeParam.size === ZERO ||
            (effectiveOptions.reduceOnly && !effectiveOptions.reTargetLeverage)
        ) {
            const { tradingFeeRatio, protocolFeeRatio } = instrumentSetting.quoteParam;
            const worstStabilityFeeRatio = snapshot.maxPermittedStabilityFeeRatio(
                quotationWithSize,
                tradeParam,
                stabilityFeeRatio,
                effectiveOptions
            );
            const closeShortfall = currentPosition.marginForClose(
                updatedAmm,
                tradeParam,
                quotationWithSize,
                instrumentSetting.mmr,
                totalFee,
                tradingFeeRatio + protocolFeeRatio + worstStabilityFeeRatio,
                worstStabilityFeeRatio > stabilityFeeRatio
            );
            marginDelta = instrumentSetting.roundUpMarginPull(closeShortfall);
        } else {
            const { tradingFeeRatio, protocolFeeRatio } = instrumentSetting.quoteParam;
            const worstStabilityFeeRatio = snapshot.maxPermittedStabilityFeeRatio(
                quotationWithSize,
                tradeParam,
                stabilityFeeRatio,
                effectiveOptions
            );
            const isNoLimit = isLong
                ? BigInt(tradeParam.limitTick) === MAX_INT_24
                : BigInt(tradeParam.limitTick) === MIN_INT_24;
            const worstNotional =
                isLong && !isNoLimit
                    ? max(
                          quotationWithSize.quotation.entryNotional,
                          wmul(contractTickToWad(tradeParam.limitTick), quotationWithSize.baseQuantity)
                      )
                    : quotationWithSize.quotation.entryNotional;
            let sizingFee = totalFee;
            if (
                worstNotional > quotationWithSize.quotation.entryNotional ||
                worstStabilityFeeRatio > stabilityFeeRatio
            ) {
                sizingFee = max(
                    totalFee,
                    wmulUp(worstNotional, ratioToWad(tradingFeeRatio + protocolFeeRatio + worstStabilityFeeRatio))
                );
            }
            feeReserve = sizingFee - totalFee;
            const rawMargin = currentPosition.marginForTargetLeverage(
                updatedAmm,
                tradeParam,
                quotationWithSize,
                userSetting.leverage,
                sizingFee
            );
            marginDelta = rawMargin > ZERO ? instrumentSetting.roundUpMarginPull(rawMargin) : rawMargin;
        }

        // Step 5: Create trade position and combine with current position (Oyster.swap + LibPosition.combine)
        const quotation = quotationWithSize.quotation;
        const tradeSize = tradeParam.size;
        const tradeBalance = marginDelta < ZERO ? -totalFee : marginDelta - totalFee;
        const socialLossIndex = isLong ? updatedAmm.longSocialLossIndex : updatedAmm.shortSocialLossIndex;
        const fundingIndex = isLong ? updatedAmm.longFundingIndex : updatedAmm.shortFundingIndex;

        const tradePosition = new Position(
            tradeBalance,
            tradeSize,
            quotation.entryNotional,
            socialLossIndex,
            fundingIndex
        );
        const { position: combinedPosition, realized } = Position.combine(updatedAmm, currentPosition, tradePosition);

        let postPosition = combinedPosition;
        const postSwapAmm = {
            ...updatedAmm,
            tick: quotation.postTick,
            sqrtPX96: quotation.sqrtPostFairPX96,
        };

        // Step 6: Validate pre-adjust IMR / MMR requirements matching Oyster.trade (Oyster.sol:338-355)
        const isPositionClosed = postPosition.size === ZERO;
        const isFlipped =
            currentPosition.size !== ZERO &&
            postPosition.size !== ZERO &&
            currentPosition.size * postPosition.size < ZERO;
        const isIncreased = currentPosition.size === ZERO || currentPosition.size * tradeSize > ZERO;

        if (!isPositionClosed) {
            if (isFlipped || isIncreased) {
                // IMR excludes positive unrealized PnL. Check it after reserving the permitted fill fees.
                const marginCheckPosition =
                    feeReserve === ZERO ? postPosition : postPosition.withBalanceDelta(-feeReserve);
                if (!marginCheckPosition.isImrSafe(updatedAmm, instrumentSetting.imr, true, markPrice)) {
                    if (userSetting.strictMode) {
                        throw Errors.simulation('Exceed max leverage', ErrorCode.SIMULATION_FAILED);
                    }
                    const additionalMargin = marginCheckPosition.additionMarginToIMRSafe(
                        updatedAmm,
                        instrumentSetting.imr,
                        true,
                        userSetting.slippage,
                        markPrice
                    );
                    const currentPull = marginDelta > ZERO ? marginDelta : ZERO;
                    const newPull = instrumentSetting.roundUpMarginPull(currentPull + additionalMargin);
                    postPosition = postPosition.withBalanceDelta(newPull - currentPull);
                    marginDelta = newPull;
                    marginAdjusted = true;
                }
            } else if (!postPosition.isMmrSafe(updatedAmm, instrumentSetting.mmr, markPrice)) {
                if (this.margin === undefined && !userSetting.strictMode) {
                    const deficit = postPosition.additionMarginToMmrSafe(updatedAmm, instrumentSetting.mmr, markPrice);
                    const currentPull = marginDelta > ZERO ? marginDelta : ZERO;
                    const newPull = instrumentSetting.roundUpMarginPull(currentPull + deficit);
                    postPosition = postPosition.withBalanceDelta(newPull - currentPull);
                    marginDelta = newPull;
                    marginAdjusted = true;
                } else {
                    throw Errors.insufficientMargin(0n, 0n);
                }
            }
        }

        // Step 7: Handle negative margin withdrawal matching Oyster.adjust on post-swap AMM (Oyster.sol:358-359, 474-491)
        if (postPosition.size !== ZERO && marginDelta < ZERO) {
            const postSwapSnapshot = snapshot.with({
                amm: postSwapAmm,
                portfolio: { ...snapshot.portfolio, position: postPosition },
            });
            // Oyster.adjust checks ForbidNegativeAdjust BEFORE maxWithdrawableMargin
            postSwapSnapshot.validateNegativeAdjustFairDeviation();

            const maxWithdrawable = postSwapSnapshot.getMaxWithdrawableMargin();
            if (abs(marginDelta) > maxWithdrawable) {
                if (userSetting.strictMode) {
                    throw Errors.simulation(
                        'Withdrawal amount exceeds maximum withdrawable margin',
                        ErrorCode.SIMULATION_FAILED
                    );
                }
                marginDelta = -maxWithdrawable;
                marginAdjusted = true;
            }

            // Keep the validated request in tradeParam.amount, even when Gate can only credit part of it.
            const settled = settledMarginDelta(marginDelta, postSwapAmm.involvedFund, instrumentSetting.quoteDecimals);
            postPosition = postPosition.withBalanceDelta(settled);
        }

        // Step 8: Full-close checks (Oyster.adjust PositionNotExist & LibAccount.updatePosition PositionBankrupt)
        if (postPosition.size === ZERO) {
            if (marginDelta < ZERO) {
                if (userSetting.strictMode) {
                    throw Errors.simulation(
                        'Cannot withdraw margin when closing the entire position',
                        ErrorCode.SIMULATION_FAILED
                    );
                }
                marginDelta = ZERO;
                marginAdjusted = true;
            }
            if (postPosition.balance < ZERO) {
                throw Errors.simulation(
                    'PositionBankrupt: closing position leaves negative balance',
                    ErrorCode.INSUFFICIENT_MARGIN,
                    {
                        balance: postPosition.balance.toString(),
                        deficit: (-postPosition.balance).toString(),
                    }
                );
            }
        }

        tradeParam.amount = marginDelta;

        const simulation: TradeSimulation = {
            realized,
            postPosition,
            marginAdjusted,
            stabilityFee,
        };

        return [tradeParam, simulation];
    }

    private validateTradeSlippage(quotationWithSize: QuotationWithSize, tradeParam: TradeParam): void {
        const size = tradeParam.size;
        const limitTick = tradeParam.limitTick;
        const noLimit =
            (size > ZERO && BigInt(limitTick) === MAX_INT_24) || (size < ZERO && BigInt(limitTick) === MIN_INT_24);
        if (noLimit) {
            return;
        }
        if (limitTick < MIN_TICK || limitTick > MAX_TICK) {
            throw Errors.validation(`Limit tick must be within [${MIN_TICK}, ${MAX_TICK}]`, ErrorCode.INVALID_TICK, {
                limitTick,
            });
        }
        const limitPrice = contractTickToWad(limitTick);
        const strikePrice = quotationWithSize.tradePrice;
        if (size > ZERO ? strikePrice > limitPrice : strikePrice < limitPrice) {
            throw Errors.simulation(
                `TradeSlippage: strike price ${strikePrice.toString()} violates limit price ${limitPrice.toString()}`,
                ErrorCode.SIMULATION_FAILED,
                {
                    strikePrice: strikePrice.toString(),
                    limitPrice: limitPrice.toString(),
                    limitTick,
                }
            );
        }
    }

    private toTradeParam(
        quotationWithSize: QuotationWithSize,
        expiry: number,
        userSetting: UserSetting,
        currentTimestamp: number,
        { limitTick: overrideLimitTick, limitStabilityFeeRatio }: TradeInputOptions
    ): TradeParam {
        const tradePrice = quotationWithSize.tradePrice;
        const limitTick = overrideLimitTick ?? userSetting.getTradeLimitTick(tradePrice, this.side);
        const deadline = userSetting.getDeadline(currentTimestamp);

        return {
            expiry,
            size: abs(this.baseQuantity) * BigInt(sideSign(this.side)),
            amount: this.margin ?? ZERO,
            limitTick,
            deadline,
            ...(limitStabilityFeeRatio !== undefined ? { limitStabilityFeeRatio } : {}),
        };
    }
}

// ============================================================================
// Trade Type Definitions
// ============================================================================
export interface TradeSimulation {
    /**
     * Realized PnL from closing part of a position (plus realized funding and social loss).
     */
    realized: bigint;
    /**
     * Position state after the trade, including only the projected Gate credit for withdrawals.
     */
    postPosition: Position;
    /**
     * Whether the SDK adjusted the margin sent in TradeParam.amount.
     * A partial payout affects postPosition without changing the request.
     * Set to true when:
     * - Explicit margin is rounded up to whole quote-token atoms (`LibAccount.pullMargin`)
     * - Withdrawal amount exceeds maximum withdrawable margin (adjusted to max withdrawable)
     * - Position exceeds IMR/MMR and additional margin is auto-added to meet requirements
     */
    marginAdjusted: boolean;
    /**
     * Base stability fee portion (in WAD) charged on this trade (`0n` when none applies).
     */
    stabilityFee?: bigint;
}
