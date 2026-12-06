---
'@synfutures/perpv3-ts': patch
---

Normalize native token aliases to `GATE_NATIVE_TOKEN_ADDRESS` when encoding Gate deposits and withdrawals. Gate transaction parsers display the sentinel as native ETH without querying ERC-20 metadata. Direct native deposits send ETH, and delegated native withdrawals use zero transaction value. Delegated native deposits remain unsupported.

Router routes with a `subAccountAddress` keep the 1.0.1 Gelato behavior. Routes without a subaccount use `OneClickRouter.execute`, which sends cross-limit orders as separate `tradeFor` and `placeFor` calls. The legacy `route: 'for'` cross-limit order returns an inner `Instrument.multicall` for external Gelato wrappers.

Add optional `referralCode` and Base `limitStabilityFeeRatio` packing. Referral codes contain two one-byte prefix fields and a six-byte UTF-8 channel.
