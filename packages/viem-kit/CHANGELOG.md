# @synfutures/viem-kit

Version 1.0.0 continues `@derivation-tech/viem-kit@1.0.0` in the SynFutures namespace. The entries below document that original package. Earlier `@synfutures/viem-kit` releases through 0.0.3 have a separate history.

## 1.0.0

### Major Changes

- 6be0cef: Typed, viem-first transaction and parser APIs. Requires Node.js 22 or newer.

    Migration:

    - Transactions: replace `TxRequest` with `TypedWriteRequest<TAbi, TFunctionName>`. Replace `sendTxWithLog(publicClient, walletClient, kit, request)` with `kit.sendTx(walletClient, request, options)` for a receipt, or `sendContractTransaction(context, request, options)` for the hash, receipt and diagnostics. Put gas, fee and nonce overrides in the request and receipt settings in `options.wait`. Call `assertTransactionSuccess` where a reverted receipt must throw. Move description logging from `onSent` to `onDescription`; CLI callers that need diagnostics await `sent.diagnostics`.
    - Errors: submission failures throw `TransactionSubmissionError` with `phase` (`prepare`, `sign`, `send`) and `outcome` (`not-sent`, `unknown`). Treat `unknown` as possibly broadcast and reconcile before retrying. For contract writes, `cause` is viem's `ContractFunctionExecutionError`. A JSON-RPC wallet rejection is `sign` / `not-sent`; a failure after a local account's raw broadcast stays `send` / `unknown` and carries the transaction `hash` for legacy, EIP-2930, EIP-1559 and EIP-7702 transactions, including those signed with an OP-stack, Celo or zkSync chain serializer. Receipt waits throw `TransactionReceiptError` or `TransactionReplacementError`. Decode errors with `decodeContractError` and format them with `formatContractError`; the legacy root error extraction export is removed.
    - Batches: call `batchSendLocalTransactions(publicClient, [{ walletClient, request: defineWriteRequest(...) }], { hooks, wait })`. Nonces are allocated per call from the pending count; the shared `nonceManager` option is removed.
    - Parsers: use `ContractParser<TAbi>` or `createContractParser`. Replace `createParserRegistry()` with `new ParserRegistry(defaultParser)` and `kit.resolveParser(address)` with `kit.getParser(address)`. `RegisteredParser` is removed. Logs from addresses without an event parser are skipped instead of reported as parse errors.
    - ChainKit: construct with `new ChainKit(chain, { publicClient, wrappedNativeToken, addressNames })` instead of assigning `kit.publicClient` or mutating `WRAPPED_NATIVE_TOKENS`. `wrappedNativeToken: null` disables wrapped-native metadata; handle a missing `wrappedNativeTokenInfo`.
    - Node tooling moves to `@derivation-tech/viem-kit/node`: `getAccount`, `expandSignerIdPattern`, address resolution, `ArtifactHelper`, `deployArtifact` and `deployBytecode`. `FoundryHelper` is removed; use `ArtifactHelper`. Deployment `confirmations` is removed; use `wait.confirmations` (default 2).
    - Removed: the ABC testnet (`abctest`, `./chains`), token defaults for Goerli, Berachain bArtio and local chain 31337, and the `waitForParsedReceipt` / `diagnoseReceipt` exports.
    - Behavior: balance multicall helpers reject failed calls instead of returning zero. Artifact linking requires exact 20-byte addresses and source-qualified mappings for libraries that share a name. `LoggerFactory.setLogger` overrides a name at every log level. A request `dataSuffix` replaces the wallet client's default suffix, as in viem. `deployArtifact` and `deployBytecode` append the wallet's `dataSuffix` once, after the constructor arguments. Without a request or kit chain, transactions use the wallet client's chain, including its serializers, before the public client's.
    - `getAccount` caches software accounts per `ChainKit`. Ledger lookups reacquire the account on each call. Concurrent requests for the same path on the same kit share one lookup. A device returning a different address for an existing signer binding is rejected.

    - Batch native and ERC-20 balances use one block across assets and pages and accept an explicit block number.
    - Token metadata exposes independently available symbol, name and decimals. Check each field before use.
    - Deployment artifacts require creation bytecode and use only its creation link references.
    - Node import and require share error classes, logger state and chain registries across public entries.
    - Built-in token tables, lists and entries are read-only. Register overrides on a ChainKit instance.
    - ChainKit and wrapped-native writes reject nonzero fractional base units. Extra trailing zeroes remain valid.

    Deployments require a source-qualified library address for each same-named library in a compiler artifact. Unique library names still accept a short mapping.

### Patch Changes

- Updated dependencies [6be0cef]
    - @derivation-tech/viem-ledger@1.0.0

## 0.2.2

### Patch Changes

- `ChainKitRegistry.for()` accepts case-insensitive chain names and prefers an exact match.

## 0.2.1

### Patch Changes

- Fix monad testnet WMON and USDC address

## 0.2.0

### Minor Changes

- update version

### Patch Changes

- Updated dependencies
    - @derivation-tech/viem-ledger@0.2.0
