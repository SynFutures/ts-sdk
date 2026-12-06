# PR #69 — Align range, scaled limit order, and LibMath simulations

- Repository: `SynFutures/ts-sdk`
- PR URL: [PR #69](https://github.com/SynFutures/ts-sdk/pull/69)
- Branch: `fix/maker-range-scaled-and-math`
- Base: `main` (`798c6c8a3c9836769a7a053cab97806ace0172c3`)
- Code commit SHA: `f28a1c48c0ab09ecf9038ade930eb4a564086e55`
- Examined on: `2026-12-06` (`Asia/Shanghai`)

## Findings, design reasoning, and scope

This single-concern PR (`S4`) aligns maker LP range simulations (`Range`, `AddInput`, `RemoveInput`), scaled limit order batch placement (`ScaledLimitOrderInput`), and `LibMath` conversions (`math.ts`) in `@synfutures/perpv3-ts` with on-chain `Liquidity.sol`, `LibRange.sol`, `Broker.sol`, `Instrument.sol`, and `LibMath.sol`, keeping `src/**` 100% file-disjoint from sibling Wave 1 PRs (`S1`, `S2`, `S3`):

1. **`Range`, `AddInput`, & `RemoveInput` (`packages/perpv3-ts/src/types/range.ts`, `packages/perpv3-ts/src/actions/range.ts`)**:
    - `Range.toPosition`: replaces unsigned `wmul(removeDeltaBase - entryDeltaBase, fair)` with signed `wmulInt(size, fair)` (`LibRange.sol:52`), removes the unconditional `- 1n` subtraction on `balance` (`LibRange.sol:53`), and leaves `entryFundingIndex = 0n` on dated futures (`amm.expiry !== PERP_EXPIRY`, `LibRange.sol:56-58`).
    - `Range.minMargin` & `calcMarginFromLiquidity`: previously only inverted the `tickUpper` constraint with integer floor division, under-estimating minimum margin whenever `tickLower` was closer to `amm.tick` or when integer floor lost 1 liquidity unit. It now inverts both `getLiquidityFromMarginByUpper` and `getLiquidityFromMarginByLower` via `mulDivRoundingUp`, rounds up to whole quote-token atoms (`quoteDecimals`, `LibAccount.pullMargin`), and verifies forward `calcEntryDelta(...).liquidity >= liquidity`.
    - `AddInput.simulate`: calls `snapshot.updateAmmFundingIndex()` on active AMMs, enforces `TICK_DELTA_MAX = 16096`, `RangeOccupied`, and `RangeFull` (`MAX_ORDER_OR_RANGE = 30`), rounds `marginAmount` up to quote-token atoms, and enforces `AddTrivial` (`liquidity >= instrumentSetting.minLiquidity(amm.sqrtPX96)`).
    - `RemoveInput.simulate`: calls `snapshot.updateAmmFundingIndex()`, realizes accrued perpetual funding and social loss onto the trader's existing position before combining with `removedPosition`, and enforces `PositionBankrupt` if a closed net position has negative balance.
2. **Scaled limit order batch placement (`packages/perpv3-ts/src/actions/scaledLimitOrder.ts`)**:
    - Matches `Broker.calcBatchPlaceOrders` (`Broker.sol:89-93`): uses `wmulInt(signedTotalSize, ratioToWad(ratio))` instead of `(baseQuantity * ratio) / 10000`, sizes margin via `wdivUp(wmulUp(max(markPrice, wadPrice), abs(size)), leverage)` **without** `userSetting.markPriceBufferInBps`, and rounds `pulledAmount` up to quote-token atoms (`Broker.sol:54`).
    - Matches `Instrument.batchPlace` (`Instrument.sol:462-505`): checks `isOrderPlacementTradable()` upfront, then evolves `occupiedTicks` and `orderCount` sequentially across `try Broker.place(...) catch {}` so duplicate aligned ticks fail subsequent levels with `OrderOccupied` and orders beyond `30` fail with `OrderFull`.
    - Exposes exact `batchPlaceParam: BatchPlaceParam` (`{ expiry, ticks, ratios, size, leverage, deadline }`) on `ScaledLimitOrderSimulation` so callers sign the exact batch payload without post-preview ratio redistribution.
3. **Contract-exact `LibMath` vs display helpers (`packages/perpv3-ts/src/math.ts`)**:
    - `sqrtX96ToWad` removes the legacy `+ 1n` bias (`LibMath.sqrtX96ToWad`, so `tickToWad(0) === WAD`).
    - `wadToSqrtX96` enforces `0n <= price <= MAX_PRICE_WAD` (`CrazySpot`) and computes `sqrt(mulDiv(price, Q96 * Q96, WAD))` in a single division before `sqrt` (`LibMath.wadToSqrtX96`).
    - `sqrtX96ToTick` accepts `sqrtRatioX96 === MAX_SQRT_RATIO` (`<= MAX_SQRT_RATIO`, returning `MAX_TICK = 443636` per `LibMath.getTickAtSqrtRatio`).
    - Exports `sqrtX96ToDisplayWad` and `tickToDisplayWad` for UI/display tick round-trips (`wadToTick(tickToDisplayWad(tick)) === tick`).
    - _Integration note with sibling PR #67 (`S3`)_: in `packages/perpv3-ts/src/tests/fixtures/trade-scenarios.json` (`open-long-at-three-times-leverage` at `tick = 0`), removing `+ 1n` from `sqrtX96ToWad` yields exact `1000000000000000000` (`1.0` USDM = `10^6` atoms), which is also an exact multiple of `10^12` WAD wei under `S3`'s `roundUpMarginPull`, so `1000000000000000000` (plus `"stabilityFee": "0"` from `S3`) is the exact combined value once both PRs merge.

## State-changing maker and math simulation flow

```mermaid
%%{init: {"htmlLabels": false, "flowchart": {"htmlLabels": false, "nodeSpacing": 20, "rankSpacing": 28}}}%%
flowchart LR
    classDef chgNode fill:#fef3c7,stroke:#d97706,color:#0f172a,stroke-width:1.5px,font-size:11px
    classDef newNode fill:#dcfce7,stroke:#16a34a,color:#0f172a,stroke-width:1.5px,font-size:11px

    MTH["1. Exact LibMath\nsqrtX96ToWad / Tick\nDisplay Helpers"]:::chgNode
    RNG["2. Add / Remove LP\nAsym minMargin\n16096 / Full(30)"]:::chgNode
    BAT["3. BatchPlace Loop\nwmulInt + No Buffer\nEvolve Oids(30)"]:::newNode
    OUT["4. Exact Payloads\nbatchPlaceParam\nRealized Position"]:::newNode

    MTH -->|"exact WAD\n& ticks"| RNG
    MTH -->|"wadPrice"| BAT
    RNG -->|"Range /\nPosition"| OUT
    BAT -->|"ticks, ratios,\nsize, leverage"| OUT

    linkStyle default font-size:11px
```

## Implemented changes

`packages/perpv3-ts/src/math.ts` separates contract-exact `LibMath` conversions from display round-trip helpers:

```diff
--- a/packages/perpv3-ts/src/math.ts
+++ b/packages/perpv3-ts/src/math.ts
@@ -217,10 +220,30 @@ export function ratioToWad(ratio: bigint | number | string): bigint {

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
+ * Display/UI helper that adds 1 wei WAD when `sqrtX96ToWad(sqrtPX96)` rounds below `sqrtPX96`,
+ * preserving tick round-trips (`wadToTick(tickToDisplayWad(tick)) === tick`).
+ */
+export function sqrtX96ToDisplayWad(sqrtPX96: bigint): bigint {
+    const wad = sqrtX96ToWad(sqrtPX96);
+    if (wad < MAX_PRICE_WAD && wadToSqrtX96(wad) < sqrtPX96) {
+        return wad + ONE;
+    }
+    return wad;
 }
@@ -271,3 +294,3 @@ export function tickToSqrtX96(tick: number): bigint {
 export function sqrtX96ToTick(sqrtRatioX96: bigint): number {
-    if (sqrtRatioX96 < MIN_SQRT_RATIO || sqrtRatioX96 >= MAX_SQRT_RATIO) {
+    if (sqrtRatioX96 < MIN_SQRT_RATIO || sqrtRatioX96 > MAX_SQRT_RATIO) {
         throw Errors.calculation('SQRT_RATIO', ErrorCode.CALCULATION_FAILED, { sqrtRatioX96: sqrtRatioX96.toString() });
```

`packages/perpv3-ts/src/types/range.ts` uses signed `wmulInt` without `- 1n` in `toPosition` and enforces both `tickLower` and `tickUpper` in `minMargin`:

```diff
--- a/packages/perpv3-ts/src/types/range.ts
+++ b/packages/perpv3-ts/src/types/range.ts
@@ -81,3 +85,4 @@ export class Range {

-        const earnedByBase = wmul(removeDeltaBase - entryDeltaBase, fair);
+        const size = removeDeltaBase - entryDeltaBase;
+        const earnedByBase = wmulInt(size, fair);
         const earnedByQuote = removeDeltaQuote - entryDeltaQuote;
@@ -85,8 +90,8 @@ export class Range {
         const fee = wmulDown(amm.feeIndex - this.entryFeeIndex, this.liquidity);
-        const size = removeDeltaBase - entryDeltaBase;

-        const balance = this.balance + fee + pnl - 1n;
+        const balance = fee + this.balance + pnl;
         const entryNotional = wmul(fair, abs(size));
         const entrySocialLossIndex = size > ZERO ? amm.longSocialLossIndex : amm.shortSocialLossIndex;
-        const entryFundingIndex = size > ZERO ? amm.longFundingIndex : amm.shortFundingIndex;
+        const entryFundingIndex =
+            amm.expiry === PERP_EXPIRY ? (size > ZERO ? amm.longFundingIndex : amm.shortFundingIndex) : ZERO;

```

`packages/perpv3-ts/src/actions/scaledLimitOrder.ts` aligns batch sizing with `Broker.calcBatchPlaceOrders`, evolves order state sequentially, and returns `batchPlaceParam`:

```diff
--- a/packages/perpv3-ts/src/actions/scaledLimitOrder.ts
+++ b/packages/perpv3-ts/src/actions/scaledLimitOrder.ts
@@ -66,9 +140,10 @@ export class ScaledLimitOrderInput {
         const failures: ScaledLimitOrderSimulation['failures'] = [];
-        const portionSizes = ratios.map((ratio) => (this.baseQuantity * BigInt(ratio)) / BigInt(RATIO_BASE));

         for (let i = 0; i < alignedTicks.length; i++) {
-            const basePortion = portionSizes[i];
             const tick = alignedTicks[i];
+            const ratio = ratios[i];
+            const signedPortionSize = wmulInt(signedTotalSize, ratioToWad(ratio));
+            const absPortionSize = abs(signedPortionSize);

-            if (basePortion === ZERO) {
+            if (absPortionSize === ZERO) {
                 failures.push({ index: i, tick, reason: 'Allocated order size rounds to zero' });
@@ -100,3 +251,3 @@ export class ScaledLimitOrderInput {
         );
-        return { orders, failures, minBase };
+        return { orders, failures, minBase, batchPlaceParam };
     }
```

## Validation (`f28a1c48c0ab09ecf9038ade930eb4a564086e55`)

- `corepack pnpm --filter @synfutures/perpv3-ts test`: 37/37 unit suites (`422` tests, including `s4MakerRangeScaledMath.test.ts`) + 9/9 Anvil devnet suites (`28` tests) passed.
- `corepack pnpm --filter @synfutures/perpv3-ts run verify:build` & `node packages/perpv3-ts/scripts/verify-consumer.mjs`: all CJS/ESM/NodeNext/browser bundle consumer checks passed on Node `24.21.0`.
- `node /Users/long/Git/AnchoredLabs/internal-tools/anti-slop-gates/bin/run-anti-slop-gates.mjs`: `0` findings on changed files.

## Discussion & timeline (`Asia/Shanghai`, `UTC+08:00`)

- `2026-12-06 19:58` — **User / Coordinator requirement**: Scoped `S4` to `fix/maker-range-scaled-and-math` in `SynFutures/ts-sdk` covering `Range` / `AddInput` / `RemoveInput` (`updateAmmFundingIndex`, asymmetric `Range.minMargin` verified through forward `entryDelta` after quote-decimal rounding, `AddTrivial`, `TICK_DELTA_MAX = 16096`, `RangeOccupied` / `RangeFull = 30`, `RemoveInput` funding/socialLoss realization, signed `wmulInt` without `- 1n`), `ScaledLimitOrderInput` (`Broker.sol` `wmul` sizing, no mark-price buffer, duplicate-tick / `OrderFull = 30` sequential evolution, exact `batchPlaceParam` payload), and `math.ts` (`sqrtX96ToWad` / `wadToSqrtX96` / `sqrtX96ToTick` vs display helpers).
- `2026-12-06 21:17–21:39` — **Verified implementation & Draft PR**: Implemented all 3 `S4` items in `/Users/long/Git/synfutures/.worktrees/perp-s4-maker-range-scaled`, verified unit + Anvil devnet + tarball consumer checks, committed `f28a1c48c0ab09ecf9038ade930eb4a564086e55`, and opened Draft [PR #69](https://github.com/SynFutures/ts-sdk/pull/69).
