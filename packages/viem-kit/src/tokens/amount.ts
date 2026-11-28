import { parseUnits } from 'viem';

/** Parse whole token base units, rejecting values viem would otherwise round. */
export function parseExactUnits(amount: string, decimals: number): bigint {
    if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255) throw new RangeError('Invalid token decimals');
    const fraction = amount.split('.')[1] ?? '';
    if (/[1-9]/.test(fraction.slice(decimals)))
        throw new RangeError(`Amount exceeds token precision of ${decimals} decimals`);
    if (!/[0-9]/.test(amount)) throw new Error('Expected a decimal amount');
    return parseUnits(amount, decimals);
}
