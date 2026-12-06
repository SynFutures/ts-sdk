# PR #68 — Gate native ETH and OneClickRouter calldata

[SynFutures/ts-sdk PR #68](https://github.com/SynFutures/ts-sdk/pull/68) targets `main` from `fix/native-eth-and-oneclick-calldata`. Tier 1 Round 2 is recorded on top of `4b16334af3c723a6297145bc6558879b3cb11bd2` against `origin/main` (`798c6c8a3c9836769a7a053cab97806ace0172c3`).

## Behavior

- **Router selection and 1.0.1 narrowing compatibility.** `route: 'router'` (`GelatoRouterRoute`, `subAccountAddress: Address`) remains dedicated to the 1.0.1 Gelato relay router (`batch` and `batchMulticall`) so existing TypeScript callers narrowing `if (route.route === 'router')` continue to get `route.subAccountAddress: Address`. `route: 'oneClick'` (`OneClickRouterRoute`, `subAccountAddress?: never`) encodes `OneClickRouter.execute`. Explicit `routerType` values (`'gelato'` vs `'oneClick'`) must match the route discriminant, and invalid combinations are rejected in TypeScript and at runtime.
- **Cross-limit orders.** `route: 'oneClick'` forwards separate `tradeFor` and `placeFor` calls with ERC-2771 trader suffixes because `OneClickRouter`'s `Instrument` reverts with `NotAllowedViaHandler()` when the handler forwards an inner multicall. `route: 'router'` forwards `[tradeFor, placeFor]` via `GelatoRelayRouter.batchMulticall`, and `route: 'for'` returns the inner `Instrument.multicall` expected by external Gelato wrappers using the relay contracts from `@synfutures/v3-contracts@0.0.2`.
- **Native ETH.** The encoder packs the Gate sentinel `0x1d6B1d2AD091bec4aAe6A131C92008701531FdaF` for native token aliases. The parser recognizes the sentinel and a configured native token address without asking for token metadata. Direct deposits set `value` to the deposit amount. OneClick's nonpayable `execute` can forward native `withdrawFor` with zero value because Gate unwraps WETH and sends ETH to the trader.
- **Packed parameters.** The optional Base `limitStabilityFeeRatio` goes in bits 88–103 of the first trade word. `referralCode` goes in bits 192–255 as two one-byte prefix fields followed by six UTF-8 bytes. `ABé1234` packs as `0x4142c3a931323334`, matching the eight bytes read by `go-backend`.
- **Wave 1 scope.** PR #68 owns the calldata and encoding changes, the local Gate native-token predicate, and their tests and release note (note `limitStabilityFeeRatio?: number` on `MarketOrderEncodingParam` and `CrossLimitOrderEncodingParam` + forwarding in `calldata/instrument.ts` is intentionally aligned line-for-line with sibling PR #67 `S3`). PR #66 owns the Gate error parsers and Instrument ABIs. The devnet fixture uses local ABI fragments and the package still depends on `@synfutures/v3-contracts@^0.0.2`.

## Calldata normalization and routing

```mermaid
%%{init: {"htmlLabels": false, "flowchart": {"htmlLabels": false, "nodeSpacing": 18, "rankSpacing": 24}, "themeCSS": ".edgeLabel rect { opacity: 1; fill: #f1f5f9; } .edgeLabel text { fill: #0f172a; }"}}%%
flowchart LR
    classDef step fill:#dbeafe,stroke:#1d4ed8,color:#0f172a,stroke-width:1.5px,font-size:11px
    SDK["SDK encoder\nPack parameters"]:::step
    ROUTER["route: router (Gelato)\nroute: oneClick (1CT)"]:::step
    TARGET["Gate /\nInstrument"]:::step

    SDK -->|"Direct or router"| ROUTER
    ROUTER -->|"Execute / *For"| TARGET

    linkStyle default font-size:11px
```

## Implementation diffs

The following production diffs are generated against `origin/main`.

### Router options and wrappers

```diff
diff --git a/packages/perpv3-ts/src/frontend/calldata/shared.ts b/packages/perpv3-ts/src/frontend/calldata/shared.ts
index 7a4cd83..cab5bdc 100644
--- a/packages/perpv3-ts/src/frontend/calldata/shared.ts
+++ b/packages/perpv3-ts/src/frontend/calldata/shared.ts
@@ -1,5 +1,45 @@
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
@@ -10,13 +50,45 @@ export const requireAddress = (value: Address | undefined, label: string): Addre
 };

-export function isDelegated(route?: TransactionRoute): route is Extract<TransactionRoute, { route: 'for' | 'router' }> {
-    if (!route) return false;
+function validateRouterRoute(route: RouterRoute): void {
+    requireAddress(route.routerAddress, 'routerAddress');
     if (route.route === 'router') {
-        requireAddress(route.routerAddress, 'routerAddress');
+        if (route.routerType !== undefined && route.routerType !== 'gelato') {
+            throw Errors.encoding(
+                route.routerType === 'oneClick'
+                    ? 'routerType "oneClick" requires route "oneClick"'
+                    : 'Unknown router type'
+            );
+        }
         requireAddress(route.subAccountAddress, 'subAccountAddress');
-    } else if (route.routerAddress || route.subAccountAddress) {
+        return;
+    }
+    if (route.route === 'oneClick') {
+        if (route.routerType !== undefined && route.routerType !== 'oneClick') {
+            throw Errors.encoding(
+                route.routerType === 'gelato' ? 'routerType "gelato" requires route "router"' : 'Unknown router type'
+            );
+        }
+        if (route.subAccountAddress !== undefined) {
+            throw Errors.encoding('subAccountAddress is forbidden for route "oneClick"');
+        }
+        return;
+    }
+    throw Errors.encoding('Unknown transaction route');
+}
+
+export function isRouterRoute(route: TransactionRoute): route is RouterRoute {
+    return route.route === 'router' || route.route === 'oneClick';
+}
+
+export function isDelegated(
+    route?: TransactionRoute
+): route is Extract<TransactionRoute, { route: 'for' | 'router' | 'oneClick' }> {
+    if (!route) return false;
+    if (isRouterRoute(route)) {
+        validateRouterRoute(route);
+    } else if (route.routerAddress || route.subAccountAddress || route.routerType) {
         throw Errors.encoding('Router addresses require the router route');
     }
-    if (route.route === 'for' || route.route === 'router') {
+    if (route.route === 'for' || isRouterRoute(route)) {
         requireAddress(route.traderAddress, 'traderAddress');
         return true;
@@ -26,2 +98,58 @@ export function isDelegated(route?: TransactionRoute): route is Extract<Transact
     return false;
 }
+
+export function encodeRouterSingleCall(route: RouterRoute, target: Address, calldata: Hex): TransactionParam {
+    validateRouterRoute(route);
+    requireAddress(route.traderAddress, 'traderAddress');
+    if (route.route === 'router') {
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
+    validateRouterRoute(route);
+    requireAddress(route.traderAddress, 'traderAddress');
+    if (route.route === 'router') {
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
diff --git a/packages/perpv3-ts/src/frontend/calldata/types.ts b/packages/perpv3-ts/src/frontend/calldata/types.ts
index 07adc60..a859094 100644
--- a/packages/perpv3-ts/src/frontend/calldata/types.ts
+++ b/packages/perpv3-ts/src/frontend/calldata/types.ts
@@ -3,4 +3,11 @@ import type { Address, Hex } from 'viem';
 import { Side, UserSetting } from '../../types';

+export {
+    GATE_NATIVE_TOKEN_ADDRESS,
+    ONE_CLICK_ROUTER_EXECUTE_ABI,
+    isGateNativeToken,
+    normalizeGateTokenAddress,
+} from './shared';
+
 /**
  * Transaction parameters returned by all encoding methods
@@ -15,8 +22,41 @@ export interface TransactionParam {
 }

+export type RouterType = 'oneClick' | 'gelato';
+
+export type OneClickRouterRoute = {
+    route: 'oneClick';
+    routerType?: 'oneClick';
+    traderAddress: Address;
+    routerAddress: Address;
+    subAccountAddress?: never;
+};
+
+export type GelatoRouterRoute = {
+    route: 'router';
+    /** Legacy `route: 'router'` remains dedicated to Gelato for 1.0.1 narrowing compatibility. */
+    routerType?: 'gelato';
+    traderAddress: Address;
+    routerAddress: Address;
+    subAccountAddress: Address;
+};
+
+export type RouterRoute = OneClickRouterRoute | GelatoRouterRoute;
+
 export type TransactionRoute =
-    | { route: 'direct'; traderAddress?: never; routerAddress?: never; subAccountAddress?: never }
-    | { route: 'for'; traderAddress: Address; routerAddress?: never; subAccountAddress?: never }
-    | { route: 'router'; traderAddress: Address; routerAddress: Address; subAccountAddress: Address };
+    | {
+          route: 'direct';
+          routerType?: never;
+          traderAddress?: never;
+          routerAddress?: never;
+          subAccountAddress?: never;
+      }
+    | {
+          route: 'for';
+          routerType?: never;
+          traderAddress: Address;
+          routerAddress?: never;
+          subAccountAddress?: never;
+      }
+    | RouterRoute;

 export type CancelOrderEncodingOptions = TransactionRoute & { maxCancelCount?: number };
@@ -37,4 +77,6 @@ export interface MarketOrderEncodingParam extends InstrumentEncodingBaseParam {
     limitTick: number;
     userSetting: UserSetting;
+    limitStabilityFeeRatio?: number;
+    referralCode?: string;
 }

@@ -53,4 +95,5 @@ export interface LimitOrderEncodingParam extends InstrumentEncodingBaseParam {
     tick: number;
     userSetting: UserSetting;
+    referralCode?: string;
 }

@@ -80,4 +123,5 @@ export interface AdjustMarginEncodingParam extends InstrumentEncodingBaseParam {
     margin: bigint; // Margin amount to adjust, netSize: param.margin * sideSign(by transferIn)
     userSetting: UserSetting;
+    referralCode?: string;
 }

@@ -97,4 +141,5 @@ export interface BatchPlaceScaledLimitOrderEncodingParam extends InstrumentEncod
     ratios: number[]; // Size distribution ratios (must sum to 10000)
     userSetting: UserSetting;
+    referralCode?: string;
 }

@@ -119,7 +164,14 @@ export interface CrossLimitOrderEncodingParam extends InstrumentEncodingBasePara
     orderMargin: bigint; // Margin for limit order
     userSetting: UserSetting;
+    limitStabilityFeeRatio?: number;
+    referralCode?: string;
 }

 export interface CrossLimitOrderEncoder {
+    /**
+     * Use `route: 'for'` to build an inner Instrument.multicall for an external Gelato wrapper.
+     * Use `route: 'oneClick'` for OneClickRouter, whose Instrument rejects handler multicalls
+     * with `NotAllowedViaHandler()`.
+     */
     encodeCrossLimitOrder(param: CrossLimitOrderEncodingParam, options?: TransactionRoute): TransactionParam;
 }
@@ -148,4 +200,5 @@ export interface AddLiquidityEncodingParam extends InstrumentEncodingBaseParam {
     limitTicks: number; // use encodeLiquidityLimitTicks to get it from sqrtPX96 and slippage
     userSetting: UserSetting;
+    referralCode?: string;
 }

```

### Gate encoding and parsing

```diff
diff --git a/packages/perpv3-ts/src/frontend/calldata/account.ts b/packages/perpv3-ts/src/frontend/calldata/account.ts
index cb5a3d5..08c8964 100644
--- a/packages/perpv3-ts/src/frontend/calldata/account.ts
+++ b/packages/perpv3-ts/src/frontend/calldata/account.ts
@@ -1,9 +1,19 @@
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
+    isRouterRoute,
+    normalizeGateTokenAddress,
+} from './shared';
 import type { TransactionRoute, DepositEncodingParam, TransactionParam, WithdrawEncodingParam } from './types';

+export { GATE_NATIVE_TOKEN_ADDRESS, isGateNativeToken, normalizeGateTokenAddress };
+
 export function encodeDepositTransaction(
     param: DepositEncodingParam,
@@ -12,14 +22,14 @@ export function encodeDepositTransaction(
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
@@ -29,16 +39,6 @@ export function encodeDepositTransaction(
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
+        if (isRouterRoute(options)) {
+            return encodeRouterSingleCall(options, gateAddr, depositForCalldata);
         }

@@ -46,5 +46,5 @@ export function encodeDepositTransaction(
             to: gateAddr,
             data: depositForCalldata,
-            value,
+            value: 0n,
         };
     }
@@ -59,5 +59,5 @@ export function encodeDepositTransaction(
         to: gateAddr,
         data: calldata,
-        value,
+        value: isNativeToken ? param.amount : 0n,
     };
 }
@@ -69,8 +69,6 @@ export function encodeWithdrawTransaction(
 ): TransactionParam {
     const gateAddr = gate.address;
-    const subAccountAddress = options?.subAccountAddress;
-    const routerAddress = options?.routerAddress;
-
-    const withdrawArg = encodeWithdrawParam(param.tokenAddress, param.amount);
+    const { tokenAddress } = normalizeGateTokenAddress(param.tokenAddress);
+    const withdrawArg = encodeWithdrawParam(tokenAddress, param.amount);

     if (isDelegated(options)) {
@@ -83,16 +81,6 @@ export function encodeWithdrawTransaction(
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
+        if (isRouterRoute(options)) {
+            return encodeRouterSingleCall(options, gateAddr, withdrawForCalldata);
         }

diff --git a/packages/perpv3-ts/src/parsers/gate.ts b/packages/perpv3-ts/src/parsers/gate.ts
index 088a988..686e26d 100644
--- a/packages/perpv3-ts/src/parsers/gate.ts
+++ b/packages/perpv3-ts/src/parsers/gate.ts
@@ -19,6 +19,9 @@ function stringify(values: readonly unknown[]): string {

 function isNative(token: string, deps?: ParserDeps): boolean {
-    if (!deps?.nativeTokenAddress) return false;
-    return token.toLowerCase() === deps.nativeTokenAddress.toLowerCase();
+    const address = token.toLowerCase();
+    // Gate packs LibConst.NATIVE_TOKEN_ADDRESS even when the network uses another native alias.
+    return (
+        address === '0x1d6b1d2ad091bec4aae6a131c92008701531fdaf' || address === deps?.nativeTokenAddress?.toLowerCase()
+    );
 }

```

### Instrument routing

```diff
diff --git a/packages/perpv3-ts/src/frontend/calldata/instrument.ts b/packages/perpv3-ts/src/frontend/calldata/instrument.ts
index 671aa82..20b251c 100644
--- a/packages/perpv3-ts/src/frontend/calldata/instrument.ts
+++ b/packages/perpv3-ts/src/frontend/calldata/instrument.ts
@@ -1,17 +1,5 @@
 import { encodeFunctionData, type Address, type Hex } from 'viem';
-import { getABI, CURRENT_GELATO_RELAY_ROUTER_ABI, CURRENT_INSTRUMENT_ABI } from '../../abis';
-import {
-    Errors,
-    ErrorCode,
-    MAX_CANCEL_ORDER_COUNT,
-    Side,
-    type AddParam,
-    type AdjustParam,
-    type BatchPlaceParam,
-    type FillParam,
-    type PlaceParam,
-    type RemoveParam,
-    type TradeParam,
-} from '../../types';
+import { getABI, CURRENT_INSTRUMENT_ABI } from '../../abis';
+import { Errors, ErrorCode, MAX_CANCEL_ORDER_COUNT, Side, type FillParam, type RemoveParam } from '../../types';
 import {
     encodeAddParam,
@@ -23,7 +11,13 @@ import {
     encodeRemoveParam,
     encodeTradeParam,
+    type EncodeAddParam,
+    type EncodeAdjustParam,
+    type EncodeBatchPlaceParam,
+    type EncodePlaceParam,
+    type EncodeTradeParam,
 } from '../../utils/encode';
-import { isDelegated } from './shared';
+import { encodeRouterMulticall, isDelegated, isRouterRoute } from './shared';
 import type {
+    RouterRoute,
     TransactionRoute,
     AddLiquidityEncodingParam,
@@ -57,35 +51,19 @@ function encodeInstrumentMulticall(instrumentAddress: Address, callDatas: readon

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
+/** Encodes a `*For` instrument call, with a router wrapper when requested. */
 function encodeForCallTransaction(
     instrumentAddress: Address,
-    traderAddress: Address,
     calldata: Hex,
-    { subAccountAddress, routerAddress }: TransactionRoute
+    route: Extract<TransactionRoute, { route: 'for' | 'router' | 'oneClick' }>
 ): TransactionParam {
-    if (subAccountAddress && routerAddress) {
-        return encodeRouterBatchTransaction(
-            routerAddress,
-            subAccountAddress,
-            traderAddress,
-            [instrumentAddress],
-            [calldata]
-        );
+    if (isRouterRoute(route)) {
+        return encodeRouterBatchTransaction(route, [instrumentAddress], [calldata]);
     }

@@ -100,5 +78,5 @@ export function encodeMarketOrderTransaction(
     const signedSize = param.baseQuantity * sideSign;
     const deadline = param.userSetting.getDeadline();
-    const tradeParam: TradeParam = {
+    const tradeParam: EncodeTradeParam = {
         expiry: param.expiry,
         size: signedSize,
@@ -106,4 +84,6 @@ export function encodeMarketOrderTransaction(
         limitTick: param.limitTick,
         deadline,
+        limitStabilityFeeRatio: param.limitStabilityFeeRatio,
+        referralCode: param.referralCode,
     };
     const txArgs = encodeTradeParam(tradeParam);
@@ -116,5 +96,5 @@ export function encodeMarketOrderTransaction(
             args: [traderAddress, txArgs],
         });
-        return encodeForCallTransaction(param.instrument.address, traderAddress, calldata, options);
+        return encodeForCallTransaction(param.instrument.address, calldata, options);
     }

@@ -136,5 +116,5 @@ export function encodeLimitOrderTransaction(
     const signedSize = param.baseQuantity * sideSign;
     const deadline = param.userSetting.getDeadline();
-    const placeParam: PlaceParam = {
+    const placeParam: EncodePlaceParam = {
         expiry: param.expiry,
         size: signedSize,
@@ -142,4 +122,5 @@ export function encodeLimitOrderTransaction(
         tick: param.tick,
         deadline,
+        referralCode: param.referralCode,
     };
     const txArgs = encodePlaceParam(placeParam);
@@ -149,5 +130,4 @@ export function encodeLimitOrderTransaction(
         return encodeForCallTransaction(
             param.instrument.address,
-            traderAddress,
             encodeFunctionData({
                 abi: getABI(param.instrument.version, 'Instrument'),
@@ -173,5 +153,5 @@ export function encodeCancelOrderTransaction(
     options?: CancelOrderEncodingOptions
 ): TransactionParam {
-    const { subAccountAddress, routerAddress, maxCancelCount = MAX_CANCEL_ORDER_COUNT } = options || {};
+    const { maxCancelCount = MAX_CANCEL_ORDER_COUNT } = options || {};
     if (!Number.isInteger(maxCancelCount) || maxCancelCount < 1 || maxCancelCount > MAX_CANCEL_ORDER_COUNT) {
         throw Errors.encoding(`maxCancelCount must be an integer between 1 and ${MAX_CANCEL_ORDER_COUNT}`);
@@ -198,5 +178,4 @@ export function encodeCancelOrderTransaction(
             return encodeForCallTransaction(
                 param.instrument.address,
-                traderAddress,
                 encodeCancelFor(traderAddress, param.ticks),
                 options
@@ -216,16 +195,14 @@ export function encodeCancelOrderTransaction(
     }

-    if (!subAccountAddress || !routerAddress) {
+    if (!isRouterRoute(options)) {
         throw Errors.validation(
-            'Agent and router addresses required for batching cancel orders in Gelato mode',
+            'Agent and router addresses required for batching delegated cancel orders',
             ErrorCode.INVALID_PARAM,
-            { subAccountAddress, routerAddress }
+            { traderAddress: options.traderAddress }
         );
     }
     const traderAddress = options.traderAddress;
     return encodeRouterBatchTransaction(
-        routerAddress,
-        subAccountAddress,
-        traderAddress,
+        options,
         tickGroups.map(() => param.instrument.address),
         tickGroups.map((ticks) => encodeCancelFor(traderAddress, ticks))
@@ -239,8 +216,9 @@ export function encodeAdjustMarginTransaction(
     const sideSign = param.transferIn ? 1n : -1n;
     const deadline = param.userSetting.getDeadline();
-    const adjustParam: AdjustParam = {
+    const adjustParam: EncodeAdjustParam = {
         expiry: param.expiry,
         net: param.margin * sideSign,
         deadline,
+        referralCode: param.referralCode,
     };
     const txArgs = encodeAdjustParam(adjustParam);
@@ -253,5 +231,5 @@ export function encodeAdjustMarginTransaction(
             args: [traderAddress, txArgs],
         });
-        return encodeForCallTransaction(param.instrument.address, traderAddress, calldata, options);
+        return encodeForCallTransaction(param.instrument.address, calldata, options);
     }

@@ -273,5 +251,5 @@ export function encodeBatchPlaceScaledLimitOrderTransaction(
     const signedTotalSize = param.baseQuantity * sideSign;
     const deadline = param.userSetting.getDeadline();
-    const batchPlaceParam: BatchPlaceParam = {
+    const batchPlaceParam: EncodeBatchPlaceParam = {
         expiry: param.expiry,
         size: signedTotalSize,
@@ -280,13 +258,7 @@ export function encodeBatchPlaceScaledLimitOrderTransaction(
         ratios: param.ratios,
         deadline,
+        referralCode: param.referralCode,
     };
-    const txArgs = encodeBatchPlaceParam({
-        expiry: batchPlaceParam.expiry,
-        size: batchPlaceParam.size,
-        leverage: batchPlaceParam.leverage,
-        ticks: batchPlaceParam.ticks,
-        ratios: batchPlaceParam.ratios,
-        deadline: batchPlaceParam.deadline,
-    });
+    const txArgs = encodeBatchPlaceParam(batchPlaceParam);

     if (isDelegated(options)) {
@@ -297,5 +269,5 @@ export function encodeBatchPlaceScaledLimitOrderTransaction(
             args: [traderAddress, txArgs],
         });
-        return encodeForCallTransaction(param.instrument.address, traderAddress, calldata, options);
+        return encodeForCallTransaction(param.instrument.address, calldata, options);
     }

@@ -314,5 +286,4 @@ export function encodeCrossLimitOrderTransaction(
     options?: TransactionRoute
 ): TransactionParam {
-    const { subAccountAddress, routerAddress } = options || {};
     const sideSign = param.side === Side.LONG ? 1n : -1n;
     const signedTradeSize = param.tradeSize * sideSign;
@@ -325,4 +296,6 @@ export function encodeCrossLimitOrderTransaction(
         limitTick: param.tradeLimitTick,
         deadline,
+        limitStabilityFeeRatio: param.limitStabilityFeeRatio,
+        referralCode: param.referralCode,
     });
     const placeArgs = encodePlaceParam({
@@ -332,4 +305,5 @@ export function encodeCrossLimitOrderTransaction(
         amount: param.orderMargin,
         deadline,
+        referralCode: param.referralCode,
     });

@@ -349,15 +323,8 @@ export function encodeCrossLimitOrderTransaction(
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
+        const target = param.instrument.address;
+        return isRouterRoute(options)
+            ? encodeRouterBatchTransaction(options, [target, target], callDatas)
+            : encodeInstrumentMulticall(target, callDatas);
     }

@@ -398,5 +365,5 @@ export function encodeAddLiquidityTransaction(
 ): TransactionParam {
     const deadline = param.userSetting.getDeadline();
-    const addParam: AddParam = {
+    const addParam: EncodeAddParam = {
         expiry: param.expiry,
         tickDeltaLower: param.tickDeltaLower,
@@ -405,4 +372,5 @@ export function encodeAddLiquidityTransaction(
         limitTicks: param.limitTicks,
         deadline,
+        referralCode: param.referralCode,
     };
     const txArgs = encodeAddParam(addParam);
@@ -415,5 +383,5 @@ export function encodeAddLiquidityTransaction(
             args: [traderAddress, txArgs],
         });
-        return encodeForCallTransaction(param.instrument.address, traderAddress, calldata, options);
+        return encodeForCallTransaction(param.instrument.address, calldata, options);
     }

@@ -448,5 +416,5 @@ export function encodeRemoveLiquidityTransaction(
             args: [txArgs],
         });
-        return encodeForCallTransaction(param.instrument.address, param.traderAddress, calldata, options);
+        return encodeForCallTransaction(param.instrument.address, calldata, options);
     }

```

### Referral and stability fee packing

```diff
diff --git a/packages/perpv3-ts/src/utils/encode.ts b/packages/perpv3-ts/src/utils/encode.ts
index f02f7f2..ac5d885 100644
--- a/packages/perpv3-ts/src/utils/encode.ts
+++ b/packages/perpv3-ts/src/utils/encode.ts
@@ -1,3 +1,3 @@
-import { Hex, isAddress, padHex, toHex } from 'viem';
+import { Hex, isAddress, padHex, stringToBytes, toHex } from 'viem';
 import { EMPTY_TICK, MAX_BATCH_ORDER_COUNT, RATIO_BASE, ZERO } from '../constants';
 import { asUint128, asUint16, asUint24, asUint48 } from '../math';
@@ -8,4 +8,5 @@ import {
     type AdjustParam,
     type BatchCancelParam,
+    type BatchPlaceParam,
     type FillParam,
     type PlaceParam,
@@ -14,16 +15,44 @@ import {
 } from '../types';

+export interface EncodeTradeParam extends TradeParam {
+    limitStabilityFeeRatio?: number;
+    referralCode?: string;
+}
+
+export interface EncodePlaceParam extends PlaceParam {
+    referralCode?: string;
+}
+
+export interface EncodeAdjustParam extends AdjustParam {
+    referralCode?: string;
+}
+
+export interface EncodeAddParam extends AddParam {
+    referralCode?: string;
+}
+
+export interface EncodeBatchPlaceParam extends BatchPlaceParam {
+    referralCode?: string;
+}
+
 // ============================================================================
 // Exported Functions
 // ============================================================================

-export function encodeTradeParam(tradeParam: TradeParam): readonly [Hex, Hex] {
+export function encodeTradeParam(tradeParam: EncodeTradeParam): readonly [Hex, Hex] {
     assertIntegerRange(tradeParam.amount, 128, true, 'amount');
     return encodeParamForTradeAndPlace(tradeParam);
 }

-export function encodePlaceParam(placeParam: PlaceParam): readonly [Hex, Hex] {
+export function encodePlaceParam(placeParam: EncodePlaceParam): readonly [Hex, Hex] {
     assertIntegerRange(placeParam.amount, 128, false, 'amount');
-    return encodeParamForTradeAndPlace({ ...placeParam, limitTick: placeParam.tick });
+    return encodeParamForTradeAndPlace({
+        expiry: placeParam.expiry,
+        size: placeParam.size,
+        amount: placeParam.amount,
+        limitTick: placeParam.tick,
+        deadline: placeParam.deadline,
+        referralCode: placeParam.referralCode,
+    });
 }

@@ -36,5 +65,5 @@ export function encodeWithdrawParam(token: string, quantity: bigint): Hex {
 }

-export function encodeAdjustParam(adjustParam: AdjustParam): readonly [Hex, Hex] {
+export function encodeAdjustParam(adjustParam: EncodeAdjustParam): readonly [Hex, Hex] {
     return encodeTradeParam({
         expiry: adjustParam.expiry,
@@ -43,8 +72,9 @@ export function encodeAdjustParam(adjustParam: AdjustParam): readonly [Hex, Hex]
         limitTick: 0,
         deadline: adjustParam.deadline,
+        referralCode: adjustParam.referralCode,
     }) as readonly [Hex, Hex];
 }

-export function encodeAddParam(addParam: AddParam): readonly [Hex, Hex] {
+export function encodeAddParam(addParam: EncodeAddParam): readonly [Hex, Hex] {
     validateTiming(addParam);
     assertIntegerRange(addParam.amount, 128, false, 'amount');
@@ -53,6 +83,7 @@ export function encodeAddParam(addParam: AddParam): readonly [Hex, Hex] {
     const uTick = asUint48(addParam.limitTicks);
     assertIntegerRange(uTick, 48, false, 'limitTicks');
+    const referralBits = encodeReferralBits(addParam.referralCode);
     const combinedTick = (BigInt(uTick) << 32n) + BigInt(addParam.expiry);
-    const combinedDeadline = (BigInt(addParam.deadline) << 80n) + combinedTick;
+    const combinedDeadline = referralBits + (BigInt(addParam.deadline) << 80n) + combinedTick;
     const combinedAmount =
         (BigInt(addParam.tickDeltaLower) << 152n) + (BigInt(addParam.tickDeltaUpper) << 128n) + BigInt(addParam.amount);
@@ -90,12 +121,6 @@ export function encodeBatchPlaceParam({
     ratios,
     deadline,
-}: {
-    expiry: number;
-    size: bigint;
-    leverage: bigint;
-    ticks: number[];
-    ratios: number[];
-    deadline: number;
-}): readonly [Hex, Hex, Hex] {
+    referralCode,
+}: EncodeBatchPlaceParam): readonly [Hex, Hex, Hex] {
     if (ticks.length > MAX_BATCH_ORDER_COUNT) {
         throw Errors.encoding(`cannot place more than ${MAX_BATCH_ORDER_COUNT} orders at once`, { ticks });
@@ -113,4 +138,5 @@ export function encodeBatchPlaceParam({
     ticks.forEach((tick) => assertIntegerRange(tick, 24, true, 'tick'));
     ratios.forEach((ratio) => assertIntegerRange(ratio, 16, false, 'ratio'));
+    const referralBits = encodeReferralBits(referralCode);
     const usize = BigInt(asUint128(size));
     const combinedSize = (usize << 128n) + leverage;
@@ -124,5 +150,5 @@ export function encodeBatchPlaceParam({
         tmp0 += BigInt(uTick) << BigInt(64 + 40 * i + 16);
     }
-    const page0 = padHex(toHex(tmp0), { size: 32 });
+    const page0 = padHex(toHex(referralBits + tmp0), { size: 32 });

     let tmp1 = ZERO;
@@ -178,8 +204,34 @@ const pad32 = (value: bigint | string): Hex => {
 };

-function encodeParamForTradeAndPlace(tradeParam: TradeParam): readonly [Hex, Hex] {
+function encodeReferralBits(referralCode?: string): bigint {
+    if (referralCode === undefined || referralCode === '') {
+        return 0n;
+    }
+    if (typeof referralCode !== 'string' || referralCode.length < 2) {
+        throw Errors.encoding('referralCode must contain platform and wallet prefix bytes', { referralCode });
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
@@ -187,5 +239,6 @@ function encodeParamForTradeAndPlace(tradeParam: TradeParam): readonly [Hex, Hex

     const combinedTick = (BigInt(uTick) << 32n) + BigInt(tradeParam.expiry);
-    const combinedDeadline = (BigInt(tradeParam.deadline) << 56n) + combinedTick;
+    const combinedDeadline =
+        referralBits + (BigInt(limitStabilityFeeRatio) << 88n) + (BigInt(tradeParam.deadline) << 56n) + combinedTick;
     const combinedSize = (usize << 128n) + uAmount;

```

## Validation

The original draft reported 437 unit tests and 28 Anvil tests passing. Round 1 added backwards-compatibility coverage, Gate parser native sentinel coverage, and two Anvil tests in `oneClickRouterCalldata.test.ts` executing against pinned `v3-contracts` `origin/main` (`5bd3b4f35677279057c6dd73ab91342eb06ecd93`) bytecode. Round 2 separates `route: 'oneClick'` from legacy `route: 'router'` and adds explicit `if (r.route === 'router') { const sub: Address = r.subAccountAddress; }` narrowing verification in `typecheck/consumer.ts`.

- `pnpm format:check`, `pnpm lint`, `pnpm build`, `typecheck:public`, `typecheck:tests`, and `git diff --check` passed. All four displayed diffs passed `git apply --check --reverse` against the working tree and reproduce the six production files byte-for-byte against `origin/main`.
- The packed consumer passed on Node 24.21.0, including NodeNext types, `route.route === 'router'` narrowing, CommonJS and ESM execution, router calldata, and the browser bundle.
- All 37 unit suites (`444/444` tests, including 67 focused calldata tests) and all 10 Anvil devnet suites (`30/30` tests, including `oneClickRouterCalldata.test.ts` executing against pinned `v3-contracts` `5bd3b4f35` bytecode) passed with zero skips.
- The rendered 3-node left-to-right Markdown diagram uses native SVG text at `11px` with explicit high-contrast fills.

## Discussion log (`Asia/Shanghai`, `UTC+08:00`)

- **2026-12-06 19:58** — The Wave 1 assignment put Gate native token normalization, router calldata, and referral and stability fee packing in S2.
- **2026-12-06 20:52–21:19** — Initial implementation (`a374a66484e8ce574f3808314cd35c7215e85255`) and tracker (`92f7cfa371a7346aec5c5a91856f844bd9e4ffcd`) opened Draft [PR #68](https://github.com/SynFutures/ts-sdk/pull/68).
- **2026-12-06 22:25** — Tier 1 Round 1 (`4b16334af3c723a6297145bc6558879b3cb11bd2`) restored legacy Gelato `encodeCrossLimitOrder` `route: 'for'` inner multicall, added Gate parser sentinel handling, fixed multibyte UTF-8 channel length validation, and added pinned-bytecode Anvil `oneClickRouterCalldata.test.ts`.
- **2026-12-06 23:03–23:16** — Tier 1 Round 2 review ([#6211356856](https://github.com/SynFutures/ts-sdk/pull/68#pullrequestreview-6211356856), comment `4817335878`) noted that widening `route: 'router'` to `OneClickRouterRoute | GelatoRouterRoute` widened `route.subAccountAddress` to `Address | undefined` after `if (route.route === 'router')`. Kept `route: 'router'` dedicated to Gelato (`subAccountAddress: Address`), gave OneClick its own `route: 'oneClick'` discriminant, and added narrowing verification to `typecheck/consumer.ts` and unit tests.

## Lessons learned from cross-AI reviews

- Test omitted discriminants, legacy object literals, **and discriminant narrowing (`if (r.route === 'router')`)** in `typecheck/consumer.ts`. Overloading an existing union tag (`route: 'router'`) with a new variant that omits a previously required field breaks TypeScript narrowing for existing callers even when legacy object literals remain assignable; give new protocol variants a distinct tag (`route: 'oneClick'`) in patch releases.
- Verify each handler's forwarding rules against its deployed bytecode. Gelato's relay-era inner multicall and OneClick's individually forwarded calls serve different integrations.
- Round-trip normalized addresses through the parser with metadata lookup enabled. Verify byte-packed fields with multibyte input and compare the actual packed bytes.
