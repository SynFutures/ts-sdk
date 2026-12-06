---
'@synfutures/perpv3-ts': patch
---

Export `GATE_NATIVE_TOKEN_ADDRESS` (`0x1d6B1d2AD091bec4aAe6A131C92008701531FdaF`), normalize native token aliases (`zeroAddress`, `0xEeee...`, `0x1d6B...`) before packing `Gate.deposit` and `Gate.withdraw` while rejecting nonpayable delegated native `depositFor`, add optional `referralCode` and Base `limitStabilityFeeRatio` bit-packing, and encode delegated router transactions via `OneClickRouter.execute` by default (including `encodeCrossLimitOrder` `[tradeFor, placeFor]` so Monad avoids `Instrument.multicall`'s `NotAllowedViaHandler()`), keeping legacy `GelatoRelayRouter` opt-in via `routerType: 'gelato'`.
