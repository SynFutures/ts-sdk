# PR #67 — Align taker close, adjust, cross-limit, and Base stability simulation

- Repository: `SynFutures/ts-sdk`
- PR URL: [PR #67](https://github.com/SynFutures/ts-sdk/pull/67)
- Branch: `fix/taker-close-and-stability-sim`
- Base: `main` (`798c6c8a3c9836769a7a053cab97806ace0172c3`)
- Code commit SHA: `e38dd9e9af5d253382f5f3900a039829eec241ca`
- Examined on: `2026-12-06` (`Asia/Shanghai`)

## Findings, design reasoning, and scope

This single-concern PR (`S3`) fixes contract-parity simulation defects across taker trades, position closes, margin/leverage adjustments, cross-limit market-leg boundaries, and Base stability-fee evaluation in `@synfutures/perpv3-ts` while keeping public signatures backward-compatible and 100% file-disjoint from sibling Wave 1 PRs (`S1`, `S2`, `S4`):

1. **Exact `1.0` (`tick = 0`) zero-slippage `SHORT` limit tick (`packages/perpv3-ts/src/types/setting.ts`)**: `UserSetting.getTradeLimitTick` previously returned `sign > 0 ? limitTick : limitTick + 1` unconditionally, turning a zero-slippage `SHORT` at exact `1.0` (`WAD`, `tick = 0`) into `limitTick = +1` (`1.0001` WAD) and causing `Oyster.swap` (`strikePrice < limitPrice`) to revert `TradeSlippage()`. It now checks `contractTickToWad(limitTick) < limitPrice` before adding `+ 1`.
2. **Close/reduce margin, `LibAccount.pullMargin` atom rounding, `equity` vs `maxWithdrawable`, `ForbidNegativeAdjust`, & `PositionBankrupt` (`packages/perpv3-ts/src/types/position.ts`, `packages/perpv3-ts/src/actions/trade.ts`)**:
    - Positive margin pulls round up to whole quote-token atoms (`scaler = 10 ** (18 - quoteDecimals)`, e.g. `10^12` WAD wei per 6-decimal USDC atom) via `InstrumentSetting.roundUpMarginPull`, matching `LibAccount.pullMargin`.
    - `TradeInput` adds `TradeInput.forClose(...)` / `options.reduceOnly` (`Position.marginForClose`) so partial closes only pull worst-case MMR shortfall instead of re-targeting `userSetting.leverage` unless `reTargetLeverage: true`, and skips `validateLeverage` when `reduceOnly && !reTargetLeverage` so traders can still close positions after an exchange IMR tightening.
    - `Position.equity(..., increase = true)` computes `balance + min(0n, pricePnl - socialLoss) + fundingFee` (`LibPosition.tally` + `isPositionSafe`), while `Position.maxWithdrawable` computes `balance - socialLoss + min(0n, purePnl) + fundingFee - imRequirement` with `wmul(price, abs(size))` (`LibPosition.maxWithdrawableMargin`).
    - `TradeInput.simulate` checks `ForbidNegativeAdjust` on the post-swap AMM (`quotation.sqrtPostFairPX96`) before clamping `maxWithdrawable`, and enforces `PositionBankrupt` when a full close leaves `postPosition.balance < 0n`.
3. **Position adjustment realization (`packages/perpv3-ts/src/actions/adjust.ts`)**: `AdjustInput.simulate` enforces `PositionNotExist` when `position.size === 0n`, advances perpetual funding via `snapshot.updateAmmFundingIndex()`, realizes accrued funding and social loss onto `postPosition` (`Position.realize`), and rounds positive deposits up via `roundUpMarginPull`.
4. **Cross-limit order tighter `limitTick` & opt-in market-only boundary (`packages/perpv3-ts/src/actions/crossLimitOrder.ts`)**:
    - Preserves the two-leg `CrossLimitOrderSimulation` return type by default when `allowMarketOnly` is omitted or `false`.
    - Computes `effectiveLimitTick` as the tighter of `targetTick` and `userSetting.getTradeLimitTick(...)` (`Math.min` on `LONG`, `Math.max` on `SHORT`) **before** `TradeInput` computes margin, and validates quoted strike against `limitPrice`.
    - Adds opt-in `allowMarketOnly` and `simulateWithInquire(...)` when `baseQuantity <= quotationWithSize.baseQuantity`: reuses `quotationWithSize` at exact equality, or re-quotes exact `signedTotalBase` at `snapshot.blockInfo.height` (routing to `Instrument.inquire` on legacy Base `Observer` deployments where `Observer.inquireByBase` is absent, and `Observer.inquireByBase` on current `Observer` deployments) and verifies pre-trade AMM state consistency.
5. **Deviation rounding & Base `stabilityFee` (`packages/perpv3-ts/src/types/snapshot.ts`)**:
    - Replaces `wdiv(abs(fair - benchmark), benchmark)` with contract-exact `wdivUp(max - min, min(fair, benchmark))` (`Oyster.deviationRatioWad`).
    - Distinguishes `stabilityFeeRatioParam === undefined` (non-Base 5-field `QuoteParam` -> hard `checkDeviation` revert above MMR unless Base legacy Gate `0x208B443983D8BcC8578e9D86Db23FbA547071270` / `hasStabilityFee` + `quotation.fee > baseFee` applies) from `stabilityFeeRatioParam === 0n` (Base 6-field `QuoteParam` explicitly configured to zero -> `stabilityFee = 0n` allowed above MMR).
    - Avoids double-counting `stabilityFee` when live Base RPC `quotation.fee` already includes `stabilityRatio`, exposes `stabilityFee` on `TradeSimulation`, and keeps default `limitStabilityFeeRatio = 0` (`TradeStabilityFeeLimit`).

## State-changing margin and simulation flow

```mermaid
%%{init: {"htmlLabels": false, "flowchart": {"htmlLabels": false, "nodeSpacing": 20, "rankSpacing": 28}}}%%
flowchart LR
    classDef chgNode fill:#fef3c7,stroke:#d97706,color:#0f172a,stroke-width:1.5px,font-size:11px
    classDef newNode fill:#dcfce7,stroke:#16a34a,color:#0f172a,stroke-width:1.5px,font-size:11px

    CTX["1. Validate Context\nwdivUp + Base Fee\nlimitRatio = 0"]:::chgNode
    LIM["2. Tighter LimitTick\nExact SHORT tick=0\nStrike <= Limit"]:::chgNode
    MRG["3. PullMargin Atoms\nReduceOnly Close\nRealize Funding"]:::newNode
    SAF["4. Post-Swap Guards\nForbidNegAdjust\nPositionBankrupt"]:::newNode

    CTX -->|"totalFee +\nupdatedAmm"| LIM
    LIM -->|"limitTick"| MRG
    MRG -->|"combined\npostPosition"| SAF

    linkStyle default font-size:11px
```

## Implemented changes

`packages/perpv3-ts/src/types/setting.ts` fixes exact tick-boundary `SHORT` limit ticks, adds `roundUpMarginPull`, and unpacks Base `stabilityFeeRatioParam`:

```diff
--- a/packages/perpv3-ts/src/types/setting.ts
+++ b/packages/perpv3-ts/src/types/setting.ts
@@ -103,6 +182,20 @@ export class UserSetting {
         const sign = sideSign(side);
+        if (sign === 0) {
+            throw Errors.validation('Trade side must be LONG or SHORT', ErrorCode.INVALID_PARAM, { side });
+        }
+        if (tradePrice <= 0n) {
+            throw Errors.validation('Trade price must be positive', ErrorCode.INVALID_PARAM, {
+                tradePrice: tradePrice.toString(),
+            });
+        }
         if (sign < 0 && this.slippage === MAX_SLIPPAGE) return MIN_TICK;
         const limitPrice = (tradePrice * (ONE_RATIO + BigInt(sign * this.slippage))) / ONE_RATIO;
+        if (sign < 0 && limitPrice <= contractTickToWad(MIN_TICK)) return MIN_TICK;
+        if (sign > 0 && limitPrice >= contractTickToWad(MAX_TICK)) return MAX_TICK;
+
         const limitTick = wadToTick(limitPrice);
-        return sign > 0 ? limitTick : limitTick + 1;
+        if (sign > 0) {
+            return limitTick < MAX_TICK && contractTickToWad(limitTick + 1) <= limitPrice ? limitTick + 1 : limitTick;
+        }
+        return contractTickToWad(limitTick) < limitPrice ? Math.min(MAX_TICK, limitTick + 1) : limitTick;
     }
```

`packages/perpv3-ts/src/types/position.ts` separates `equity(..., increase = true)` from `maxWithdrawable` and adds `marginForClose` / `realize`:

```diff
--- a/packages/perpv3-ts/src/types/position.ts
+++ b/packages/perpv3-ts/src/types/position.ts
@@ -108,5 +122,5 @@ export class Position {
         if (increase) {
-            const unrealizedPnl = this.pnl(amm, price);
+            const unrealizedPnl = this.pricePnl(price) - this.socialLoss(amm);
             const unrealizedLoss = unrealizedPnl < ZERO ? unrealizedPnl : ZERO;
-            return this.balance + unrealizedLoss;
+            return this.balance + unrealizedLoss + this.fundingFee(amm);
         } else {
@@ -196,15 +272,14 @@ export class Position {
     /**
-     * Calculate maximum withdrawable margin from position
+     * Calculate maximum withdrawable margin from position, matching `LibPosition.maxWithdrawableMargin`.
      */
     maxWithdrawable(amm: Amm, initialMarginRatio: number, price: bigint): bigint {
-        const pnl = this.pnl(amm, price);
         const socialLoss = this.socialLoss(amm);
+        const purePnl = this.pricePnl(price);
         const fundingFee = this.fundingFee(amm);

-        const purePnl = pnl + socialLoss - fundingFee;
-        const unrealizedLoss = purePnl > ZERO ? ZERO : purePnl - socialLoss;
+        const unrealizedLoss = -socialLoss + (purePnl > ZERO ? ZERO : purePnl);

-        const positionValue = wmulUp(price, abs(this.size));
+        const positionValue = wmul(price, abs(this.size));
         const imRequirement = wmulUp(positionValue, ratioToWad(initialMarginRatio));
-        const withdrawable = this.balance + unrealizedLoss - imRequirement;
+        const withdrawable = this.balance + unrealizedLoss + fundingFee - imRequirement;

```

`packages/perpv3-ts/src/actions/adjust.ts` enforces `PositionNotExist`, advances AMM funding, realizes funding + social loss, and rounds positive deposits up to quote atoms:

```diff
--- a/packages/perpv3-ts/src/actions/adjust.ts
+++ b/packages/perpv3-ts/src/actions/adjust.ts
@@ -54,2 +52,15 @@ export class AdjustInput {

+        // Oyster.adjust (Oyster.sol:467): `if (pic.size == 0) revert PositionNotExist();`
+        if (initialPosition.size === ZERO) {
+            throw Errors.simulation('PositionNotExist: no open position to adjust', ErrorCode.MISSING_POSITION);
+        }
+
+        // Oyster.trade (Oyster.sol:320): advance AMM perpetual funding before realizing onto position
+        const updatedAmm = snapshot.updateAmmFundingIndex();
+        const { position: realizedPosition } = initialPosition.realize(updatedAmm);
+        const updatedSnapshot = snapshot.with({
+            amm: updatedAmm,
+            portfolio: { ...portfolio, position: realizedPosition },
+        });
+
         const imr = instrumentSetting.initialMarginRatio;
```

## Validation (`e38dd9e9af5d253382f5f3900a039829eec241ca`)

- `corepack pnpm --filter @synfutures/perpv3-ts test`: 37/37 unit suites (`425` tests, including `s3TakerCloseStability.test.ts`) + 9/9 Anvil devnet suites (`28` tests) passed.
- `corepack pnpm --filter @synfutures/perpv3-ts run verify:build` & `node packages/perpv3-ts/scripts/verify-consumer.mjs`: all CJS/ESM/NodeNext/browser bundle consumer checks passed on Node `24.21.0`.
- `node /Users/long/Git/AnchoredLabs/internal-tools/anti-slop-gates/bin/run-anti-slop-gates.mjs`: `0` findings on changed files and `@synfutures/perpv3-ts` tarball parity.

## Discussion & timeline (`Asia/Shanghai`, `UTC+08:00`)

- `2026-12-06 19:58` — **User / Coordinator requirement**: Scoped `S3` to `fix/taker-close-and-stability-sim` in `SynFutures/ts-sdk` covering exact `1.0` (`tick = 0`) zero-slippage `SHORT` limit tick, `LibAccount.pullMargin` quote-atom rounding, explicit `reduceOnly` partial-close margin, `ForbidNegativeAdjust` & `PositionBankrupt`, `equity(..., true)` vs `maxWithdrawable`, `AdjustInput` funding/socialLoss realization + `PositionNotExist`, `CrossLimitOrderInput` tighter `limitTick` + opt-in `allowMarketOnly`, and `wdivUp` deviation + Base `stabilityFee` with default `limitStabilityFeeRatio = 0`.
- `2026-12-06 20:32–21:09` — **Verified implementation & Draft PR**: Implemented all 5 `S3` items in `/Users/long/Git/synfutures/.worktrees/perp-s3-taker-close-sim`. Verified during unit testing that `LEGACY_OBSERVER_ABI` on Base (`8453`) omits `Observer.inquireByBase`, so `CrossLimitOrderInput.simulateWithInquire` routes legacy `Observer` deployments to `Instrument.inquire(expiry, signedTotalBase)` pinned to `snapshot.blockInfo.height`. Committed `e38dd9e9af5d253382f5f3900a039829eec241ca` and opened Draft [PR #67](https://github.com/SynFutures/ts-sdk/pull/67).
