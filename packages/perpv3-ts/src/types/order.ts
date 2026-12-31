import {
    abs,
    asInt24,
    asUint24,
    max,
    mulDivRoundingUp,
    ratioToWad,
    shiftLeft,
    shiftRight,
    tickToDisplayWad,
    tickToWad,
    wdiv,
    wdivUp,
    wmul,
    wmulUp,
} from '../math';
import { MAX_UINT_24, MAX_UINT_48, RATIO_BASE, ZERO } from '../constants';
import { Errors } from './error';

export class Order<Nonce extends number | undefined = number> {
    public readonly balance: bigint; // uint128
    public readonly size: bigint; // int128
    public readonly tick: number;
    public readonly nonce: Nonce;

    private readonly _contractPrice: bigint; // contract-exact price at tick
    private readonly _targetPrice: bigint; // display-rounded price at tick

    constructor(balance: bigint, size: bigint, tick: number, nonce: Nonce) {
        this.balance = balance;
        this.size = size;
        this.tick = tick;
        this.nonce = nonce;

        this._contractPrice = tickToWad(tick);
        this._targetPrice = tickToDisplayWad(tick);
    }

    /**
     * Get the display target price (price at tick) for this order.
     * @returns Display target price in WAD format
     */
    get targetPrice(): bigint {
        return this._targetPrice;
    }

    /**
     * Get the notional value of this order at the contract target price.
     * Formula: value = contractPrice * abs(size)
     * @returns Order value in WAD format
     */
    get value(): bigint {
        return wmul(this._contractPrice, abs(this.size));
    }

    /**
     * Calculate order leverage based on mark price and taken amount
     */
    leverage(markPrice: bigint, taken: bigint = ZERO): bigint {
        const price = taken === ZERO ? this._contractPrice : markPrice;

        const value = wmul(price, abs(this.size));
        return wdiv(value, this.balance);
    }

    /**
     * Quote a WAD deposit before rounding to the quote token. Supply Base's IMR in bps
     * for full-fill pricing. PlaceInput selects the pricing rule from the snapshot.
     */
    marginForLeverage(markPrice: bigint, leverage: bigint, marginBufferInBps = 0, baseImrBps?: number): bigint {
        const quantity = abs(this.size);
        let margin: bigint;
        if (baseImrBps === undefined) {
            margin = wdivUp(wmulUp(max(this._contractPrice, markPrice), quantity), leverage);
        } else {
            // Match Oyster.orderMarginForLeverage by rounding both notionals before computing the entry loss.
            const entry = this.value;
            const marked = wmul(markPrice, quantity);
            const loss = max(ZERO, this.size < ZERO ? marked - entry : entry - marked);
            const imr = ratioToWad(baseImrBps);
            // At ceil(1 / IMR), the exact IMR floor can exceed the leverage quote.
            const required = (value: bigint) => max(wdivUp(value, leverage), wmulUp(value, imr));
            margin = max(required(entry), required(marked) + loss);
        }

        if (marginBufferInBps <= 0) return margin;
        const scale = BigInt(RATIO_BASE);
        return mulDivRoundingUp(margin, scale + BigInt(marginBufferInBps), scale);
    }

    /**
     * Pack order key from tick and nonce
     */
    static packKey(tick: number, nonce: number): number {
        return shiftLeft(asUint24(tick), 24) + nonce;
    }

    /**
     * Unpack order key to tick and nonce
     */
    static unpackKey(key: number | bigint): { tick: number; nonce: number } {
        const numericKey = Number(key);
        if (numericKey > Number(MAX_UINT_48)) {
            throw Errors.invalidKey(numericKey);
        }
        const tick = asInt24(shiftRight(numericKey, 24));
        const nonce = numericKey & Number(MAX_UINT_24);
        return { tick, nonce };
    }
}
