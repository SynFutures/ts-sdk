# PR #68 — Gate native ETH and OneClickRouter calldata

[SynFutures/ts-sdk PR #68](https://github.com/SynFutures/ts-sdk/pull/68) targets `main` from `fix/native-eth-and-oneclick-calldata`. Tier 2 Re-entry #2 is recorded on top of `b32e1758a86f36ed1a76989c32cdf475244cbca7` against `origin/main` (`798c6c8a3c9836769a7a053cab97806ace0172c3`).

## Behavior

- **Router selection and 1.0.1 narrowing compatibility.** `TransactionRoute` remains strictly the 1.0.1 union (`'direct' | 'for' | GelatoRouterRoute`, with `subAccountAddress: Address` on `route: 'router'`) so both discriminant narrowing (`if (route.route === 'router')`) and exhaustive exclusion narrowing (`if (route.route === 'direct' || route.route === 'for') return null; return route.subAccountAddress;`) continue to narrow cleanly to `Address`. `CalldataRoute = TransactionRoute | OneClickRouterRoute` accepts the new `route: 'oneClick'` (`OneClickRouterRoute`, `subAccountAddress?: never`) across all encoder methods. Explicit `routerType` values (`'gelato'` vs `'oneClick'`) must match the route discriminant, and invalid combinations are rejected in TypeScript and at runtime.
- **Cross-limit orders.** `route: 'oneClick'` forwards separate `tradeFor` and `placeFor` calls with ERC-2771 trader suffixes because `OneClickRouter`'s `Instrument` reverts with `NotAllowedViaHandler()` when the handler forwards an inner multicall. `route: 'router'` forwards `[tradeFor, placeFor]` via `GelatoRelayRouter.batchMulticall`, and `route: 'for'` returns the inner `Instrument.multicall` expected by external Gelato wrappers using the relay contracts from `@synfutures/v3-contracts@0.0.2`.
- **Native ETH.** The encoder packs the Gate sentinel `0x1d6B1d2AD091bec4aAe6A131C92008701531FdaF` for native token aliases. Both Gate transaction and `Deposit`/`Withdraw` event parsers recognize the sentinel and any configured native token address without querying ERC-20 metadata. Direct deposits set `value` to the deposit amount. OneClick's nonpayable `execute` can forward native `withdrawFor` with zero value because Gate unwraps WETH and sends ETH to the trader.
- **Packed parameters and round-trip decoding.** The optional Base `limitStabilityFeeRatio` goes in bits 88–103 of the first trade word. `referralCode` goes in bits 192–255 as two one-byte prefix fields followed by six UTF-8 bytes (`ABé1234` packs as `0x4142c3a931323334`, matching the eight bytes read by `go-backend`). `decodeTradeParam`, `decodePlaceParam`, `decodeAddParam`, and `decodeBatchPlaceParam` decode nonzero `limitStabilityFeeRatio` / `referralCode` so `encode*(decode*(words))` round-trips byte-for-byte while omitting both keys on zero-filled words to preserve the exact 1.0.1 decoded object shape.
- **Wave 1 scope.** PR #68 owns the calldata and encode/decode changes, the local Gate native-token predicate (transactions and `Deposit`/`Withdraw` events), and their tests and release note (note `limitStabilityFeeRatio?: number` on `MarketOrderEncodingParam` and `CrossLimitOrderEncodingParam` + forwarding in `calldata/instrument.ts` is intentionally aligned line-for-line with sibling PR #67 `S3`). PR #66 owns the Gate error parsers and Instrument ABIs. The devnet fixture uses local ABI fragments and the package still depends on `@synfutures/v3-contracts@^0.0.2`.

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
diff --git a/packages/perpv3-ts/src/frontend/calldata.ts b/packages/perpv3-ts/src/frontend/calldata.ts
index f98789b..1733929 100644
--- a/packages/perpv3-ts/src/frontend/calldata.ts
+++ b/packages/perpv3-ts/src/frontend/calldata.ts
@@ -15,5 +15,5 @@ import {
 import { encodeApproveTransaction, encodePermitTransaction } from './calldata/token';
 import type {
-    TransactionRoute,
+    CalldataRoute,
     AddLiquidityEncodingParam,
     AdjustMarginEncodingParam,
@@ -21,5 +21,5 @@ import type {
     ApproveEncodingParam,
     BatchPlaceScaledLimitOrderEncodingParam,
-    CancelOrderEncodingOptions,
+    CancelOrderCalldataOptions,
     CancelOrderEncodingParam,
     CrossLimitOrderEncodingParam,
@@ -38,17 +38,17 @@ export * from './calldata/types';

 export class ContractCallEncoder implements IContractCallEncoder {
-    encodeMarketOrder(param: MarketOrderEncodingParam, options?: TransactionRoute): TransactionParam {
+    encodeMarketOrder(param: MarketOrderEncodingParam, options?: CalldataRoute): TransactionParam {
         return encodeMarketOrderTransaction(param, options);
     }

-    encodeLimitOrder(param: LimitOrderEncodingParam, options?: TransactionRoute): TransactionParam {
+    encodeLimitOrder(param: LimitOrderEncodingParam, options?: CalldataRoute): TransactionParam {
         return encodeLimitOrderTransaction(param, options);
     }

-    encodeCancelOrder(param: CancelOrderEncodingParam, options?: CancelOrderEncodingOptions): TransactionParam {
+    encodeCancelOrder(param: CancelOrderEncodingParam, options?: CancelOrderCalldataOptions): TransactionParam {
         return encodeCancelOrderTransaction(param, options);
     }

-    encodeAdjustMargin(param: AdjustMarginEncodingParam, options?: TransactionRoute): TransactionParam {
+    encodeAdjustMargin(param: AdjustMarginEncodingParam, options?: CalldataRoute): TransactionParam {
         return encodeAdjustMarginTransaction(param, options);
     }
@@ -56,10 +56,10 @@ export class ContractCallEncoder implements IContractCallEncoder {
     encodeBatchPlaceScaledLimitOrder(
         param: BatchPlaceScaledLimitOrderEncodingParam,
-        options?: TransactionRoute
+        options?: CalldataRoute
     ): TransactionParam {
         return encodeBatchPlaceScaledLimitOrderTransaction(param, options);
     }

-    encodeCrossLimitOrder(param: CrossLimitOrderEncodingParam, options?: TransactionRoute): TransactionParam {
+    encodeCrossLimitOrder(param: CrossLimitOrderEncodingParam, options?: CalldataRoute): TransactionParam {
         return encodeCrossLimitOrderTransaction(param, options);
     }
@@ -69,9 +69,9 @@ export class ContractCallEncoder implements IContractCallEncoder {
     }

-    encodeAddLiquidity(param: AddLiquidityEncodingParam, options?: TransactionRoute): TransactionParam {
+    encodeAddLiquidity(param: AddLiquidityEncodingParam, options?: CalldataRoute): TransactionParam {
         return encodeAddLiquidityTransaction(param, options);
     }

-    encodeRemoveLiquidity(param: RemoveLiquidityEncodingParam, options?: TransactionRoute): TransactionParam {
+    encodeRemoveLiquidity(param: RemoveLiquidityEncodingParam, options?: CalldataRoute): TransactionParam {
         return encodeRemoveLiquidityTransaction(param, options);
     }
@@ -81,13 +81,9 @@ export class ContractCallEncoder implements IContractCallEncoder {
     }

-    encodeDeposit(param: DepositEncodingParam, gate: ContractDeployment, options?: TransactionRoute): TransactionParam {
+    encodeDeposit(param: DepositEncodingParam, gate: ContractDeployment, options?: CalldataRoute): TransactionParam {
         return encodeDepositTransaction(param, gate, options);
     }

-    encodeWithdraw(
-        param: WithdrawEncodingParam,
-        gate: ContractDeployment,
-        options?: TransactionRoute
-    ): TransactionParam {
+    encodeWithdraw(param: WithdrawEncodingParam, gate: ContractDeployment, options?: CalldataRoute): TransactionParam {
         return encodeWithdrawTransaction(param, gate, options);
     }
diff --git a/packages/perpv3-ts/src/frontend/calldata/shared.ts b/packages/perpv3-ts/src/frontend/calldata/shared.ts
index 7a4cd83..c30aa46 100644
--- a/packages/perpv3-ts/src/frontend/calldata/shared.ts
+++ b/packages/perpv3-ts/src/frontend/calldata/shared.ts
@@ -1,5 +1,45 @@
-import type { TransactionRoute } from './types';
-import type { Address } from 'viem';
+import { encodeFunctionData, ethAddress, isAddress, zeroAddress, type Address, type Hex } from 'viem';
+import { CURRENT_GELATO_RELAY_ROUTER_ABI } from '../../abis';
 import { Errors, ErrorCode } from '../../types';
+import type { CalldataRoute, RouterRoute, TransactionParam } from './types';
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
+export function isRouterRoute(route: CalldataRoute): route is RouterRoute {
+    return route.route === 'router' || route.route === 'oneClick';
+}
+
+export function isDelegated(
+    route?: CalldataRoute
+): route is Extract<CalldataRoute, { route: 'for' | 'router' | 'oneClick' }> {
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
index 07adc60..bf0e311 100644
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
@@ -15,11 +22,48 @@ export interface TransactionParam {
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
+    | GelatoRouterRoute;
+
+export type CalldataRoute = TransactionRoute | OneClickRouterRoute;

 export type CancelOrderEncodingOptions = TransactionRoute & { maxCancelCount?: number };

+export type CancelOrderCalldataOptions = CalldataRoute & { maxCancelCount?: number };
+
 export interface InstrumentEncodingBaseParam {
     instrument: ContractDeployment;
@@ -37,8 +81,10 @@ export interface MarketOrderEncodingParam extends InstrumentEncodingBaseParam {
     limitTick: number;
     userSetting: UserSetting;
+    limitStabilityFeeRatio?: number;
+    referralCode?: string;
 }

 export interface MarketOrderEncoder {
-    encodeMarketOrder(param: MarketOrderEncodingParam, options?: TransactionRoute): TransactionParam;
+    encodeMarketOrder(param: MarketOrderEncodingParam, options?: CalldataRoute): TransactionParam;
 }

@@ -53,8 +99,9 @@ export interface LimitOrderEncodingParam extends InstrumentEncodingBaseParam {
     tick: number;
     userSetting: UserSetting;
+    referralCode?: string;
 }

 export interface LimitOrderEncoder {
-    encodeLimitOrder(param: LimitOrderEncodingParam, options?: TransactionRoute): TransactionParam;
+    encodeLimitOrder(param: LimitOrderEncodingParam, options?: CalldataRoute): TransactionParam;
 }

@@ -69,5 +116,5 @@ export interface CancelOrderEncodingParam extends InstrumentEncodingBaseParam {

 export interface CancelOrderEncoder {
-    encodeCancelOrder(param: CancelOrderEncodingParam, options?: CancelOrderEncodingOptions): TransactionParam;
+    encodeCancelOrder(param: CancelOrderEncodingParam, options?: CancelOrderCalldataOptions): TransactionParam;
 }

@@ -80,8 +127,9 @@ export interface AdjustMarginEncodingParam extends InstrumentEncodingBaseParam {
     margin: bigint; // Margin amount to adjust, netSize: param.margin * sideSign(by transferIn)
     userSetting: UserSetting;
+    referralCode?: string;
 }

 export interface AdjustMarginEncoder {
-    encodeAdjustMargin(param: AdjustMarginEncodingParam, options?: TransactionRoute): TransactionParam;
+    encodeAdjustMargin(param: AdjustMarginEncodingParam, options?: CalldataRoute): TransactionParam;
 }

@@ -97,4 +145,5 @@ export interface BatchPlaceScaledLimitOrderEncodingParam extends InstrumentEncod
     ratios: number[]; // Size distribution ratios (must sum to 10000)
     userSetting: UserSetting;
+    referralCode?: string;
 }

@@ -102,5 +151,5 @@ export interface BatchPlaceScaledLimitOrderEncoder {
     encodeBatchPlaceScaledLimitOrder(
         param: BatchPlaceScaledLimitOrderEncodingParam,
-        options?: TransactionRoute
+        options?: CalldataRoute
     ): TransactionParam;
 }
@@ -119,8 +168,15 @@ export interface CrossLimitOrderEncodingParam extends InstrumentEncodingBasePara
     orderMargin: bigint; // Margin for limit order
     userSetting: UserSetting;
+    limitStabilityFeeRatio?: number;
+    referralCode?: string;
 }

 export interface CrossLimitOrderEncoder {
-    encodeCrossLimitOrder(param: CrossLimitOrderEncodingParam, options?: TransactionRoute): TransactionParam;
+    /**
+     * Use `route: 'for'` to build an inner Instrument.multicall for an external Gelato wrapper.
+     * Use `route: 'oneClick'` for OneClickRouter, whose Instrument rejects handler multicalls
+     * with `NotAllowedViaHandler()`.
+     */
+    encodeCrossLimitOrder(param: CrossLimitOrderEncodingParam, options?: CalldataRoute): TransactionParam;
 }

@@ -148,8 +204,9 @@ export interface AddLiquidityEncodingParam extends InstrumentEncodingBaseParam {
     limitTicks: number; // use encodeLiquidityLimitTicks to get it from sqrtPX96 and slippage
     userSetting: UserSetting;
+    referralCode?: string;
 }

 export interface AddLiquidityEncoder {
-    encodeAddLiquidity(param: AddLiquidityEncodingParam, options?: TransactionRoute): TransactionParam;
+    encodeAddLiquidity(param: AddLiquidityEncodingParam, options?: CalldataRoute): TransactionParam;
 }

@@ -166,5 +223,5 @@ export interface RemoveLiquidityEncodingParam extends InstrumentEncodingBasePara

 export interface RemoveLiquidityEncoder {
-    encodeRemoveLiquidity(param: RemoveLiquidityEncodingParam, options?: TransactionRoute): TransactionParam;
+    encodeRemoveLiquidity(param: RemoveLiquidityEncodingParam, options?: CalldataRoute): TransactionParam;
 }

@@ -186,5 +243,5 @@ export interface DepositEncodingParam {

 export interface DepositEncoder {
-    encodeDeposit(param: DepositEncodingParam, gate: ContractDeployment, options?: TransactionRoute): TransactionParam;
+    encodeDeposit(param: DepositEncodingParam, gate: ContractDeployment, options?: CalldataRoute): TransactionParam;
 }

@@ -198,9 +255,5 @@ export interface WithdrawEncodingParam {

 export interface WithdrawEncoder {
-    encodeWithdraw(
-        param: WithdrawEncodingParam,
-        gate: ContractDeployment,
-        options?: TransactionRoute
-    ): TransactionParam;
+    encodeWithdraw(param: WithdrawEncodingParam, gate: ContractDeployment, options?: CalldataRoute): TransactionParam;
 }

```

### Gate encoding and parsing

```diff
diff --git a/packages/perpv3-ts/src/frontend/calldata/account.ts b/packages/perpv3-ts/src/frontend/calldata/account.ts
index cb5a3d5..33d277f 100644
--- a/packages/perpv3-ts/src/frontend/calldata/account.ts
+++ b/packages/perpv3-ts/src/frontend/calldata/account.ts
@@ -1,25 +1,35 @@
-import { encodeFunctionData, ethAddress, zeroAddress } from 'viem';
+import { encodeFunctionData } from 'viem';
 import type { ContractDeployment } from '../../abis';
-import { getABI, CURRENT_GATE_ABI, CURRENT_GELATO_RELAY_ROUTER_ABI } from '../../abis';
+import { getABI, CURRENT_GATE_ABI } from '../../abis';
+import { Errors } from '../../types';
 import { encodeDepositParam, encodeWithdrawParam } from '../../utils/encode';
-import { isDelegated } from './shared';
-import type { TransactionRoute, DepositEncodingParam, TransactionParam, WithdrawEncodingParam } from './types';
+import {
+    GATE_NATIVE_TOKEN_ADDRESS,
+    encodeRouterSingleCall,
+    isDelegated,
+    isGateNativeToken,
+    isRouterRoute,
+    normalizeGateTokenAddress,
+} from './shared';
+import type { CalldataRoute, DepositEncodingParam, TransactionParam, WithdrawEncodingParam } from './types';
+
+export { GATE_NATIVE_TOKEN_ADDRESS, isGateNativeToken, normalizeGateTokenAddress };

 export function encodeDepositTransaction(
     param: DepositEncodingParam,
     gate: ContractDeployment,
-    options?: TransactionRoute
+    options?: CalldataRoute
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
@@ -66,11 +66,9 @@ export function encodeWithdrawTransaction(
     param: WithdrawEncodingParam,
     gate: ContractDeployment,
-    options?: TransactionRoute
+    options?: CalldataRoute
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
index 088a988..67ecb08 100644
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

@@ -194,8 +197,11 @@ export function createGateParser(deps?: ParserDeps): ContractParser<typeof CURRE
                         quantity: bigint;
                     };
+                    const formattedQuantity = isNative(quote, deps)
+                        ? `${formatUnitsSafe(quantity, 18)} NATIVE`
+                        : await formatTokenAmount(quantity, quote, deps);
                     return `Deposit(quote: ${await formatAddress(quote, deps)}, trader: ${await formatAddress(
                         trader,
                         deps
-                    )}, quantity: ${await formatTokenAmount(quantity, quote, deps)})`;
+                    )}, quantity: ${formattedQuantity})`;
                 }
                 case 'Withdraw': {
@@ -205,8 +211,11 @@ export function createGateParser(deps?: ParserDeps): ContractParser<typeof CURRE
                         quantity: bigint;
                     };
+                    const formattedQuantity = isNative(quote, deps)
+                        ? `${formatUnitsSafe(quantity, 18)} NATIVE`
+                        : await formatTokenAmount(quantity, quote, deps);
                     return `Withdraw(quote: ${await formatAddress(quote, deps)}, trader: ${await formatAddress(
                         trader,
                         deps
-                    )}, quantity: ${await formatTokenAmount(quantity, quote, deps)})`;
+                    )}, quantity: ${formattedQuantity})`;
                 }
                 case 'Gather':
```

### Instrument routing

```diff
diff --git a/packages/perpv3-ts/src/frontend/calldata/instrument.ts b/packages/perpv3-ts/src/frontend/calldata/instrument.ts
index 671aa82..84b4453 100644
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
@@ -23,12 +11,18 @@ import {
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
-    TransactionRoute,
+    CalldataRoute,
+    RouterRoute,
     AddLiquidityEncodingParam,
     AdjustMarginEncodingParam,
     BatchPlaceScaledLimitOrderEncodingParam,
-    CancelOrderEncodingOptions,
+    CancelOrderCalldataOptions,
     CancelOrderEncodingParam,
     CrossLimitOrderEncodingParam,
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
+    route: Extract<CalldataRoute, { route: 'for' | 'router' | 'oneClick' }>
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

@@ -95,10 +73,10 @@ function encodeForCallTransaction(
 export function encodeMarketOrderTransaction(
     param: MarketOrderEncodingParam,
-    options?: TransactionRoute
+    options?: CalldataRoute
 ): TransactionParam {
     const sideSign = param.side === Side.LONG ? 1n : -1n;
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

@@ -129,12 +109,9 @@ export function encodeMarketOrderTransaction(
 }

-export function encodeLimitOrderTransaction(
-    param: LimitOrderEncodingParam,
-    options?: TransactionRoute
-): TransactionParam {
+export function encodeLimitOrderTransaction(param: LimitOrderEncodingParam, options?: CalldataRoute): TransactionParam {
     const sideSign = param.side === Side.LONG ? 1n : -1n;
     const signedSize = param.baseQuantity * sideSign;
     const deadline = param.userSetting.getDeadline();
-    const placeParam: PlaceParam = {
+    const placeParam: EncodePlaceParam = {
         expiry: param.expiry,
         size: signedSize,
@@ -142,4 +119,5 @@ export function encodeLimitOrderTransaction(
         tick: param.tick,
         deadline,
+        referralCode: param.referralCode,
     };
     const txArgs = encodePlaceParam(placeParam);
@@ -149,5 +127,4 @@ export function encodeLimitOrderTransaction(
         return encodeForCallTransaction(
             param.instrument.address,
-            traderAddress,
             encodeFunctionData({
                 abi: getABI(param.instrument.version, 'Instrument'),
@@ -171,7 +148,7 @@ export function encodeLimitOrderTransaction(
 export function encodeCancelOrderTransaction(
     param: CancelOrderEncodingParam,
-    options?: CancelOrderEncodingOptions
+    options?: CancelOrderCalldataOptions
 ): TransactionParam {
-    const { subAccountAddress, routerAddress, maxCancelCount = MAX_CANCEL_ORDER_COUNT } = options || {};
+    const { maxCancelCount = MAX_CANCEL_ORDER_COUNT } = options || {};
     if (!Number.isInteger(maxCancelCount) || maxCancelCount < 1 || maxCancelCount > MAX_CANCEL_ORDER_COUNT) {
         throw Errors.encoding(`maxCancelCount must be an integer between 1 and ${MAX_CANCEL_ORDER_COUNT}`);
@@ -198,5 +175,4 @@ export function encodeCancelOrderTransaction(
             return encodeForCallTransaction(
                 param.instrument.address,
-                traderAddress,
                 encodeCancelFor(traderAddress, param.ticks),
                 options
@@ -216,16 +192,14 @@ export function encodeCancelOrderTransaction(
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
@@ -235,12 +209,13 @@ export function encodeCancelOrderTransaction(
 export function encodeAdjustMarginTransaction(
     param: AdjustMarginEncodingParam,
-    options?: TransactionRoute
+    options?: CalldataRoute
 ): TransactionParam {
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
@@ -253,5 +228,5 @@ export function encodeAdjustMarginTransaction(
             args: [traderAddress, txArgs],
         });
-        return encodeForCallTransaction(param.instrument.address, traderAddress, calldata, options);
+        return encodeForCallTransaction(param.instrument.address, calldata, options);
     }

@@ -268,10 +243,10 @@ export function encodeAdjustMarginTransaction(
 export function encodeBatchPlaceScaledLimitOrderTransaction(
     param: BatchPlaceScaledLimitOrderEncodingParam,
-    options?: TransactionRoute
+    options?: CalldataRoute
 ): TransactionParam {
     const sideSign = param.side === Side.LONG ? 1n : -1n;
     const signedTotalSize = param.baseQuantity * sideSign;
     const deadline = param.userSetting.getDeadline();
-    const batchPlaceParam: BatchPlaceParam = {
+    const batchPlaceParam: EncodeBatchPlaceParam = {
         expiry: param.expiry,
         size: signedTotalSize,
@@ -280,13 +255,7 @@ export function encodeBatchPlaceScaledLimitOrderTransaction(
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
@@ -297,5 +266,5 @@ export function encodeBatchPlaceScaledLimitOrderTransaction(
             args: [traderAddress, txArgs],
         });
-        return encodeForCallTransaction(param.instrument.address, traderAddress, calldata, options);
+        return encodeForCallTransaction(param.instrument.address, calldata, options);
     }

@@ -312,7 +281,6 @@ export function encodeBatchPlaceScaledLimitOrderTransaction(
 export function encodeCrossLimitOrderTransaction(
     param: CrossLimitOrderEncodingParam,
-    options?: TransactionRoute
+    options?: CalldataRoute
 ): TransactionParam {
-    const { subAccountAddress, routerAddress } = options || {};
     const sideSign = param.side === Side.LONG ? 1n : -1n;
     const signedTradeSize = param.tradeSize * sideSign;
@@ -325,4 +293,6 @@ export function encodeCrossLimitOrderTransaction(
         limitTick: param.tradeLimitTick,
         deadline,
+        limitStabilityFeeRatio: param.limitStabilityFeeRatio,
+        referralCode: param.referralCode,
     });
     const placeArgs = encodePlaceParam({
@@ -332,4 +302,5 @@ export function encodeCrossLimitOrderTransaction(
         amount: param.orderMargin,
         deadline,
+        referralCode: param.referralCode,
     });

@@ -349,15 +320,8 @@ export function encodeCrossLimitOrderTransaction(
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

@@ -395,8 +359,8 @@ export function encodeFillLimitOrderTransaction(param: FillLimitOrderEncodingPar
 export function encodeAddLiquidityTransaction(
     param: AddLiquidityEncodingParam,
-    options?: TransactionRoute
+    options?: CalldataRoute
 ): TransactionParam {
     const deadline = param.userSetting.getDeadline();
-    const addParam: AddParam = {
+    const addParam: EncodeAddParam = {
         expiry: param.expiry,
         tickDeltaLower: param.tickDeltaLower,
@@ -405,4 +369,5 @@ export function encodeAddLiquidityTransaction(
         limitTicks: param.limitTicks,
         deadline,
+        referralCode: param.referralCode,
     };
     const txArgs = encodeAddParam(addParam);
@@ -415,5 +380,5 @@ export function encodeAddLiquidityTransaction(
             args: [traderAddress, txArgs],
         });
-        return encodeForCallTransaction(param.instrument.address, traderAddress, calldata, options);
+        return encodeForCallTransaction(param.instrument.address, calldata, options);
     }

@@ -426,5 +391,5 @@ export function encodeAddLiquidityTransaction(
 export function encodeRemoveLiquidityTransaction(
     param: RemoveLiquidityEncodingParam,
-    options?: TransactionRoute
+    options?: CalldataRoute
 ): TransactionParam {
     const deadline = param.userSetting.getDeadline();
@@ -448,5 +413,5 @@ export function encodeRemoveLiquidityTransaction(
             args: [txArgs],
         });
-        return encodeForCallTransaction(param.instrument.address, param.traderAddress, calldata, options);
+        return encodeForCallTransaction(param.instrument.address, calldata, options);
     }

```

### Referral and stability fee packing and decoding

```diff
diff --git a/packages/perpv3-ts/src/utils/decode.ts b/packages/perpv3-ts/src/utils/decode.ts
index 1465c81..a8a90c2 100644
--- a/packages/perpv3-ts/src/utils/decode.ts
+++ b/packages/perpv3-ts/src/utils/decode.ts
@@ -2,14 +2,6 @@ import { Address, padHex, toHex } from 'viem';
 import { EMPTY_TICK, MAX_INT_24, ONE } from '../constants';
 import { asInt24, asInt128 } from '../math';
-import {
-    Errors,
-    MAX_CANCEL_ORDER_COUNT,
-    type AddParam,
-    type BatchPlaceParam,
-    type FillParam,
-    type PlaceParam,
-    type RemoveParam,
-    type TradeParam,
-} from '../types';
+import { Errors, MAX_CANCEL_ORDER_COUNT, type FillParam, type RemoveParam } from '../types';
+import type { EncodeAddParam, EncodeBatchPlaceParam, EncodePlaceParam, EncodeTradeParam } from './encode';

 // ============================================================================
@@ -17,5 +9,5 @@ import {
 // ============================================================================

-export function decodeTradeParam(args: readonly string[]): TradeParam {
+export function decodeTradeParam(args: readonly string[]): EncodeTradeParam {
     const fields = decodeParamForTradeAndPlace(args);
     return { ...fields, amount: asInt128(fields.amount) };
@@ -38,5 +30,5 @@ export function decodeParamForDepositAndWithdraw(arg: string): { token: string;
 }

-export function decodeAddParam(args: readonly string[]): AddParam {
+export function decodeAddParam(args: readonly string[]): EncodeAddParam {
     if (args.length !== 2) {
         throw Errors.encoding('invalid args length for add', { args });
@@ -49,4 +41,5 @@ export function decodeAddParam(args: readonly string[]): AddParam {
     const limitTicks = Number(pickBigInt(value1, offset, (offset += LIMIT_TICKS_LENGTH)));
     const deadline = pickNumber(value1, offset, offset + DEADLINE_LENGTH);
+    const referralCode = decodeReferralBits(value1);

     offset = 0;
@@ -63,4 +56,5 @@ export function decodeAddParam(args: readonly string[]): AddParam {
         expiry,
         deadline,
+        ...(referralCode !== undefined ? { referralCode } : {}),
     };
 }
@@ -87,5 +81,5 @@ export function decodeRemoveParam(args: readonly string[]): RemoveParam {
 }

-export function decodePlaceParam(args: readonly string[]): PlaceParam {
+export function decodePlaceParam(args: readonly string[]): EncodePlaceParam {
     const result = decodeParamForTradeAndPlace(args);
     return {
@@ -95,8 +89,9 @@ export function decodePlaceParam(args: readonly string[]): PlaceParam {
         tick: result.limitTick,
         deadline: result.deadline,
+        ...(result.referralCode !== undefined ? { referralCode: result.referralCode } : {}),
     };
 }

-export function decodeBatchPlaceParam(args: readonly string[]): BatchPlaceParam {
+export function decodeBatchPlaceParam(args: readonly string[]): EncodeBatchPlaceParam {
     if (args.length !== 3) {
         throw Errors.encoding('invalid args length for place', { args });
@@ -118,4 +113,5 @@ export function decodeBatchPlaceParam(args: readonly string[]): BatchPlaceParam
         ratios.push(ratio);
     }
+    const referralCode = decodeReferralBits(value1);

     offset = 0;
@@ -134,5 +130,13 @@ export function decodeBatchPlaceParam(args: readonly string[]): BatchPlaceParam
     const size = asInt128(pickBigInt(value3, offset, offset + SIZE_LENGTH));

-    return { expiry, ticks, ratios, size, leverage, deadline };
+    return {
+        expiry,
+        ticks,
+        ratios,
+        size,
+        leverage,
+        deadline,
+        ...(referralCode !== undefined ? { referralCode } : {}),
+    };
 }

@@ -179,4 +183,7 @@ const QUANTITY_LENGTH = 96;
 const ADDRESS_LENGTH = 160;
 const DEADLINE_LENGTH = 32;
+const LIMIT_STABILITY_FEE_RATIO_LENGTH = 16;
+const REFERRAL_CODE_OFFSET = 192;
+const REFERRAL_CODE_LENGTH = 64;
 const RATIO_LENGTH = 16;
 const LEVERAGE_LENGTH = 128;
@@ -204,5 +211,29 @@ function pickAddress(value: bigint, from: number, to: number): string {
 }

-function decodeParamForTradeAndPlace(args: readonly string[]): TradeParam {
+const utf8FatalDecoder = new TextDecoder('utf-8', { fatal: true });
+
+function decodeReferralBits(value: bigint): string | undefined {
+    const packed = pickBigInt(value, REFERRAL_CODE_OFFSET, REFERRAL_CODE_OFFSET + REFERRAL_CODE_LENGTH);
+    if (packed === 0n) {
+        return undefined;
+    }
+    const platform = Number((packed >> 56n) & 0xffn);
+    const wallet = Number((packed >> 48n) & 0xffn);
+    const channelBytes = new Uint8Array(6);
+    for (let i = 0; i < 6; i++) {
+        channelBytes[i] = Number((packed >> BigInt((5 - i) * 8)) & 0xffn);
+    }
+    let channel: string;
+    try {
+        channel = utf8FatalDecoder.decode(channelBytes);
+    } catch {
+        throw Errors.encoding('referralCode channel must be valid UTF-8', {
+            referralCode: toHex(packed, { size: 8 }),
+        });
+    }
+    return String.fromCharCode(platform, wallet) + channel;
+}
+
+function decodeParamForTradeAndPlace(args: readonly string[]): EncodeTradeParam {
     if (args.length !== 2) {
         throw Errors.encoding('invalid args length for trade and place', { args });
@@ -214,5 +245,7 @@ function decodeParamForTradeAndPlace(args: readonly string[]): TradeParam {
     const expiry = pickNumber(value1, offset, (offset += EXPIRY_LENGTH));
     const limitTick = asInt24(pickNumber(value1, offset, (offset += TICK_LENGTH)));
-    const deadline = pickNumber(value1, offset, offset + DEADLINE_LENGTH);
+    const deadline = pickNumber(value1, offset, (offset += DEADLINE_LENGTH));
+    const limitStabilityFeeRatio = pickNumber(value1, offset, offset + LIMIT_STABILITY_FEE_RATIO_LENGTH);
+    const referralCode = decodeReferralBits(value1);

     offset = 0;
@@ -221,4 +254,12 @@ function decodeParamForTradeAndPlace(args: readonly string[]): TradeParam {
     const size = asInt128(pickBigInt(value2, offset, offset + SIZE_LENGTH));

-    return { expiry, size, amount, limitTick, deadline };
+    return {
+        expiry,
+        size,
+        amount,
+        limitTick,
+        deadline,
+        ...(limitStabilityFeeRatio !== 0 ? { limitStabilityFeeRatio } : {}),
+        ...(referralCode !== undefined ? { referralCode } : {}),
+    };
 }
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

The original draft reported 437 unit tests and 28 Anvil tests passing. Round 1 added backwards-compatibility coverage, Gate parser native sentinel coverage, and two Anvil tests in `oneClickRouterCalldata.test.ts` executing against pinned `v3-contracts` `origin/main` (`5bd3b4f35677279057c6dd73ab91342eb06ecd93`) bytecode. Round 2 separated `route: 'oneClick'` from legacy `route: 'router'`. Tier 2 Re-entry #1 preserves 1.0.1 exhaustive `TransactionRoute` narrowing via `CalldataRoute`, round-trips `limitStabilityFeeRatio` and `referralCode` through `decode*`, and formats native `Deposit`/`Withdraw` events without querying ERC-20 metadata.

- `pnpm format:check`, `pnpm lint`, `pnpm build`, `typecheck:public`, `typecheck:tests`, and `git diff --check` passed. All four displayed diffs passed `git apply --check --reverse` against the working tree and reproduce the eight production files byte-for-byte against `origin/main`.
- The packed consumer passed on Node 24.21.0, including NodeNext types, 1.0.1 `TransactionRoute` exclusion narrowing, `CalldataRoute` narrowing, CommonJS and ESM execution, router calldata, and the browser bundle.
- Focused unit suites (`nativeEthAndOneClickCalldata.test.ts`, `calldata.test.ts`, `encoding.test.ts`, `parsers.test.ts`: `100/100`), full unit suite (`37/37`), and Anvil devnet suite (`10/10`, including `oneClickRouterCalldata.test.ts`) pass with zero skips (plus GitHub Actions 6/6 CI matrix).
- The rendered 3-node left-to-right Markdown diagram uses native SVG text at `11px` with explicit high-contrast fills.

## Discussion log (`Asia/Shanghai`, `UTC+08:00`)

- **2026-12-06 19:58** — The Wave 1 assignment put Gate native token normalization, router calldata, and referral and stability fee packing in S2.
- **2026-12-06 20:52–21:19** — Initial implementation (`a374a66484e8ce574f3808314cd35c7215e85255`) and tracker (`92f7cfa371a7346aec5c5a91856f844bd9e4ffcd`) opened Draft [PR #68](https://github.com/SynFutures/ts-sdk/pull/68).
- **2026-12-06 22:25** — Tier 1 Round 1 (`4b16334af3c723a6297145bc6558879b3cb11bd2`) restored legacy Gelato `encodeCrossLimitOrder` `route: 'for'` inner multicall, added Gate parser sentinel handling, fixed multibyte UTF-8 channel length validation, and added pinned-bytecode Anvil `oneClickRouterCalldata.test.ts`.
- **2026-12-06 23:03–23:33** — Tier 1 Round 2 review ([#6211356856](https://github.com/SynFutures/ts-sdk/pull/68#pullrequestreview-6211356856), comment `4817335878`) noted that widening `route: 'router'` to `OneClickRouterRoute | GelatoRouterRoute` widened `route.subAccountAddress` to `Address | undefined` after `if (route.route === 'router')`. Landed `11a328279502ab72d859065a5b06774d5654b411` keeping `route: 'router'` dedicated to Gelato (`subAccountAddress: Address`) and giving OneClick `route: 'oneClick'`.
- **2026-12-07 08:53–09:07** — Tier 2 `gpt-6.2-astra` review ([#6211582822](https://github.com/SynFutures/ts-sdk/pull/68#pullrequestreview-6211582822), comments `4817471724`, `4817471726`, `4817471728`) caught 3 `[P2]`s, fixed in `b32e1758a86f36ed1a76989c32cdf475244cbca7`: (1) kept `TransactionRoute` strictly `'direct' | 'for' | GelatoRouterRoute` and exported `CalldataRoute`; (2) added round-trip `limitStabilityFeeRatio` and `referralCode` decoding in `utils/decode.ts`; (3) updated `Gate` `parseEvent` `Deposit`/`Withdraw` branches to format `NATIVE` via `isNative(quote, deps)`.
- **2026-12-07 09:11–09:14** — Tier 2 Re-confirmation `gpt-6.2-astra` review ([#6214420391](https://github.com/SynFutures/ts-sdk/pull/68#pullrequestreview-6214420391), comments `4819885187`, `4819885189`) caught 2 final `[P2]`s: (1) kept `CancelOrderEncodingOptions = TransactionRoute & { maxCancelCount?: number }` unchanged for 1.0.1 exclusion narrowing and exported `CancelOrderCalldataOptions = CalldataRoute & { maxCancelCount?: number }` for `encodeCancelOrder` + verified in `typecheck/consumer.ts`; (2) replaced `bytesToString` with `new TextDecoder('utf-8', { fatal: true })` in `decodeReferralBits` so malformed UTF-8 referral channel bytes throw `ParamsEncodeError` instead of substituting `U+FFFD`.

## Lessons learned from cross-AI reviews

- Test **both** discriminant narrowing (`if (r.route === 'router')`) **and exhaustive exclusion narrowing (`if (r.route === 'direct' || r.route === 'for') return null; const sub: Address = r.subAccountAddress;`)** in `typecheck/consumer.ts`. Adding a new union member to an existing published discriminated union is a breaking type change for exhaustive callers; keep the published `1.0.1` union unchanged and introduce a widening alias (`CalldataRoute = TransactionRoute | OneClickRouterRoute`) at the function parameter boundary.
- Whenever adding new bit-packed fields to `encode*` helpers, immediately check the paired `decode*` helpers in the same package and assert byte-for-byte `encode*(decode*(words))` round trips (while preserving zero-bit object shape compatibility).
- When fixing native-token sentinel recognition in a contract parser, audit **both** `parseTransaction` and `parseEvent` branches (`Deposit` and `Withdraw`) so receipt logs do not fall back to ERC-20 metadata lookup.
- Verify each handler's forwarding rules against its deployed bytecode. Gelato's relay-era inner multicall and OneClick's individually forwarded calls serve different integrations.
