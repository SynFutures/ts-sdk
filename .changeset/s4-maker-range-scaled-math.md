---
'@synfutures/perpv3-ts': major
---

Align LP range and scaled limit order simulations with on-chain behavior.

Breaking change for TypeScript consumers of `ScaledOrderDetail`: `detail.simulation.order.nonce` is now `number | undefined`. In 1.x, an unread nonce was reported as zero. Check `nonce !== undefined` before passing it to `Order.packKey` or another number-only API. Zero is a valid observed nonce. For a known nonce, pass the aligned ticks as `pearlTicks` to the RPC snapshot query for the same trader and simulate against that snapshot.

- Keep contract-exact `LibMath` conversions for sizing and use display prices for aligned limit order targets. Display prices round-trip through `wadToTick` except at `MAX_TICK`, where `MAX_PRICE_WAD` maps to `MAX_TICK - 1`.
- Verify LP calldata deltas against the `16096` cap before outward range alignment. `Range` uses signed position math and checks both edges when computing minimum margin. Removing liquidity rejects an unavailable mark price before applying funding and social loss.
- Simulate batch orders with contract margin sizing and check all margins for `uint128` overflow before previewing individual placements. Reject unavailable mark prices, count filled but unclaimed orders toward the 30-slot cap, and let a new nonce reuse their ticks. Compute `minBase` from half-up size rounding and return the exact `batchPlaceParam` for signing.
