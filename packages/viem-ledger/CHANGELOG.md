# @synfutures/viem-ledger

Version 1.0.0 continues `@derivation-tech/viem-ledger@1.0.0` in the SynFutures namespace. The entries below document that original package. Earlier `@synfutures/viem-ledger` releases through 0.0.4 have a separate history.

## 1.0.2

### Patch Changes

- 21d8553: Bundle usb@2.19.2 inside `@ledgerhq/device-transport-kit-node-hid` (includes the node-usb#962 hotplug callback cleanup fix) and assert bundled `usb` parity in consumer verification.

## 1.0.1

### Patch Changes

- 9616b4b: Bundle ws@8.23.0 to resolve CVE-2026-140009 and update consumer verification override.

## 1.0.0

### Major Changes

- 6be0cef: Migrate from LedgerJS to the Device Management Kit, Ethereum Signer Kit and Node HID transport. Requires Node.js 22 or newer.

    Migration:

    - Replace the `transport` option with a caller-owned `session: { dmk, sessionId }`, or keep default USB discovery. Call `disconnectLedger()` to close the helper-owned connection; injected sessions stay caller-owned.
    - Accounts are no longer cached; reuse an account object to keep its address confirmation. Address confirmation rejects a changed device account before signing.
    - Signing snapshots transaction payloads, raw message bytes and EIP-712 values before they enter the device queue. Device actions run serially with a timeout and no automatic retry. EIP-712 sends the full structured data and rejects domain chain IDs outside the safe integer range. `signMessage` encodes a string as UTF-8. Pass `{ raw: hex }` to sign the bytes it represents.
    - A chain serializer must produce the standard unsigned Ethereum signing payload. A compatible serializer receives the device signature and produces the final signed envelope. Transactions with a different unsigned encoding, such as OP-stack deposits, are rejected before signing.
    - Path components and `LEDGER_INDEX` reject malformed, fractional and out-of-range values instead of falling back to account zero.
    - Explicit paths must be full derivation paths. Choose the `index`/`basePath` form or the `signerId`/`path` form. When both `signerId` and `path` are supplied, they must resolve to the same account.
    - EIP-4844 signatures cover the transaction body. The returned network transaction retains its blob sidecars.
    - Transaction and typed-data signing disable signing-event reports. Clear-signing metadata lookups still use the application’s optional origin token.
    - Linux discovery selects the APDU interface on multi-interface devices. Reopening after a lost DMK session creates a fresh connection, and device errors include available status codes.
    - The `session` option needs modern TypeScript module resolution for the Ledger SDK package exports.

    The adapter bundles its locked Ledger SDK dependencies so consumers get the audited UUID and WebSocket implementations on a clean install.

## 0.2.1

### Patch Changes

- The LedgerJS adapter fell back to blind signing when clear-signing metadata was unavailable. If the device rejected supplied metadata with `0x6a80`, the adapter retried without that metadata.

## 0.2.0

### Minor Changes

- update version
