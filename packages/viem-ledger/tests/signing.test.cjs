const assert = require('node:assert/strict');
const { test } = require('node:test');
const { SignerEthBuilder } = require('@ledgerhq/device-signer-kit-ethereum');
const { DeviceActionStatus: Status } = require('@ledgerhq/device-management-kit');
const { defer, of, map, Subject, Observable, EMPTY, NEVER } = require('rxjs');
const {
    createWalletClient,
    custom,
    parseSignature,
    parseTransaction,
    toHex,
    verifyMessage,
    verifyTypedData,
    recoverTransactionAddress,
    serializeTransaction,
} = require('viem');
const { privateKeyToAccount } = require('viem/accounts');
const { base } = require('viem/chains');
const { deriveLedgerPath, ledgerToAccount, AddressValidation } = require('../dist');

// Public test key. Mock the SDK/device boundary and independently recover signatures with viem.
const signer = privateKeyToAccount(`0x${'01'.padStart(64, '0')}`);
const completed = (output) => ({ status: Status.Completed, output });
function signed(operation) {
    return {
        observable: defer(operation).pipe(
            map((hex) => {
                const signature = parseSignature(hex);
                return completed({ r: signature.r, s: signature.s, v: Number(signature.v) });
            })
        ),
        cancel() {},
    };
}
function device(t) {
    let connected = true;
    const session = {
        dmk: {
            getLoggerFactory: () => () => undefined,
            getConnectedDevice() {
                if (!connected) throw new Error('Device disconnected');
                return {};
            },
        },
        sessionId: 'fixture',
    };
    const address = t.mock.fn(() => ({
        observable: of(completed({ address: signer.address, publicKey: signer.publicKey })),
        cancel() {},
    }));
    const sign = t.mock.fn((_path, bytes) => signed(() => signer.signMessage({ message: { raw: bytes } })));
    const typed = t.mock.fn((_path, payload) => signed(() => signer.signTypedData(payload)));
    const transaction = t.mock.fn((_path, bytes) =>
        signed(() => {
            const tx = parseTransaction(toHex(bytes));
            delete tx.r;
            delete tx.s;
            delete tx.v;
            delete tx.yParity;
            return signer.signTransaction(tx).then((serialized) => {
                const result = parseTransaction(serialized);
                // Convert the transaction's EIP-155 v back to a recoverable message signature.
                const { serializeSignature } = require('viem');
                return serializeSignature({
                    r: result.r,
                    s: result.s,
                    yParity: result.yParity ?? Number((result.v - 35n) % 2n),
                });
            });
        })
    );
    t.mock.method(SignerEthBuilder.prototype, 'build', () => ({
        getAddress: address,
        signMessage: sign,
        signTypedData: typed,
        signTransaction: transaction,
    }));
    return {
        session,
        address,
        sign,
        typed,
        transaction,
        disconnect() {
            connected = false;
        },
    };
}

test('raw Hex and raw bytes preserve binary data; strings sign UTF-8 text', async (t) => {
    const { session, sign } = device(t);
    const account = await ledgerToAccount({ session, addressValidation: AddressValidation.never });
    const signatures = [];
    for (const message of [{ raw: '0x1234' }, { raw: new Uint8Array([0x12, 0x34]) }, '0x1234']) {
        const signature = await account.signMessage({ message });
        assert.equal(await verifyMessage({ address: signer.address, message, signature }), true);
        signatures.push(signature);
    }
    assert.equal(signatures[0], signatures[1]);
    assert.notEqual(signatures[0], signatures[2]);
    assert.deepEqual(
        sign.mock.calls.map(({ arguments: args }) => toHex(args[1])),
        ['0x1234', '0x1234', '0x307831323334']
    );
    assert.equal(sign.mock.calls[0].arguments[0], "44'/60'/0'/0/0");
    assert.equal(account.source, 'ledger');
    assert.equal(account.type, 'local');
});

for (const [policy, confirmations] of [
    [AddressValidation.never, [false]],
    [AddressValidation.initializationOnly, [true]],
    [AddressValidation.firstTransactionPerAddress, [false, true]],
    [AddressValidation.everyTransaction, [false, true, true]],
]) {
    test(`address confirmation policy: ${policy}`, async (t) => {
        const { session, address } = device(t);
        const account = await ledgerToAccount({ session, addressValidation: policy });
        await account.signMessage({ message: 'first' });
        await account.signMessage({ message: 'second' });
        assert.deepEqual(
            address.mock.calls.map(({ arguments: args }) => args[1].checkOnDevice),
            confirmations
        );
    });
}

test('a changed confirmed address prevents signing', async (t) => {
    const { session, address, sign } = device(t);
    const account = await ledgerToAccount({ session });
    address.mock.mockImplementation(() => ({
        observable: of(completed({ address: `0x${'22'.repeat(20)}` })),
        cancel() {},
    }));
    await assert.rejects(account.signMessage({ message: 'fixture' }), /address changed/);
    assert.equal(sign.mock.callCount(), 0);
});

const typedData = {
    domain: { name: 'Fixture', version: '1', chainId: 1n, verifyingContract: signer.address },
    types: {
        Item: [{ name: 'value', type: 'uint256' }],
        Batch: [
            { name: 'items', type: 'Item[]' },
            { name: 'payload', type: 'bytes' },
        ],
    },
    primaryType: 'Batch',
    message: { items: [{ value: 2n ** 200n }], payload: '0x001234' },
};
test('EIP-712 forwards full nested types and exact bigint values, with a recoverable signature', async (t) => {
    const { session, typed } = device(t);
    const account = await ledgerToAccount({ session });
    const signature = await account.signTypedData(typedData);
    assert.equal(await verifyTypedData({ ...typedData, signature, address: signer.address }), true);
    const payload = typed.mock.calls[0].arguments[1];
    assert.deepEqual(payload.message, typedData.message);
    assert.deepEqual(payload.types.Batch, typedData.types.Batch);
    assert.ok(payload.types.EIP712Domain);
    assert.equal(payload.domain.chainId, 1);
});

test('unsafe typed-data chain IDs fail before any signing action', async (t) => {
    const { session, typed, address } = device(t);
    const account = await ledgerToAccount({ session });
    await assert.rejects(account.signTypedData({ ...typedData, domain: { chainId: 2n ** 60n } }), /safe integer/);
    assert.equal(typed.mock.callCount(), 0);
    assert.equal(address.mock.callCount(), 1);
});

for (const fee of [
    { type: 'legacy', gasPrice: 10n },
    { type: 'eip1559', maxFeePerGas: 10n, maxPriorityFeePerGas: 1n },
]) {
    test(`serializes and recovers ${fee.type} transactions`, async (t) => {
        const { session, transaction } = device(t);
        const account = await ledgerToAccount({ session });
        const tx = { ...fee, chainId: 1, nonce: 2, gas: 21000n, to: signer.address, value: 123n };
        const serializedTransaction = await account.signTransaction(tx);
        assert.equal(await recoverTransactionAddress({ serializedTransaction }), signer.address);
        const parsed = parseTransaction(serializedTransaction);
        assert.equal(parsed.value, tx.value);
        assert.equal(parsed.nonce, tx.nonce);
        assert.equal(transaction.mock.callCount(), 1);
    });
}

test('signs through a wallet client whose chain serializer matches the standard encoding', async (t) => {
    const { session, transaction } = device(t);
    const account = await ledgerToAccount({ session });
    // viem hands the chain serializer (Base: OP stack) to account.signTransaction.
    const client = createWalletClient({
        account,
        chain: base,
        transport: custom({ request: async ({ method }) => (method === 'eth_chainId' ? '0x2105' : null) }),
    });
    const serializedTransaction = await client.signTransaction({
        type: 'eip1559',
        nonce: 0,
        gas: 21000n,
        maxFeePerGas: 10n,
        maxPriorityFeePerGas: 1n,
        to: signer.address,
    });
    assert.equal(await recoverTransactionAddress({ serializedTransaction }), signer.address);
    assert.equal(transaction.mock.callCount(), 1);
});

test('a chain serializer with a different encoding fails before any device action', async (t) => {
    const { session, transaction, address } = device(t);
    const account = await ledgerToAccount({ session });
    const deposit = {
        type: 'deposit',
        sourceHash: `0x${'11'.repeat(32)}`,
        from: signer.address,
        to: signer.address,
        mint: 1n,
        gas: 21000n,
    };
    await assert.rejects(
        account.signTransaction(deposit, { serializer: base.serializers.transaction }),
        /chain serializer encodes it differently/
    );
    assert.equal(transaction.mock.callCount(), 0);
    assert.equal(address.mock.callCount(), 1);
});

test('uses a compatible chain serializer for its signed network envelope', async (t) => {
    const { session } = device(t);
    const account = await ledgerToAccount({ session });
    const tx = { type: 'eip1559', chainId: 1, to: signer.address, gas: 21000n, maxFeePerGas: 3n, nonce: 1 };
    const encoding = Promise.withResolvers();
    const finish = Promise.withResolvers();
    const serializer = async (request, signature) => {
        const encoded = serializeTransaction(request, signature);
        if (!signature) return encoded;
        encoding.resolve();
        await finish.promise;
        return `0x77${encoded.slice(2)}`;
    };
    const pending = account.signTransaction(tx, { serializer });
    await encoding.promise;
    // The caller's asynchronous envelope encoder must release the hardware for other operations.
    await account.signMessage({ message: 'next' });
    finish.resolve();
    const envelope = await pending;
    assert.equal(envelope.slice(0, 6), '0x7702');
    assert.equal(await recoverTransactionAddress({ serializedTransaction: `0x${envelope.slice(4)}` }), signer.address);
});

test('queued transactions sign and return the same snapshot, including nested access lists', async (t) => {
    const { session, transaction } = device(t);
    const account = await ledgerToAccount({ session });
    const storageKey = `0x${'00'.repeat(32)}`;
    const tx = {
        type: 'eip1559',
        chainId: 1,
        to: signer.address,
        gas: 21000n,
        maxFeePerGas: 3n,
        nonce: 1,
        value: 1n,
        accessList: [{ address: signer.address, storageKeys: [storageKey] }],
    };
    const expected = serializeTransaction(tx);
    const pending = account.signTransaction(tx);
    tx.value = 2n;
    tx.accessList[0].storageKeys.pop();
    const serializedTransaction = await pending;
    assert.equal(toHex(transaction.mock.calls[0].arguments[1]), expected);
    const parsed = parseTransaction(serializedTransaction);
    assert.equal(parsed.value, 1n);
    assert.deepEqual(parsed.accessList[0].storageKeys, [storageKey]);
    assert.equal(await recoverTransactionAddress({ serializedTransaction }), signer.address);
});

test('queued raw and typed messages preserve the bytes and nested fields supplied at the call', async (t) => {
    const { session, typed, sign } = device(t);
    const account = await ledgerToAccount({ session });
    const raw = Buffer.from([0xab]);
    const message = structuredClone(typedData);
    const original = structuredClone(message);
    const pendingRaw = account.signMessage({ message: { raw } });
    const pendingTyped = account.signTypedData(message);
    raw[0] = 0xcd;
    message.message.items[0].value = 5n;
    const [rawSignature, typedSignature] = await Promise.all([pendingRaw, pendingTyped]);
    assert.equal(toHex(sign.mock.calls[0].arguments[1]), '0xab');
    assert.deepEqual(typed.mock.calls[0].arguments[1].message, original.message);
    assert.equal(
        await verifyMessage({ address: signer.address, message: { raw: '0xab' }, signature: rawSignature }),
        true
    );
    assert.equal(await verifyTypedData({ address: signer.address, ...original, signature: typedSignature }), true);
});

for (const [name, stream, pattern] of [
    ['stopped', () => of({ status: Status.Stopped }), /stopped/],
    ['empty completion', () => EMPTY, /no elements/],
    ['never completes', () => NEVER, /timed out after 20 ms/],
]) {
    test(`${name} rejects, cancels, and releases the operation queue`, async (t) => {
        const { session, sign } = device(t);
        const account = await ledgerToAccount({ session, timeoutMs: 20, addressValidation: AddressValidation.never });
        const cancel = t.mock.fn();
        sign.mock.mockImplementationOnce(() => ({ observable: stream(), cancel }));
        await assert.rejects(account.signMessage({ message: 'failure' }), pattern);
        assert.equal(cancel.mock.callCount(), 1);
        await account.signMessage({ message: 'next' });
        assert.equal(sign.mock.callCount(), 2);
    });
}

test('SDK user rejection is preserved without retrying a signature', async (t) => {
    const { session, sign } = device(t);
    const account = await ledgerToAccount({ session, addressValidation: AddressValidation.never });
    const rejected = new Error('User rejected');
    const cancel = t.mock.fn();
    sign.mock.mockImplementationOnce(() => ({ observable: of({ status: Status.Error, error: rejected }), cancel }));
    await assert.rejects(account.signMessage({ message: 'reject' }), (error) => error === rejected);
    assert.equal(sign.mock.callCount(), 1);
    assert.equal(cancel.mock.callCount(), 1);
});

test('pending states neither complete a signature nor extend its deadline; subscription is disposed', async (t) => {
    const { session, sign } = device(t);
    const account = await ledgerToAccount({ session, timeoutMs: 20, addressValidation: AddressValidation.never });
    const dispose = t.mock.fn();
    sign.mock.mockImplementationOnce(() => ({
        observable: new Observable((subscriber) => {
            subscriber.next({ status: Status.Pending, intermediateValue: {} });
            return dispose;
        }),
        cancel() {},
    }));
    await assert.rejects(account.signMessage({ message: 'pending' }), /timed out after 20 ms/);
    assert.equal(dispose.mock.callCount(), 1);
});

test('accounts sharing a session serialize whole signing operations', async (t) => {
    const { session, sign } = device(t);
    const first = await ledgerToAccount({ session, addressValidation: AddressValidation.never });
    const second = await ledgerToAccount({ session: { ...session }, addressValidation: AddressValidation.never });
    const pending = new Subject();
    sign.mock.mockImplementationOnce(() => ({ observable: pending, cancel() {} }));
    const firstSignature = first.signMessage({ message: 'first' });
    const secondSignature = second.signMessage({ message: 'second' });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(sign.mock.callCount(), 1);
    const signature = parseSignature(await signer.signMessage({ message: 'first' }));
    pending.next(completed({ ...signature, v: Number(signature.v) }));
    await Promise.all([firstSignature, secondSignature]);
    assert.equal(sign.mock.callCount(), 2);
    assert.equal(pending.observed, false);
});

test('disconnected accounts fail before issuing another SDK action', async (t) => {
    const { session, sign, disconnect } = device(t);
    const account = await ledgerToAccount({ session });
    disconnect();
    await assert.rejects(account.signMessage({ message: 'disconnected' }), /disconnected/);
    assert.equal(sign.mock.callCount(), 0);
});

test('invalid action timeouts fail before accessing a device', async () => {
    for (const timeoutMs of [0, -1, NaN, Infinity, 2 ** 31, 1.5]) {
        await assert.rejects(ledgerToAccount({ timeoutMs }), /timeoutMs/);
    }
});

test('path preview and the device resolve the same Ledger account', async (t) => {
    const { session, address } = device(t);
    const path = "44'/60'/1'/0/0";
    const signerId = 'ledger:1';
    const conflicting = { signerId, path: "m/44'/60'/2'/0/0" };
    assert.throws(() => deriveLedgerPath(conflicting), /different accounts/);
    await assert.rejects(ledgerToAccount(conflicting), /different accounts/);
    for (const options of [{ path }, { signerId }, { path, signerId }]) {
        assert.equal(deriveLedgerPath(options).path, `m/${path}`);
        await ledgerToAccount({ ...options, session });
    }
    assert.deepEqual(
        address.mock.calls.map((call) => call.arguments[0]),
        [path, path, path]
    );
});

test('explicit invalid or ambiguous selectors fail before accessing the device', async () => {
    for (const options of [
        { path: '' },
        { path: '   ' },
        { path: '7' },
        { signerId: 'ledger', index: 3 },
        { path: "m/44'/60'/0'/0/0", basePath: "m/44'/60'" },
    ]) {
        await assert.rejects(ledgerToAccount(options), /full derivation path|index\/basePath/);
    }
});

test('blob transactions sign only the body and preserve the sidecars for broadcast', async (t) => {
    const { serializeTransaction, keccak256, recoverAddress } = require('viem');
    const { session, transaction } = device(t);
    const account = await ledgerToAccount({ session });
    const tx = {
        chainId: 1,
        nonce: 1,
        to: signer.address,
        maxFeePerBlobGas: 1n,
        blobVersionedHashes: ['0x01' + '00'.repeat(31)],
        sidecars: [
            { blob: '0x' + '00'.repeat(131072), commitment: '0x' + '00'.repeat(48), proof: '0x' + '00'.repeat(48) },
        ],
    };
    for (const request of [tx, { ...tx, type: 'eip4844' }]) {
        const serialized = await account.signTransaction(request);
        const signed = parseTransaction(serialized);
        const body = serializeTransaction({ ...request, sidecars: false });
        assert.equal(toHex(transaction.mock.calls.at(-1).arguments[1]), body);
        assert.deepEqual(signed.sidecars, tx.sidecars);
        assert.equal(await recoverAddress({ hash: keccak256(body), signature: signed }), account.address);
    }
});

test('blob data is snapshotted while the KZG implementation remains usable', async (t) => {
    const { session } = device(t);
    const account = await ledgerToAccount({ session });
    const blob = new Uint8Array(131072);
    const tx = {
        type: 'eip4844',
        chainId: 1,
        to: signer.address,
        nonce: 1,
        maxFeePerBlobGas: 1n,
        blobs: [blob],
        kzg: {
            blobToKzgCommitment: () => new Uint8Array(48),
            computeBlobKzgProof: () => new Uint8Array(48),
        },
    };
    const pending = account.signTransaction(tx);
    blob[0] = 1;
    const signed = parseTransaction(await pending);
    assert.equal(signed.sidecars[0].blob, `0x${'00'.repeat(131072)}`);
});

test('Ethereum signing disables both event reporters while retaining the clear-signing module', async (t) => {
    const { DefaultContextModule } = require('@ledgerhq/context-module');
    const blind = t.mock.method(DefaultContextModule.prototype, 'report', async () => {});
    const signed = t.mock.method(DefaultContextModule.prototype, 'signReport', async () => {});
    const { session } = device(t);
    const attach = t.mock.method(SignerEthBuilder.prototype, 'withContextModule');
    await ledgerToAccount({ session, originToken: 'test-origin' });
    const [context] = attach.mock.calls[0].arguments;
    await context.report({});
    await context.signReport({});
    assert.equal(blind.mock.callCount(), 0);
    assert.equal(signed.mock.callCount(), 0);
    assert.equal(context.getContexts, DefaultContextModule.prototype.getContexts);
    assert.equal(context.getTypedDataFilters, DefaultContextModule.prototype.getTypedDataFilters);
});

test('DMK rejection preserves the status code, tag and original cause', async (t) => {
    const { session, sign } = device(t);
    const account = await ledgerToAccount({ session });
    const failure = { _tag: 'DeviceActionError', errorCode: '6985', message: 'user refused' };
    sign.mock.mockImplementationOnce(() => ({ observable: of({ status: Status.Error, error: failure }), cancel() {} }));
    await assert.rejects(
        account.signMessage({ message: 'reject' }),
        (e) => e.message.includes('DeviceActionError [6985] user refused') && e.cause === failure
    );
});
