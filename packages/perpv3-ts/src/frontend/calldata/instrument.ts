import { encodeFunctionData, type Address, type Hex } from 'viem';
import { getABI, CURRENT_INSTRUMENT_ABI } from '../../abis';
import { Errors, ErrorCode, MAX_CANCEL_ORDER_COUNT, Side, type FillParam, type RemoveParam } from '../../types';
import {
    encodeAddParam,
    encodeAdjustParam,
    encodeBatchPlaceParam,
    encodeCancelParam,
    encodeFillParam,
    encodePlaceParam,
    encodeRemoveParam,
    encodeTradeParam,
    type EncodeAddParam,
    type EncodeAdjustParam,
    type EncodeBatchPlaceParam,
    type EncodePlaceParam,
    type EncodeTradeParam,
} from '../../utils/encode';
import { encodeRouterMulticall, isDelegated } from './shared';
import type {
    RouterRoute,
    TransactionRoute,
    AddLiquidityEncodingParam,
    AdjustMarginEncodingParam,
    BatchPlaceScaledLimitOrderEncodingParam,
    CancelOrderEncodingOptions,
    CancelOrderEncodingParam,
    CrossLimitOrderEncodingParam,
    FillLimitOrderEncodingParam,
    LimitOrderEncodingParam,
    MarketOrderEncodingParam,
    RemoveLiquidityEncodingParam,
    SettleEncodingParam,
    TransactionParam,
} from './types';

function toTransactionParam(to: Address, data: Hex): TransactionParam {
    return {
        to,
        data,
        value: 0n,
    };
}

function encodeInstrumentMulticall(instrumentAddress: Address, callDatas: readonly Hex[]): TransactionParam {
    return toTransactionParam(
        instrumentAddress,
        encodeFunctionData({ abi: CURRENT_INSTRUMENT_ABI, functionName: 'multicall', args: [callDatas] })
    );
}

function encodeRouterBatchTransaction(
    route: RouterRoute,
    instrumentAddresses: readonly Address[],
    callDatas: readonly Hex[]
): TransactionParam {
    return encodeRouterMulticall(route, instrumentAddresses, callDatas);
}

/** Sends a `*For` instrument call directly, or through the configured router (`OneClickRouter` by default). */
function encodeForCallTransaction(
    instrumentAddress: Address,
    calldata: Hex,
    route: Extract<TransactionRoute, { route: 'for' | 'router' }>
): TransactionParam {
    if (route.route === 'router') {
        return encodeRouterBatchTransaction(route, [instrumentAddress], [calldata]);
    }

    return toTransactionParam(instrumentAddress, calldata);
}

export function encodeMarketOrderTransaction(
    param: MarketOrderEncodingParam,
    options?: TransactionRoute
): TransactionParam {
    const sideSign = param.side === Side.LONG ? 1n : -1n;
    const signedSize = param.baseQuantity * sideSign;
    const deadline = param.userSetting.getDeadline();
    const tradeParam: EncodeTradeParam = {
        expiry: param.expiry,
        size: signedSize,
        amount: param.margin,
        limitTick: param.limitTick,
        deadline,
        limitStabilityFeeRatio: param.limitStabilityFeeRatio,
        referralCode: param.referralCode,
    };
    const txArgs = encodeTradeParam(tradeParam);

    if (isDelegated(options)) {
        const traderAddress = options.traderAddress;
        const calldata = encodeFunctionData({
            abi: getABI(param.instrument.version, 'Instrument'),
            functionName: 'tradeFor',
            args: [traderAddress, txArgs],
        });
        return encodeForCallTransaction(param.instrument.address, calldata, options);
    }

    return toTransactionParam(
        param.instrument.address,
        encodeFunctionData({
            abi: getABI(param.instrument.version, 'Instrument'),
            functionName: 'trade',
            args: [txArgs],
        })
    );
}

export function encodeLimitOrderTransaction(
    param: LimitOrderEncodingParam,
    options?: TransactionRoute
): TransactionParam {
    const sideSign = param.side === Side.LONG ? 1n : -1n;
    const signedSize = param.baseQuantity * sideSign;
    const deadline = param.userSetting.getDeadline();
    const placeParam: EncodePlaceParam = {
        expiry: param.expiry,
        size: signedSize,
        amount: param.amount,
        tick: param.tick,
        deadline,
        referralCode: param.referralCode,
    };
    const txArgs = encodePlaceParam(placeParam);

    if (isDelegated(options)) {
        const traderAddress = options.traderAddress;
        return encodeForCallTransaction(
            param.instrument.address,
            encodeFunctionData({
                abi: getABI(param.instrument.version, 'Instrument'),
                functionName: 'placeFor',
                args: [traderAddress, txArgs],
            }),
            options
        );
    }

    return toTransactionParam(
        param.instrument.address,
        encodeFunctionData({
            abi: getABI(param.instrument.version, 'Instrument'),
            functionName: 'place',
            args: [txArgs],
        })
    );
}

export function encodeCancelOrderTransaction(
    param: CancelOrderEncodingParam,
    options?: CancelOrderEncodingOptions
): TransactionParam {
    const { maxCancelCount = MAX_CANCEL_ORDER_COUNT } = options || {};
    if (!Number.isInteger(maxCancelCount) || maxCancelCount < 1 || maxCancelCount > MAX_CANCEL_ORDER_COUNT) {
        throw Errors.encoding(`maxCancelCount must be an integer between 1 and ${MAX_CANCEL_ORDER_COUNT}`);
    }
    const deadline = param.userSetting.getDeadline();
    const encodeCancel = (ticks: number[]) => encodeCancelParam({ expiry: param.expiry, ticks, deadline });
    const useCancelFor = isDelegated(options);
    const encodeCancelFor = (traderAddress: Address, ticks: number[]) =>
        encodeFunctionData({
            abi: getABI(param.instrument.version, 'Instrument'),
            functionName: 'cancelFor',
            args: [traderAddress, encodeCancel(ticks)],
        });
    const encodeDirectCancel = (ticks: number[]) =>
        encodeFunctionData({
            abi: getABI(param.instrument.version, 'Instrument'),
            functionName: 'cancel',
            args: [encodeCancel(ticks)],
        });

    if (param.ticks.length <= maxCancelCount) {
        if (useCancelFor) {
            const traderAddress = options.traderAddress;
            return encodeForCallTransaction(
                param.instrument.address,
                encodeCancelFor(traderAddress, param.ticks),
                options
            );
        }

        return toTransactionParam(param.instrument.address, encodeDirectCancel(param.ticks));
    }

    const tickGroups: number[][] = [];
    for (let i = 0; i < param.ticks.length; i += maxCancelCount) {
        tickGroups.push(param.ticks.slice(i, i + maxCancelCount));
    }

    if (!useCancelFor) {
        return encodeInstrumentMulticall(param.instrument.address, tickGroups.map(encodeDirectCancel));
    }

    if (options.route !== 'router') {
        throw Errors.validation(
            'Agent and router addresses required for batching delegated cancel orders',
            ErrorCode.INVALID_PARAM,
            { traderAddress: options.traderAddress }
        );
    }
    const traderAddress = options.traderAddress;
    return encodeRouterBatchTransaction(
        options,
        tickGroups.map(() => param.instrument.address),
        tickGroups.map((ticks) => encodeCancelFor(traderAddress, ticks))
    );
}

export function encodeAdjustMarginTransaction(
    param: AdjustMarginEncodingParam,
    options?: TransactionRoute
): TransactionParam {
    const sideSign = param.transferIn ? 1n : -1n;
    const deadline = param.userSetting.getDeadline();
    const adjustParam: EncodeAdjustParam = {
        expiry: param.expiry,
        net: param.margin * sideSign,
        deadline,
        referralCode: param.referralCode,
    };
    const txArgs = encodeAdjustParam(adjustParam);

    if (isDelegated(options)) {
        const traderAddress = options.traderAddress;
        const calldata = encodeFunctionData({
            abi: getABI(param.instrument.version, 'Instrument'),
            functionName: 'tradeFor',
            args: [traderAddress, txArgs],
        });
        return encodeForCallTransaction(param.instrument.address, calldata, options);
    }

    return toTransactionParam(
        param.instrument.address,
        encodeFunctionData({
            abi: getABI(param.instrument.version, 'Instrument'),
            functionName: 'trade',
            args: [txArgs],
        })
    );
}

export function encodeBatchPlaceScaledLimitOrderTransaction(
    param: BatchPlaceScaledLimitOrderEncodingParam,
    options?: TransactionRoute
): TransactionParam {
    const sideSign = param.side === Side.LONG ? 1n : -1n;
    const signedTotalSize = param.baseQuantity * sideSign;
    const deadline = param.userSetting.getDeadline();
    const batchPlaceParam: EncodeBatchPlaceParam = {
        expiry: param.expiry,
        size: signedTotalSize,
        leverage: param.leverage,
        ticks: param.ticks,
        ratios: param.ratios,
        deadline,
        referralCode: param.referralCode,
    };
    const txArgs = encodeBatchPlaceParam(batchPlaceParam);

    if (isDelegated(options)) {
        const traderAddress = options.traderAddress;
        const calldata = encodeFunctionData({
            abi: getABI(param.instrument.version, 'Instrument'),
            functionName: 'batchPlaceFor',
            args: [traderAddress, txArgs],
        });
        return encodeForCallTransaction(param.instrument.address, calldata, options);
    }

    return toTransactionParam(
        param.instrument.address,
        encodeFunctionData({
            abi: getABI(param.instrument.version, 'Instrument'),
            functionName: 'batchPlace',
            args: [txArgs],
        })
    );
}

export function encodeCrossLimitOrderTransaction(
    param: CrossLimitOrderEncodingParam,
    options?: TransactionRoute
): TransactionParam {
    const sideSign = param.side === Side.LONG ? 1n : -1n;
    const signedTradeSize = param.tradeSize * sideSign;
    const signedOrderSize = param.orderSize * sideSign;
    const deadline = param.userSetting.getDeadline();
    const tradeArgs = encodeTradeParam({
        expiry: param.expiry,
        size: signedTradeSize,
        amount: param.tradeMargin,
        limitTick: param.tradeLimitTick,
        deadline,
        limitStabilityFeeRatio: param.limitStabilityFeeRatio,
        referralCode: param.referralCode,
    });
    const placeArgs = encodePlaceParam({
        expiry: param.expiry,
        tick: param.orderTick,
        size: signedOrderSize,
        amount: param.orderMargin,
        deadline,
        referralCode: param.referralCode,
    });

    if (isDelegated(options)) {
        if (options.route !== 'router') {
            throw Errors.validation(
                'Router route required for delegated cross limit orders; Instrument.multicall rejects handler calls',
                ErrorCode.INVALID_PARAM,
                { traderAddress: options.traderAddress }
            );
        }
        const traderAddress = options.traderAddress;
        const callDatas = [
            encodeFunctionData({
                abi: getABI(param.instrument.version, 'Instrument'),
                functionName: 'tradeFor',
                args: [traderAddress, tradeArgs],
            }),
            encodeFunctionData({
                abi: getABI(param.instrument.version, 'Instrument'),
                functionName: 'placeFor',
                args: [traderAddress, placeArgs],
            }),
        ];

        return encodeRouterBatchTransaction(options, [param.instrument.address, param.instrument.address], callDatas);
    }

    return encodeInstrumentMulticall(param.instrument.address, [
        encodeFunctionData({
            abi: getABI(param.instrument.version, 'Instrument'),
            functionName: 'trade',
            args: [tradeArgs],
        }),
        encodeFunctionData({
            abi: getABI(param.instrument.version, 'Instrument'),
            functionName: 'place',
            args: [placeArgs],
        }),
    ]);
}

export function encodeFillLimitOrderTransaction(param: FillLimitOrderEncodingParam): TransactionParam {
    const fillParam: FillParam = {
        expiry: param.expiry,
        nonce: Number(param.nonce),
        tick: param.tick,
        target: param.target,
    };
    return toTransactionParam(
        param.instrument.address,
        encodeFunctionData({
            abi: getABI(param.instrument.version, 'Instrument'),
            functionName: 'fill',
            args: [encodeFillParam(fillParam)],
        })
    );
}

export function encodeAddLiquidityTransaction(
    param: AddLiquidityEncodingParam,
    options?: TransactionRoute
): TransactionParam {
    const deadline = param.userSetting.getDeadline();
    const addParam: EncodeAddParam = {
        expiry: param.expiry,
        tickDeltaLower: param.tickDeltaLower,
        tickDeltaUpper: param.tickDeltaUpper,
        amount: param.amount,
        limitTicks: param.limitTicks,
        deadline,
        referralCode: param.referralCode,
    };
    const txArgs = encodeAddParam(addParam);

    if (isDelegated(options)) {
        const traderAddress = options.traderAddress;
        const calldata = encodeFunctionData({
            abi: getABI(param.instrument.version, 'Instrument'),
            functionName: 'addFor',
            args: [traderAddress, txArgs],
        });
        return encodeForCallTransaction(param.instrument.address, calldata, options);
    }

    return toTransactionParam(
        param.instrument.address,
        encodeFunctionData({ abi: getABI(param.instrument.version, 'Instrument'), functionName: 'add', args: [txArgs] })
    );
}

export function encodeRemoveLiquidityTransaction(
    param: RemoveLiquidityEncodingParam,
    options?: TransactionRoute
): TransactionParam {
    const deadline = param.userSetting.getDeadline();
    const removeParam: RemoveParam = {
        expiry: param.expiry,
        target: param.traderAddress,
        tickLower: param.tickLower,
        tickUpper: param.tickUpper,
        limitTicks: param.limitTicks,
        deadline,
    };
    const txArgs = encodeRemoveParam(removeParam);

    if (isDelegated(options)) {
        if (options.traderAddress.toLowerCase() !== param.traderAddress.toLowerCase())
            throw Errors.encoding('removeFor trader does not match the packed target');
        // removeFor takes no trader argument: the packed param already names the target.
        const calldata = encodeFunctionData({
            abi: getABI(param.instrument.version, 'Instrument'),
            functionName: 'removeFor',
            args: [txArgs],
        });
        return encodeForCallTransaction(param.instrument.address, calldata, options);
    }

    return toTransactionParam(
        param.instrument.address,
        encodeFunctionData({
            abi: getABI(param.instrument.version, 'Instrument'),
            functionName: 'remove',
            args: [txArgs],
        })
    );
}

export function encodeSettleTransaction(param: SettleEncodingParam): TransactionParam {
    return toTransactionParam(
        param.instrument.address,
        encodeFunctionData({
            abi: getABI(param.instrument.version, 'Instrument'),
            functionName: 'settle',
            args: [param.expiry, param.targetAddress],
        })
    );
}
