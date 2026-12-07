import { decodeFunctionData, encodeEventTopics, encodeFunctionData, toEventSelector, zeroAddress } from 'viem';
import type { Address } from 'viem';
import type { TypedWriteRequest } from '@synfutures/viem-kit';
import { encodeDepositParam } from '@synfutures/perpv3-ts/utils';
import { getPerpInfo, Order, PairSnapshot, PerpClient, UserSetting, ValidationError } from '@synfutures/perpv3-ts';
import type { PerpInfo, ResolvedPerpInfo, ScaledOrderDetail } from '@synfutures/perpv3-ts';
import type { PlaceSimulation } from '@synfutures/perpv3-ts/actions';
import {
    PairSnapshot as TypesPairSnapshot,
    UserSetting as TypesUserSetting,
    ValidationError as TypesValidationError,
} from '@synfutures/perpv3-ts/types';
import { LoggerFactory, TransactionRevertedError } from '@synfutures/viem-kit';
import {
    LoggerFactory as UtilsLoggerFactory,
    TransactionRevertedError as UtilsTransactionRevertedError,
} from '@synfutures/viem-kit/utils';
import {
    BASE_CONFIG_ABI,
    BASE_INSTRUMENT_ABI,
    BASE_INSTRUMENT_EVENTS_ABI,
    CURRENT_GATE_ABI,
    CURRENT_GELATO_RELAY_ROUTER_ABI,
    CURRENT_INSTRUMENT_EVENTS_ABI,
    getABI,
    INSTRUMENT_EVENTS_ABI,
    LEGACY_CONFIG_ABI,
    LEGACY_INSTRUMENT_ABI,
    LEGACY_INSTRUMENT_EVENTS_ABI,
} from '@synfutures/perpv3-ts/abis';
import { createGateParser } from '@synfutures/perpv3-ts/parsers';
import {
    GATE_NATIVE_TOKEN_ADDRESS,
    ONE_CLICK_ROUTER_EXECUTE_ABI,
    contractCallEncoder,
    type CalldataRoute,
    type CancelOrderEncodingOptions,
    type GelatoRouterRoute,
    type OneClickRouterRoute,
    type RouterRoute,
    type TransactionRoute,
} from '@synfutures/perpv3-ts/frontend';

const deployedBaseInstrument: typeof BASE_INSTRUMENT_ABI = getABI(8453, 'Instrument');
encodeFunctionData({ abi: deployedBaseInstrument, functionName: 'setLeverage', args: [500, 250] });
const selectedGate: typeof CURRENT_GATE_ABI = getABI('current', 'Gate');
if (!selectedGate.length) throw new Error('Missing current Gate ABI');
const gateNames: string[] = CURRENT_GATE_ABI.map((entry) => entry.name.toLowerCase());
if (!gateNames.includes('istrustedforwarder')) throw new Error('Missing isTrustedForwarder in current Gate ABI');

export const oldPerpInfo = {
    pearlSpacing: 1,
    orderSpacing: 5,
    rangeSpacing: 50,
    config: zeroAddress,
    observer: { address: zeroAddress, version: 'current' },
    gate: { address: zeroAddress, version: 'legacy' },
} satisfies PerpInfo;
const resolved: ResolvedPerpInfo = getPerpInfo(8453);
const weth: Address = resolved.wethAddress;
export const perpInfo: PerpInfo = resolved;
if (weth !== '0x4200000000000000000000000000000000000006') throw new Error('Unexpected resolved WETH');

encodeFunctionData({ abi: LEGACY_INSTRUMENT_ABI, functionName: 'setLeverage', args: [3] });
encodeFunctionData({ abi: LEGACY_CONFIG_ABI, functionName: 'isAuthorizedLp', args: [zeroAddress] });
encodeFunctionData({ abi: LEGACY_CONFIG_ABI, functionName: 'setLpWhiteList', args: [[zeroAddress], [true]] });
encodeFunctionData({ abi: BASE_INSTRUMENT_ABI, functionName: 'setLeverage', args: [500, 250] });
encodeFunctionData({ abi: BASE_CONFIG_ABI, functionName: 'isAuthorizedLp', args: [zeroAddress, zeroAddress] });
encodeFunctionData({
    abi: BASE_CONFIG_ABI,
    functionName: 'setLpWhiteList',
    args: [[zeroAddress], [zeroAddress], [true]],
});

const topics = [
    encodeEventTopics({ abi: CURRENT_INSTRUMENT_EVENTS_ABI, eventName: 'PlacePaused' }),
    encodeEventTopics({ abi: LEGACY_INSTRUMENT_EVENTS_ABI, eventName: 'PlacePaused' }),
    encodeEventTopics({ abi: BASE_INSTRUMENT_EVENTS_ABI, eventName: 'PlacePaused' }),
];
if (
    INSTRUMENT_EVENTS_ABI !== CURRENT_INSTRUMENT_EVENTS_ABI ||
    topics.some(([topic]) => topic !== toEventSelector('PlacePaused(bool)'))
) {
    throw new Error('Instrument event fragments must encode the PlacePaused event topic');
}

export function rejectedEventNames() {
    // @ts-expect-error Unknown event names must be rejected on the current fragment.
    encodeEventTopics({ abi: CURRENT_INSTRUMENT_EVENTS_ABI, eventName: 'UnknownEvent' });
    // @ts-expect-error Unknown event names must be rejected on the legacy fragment.
    encodeEventTopics({ abi: LEGACY_INSTRUMENT_EVENTS_ABI, eventName: 'UnknownEvent' });
    // @ts-expect-error Unknown event names must be rejected on the Base fragment.
    encodeEventTopics({ abi: BASE_INSTRUMENT_EVENTS_ABI, eventName: 'UnknownEvent' });
}

export function scaledOrderKey(detail: ScaledOrderDetail): number | undefined {
    const { tick, nonce } = detail.simulation.order;
    // @ts-expect-error A scaled preview may have no observed nonce.
    void (nonce satisfies number);
    // @ts-expect-error A scaled preview requires a nonce check before use as a single-order simulation.
    void (detail.simulation satisfies PlaceSimulation);
    return nonce === undefined ? undefined : Order.packKey(tick, nonce);
}

const payload = encodeDepositParam(GATE_NATIVE_TOKEN_ADDRESS, 1n);
const request = {
    address: zeroAddress,
    abi: CURRENT_GATE_ABI,
    functionName: 'deposit',
    args: [payload],
} satisfies TypedWriteRequest<typeof CURRENT_GATE_ABI, 'deposit'>;
const encodedDeposit = contractCallEncoder.encodeDeposit(
    { tokenAddress: zeroAddress, amount: 1n },
    { address: zeroAddress, version: 'legacy' }
);
if (encodedDeposit.data !== encodeFunctionData(request) || encodedDeposit.value !== 1n) {
    throw new Error('Encoder calldata differs from the contract ABI');
}
if (typeof PerpClient !== 'function' || !createGateParser().parseTransaction) {
    throw new Error('Public client or typed parser missing');
}

const oneClickRoute = {
    route: 'oneClick',
    traderAddress: '0x0000000000000000000000000000000000000001',
    routerAddress: '0x0000000000000000000000000000000000000002',
} as const satisfies OneClickRouterRoute;
const subAccountAddress: Address = '0x0000000000000000000000000000000000000003';
const gelatoRoute = {
    route: 'router',
    traderAddress: oneClickRoute.traderAddress,
    routerAddress: oneClickRoute.routerAddress,
    subAccountAddress,
} satisfies GelatoRouterRoute;

function narrowLegacyTransactionRoute(r: TransactionRoute): Address | null {
    if (r.route === 'direct' || r.route === 'for') {
        return null;
    }
    const sub: Address = r.subAccountAddress;
    return sub;
}
function narrowLegacyCancelOptions(o: CancelOrderEncodingOptions): Address | null {
    if (o.route === 'direct' || o.route === 'for') {
        return null;
    }
    const sub: Address = o.subAccountAddress;
    return sub;
}
function narrowCalldataRoute(r: CalldataRoute): Address | undefined {
    if (r.route === 'router') {
        const sub: Address = r.subAccountAddress;
        return sub;
    }
    if (r.route === 'oneClick') {
        const sub: undefined = r.subAccountAddress;
        return sub;
    }
    return undefined;
}
if (
    narrowLegacyTransactionRoute(gelatoRoute) !== subAccountAddress ||
    narrowLegacyTransactionRoute({ route: 'direct' }) !== null ||
    narrowLegacyCancelOptions({ ...gelatoRoute, maxCancelCount: 4 }) !== subAccountAddress ||
    narrowLegacyCancelOptions({ route: 'direct', maxCancelCount: 4 }) !== null ||
    narrowCalldataRoute(gelatoRoute) !== subAccountAddress ||
    narrowCalldataRoute(oneClickRoute) !== undefined
) {
    throw new Error('TransactionRoute / CalldataRoute narrowing failed');
}

const encodeRouterWithdraw = (route: RouterRoute) =>
    contractCallEncoder.encodeWithdraw(
        { tokenAddress: zeroAddress, amount: 1n },
        { address: zeroAddress, version: 'current' },
        route
    );
const oneClickWithdraw = encodeRouterWithdraw(oneClickRoute);
const gelatoWithdraw = encodeRouterWithdraw(gelatoRoute);
if (
    decodeFunctionData({ abi: ONE_CLICK_ROUTER_EXECUTE_ABI, data: oneClickWithdraw.data }).functionName !== 'execute' ||
    decodeFunctionData({ abi: CURRENT_GELATO_RELAY_ROUTER_ABI, data: gelatoWithdraw.data }).functionName !== 'batch'
) {
    throw new Error('OneClick and legacy Gelato router routes must encode distinct router calldata');
}

export function rejectedWriteRequests() {
    void ({
        address: zeroAddress,
        abi: CURRENT_GATE_ABI,
        functionName: 'deposit',
        // @ts-expect-error deposit requires one bytes argument.
        args: [],
    } satisfies TypedWriteRequest<typeof CURRENT_GATE_ABI, 'deposit'>);
    void ({
        address: zeroAddress,
        abi: CURRENT_GATE_ABI,
        // @ts-expect-error read-only functions cannot form write requests.
        functionName: 'balanceOf',
        args: [zeroAddress],
    } satisfies TypedWriteRequest<typeof CURRENT_GATE_ABI, 'deposit'>);
    const incompleteGelato = { route: 'router', traderAddress: zeroAddress, routerAddress: zeroAddress } as const;
    // @ts-expect-error OneClick explicitly forbids subaccounts.
    void ({ ...oneClickRoute, subAccountAddress } satisfies RouterRoute);
    // @ts-expect-error Legacy Gelato router route requires a subaccount.
    void (incompleteGelato satisfies RouterRoute);
    // @ts-expect-error Gelato route forbids routerType "oneClick".
    void ({ ...gelatoRoute, routerType: 'oneClick' } satisfies RouterRoute);
    // @ts-expect-error OneClick route forbids routerType "gelato".
    void ({ ...oneClickRoute, routerType: 'gelato' } satisfies RouterRoute);
}

// Consumers mix root and subpath imports. Bundling must preserve class and state identity.
if (
    PairSnapshot !== TypesPairSnapshot ||
    UserSetting !== TypesUserSetting ||
    ValidationError !== TypesValidationError
) {
    throw new Error('PerpV3 root and subpath constructors differ');
}
let rejectedInvalidLeverage = false;
try {
    new TypesUserSetting({ deadlineSeconds: 60, slippageBps: 100, leverageWad: 0n });
} catch (error) {
    if (!(error instanceof ValidationError)) throw error;
    rejectedInvalidLeverage = true;
}
if (!rejectedInvalidLeverage) throw new Error('Invalid leverage did not throw the public ValidationError');
if (TransactionRevertedError !== UtilsTransactionRevertedError) {
    throw new Error('viem-kit root and utils errors differ');
}
const logger = LoggerFactory.getLogger('perpv3-packed-consumer');
UtilsLoggerFactory.setLogger('perpv3-packed-consumer-injected', logger);
if (LoggerFactory.getLogger('perpv3-packed-consumer-injected') !== logger) {
    throw new Error('viem-kit logger state differs between entries');
}
LoggerFactory.clear();
