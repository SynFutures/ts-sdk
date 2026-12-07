---
'@synfutures/perpv3-ts': patch
---

Normalize native token aliases to `GATE_NATIVE_TOKEN_ADDRESS` when encoding Gate deposits and withdrawals. Gate transaction and `Deposit`/`Withdraw` event parsers display the sentinel as native ETH without querying ERC-20 metadata. Direct native deposits send ETH, and delegated native withdrawals use zero transaction value. Delegated native deposits remain unsupported.

Preserve `TransactionRoute` (`'direct' | 'for' | GelatoRouterRoute`) with `route: 'router'` (`subAccountAddress: Address`) unchanged for 1.0.1 exhaustive and discriminant narrowing compatibility, and export `CalldataRoute = TransactionRoute | OneClickRouterRoute` (`route: 'oneClick'`) to encode `OneClickRouter.execute` across Gate and Instrument `*For` calls, including separate `tradeFor` and `placeFor` calls for cross-limit orders. The legacy `route: 'for'` cross-limit order continues to return an inner `Instrument.multicall` for external Gelato wrappers.

Add optional `referralCode` and Base `limitStabilityFeeRatio` packing and round-trip decoding (`decodeTradeParam`, `decodePlaceParam`, `decodeAddParam`, `decodeBatchPlaceParam`). Referral codes contain two one-byte prefix fields and a six-byte UTF-8 channel.
