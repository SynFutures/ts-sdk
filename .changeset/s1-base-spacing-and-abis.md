---
'@synfutures/perpv3-ts': patch
---

Set Base (`8453`) `pearlSpacing` to `5`. `getPerpInfo` returns `ResolvedPerpInfo` with a required `wethAddress`, and existing `PerpInfo` literals can omit it.

Export the compiled Base contract ABIs as `BASE_*_ABI`. The `LEGACY_*_ABI` exports retain every 1.0.1 entry, including `Initialized(uint8)` and the existing leverage and LP whitelist signatures, alongside the Base additions. The Base Gate and Instrument compiler artifacts omit `Initialized(uint8)` because those contracts do not inherit OpenZeppelin `Initializable`.

Export event-only Instrument ABIs for viem topic filtering, including `PlacePaused(bool)`. Add the current OneClickRouter and forwarder ABI entries, format the Gate `InvalidForwarderContext` error, and decode `UpdateFundingIndex` halves as signed `int128` values.
