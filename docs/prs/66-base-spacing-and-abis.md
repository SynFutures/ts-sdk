# PR #66 — Base `pearlSpacing: 5`, dual-branch ABI parity, and signed `UpdateFundingIndex`

- Repository: `SynFutures/ts-sdk`
- PR URL: [PR #66](https://github.com/SynFutures/ts-sdk/pull/66)
- Branch: `fix/base-spacing-and-abis`
- Base: `main` (`798c6c8a3c9836769a7a053cab97806ace0172c3`)
- Code commit SHA: `5e9c8552f7fdcdb8d7a588d2b1f1f9c90995ed1b`
- Examined on: `2026-12-06` (`Asia/Shanghai`)

## Findings and scope

Single-concern Wave 1 SDK PR (**S1**) aligning Base Mainnet (`8453`) spacing & wrapped native token metadata, `legacy`/`latest` contract ABIs, and `UpdateFundingIndex` event decoding in `@synfutures/perpv3-ts` without bumping `@synfutures/v3-contracts@^0.0.2`:

1. **Base spacing & wrapped native token metadata (`src/info.ts`)**:
    - **Verified implementation fact**: `PerpInfoMap[8453]` previously configured `pearlSpacing: 1` instead of Base's on-chain `pearlSpacing: 5` (`5/5/50`), and `PerpInfo` omitted `Gate.weth()` (`wethAddress`).
    - **Implemented change**: Set Base (`8453`) `pearlSpacing: 5` (preserving Monad Mainnet `143` and Monad Testnet `10143` at `1/1/50`) and added `readonly wethAddress: Address` verified via live `Gate.weth()` RPC reads across `8453` (`0x4200000000000000000000000000000000000006`), `143` (`0x3bd359C1119dA7Da1D913D1C4D2B7c461115433A`), and `10143` (`0xFb8bf4c1CC7a94c73D209a149eA2AbEa852BC541`).
2. **Dual-branch `legacy` and `latest` ABI parity (`src/abis/**`)**:
    - **Verified implementation fact**: `src/abis/legacy/*` still reflected Blast-era ABIs (including Blast yield/points methods `claimYield`, `configureYieldMode`, `syncPointsOperator`, `blastPoints*`, and global `openLp`/`disableLpWhitelist`, while missing Base's `batchPlace`, `setPlacePaused`/`placePaused`, `setFundingHour`/`fundingHour`, `setLeverage(uint16,uint16)`, `inquireByTick`, `sizeToTick`, and per-quote `restrictLp` LP whitelist entries). Meanwhile, `src/abis/latest/*` lacked `OneClickRouter` and ERC-2771 / `LibEvent` entries (`isTrustedForwarder`, `InvalidForwarderContext`, `NotAllowedViaHandler`, `PlacePaused` event, `UpdateDisableOrderRebate` event) introduced on `v3-contracts` `main` (`5bd3b4f35`) after `@synfutures/v3-contracts@0.0.2` (`585a1653`).
    - **Design decision**: Sync `src/abis/legacy/*` directly against compiled `v3-contracts` `origin/base-main` (`d8cb92db6`, merging `Instrument` linked library events/errors from `LibEvent`, `Oyster`, `Liquidity`, `Broker`, `LibErc20`, and `InstrumentProxy`) and sync `src/abis/latest/*` + new `src/abis/latest/oneClickRouter.ts` (`CURRENT_ONE_CLICK_ROUTER_ABI` / `ONE_CLICK_ROUTER_ABI`) against compiled `v3-contracts` `origin/main` (`5bd3b4f35`), keeping `@synfutures/v3-contracts@^0.0.2` in `devDependencies` to preserve the cold-start cycle break and local Anvil `GelatoRelayRouter` devnet fixture.
3. **Signed `int128` decoding in `UpdateFundingIndex` (`src/parsers/instrument.ts`)**:
    - **Verified implementation fact**: `LibEvent.UpdateFundingIndex(uint256 fundingIndex)` packs `(uint256(uint128(shortFundingIndex)) << 128) | uint256(uint128(longFundingIndex))` where each half is a two's-complement signed `int128`. `createInstrumentEventParsers` previously extracted raw unsigned `uint128` slices, formatting negative funding indices near `2^128 / 10^18` (`~3.40e20`).
    - **Implemented change**: Decode both 128-bit halves through `asInt128(...)` before `formatWad(...)`, and add parser entries for `PlacePaused`, `UpdateDisableOrderRebate`, `NotHandler`, `InvalidForwarderContext`, and `NotAllowedViaHandler`.

## Architecture and data flow

```mermaid
%%{init: {"htmlLabels": false, "flowchart": {"htmlLabels": false, "nodeSpacing": 18, "rankSpacing": 28}}}%%
flowchart LR
    classDef chgNode fill:#fef3c7,stroke:#d97706,color:#0f172a,stroke-width:1.5px,font-size:11px
    classDef newNode fill:#dcfce7,stroke:#16a34a,color:#0f172a,stroke-width:1.5px,font-size:11px
    classDef outNode fill:#dbeafe,stroke:#1d4ed8,color:#0f172a,stroke-width:1.5px,font-size:11px

    CFG["PerpInfo (8453)\npearlSpacing: 5\n+ wethAddress"]:::chgNode
    ABI["Dual ABIs\nlegacy: base-main\nlatest: +OneClick"]:::newNode
    PRS["Instrument Parser\nasInt128() halves\n+ new events/errs"]:::chgNode
    CON["SDK Consumers\ntyped viem calls\n& signed logs"]:::outNode

    CFG -->|"chain metadata"| ABI
    ABI -->|"typed ABI logs"| PRS
    PRS -->|"formatted output"| CON

    linkStyle default font-size:11px
```

## Implemented changes

`packages/perpv3-ts/src/info.ts` updates Base (`8453`) `pearlSpacing` from `1` to `5` and exports `wethAddress` across all supported chains:

```diff
diff --git a/packages/perpv3-ts/src/info.ts b/packages/perpv3-ts/src/info.ts
index d7a0812..acfae22 100644
--- a/packages/perpv3-ts/src/info.ts
+++ b/packages/perpv3-ts/src/info.ts
@@ -14,6 +14,7 @@ export interface PerpInfo {
     readonly config: Address;
     readonly observer: ContractDeployment;
     readonly gate: ContractDeployment;
+    readonly wethAddress: Address;
     readonly guardian?: Address;
 }

@@ -24,12 +25,13 @@ export interface PerpInfo {
 const PerpInfoMap: Record<number, PerpInfo> = {
     8453: {
         // Base Mainnet
-        pearlSpacing: 1,
+        pearlSpacing: 5,
         orderSpacing: 5,
         rangeSpacing: 50,
         config: '0xB63902d38738e353f3f52AdD203C418A0bFEa172',
         observer: { address: '0x16Ae357dFe705D1B9862132Dca02e07150876e3E', version: 'current' },
         gate: { address: '0x208B443983D8BcC8578e9D86Db23FbA547071270', version: 'legacy' },
+        wethAddress: '0x4200000000000000000000000000000000000006',
         guardian: '0xBe0F37274AdADb32441acDB74791de159B0BD87E',
     },
     143: {
@@ -40,6 +42,7 @@ const PerpInfoMap: Record<number, PerpInfo> = {
         config: '0x15bC3C13cbf5903E78b97208ba1021E5dc1B4470',
         observer: { address: '0x8301188F0a8E96a5e4f1A1CC84F41eBB9Fe8457d', version: 'current' },
         gate: { address: '0x2E32345Bf0592bFf19313831B99900C530D37d90', version: 'current' },
+        wethAddress: '0x3bd359C1119dA7Da1D913D1C4D2B7c461115433A',
         guardian: '0x5FE49fb8770A8009335B1d76496c3e07Ca04FC9F',
     },
     10143: {
@@ -50,6 +53,7 @@ const PerpInfoMap: Record<number, PerpInfo> = {
         config: '0x0506087b6b9A514E924E8d262DF1D50f987635C0',
         observer: { address: '0x486F01dbd17F3EF4A3C889Abca7E22c2f4498e3f', version: 'current' },
         gate: { address: '0xD016AEd1584f3Ec2A09c722797989F64dA605c7e', version: 'current' },
+        wethAddress: '0xFb8bf4c1CC7a94c73D209a149eA2AbEa852BC541',
         guardian: '0x206f0a544C3e0861f7D1AfBA02d627BA8fE2759c',
     },
 };
```

`packages/perpv3-ts/src/abis/index.ts` re-exports `CURRENT_ONE_CLICK_ROUTER_ABI` (`ONE_CLICK_ROUTER_ABI`) alongside the synced `legacy/{config,gate,instrument,observer}.ts` (`v3-contracts` `origin/base-main` `d8cb92db6`) and `latest/{gate,instrument,oneClickRouter}.ts` (`v3-contracts` `origin/main` `5bd3b4f35`) ABIs:

```diff
diff --git a/packages/perpv3-ts/src/abis/index.ts b/packages/perpv3-ts/src/abis/index.ts
index bb38650..0d34cfd 100644
--- a/packages/perpv3-ts/src/abis/index.ts
+++ b/packages/perpv3-ts/src/abis/index.ts
@@ -50,3 +50,4 @@ export * from './legacy/dexV2Market';
 export * from './latest/guardian';
 export * from './latest/erc20WithPermit';
 export * from './latest/gelatoRelayRouter';
+export * from './latest/oneClickRouter';
```

`packages/perpv3-ts/src/parsers/instrument.ts` decodes both halves of `UpdateFundingIndex` via signed `asInt128(...)` and formats the newly added `PlacePaused`, `UpdateDisableOrderRebate`, and handler custom errors:

```diff
diff --git a/packages/perpv3-ts/src/parsers/instrument.ts b/packages/perpv3-ts/src/parsers/instrument.ts
index aebe503..149be25 100644
--- a/packages/perpv3-ts/src/parsers/instrument.ts
+++ b/packages/perpv3-ts/src/parsers/instrument.ts
@@ -30,7 +30,7 @@ import {
 import type { ParserDeps } from './types';
 import { RATIO_BASE } from '../constants';
 import { CURRENT_INSTRUMENT_ABI } from '../abis';
-import { tickToWad, wdiv } from '../math';
+import { asInt128, tickToWad, wdiv } from '../math';

 function stringifyArgs(values: readonly unknown[]): string {
     return values.map((value) => String(value)).join(', ');
@@ -183,6 +183,15 @@ const instrumentErrorParsers: ErrorParserMap = {
     NotTradeable() {
         return 'NotTradeable';
     },
+    NotHandler() {
+        return 'NotHandler';
+    },
+    InvalidForwarderContext() {
+        return 'InvalidForwarderContext';
+    },
+    NotAllowedViaHandler() {
+        return 'NotAllowedViaHandler';
+    },
     BadAmmTiming() {
         return 'BadAmmTiming';
     },
@@ -638,10 +647,18 @@ export function createInstrumentEventParsers(deps?: ParserDeps): EventParserMap<
             const { timestamp, condition } = args;
             return `UpdateCondition(timestamp: ${formatTimestamp(timestamp)}, condition: ${formatCondition(condition)})`;
         },
+        PlacePaused({ args }) {
+            const { paused } = args;
+            return `PlacePaused(paused: ${formatBoolean(paused)})`;
+        },
         UpdateFundingHour({ args }) {
             const { fundingHour } = args;
             return `UpdateFundingHour(fundingHour: ${fundingHour})`;
         },
+        UpdateDisableOrderRebate({ args }) {
+            const { disableOrderRebate } = args;
+            return `UpdateDisableOrderRebate(disableOrderRebate: ${formatBoolean(disableOrderRebate)})`;
+        },
         DeleteContext({ args }) {
             const { expiry } = args;
             return `DeleteContext(expiry: ${formatExpiry(expiry)})`;
@@ -703,8 +720,9 @@ export function createInstrumentEventParsers(deps?: ParserDeps): EventParserMap<
         },
         UpdateFundingIndex({ args }) {
             const { fundingIndex } = args;
-            const longFundingIndex = fundingIndex & ((1n << 128n) - 1n);
-            const shortFundingIndex = fundingIndex >> 128n;
+            const mask128 = (1n << 128n) - 1n;
+            const longFundingIndex = asInt128(fundingIndex & mask128);
+            const shortFundingIndex = asInt128((fundingIndex >> 128n) & mask128);
             return `UpdateFundingIndex(longFundingIndex: ${formatWad(longFundingIndex)}, shortFundingIndex: ${formatWad(shortFundingIndex)})`;
         },
         UpdateSocialLossInsuranceFund({ args }) {
```

`.changeset/s1-base-spacing-and-abis.md` records the patch bump for `@synfutures/perpv3-ts`:

```diff
diff --git a/.changeset/s1-base-spacing-and-abis.md b/.changeset/s1-base-spacing-and-abis.md
new file mode 100644
index 0000000..1e59e22
--- /dev/null
+++ b/.changeset/s1-base-spacing-and-abis.md
@@ -0,0 +1,5 @@
+---
+'@synfutures/perpv3-ts': patch
+---
+
+Set Base (`8453`) `pearlSpacing: 5` and export `wethAddress` on `PerpInfo`, sync `legacy` ABIs with `v3-contracts` `base-main` and `latest` ABIs with `OneClickRouter` and ERC-2771/event entries, and decode `UpdateFundingIndex` halves via signed `asInt128`.
```

## Verification

Validated on code commit `5e9c8552f7fdcdb8d7a588d2b1f1f9c90995ed1b` (Node `v24.21.0`, `pnpm@12.6.0`):

- `pnpm run format:check`: passed (`All matched files use Prettier code style!`).
- `pnpm run lint` (`oxlint --type-aware --deny-warnings .`): `Found 0 warnings and 0 errors.` across `301` files.
- `pnpm --filter @synfutures/perpv3-ts run build:check`, `typecheck:public`, `typecheck:examples`, `typecheck:docs`: all passed with `0` errors.
- `pnpm --filter @synfutures/perpv3-ts test`: `37/37` unit suites (`418/418` tests, including `12/12` in `baseSpacingAbisAndParser.test.ts`) and `9/9` Anvil devnet suites (`28/28` tests) passed; `0` skipped tests.
- `pnpm --filter @synfutures/perpv3-ts build` & `node packages/perpv3-ts/scripts/verify-consumer.mjs`: passed `publint --strict`, `attw --profile node16`, and ESM/CJS/NodeNext/browser packed-consumer checks.
- Compiler ABI parity check against `v3-contracts` `origin/base-main` (`d8cb92db6`) and `origin/main` (`5bd3b4f35`): `0` missing and `0` extra ABI entries across all `legacy/*` and `latest/*` contract modules.
- Anti-slop preflight (`run-anti-slop-gates.mjs --changed-only` + `--archive`): `[S4] PASS`, `[S7] PASS`, `0` newly introduced findings.

## Discussion record

Times are in `Asia/Shanghai` (`UTC+08:00`).

| Time                   | Record                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 2026-12-06 19:58       | **Requirement & scope assignment (`#1`).** Scoped **S1** as an atomic single-concern Draft PR targeting `main` in `SynFutures/ts-sdk`: set Base (`8453`) `pearlSpacing: 5` (`5/5/50`) and export `wethAddress` on `PerpInfo` (preserving Monad `143`/`10143` `1/1/50`), sync `src/abis/legacy/*` with `v3-contracts` `origin/base-main` and `src/abis/latest/*` with `OneClickRouter` + missing forwarder/event/error entries without bumping `@synfutures/v3-contracts@^0.0.2`, and decode `UpdateFundingIndex` halves via signed `asInt128()`. |
| 2026-12-06 20:05–20:14 | **First-hand contract & RPC verification.** Verified live `Gate.weth()` via RPC across Base (`8453`), Monad Mainnet (`143`), and Monad Testnet (`10143`). Compiled `v3-contracts` `origin/base-main` (`d8cb92db6`) and compared against `origin/main` (`5bd3b4f35`), confirming `Instrument` ABIs merge external linked library events/errors (`LibEvent`, `Oyster`, `Liquidity`, `Broker`, `LibErc20`, `InstrumentProxy`) and identifying exact Blast-only vs Base/Monad diffs.                                                                 |
| 2026-12-06 20:18–20:32 | **Implementation, preflight gates, and Draft PR #66.** Implemented surgical ABI sync, `PerpInfo` updates, signed `UpdateFundingIndex` + new event/error formatters, unit tests (`baseSpacingAbisAndParser.test.ts`), and changeset; verified `oxlint`, `tsc`, `37/37` unit + `9/9` Anvil devnet suites, `verify-consumer.mjs`, and S1–S7 preflight gates; committed `5e9c8552f7fdcdb8d7a588d2b1f1f9c90995ed1b` and opened Draft [PR #66](https://github.com/SynFutures/ts-sdk/pull/66).                                                          |

## Lessons learned from cross-AI reviews

_(Tracked during Tier 1 `gpt-6.2-sol` ↔ Antigravity and Tier 2 `gpt-6.2-astra` + fresh-context `Gemini 4 Carbon (High)` review rounds.)_
