import {
    ledgerToAccount,
    type LedgerAccount,
    type LedgerSession,
    type LedgerToAccountOptions,
} from '@derivation-tech/viem-ledger';

export function openAccount(session: LedgerSession): Promise<LedgerAccount> {
    const options: LedgerToAccountOptions = { session, signerId: 'ledger:0' };
    return ledgerToAccount(options);
}
