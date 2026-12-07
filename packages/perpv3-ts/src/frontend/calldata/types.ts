import type { Deployment } from '../../abis';
import type { Address, Hex } from 'viem';
import { Side, UserSetting } from '../../types';
import type { EncodeBatchPlaceParam } from '../../utils/encode';

export {
    GATE_NATIVE_TOKEN_ADDRESS,
    ONE_CLICK_ROUTER_EXECUTE_ABI,
    isGateNativeToken,
    normalizeGateTokenAddress,
} from './shared';

/**
 * Transaction parameters returned by all encoding methods
 */
export interface TransactionParam {
    /** Target contract address */
    to: Address;
    /** Encoded calldata */
    data: Hex;
    /** ETH value to send (for payable functions) */
    value?: bigint;
}

export type RouterType = 'oneClick' | 'gelato';

export type OneClickRouterRoute = {
    route: 'oneClick';
    routerType?: 'oneClick';
    traderAddress: Address;
    routerAddress: Address;
    subAccountAddress?: never;
};

export type GelatoRouterRoute = {
    route: 'router';
    /** Legacy `route: 'router'` remains dedicated to Gelato for 1.0.1 narrowing compatibility. */
    routerType?: 'gelato';
    traderAddress: Address;
    routerAddress: Address;
    subAccountAddress: Address;
};

export type RouterRoute = OneClickRouterRoute | GelatoRouterRoute;

export type TransactionRoute =
    | {
          route: 'direct';
          routerType?: never;
          traderAddress?: never;
          routerAddress?: never;
          subAccountAddress?: never;
      }
    | {
          route: 'for';
          routerType?: never;
          traderAddress: Address;
          routerAddress?: never;
          subAccountAddress?: never;
      }
    | GelatoRouterRoute;

export type CalldataRoute = TransactionRoute | OneClickRouterRoute;

export type CancelOrderEncodingOptions = TransactionRoute & { maxCancelCount?: number };

export type CancelOrderCalldataOptions = CalldataRoute & { maxCancelCount?: number };

export interface InstrumentEncodingBaseParam {
    instrument: Deployment;
    expiry: number;
}

/**
 * Market Order encoding interface
 * param are the same with contract
 */
export interface MarketOrderEncodingParam extends InstrumentEncodingBaseParam {
    side: Side;
    baseQuantity: bigint; // Size of the order always to be positive, already signed by side. size = side * baseQuantity
    margin: bigint;
    limitTick: number;
    userSetting: UserSetting;
    limitStabilityFeeRatio?: number;
    referralCode?: string;
}

export interface MarketOrderEncoder {
    encodeMarketOrder(param: MarketOrderEncodingParam, options?: CalldataRoute): TransactionParam;
}

/**
 * Limit Order encoding interface
 * param are the same with contract
 */
export interface LimitOrderEncodingParam extends InstrumentEncodingBaseParam {
    side: Side;
    baseQuantity: bigint; // Size of the order always to be positive, already signed by side. size = side * baseQuantity
    amount: bigint;
    tick: number;
    userSetting: UserSetting;
    referralCode?: string;
}

export interface LimitOrderEncoder {
    encodeLimitOrder(param: LimitOrderEncodingParam, options?: CalldataRoute): TransactionParam;
}

/**
 * Cancel Order encoding interface
 * param are the same with contract
 */
export interface CancelOrderEncodingParam extends InstrumentEncodingBaseParam {
    ticks: number[];
    userSetting: UserSetting;
}

export interface CancelOrderEncoder {
    encodeCancelOrder(param: CancelOrderEncodingParam, options?: CancelOrderCalldataOptions): TransactionParam;
}

/**
 * Adjust Margin encoding interface
 * param need transfer to contract as netSize: param.margin * sideSign(by transferIn)
 */
export interface AdjustMarginEncodingParam extends InstrumentEncodingBaseParam {
    transferIn: boolean; // true to transfer in, false to transfer out, different from contract
    margin: bigint; // Margin amount to adjust, netSize: param.margin * sideSign(by transferIn)
    userSetting: UserSetting;
    referralCode?: string;
}

export interface AdjustMarginEncoder {
    encodeAdjustMargin(param: AdjustMarginEncodingParam, options?: CalldataRoute): TransactionParam;
}

/**
 * Batch Place Scaled Limit Order encoding interface
 * param are the same with contract
 */
export interface BatchPlaceScaledLimitOrderEncodingParam extends InstrumentEncodingBaseParam {
    side: Side;
    baseQuantity: bigint; // Total size across all always to be positive orders, already signed by side. size = side * baseQuantity
    leverage: bigint;
    ticks: number[]; // Array of tick levels
    ratios: number[]; // Size distribution ratios (must sum to 10000)
    userSetting: UserSetting;
    referralCode?: string;
}

/** A simulation supplies the exact signed size, price levels, ratios and snapshot deadline. */
export type BatchPlaceEncodingInput =
    | BatchPlaceScaledLimitOrderEncodingParam
    | { instrument: InstrumentEncodingBaseParam['instrument']; batchPlaceParam: EncodeBatchPlaceParam };

export interface BatchPlaceScaledLimitOrderEncoder {
    encodeBatchPlaceScaledLimitOrder(param: BatchPlaceEncodingInput, options?: CalldataRoute): TransactionParam;
}

/**
 * Cross Limit Order encoding interface
 * will multicall market order and limit order
 */
export interface CrossLimitOrderEncodingParam extends InstrumentEncodingBaseParam {
    side: Side;
    orderSize: bigint; // Size for limit order
    tradeSize: bigint; // Size for market trade
    tradeLimitTick: number; // Limit tick for market trade
    orderTick: number; // Tick for limit order
    tradeMargin: bigint; // Margin for market trade
    orderMargin: bigint; // Margin for limit order
    userSetting: UserSetting;
    limitStabilityFeeRatio?: number;
    referralCode?: string;
}

export interface CrossLimitOrderEncoder {
    /**
     * Use `route: 'for'` to build an inner Instrument.multicall for an external Gelato wrapper.
     * Use `route: 'oneClick'` for OneClickRouter, whose Instrument rejects handler multicalls
     * with `NotAllowedViaHandler()`.
     */
    encodeCrossLimitOrder(param: CrossLimitOrderEncodingParam, options?: CalldataRoute): TransactionParam;
}

/**
 * Fill Limit Order encoding interface
 * param are the same with contract
 */
export interface FillLimitOrderEncodingParam extends InstrumentEncodingBaseParam {
    nonce: bigint; // Order nonce
    tick: number; // Order tick
    target: Address; // Target address (maker)
}

export interface FillLimitOrderEncoder {
    encodeFillLimitOrder(param: FillLimitOrderEncodingParam): TransactionParam;
}

/**
 * Add Liquidity encoding interface
 */
export interface AddLiquidityEncodingParam extends InstrumentEncodingBaseParam {
    tickDeltaLower: number;
    tickDeltaUpper: number;
    amount: bigint;
    limitTicks: number; // use encodeLiquidityLimitTicks to get it from sqrtPX96 and slippage
    userSetting: UserSetting;
    referralCode?: string;
}

export interface AddLiquidityEncoder {
    encodeAddLiquidity(param: AddLiquidityEncodingParam, options?: CalldataRoute): TransactionParam;
}

/**
 * Remove Liquidity encoding interface
 */
export interface RemoveLiquidityEncodingParam extends InstrumentEncodingBaseParam {
    tickLower: number;
    tickUpper: number;
    limitTicks: number; // use encodeLiquidityLimitTicks to get it from sqrtPX96 and slippage
    traderAddress: Address;
    userSetting: UserSetting;
}

export interface RemoveLiquidityEncoder {
    encodeRemoveLiquidity(param: RemoveLiquidityEncodingParam, options?: CalldataRoute): TransactionParam;
}

export interface SettleEncodingParam extends InstrumentEncodingBaseParam {
    targetAddress: Address;
}

export interface SettleEncoder {
    encodeSettle(param: SettleEncodingParam): TransactionParam;
}

/**
 * Deposit encoding interface
 */
export interface DepositEncodingParam {
    tokenAddress: Address;
    amount: bigint;
}

export interface DepositEncoder {
    encodeDeposit(param: DepositEncodingParam, gate: Deployment, options?: CalldataRoute): TransactionParam;
}

/**
 * Withdraw encoding interface
 */
export interface WithdrawEncodingParam {
    tokenAddress: Address;
    amount: bigint;
}

export interface WithdrawEncoder {
    encodeWithdraw(param: WithdrawEncodingParam, gate: Deployment, options?: CalldataRoute): TransactionParam;
}

export interface ApproveEncodingParam {
    tokenAddress: Address;
    spenderAddress: Address;
    amount: bigint;
}

export interface SignedPermit extends ApproveEncodingParam {
    ownerAddress: Address;
    deadline: bigint;
    signature: Hex;
}

export interface ApproveEncoder {
    encodeApprove(params: ApproveEncodingParam): TransactionParam;
    encodePermit(permit: SignedPermit): TransactionParam;
}

/**
 * Complete contract call encoder interface
 * Combines all individual encoding interfaces
 */
export interface IContractCallEncoder
    extends
        MarketOrderEncoder,
        LimitOrderEncoder,
        CancelOrderEncoder,
        AdjustMarginEncoder,
        BatchPlaceScaledLimitOrderEncoder,
        CrossLimitOrderEncoder,
        FillLimitOrderEncoder,
        AddLiquidityEncoder,
        RemoveLiquidityEncoder,
        SettleEncoder,
        DepositEncoder,
        WithdrawEncoder,
        ApproveEncoder {
    // All encoding methods are inherited from individual encoder interfaces
}
