import {
    abs,
    frac,
    max,
    mulDiv,
    mulDivRoundingUp,
    ratioToWad,
    tickToSqrtX96,
    tickToWad,
    wdiv,
    wdivDown,
    wdivUp,
    wmul,
    wmulDown,
    wmulInt,
    wmulUp,
} from '../math';
import { MAX_INT_24, MIN_INT_24, ONE_RATIO, Q96, WAD, ZERO } from '../constants';
import { PERP_EXPIRY, type Amm, type TradeParam } from './contract';
import { Errors, ErrorCode } from './error';
import type { QuotationWithSize } from './quotation';

function hasNoTradeLimit({ size, limitTick }: TradeParam): boolean {
    return size > ZERO ? limitTick === Number(MAX_INT_24) : size < ZERO && limitTick === Number(MIN_INT_24);
}

function contractTickToWad(tick: number): bigint {
    const sqrtPX96 = tickToSqrtX96(tick);
    return mulDiv(mulDiv(sqrtPX96, sqrtPX96, Q96), WAD, Q96);
}

export class Position {
    constructor(
        public balance: bigint, // int128
        public size: bigint, // int128
        public entryNotional: bigint, // uint128
        public entrySocialLossIndex: bigint, // uint128
        public entryFundingIndex: bigint // int128
    ) {}

    /**
     * Create an empty Position with all fields set to zero.
     * Useful for initializing positions when no position exists.
     */
    static empty(): Position {
        return new Position(0n, 0n, 0n, 0n, 0n);
    }

    /**
     * Ensure a Position object is a Position instance.
     * If it's already an instance, returns it. Otherwise creates a new instance from the plain object.
     * Useful when Position objects may have been cloned/serialized and lost their methods (e.g., from structuredClone in tests).
     */
    static ensureInstance(
        position:
            | Position
            | {
                  balance: bigint;
                  size: bigint;
                  entryNotional: bigint;
                  entrySocialLossIndex: bigint;
                  entryFundingIndex: bigint;
              }
    ): Position {
        return position instanceof Position
            ? position
            : new Position(
                  position.balance,
                  position.size,
                  position.entryNotional,
                  position.entrySocialLossIndex,
                  position.entryFundingIndex
              );
    }

    fundingFee(amm: Amm): bigint {
        if (amm.expiry !== PERP_EXPIRY || this.size === ZERO) {
            return ZERO;
        }
        const delta = (this.size >= ZERO ? amm.longFundingIndex : amm.shortFundingIndex) - this.entryFundingIndex;
        if (delta === ZERO) {
            return ZERO;
        }
        return wmulInt(delta, abs(this.size));
    }

    socialLoss(amm: Amm): bigint {
        const delta =
            (this.size >= ZERO ? amm.longSocialLossIndex : amm.shortSocialLossIndex) - this.entrySocialLossIndex;
        if (delta === ZERO || this.size === ZERO) {
            return ZERO;
        }
        return wmulUp(delta, abs(this.size));
    }

    pricePnl(price: bigint): bigint {
        if (this.size === ZERO) {
            return ZERO;
        }
        const value = wmul(price, abs(this.size));
        if (this.size > ZERO) {
            return value - this.entryNotional;
        } else {
            return this.entryNotional - value;
        }
    }

    /**
     * Calculate total PnL (price PnL + funding fee - social loss)
     */
    pnl(amm: Amm, price: bigint): bigint {
        if (this.size === ZERO) {
            return ZERO;
        }
        const pricePnlValue = this.pricePnl(price);
        const fundingFee = this.fundingFee(amm);
        const socialLoss = this.socialLoss(amm);
        return pricePnlValue + fundingFee - socialLoss;
    }

    /**
     * Calculate position equity (balance + PnL)
     *
     * When `increase` is true (increasing position in the same direction), unrealized profit
     * cannot be counted as support margin - only unrealized loss can be counted. This is because
     * unrealized profit is not yet realized and cannot be used to support additional margin requirements.
     *
     * When `increase` is false (default), we use the full equity (balance + all unrealized PnL).
     */
    equity(amm: Amm, price: bigint, increase: boolean = false): bigint {
        if (this.size === ZERO) {
            return this.balance;
        }
        if (increase) {
            const unrealizedPnl = this.pricePnl(price) - this.socialLoss(amm);
            const unrealizedLoss = unrealizedPnl < ZERO ? unrealizedPnl : ZERO;
            return this.balance + unrealizedLoss + this.fundingFee(amm);
        } else {
            return this.balance + this.pnl(amm, price);
        }
    }

    /**
     * Calculate position leverage
     */
    leverage(amm: Amm, price: bigint): bigint {
        if (this.size === ZERO) return ZERO;

        const equity = this.equity(amm, price);
        if (equity <= ZERO) return ZERO;

        const notional = wmul(abs(this.size), price);
        return wdiv(notional, equity);
    }

    /**
     * Calculate margin required to achieve a target leverage after a trade.
     * Margin = post-equity - pre-equity + trade-loss + trading-fees
     * where post-equity = notional / target-leverage
     *
     * Trade loss is calculated internally based on worst-case slippage:
     * Trade loss = difference between worst notional (at limit price) and mark notional.
     *
     * When reducing or closing positions, this function still targets `targetLeverage` (if position remains open).
     * This means margin can become negative (withdrawal) to keep the post-trade leverage at the selected level.
     *
     * @param amm - AMM state (for calculating pre-equity)
     * @param tradeParam - Trade parameters containing size and limitTick
     * @param quotationWithSize - Quotation with base size (contains mark price and fee)
     * @param targetLeverage - Target leverage to achieve (in WAD)
     * @returns Required margin (positive = deposit, negative = withdraw, 0 = no change)
     */
    marginForTargetLeverage(
        amm: Amm,
        tradeParam: TradeParam,
        quotationWithSize: QuotationWithSize,
        targetLeverage: bigint,
        totalFee: bigint = quotationWithSize.quotation.fee
    ): bigint {
        const markPrice = quotationWithSize.quotation.mark;
        const preEquity = this.equity(amm, markPrice);
        const tradeSize = tradeParam.size;
        const postSize = this.size + tradeSize;

        // Calculate trade loss based on worst-case slippage
        const sign = tradeSize >= ZERO ? 1n : -1n;
        const worstNotional = hasNoTradeLimit(tradeParam)
            ? quotationWithSize.quotation.entryNotional
            : wmul(tickToWad(tradeParam.limitTick), quotationWithSize.baseQuantity);
        const markNotional = wmul(markPrice, quotationWithSize.baseQuantity);
        const tradeLoss = sign > ZERO ? worstNotional - markNotional : markNotional - worstNotional;

        // Full close: ensure worst-case (limit price or quoted strike) equity is non-negative.
        // If preEquity is insufficient to cover tradeLoss + fee, user must transfer in extra margin.
        // Otherwise, no explicit transfer is needed and remaining margin will be gathered by Gate.
        if (postSize === ZERO) {
            const quotedLoss =
                sign > ZERO
                    ? quotationWithSize.quotation.entryNotional - markNotional
                    : markNotional - quotationWithSize.quotation.entryNotional;
            const effectiveTradeLoss = max(tradeLoss, quotedLoss);
            const requiredMargin = effectiveTradeLoss + totalFee - preEquity;
            return requiredMargin > ZERO ? requiredMargin : ZERO;
        }

        if (targetLeverage <= ZERO) {
            return ZERO;
        }

        const postEquity = wdiv(wmul(markPrice, abs(postSize)), targetLeverage);
        return postEquity - preEquity + tradeLoss + totalFee;
    }

    /**
     * Calculate worst-case margin shortfall when closing or reducing an existing position
     * without re-targeting leverage on partial closes.
     *
     * Uses the quoted fill for no-limit trades. For bounded buys, an effective fee ratio
     * prices the extra fees due at the maximum permitted notional.
     */
    marginForClose(
        amm: Amm,
        tradeParam: TradeParam,
        quotationWithSize: QuotationWithSize,
        maintenanceMarginRatio: number,
        totalFee: bigint = quotationWithSize.quotation.fee,
        effectiveFeeRatio?: number,
        extraSellStabilityFee: boolean = false
    ): bigint {
        if (this.size === ZERO) {
            throw Errors.simulation('PositionNotExist: no open position to close', ErrorCode.MISSING_POSITION);
        }
        const tradeSize = tradeParam.size;
        if (this.size * tradeSize >= ZERO) {
            throw Errors.validation('Close trade direction must oppose current position', ErrorCode.INVALID_SIZE, {
                positionSize: this.size.toString(),
                tradeSize: tradeSize.toString(),
            });
        }
        if (abs(tradeSize) > abs(this.size)) {
            throw Errors.validation('Close trade size exceeds current position size', ErrorCode.INVALID_SIZE, {
                positionSize: this.size.toString(),
                tradeSize: tradeSize.toString(),
            });
        }

        const { mark: markPrice, entryNotional } = quotationWithSize.quotation;
        const preEquity = this.equity(amm, markPrice);
        const postSize = this.size + tradeSize;
        const isBuy = tradeSize > ZERO;
        let worstNotional = entryNotional;
        if (!hasNoTradeLimit(tradeParam)) {
            const baseQuantity = abs(tradeSize);
            const limitNumerator = contractTickToWad(tradeParam.limitTick) * baseQuantity;
            // Invert Oyster.swap's rounded strike price (wdiv) to get the permitted fill notional.
            if (isBuy) {
                const maxNotional = (limitNumerator + (baseQuantity - 1n) / 2n) / WAD;
                worstNotional = max(entryNotional, maxNotional);
            } else {
                const minNotional = mulDivRoundingUp(max(ZERO, limitNumerator - baseQuantity / 2n), 1n, WAD);
                worstNotional = entryNotional < minNotional ? entryNotional : minNotional;
            }
        }

        const remainingValue = wmul(markPrice, abs(postSize));
        const closedValue = wmul(markPrice, abs(this.size)) - remainingValue;
        const tradeLoss = isBuy ? worstNotional - closedValue : closedValue - worstNotional;
        let worstCost: bigint;
        if (effectiveFeeRatio === undefined) {
            worstCost = tradeLoss + totalFee;
        } else if (hasNoTradeLimit(tradeParam)) {
            worstCost =
                tradeLoss +
                (extraSellStabilityFee
                    ? max(totalFee, wmulUp(entryNotional, ratioToWad(effectiveFeeRatio)))
                    : totalFee);
        } else if (isBuy) {
            const worstFee =
                worstNotional >= entryNotional
                    ? max(totalFee, wmulUp(worstNotional, ratioToWad(effectiveFeeRatio)))
                    : totalFee;
            worstCost = tradeLoss + worstFee;
        } else if (extraSellStabilityFee) {
            const costAtWorst =
                worstNotional < entryNotional
                    ? tradeLoss + wmulUp(worstNotional, ratioToWad(effectiveFeeRatio))
                    : tradeLoss + max(totalFee, wmulUp(worstNotional, ratioToWad(effectiveFeeRatio)));
            const feeAtEntry =
                effectiveFeeRatio > ONE_RATIO
                    ? max(totalFee, wmulUp(entryNotional, ratioToWad(effectiveFeeRatio)))
                    : totalFee;
            const costAtEntry = closedValue - entryNotional + feeAtEntry;
            worstCost = max(costAtWorst, costAtEntry);
        } else {
            worstCost = tradeLoss + totalFee;
        }
        const mmrRequirement = wmulUp(remainingValue, ratioToWad(maintenanceMarginRatio));
        return max(ZERO, mmrRequirement + worstCost - preEquity);
    }

    /**
     * Create a new Position with adjusted balance.
     * Useful for margin adjustments without changing other position properties.
     */
    withBalanceDelta(delta: bigint): Position {
        return new Position(
            this.balance + delta,
            this.size,
            this.entryNotional,
            this.entrySocialLossIndex,
            this.entryFundingIndex
        );
    }

    /**
     * Calculate maximum withdrawable margin from position, matching `LibPosition.maxWithdrawableMargin`.
     */
    maxWithdrawable(amm: Amm, initialMarginRatio: number, price: bigint): bigint {
        const socialLoss = this.socialLoss(amm);
        const purePnl = this.pricePnl(price);
        const fundingFee = this.fundingFee(amm);

        const unrealizedLoss = -socialLoss + (purePnl > ZERO ? ZERO : purePnl);

        const positionValue = wmul(price, abs(this.size));
        const imRequirement = wmulUp(positionValue, ratioToWad(initialMarginRatio));
        const withdrawable = this.balance + unrealizedLoss + fundingFee - imRequirement;

        return withdrawable > ZERO ? withdrawable : ZERO;
    }

    /**
     * Calculate additional margin needed to make position IM safe
     */
    additionMarginToIMRSafe(
        amm: Amm,
        initialMarginRatio: number,
        increase: boolean,
        slippage: number = 0,
        price: bigint
    ): bigint {
        const notional = wmul(abs(this.size), price);
        let requiredMargin = wmulUp(notional, ratioToWad(initialMarginRatio));

        if (slippage) {
            const slip = BigInt(slippage);
            requiredMargin = (requiredMargin * (ONE_RATIO + slip)) / ONE_RATIO;
        }

        const equity = this.equity(amm, price, increase);
        const deficit = requiredMargin - equity;
        return deficit > ZERO ? deficit : ZERO;
    }

    /**
     * Check if position is Initial Margin Ratio safe, matching `LibPosition.isPositionSafe`
     */
    isImrSafe(amm: Amm, initialMarginRatio: number, increase: boolean, price: bigint): boolean {
        if (this.size === ZERO) return true;

        const fullEquity = this.equity(amm, price, false);
        if (fullEquity < ZERO) return false;

        const positionValue = wmul(abs(this.size), price);
        const requiredMargin = wmulUp(positionValue, ratioToWad(initialMarginRatio));

        if (fullEquity < requiredMargin) return false;
        if (increase) {
            return this.equity(amm, price, true) >= requiredMargin;
        }
        return true;
    }

    /**
     * Check if position is Maintenance Margin Ratio safe
     */
    isMmrSafe(amm: Amm, maintenanceMarginRatio: number, price: bigint): boolean {
        if (this.size === ZERO) return this.balance >= ZERO;

        const equity = this.equity(amm, price);
        if (equity < ZERO) return false;

        const positionValue = wmul(abs(this.size), price);
        const requiredMargin = wmulUp(positionValue, ratioToWad(maintenanceMarginRatio));

        return equity >= requiredMargin;
    }

    /**
     * Calculate additional margin needed to make position MMR safe
     */
    additionMarginToMmrSafe(amm: Amm, maintenanceMarginRatio: number, price: bigint): bigint {
        if (this.size === ZERO) {
            return this.balance < ZERO ? -this.balance : ZERO;
        }
        const notional = wmul(abs(this.size), price);
        const requiredMargin = wmulUp(notional, ratioToWad(maintenanceMarginRatio));
        const equity = this.equity(amm, price);
        const deficit = requiredMargin - equity;
        return deficit > ZERO ? deficit : ZERO;
    }

    /**
     * Realize accrued funding fee (for perpetuals) and social loss onto position balance and entry indices,
     * matching `Oyster.adjust` / `LibPosition.realizeFundingIncome` + `LibPosition.realizeSocialLoss`.
     */
    realize(amm: Amm): { position: Position; realized: bigint } {
        let current: Position = new Position(
            this.balance,
            this.size,
            this.entryNotional,
            this.entrySocialLossIndex,
            this.entryFundingIndex
        );
        let realized = ZERO;
        if (amm.expiry === PERP_EXPIRY) {
            const { position: afterFunding, pnl: fundingPnl } = Position.realizeFundingFee(amm, current);
            current = afterFunding;
            realized += fundingPnl;
        }
        const { position: afterSocial, socialLoss } = Position.realizeSocialLoss(amm, current);
        current = afterSocial;
        realized -= socialLoss;
        return { position: current, realized };
    }

    liquidationPrice(amm: Amm, mmr: number): bigint {
        if (this.size === ZERO) {
            return ZERO;
        }
        const socialLoss = this.socialLoss(amm);
        const fundingFee = this.fundingFee(amm);

        // At liquidation: equity = requiredMargin
        // equity = balance + pricePnl(liquidationPrice) + fundingFee - socialLoss
        // For long: pricePnl = liquidationPrice * size - entryNotional
        // For short: pricePnl = entryNotional - liquidationPrice * size
        // Solving for liquidationPrice:
        if (this.size > ZERO) {
            // liquidationPrice * size = entryNotional + requiredMargin - balance - fundingFee + socialLoss
            // liquidationPrice = (entryNotional + socialLoss - balance - fundingFee) / (size * (1 - mmr/10000))
            const numerator = this.entryNotional + socialLoss - this.balance - fundingFee;
            if (numerator <= ZERO) return ZERO;
            return wdivDown(numerator, wmulUp(abs(this.size), ratioToWad(10_000 - mmr)));
        } else {
            // liquidationPrice * size = entryNotional - requiredMargin + balance + fundingFee - socialLoss
            // liquidationPrice = (entryNotional - socialLoss + balance + fundingFee) / (size * (1 + mmr/10000))
            const numerator = this.entryNotional - socialLoss + this.balance + fundingFee;
            if (numerator <= ZERO) return ZERO;
            return wdivUp(numerator, wmulDown(abs(this.size), ratioToWad(10_000 + mmr)));
        }
    }

    transferAmountFromTargetLeverage(amm: Amm, targetLeverage: bigint, price: bigint): bigint {
        const notional = wmul(abs(this.size), price);
        const targetEquity = wdiv(notional, targetLeverage);
        const currentEquity = this.equity(amm, price);
        return targetEquity - currentEquity;
    }

    /**
     * Check if the position can be adjusted to a target leverage.
     */
    canAdjustToLeverage(targetLeverage: bigint, amm: Amm, markPrice: bigint, initialMarginRatio: number): boolean {
        if (targetLeverage <= 0n) {
            return false;
        }

        const marginDelta = this.transferAmountFromTargetLeverage(amm, targetLeverage, markPrice);

        // If withdrawal, check if it exceeds maxWithdrawable
        if (marginDelta < ZERO) {
            const maxWithdrawable = this.maxWithdrawable(amm, initialMarginRatio, markPrice);
            return abs(marginDelta) <= maxWithdrawable;
        }

        // Deposit is always allowed
        return true;
    }

    /**
     * Combine two positions into one
     */
    static combine(
        amm: Amm,
        position_1: Position,
        position_2: Position
    ): { position: Position; closedSize: bigint; realized: bigint } {
        let position1 = new Position(
            position_1.balance,
            position_1.size,
            position_1.entryNotional,
            position_1.entrySocialLossIndex,
            position_1.entryFundingIndex
        );
        let position2 = new Position(
            position_2.balance,
            position_2.size,
            position_2.entryNotional,
            position_2.entrySocialLossIndex,
            position_2.entryFundingIndex
        );
        let realized = ZERO;

        if (amm.expiry === PERP_EXPIRY) {
            const { position: realizedPosition1, pnl: realizedPnl1 } = Position.realizeFundingFee(amm, position1);
            const { position: realizedPosition2, pnl: realizedPnl2 } = Position.realizeFundingFee(amm, position2);
            position1 = realizedPosition1;
            position2 = realizedPosition2;
            realized = realized + realizedPnl1;
            realized = realized + realizedPnl2;
        }

        const { position: realizedPosition1, socialLoss: socialLoss1 } = Position.realizeSocialLoss(amm, position1);
        const { position: realizedPosition2, socialLoss: socialLoss2 } = Position.realizeSocialLoss(amm, position2);
        position1 = realizedPosition1;
        position2 = realizedPosition2;
        realized = realized - socialLoss1;
        realized = realized - socialLoss2;

        if (position1.size === ZERO || position2.size === ZERO) {
            const merged = position1.size === ZERO ? position2 : position1;
            merged.balance = position1.balance + position2.balance;
            return { position: merged, closedSize: ZERO, realized };
        }

        const combinedSize = position1.size + position2.size;
        const combined = new Position(ZERO, combinedSize, ZERO, ZERO, ZERO);

        let closedSize = ZERO;
        if (position1.size * position2.size < ZERO) {
            closedSize = abs(position1.size) < abs(position2.size) ? abs(position1.size) : abs(position2.size);

            const longPos: Position = position1.size > ZERO ? position1 : position2;
            const shortPos: Position = position1.size > ZERO ? position2 : position1;
            let closedLongNotional: bigint;
            let closedShortNotional: bigint;

            if (combinedSize > ZERO) {
                closedLongNotional = frac(longPos.entryNotional, closedSize, longPos.size);
                closedShortNotional = shortPos.entryNotional;
                combined.entryNotional = longPos.entryNotional - closedLongNotional;
                combined.entrySocialLossIndex = longPos.entrySocialLossIndex;
                combined.entryFundingIndex = longPos.entryFundingIndex;
            } else if (combinedSize < ZERO) {
                closedLongNotional = longPos.entryNotional;
                closedShortNotional = frac(shortPos.entryNotional, closedSize, abs(shortPos.size));
                combined.entryNotional = shortPos.entryNotional - closedShortNotional;
                combined.entrySocialLossIndex = shortPos.entrySocialLossIndex;
                combined.entryFundingIndex = shortPos.entryFundingIndex;
            } else {
                closedLongNotional = longPos.entryNotional;
                closedShortNotional = shortPos.entryNotional;
            }
            const realizedPnl = closedShortNotional - closedLongNotional;
            combined.balance = longPos.balance + shortPos.balance + realizedPnl;
            realized += realizedPnl;
        } else {
            combined.entryNotional = position1.entryNotional + position2.entryNotional;
            combined.entrySocialLossIndex = combinedSize > ZERO ? amm.longSocialLossIndex : amm.shortSocialLossIndex;
            combined.entryFundingIndex = position1.size > ZERO ? amm.longFundingIndex : amm.shortFundingIndex;
            combined.balance = position1.balance + position2.balance;
        }

        return { position: combined, closedSize, realized };
    }

    private static realizeFundingFee(amm: Amm, original: Position): { position: Position; pnl: bigint } {
        if (original.size === ZERO || amm.expiry !== PERP_EXPIRY) {
            return {
                position: new Position(
                    original.balance,
                    original.size,
                    original.entryNotional,
                    original.entrySocialLossIndex,
                    original.entryFundingIndex
                ),
                pnl: ZERO,
            };
        }
        const targetFundingIndex = original.size > ZERO ? amm.longFundingIndex : amm.shortFundingIndex;
        if (targetFundingIndex === original.entryFundingIndex) {
            return {
                position: new Position(
                    original.balance,
                    original.size,
                    original.entryNotional,
                    original.entrySocialLossIndex,
                    original.entryFundingIndex
                ),
                pnl: ZERO,
            };
        }

        const funding = original.fundingFee(amm);
        const position = new Position(
            original.balance + funding,
            original.size,
            original.entryNotional,
            original.entrySocialLossIndex,
            targetFundingIndex
        );
        return { position, pnl: funding };
    }

    private static realizeSocialLoss(amm: Amm, original: Position): { position: Position; socialLoss: bigint } {
        if (original.size === ZERO) {
            return {
                position: new Position(
                    original.balance,
                    original.size,
                    original.entryNotional,
                    original.entrySocialLossIndex,
                    original.entryFundingIndex
                ),
                socialLoss: ZERO,
            };
        }
        const targetSocialLossIndex = original.size > ZERO ? amm.longSocialLossIndex : amm.shortSocialLossIndex;
        if (targetSocialLossIndex === original.entrySocialLossIndex) {
            return {
                position: new Position(
                    original.balance,
                    original.size,
                    original.entryNotional,
                    original.entrySocialLossIndex,
                    original.entryFundingIndex
                ),
                socialLoss: ZERO,
            };
        }

        const socialLoss = original.socialLoss(amm);
        const position = new Position(
            original.balance - socialLoss,
            original.size,
            original.entryNotional,
            targetSocialLossIndex,
            original.entryFundingIndex
        );
        return { position, socialLoss };
    }
}
