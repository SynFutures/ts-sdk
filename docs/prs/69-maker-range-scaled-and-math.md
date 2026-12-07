# PR #69 — Align range, scaled limit order, and LibMath simulations

- Repository `SynFutures/ts-sdk` [PR #69](https://github.com/SynFutures/ts-sdk/pull/69)
- Branch `fix/maker-range-scaled-and-math` into `main` (`798c6c8a3c9836769a7a053cab97806ace0172c3`)
- Tier 1 Round 1 verified against the local `v3-contracts` checkout at `a0133af3`.

## Findings and design

- **Aligned limit order prices.** `tickToWad` and `wadToTick` follow contract rounding for sizing. Both SDK alignment methods return `tickToDisplayWad(alignedTick)`, so a tick such as 1 survives conversion through a price-based batch at AMM tick 0. At `MAX_TICK` (443636), the display value is capped at `MAX_PRICE_WAD`. That price maps to `MAX_TICK - 1`, and adding another wei exceeds the contract's WAD bound.
- **LP add.** `Liquidity.add` validates deltas against the IMR minimum and the `16096` cap before it floors the lower edge and ceils the upper edge to range spacing. The aligned edge is the furthest delta that can reach that edge. Cap each delta, replay the contract's alignment, and reject an unreachable range with `AddInvalidTickDelta`. At AMM tick 3, upper tick 16100 requires calldata delta 16096 because tick 16099 rounds to 16100. A distance below the minimum cannot reach the same edge with a larger delta.
- **LP remove.** The observer returns zero when the oracle read fails. Reject a nonpositive mark before updating funding strictly for perpetuals (`snapshot.expiry === PERP_EXPIRY`, matching `Liquidity.sol:114-117`), allowing dated-future removals to proceed when `markPrice === 0n`, then realize the existing position's funding and social loss before combining it with the range position. Keep the signed `Range.toPosition` math and forward-check the minimum margin against both asymmetric range edges.
- **Scaled limit orders.** Validate mark availability, `int128` total size (`MIN_INT_128 <= signedTotalSize <= MAX_INT_128`), and all raw `uint128` margins before per-level placement. Size each order with half-up `wmulInt` and apply the same rounding in reverse to find `minBase`. Because `Observer._buildPortfolio` reports aggregate `pearl.taken` across all makers at the current nonce, only release an unclaimed `oid`'s tick when optional `options.pearlNonces` proves the tick's current pearl nonce has advanced past `oid.nonce` (defaulting conservatively to occupied when omitted), while all unclaimed `oids` still count toward the 30-slot `OrderFull` cap. Successful placements reserve their tick for the rest of the batch, and `batchPlaceParam` preserves the submitted ticks and ratios.
- **Depth chart boundaries (`packages/perpv3-ts/src/frontend/chart.ts`, `packages/perpv3-ts/src/utils/depth.ts`)**: Use `tickToDisplayWad` for the default `minPriceDelta` round-trip in `getDepthRangeDataByLiquidityDetails` and include resting maker orders at the boundary endpoint tick in `buildDepthLevels` so initialized boundary ticks (such as `amm.tick = 49` with `tids = [-100, 50]` and `pearl.left = -2 * WAD`) retain both tick labels and resting order quantities.

## Tier 2 (`gpt-6.2-astra` `xhigh` `#6214431284`)

- **`[P2]` Shared range tick-delta validation & `uint96` add margin bound (`packages/perpv3-ts/src/types/setting.ts`, `packages/perpv3-ts/src/actions/range.ts`)**: Added `InstrumentSetting.resolveAddRangeTickDeltas` and delegated both `isRangeTickPairValid` and `AddInput.simulate` to it so `TICK_DELTA_MAX (16096)` and outward range-spacing alignment stay 100% consistent; also checked `roundedAmount <= MAX_UINT_96` in `AddInput.simulate` (`[P3]`).
- **`[P2]` Cleared closed position on remove (`packages/perpv3-ts/src/actions/range.ts`)**: `RemoveInput.simulate` returns `Position.empty()` as `postPosition` when `combinedPosition.size === 0n` and `combinedPosition.balance >= 0n` (matching `LibAccount.updatePosition` crediting the closed balance to Gate and deleting the stored position).
- **`[P2]` `Order.targetPrice` display vs contract math (`packages/perpv3-ts/src/types/order.ts`)**: `Order.targetPrice` returns `tickToDisplayWad(this.tick)` while `value`, `leverage`, and `marginForLeverage` continue using contract-exact `tickToWad(this.tick)`.
- **`[P2]` Boundary resting order in depth chart (`packages/perpv3-ts/src/utils/depth.ts`)**: `buildDepthLevels` adds resting maker orders at the boundary endpoint tick (`currTick +/- tickDelta`) when within `length`, without introducing an unrelated extra AMM curve interval when an order sits at `endTick`.
- **`[P2]` `AddLiquidityExceedMax` & `ScaledLimitOrderInput` `isAuthorizedLiquidator` / Map-like `pearlNonces` (`packages/perpv3-ts/src/actions/range.ts`, `packages/perpv3-ts/src/actions/scaledLimitOrder.ts`)**: Added `liquidity <= MAX_LIQUIDITY_PER_TICK` (`LibConst.MAX_LIQUIDITY_PER_TICK`) check in `AddInput.simulate`, added optional `isAuthorizedLiquidator?: boolean` to `ScaledLimitOrderSimulateOptions` to bypass `placePaused` while enforcing `isTradable()`, and replaced `instanceof Map` with a `.get` function check in `getKnownPearlNonce`.
- **`[P2]` `ScaledLimitOrderInput` `int96` pearl bound, running `amm.involvedFund`, uncertain slot propagation, & known pearl nonce (`packages/perpv3-ts/src/actions/scaledLimitOrder.ts`)**: Enforced signed `int96` per-level pearl size bound (`LibPearl.updateTickOrder`) and running `involvedFund + pulledAmount <= MAX_UINT_128` (`Broker.place`) before updating slots; propagated `uncertainSlotCount` when `options.pearlNonces` is omitted for an unclaimed `oid` tick near `MAX_ORDER_OR_RANGE (30)`; constructed simulated `Order` instances with `currentNonce ?? 0`; and cited `Observer.getPearls(instrument, expiry, [tick])` in JSDoc (`[P3]`).

The Round 1 edits in `setting.ts` cover one import and two display-price assignments only. The current PR #67 branch also changes the adjacent tick-selection lines in `alignLimitOrderTargetPrice`. A three-way merge reproduces a conflict in that method. The combined method keeps PR #67's tick selection and calls `tickToDisplayWad` on the result. The branch already shares the trade fixture with PR #67. At tick 0, the combined fixture uses exact WAD and PR #67's zero stability fee.

## Maker simulation flow

```mermaid
%%{init: {"htmlLabels": false, "themeCSS": ".edgeLabel rect { fill: #f1f5f9; opacity: 1; } .edgeLabel text { fill: #0f172a; }", "flowchart": {"htmlLabels": false, "nodeSpacing": 14, "rankSpacing": 20}}}%%
flowchart LR
    classDef pricing fill:#dbeafe,stroke:#1d4ed8,color:#0f172a,stroke-width:1.5px,font-size:11px
    classDef maker fill:#dcfce7,stroke:#15803d,color:#0f172a,stroke-width:1.5px,font-size:11px

    PRICE["Price math\nWAD & ticks"]:::pricing -->|"ticks"| RANGE["LP range\nDeltas & funding"]:::maker
    RANGE -->|"WAD prices"| BATCH["Scaled orders\nMargin & slots"]:::maker
    BATCH -->|"payloads"| RESULT["Calldata &\nSimulation"]:::pricing

    linkStyle default font-size:11px
```

## Implemented changes

These patch excerpts use `origin/main` as the base.

### Contract conversion and price alignment

```diff
diff --git a/packages/perpv3-ts/src/math.ts b/packages/perpv3-ts/src/math.ts
index bc345b7..3f983c6 100644
--- a/packages/perpv3-ts/src/math.ts
+++ b/packages/perpv3-ts/src/math.ts
@@ -217,10 +220,32 @@ export function ratioToWad(ratio: bigint | number | string): bigint {

+/**
+ * Contract-exact Q64.96 sqrt price to WAD conversion, matching `LibMath.sqrtX96ToWad`.
+ */
 export function sqrtX96ToWad(sqrtPX96: bigint): bigint {
     const px96 = mulDiv(sqrtPX96, sqrtPX96, Q96);
-    return mulDiv(px96, WAD, Q96) + 1n;
+    return mulDiv(px96, WAD, Q96);
 }

+/**
+ * Contract-exact WAD price to Q64.96 sqrt price conversion, matching `LibMath.wadToSqrtX96`.
+ */
 export function wadToSqrtX96(price: bigint): bigint {
-    const x96 = (price * Q96) / WAD;
-    return sqrt(x96 * Q96);
+    if (price < ZERO || price > MAX_PRICE_WAD) {
+        throw Errors.calculation('PRICE_WAD', ErrorCode.CALCULATION_FAILED, { price: price.toString() });
+    }
+    return sqrt(mulDiv(price, Q96 * Q96, WAD));
+}
+
+/**
+ * Adds 1 WAD wei if the inverse conversion would otherwise fall below the input sqrt price.
+ * At `MAX_SQRT_RATIO` (`MAX_TICK`, 443636), the display price is capped at `MAX_PRICE_WAD`
+ * because adding 1 wei would exceed the contract bound in `wadToSqrtX96`.
+ * `wadToTick(MAX_PRICE_WAD)` returns `MAX_TICK - 1`.
+ */
+export function sqrtX96ToDisplayWad(sqrtPX96: bigint): bigint {
+    const wad = sqrtX96ToWad(sqrtPX96);
+    if (wad < MAX_PRICE_WAD && wadToSqrtX96(wad) < sqrtPX96) {
+        return wad + ONE;
+    }
+    return wad;
 }
@@ -271,3 +296,3 @@ export function tickToSqrtX96(tick: number): bigint {
 export function sqrtX96ToTick(sqrtRatioX96: bigint): number {
-    if (sqrtRatioX96 < MIN_SQRT_RATIO || sqrtRatioX96 >= MAX_SQRT_RATIO) {
+    if (sqrtRatioX96 < MIN_SQRT_RATIO || sqrtRatioX96 > MAX_SQRT_RATIO) {
         throw Errors.calculation('SQRT_RATIO', ErrorCode.CALCULATION_FAILED, { sqrtRatioX96: sqrtRatioX96.toString() });
@@ -320,2 +345,10 @@ export function tickToWad(tick: number): bigint {

+/**
+ * Returns a WAD price that round-trips through `wadToTick` for ticks below `MAX_TICK`.
+ * For `MAX_TICK` (443636), returns `MAX_PRICE_WAD`, which maps to `MAX_TICK - 1`.
+ */
+export function tickToDisplayWad(tick: number): bigint {
+    return sqrtX96ToDisplayWad(tickToSqrtX96(tick));
+}
+
 export function wadToTick(priceWad: bigint): number {
diff --git a/packages/perpv3-ts/src/frontend/chart.ts b/packages/perpv3-ts/src/frontend/chart.ts
index 0ef2030..483f140 100644
--- a/packages/perpv3-ts/src/frontend/chart.ts
+++ b/packages/perpv3-ts/src/frontend/chart.ts
@@ -1,3 +1,3 @@
 import { formatUnits } from 'viem';
-import { wadToTick, tickToWad } from '../math';
+import { wadToTick, tickToDisplayWad, tickToWad } from '../math';
 import { buildDepthLevels } from '../utils/depth';
@@ -29,5 +29,6 @@ export function getDepthRangeDataByLiquidityDetails(
     const bnMin = (left: bigint, right: bigint): bigint => (left > right ? right : left);
+    const ammDisplayPrice = tickToDisplayWad(liquidityDetails.amm.tick);
     const minPriceDelta = bnMin(
-        tickToWad(Number(maxTick)) - tickToWad(liquidityDetails.amm.tick),
-        tickToWad(liquidityDetails.amm.tick) - tickToWad(minTick)
+        tickToDisplayWad(Number(maxTick)) - ammDisplayPrice,
+        ammDisplayPrice - tickToDisplayWad(minTick)
     );
@@ -35,3 +36,3 @@ export function getDepthRangeDataByLiquidityDetails(
         ? wadToTick(upperPrice) - liquidityDetails.amm.tick
-        : wadToTick(tickToWad(liquidityDetails.amm.tick) + minPriceDelta) - liquidityDetails.amm.tick;
+        : wadToTick(ammDisplayPrice + minPriceDelta) - liquidityDetails.amm.tick;
     const rightLength = Number((tickToWad(rightTickDelta) / 10n ** 14n / BigInt(stepRatio)).toString());
@@ -50,3 +51,3 @@ export function getDepthRangeDataByLiquidityDetails(
         ? liquidityDetails.amm.tick - wadToTick(lowerPrice)
-        : liquidityDetails.amm.tick - wadToTick(tickToWad(liquidityDetails.amm.tick) - minPriceDelta);
+        : liquidityDetails.amm.tick - wadToTick(ammDisplayPrice - minPriceDelta);
     const leftLength = Number((tickToWad(leftTickDelta) / 10n ** 14n / BigInt(stepRatio)).toString());
diff --git a/packages/perpv3-ts/src/types/setting.ts b/packages/perpv3-ts/src/types/setting.ts
index 1fd7ed1..f9fb405 100644
--- a/packages/perpv3-ts/src/types/setting.ts
+++ b/packages/perpv3-ts/src/types/setting.ts
@@ -14,2 +14,3 @@ import {
 } from '../constants';
+import { tickToDisplayWad } from '../math';
 import { Errors, ErrorCode } from './error';
@@ -312,3 +313,3 @@ export class InstrumentSetting {
         const alignedTick = this.alignOrderTick(wadToTick(price));
-        const alignedPrice = tickToWad(alignedTick);
+        const alignedPrice = tickToDisplayWad(alignedTick);
         return { alignedTick, alignedPrice };
@@ -321,3 +322,3 @@ export class InstrumentSetting {
         const alignedTick = this.alignOrderTick(tick);
-        const alignedPrice = tickToWad(alignedTick);
+        const alignedPrice = tickToDisplayWad(alignedTick);
         return { alignedTick, alignedPrice };
```

### Range positions and calldata

```diff
diff --git a/packages/perpv3-ts/src/types/range.ts b/packages/perpv3-ts/src/types/range.ts
index a4639d1..db19b6f 100644
--- a/packages/perpv3-ts/src/types/range.ts
+++ b/packages/perpv3-ts/src/types/range.ts
@@ -81,3 +85,4 @@ export class Range {

-        const earnedByBase = wmul(removeDeltaBase - entryDeltaBase, fair);
+        const size = removeDeltaBase - entryDeltaBase;
+        const earnedByBase = wmulInt(size, fair);
         const earnedByQuote = removeDeltaQuote - entryDeltaQuote;
diff --git a/packages/perpv3-ts/src/actions/range.ts b/packages/perpv3-ts/src/actions/range.ts
index c4f1d75..3013725 100644
--- a/packages/perpv3-ts/src/actions/range.ts
+++ b/packages/perpv3-ts/src/actions/range.ts
@@ -64,11 +122,66 @@ export class AddInput {

-        const imr = instrumentSetting.imr;
+        const { minTickDelta } = instrumentSetting;
+        const resolved = instrumentSetting.resolveAddRangeTickDeltas(this.tickLower, this.tickUpper, ammTick);
+        if (!resolved) {
+            throw Errors.validation(
+                `AddInvalidTickDelta: no tick deltas in [${minTickDelta}, ${TICK_DELTA_MAX}] align to [${lowerTick}, ${upperTick}]`,
+                ErrorCode.INVALID_TICK,
+                { ammTick, lowerTick, upperTick, minTickDelta, maxTickDelta: TICK_DELTA_MAX }
+            );
+        }
+        const { tickDeltaLower, tickDeltaUpper } = resolved;

-        // Align ticks to range spacing
-        const upperTick = instrumentSetting.alignRangeTickUpper(this.tickUpper);
-        const lowerTick = instrumentSetting.alignRangeTickLower(this.tickLower);
+        // LibAccount.addRange: check RangeOccupied & RangeFull (30)
+        const rangeKey = Range.packKey(lowerTick, upperTick);
+        const existingIdx = portfolio.rids.indexOf(rangeKey);
+        if (
+            existingIdx !== -1 &&
+            (portfolio.ranges[existingIdx] === undefined || portfolio.ranges[existingIdx].liquidity > ZERO)
+        ) {
+            throw Errors.validation(
+                `RangeOccupied: range already exists at [${lowerTick}, ${upperTick}]`,
+                ErrorCode.INVALID_TICK,
+                { tickLower: lowerTick, tickUpper: upperTick }
+            );
+        }
+        if (portfolio.rids.length >= MAX_ORDER_OR_RANGE) {
+            throw Errors.validation(
+                `RangeFull: portfolio already holds maximum ${MAX_ORDER_OR_RANGE} ranges`,
+                ErrorCode.INVALID_PARAM,
+                { rangeCount: portfolio.rids.length, maxRanges: MAX_ORDER_OR_RANGE }
+            );
+        }

-        // Create a temporary Range instance to use its methods
+        // Liquidity.add (Liquidity.sol:74-87): pullMargin atom rounding + uint96 encode bound + AddTrivial check
+        const roundedAmount = roundUpMarginPull(this.marginAmount, instrumentSetting.quoteDecimals);
+        if (roundedAmount > MAX_UINT_96) {
+            throw Errors.validation('Add margin amount exceeds uint96', ErrorCode.OVERFLOW, {
+                amount: roundedAmount.toString(),
+            });
+        }
+        const imr = instrumentSetting.imr;
         const tempRange = new Range(0n, 0n, 0n, ammForAdd.sqrtPX96, lowerTick, upperTick);
-        const { liquidity } = tempRange.calcEntryDelta(ammForAdd.sqrtPX96, this.marginAmount, imr);
+        const { liquidity } = tempRange.calcEntryDelta(ammForAdd.sqrtPX96, roundedAmount, imr);
+
+        const minLiquidity = instrumentSetting.minLiquidity(ammForAdd.sqrtPX96);
+        if (liquidity < minLiquidity) {
+            throw Errors.validation(
+                `AddTrivial: range liquidity ${liquidity.toString()} below minimum ${minLiquidity.toString()}`,
+                ErrorCode.INVALID_SIZE,
+                {
+                    liquidity: liquidity.toString(),
+                    minLiquidity: minLiquidity.toString(),
+                }
+            );
+        }
+        if (liquidity > MAX_LIQUIDITY_PER_TICK) {
+            throw Errors.validation(
+                `AddLiquidityExceedMax: range liquidity ${liquidity.toString()} exceeds MAX_LIQUIDITY_PER_TICK`,
+                ErrorCode.OVERFLOW,
+                {
+                    liquidity: liquidity.toString(),
+                    maxLiquidityPerTick: MAX_LIQUIDITY_PER_TICK.toString(),
+                }
+            );
+        }

@@ -181,10 +279,46 @@ export class RemoveInput {

-        // foundRange is already a Range instance with ticks, so we can use it directly
-        const rangeWithTicks = foundRange;
-        const removedPosition = rangeWithTicks.toPosition(amm);
-        const postPosition = Position.combine(amm, removedPosition, portfolio.position).position;
+        // Liquidity.remove only reads the oracle and updates funding for perpetuals (Liquidity.sol:114-117).
+        if (snapshot.expiry === PERP_EXPIRY && snapshot.priceData.markPrice <= ZERO) {
+            throw Errors.simulation('Mark price unavailable', ErrorCode.MISSING_MARK_PRICE);
+        }
+        const updatedAmm = snapshot.updateAmmFundingIndex();
+        const plainRange = foundRange as {
+            liquidity: bigint;
+            entryFeeIndex: bigint;
+            balance: bigint;
+            sqrtEntryPX96: bigint;
+        };
+        const rangeWithTicks =
+            foundRange instanceof Range
+                ? foundRange
+                : new Range(
+                      plainRange.liquidity,
+                      plainRange.entryFeeIndex,
+                      plainRange.balance,
+                      plainRange.sqrtEntryPX96,
+                      this.tickLower,
+                      this.tickUpper
+                  );
+
+        const removedPosition = rangeWithTicks.toPosition(updatedAmm);
+        const existingPosition = realizePosition(updatedAmm, Position.ensureInstance(portfolio.position));
+        const combinedPosition = Position.combine(updatedAmm, removedPosition, existingPosition).position;
+
+        if (combinedPosition.size === ZERO && combinedPosition.balance < ZERO) {
+            throw Errors.simulation(
+                'PositionBankrupt: removing range leaves closed position with negative balance',
+                ErrorCode.INSUFFICIENT_MARGIN,
+                {
+                    balance: combinedPosition.balance.toString(),
+                    deficit: (-combinedPosition.balance).toString(),
+                }
+            );
+        }
+
+        // LibAccount.updatePosition credits a non-negative closed balance to Gate and deletes the stored position.
+        const postPosition = combinedPosition.size === ZERO ? Position.empty() : combinedPosition;

         const simulation: RemoveSimulation = {
-            removedPosition: removedPosition,
-            postPosition: postPosition,
+            removedPosition,
+            postPosition,
         };
```

### Batch preparation and minimum size

```diff
diff --git a/packages/perpv3-ts/src/actions/scaledLimitOrder.ts b/packages/perpv3-ts/src/actions/scaledLimitOrder.ts
index 46e4cb1..92b4c85 100644
--- a/packages/perpv3-ts/src/actions/scaledLimitOrder.ts
+++ b/packages/perpv3-ts/src/actions/scaledLimitOrder.ts
@@ -56,9 +119,75 @@ export class ScaledLimitOrderInput {

-        const alignedTicks = this.ticks.map((tick) => instrumentSetting.alignOrderTick(tick));
+        // Instrument.batchPlace checks _onlyPlaceNotPaused(), onlyTradeable(expiry), and amm.status != DORMANT upfront
+        const tradability = options?.isAuthorizedLiquidator
+            ? snapshot.isTradable()
+            : snapshot.isOrderPlacementTradable();
+        if (!tradability.tradable) {
+            throw Errors.simulation(tradability.reason || 'Instrument not tradable', ErrorCode.SIMULATION_FAILED);
+        }
+
+        const { markPrice } = priceData;
+        if (markPrice <= ZERO) {
+            throw Errors.simulation('Mark price unavailable', ErrorCode.MISSING_MARK_PRICE);
+        }

+        const alignedTicks = this.ticks.map((tick) => instrumentSetting.alignOrderTick(tick));
         const minOrderSizes = alignedTicks.map((tick) => instrumentSetting.minOrderSizeAtTick(tick));
+        const signedTotalSize = this.baseQuantity * BigInt(sideSign(this.side));
+        if (signedTotalSize < MIN_INT_128 || signedTotalSize > MAX_INT_128) {
+            throw Errors.validation('Batch order total size exceeds int128', ErrorCode.OVERFLOW, {
+                size: signedTotalSize.toString(),
+            });
+        }

         // Determine ratios based on size distribution
-        // For RANDOM distribution, fallback to FLAT if sizes violate minimum constraints
-        const ratios = this.calcRatios(alignedTicks.length, minOrderSizes);
+        const ratios = this.calcRatios(alignedTicks.length, minOrderSizes, signedTotalSize);
+        const deadline = userSetting.getDeadline(snapshot.blockInfo.timestamp);
+
+        const batchPlaceParam: BatchPlaceParam = {
+            expiry: snapshot.expiry,
+            ticks: [...alignedTicks],
+            ratios: [...ratios],
+            size: signedTotalSize,
+            leverage: userSetting.leverage,
+            deadline,
+        };
+
+        // Broker.calcBatchPlaceOrders computes and casts margins before Instrument can catch individual placement failures.
+        const levels = alignedTicks.map((tick, index) => {
+            const ratio = ratios[index];
+            const signedPortionSize = wmulInt(signedTotalSize, ratioToWad(ratio));
+            const absPortionSize = abs(signedPortionSize);
+            const marginPrice = max(markPrice, tickToWad(tick));
+            const rawAmount = wdivUp(wmulUp(marginPrice, absPortionSize), userSetting.leverage);
+            if (rawAmount > MAX_UINT_128) {
+                throw Errors.simulation('Batch order margin exceeds uint128', ErrorCode.OVERFLOW, {
+                    index,
+                    tick,
+                    amount: rawAmount.toString(),
+                });
+            }
+            return { tick, ratio, signedPortionSize, absPortionSize, marginPrice, rawAmount };
+        });
+
+        const fairPrice = sqrtX96ToWad(amm.sqrtPX96);
+        const imrWad = ratioToWad(instrumentSetting.imr);
+        const fairDeviationExceeded = wdiv(abs(fairPrice - markPrice), markPrice) > imrWad;
+
+        // Observer._buildPortfolio reports the pearl's aggregate `taken` across all makers at the current nonce,
+        // so only release a tick when the current pearl nonce is known to have advanced past `oid.nonce`.
+        const occupiedTicks = new Set<number>();
+        const unknownNonceTicks = new Set<number>();
+        for (const oid of snapshot.portfolio.oids) {
+            const { tick, nonce } = Order.unpackKey(oid);
+            const currentNonce = getKnownPearlNonce(options?.pearlNonces, tick);
+            if (currentNonce === undefined) {
+                occupiedTicks.add(tick);
+                unknownNonceTicks.add(tick);
+            } else if (currentNonce === nonce) {
+                occupiedTicks.add(tick);
+            }
+        }
+        let orderCount = snapshot.portfolio.oids.length;
+        let uncertainSlotCount = 0;
+        let involvedFund = amm.involvedFund;

@@ -94,9 +289,9 @@ export class ScaledLimitOrderInput {

-        // floor(total * ratio / RATIO_BASE) must reach the minimum at each level.
-        const minBase = minOrderSizes.reduce(
-            (total, minSize, index) =>
-                max(total, mulDivRoundingUp(max(1n, minSize), BigInt(RATIO_BASE), BigInt(ratios[index]))),
-            ZERO
-        );
-        return { orders, failures, minBase };
+        const minBase = minOrderSizes.reduce((total, minSize, index) => {
+            const ratioWad = ratioToWad(ratios[index]);
+            // Invert half-up rounding for the absolute size of this level.
+            const numerator = max(1n, minSize) * WAD - WAD / 2n;
+            return max(total, (numerator + ratioWad - 1n) / ratioWad);
+        }, ZERO);
+        return { orders, failures, minBase, batchPlaceParam };
     }
```

## Lessons learned from cross-AI reviews

- Test contract conversions and UI round-trips independently. Cover both tick limits and verify the UI output through the next public entry point.
- Check where Solidity applies bounds and casts. For LP adds, replay the emitted calldata through signed range alignment. For batches, put fatal margin errors before the per-order catch and test an overflow on a later level.
- Distinguish current order nonce occupancy from account slot usage. A filled order can free the tick while still using a slot.
- Exercise oracle failures with elapsed time and open interest so tests catch accidental funding updates. Verify half-up inversions at the returned minimum and one wei below it.

## Validation

### Tier 1 Round 1

- All 37 unit suites (`444/444` tests, including all 38 focused S4 cases) and all 9 Anvil devnet suites (`28/28` tests) passed with zero skips, and `run-anti-slop-gates.mjs` (`S4`, `S7`) passed with `0` errors.
- Formatting, lint, build, public and test type checks, and `git diff --check` passed.
- The 4-node sequential left-to-right diagram uses native SVG text at `11px` with explicit high-contrast fills.
- The patch excerpts were checked against an export of `origin/main` using `git apply --check --whitespace=error`.

### Original implementation (`f28a1c48c0ab09ecf9038ade930eb4a564086e55`)

- `corepack pnpm --filter @synfutures/perpv3-ts test`: 37/37 unit suites (`422` tests, including `s4MakerRangeScaledMath.test.ts`) + 9/9 Anvil devnet suites (`28` tests) passed.
- `corepack pnpm --filter @synfutures/perpv3-ts run verify:build` & `node packages/perpv3-ts/scripts/verify-consumer.mjs`: all CJS/ESM/NodeNext/browser bundle consumer checks passed on Node `24.21.0`.
- `node /Users/long/Git/AnchoredLabs/internal-tools/anti-slop-gates/bin/run-anti-slop-gates.mjs`: `0` findings on changed files.

## Discussion & timeline (`Asia/Shanghai`, `UTC+08:00`)

- `2026-12-06 19:58` — **User / Coordinator requirement**: Scoped `S4` to `fix/maker-range-scaled-and-math` in `SynFutures/ts-sdk` covering `Range` / `AddInput` / `RemoveInput` (`updateAmmFundingIndex`, asymmetric `Range.minMargin` verified through forward `entryDelta` after quote-decimal rounding, `AddTrivial`, `TICK_DELTA_MAX = 16096`, `RangeOccupied` / `RangeFull = 30`, `RemoveInput` funding/socialLoss realization, signed `wmulInt` without `- 1n`), `ScaledLimitOrderInput` (`Broker.sol` `wmul` sizing, no mark-price buffer, duplicate-tick / `OrderFull = 30` sequential evolution, exact `batchPlaceParam` payload), and `math.ts` (`sqrtX96ToWad` / `wadToSqrtX96` / `sqrtX96ToTick` vs display helpers).
- `2026-12-06 21:17–21:39` — **Verified implementation & Draft PR**: Implemented all 3 `S4` items in `/Users/long/Git/synfutures/.worktrees/perp-s4-maker-range-scaled`, verified unit + Anvil devnet + tarball consumer checks, committed `f28a1c48c0ab09ecf9038ade930eb4a564086e55`, and opened Draft [PR #69](https://github.com/SynFutures/ts-sdk/pull/69).
- `2026-12-07 08:54–08:58` — **Tier 1 Round 2 fixes**: Addressed all 3 `[P2]` findings + 1 `[P3]` item from review `#6211362276` (pearl-nonce-based `OrderOccupied` gating via optional `options.pearlNonces` instead of aggregate `ordersTaken`, perpetual-only `markPrice <= 0n` check in `RemoveInput.simulate` with dated-future zero-mark test, `tickToDisplayWad` boundary preservation in `getDepthRangeDataByLiquidityDetails`, and upfront `int128` `signedTotalSize` check).
- `2026-12-07 09:25–09:51` — **Tier 2 fixes (`#6214431284` + `#112`)**: Addressed all 8 `[P2]` + 2 `[P3]` findings from `gpt-6.2-astra` (`xhigh`) plus the 3 Tier 2 re-confirmation guards (`depth.ts` endpoint AMM interval regression, `AddLiquidityExceedMax`, `isAuthorizedLiquidator`, and Map-like `pearlNonces`), verified 35/35 sandboxed unit suites (`385/385`), `build`, `build:check`, `typecheck:{tests,public,examples}`, `lint`, `format:check`, and `S4`/`S7` preflight (`0` errors).
