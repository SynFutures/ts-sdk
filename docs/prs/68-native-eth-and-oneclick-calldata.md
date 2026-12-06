# PR #68 — Gate native token normalization, `referralCode` / `limitStabilityFeeRatio` bit-packing, and `OneClickRouter` calldata

- Repository: `SynFutures/ts-sdk`
- PR URL: [PR #68](https://github.com/SynFutures/ts-sdk/pull/68)
- Branch: `fix/native-eth-and-oneclick-calldata`
- Base: `main` (`798c6c8a3c9836769a7a053cab97806ace0172c3`)
- Code commit SHA: `a374a66484e8ce574f3808314cd35c7215e85255`
- Examined on: `2026-12-06` (`Asia/Shanghai`)

## Summary and design reasoning

### Verified implementation facts

1. **Gate native token sentinel (`v3-contracts` `LibConst.sol:14`, `Gate.sol:248-328`)**:
    - `Gate._pullFund` and `Gate._executeWithdraw` check `token == LibConst.NATIVE_TOKEN_ADDRESS` (`0x1d6B1d2AD091bec4aAe6A131C92008701531FdaF`), not `address(0)` (`zeroAddress`) or `0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE` (`ethAddress`).
    - On `main`, `encodeDepositTransaction` and `encodeWithdrawTransaction` packed the caller's raw `param.tokenAddress` directly into `encodeDepositParam` / `encodeWithdrawParam`, and `param.tokenAddress.toLowerCase() === ethAddress` was always `false` because `viem`'s `ethAddress` constant is mixed-case checksummed.
    - `OneClickRouter.execute` (`OneClickRouter.sol:58-79`) is `nonpayable` and forwards `target.call(abi.encodePacked(calldataList[i], user))` with zero ETH value, while `Gate.depositFor` (`Gate.sol:115-118`) enforces `onlyHandler` + `_requireForwarderContext(trader)` and `_pullFund` reverts with `InvalidMsgValue()` when `msg.value != quantity`. Delegated native `depositFor` is therefore unsupported on-chain, whereas delegated native `withdrawFor` succeeds with `value = 0n` because `Gate` unwraps `weth` internally and sends native token to `payable(trader)`.
2. **Delegated router & `CrossLimitOrder` execution (`OneClickRouter.sol:58`, `Instrument.sol:150`)**:
    - `Instrument.multicall` reverts with `NotAllowedViaHandler()` whenever `msg.sender == handler` (`OneClickRouter`), while `*For` methods revert with `NotHandler()` unless `msg.sender == handler`. Encoding delegated `[tradeFor, placeFor]` via `Instrument.multicall` (`calldata/instrument.ts:361` on `main`) is guaranteed to revert for every caller.
    - `OneClickRouter.execute(user, contractList, calldataList)` executes multiple target calls atomically with ERC-2771 `user` suffixes without requiring a Gelato `subAccountAddress`.
3. **Packed `page0` bit layout (`IInstrument.sol`, `LibCalldata.sol`, `go-backend` `trader_order_ctl.go:1827-1834`)**:
    - Base `TradeParam` `page0` packs `uint16 limitStabilityFeeRatio` into `bits 88..103` (`<< 88n`, default `0`).
    - `TradeParam`, `PlaceParam`, `AdjustParam`, `AddParam`, and `BatchPlaceParam` pack an optional 8-byte `referralCode` (`uint8` platform byte, `uint8` wallet byte, and 6 UTF-8 channel bytes) big-endian into `bits 192..255` (`<< 192n`). Shifting exact bytes via `bigint` avoids the odd-nibble truncation bug when byte `0` or byte `1` is `0x00` (where bare `toHex(0n)` yields `'0x0'`).

### Alternatives considered and decisions

- **Router route discrimination (`routerType?: 'oneClick' | 'gelato'`)**: Kept `route: 'router'` defaulting to `'oneClick'` (`{ route: 'router', traderAddress, routerAddress }`) because SynFutures V3 and Monad deployments use `OneClickRouter` (`subAccountAddress` does not exist in `OneClickRouter.execute`), while preserving legacy `GelatoRelayRouter` (`batch` / `batchMulticall`) as an explicit opt-in via `{ route: 'router', routerType: 'gelato', traderAddress, routerAddress, subAccountAddress }`. Passing `subAccountAddress` without `routerType: 'gelato'` is rejected at both compile time and runtime so callers cannot accidentally mis-encode a Gelato call as `OneClickRouter.execute`.
- **ABI boundary isolation**: Defined the minimal `ONE_CLICK_ROUTER_EXECUTE_ABI` inside `packages/perpv3-ts/src/frontend/calldata/shared.ts` (and re-exported from `calldata/types.ts` -> `frontend` -> root) so PR `#68` (`S2`) stays 100% file-disjoint from PR `#66` (`S1` under `src/abis/**`) and `S3`/`S4` (`src/types/*`, `src/actions/*`, `src/math.ts`).

## Calldata normalization and routing flow

```mermaid
%%{init: {"htmlLabels": false, "flowchart": {"htmlLabels": false, "nodeSpacing": 18, "rankSpacing": 28}}}%%
flowchart LR
    classDef chgNode fill:#fef3c7,stroke:#d97706,color:#0f172a,stroke-width:1.5px,font-size:11px
    classDef newNode fill:#dcfce7,stroke:#16a34a,color:#0f172a,stroke-width:1.5px,font-size:11px
    classDef errNode fill:#fee2e2,stroke:#dc2626,color:#0f172a,stroke-width:1.5px,font-size:11px
    classDef retNode fill:#dbeafe,stroke:#1d4ed8,color:#0f172a,stroke-width:1.5px,font-size:11px

    INP["Caller Params\nnative alias / ERC20\nreferral + fee bits"]:::chgNode
    NRM["Normalize & Pack\n0x1d6B... sentinel\nreject native depFor"]:::errNode
    RTR["OneClickRouter.execute\n[target], [*For data]\ngelato opt-in kept"]:::newNode
    CHAIN["Gate / Instrument\ndirect msg.value\nor ERC-2771 suffix"]:::retNode

    INP -->|"validate"| NRM
    NRM -->|"route: router"| RTR
    RTR -->|"value: 0n"| CHAIN

    linkStyle default font-size:11px
```

## Implemented changes

All diffs below are taken from commit `a374a66484e8ce574f3808314cd35c7215e85255` against `main` (`798c6c8a3c9836769a7a053cab97806ace0172c3`).

### 1. Native token sentinel, `ONE_CLICK_ROUTER_EXECUTE_ABI`, and router helpers (`packages/perpv3-ts/src/frontend/calldata/shared.ts`)

Adds `GATE_NATIVE_TOKEN_ADDRESS`, `ONE_CLICK_ROUTER_EXECUTE_ABI`, case-insensitive `normalizeGateTokenAddress`, strict `routerType` validation in `isDelegated`, and `encodeRouterSingleCall` / `encodeRouterMulticall`:

```diff
diff --git a/packages/perpv3-ts/src/frontend/calldata/shared.ts b/packages/perpv3-ts/src/frontend/calldata/shared.ts
index 7a4cd83..6f38246 100644
--- a/packages/perpv3-ts/src/frontend/calldata/shared.ts
+++ b/packages/perpv3-ts/src/frontend/calldata/shared.ts
@@ -1,6 +1,46 @@
-import type { TransactionRoute } from './types';
-import type { Address } from 'viem';
+import { encodeFunctionData, ethAddress, isAddress, zeroAddress, type Address, type Hex } from 'viem';
+import { CURRENT_GELATO_RELAY_ROUTER_ABI } from '../../abis';
 import { Errors, ErrorCode } from '../../types';
+import type { RouterRoute, TransactionParam, TransactionRoute } from './types';
+
+export const GATE_NATIVE_TOKEN_ADDRESS = '0x1d6B1d2AD091bec4aAe6A131C92008701531FdaF' as const;
+
+export const ONE_CLICK_ROUTER_EXECUTE_ABI = [
+    {
+        type: 'function',
+        name: 'execute',
+        stateMutability: 'nonpayable',
+        inputs: [
+            { name: 'user', type: 'address' },
+            { name: 'contractList', type: 'address[]' },
+            { name: 'calldataList', type: 'bytes[]' },
+        ],
+        outputs: [],
+    },
+] as const;
+
+const NATIVE_TOKEN_ALIASES = new Set<string>([
+    zeroAddress.toLowerCase(),
+    ethAddress.toLowerCase(),
+    GATE_NATIVE_TOKEN_ADDRESS.toLowerCase(),
+]);
+
+export function isGateNativeToken(tokenAddress: string): boolean {
+    return typeof tokenAddress === 'string' && NATIVE_TOKEN_ALIASES.has(tokenAddress.toLowerCase());
+}
+
+export function normalizeGateTokenAddress(tokenAddress: Address): {
+    tokenAddress: Address;
+    isNativeToken: boolean;
+} {
+    if (typeof tokenAddress !== 'string' || !isAddress(tokenAddress, { strict: false })) {
+        throw Errors.encoding('Invalid packed address');
+    }
+    if (isGateNativeToken(tokenAddress)) {
+        return { tokenAddress: GATE_NATIVE_TOKEN_ADDRESS, isNativeToken: true };
+    }
+    return { tokenAddress, isNativeToken: false };
+}

 export const requireAddress = (value: Address | undefined, label: string): Address => {
     if (!value) {
@@ -13,8 +53,14 @@ export function isDelegated(route?: TransactionRoute): route is Extract<Transact
     if (!route) return false;
     if (route.route === 'router') {
         requireAddress(route.routerAddress, 'routerAddress');
-        requireAddress(route.subAccountAddress, 'subAccountAddress');
-    } else if (route.routerAddress || route.subAccountAddress) {
+        if (route.routerType === 'gelato') {
+            requireAddress(route.subAccountAddress, 'subAccountAddress');
+        } else if (route.routerType !== undefined && route.routerType !== 'oneClick') {
+            throw Errors.encoding('Unknown router type');
+        } else if (route.subAccountAddress) {
+            throw Errors.encoding('subAccountAddress requires routerType "gelato"');
+        }
+    } else if (route.routerAddress || route.subAccountAddress || route.routerType) {
         throw Errors.encoding('Router addresses require the router route');
     }
     if (route.route === 'for' || route.route === 'router') {
@@ -25,3 +71,55 @@ export function isDelegated(route?: TransactionRoute): route is Extract<Transact
     if (route.route !== 'direct') throw Errors.encoding('Unknown transaction route');
     return false;
 }
+
+export function encodeRouterSingleCall(route: RouterRoute, target: Address, calldata: Hex): TransactionParam {
+    if (route.routerType === 'gelato') {
+        return {
+            to: route.routerAddress,
+            data: encodeFunctionData({
+                abi: CURRENT_GELATO_RELAY_ROUTER_ABI,
+                functionName: 'batch',
+                args: [route.subAccountAddress, route.traderAddress, target, calldata, false],
+            }),
+            value: 0n,
+        };
+    }
+
+    return {
+        to: route.routerAddress,
+        data: encodeFunctionData({
+            abi: ONE_CLICK_ROUTER_EXECUTE_ABI,
+            functionName: 'execute',
+            args: [route.traderAddress, [target], [calldata]],
+        }),
+        value: 0n,
+    };
+}
+
+export function encodeRouterMulticall(
+    route: RouterRoute,
+    targets: readonly Address[],
+    callDatas: readonly Hex[]
+): TransactionParam {
+    if (route.routerType === 'gelato') {
+        return {
+            to: route.routerAddress,
+            data: encodeFunctionData({
+                abi: CURRENT_GELATO_RELAY_ROUTER_ABI,
+                functionName: 'batchMulticall',
+                args: [route.subAccountAddress, route.traderAddress, targets, callDatas, false],
+            }),
+            value: 0n,
+        };
+    }
+
+    return {
+        to: route.routerAddress,
+        data: encodeFunctionData({
+            abi: ONE_CLICK_ROUTER_EXECUTE_ABI,
+            functionName: 'execute',
+            args: [route.traderAddress, targets, callDatas],
+        }),
+        value: 0n,
+    };
+}
```

### 2. Gate deposit/withdraw normalization and nonpayable `depositFor` rejection (`packages/perpv3-ts/src/frontend/calldata/account.ts`)

Normalizes native aliases to `0x1d6B1d2AD091bec4aAe6A131C92008701531FdaF` before packing `deposit` / `withdraw`, sets `value = param.amount` strictly on direct native deposits (`0n` otherwise), and rejects delegated native `depositFor`:

```diff
diff --git a/packages/perpv3-ts/src/frontend/calldata/account.ts b/packages/perpv3-ts/src/frontend/calldata/account.ts
index cb5a3d5..7fcd5a7 100644
--- a/packages/perpv3-ts/src/frontend/calldata/account.ts
+++ b/packages/perpv3-ts/src/frontend/calldata/account.ts
@@ -1,26 +1,35 @@
-import { encodeFunctionData, ethAddress, zeroAddress } from 'viem';
+import { encodeFunctionData } from 'viem';
 import type { ContractDeployment } from '../../abis';
-import { getABI, CURRENT_GATE_ABI, CURRENT_GELATO_RELAY_ROUTER_ABI } from '../../abis';
+import { getABI, CURRENT_GATE_ABI } from '../../abis';
+import { Errors } from '../../types';
 import { encodeDepositParam, encodeWithdrawParam } from '../../utils/encode';
-import { isDelegated } from './shared';
+import {
+    GATE_NATIVE_TOKEN_ADDRESS,
+    encodeRouterSingleCall,
+    isDelegated,
+    isGateNativeToken,
+    normalizeGateTokenAddress,
+} from './shared';
 import type { TransactionRoute, DepositEncodingParam, TransactionParam, WithdrawEncodingParam } from './types';

+export { GATE_NATIVE_TOKEN_ADDRESS, isGateNativeToken, normalizeGateTokenAddress };
+
 export function encodeDepositTransaction(
     param: DepositEncodingParam,
     gate: ContractDeployment,
     options?: TransactionRoute
 ): TransactionParam {
     const gateAddr = gate.address;
-    const subAccountAddress = options?.subAccountAddress;
-    const routerAddress = options?.routerAddress;
-
-    const depositArg = encodeDepositParam(param.tokenAddress, param.amount);
-    const isNativeToken =
-        param.tokenAddress.toLowerCase() === ethAddress || param.tokenAddress.toLowerCase() === zeroAddress;
-    const value = isNativeToken ? param.amount : 0n;
+    const { tokenAddress, isNativeToken } = normalizeGateTokenAddress(param.tokenAddress);
+    const depositArg = encodeDepositParam(tokenAddress, param.amount);

     if (isDelegated(options)) {
         if (gate.version === 'legacy') throw new Error('Legacy Gate does not support delegated transfers');
+        if (isNativeToken) {
+            throw Errors.encoding(
+                'Delegated native token deposits are not supported; OneClickRouter.execute is nonpayable'
+            );
+        }
         const traderAddress = options.traderAddress;
         const depositForCalldata = encodeFunctionData({
             abi: CURRENT_GATE_ABI,
@@ -28,24 +37,14 @@ export function encodeDepositTransaction(
             args: [traderAddress, depositArg],
         });

-        if (subAccountAddress && routerAddress) {
-            const batchData = encodeFunctionData({
-                abi: CURRENT_GELATO_RELAY_ROUTER_ABI,
-                functionName: 'batch',
-                args: [subAccountAddress, traderAddress, gateAddr, depositForCalldata, false],
-            });
-
-            return {
-                to: routerAddress,
-                data: batchData,
-                value,
-            };
+        if (options.route === 'router') {
+            return encodeRouterSingleCall(options, gateAddr, depositForCalldata);
         }

         return {
             to: gateAddr,
             data: depositForCalldata,
-            value,
+            value: 0n,
         };
     }

@@ -58,7 +57,7 @@ export function encodeDepositTransaction(
     return {
         to: gateAddr,
         data: calldata,
-        value,
+        value: isNativeToken ? param.amount : 0n,
     };
 }

@@ -68,10 +67,8 @@ export function encodeWithdrawTransaction(
     options?: TransactionRoute
 ): TransactionParam {
     const gateAddr = gate.address;
-    const subAccountAddress = options?.subAccountAddress;
-    const routerAddress = options?.routerAddress;
-
-    const withdrawArg = encodeWithdrawParam(param.tokenAddress, param.amount);
+    const { tokenAddress } = normalizeGateTokenAddress(param.tokenAddress);
+    const withdrawArg = encodeWithdrawParam(tokenAddress, param.amount);

     if (isDelegated(options)) {
         if (gate.version === 'legacy') throw new Error('Legacy Gate does not support delegated transfers');
@@ -82,18 +79,8 @@ export function encodeWithdrawTransaction(
             args: [traderAddress, withdrawArg],
         });

-        if (subAccountAddress && routerAddress) {
-            const batchData = encodeFunctionData({
-                abi: CURRENT_GELATO_RELAY_ROUTER_ABI,
-                functionName: 'batch',
-                args: [subAccountAddress, traderAddress, gateAddr, withdrawForCalldata, false],
-            });
-
-            return {
-                to: routerAddress,
-                data: batchData,
-                value: 0n,
-            };
+        if (options.route === 'router') {
+            return encodeRouterSingleCall(options, gateAddr, withdrawForCalldata);
         }

         return {
```

### 3. Delegated `Instrument` routing and `CrossLimitOrder` multicall guard (`packages/perpv3-ts/src/frontend/calldata/instrument.ts`)

Threads `referralCode` and `limitStabilityFeeRatio` into `encode*Param`, routes `route: 'router'` through `OneClickRouter.execute` by default, and blocks `route: 'for'` on `encodeCrossLimitOrderTransaction` so delegated `[tradeFor, placeFor]` never calls `Instrument.multicall`:

```diff
diff --git a/packages/perpv3-ts/src/frontend/calldata/instrument.ts b/packages/perpv3-ts/src/frontend/calldata/instrument.ts
index 671aa82..6ebb3b0 100644
--- a/packages/perpv3-ts/src/frontend/calldata/instrument.ts
+++ b/packages/perpv3-ts/src/frontend/calldata/instrument.ts
@@ -56,37 +50,21 @@ function encodeInstrumentMulticall(instrumentAddress: Address, callDatas: readon
 }

 function encodeRouterBatchTransaction(
-    routerAddress: Address,
-    subAccountAddress: Address,
-    traderAddress: Address,
+    route: RouterRoute,
     instrumentAddresses: readonly Address[],
     callDatas: readonly Hex[]
 ): TransactionParam {
-    return toTransactionParam(
-        routerAddress,
-        encodeFunctionData({
-            abi: CURRENT_GELATO_RELAY_ROUTER_ABI,
-            functionName: 'batchMulticall',
-            args: [subAccountAddress, traderAddress, instrumentAddresses, callDatas, false],
-        })
-    );
+    return encodeRouterMulticall(route, instrumentAddresses, callDatas);
 }

-/** Sends a `*For` instrument call directly, or through the router when a sub-account and router are configured. */
+/** Sends a `*For` instrument call directly, or through the configured router (`OneClickRouter` by default). */
 function encodeForCallTransaction(
     instrumentAddress: Address,
-    traderAddress: Address,
     calldata: Hex,
-    { subAccountAddress, routerAddress }: TransactionRoute
+    route: Extract<TransactionRoute, { route: 'for' | 'router' }>
 ): TransactionParam {
-    if (subAccountAddress && routerAddress) {
-        return encodeRouterBatchTransaction(
-            routerAddress,
-            subAccountAddress,
-            traderAddress,
-            [instrumentAddress],
-            [calldata]
-        );
+    if (route.route === 'router') {
+        return encodeRouterBatchTransaction(route, [instrumentAddress], [calldata]);
     }

     return toTransactionParam(instrumentAddress, calldata);
@@ -313,7 +285,6 @@ export function encodeCrossLimitOrderTransaction(
     param: CrossLimitOrderEncodingParam,
     options?: TransactionRoute
 ): TransactionParam {
-    const { subAccountAddress, routerAddress } = options || {};
     const sideSign = param.side === Side.LONG ? 1n : -1n;
     const signedTradeSize = param.tradeSize * sideSign;
     const signedOrderSize = param.orderSize * sideSign;
@@ -324,6 +295,8 @@ export function encodeCrossLimitOrderTransaction(
         amount: param.tradeMargin,
         limitTick: param.tradeLimitTick,
         deadline,
+        limitStabilityFeeRatio: param.limitStabilityFeeRatio,
+        referralCode: param.referralCode,
     });
     const placeArgs = encodePlaceParam({
         expiry: param.expiry,
@@ -331,9 +304,17 @@ export function encodeCrossLimitOrderTransaction(
         size: signedOrderSize,
         amount: param.orderMargin,
         deadline,
+        referralCode: param.referralCode,
     });

     if (isDelegated(options)) {
+        if (options.route !== 'router') {
+            throw Errors.validation(
+                'Router route required for delegated cross limit orders; Instrument.multicall rejects handler calls',
+                ErrorCode.INVALID_PARAM,
+                { traderAddress: options.traderAddress }
+            );
+        }
         const traderAddress = options.traderAddress;
         const callDatas = [
             encodeFunctionData({
@@ -348,17 +329,7 @@ export function encodeCrossLimitOrderTransaction(
             }),
         ];

-        if (subAccountAddress && routerAddress) {
-            return encodeRouterBatchTransaction(
-                routerAddress,
-                subAccountAddress,
-                traderAddress,
-                [param.instrument.address, param.instrument.address],
-                callDatas
-            );
-        }
-
-        return encodeInstrumentMulticall(param.instrument.address, callDatas);
+        return encodeRouterBatchTransaction(options, [param.instrument.address, param.instrument.address], callDatas);
     }

     return encodeInstrumentMulticall(param.instrument.address, [
```

### 4. `referralCode` and Base `limitStabilityFeeRatio` bit-packing (`packages/perpv3-ts/src/utils/encode.ts`)

Packs `uint16 limitStabilityFeeRatio` into `bits 88..103` of `TradeParam` `page0` and optional 8-byte `referralCode` into `bits 192..255` across `encodeTradeParam`, `encodePlaceParam`, `encodeAdjustParam`, `encodeAddParam`, and `encodeBatchPlaceParam`:

```diff
diff --git a/packages/perpv3-ts/src/utils/encode.ts b/packages/perpv3-ts/src/utils/encode.ts
index f02f7f2..fdabc7d 100644
--- a/packages/perpv3-ts/src/utils/encode.ts
+++ b/packages/perpv3-ts/src/utils/encode.ts
@@ -177,16 +203,43 @@ const pad32 = (value: bigint | string): Hex => {
     return padHex(hex, { size: 32 });
 };

-function encodeParamForTradeAndPlace(tradeParam: TradeParam): readonly [Hex, Hex] {
+function encodeReferralBits(referralCode?: string): bigint {
+    if (referralCode === undefined || referralCode === '') {
+        return 0n;
+    }
+    if (typeof referralCode !== 'string' || referralCode.length !== 8) {
+        throw Errors.encoding('referralCode length must be 8', { referralCode });
+    }
+    const platform = referralCode.charCodeAt(0);
+    const wallet = referralCode.charCodeAt(1);
+    if (platform > 0xff || wallet > 0xff) {
+        throw Errors.encoding('referralCode prefix bytes must be uint8', { referralCode });
+    }
+    const channelBytes = stringToBytes(referralCode.slice(2));
+    if (channelBytes.length !== 6) {
+        throw Errors.encoding('referralCode channel must encode to 6 UTF-8 bytes', { referralCode });
+    }
+    let packed = (BigInt(platform) << 56n) | (BigInt(wallet) << 48n);
+    for (let i = 0; i < 6; i++) {
+        packed |= BigInt(channelBytes[i]) << BigInt((5 - i) * 8);
+    }
+    return packed << 192n;
+}
+
+function encodeParamForTradeAndPlace(tradeParam: EncodeTradeParam): readonly [Hex, Hex] {
     validateTiming(tradeParam);
     assertIntegerRange(tradeParam.size, 128, true, 'size');
     assertIntegerRange(tradeParam.limitTick, 24, true, 'limitTick');
+    const limitStabilityFeeRatio = tradeParam.limitStabilityFeeRatio ?? 0;
+    assertIntegerRange(limitStabilityFeeRatio, 16, false, 'limitStabilityFeeRatio');
+    const referralBits = encodeReferralBits(tradeParam.referralCode);
     const usize = BigInt(asUint128(tradeParam.size));
     const uAmount = BigInt(asUint128(tradeParam.amount));
     const uTick = asUint24(tradeParam.limitTick);

     const combinedTick = (BigInt(uTick) << 32n) + BigInt(tradeParam.expiry);
-    const combinedDeadline = (BigInt(tradeParam.deadline) << 56n) + combinedTick;
+    const combinedDeadline =
+        referralBits + (BigInt(limitStabilityFeeRatio) << 88n) + (BigInt(tradeParam.deadline) << 56n) + combinedTick;
     const combinedSize = (usize << 128n) + uAmount;

     const page0 = pad32(combinedDeadline);
```

## Validation (`a374a66484e8ce574f3808314cd35c7215e85255`)

- `pnpm format:check` & `pnpm lint` (`oxlint --type-aware --deny-warnings .`): passed (`0` warnings, `0` errors across `300` files)
- `tsc --noEmit`, `typecheck:tests`, `typecheck:public`, `typecheck:examples`, `typecheck:docs`: passed
- `pnpm --filter @synfutures/perpv3-ts test`: `37/37` unit test suites (`437/437` tests) + `9/9` Anvil devnet suites (`28/28` tests) passed
- `node packages/perpv3-ts/scripts/verify-consumer.mjs`: passed (`publint --strict`, `attw --profile node16`, 11 ESM/CJS entries, NodeNext types, browser bundle)
- `run-anti-slop-gates.mjs --changed-only --archive`: `0` newly introduced errors (`S1`, `S4`, `S5`, `S7` passed)

## Discussion log (`Asia/Shanghai`, `UTC+08:00`)

### `2026-12-06 19:58` — Assignment & scope boundaries

- **Requirement (`@coordinator` board `#1`)**: Implement atomic Draft PR **S2** (`fix/native-eth-and-oneclick-calldata` -> `main`) owning `src/frontend/calldata/*`, `src/utils/encode.ts`, and `.changeset/s2-*.md` (strictly disjoint from `S1` `src/info.ts`, `src/abis/**`, `src/parsers/instrument.ts` and `S3`/`S4` `src/types/*`, `src/actions/*`, `src/math.ts`):
    1. Export `GATE_NATIVE_TOKEN_ADDRESS = '0x1d6B1d2AD091bec4aAe6A131C92008701531FdaF'`, normalize `zeroAddress` / `0xEeee...` / `0x1d6B...` before packing `Gate.deposit` and `Gate.withdraw`, set `value = param.amount` strictly on direct native deposits (`0n` otherwise), and reject delegated `depositFor` when `isNativeToken` is true.
    2. Support `OneClickRouter.execute(user, contractList, calldataList)` by default for delegated `account.ts` and `instrument.ts` (including `encodeCrossLimitOrderTransaction` `[tradeFor, placeFor]` so Monad never hits `Instrument.multicall`'s `NotAllowedViaHandler()`), keeping legacy `GelatoRelayRouter` opt-in (`routerType: 'gelato'`).
    3. Add optional `referralCode` and optional Base `limitStabilityFeeRatio` (default `0`) in `encode.ts` and `calldata/instrument.ts`.

### `2026-12-06 20:52–21:19` — First-hand verification, implementation, and Draft PR `#68`

- **Verified implementation facts**:
    - Confirmed `Gate.sol:248-328` compares `token == LibConst.NATIVE_TOKEN_ADDRESS` (`0x1d6B1d2AD091bec4aAe6A131C92008701531FdaF`), `OneClickRouter.sol:58` `execute` is `nonpayable`, and `Instrument.sol:150` `multicall` reverts `NotAllowedViaHandler()` when `msg.sender == handler`.
    - Confirmed `go-backend` (`trader_order_ctl.go:1833-1834`) and `oyster-sdk` (`util.ts:147-159`) pack 8-byte `referralCode` big-endian into `bits 192..255` and Base `LibCalldata.sol:195` packs `uint16 limitStabilityFeeRatio` into `bits 88..103`.
    - Confirmed `packages/perpv3-ts/typecheck/consumer.ts` compares `encodeDepositParam(...)` against `contractCallEncoder.encodeDeposit({ tokenAddress: zeroAddress, amount: 1n }, ...)`; updated `consumer.ts` to assert `encodeDepositParam(GATE_NATIVE_TOKEN_ADDRESS, 1n)` and `value === 1n`.
- **Implemented (`a374a66484e8ce574f3808314cd35c7215e85255`)**:
    - Implemented `shared.ts`, `types.ts`, `account.ts`, `instrument.ts`, `encode.ts`, `consumer.ts`, `calldata.test.ts`, `nativeEthAndOneClickCalldata.test.ts` (`60` calldata/encoding tests across the two suites), and `.changeset/s2-native-eth-and-oneclick-calldata.md`.
    - Passed full local unit + Anvil devnet test suites, `verify-consumer.mjs`, and anti-slop preflight, then opened Draft [PR #68](https://github.com/SynFutures/ts-sdk/pull/68).
