---
'@synfutures/perpv3-ts': major
---

Set Base (`8453`) `pearlSpacing` to `5`. `getPerpInfo` returns `ResolvedPerpInfo` with a required `wethAddress`, and existing `PerpInfo` literals can omit it.

Calldata encoders still accept `{ address, version }`. When reading `instrument` from a `MarketOrderEncodingParam`, check `'version' in instrument` before accessing `instrument.version`. A network-based deployment carries `chainId` instead.

Select deployed contracts with `getABI(chainId, contractName)` or pass `{ chainId, address }` to a calldata encoder. Base uses the current Observer. `BASE_LEGACY_OBSERVER_ABI` describes the historical Base Observer. Pass `{ chainId: 8453 }` to `createInstrumentParser` to decode Base receipts, including the six-field `UpdateParam`. The `LEGACY_*_ABI` exports preserve all 243 published Config, Gate, Instrument, and Observer entries and add Base entries with distinct names. Calls by bare name in ethers v5 remain unambiguous, including `setLeverage`, `isAuthorizedLp`, and `setLpWhiteList`. Use the Base exports for the compiled leverage and per-quote LP signatures.

Export event-only Instrument ABIs for viem topic filtering, including `PlacePaused(bool)`. The legacy tables and event-only exports are static literals so single-export browser bundles can drop unused ABIs. Add the current OneClickRouter and forwarder ABI entries, format the Gate `InvalidForwarderContext` error, and decode `UpdateFundingIndex` halves as signed `int128` values.
