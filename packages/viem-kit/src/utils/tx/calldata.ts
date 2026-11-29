import type { Hex, WalletClient } from 'viem';
import { concatHex, encodeFunctionData } from 'viem';
import type { RuntimeWriteRequest } from './types';

/** An explicit suffix, including `0x`, overrides the wallet client's default. */
export function appendDataSuffix(data: Hex, walletClient: Pick<WalletClient, 'dataSuffix'>, requestSuffix?: Hex): Hex {
    const clientSuffix =
        typeof walletClient.dataSuffix === 'string' ? walletClient.dataSuffix : walletClient.dataSuffix?.value;
    const suffix = requestSuffix ?? clientSuffix;
    return suffix ? concatHex([data, suffix]) : data;
}

export function encodeRuntimeWriteRequestData(
    request: RuntimeWriteRequest,
    walletClient: Pick<WalletClient, 'dataSuffix'>
): Hex {
    const data = encodeFunctionData({
        abi: request.abi,
        functionName: request.functionName,
        args: request.args,
    } as Parameters<typeof encodeFunctionData>[0]);

    return appendDataSuffix(data, walletClient, request.dataSuffix);
}
