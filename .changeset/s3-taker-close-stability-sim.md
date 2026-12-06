---
'@synfutures/perpv3-ts': patch
---

Fix taker trade, position close/adjust, cross-limit order boundary, and Base stability-fee simulations:

- Keep zero-slippage `SHORT` trade limit ticks at exact tick boundaries (`tick = 0` at `1.0` WAD) instead of adding an unconditional `+ 1` tick offset.
- Round positive pulled margin up to whole quote-token atoms (`LibAccount.pullMargin`), separate `Position.equity(..., true)` from `Position.maxWithdrawable`, add explicit `reduceOnly` close mode without re-targeting `userSetting.leverage`, and enforce `ForbidNegativeAdjust` and `PositionBankrupt`.
- Advance AMM funding indices and realize perpetual funding plus social loss in `AdjustInput`, enforcing `PositionNotExist`.
- Compute the tighter `limitTick` before margin sizing in `CrossLimitOrderInput`, validate quoted strike against `limitPrice`, and add opt-in `allowMarketOnly` / `simulateWithInquire` support when `baseQuantity <= sizeToTarget`.
- Use contract-exact `wdivUp(max - min, min(fair, benchmark))` deviation math and branch-aware Base `stabilityFee` evaluation (`stabilityFeeRatioParam` undefined vs `0n` vs active polynomial) with default `limitStabilityFeeRatio = 0`.
