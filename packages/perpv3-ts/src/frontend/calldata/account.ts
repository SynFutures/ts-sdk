import { encodeFunctionData } from 'viem';
import type { Deployment } from '../../abis';
import { getABI, CURRENT_GATE_ABI } from '../../abis';
import { Errors } from '../../types';
import { encodeDepositParam, encodeWithdrawParam } from '../../utils/encode';
import {
    GATE_NATIVE_TOKEN_ADDRESS,
    encodeRouterSingleCall,
    isDelegated,
    isGateNativeToken,
    isRouterRoute,
    normalizeGateTokenAddress,
} from './shared';
import type { CalldataRoute, DepositEncodingParam, TransactionParam, WithdrawEncodingParam } from './types';

export { GATE_NATIVE_TOKEN_ADDRESS, isGateNativeToken, normalizeGateTokenAddress };

export function encodeDepositTransaction(
    param: DepositEncodingParam,
    gate: Deployment,
    options?: CalldataRoute
): TransactionParam {
    const gateAddr = gate.address;
    const { tokenAddress, isNativeToken } = normalizeGateTokenAddress(param.tokenAddress);
    const depositArg = encodeDepositParam(tokenAddress, param.amount);

    if (isDelegated(options)) {
        if (!getABI(gate, 'Gate').some((entry) => entry.type === 'function' && entry.name === 'depositFor'))
            throw new Error('Legacy Gate does not support delegated transfers');
        if (isNativeToken) {
            throw Errors.encoding(
                'Delegated native token deposits are not supported; OneClickRouter.execute is nonpayable'
            );
        }
        const traderAddress = options.traderAddress;
        const depositForCalldata = encodeFunctionData({
            abi: CURRENT_GATE_ABI,
            functionName: 'depositFor',
            args: [traderAddress, depositArg],
        });

        if (isRouterRoute(options)) {
            return encodeRouterSingleCall(options, gateAddr, depositForCalldata);
        }

        return {
            to: gateAddr,
            data: depositForCalldata,
            value: 0n,
        };
    }

    const calldata = encodeFunctionData({
        abi: getABI(gate, 'Gate'),
        functionName: 'deposit',
        args: [depositArg],
    });

    return {
        to: gateAddr,
        data: calldata,
        value: isNativeToken ? param.amount : 0n,
    };
}

export function encodeWithdrawTransaction(
    param: WithdrawEncodingParam,
    gate: Deployment,
    options?: CalldataRoute
): TransactionParam {
    const gateAddr = gate.address;
    const { tokenAddress } = normalizeGateTokenAddress(param.tokenAddress);
    const withdrawArg = encodeWithdrawParam(tokenAddress, param.amount);

    if (isDelegated(options)) {
        if (!getABI(gate, 'Gate').some((entry) => entry.type === 'function' && entry.name === 'withdrawFor'))
            throw new Error('Legacy Gate does not support delegated transfers');
        const traderAddress = options.traderAddress;
        const withdrawForCalldata = encodeFunctionData({
            abi: CURRENT_GATE_ABI,
            functionName: 'withdrawFor',
            args: [traderAddress, withdrawArg],
        });

        if (isRouterRoute(options)) {
            return encodeRouterSingleCall(options, gateAddr, withdrawForCalldata);
        }

        return {
            to: gateAddr,
            data: withdrawForCalldata,
            value: 0n,
        };
    }

    const calldata = encodeFunctionData({
        abi: getABI(gate, 'Gate'),
        functionName: 'withdraw',
        args: [withdrawArg],
    });

    return {
        to: gateAddr,
        data: calldata,
        value: 0n,
    };
}
