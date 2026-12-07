# PR #67 — Align taker close, adjust, cross-limit, and Base stability simulation

- Repository: `SynFutures/ts-sdk`
- PR URL: [PR #67](https://github.com/SynFutures/ts-sdk/pull/67)
- Branch: `fix/taker-close-and-stability-sim`
- Base: `main` (`798c6c8a3c9836769a7a053cab97806ace0172c3`)
- Code commit SHA: `d3222eae8371a06c482361d22c42ec9bce7509f0` (updated with Tier 2 re-confirmation fixes on `2026-12-07`)
- Examined on: `2026-12-07` (`Asia/Shanghai`)

## Findings, design reasoning, and scope

This single-concern PR (`S3`) fixes contract-parity simulation defects across taker trades, position closes, margin/leverage adjustments, cross-limit market-leg boundaries, and Base stability-fee evaluation in `@synfutures/perpv3-ts` with backward-compatible public signatures.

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
    - Adds opt-in `allowMarketOnly` and `simulateWithInquire(...)` when `baseQuantity <= quotationWithSize.baseQuantity`: reuses `quotationWithSize` at exact equality, or re-quotes exact `signedTotalBase` at `snapshot.blockInfo.height` (routing to `Instrument.inquire` on legacy Base `Observer` deployments where `Observer.inquireByBase` is absent, and `Observer.inquireByBase` on current `Observer` deployments) and verifies pre-trade AMM and oracle price consistency.
5. **Deviation rounding & Base `stabilityFee` (`packages/perpv3-ts/src/types/snapshot.ts`)**:
    - Replaces `wdiv(abs(fair - benchmark), benchmark)` with contract-exact `wdivUp(max - min, min(fair, benchmark))` (`Oyster.deviationRatioWad`).
    - Distinguishes `stabilityFeeRatioParam === undefined` (non-Base 5-field `QuoteParam` -> hard `checkDeviation` revert above MMR unless Base legacy Gate `0x208B443983D8BcC8578e9D86Db23FbA547071270` / `hasStabilityFee` + `quotation.fee > baseFee` applies) from `stabilityFeeRatioParam === 0n` (Base 6-field `QuoteParam` explicitly configured to zero -> `stabilityFee = 0n` allowed above MMR).
    - Avoids double-counting `stabilityFee` when live Base RPC `quotation.fee` already includes `stabilityRatio`, exposes `stabilityFee` on `TradeSimulation`, and keeps default `limitStabilityFeeRatio = 0` (`TradeStabilityFeeLimit`).

## Tier 1 Round 1

- `TradeInput` carries the optional `limitStabilityFeeRatio` through market and cross-limit simulations. `encodeTradeParam` validates the cap as a `uint16` and writes it to `page0[88..103]`. `decodeTradeParam` returns a field for a nonzero cap and preserves the legacy shape for zero.
- Automatic full closes and reduce-only partial closes size collateral at the contract’s exact limit price and account for the higher fee on a worse buy fill. Both margin sizing paths use the quoted notional for the directional `int24` no-limit sentinel.
- `fetchOnchainContext` recovers Base’s packed fee parameter from `Instrument.querySetting([5n])` at the Observer snapshot block when the ABI omits it. The API loader preserves the same optional field, including an explicit zero.
- A smaller market-only cross-limit order requires a positive RPC snapshot height for automatic re-quoting. A caller can supply an explicit same-block quotation. The SDK checks AMM tick and square-root price as well as mark and benchmark. At equality it reuses the original quote.
- Funding uses the contract’s unbiased fair price. Fee overflow checks account for trading, protocol, and stability ratios together.

## Tier 1 Round 2

- **Worst-case close stability fee (`packages/perpv3-ts/src/types/snapshot.ts`, `packages/perpv3-ts/src/types/position.ts`, `packages/perpv3-ts/src/actions/trade.ts`)**: `PairSnapshot.maxPermittedStabilityFeeRatio` bounds `marginForClose` by the highest stability fee ratio permitted by both `tradeParam.limitTick` (evaluating `calcStabilityFeeRatio` at `limitTick`'s fair price when `stabilityFeeRatioParam` is known) and `limitStabilityFeeRatio`, and `Position.marginForClose` prices worst-case fees on both buy-to-close and sell-to-close fills.
- **Calldata forwarding (`packages/perpv3-ts/src/frontend/calldata/types.ts`, `packages/perpv3-ts/src/frontend/calldata/instrument.ts`)**: Added optional `limitStabilityFeeRatio?: number` right after `userSetting: UserSetting` on `MarketOrderEncodingParam` and `CrossLimitOrderEncodingParam` and forwarded it into `encodeTradeParam` in `encodeMarketOrderTransaction` and `encodeCrossLimitOrderTransaction` (aligned on the exact same shared lines with sibling [PR #68](https://github.com/SynFutures/ts-sdk/pull/68)).
- **Pending Base RPC consistency (`packages/perpv3-ts/src/queries/rpc.ts`)**: When `blockTag === 'pending'`, `fetchOnchainContext` reads `fetchOnChainContext` and `querySetting([5n])` in one atomic `multicall` at `{ blockTag: 'pending' }` (and preserves `{ blockTag: 'pending' }` without converting unmined `ctx.blockInfo.height` into `blockNumber` on mock clients without `multicall`).
- **Capability opt-out & legacy fee ambiguity (`packages/perpv3-ts/src/types/snapshot.ts`)**: Gated `stabilityParam !== undefined` on `this.hasStabilityFee !== false` so explicit `hasStabilityFee: false` always enforces hard `Oyster.checkDeviation` above MMR even when `stabilityFeeRatioParam: 0n` is present; restored `PairSnapshot.validateTradeContext(): void` for subclass compatibility while keeping `evaluateTradeStabilityFee(...)` public; and rejected ambiguous rounded-fee nonzero `limitStabilityFeeRatio` caps when `stabilityFeeRatioParam` is absent.

## Tier 2 (`gpt-6.2-astra` `xhigh` `#6214429894`)

- **`[P1]` Curve-sweep post-fair stability fee cap (`packages/perpv3-ts/src/types/snapshot.ts`)**: `PairSnapshot.maxPermittedStabilityFeeRatio` no longer caps worst-case stability fee by evaluating `calcStabilityFeeRatio` at `limitTick`'s fair price (since `Oyster.swap` checks `limitTick` against _average strike_ while `calcStabilityFeeRatio` uses _post-trade fair price_); it now sizes against `min(limitStabilityCap, MAX_UINT_16 - baseFeeRatio)` whenever `stabilityParam !== 0n` or the Base legacy Gate fallback applies.
- **`[P2]` Buy-side equal-notional worst-case fee & bounded open stability-fee margin (`packages/perpv3-ts/src/types/position.ts`, `packages/perpv3-ts/src/actions/trade.ts`)**: `Position.marginForClose` prices buy-side worst-case fees whenever `worstNotional >= entryNotional` (catching equal-notional worst-case stability fee jumps), and `TradeInput.simulate` (`marginForTargetLeverage`) budgets `worstStabilityFeeRatio` at `worstNotional` when `worstStabilityFeeRatio > stabilityFeeRatio` while still charging actual `totalFee` in the quoted simulation.
- **`[P2]` Provably-zero Base legacy stability fee (`packages/perpv3-ts/src/types/snapshot.ts`)**: `evaluateTradeStabilityFee` recognizes `quotation.fee === baseFee` when `entryNotional >= 10_000n` on the Base legacy Gate as a provably-zero stability fee instead of falling through to non-Base `checkDeviation`.
- **`[P2]` Stale `quotationWithSize` & pending snapshot guards (`packages/perpv3-ts/src/actions/crossLimitOrder.ts`, `packages/perpv3-ts/src/types/snapshot.ts`)**: `CrossLimitOrderInput.simulate` validates `quotationWithSize` against `snapshot` before branching on `baseQuantity <= quotationWithSize.baseQuantity` when `allowMarketOnly` is enabled; `PairSnapshot.isPendingBlock` marks pending snapshots so `simulateWithInquire` rejects unmined `blockNumber` re-quotes unless an explicit same-block `marketOnlyQuotation` is provided.
- **`[P2]` Pending Base multicall & `AdjustSimulation.updatedAmm` (`packages/perpv3-ts/src/queries/rpc.ts`, `packages/perpv3-ts/src/actions/adjust.ts`, `packages/perpv3-ts/examples/trade.ts`)**: `fetchOnchainContext` gates pending `client.multicall` strictly on `blockTag === 'pending' && config.chainId === 8453`, passes `{ deployless: true }` when `client.chain?.contracts?.multicall3?.address` is unset (removing hardcoded `MULTICALL3_ADDRESS`) and `batchSize: 0` so tiny `batch.multicall.batchSize` cannot split the 2 calls; `AdjustSimulation` returns `updatedAmm` (and `examples/trade.ts` reads it instead of `snapshot.amm`).
- **`[P3]` `InstrumentSetting` constructor widening (`packages/perpv3-ts/src/types/setting.ts`)**: Widened the `setting` constructor param to accept `QuoteParamWithStability` without casting.

## Tier 2 Re-confirmation (`gpt-6.2-astra` `high` `#6214624247`)

- **`[P1]` Bounded buy fee sizing at `limitTick` (`packages/perpv3-ts/src/actions/trade.ts`)**: `TradeInput.simulate` (`marginForTargetLeverage`) unconditionally computes `sizingFee = max(totalFee, wmulUp(worstNotional, ratioToWad(tradingFeeRatio + protocolFeeRatio + worstStabilityFeeRatio)))` for bounded buys (`isLong && !isNoLimit`) even when `worstStabilityFeeRatio === stabilityFeeRatio`, and uses quoted `entryNotional` whenever `worstStabilityFeeRatio > stabilityFeeRatio` on sells or no-limit trades.
- **`[P2]` `updateAmmFundingIndex` timestamp advance & optional `AdjustSimulation.updatedAmm` (`packages/perpv3-ts/src/types/snapshot.ts`, `packages/perpv3-ts/src/actions/adjust.ts`)**: `updateAmmFundingIndex()` advances `amm.timestamp = targetTimestamp` when `timeElapsed > 0` (matching `LibAmm.updatePerpetual` so consecutive adjustments at the same block cannot double-charge funding); `AdjustSimulation.updatedAmm` is optional (`updatedAmm?: Amm`) for 1.0.1 assignability while `AdjustInput.simulate` returns `[AdjustParam, AdjustSimulation & { updatedAmm: Amm }]`.
- **`[P2]` No-limit `limitStabilityFeeRatio` & tiny Base legacy fee bound (`packages/perpv3-ts/src/types/snapshot.ts`, `packages/perpv3-ts/src/types/position.ts`)**: `maxPermittedStabilityFeeRatio` no longer returns early for `isNoLimit` (and `Position.marginForClose` applies `effectiveFeeRatio` at `entryNotional` for no-limit trades with extra stability fee); `evaluateTradeStabilityFee` applies the rounded-fee upper-bound interval check (`maxStabilityFeeRatio <= limitStabilityFeeRatio`) for Base legacy trades with `entryNotional < 10_000n` and `quotation.fee === baseFee`.

## Trade simulation flow

```mermaid
%%{init: {"htmlLabels": false, "themeCSS": ".edgeLabel rect { fill: #f1f5f9; opacity: 1; } .edgeLabel text { fill: #0f172a; }", "flowchart": {"htmlLabels": false, "nodeSpacing": 16, "rankSpacing": 24}}}%%
flowchart LR
    classDef snapNode fill:#dbeafe,stroke:#1d4ed8,color:#0f172a,stroke-width:1.5px,font-size:11px
    classDef simNode fill:#fef3c7,stroke:#d97706,color:#0f172a,stroke-width:1.5px,font-size:11px
    classDef callNode fill:#dcfce7,stroke:#16a34a,color:#0f172a,stroke-width:1.5px,font-size:11px

    SNAP["Snapshot\nBlock and prices"]:::snapNode -->|"Same block"| SIM["Simulate trade\nMargin and fees"]:::simNode
    SIM -->|"TradeParam"| CALL["Encode calldata\nStability fee cap"]:::callNode

    linkStyle default font-size:11px
```

## Selected changes against `origin/main`

`TradeParam` and its encoder carry the Base stability fee cap into the packed calldata.

```diff
diff --git a/packages/perpv3-ts/src/frontend/calldata/instrument.ts b/packages/perpv3-ts/src/frontend/calldata/instrument.ts
index 671aa82..acc552b 100644
--- a/packages/perpv3-ts/src/frontend/calldata/instrument.ts
+++ b/packages/perpv3-ts/src/frontend/calldata/instrument.ts
@@ -107,2 +107,3 @@ export function encodeMarketOrderTransaction(
         deadline,
+        limitStabilityFeeRatio: param.limitStabilityFeeRatio,
     };
@@ -326,2 +327,3 @@ export function encodeCrossLimitOrderTransaction(
         deadline,
+        limitStabilityFeeRatio: param.limitStabilityFeeRatio,
     });
diff --git a/packages/perpv3-ts/src/frontend/calldata/types.ts b/packages/perpv3-ts/src/frontend/calldata/types.ts
index 07adc60..8168bb8 100644
--- a/packages/perpv3-ts/src/frontend/calldata/types.ts
+++ b/packages/perpv3-ts/src/frontend/calldata/types.ts
@@ -38,2 +38,3 @@ export interface MarketOrderEncodingParam extends InstrumentEncodingBaseParam {
     userSetting: UserSetting;
+    limitStabilityFeeRatio?: number;
 }
@@ -120,2 +121,3 @@ export interface CrossLimitOrderEncodingParam extends InstrumentEncodingBasePara
     userSetting: UserSetting;
+    limitStabilityFeeRatio?: number;
 }
diff --git a/packages/perpv3-ts/src/types/contract.ts b/packages/perpv3-ts/src/types/contract.ts
index adb1b43..fde3d29 100644
--- a/packages/perpv3-ts/src/types/contract.ts
+++ b/packages/perpv3-ts/src/types/contract.ts
@@ -222,2 +222,3 @@ export interface TradeParam {
     deadline: number;
+    limitStabilityFeeRatio?: number;
 }
diff --git a/packages/perpv3-ts/src/utils/encode.ts b/packages/perpv3-ts/src/utils/encode.ts
index f02f7f2..6ec20ea 100644
--- a/packages/perpv3-ts/src/utils/encode.ts
+++ b/packages/perpv3-ts/src/utils/encode.ts
@@ -188,3 +188,6 @@ function encodeParamForTradeAndPlace(tradeParam: TradeParam): readonly [Hex, Hex
     const combinedTick = (BigInt(uTick) << 32n) + BigInt(tradeParam.expiry);
-    const combinedDeadline = (BigInt(tradeParam.deadline) << 56n) + combinedTick;
+    const limitStabilityFeeRatio = tradeParam.limitStabilityFeeRatio ?? 0;
+    assertIntegerRange(limitStabilityFeeRatio, 16, false, 'limitStabilityFeeRatio');
+    const combinedDeadline =
+        (BigInt(limitStabilityFeeRatio) << 88n) + (BigInt(tradeParam.deadline) << 56n) + combinedTick;
     const combinedSize = (usize << 128n) + uAmount;
```

`PairSnapshot.updateAmmFundingIndex` uses the same fair-price conversion as the contract.

```diff
diff --git a/packages/perpv3-ts/src/types/snapshot.ts b/packages/perpv3-ts/src/types/snapshot.ts
index 1a03cb9..8377ef9 100644
--- a/packages/perpv3-ts/src/types/snapshot.ts
+++ b/packages/perpv3-ts/src/types/snapshot.ts
@@ -425,5 +708,5 @@ export class PairSnapshot {

         const markPrice = this.priceData.markPrice;
-        const fairPrice = sqrtX96ToWad(amm.sqrtPX96);
+        const fairPrice = contractSqrtX96ToWad(amm.sqrtPX96);
         const priceDiff = abs(fairPrice - markPrice);
         const longPayShort = fairPrice > markPrice;
```

## Lessons learned from cross-AI reviews

- Verify simulation options at the calldata boundary. A successful simulation with a nonzero fee cap can still produce a reverting transaction if the encoder drops the cap.
- Replay close margin at the worst permitted fill with contract rounding for both strike and fees. A test at the quoted fill alone misses the shortfall.
- Load effective fee settings from the same block as the quote. An explicit zero and a rounded fee amount carry different information, particularly on tiny fills.
- Include oracle price checks when validating a re-quote. The AMM can sit at the same tick while mark or benchmark changes.
- Distinguish average strike price (`limitTick`) from post-trade fair price (`calcStabilityFeeRatio`) when sizing worst-case stability fees on opens and closes, and never assume pending RPC heights are mined or that `multicall3` is deployed/unsplit on arbitrary clients.

## Validation (`e38dd9e9af5d253382f5f3900a039829eec241ca`)

- `corepack pnpm --filter @synfutures/perpv3-ts test`: 37/37 unit suites (`425` tests, including `s3TakerCloseStability.test.ts`) + 9/9 Anvil devnet suites (`28` tests) passed.
- `corepack pnpm --filter @synfutures/perpv3-ts run verify:build` & `node packages/perpv3-ts/scripts/verify-consumer.mjs`: all CJS/ESM/NodeNext/browser bundle consumer checks passed on Node `24.21.0`.
- `node /Users/long/Git/AnchoredLabs/internal-tools/anti-slop-gates/bin/run-anti-slop-gates.mjs`: `0` findings on changed files and `@synfutures/perpv3-ts` tarball parity.

### Tier 1 Round 1 worktree

- `pnpm format:check`, `pnpm lint`, `pnpm build`, the Perp SDK public and test typechecks, and `git diff --check` passed on Node `24.21.0`.
- The Perp SDK test run passed all 37 unit suites (`439/439` tests) and all 9 Anvil devnet suites (`28/28` tests) with zero skips.
- The packed consumer checks passed on Node `22.12.0` and `24.21.0`, and `run-anti-slop-gates.mjs` (`S4`, `S7`) passed with `0` errors.
- Both diff blocks passed `git apply --check --whitespace=error` against `origin/main`. The 3-node left-to-right Mermaid diagram uses native SVG text at `11px` with explicit high-contrast fills.

## Discussion & timeline (`Asia/Shanghai`, `UTC+08:00`)

- `2026-12-06 19:58` — **User / Coordinator requirement**: Scoped `S3` to `fix/taker-close-and-stability-sim` in `SynFutures/ts-sdk` covering exact `1.0` (`tick = 0`) zero-slippage `SHORT` limit tick, `LibAccount.pullMargin` quote-atom rounding, explicit `reduceOnly` partial-close margin, `ForbidNegativeAdjust` & `PositionBankrupt`, `equity(..., true)` vs `maxWithdrawable`, `AdjustInput` funding/socialLoss realization + `PositionNotExist`, `CrossLimitOrderInput` tighter `limitTick` + opt-in `allowMarketOnly`, and `wdivUp` deviation + Base `stabilityFee` with default `limitStabilityFeeRatio = 0`.
- `2026-12-06 20:32–21:09` — **Verified implementation & Draft PR**: Implemented all 5 `S3` items in `/Users/long/Git/synfutures/.worktrees/perp-s3-taker-close-sim`. Verified during unit testing that `LEGACY_OBSERVER_ABI` on Base (`8453`) omits `Observer.inquireByBase`, so `CrossLimitOrderInput.simulateWithInquire` routes legacy `Observer` deployments to `Instrument.inquire(expiry, signedTotalBase)` pinned to `snapshot.blockInfo.height`. Committed `e38dd9e9af5d253382f5f3900a039829eec241ca` and opened Draft [PR #67](https://github.com/SynFutures/ts-sdk/pull/67).
- `2026-12-06 23:12–2026-12-07 08:55` — **Tier 1 Round 2 fixes**: Addressed all 4 `[P2]` findings + 2 `[P3]` items from review `#6211357683` (`maxPermittedStabilityFeeRatio` + buy/sell `marginForClose` worst-case stability fee, `ContractCallEncoder` `limitStabilityFeeRatio` forwarding aligned with `#68`, atomic pending `multicall` in `fetchOnchainContext`, `hasStabilityFee: false` precedence, `validateTradeContext(): void` compatibility, and ambiguous rounded-fee rejection).
- `2026-12-07 09:05–09:53` — **Tier 2 fixes (`#6214429894` + `#6214624247`)**: Addressed all 1 `[P1]` + 7 `[P2]` + 1 `[P3]` Tier 2 findings plus the 4 Tier 2 re-confirmation guards (unconditional bounded-buy `sizingFee`, `updateAmmFundingIndex` `timestamp` advance + optional `AdjustSimulation.updatedAmm`, no-limit `limitStabilityFeeRatio`, and tiny Base legacy rounded-fee upper-bound interval check).
