---
'@synfutures/perpv3-ts': patch
---

Align LP range, scaled limit order (`batchPlace`), and `LibMath` conversions with on-chain contracts:

- Separate contract-exact `sqrtX96ToWad`, `wadToSqrtX96` (`MAX_PRICE_WAD` bound + single `mulDiv` before `sqrt`), and `sqrtX96ToTick` (`<= MAX_SQRT_RATIO`) from display round-trip helpers (`sqrtX96ToDisplayWad`, `tickToDisplayWad`).
- Use signed `wmulInt` without unconditional `- 1n` in `Range.toPosition`, enforce asymmetric `Range.minMargin` across both `tickLower` and `tickUpper` with quote-decimal rounding and forward `calcEntryDelta` verification, and enforce `updateAmmFundingIndex`, `TICK_DELTA_MAX (16096)`, `RangeOccupied`, `RangeFull (30)`, `AddTrivial`, and `RemoveInput` funding/socialLoss realization + `PositionBankrupt`.
- Align `ScaledLimitOrderInput.simulate` with `Broker.calcBatchPlaceOrders` (`wmulInt` sizing, no mark-price buffer, `pullMargin` atom rounding) and `Instrument._batchPlace` sequential `try/catch` evolution (`OrderOccupied`, `OrderFull (30)`), returning the exact `batchPlaceParam` payload for signing.
