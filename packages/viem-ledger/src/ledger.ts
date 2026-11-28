import type {
    Hex,
    LocalAccount,
    SerializeTransactionFn,
    TransactionSerializable,
    TransactionSerializableEIP4844,
    TypedData,
    TypedDataDefinition,
    TypedDataDomain,
} from 'viem';
import {
    getTransactionType,
    getTypesForEIP712Domain,
    hexToBytes,
    isAddressEqual,
    serializeSignature,
    serializeTransaction,
    validateTypedData,
} from 'viem';
import { toAccount } from 'viem/accounts';
import { ContextModuleBuilder, ContextModuleChainID } from '@ledgerhq/context-module';
import { SignerEthBuilder, type TypedData as LedgerTypedData } from '@ledgerhq/device-signer-kit-ethereum';
import { AddressValidation, DEFAULT_BASE_PATH } from './constants';
import { parseLedgerPath, type ParsedLedgerPath } from './parse';
import { getDefaultSession, inSession, runAction, type LedgerSession } from './session';

export type LedgerAccount = LocalAccount<'ledger'> & { source: 'ledger'; type: 'local'; publicKey?: Hex };

export interface LedgerToAccountOptions {
    signerId?: string;
    path?: string;
    basePath?: string;
    index?: number;
    /** Caller-owned DMK connection. Omit to use the shared Node HID connection. */
    session?: LedgerSession;
    /** Caller-owned Ledger origin token used by the default context module. */
    originToken?: string;
    /** Maximum duration of each device action, including on-device confirmation. Default: 120 seconds. */
    timeoutMs?: number;
    addressValidation?: AddressValidation;
}

const ensure0x = (value: string): Hex => (value.startsWith('0x') ? value : `0x${value}`) as Hex;

function snapshotTransaction(request: TransactionSerializable): TransactionSerializable {
    // viem can pass wallet services alongside the serializable fields. Keep the services (including KZG)
    // by reference and copy the payload, including nested access lists, authorizations, and blob sidecars.
    const { account, chain, nonceManager, kzg, ...fields } = request as TransactionSerializable & {
        account?: unknown;
        chain?: unknown;
        nonceManager?: unknown;
    };
    return Object.assign({ ...request }, structuredClone(fields));
}

export const deriveLedgerPath = (options: LedgerToAccountOptions): ParsedLedgerPath => {
    if (options.path !== undefined && !options.path.includes('/')) {
        throw new Error('Ledger path must be a full derivation path');
    }
    if (
        (options.index !== undefined || options.basePath !== undefined) &&
        (options.signerId !== undefined || options.path !== undefined)
    ) {
        throw new Error('Specify a Ledger index/basePath or a signerId/path, not both');
    }
    const explicitPath = options.path === undefined ? undefined : parseLedgerPath(`ledger:${options.path}`);
    if (options.signerId !== undefined) {
        const signerPath = parseLedgerPath(options.signerId);
        if (explicitPath && explicitPath.path !== signerPath.path) {
            throw new Error('Ledger signerId and path refer to different accounts');
        }
        return signerPath;
    }
    if (explicitPath) return explicitPath;

    // BIP44 pattern: m/44'/60'/{account_index}'/0/0
    const base = options.basePath ?? DEFAULT_BASE_PATH;
    const idx = options.index ?? 0;

    // Only support ethers-ledger style base path; require callers needing other paths to pass `path`/`signerId`
    const normalizedBase = base.startsWith('m/') ? base : `m/${base}`;
    if (normalizedBase !== DEFAULT_BASE_PATH) {
        throw new Error(
            `Custom basePath '${base}' is not supported. Provide a full path via 'path' or signerId (e.g. ledger:m/.../0/0).`
        );
    }

    const fullPath = `${DEFAULT_BASE_PATH}/${idx}'/0/0`;
    return parseLedgerPath(`ledger:${fullPath}`);
};

export async function ledgerToAccount(options: LedgerToAccountOptions): Promise<LedgerAccount> {
    const parsed = deriveLedgerPath(options);
    const timeoutMs = options.timeoutMs ?? 120_000;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) {
        throw new Error('Ledger timeoutMs must be a positive 32-bit integer');
    }
    const policy = options.addressValidation ?? AddressValidation.firstTransactionPerAddress;
    const session = options.session ?? (await getDefaultSession());
    const context = new ContextModuleBuilder({
        originToken: options.originToken,
        loggerFactory: (tag) => session.dmk.getLoggerFactory()(['ContextModule', tag]),
    })
        .setChain(ContextModuleChainID.Ethereum)
        .build();
    // Both Ethereum signing actions use this module. Keep clear-signing lookups, omit signing-event uploads.
    context.report = context.signReport = async () => {};
    const signer = new SignerEthBuilder(session).withContextModule(context).build();
    const path = parsed.path.replace(/^m\//, '');
    let validated = policy === AddressValidation.never || policy === AddressValidation.initializationOnly;
    const { address, publicKey } = await inSession(session, () =>
        runAction(
            signer.getAddress(path, { checkOnDevice: policy === AddressValidation.initializationOnly }),
            timeoutMs
        )
    );
    const ensureValidated = async () => {
        if (policy === AddressValidation.everyTransaction || !validated) {
            const confirmed = await runAction(signer.getAddress(path, { checkOnDevice: true }), timeoutMs);
            if (!isAddressEqual(confirmed.address, address)) {
                throw new Error('Ledger address changed; reconnect and create a new account before signing.');
            }
            validated = true;
        }
    };
    const account = toAccount({
        address,
        async signTransaction(
            request: TransactionSerializable,
            options?: { serializer?: SerializeTransactionFn<TransactionSerializable> }
        ) {
            const tx = snapshotTransaction(request);
            const serializer = options?.serializer ?? serializeTransaction;
            // EIP-4844 signs the payload body. Its sidecars belong only in the network envelope.
            const body =
                getTransactionType(tx) === 'eip4844'
                    ? { ...(tx as TransactionSerializableEIP4844), sidecars: false as const }
                    : tx;
            const unsigned = serializeTransaction(body);
            // The device signs only the standard Ethereum encoding. viem passes the chain's serializer here; when
            // it encodes this transaction differently (e.g. an OP-stack deposit), the signature would not match
            // what the chain accepts, so refuse before any device action.
            if (
                serializer !== serializeTransaction &&
                ((await serializer(body)) !== unsigned ||
                    (body !== tx && (await serializer(tx)) !== serializeTransaction(tx)))
            ) {
                throw new Error(
                    'Ledger cannot sign this transaction: the chain serializer encodes it differently from the standard Ethereum encoding the device signs.'
                );
            }
            const signature = await inSession(session, async () => {
                await ensureValidated();
                return runAction(signer.signTransaction(path, hexToBytes(unsigned)), timeoutMs);
            });
            return serializer(tx, { ...signature, v: BigInt(signature.v) });
        },
        async signMessage({ message }) {
            const bytes =
                typeof message === 'string'
                    ? new TextEncoder().encode(message)
                    : typeof message.raw === 'string'
                      ? hexToBytes(message.raw)
                      : new Uint8Array(message.raw);
            return inSession(session, async () => {
                await ensureValidated();
                const signature = await runAction(signer.signMessage(path, bytes), timeoutMs);
                return serializeSignature({ ...signature, v: BigInt(signature.v) });
            });
        },
        async signTypedData<
            const typedData extends TypedData | Record<string, unknown>,
            primaryType extends keyof typedData | 'EIP712Domain' = keyof typedData,
        >(parameters: TypedDataDefinition<typedData, primaryType>) {
            // Erase viem's generic message schema at the SDK boundary after validation.
            const { types = {}, primaryType, message } = parameters;
            const domain = (parameters.domain ?? {}) as TypedDataDomain;
            validateTypedData(parameters);
            const chainId = domain.chainId === undefined ? undefined : Number(domain.chainId);
            if (chainId !== undefined && (!Number.isSafeInteger(chainId) || chainId < 0)) {
                throw new Error('Ledger typed-data chainId must be a non-negative safe integer');
            }
            const payload: LedgerTypedData = {
                domain: { ...structuredClone(domain), chainId },
                types: Object.fromEntries(
                    Object.entries({
                        EIP712Domain: getTypesForEIP712Domain({ domain }),
                        ...(types as TypedData),
                    }).map(([name, fields]) => [
                        name,
                        fields.map((field: { name: string; type: string }) => ({ ...field })),
                    ])
                ),
                primaryType: String(primaryType),
                message: structuredClone(message ?? {}),
            };
            return inSession(session, async () => {
                await ensureValidated();
                const signature = await runAction(signer.signTypedData(path, payload), timeoutMs);
                return serializeSignature({ ...signature, v: BigInt(signature.v) });
            });
        },
    });
    return { ...account, source: 'ledger', publicKey: ensure0x(publicKey) };
}
