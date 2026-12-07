import { Address, padHex, toHex } from 'viem';
import { EMPTY_TICK, MAX_INT_24, ONE } from '../constants';
import { asInt24, asInt128 } from '../math';
import { Errors, MAX_CANCEL_ORDER_COUNT, type FillParam, type RemoveParam } from '../types';
import type { EncodeAddParam, EncodeBatchPlaceParam, EncodePlaceParam, EncodeTradeParam } from './encode';

// ============================================================================
// Exported Functions
// ============================================================================

export function decodeTradeParam(args: readonly string[]): EncodeTradeParam {
    const fields = decodeParamForTradeAndPlace(args);
    const offset = EXPIRY_LENGTH + TICK_LENGTH + DEADLINE_LENGTH;
    const limitStabilityFeeRatio = pickNumber(bytes32ToBigInt(args[0]), offset, offset + RATIO_LENGTH);
    return {
        ...fields,
        amount: asInt128(fields.amount),
        ...(limitStabilityFeeRatio !== 0 ? { limitStabilityFeeRatio } : {}),
    };
}

export function decodeDepositParam(arg: string): { token: string; quantity: bigint } {
    return decodeParamForDepositAndWithdraw(arg);
}

export function decodeWithdrawParam(arg: string): { token: string; quantity: bigint } {
    return decodeParamForDepositAndWithdraw(arg);
}

export function decodeParamForDepositAndWithdraw(arg: string): { token: string; quantity: bigint } {
    let offset = 0;
    const value = bytes32ToBigInt(arg);
    const token = pickAddress(value, offset, (offset += ADDRESS_LENGTH));
    const quantity = pickBigInt(value, offset, offset + QUANTITY_LENGTH);
    return { quantity, token };
}

export function decodeAddParam(args: readonly string[]): EncodeAddParam {
    if (args.length !== 2) {
        throw Errors.encoding('invalid args length for add', { args });
    }
    const [arg1, arg2] = args;

    let offset = 0;
    const value1 = bytes32ToBigInt(arg1);
    const expiry = pickNumber(value1, offset, (offset += EXPIRY_LENGTH));
    const limitTicks = Number(pickBigInt(value1, offset, (offset += LIMIT_TICKS_LENGTH)));
    const deadline = pickNumber(value1, offset, offset + DEADLINE_LENGTH);
    const referralCode = decodeReferralBits(value1);

    offset = 0;
    const value2 = bytes32ToBigInt(arg2);
    const amount = pickBigInt(value2, offset, (offset += AMOUNT_LENGTH));
    const tickDeltaUpper = pickNumber(value2, offset, (offset += TICK_LENGTH));
    const tickDeltaLower = pickNumber(value2, offset, offset + TICK_LENGTH);

    return {
        limitTicks,
        amount,
        tickDeltaLower,
        tickDeltaUpper,
        expiry,
        deadline,
        ...(referralCode !== undefined ? { referralCode } : {}),
    };
}

export function decodeRemoveParam(args: readonly string[]): RemoveParam {
    if (args.length !== 2) {
        throw Errors.encoding('invalid args length for remove', { args });
    }
    const [arg1, arg2] = args;

    let offset = 0;
    const value1 = bytes32ToBigInt(arg1);
    const expiry = pickNumber(value1, offset, (offset += EXPIRY_LENGTH));
    const limitTicks = Number(pickBigInt(value1, offset, (offset += LIMIT_TICKS_LENGTH)));
    const deadline = pickNumber(value1, offset, offset + DEADLINE_LENGTH);

    offset = 0;
    const value2 = bytes32ToBigInt(arg2);
    const target = pickAddress(value2, offset, (offset += ADDRESS_LENGTH));
    const tickLower = asInt24(pickNumber(value2, offset, (offset += TICK_LENGTH)));
    const tickUpper = asInt24(pickNumber(value2, offset, offset + TICK_LENGTH));

    return { tickUpper, tickLower, target: target as Address, expiry, limitTicks, deadline };
}

export function decodePlaceParam(args: readonly string[]): EncodePlaceParam {
    const result = decodeParamForTradeAndPlace(args);
    return {
        expiry: result.expiry,
        size: result.size,
        amount: result.amount,
        tick: result.limitTick,
        deadline: result.deadline,
        ...(result.referralCode !== undefined ? { referralCode: result.referralCode } : {}),
    };
}

export function decodeBatchPlaceParam(args: readonly string[]): EncodeBatchPlaceParam {
    if (args.length !== 3) {
        throw Errors.encoding('invalid args length for place', { args });
    }
    const [arg1, arg2, arg3] = args;

    const ticks: number[] = [];
    const ratios: number[] = [];

    let offset = 0;
    const value1 = bytes32ToBigInt(arg1);
    const expiry = pickNumber(value1, offset, (offset += EXPIRY_LENGTH));
    const deadline = pickNumber(value1, offset, (offset += DEADLINE_LENGTH));
    for (let i = 0; i < 3; i++) {
        const ratio = pickNumber(value1, offset, (offset += RATIO_LENGTH));
        const tick = asInt24(pickNumber(value1, offset, (offset += TICK_LENGTH)));
        if (BigInt(tick) === EMPTY_TICK) continue;
        ticks.push(tick);
        ratios.push(ratio);
    }
    const referralCode = decodeReferralBits(value1);

    offset = 0;
    const value2 = bytes32ToBigInt(arg2);
    for (let i = 0; i < 6; i++) {
        const ratio = pickNumber(value2, offset, (offset += RATIO_LENGTH));
        const tick = asInt24(pickNumber(value2, offset, (offset += TICK_LENGTH)));
        if (BigInt(tick) === EMPTY_TICK) continue;
        ticks.push(tick);
        ratios.push(ratio);
    }

    offset = 0;
    const value3 = bytes32ToBigInt(arg3);
    const leverage = pickBigInt(value3, offset, (offset += LEVERAGE_LENGTH));
    const size = asInt128(pickBigInt(value3, offset, offset + SIZE_LENGTH));

    return {
        expiry,
        ticks,
        ratios,
        size,
        leverage,
        deadline,
        ...(referralCode !== undefined ? { referralCode } : {}),
    };
}

export function decodeFillParam(arg: string): FillParam {
    let offset = 0;
    const value = bytes32ToBigInt(arg);
    const expiry = pickNumber(value, offset, (offset += EXPIRY_LENGTH));
    const target = pickAddress(value, offset, (offset += ADDRESS_LENGTH));
    const tick = asInt24(pickNumber(value, offset, (offset += TICK_LENGTH)));
    const nonce = pickNumber(value, offset, offset + NONCE_LENGTH);
    return { nonce, tick, target: target as Address, expiry };
}

export function decodeCancelParam(arg: string): {
    expiry: number;
    ticks: number[];
    deadline: number;
} {
    let offset = 0;
    const value = bytes32ToBigInt(arg);
    const expiry = pickNumber(value, offset, (offset += EXPIRY_LENGTH));
    const ticks: number[] = [];
    const maxInt24 = Number(MAX_INT_24);
    for (let i = 0; i < MAX_CANCEL_ORDER_COUNT; i++) {
        const tick = asInt24(pickNumber(value, offset, (offset += TICK_LENGTH)));
        if (tick === maxInt24) continue;
        ticks.push(tick);
    }
    const deadline = pickNumber(value, offset, offset + DEADLINE_LENGTH);
    return { ticks, expiry, deadline };
}

// ============================================================================
// Internal Helper Functions
// ============================================================================

const NONCE_LENGTH = 24;
const TICK_LENGTH = 24;
const LIMIT_TICKS_LENGTH = TICK_LENGTH * 2;
const EXPIRY_LENGTH = 32;
const SIZE_LENGTH = 128;
const AMOUNT_LENGTH = 128;
const QUANTITY_LENGTH = 96;
const ADDRESS_LENGTH = 160;
const DEADLINE_LENGTH = 32;
const LIMIT_STABILITY_FEE_RATIO_LENGTH = 16;
const REFERRAL_CODE_OFFSET = 192;
const REFERRAL_CODE_LENGTH = 64;
const RATIO_LENGTH = 16;
const LEVERAGE_LENGTH = 128;

const mask = (bits: number) => (ONE << BigInt(bits)) - ONE;

function bytes32ToBigInt(str: string): bigint {
    const value = str.startsWith('0x') ? str : '0x' + str;
    if (value.length !== 66) {
        throw Errors.encoding('invalid bytes32 string', { str });
    }
    return BigInt(value);
}

function pickBigInt(value: bigint, from: number, to: number): bigint {
    return (value >> BigInt(from)) & mask(to - from);
}

function pickNumber(value: bigint, from: number, to: number): number {
    return Number(pickBigInt(value, from, to));
}

function pickAddress(value: bigint, from: number, to: number): string {
    return padHex(toHex(pickBigInt(value, from, to)), { size: 20 });
}

const utf8FatalDecoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function decodeReferralBits(value: bigint): string | undefined {
    const packed = pickBigInt(value, REFERRAL_CODE_OFFSET, REFERRAL_CODE_OFFSET + REFERRAL_CODE_LENGTH);
    if (packed === 0n) {
        return undefined;
    }
    const platform = Number((packed >> 56n) & 0xffn);
    const wallet = Number((packed >> 48n) & 0xffn);
    const channelBytes = new Uint8Array(6);
    for (let i = 0; i < 6; i++) {
        channelBytes[i] = Number((packed >> BigInt((5 - i) * 8)) & 0xffn);
    }
    try {
        return String.fromCharCode(platform, wallet) + utf8FatalDecoder.decode(channelBytes);
    } catch {
        // The contracts accept arbitrary attribution bytes. The trade fields remain valid.
        return undefined;
    }
}

function decodeParamForTradeAndPlace(args: readonly string[]): EncodeTradeParam {
    if (args.length !== 2) {
        throw Errors.encoding('invalid args length for trade and place', { args });
    }
    const [arg1, arg2] = args;

    let offset = 0;
    const value1 = bytes32ToBigInt(arg1);
    const expiry = pickNumber(value1, offset, (offset += EXPIRY_LENGTH));
    const limitTick = asInt24(pickNumber(value1, offset, (offset += TICK_LENGTH)));
    const deadline = pickNumber(value1, offset, (offset += DEADLINE_LENGTH));
    const limitStabilityFeeRatio = pickNumber(value1, offset, offset + LIMIT_STABILITY_FEE_RATIO_LENGTH);
    const referralCode = decodeReferralBits(value1);

    offset = 0;
    const value2 = bytes32ToBigInt(arg2);
    const amount = pickBigInt(value2, offset, (offset += AMOUNT_LENGTH));
    const size = asInt128(pickBigInt(value2, offset, offset + SIZE_LENGTH));

    return {
        expiry,
        size,
        amount,
        limitTick,
        deadline,
        ...(limitStabilityFeeRatio !== 0 ? { limitStabilityFeeRatio } : {}),
        ...(referralCode !== undefined ? { referralCode } : {}),
    };
}
