import { encodeFunctionData, ethAddress, isAddress, zeroAddress, type Address, type Hex } from 'viem';
import { CURRENT_GELATO_RELAY_ROUTER_ABI } from '../../abis';
import { Errors, ErrorCode } from '../../types';
import type { RouterRoute, TransactionParam, TransactionRoute } from './types';

export const GATE_NATIVE_TOKEN_ADDRESS = '0x1d6B1d2AD091bec4aAe6A131C92008701531FdaF' as const;

export const ONE_CLICK_ROUTER_EXECUTE_ABI = [
    {
        type: 'function',
        name: 'execute',
        stateMutability: 'nonpayable',
        inputs: [
            { name: 'user', type: 'address' },
            { name: 'contractList', type: 'address[]' },
            { name: 'calldataList', type: 'bytes[]' },
        ],
        outputs: [],
    },
] as const;

const NATIVE_TOKEN_ALIASES = new Set<string>([
    zeroAddress.toLowerCase(),
    ethAddress.toLowerCase(),
    GATE_NATIVE_TOKEN_ADDRESS.toLowerCase(),
]);

export function isGateNativeToken(tokenAddress: string): boolean {
    return typeof tokenAddress === 'string' && NATIVE_TOKEN_ALIASES.has(tokenAddress.toLowerCase());
}

export function normalizeGateTokenAddress(tokenAddress: Address): {
    tokenAddress: Address;
    isNativeToken: boolean;
} {
    if (typeof tokenAddress !== 'string' || !isAddress(tokenAddress, { strict: false })) {
        throw Errors.encoding('Invalid packed address');
    }
    if (isGateNativeToken(tokenAddress)) {
        return { tokenAddress: GATE_NATIVE_TOKEN_ADDRESS, isNativeToken: true };
    }
    return { tokenAddress, isNativeToken: false };
}

export const requireAddress = (value: Address | undefined, label: string): Address => {
    if (!value) {
        throw Errors.validation(`${label} is required`, ErrorCode.INVALID_PARAM);
    }
    return value;
};

function getGelatoSubAccount({ routerType, subAccountAddress }: RouterRoute): Address | undefined {
    switch (routerType) {
        case undefined:
            return subAccountAddress;
        case 'gelato':
            if (!subAccountAddress) throw Errors.encoding('subAccountAddress is required for routerType "gelato"');
            return subAccountAddress;
        case 'oneClick':
            if (subAccountAddress !== undefined) {
                throw Errors.encoding('subAccountAddress is forbidden for routerType "oneClick"');
            }
            return undefined;
        default:
            throw Errors.encoding('Unknown router type');
    }
}

export function isDelegated(route?: TransactionRoute): route is Extract<TransactionRoute, { route: 'for' | 'router' }> {
    if (!route) return false;
    if (route.route === 'router') {
        requireAddress(route.routerAddress, 'routerAddress');
        getGelatoSubAccount(route);
    } else if (route.routerAddress || route.subAccountAddress || route.routerType) {
        throw Errors.encoding('Router addresses require the router route');
    }
    if (route.route === 'for' || route.route === 'router') {
        requireAddress(route.traderAddress, 'traderAddress');
        return true;
    }
    if (route.traderAddress) throw Errors.encoding('A trader address requires a delegated route');
    if (route.route !== 'direct') throw Errors.encoding('Unknown transaction route');
    return false;
}

export function encodeRouterSingleCall(route: RouterRoute, target: Address, calldata: Hex): TransactionParam {
    const subAccount = getGelatoSubAccount(route);
    if (subAccount !== undefined) {
        return {
            to: route.routerAddress,
            data: encodeFunctionData({
                abi: CURRENT_GELATO_RELAY_ROUTER_ABI,
                functionName: 'batch',
                args: [subAccount, route.traderAddress, target, calldata, false],
            }),
            value: 0n,
        };
    }

    return {
        to: route.routerAddress,
        data: encodeFunctionData({
            abi: ONE_CLICK_ROUTER_EXECUTE_ABI,
            functionName: 'execute',
            args: [route.traderAddress, [target], [calldata]],
        }),
        value: 0n,
    };
}

export function encodeRouterMulticall(
    route: RouterRoute,
    targets: readonly Address[],
    callDatas: readonly Hex[]
): TransactionParam {
    const subAccount = getGelatoSubAccount(route);
    if (subAccount !== undefined) {
        return {
            to: route.routerAddress,
            data: encodeFunctionData({
                abi: CURRENT_GELATO_RELAY_ROUTER_ABI,
                functionName: 'batchMulticall',
                args: [subAccount, route.traderAddress, targets, callDatas, false],
            }),
            value: 0n,
        };
    }

    return {
        to: route.routerAddress,
        data: encodeFunctionData({
            abi: ONE_CLICK_ROUTER_EXECUTE_ABI,
            functionName: 'execute',
            args: [route.traderAddress, targets, callDatas],
        }),
        value: 0n,
    };
}
