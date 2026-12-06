import { decodeFunctionData, encodeFunctionData, zeroAddress, type Address } from 'viem';
import type { TypedWriteRequest } from '@synfutures/viem-kit';
import { encodeDepositParam } from '@synfutures/perpv3-ts/utils';
import { PairSnapshot, PerpClient, UserSetting, ValidationError } from '@synfutures/perpv3-ts';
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
import { CURRENT_GATE_ABI, CURRENT_GELATO_RELAY_ROUTER_ABI, getABI } from '@synfutures/perpv3-ts/abis';
import { createGateParser } from '@synfutures/perpv3-ts/parsers';
import {
    GATE_NATIVE_TOKEN_ADDRESS,
    ONE_CLICK_ROUTER_EXECUTE_ABI,
    contractCallEncoder,
    type RouterRoute,
} from '@synfutures/perpv3-ts/frontend';

const selectedGate: typeof CURRENT_GATE_ABI = getABI('current', 'Gate');
if (!selectedGate.length) throw new Error('Missing current Gate ABI');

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

const baseRouterRoute = {
    route: 'router',
    traderAddress: '0x0000000000000000000000000000000000000001',
    routerAddress: '0x0000000000000000000000000000000000000002',
} as const satisfies RouterRoute;
const subAccountAddress: Address = '0x0000000000000000000000000000000000000003';
const gelatoRoute = { ...baseRouterRoute, subAccountAddress } satisfies RouterRoute;
const encodeRouterWithdraw = (route: RouterRoute) =>
    contractCallEncoder.encodeWithdraw(
        { tokenAddress: zeroAddress, amount: 1n },
        { address: zeroAddress, version: 'current' },
        route
    );
const oneClickWithdraw = encodeRouterWithdraw(baseRouterRoute);
const gelatoWithdraw = encodeRouterWithdraw(gelatoRoute);
if (
    decodeFunctionData({ abi: ONE_CLICK_ROUTER_EXECUTE_ABI, data: oneClickWithdraw.data }).functionName !== 'execute' ||
    decodeFunctionData({ abi: CURRENT_GELATO_RELAY_ROUTER_ABI, data: gelatoWithdraw.data }).functionName !== 'batch'
) {
    throw new Error('Implicit router routes must preserve OneClick and legacy Gelato calldata');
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
    // @ts-expect-error OneClick explicitly forbids subaccounts.
    void ({ ...gelatoRoute, routerType: 'oneClick' } satisfies RouterRoute);
    // @ts-expect-error Gelato explicitly requires a subaccount.
    void ({ ...baseRouterRoute, routerType: 'gelato' } satisfies RouterRoute);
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
