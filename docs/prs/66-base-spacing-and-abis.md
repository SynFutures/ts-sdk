# PR #66 — Base spacing, ABI compatibility, and signed funding indices

- Branch `fix/base-spacing-and-abis` in `SynFutures/ts-sdk`. [PR #66](https://github.com/SynFutures/ts-sdk/pull/66)
- SDK baseline `origin/main` at `798c6c8a3c9836769a7a053cab97806ace0172c3` (1.0.1).
- Original code commit `5e9c8552f7fdcdb8d7a588d2b1f1f9c90995ed1b`. Tier 1 Round 1 reviewed `186138739de2ab8af005dae571d4c6ad71915542` and remediated all findings below.

## Scope

S1 sets Base Mainnet (`8453`) spacing to `5/5/50` and keeps Monad Mainnet (`143`) and Monad Testnet (`10143`) at `1/1/50`. The original review verified all three wrapped native token addresses through `Gate.weth()` reads. `PerpInfo` accepts 1.0.1-shaped literals, and `getPerpInfo` returns `ResolvedPerpInfo` with a required `wethAddress`.

The exact Base exports describe the compiled contracts at `v3-contracts` `origin/base-main` (`d8cb92db66fb20f9a2ed1c4f63b880031f2d3786`). The legacy exports include every 1.0.1 item and the Base additions. They support both `setLeverage` signatures and both global and per-quote LP whitelist signatures. `AbiVersion` continues to accept `'legacy' | 'current'`, and Base Gate continues to report `'legacy'`.

The current ABI updates come from `v3-contracts` `origin/main` (`5bd3b4f35`) and include OneClickRouter and the ERC-2771 and Instrument entries. The dev dependency stays at `@synfutures/v3-contracts@^0.0.2` for the Anvil GelatoRelayRouter fixture. The Instrument parser treats both `UpdateFundingIndex` halves as signed `int128` values, and the Gate parser formats `InvalidForwarderContext`.

## ABI provenance and compatibility

Foundry compiled the pinned Base sources with solc 0.8.19, optimizer runs 200, and the revision's remappings. The SDK ABI format omits `internalType`, empty parameter names, and false `indexed` and `anonymous` flags. The Instrument export includes events and errors from the compiled `LibEvent`, `Oyster`, `Liquidity`, `Broker`, `LibErc20`, and `InstrumentProxy` artifacts. This captures `PlacePaused(bool)` from `LibEvent` alongside `PlacePaused()` from Instrument. [Base Foundry configuration](https://github.com/SynFutures/v3-contracts/blob/d8cb92db6/foundry.toml), [Instrument source](https://github.com/SynFutures/v3-contracts/blob/d8cb92db6/contracts/Instrument.sol), [LibEvent source](https://github.com/SynFutures/v3-contracts/blob/d8cb92db6/contracts/libraries/LibEvent.sol)

At that revision, `Gate.sol` and `Instrument.sol` compile without OpenZeppelin `Initializable` in their inheritance chains. Their compiler artifacts omit `Initialized(uint8)`. The checked-in `sdk/oyster/types/abis/` definitions still describe that event for both contracts, and the 1.0.1 SDK exported it. The legacy ABI union preserves historical decoding, while the Base Gate and Instrument exports follow the pinned compiler artifacts. [Gate source](https://github.com/SynFutures/v3-contracts/blob/d8cb92db6/contracts/Gate.sol), [Historical Gate ABI](https://github.com/SynFutures/v3-contracts/blob/d8cb92db6/sdk/oyster/types/abis/Gate.ts#L202-L210), [Historical Instrument ABI](https://github.com/SynFutures/v3-contracts/blob/d8cb92db6/sdk/oyster/types/abis/Instrument.ts#L143-L151)

| Contract   | 1.0.1 entries | Base entries | Legacy union |
| ---------- | ------------: | -----------: | -----------: |
| Config     |            42 |           36 |           49 |
| Gate       |            50 |           46 |           50 |
| Instrument |           124 |          132 |          137 |
| Observer   |            27 |           29 |           29 |

The Base CexMarket and DexV2Market exports alias the matching 44-entry and 51-entry SDK ABIs. The legacy union deduplicates by ABI item type and canonical input signature. Where a name is overloaded, the historical item comes first for callers that look up a name without arguments.

```mermaid
%%{init: {"htmlLabels": false, "flowchart": {"htmlLabels": false, "nodeSpacing": 18, "rankSpacing": 28}}}%%
flowchart LR
    classDef srcNode fill:#dbeafe,stroke:#1d4ed8,color:#0f172a,stroke-width:1.5px,font-size:11px
    classDef newNode fill:#dcfce7,stroke:#16a34a,color:#0f172a,stroke-width:1.5px,font-size:11px
    classDef chgNode fill:#fef3c7,stroke:#d97706,color:#0f172a,stroke-width:1.5px,font-size:11px

    CFG["PerpInfo (8453)\npearlSpacing: 5\nResolvedPerpInfo"]:::chgNode
    BASE["BASE_*_ABI\nBase d8cb92db6\n0 Blast entries"]:::newNode
    LEG["LEGACY_*_ABI\n1.0.1 + Base union\n+ *_EVENTS_ABI"]:::chgNode
    PRS["Parsers & Viem\nasInt128() halves\nPlacePaused topic"]:::srcNode

    CFG -->|"chain config"| BASE
    BASE -->|"merged into"| LEG
    LEG -->|"typed logs"| PRS

    linkStyle default font-size:11px
```

viem 2.58.7 can select the `PlacePaused()` error when `encodeEventTopics` receives a full Instrument ABI and the name `PlacePaused`. Consumers can pass `CURRENT_INSTRUMENT_EVENTS_ABI` (also exported as `INSTRUMENT_EVENTS_ABI`), `LEGACY_INSTRUMENT_EVENTS_ABI`, or `BASE_INSTRUMENT_EVENTS_ABI` to encode or filter the event. The full ABI supports decoding the resulting log and custom errors.

## Implemented changes

The diffs below apply to SDK `origin/main` at `798c6c8`.

`packages/perpv3-ts/src/info.ts`

Base spacing and the backward-compatible metadata types.

```diff
diff --git a/packages/perpv3-ts/src/info.ts b/packages/perpv3-ts/src/info.ts
index d7a0812..941b783 100644
--- a/packages/perpv3-ts/src/info.ts
+++ b/packages/perpv3-ts/src/info.ts
@@ -14,22 +14,28 @@ export interface PerpInfo {
     readonly config: Address;
     readonly observer: ContractDeployment;
     readonly gate: ContractDeployment;
+    readonly wethAddress?: Address;
     readonly guardian?: Address;
 }

+export interface ResolvedPerpInfo extends PerpInfo {
+    readonly wethAddress: Address;
+}
+
 // ============================================================================
 // Network Configurations
 // ============================================================================

-const PerpInfoMap: Record<number, PerpInfo> = {
+const PerpInfoMap: Record<number, ResolvedPerpInfo> = {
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
@@ -40,6 +46,7 @@ const PerpInfoMap: Record<number, PerpInfo> = {
         config: '0x15bC3C13cbf5903E78b97208ba1021E5dc1B4470',
         observer: { address: '0x8301188F0a8E96a5e4f1A1CC84F41eBB9Fe8457d', version: 'current' },
         gate: { address: '0x2E32345Bf0592bFf19313831B99900C530D37d90', version: 'current' },
+        wethAddress: '0x3bd359C1119dA7Da1D913D1C4D2B7c461115433A',
         guardian: '0x5FE49fb8770A8009335B1d76496c3e07Ca04FC9F',
     },
     10143: {
@@ -50,6 +57,7 @@ const PerpInfoMap: Record<number, PerpInfo> = {
         config: '0x0506087b6b9A514E924E8d262DF1D50f987635C0',
         observer: { address: '0x486F01dbd17F3EF4A3C889Abca7E22c2f4498e3f', version: 'current' },
         gate: { address: '0xD016AEd1584f3Ec2A09c722797989F64dA605c7e', version: 'current' },
+        wethAddress: '0xFb8bf4c1CC7a94c73D209a149eA2AbEa852BC541',
         guardian: '0x206f0a544C3e0861f7D1AfBA02d627BA8fE2759c',
     },
 };
@@ -62,7 +70,7 @@ const PerpInfoMap: Record<number, PerpInfo> = {
  * Get complete perp info for a given chain ID.
  * @throws {SynfError} if chainId is not supported
  */
-export function getPerpInfo(chainId: number): PerpInfo {
+export function getPerpInfo(chainId: number): ResolvedPerpInfo {
     const perpInfo = PerpInfoMap[chainId];
     if (!perpInfo) {
         throw Errors.unsupportedChain(chainId);
```

`packages/perpv3-ts/src/abis/index.ts`

Public ABI exports, including the Base group and market aliases.

```diff
diff --git a/packages/perpv3-ts/src/abis/index.ts b/packages/perpv3-ts/src/abis/index.ts
index bb38650..fbcfe7c 100644
--- a/packages/perpv3-ts/src/abis/index.ts
+++ b/packages/perpv3-ts/src/abis/index.ts
@@ -50,3 +50,10 @@ export * from './legacy/dexV2Market';
 export * from './latest/guardian';
 export * from './latest/erc20WithPermit';
 export * from './latest/gelatoRelayRouter';
+export * from './latest/oneClickRouter';
+export * from './base/config';
+export * from './base/gate';
+export * from './base/instrument';
+export * from './base/observer';
+export { LEGACY_CEX_MARKET_ABI as BASE_CEX_MARKET_ABI } from './legacy/cexMarket';
+export { LEGACY_DEX_V2_MARKET_ABI as BASE_DEX_V2_MARKET_ABI } from './legacy/dexV2Market';
```

`packages/perpv3-ts/src/parsers/gate.ts`

Gate forwarder error formatting.

```diff
diff --git a/packages/perpv3-ts/src/parsers/gate.ts b/packages/perpv3-ts/src/parsers/gate.ts
index 088a988..2c0cc8a 100644
--- a/packages/perpv3-ts/src/parsers/gate.ts
+++ b/packages/perpv3-ts/src/parsers/gate.ts
@@ -117,6 +117,9 @@ const gateErrorParsers: ErrorParserMap = {
     NotHandler() {
         return 'NotHandler';
     },
+    InvalidForwarderContext() {
+        return 'InvalidForwarderContext';
+    },
 };

 export function createGateParser(deps?: ParserDeps): ContractParser<typeof CURRENT_GATE_ABI> {
```

`packages/perpv3-ts/src/parsers/instrument.ts`

Signed funding index decoding and current Instrument event and error formatting.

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

`.changeset/s1-base-spacing-and-abis.md`

The patch release entry for `@synfutures/perpv3-ts`.

```diff
diff --git a/.changeset/s1-base-spacing-and-abis.md b/.changeset/s1-base-spacing-and-abis.md
new file mode 100644
index 0000000..0e2dfa8
--- /dev/null
+++ b/.changeset/s1-base-spacing-and-abis.md
@@ -0,0 +1,9 @@
+---
+'@synfutures/perpv3-ts': patch
+---
+
+Set Base (`8453`) `pearlSpacing` to `5`. `getPerpInfo` returns `ResolvedPerpInfo` with a required `wethAddress`, and existing `PerpInfo` literals can omit it.
+
+Export the compiled Base contract ABIs as `BASE_*_ABI`. The `LEGACY_*_ABI` exports retain every 1.0.1 entry, including `Initialized(uint8)` and the existing leverage and LP whitelist signatures, alongside the Base additions. The Base Gate and Instrument compiler artifacts omit `Initialized(uint8)` because those contracts do not inherit OpenZeppelin `Initializable`.
+
+Export event-only Instrument ABIs for viem topic filtering, including `PlacePaused(bool)`. Add the current OneClickRouter and forwarder ABI entries, format the Gate `InvalidForwarderContext` error, and decode `UpdateFundingIndex` halves as signed `int128` values.
```

## Verification

The original code commit `5e9c855` passed 418 unit tests and 28 Anvil devnet tests with zero skips. Its release checks also covered package linting and clean ESM, CJS, NodeNext, and browser consumers.

Tier 1 Round 1 checks ran with Node 24.21.0 and pnpm 12.6.0.

- `format:check`, `lint`, `build`, `build:check`, `typecheck:public`, `typecheck:examples`, `typecheck:docs`, and `typecheck:tests` passed.
- The compiler comparison found zero missing or extra Base entries across all six contracts. All 243 published Config, Gate, Instrument, and Observer entries matched the legacy exports, with zero duplicate signatures.
- The full test run passed all 37 unit suites (`432/432` tests, including all 26 S1 tests) and all 9 Anvil devnet suites (`28/28` tests), with zero skips.
- The packed consumer passed `publint --strict`, `attw --profile node16`, and clean ESM, CJS, NodeNext, and browser checks on Node 22.12.0 and 24.21.0. The fixture accepted `PlacePaused` for all three event fragments and rejected unknown event names at compile time.
- All five extracted diffs passed `git apply --check --whitespace=error` against the `origin/main` tree. The rendered diagram had no clipped labels and used 16 px native SVG text at a 720 px reading width and at full size. At a 342 px reading width the labels measured 15.2 px.

## Discussion record

Times are in `Asia/Shanghai` (`UTC+08:00`).

| Time                   | Record                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 2026-12-06 19:58       | **Requirement & scope assignment (`#1`).** Scoped **S1** as an atomic single-concern Draft PR targeting `main` in `SynFutures/ts-sdk`: set Base (`8453`) `pearlSpacing: 5` (`5/5/50`) and export `wethAddress` on `PerpInfo` (preserving Monad `143`/`10143` `1/1/50`), sync `src/abis/legacy/*` with `v3-contracts` `origin/base-main` and `src/abis/latest/*` with `OneClickRouter` + missing forwarder/event/error entries without bumping `@synfutures/v3-contracts@^0.0.2`, and decode `UpdateFundingIndex` halves via signed `asInt128()`.                                                                               |
| 2026-12-06 20:05–20:14 | **First-hand contract & RPC verification.** Verified live `Gate.weth()` via RPC across Base (`8453`), Monad Mainnet (`143`), and Monad Testnet (`10143`). Compiled `v3-contracts` `origin/base-main` (`d8cb92db6`) and compared against `origin/main` (`5bd3b4f35`), confirming `Instrument` ABIs merge external linked library events/errors (`LibEvent`, `Oyster`, `Liquidity`, `Broker`, `LibErc20`, `InstrumentProxy`) and identifying exact Blast-only vs Base/Monad diffs.                                                                                                                                               |
| 2026-12-06 20:18–20:32 | **Implementation, preflight gates, and Draft PR #66.** Implemented surgical ABI sync, `PerpInfo` updates, signed `UpdateFundingIndex` + new event/error formatters, unit tests (`baseSpacingAbisAndParser.test.ts`), and changeset; verified `oxlint`, `tsc`, `37/37` unit + `9/9` Anvil devnet suites, `verify-consumer.mjs`, and S1–S7 preflight gates; committed `5e9c8552f7fdcdb8d7a588d2b1f1f9c90995ed1b` and opened Draft [PR #66](https://github.com/SynFutures/ts-sdk/pull/66).                                                                                                                                        |
| 2026-12-06 20:45–21:12 | **Cross-AI Tier 1 Round 1 (`gpt-6.2-sol` `xhigh` + `dot-pr-review`).** Addressed `[P1]` / `P2` / `P3` patch-release compatibility (`PerpInfo.wethAddress?` + `ResolvedPerpInfo`, exact compiled `BASE_*_ABI` exports alongside zero-drop `LEGACY_*_ABI` union preserving `1.0.1` entries including `setLeverage(uint8)` and `Initialized(uint8)`) and `[P2]` event-only `*_INSTRUMENT_EVENTS_ABI` fragments for `viem@2.58.7` `PlacePaused` topic encoding plus `Gate` `InvalidForwarderContext` parser coverage ([#pullrequestreview-6210722957](https://github.com/SynFutures/ts-sdk/pull/66#pullrequestreview-6210722957)). |

## Lessons learned from cross-AI reviews

- **`gpt-6.2-sol` [P1] and `dot-pr-review` P2.** Patch compatibility covers TypeScript object shapes and public ABI entries. The resolved metadata type gives chain lookups a required address while preserving old literals. The legacy ABI union retains all published entries, and tests pin both baselines and encode both leverage and LP authorization overloads. [Tier 1 finding](https://github.com/SynFutures/ts-sdk/pull/66#discussion_r4816837891), [Watcher review](https://github.com/SynFutures/ts-sdk/pull/66#pullrequestreview-6210650214)
- **`gpt-6.2-sol` [P2].** When an event and an error share a name, test viem's topic encoder with the exported ABI shape. The event-only fragments retain literal event types. Tests exercise topic encoding, full ABI log decoding, and parser output, while the packed consumer checks that unknown event names fail type checking. [Tier 1 finding](https://github.com/SynFutures/ts-sdk/pull/66#discussion_r4816837893)
- **`dot-pr-review` P3.** Compiler output and checked-in SDK artifacts at the same revision can describe different surfaces. Pin the compiler and the historical export independently. The Gate and Instrument compiler artifacts explain the Base omission of `Initialized(uint8)`, and the 1.0.1 export explains its presence in the legacy union. [Watcher review](https://github.com/SynFutures/ts-sdk/pull/66#pullrequestreview-6210650214), [Tracker follow-up](https://github.com/SynFutures/ts-sdk/pull/66#pullrequestreview-6210657035)
