---
'@synfutures/perpv3-ts': patch
---

Fix taker trade, close and adjust, cross-limit order, and Base stability fee simulations.

- Keep zero-slippage `SHORT` trade limit ticks at exact tick boundaries (`tick = 0` at `1.0` WAD) instead of adding an unconditional `+ 1` tick offset.
- Round positive margin pulls up to quote-token atoms, distinguish `Position.equity(..., true)` from `Position.maxWithdrawable`, and enforce `ForbidNegativeAdjust` and `PositionBankrupt`. Automatic close sizing accounts for fees at the allowed limit. Automatic sizing uses the quoted notional for the directional no-limit sentinels.
- Advance AMM funding using the contract’s fair price and realize perpetual funding and social loss in `AdjustInput`, enforcing `PositionNotExist`.
- Resolve the tighter cross-limit tick before margin sizing. Opt-in market-only execution reuses the quote at equality and requires a block-pinned RPC re-quote or explicit same-block quotation for smaller orders. Check both AMM and oracle prices when validating a replacement quote.
- Load Base’s packed stability fee setting from RPC at the snapshot block and preserve it in API snapshots. Evaluate deviation and total fee bounds with contract arithmetic, and carry `limitStabilityFeeRatio` from simulation into calldata with the default of zero.
