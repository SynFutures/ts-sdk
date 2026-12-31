import { max } from '../math';
import { NumericConverter } from '../utils/numeric';

/** Signed position change after margin validation and deposit rounding. */
export function settledMarginDelta(request: bigint, involvedFund: bigint, quoteDecimals: number): bigint {
    if (request >= 0n) return request;

    // Oyster.adjust pays at most the available cash. BigInt division truncates the negative debit toward zero.
    const capped = max(request, -involvedFund);
    if (quoteDecimals >= 18) return capped;
    const atom = NumericConverter.scaleQuoteAmount(1n, quoteDecimals);
    return (capped / atom) * atom;
}
