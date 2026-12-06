---
'@synfutures/perpv3-ts': patch
---

Normalize native token aliases to `GATE_NATIVE_TOKEN_ADDRESS` when encoding Gate deposits and withdrawals. Gate transaction parsers display the sentinel as native ETH without querying ERC-20 metadata. Direct native deposits send ETH, and delegated native withdrawals use zero transaction value. Delegated native deposits remain unsupported.

Preserve `route: 'router'` (`subAccountAddress: Address`) exclusively for the 1.0.1 Gelato relay router so `route.route === 'router'` narrowing remains non-breaking, and add `route: 'oneClick'` (`OneClickRouterRoute`) to encode `OneClickRouter.execute` across Gate and Instrument `*For` calls, including separate `tradeFor` and `placeFor` calls for cross-limit orders. The legacy `route: 'for'` cross-limit order continues to return an inner `Instrument.multicall` for external Gelato wrappers.

Add optional `referralCode` and Base `limitStabilityFeeRatio` packing. Referral codes contain two one-byte prefix fields and a six-byte UTF-8 channel.
