import { encodeFunctionData, zeroAddress } from 'viem';
import type { TypedWriteRequest } from '@synfutures/viem-kit';
import { encodeDepositParam } from '@synfutures/perpv3-ts/utils';
import {
    Order,
    PairSnapshot,
    PerpClient,
    UserSetting,
    ValidationError,
    type ScaledOrderDetail,
} from '@synfutures/perpv3-ts';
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
import { CURRENT_GATE_ABI, getABI } from '@synfutures/perpv3-ts/abis';
import { createGateParser } from '@synfutures/perpv3-ts/parsers';
import { contractCallEncoder } from '@synfutures/perpv3-ts/frontend';

const selectedGate: typeof CURRENT_GATE_ABI = getABI('current', 'Gate');
if (!selectedGate.length) throw new Error('Missing current Gate ABI');

export function scaledOrderKey(detail: ScaledOrderDetail): number | undefined {
    const { tick, nonce } = detail.simulation.order;
    // @ts-expect-error A scaled preview may have no observed nonce.
    void (nonce satisfies number);
    // @ts-expect-error A scaled preview requires a nonce check before use as a single-order simulation.
    void (detail.simulation satisfies PlaceSimulation);
    return nonce === undefined ? undefined : Order.packKey(tick, nonce);
}

const payload = encodeDepositParam(zeroAddress, 1n);
const request = {
    address: zeroAddress,
    abi: CURRENT_GATE_ABI,
    functionName: 'deposit',
    args: [payload],
} satisfies TypedWriteRequest<typeof CURRENT_GATE_ABI, 'deposit'>;
const encoded = contractCallEncoder.encodeDeposit(
    { tokenAddress: zeroAddress, amount: 1n },
    { address: zeroAddress, version: 'legacy' }
).data;
if (encoded !== encodeFunctionData(request)) {
    throw new Error('Encoder calldata differs from the contract ABI');
}
if (typeof PerpClient !== 'function' || !createGateParser().parseTransaction) {
    throw new Error('Public client or typed parser missing');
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
