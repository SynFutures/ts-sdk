import type { Address } from 'viem';
import { abs, max, ratioToWad, sqrtX96ToWad, tickToWad, wadToTick, wdiv, wdivUp, wmul, wmulInt, wmulUp } from '../math';
import {
    MAX_BATCH_ORDER_COUNT,
    MAX_UINT_24,
    MAX_UINT_128,
    MIN_BATCH_ORDER_COUNT,
    RATIO_BASE,
    WAD,
    ZERO,
} from '../constants';
import {
    Errors,
    ErrorCode,
    MAX_ORDER_OR_RANGE,
    Order,
    PairSnapshot,
    Side,
    sideSign,
    UserSetting,
    type BatchPlaceParam,
    type PlaceParam,
} from '../types';
import type { PlaceSimulation } from './order';

const MIN_INT_128 = -(1n << 127n);
const MAX_INT_128 = (1n << 127n) - 1n;
const MIN_INT_96 = -(1n << 95n);
const MAX_INT_96 = (1n << 95n) - 1n;

type NoncesByTick = ReadonlyMap<number, number> | Readonly<Record<number, number>>;

export interface ScaledLimitOrderSimulateOptions {
    /**
     * Nonces from `Observer.getPearls` for this instrument and expiry, keyed by tick.
     * Supply the block number used for the read. A missing nonce or a read from a different
     * block leaves an unclaimed order's slot occupied in the preview.
     */
    pearlNonces?: { blockNumber: number; byTick: NoncesByTick };
    /**
     * When true, mirrors `Instrument._onlyPlaceNotPaused` allowing authorized liquidators
     * to place batch orders while `placePaused` is enabled (still enforcing `isTradable()`).
     */
    isAuthorizedLiquidator?: boolean;
}

function getKnownPearlNonce(pearlNonces: NoncesByTick | undefined, tick: number): number | undefined {
    if (!pearlNonces) return undefined;
    const map = pearlNonces as ReadonlyMap<number, number>;
    let nonce: number | undefined;
    if (typeof map.get === 'function') {
        nonce = map.get(tick);
    } else if (Object.prototype.hasOwnProperty.call(pearlNonces, tick)) {
        nonce = (pearlNonces as Readonly<Record<number, number>>)[tick];
    }
    return nonce !== undefined && Number.isInteger(nonce) && nonce >= 0 && nonce <= Number(MAX_UINT_24)
        ? nonce
        : undefined;
}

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

// ============================================================================
// Scaled Limit Order
// ============================================================================

export type ScaledOrderLevels =
    { ticks: readonly number[]; pricesWad?: never } | { pricesWad: readonly bigint[]; ticks?: never };

export class ScaledLimitOrderInput {
    public readonly traderAddress: Address;

    public readonly side: Side;
    public readonly baseQuantity: bigint;
    public readonly ticks: readonly number[];
    public readonly sizeDistribution: BatchOrderSizeDistribution;

    constructor(
        traderAddress: Address,
        side: Side,
        baseQuantity: bigint,
        levels: ScaledOrderLevels,
        sizeDistribution: BatchOrderSizeDistribution
    ) {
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
        if (levels.ticks && levels.pricesWad) throw Errors.encoding('Supply either ticks or pricesWad');
        const ticks = levels.ticks ?? levels.pricesWad.map(wadToTick);
        if (ticks.length < MIN_BATCH_ORDER_COUNT || ticks.length > MAX_BATCH_ORDER_COUNT) {
            throw Errors.validation(
                `priceInfo length must be between ${MIN_BATCH_ORDER_COUNT} and ${MAX_BATCH_ORDER_COUNT}`,
                ErrorCode.INVALID_PARAM,
                { length: ticks.length }
            );
        }

        this.traderAddress = traderAddress;
        this.side = side;
        this.baseQuantity = baseQuantity;
        this.ticks = [...ticks];
        this.sizeDistribution = sizeDistribution;
    }

    /**
     * Simulate `Instrument.batchPlace` with exact `Broker.calcBatchPlaceOrders` + `Broker.place` parity:
     * - Upfront tradability / `placePaused` / `DORMANT` check matching `Instrument.batchPlace`
     * - `sizes[i] = wmulInt(signedSize, ratioToWad(ratios[i]))` (`Broker.sol:91`)
     * - Checks the `uint128` margin computed by `Broker.calcBatchPlaceOrders` before any level is placed.
     * - Applies `LibAccount.pullMargin` quote-token atom rounding during each level's placement.
     * - Tracks occupied current order slots and counts all unclaimed orders toward `MAX_ORDER_OR_RANGE = 30`.
     * - Returns exact `batchPlaceParam` (`expiry`, `ticks`, `ratios`, `size`, `leverage`, `deadline`) for signing
     */
    simulate(
        snapshot: PairSnapshot,
        userSetting: UserSetting,
        options?: ScaledLimitOrderSimulateOptions
    ): ScaledLimitOrderSimulation {
        const { instrumentSetting, amm, priceData } = snapshot;

        // Validate leverage
        userSetting.validateLeverage(instrumentSetting.maxLeverage);

        // Instrument.batchPlace checks _onlyPlaceNotPaused(), onlyTradeable(expiry), and amm.status != DORMANT upfront
        const tradability = options?.isAuthorizedLiquidator
            ? snapshot.isTradable()
            : snapshot.isOrderPlacementTradable();
        if (!tradability.tradable) {
            throw Errors.simulation(tradability.reason || 'Instrument not tradable', ErrorCode.SIMULATION_FAILED);
        }

        const { markPrice } = priceData;
        if (markPrice <= ZERO) {
            throw Errors.simulation('Mark price unavailable', ErrorCode.MISSING_MARK_PRICE);
        }

        const alignedTicks = this.ticks.map((tick) => instrumentSetting.alignOrderTick(tick));
        const minOrderSizes = alignedTicks.map((tick) => instrumentSetting.minOrderSizeAtTick(tick));
        const signedTotalSize = this.baseQuantity * BigInt(sideSign(this.side));
        if (signedTotalSize < MIN_INT_128 || signedTotalSize > MAX_INT_128) {
            throw Errors.validation('Batch order total size exceeds int128', ErrorCode.OVERFLOW, {
                size: signedTotalSize.toString(),
            });
        }

        // Determine ratios based on size distribution
        const ratios = this.calcRatios(alignedTicks.length, minOrderSizes, signedTotalSize);
        const deadline = userSetting.getDeadline(snapshot.blockInfo.timestamp);

        const batchPlaceParam: BatchPlaceParam = {
            expiry: snapshot.expiry,
            ticks: [...alignedTicks],
            ratios: [...ratios],
            size: signedTotalSize,
            leverage: userSetting.leverage,
            deadline,
        };

        // Broker.calcBatchPlaceOrders computes and casts margins before Instrument can catch individual placement failures.
        const levels = alignedTicks.map((tick, index) => {
            const ratio = ratios[index];
            const signedPortionSize = wmulInt(signedTotalSize, ratioToWad(ratio));
            const absPortionSize = abs(signedPortionSize);
            const marginPrice = max(markPrice, tickToWad(tick));
            const rawAmount = wdivUp(wmulUp(marginPrice, absPortionSize), userSetting.leverage);
            if (rawAmount > MAX_UINT_128) {
                throw Errors.simulation('Batch order margin exceeds uint128', ErrorCode.OVERFLOW, {
                    index,
                    tick,
                    amount: rawAmount.toString(),
                });
            }
            return { tick, ratio, signedPortionSize, absPortionSize, marginPrice, rawAmount };
        });

        const fairPrice = sqrtX96ToWad(amm.sqrtPX96);
        const imrWad = ratioToWad(instrumentSetting.imr);
        const fairDeviationExceeded = wdiv(abs(fairPrice - markPrice), markPrice) > imrWad;

        const pearlNonces = options?.pearlNonces;
        const snapshotNonces = pearlNonces?.blockNumber === snapshot.blockInfo.height ? pearlNonces.byTick : undefined;

        // Observer._buildPortfolio reports the pearl's aggregate `taken` across all makers at the current nonce,
        // so only release a tick when the current pearl nonce is known to have advanced past `oid.nonce`.
        const occupiedTicks = new Set<number>();
        const unknownNonceTicks = new Set<number>();
        for (const oid of snapshot.portfolio.oids) {
            const { tick, nonce } = Order.unpackKey(oid);
            const currentNonce = getKnownPearlNonce(snapshotNonces, tick);
            if (currentNonce === undefined) {
                occupiedTicks.add(tick);
                unknownNonceTicks.add(tick);
            } else if (currentNonce === nonce) {
                occupiedTicks.add(tick);
            }
        }
        let orderCount = snapshot.portfolio.oids.length;
        let uncertainSlotCount = 0;
        let involvedFund = amm.involvedFund;

        const orders: (ScaledOrderDetail | null)[] = [];
        const failures: ScaledLimitOrderSimulation['failures'] = [];

        for (const [
            i,
            { tick, ratio, signedPortionSize, absPortionSize, marginPrice, rawAmount },
        ] of levels.entries()) {
            if (absPortionSize === ZERO) {
                failures.push({ index: i, tick, reason: 'Allocated order size rounds to zero' });
                orders.push(null);
                continue;
            }

            try {
                // 1. Tick alignment, bounds, side, and 2*IMR mark-price deviation (Broker.sol:40-52)
                const tickValidation = instrumentSetting.isTickValidForLimitOrder(tick, this.side, amm.tick, markPrice);
                if (!tickValidation.valid) {
                    throw Errors.validation(
                        tickValidation.reason || 'Invalid tick for limit order',
                        ErrorCode.INVALID_TICK,
                        { tick, side: this.side, ammTick: amm.tick }
                    );
                }

                // 2. Fair price deviation (Broker.sol:48-49)
                if (fairDeviationExceeded) {
                    throw Errors.validation('FairDeviation: fair price deviation too large', ErrorCode.INVALID_PARAM, {
                        fairPrice: fairPrice.toString(),
                        markPrice: markPrice.toString(),
                        maxDeviation: imrWad.toString(),
                    });
                }

                // 3. Quote-token atom rounding (Broker.sol:54)
                const pulledAmount = roundUpMarginPull(rawAmount, instrumentSetting.quoteDecimals);

                // 4. IMR check (Broker.sol:58-60)
                const orderValueForImr = wmul(marginPrice, absPortionSize);
                const minAmount = wmulUp(orderValueForImr, imrWad);
                if (pulledAmount < minAmount) {
                    throw Errors.validation(
                        'OrderImrUnsafe: order margin below minimum required for IMR',
                        ErrorCode.INVALID_AMOUNT,
                        {
                            amount: pulledAmount.toString(),
                            minMarginRequired: minAmount.toString(),
                        }
                    );
                }

                // 5. Minimum order value check (Broker.sol:63-65)
                const currentNonce = getKnownPearlNonce(snapshotNonces, tick);
                const order = new Order(pulledAmount, signedPortionSize, tick, currentNonce);
                if (order.value < instrumentSetting.minOrderValue) {
                    throw Errors.validation(
                        'OrderTrivial: order value below minimum order value',
                        ErrorCode.INVALID_PARAM,
                        {
                            orderValue: order.value.toString(),
                            minOrderValue: instrumentSetting.minOrderValue.toString(),
                        }
                    );
                }

                // 6. Pearl int96 order size bound (LibPearl.updateTickOrder) & AMM involvedFund uint128 bound (Broker.place)
                if (signedPortionSize < MIN_INT_96 || signedPortionSize > MAX_INT_96) {
                    throw Errors.validation('Order size exceeds int96 pearl limit', ErrorCode.OVERFLOW, {
                        tick,
                        size: signedPortionSize.toString(),
                    });
                }
                if (involvedFund + pulledAmount > MAX_UINT_128) {
                    throw Errors.simulation('AMM involvedFund exceeds uint128', ErrorCode.OVERFLOW, {
                        tick,
                        involvedFund: involvedFund.toString(),
                        amount: pulledAmount.toString(),
                    });
                }

                // 7. Evolving LibAccount.addOrder checks: OrderOccupied & OrderFull (LibAccount.sol:115-125)
                if (occupiedTicks.has(tick)) {
                    if (unknownNonceTicks.has(tick) && orderCount + uncertainSlotCount < MAX_ORDER_OR_RANGE) {
                        // Without pearlNonces, an advanced nonce on-chain could allow this level into the next slot.
                        uncertainSlotCount += 1;
                        unknownNonceTicks.delete(tick);
                    }
                    throw Errors.validation(
                        `OrderOccupied: order slot already occupied at tick ${tick}`,
                        ErrorCode.INVALID_TICK,
                        {
                            tick,
                        }
                    );
                }
                if (orderCount >= MAX_ORDER_OR_RANGE) {
                    throw Errors.validation(
                        `OrderFull: portfolio already holds maximum ${MAX_ORDER_OR_RANGE} orders`,
                        ErrorCode.INVALID_PARAM,
                        { orderCount, maxOrders: MAX_ORDER_OR_RANGE }
                    );
                }
                if (orderCount + uncertainSlotCount >= MAX_ORDER_OR_RANGE) {
                    throw Errors.validation(
                        `OrderFull: remaining order slot capacity is indeterminate without pearlNonces (up to ${orderCount + uncertainSlotCount}/${MAX_ORDER_OR_RANGE} slots may be occupied)`,
                        ErrorCode.INVALID_PARAM,
                        { orderCount, uncertainSlotCount, maxOrders: MAX_ORDER_OR_RANGE }
                    );
                }

                // Level succeeded -> evolve occupied ticks, order count, and AMM involvedFund for subsequent levels
                occupiedTicks.add(tick);
                orderCount += 1;
                involvedFund += pulledAmount;

                const placeParam: PlaceParam = {
                    expiry: snapshot.expiry,
                    tick,
                    size: signedPortionSize,
                    amount: pulledAmount,
                    deadline,
                };

                orders.push({
                    ratio,
                    param: placeParam,
                    simulation: { order },
                });
            } catch (error) {
                failures.push({ index: i, tick, reason: error instanceof Error ? error.message : String(error) });
                orders.push(null);
            }
        }

        const minBase = minOrderSizes.reduce((total, minSize, index) => {
            const ratioWad = ratioToWad(ratios[index]);
            // Invert half-up rounding for the absolute size of this level.
            const numerator = max(1n, minSize) * WAD - WAD / 2n;
            return max(total, (numerator + ratioWad - 1n) / ratioWad);
        }, ZERO);
        return { orders, failures, minBase, batchPlaceParam };
    }

    /**
     * Calculate order size ratios based on distribution strategy.
     * For RANDOM distribution, falls back to FLAT if tentative ratios violate minimum size constraints.
     */
    private calcRatios(orderCount: number, minOrderSizes: bigint[], signedTotalSize: bigint): number[] {
        if (this.sizeDistribution === BatchOrderSizeDistribution.RANDOM) {
            const tentativeRatios = generateBatchOrderRatios(this.sizeDistribution, orderCount);
            const tentativeSizes = tentativeRatios.map((ratio) => abs(wmulInt(signedTotalSize, ratioToWad(ratio))));
            const violates = tentativeSizes.some((size, index) => size < minOrderSizes[index]);
            const minTotal = minOrderSizes.reduce((sum, size) => sum + size, ZERO);
            return violates && minTotal < this.baseQuantity
                ? generateBatchOrderRatios(BatchOrderSizeDistribution.FLAT, orderCount)
                : tentativeRatios;
        }
        return generateBatchOrderRatios(this.sizeDistribution, orderCount);
    }
}

export interface ScaledOrderDetail {
    ratio: number;
    param: PlaceParam;
    /** The simulated nonce is unknown until the pearl is read at the snapshot block. */
    simulation: PlaceSimulation<number | undefined>;
    /**
     * Note: minOrderSize can be derived from `instrumentSetting.minOrderSizeAtTick(param.tick)`
     */
}

export interface ScaledLimitOrderSimulation {
    /** Reasons for the null slots in orders, keyed by the original level index. */
    failures: { index: number; tick: number; reason: string }[];
    orders: (ScaledOrderDetail | null)[];
    /**
     * Minimum base quantity required to ensure all orders meet their minimum size constraints.
     */
    minBase: bigint;
    /**
     * Exact `Instrument.batchPlace` payload (`expiry`, `ticks`, `ratios`, `size`, `leverage`, `deadline`)
     * matching the simulated batch without post-preview ratio redistribution.
     */
    batchPlaceParam: BatchPlaceParam;
}

// ============================================================================
// Batch Order Size Distribution
// ============================================================================

const RANDOM_SPREAD = 0.05;

export enum BatchOrderSizeDistribution {
    FLAT = 'FLAT',
    UPPER = 'UPPER',
    LOWER = 'LOWER',
    RANDOM = 'RANDOM',
}

/**
 * Generate ratios for batch orders based on size distribution strategy.
 * Ratios sum up to {@link RATIO_BASE}.
 */
export function generateBatchOrderRatios(sizeDistribution: BatchOrderSizeDistribution, orderCount: number): number[] {
    if (!Number.isSafeInteger(orderCount)) {
        throw Errors.validation('orderCount must be a safe integer', ErrorCode.INVALID_PARAM, { orderCount });
    }
    if (orderCount <= 0) {
        throw Errors.validation('orderCount must be positive', ErrorCode.INVALID_PARAM, { orderCount });
    }
    if (orderCount > MAX_BATCH_ORDER_COUNT) {
        throw Errors.validation(`orderCount must be between 1 and ${MAX_BATCH_ORDER_COUNT}`, ErrorCode.INVALID_PARAM, {
            orderCount,
            maxOrderCount: MAX_BATCH_ORDER_COUNT,
        });
    }

    switch (sizeDistribution) {
        case BatchOrderSizeDistribution.FLAT:
            return generateFlatRatios(orderCount);
        case BatchOrderSizeDistribution.UPPER:
            return generateWeightedRatios(orderCount, (index) => index + 1);
        case BatchOrderSizeDistribution.LOWER:
            return generateWeightedRatios(orderCount, (index) => orderCount - index);
        case BatchOrderSizeDistribution.RANDOM:
            return generateRandomRatios(orderCount);
        default:
            throw Errors.validation(
                `Invalid batch order size distribution: ${sizeDistribution}`,
                ErrorCode.INVALID_PARAM,
                { sizeDistribution }
            );
    }
}

function generateFlatRatios(orderCount: number): number[] {
    const baseRatio = Math.floor(RATIO_BASE / orderCount);
    const remainder = RATIO_BASE - baseRatio * orderCount;
    const ratios = Array(orderCount).fill(baseRatio);
    ratios[orderCount - 1] += remainder;
    return ratios;
}

function generateWeightedRatios(orderCount: number, weightFn: (index: number) => number): number[] {
    const weights = Array.from({ length: orderCount }, (_, index) => weightFn(index));
    const sum = weights.reduce((acc, weight) => acc + weight, 0);
    if (sum === 0) {
        return generateFlatRatios(orderCount);
    }
    let totalRatio = 0;
    const ratios = weights.map((weight) => {
        const ratio = Math.floor((weight * RATIO_BASE) / sum);
        totalRatio += ratio;
        return ratio;
    });
    ratios[orderCount - 1] += RATIO_BASE - totalRatio;
    return ratios;
}

function generateRandomRatios(orderCount: number): number[] {
    const average = RATIO_BASE / orderCount;
    const minRatio = Math.ceil(average * (1 - RANDOM_SPREAD));
    const maxRatio = Math.floor(average * (1 + RANDOM_SPREAD));
    const ratios: number[] = [];

    for (let i = 0; i < orderCount; i++) {
        const ratio = Math.floor(average * (1 - RANDOM_SPREAD + Math.random() * RANDOM_SPREAD * 2));
        ratios.push(Math.max(minRatio, Math.min(maxRatio, ratio)));
    }

    adjustRatiosToTotal(ratios, minRatio, maxRatio);
    return ratios;
}

function adjustRatiosToTotal(ratios: number[], minRatio: number, maxRatio: number) {
    let currentTotal = ratios.reduce((acc, ratio) => acc + ratio, 0);
    const targetTotal = RATIO_BASE;
    const increment = currentTotal < targetTotal ? 1 : -1;
    const maxIterations = ratios.length * Math.abs(targetTotal - currentTotal);

    let iterations = 0;
    while (currentTotal !== targetTotal && iterations < maxIterations) {
        let adjusted = false;
        for (let i = 0; i < ratios.length && currentTotal !== targetTotal; i++) {
            const nextValue = ratios[i] + increment;
            if (nextValue >= minRatio && nextValue <= maxRatio) {
                ratios[i] = nextValue;
                currentTotal += increment;
                adjusted = true;
            }
        }
        if (!adjusted) {
            break;
        }
        iterations++;
    }

    const finalTotal = currentTotal;
    if (finalTotal !== targetTotal) {
        ratios[ratios.length - 1] += targetTotal - finalTotal;
    }
}
