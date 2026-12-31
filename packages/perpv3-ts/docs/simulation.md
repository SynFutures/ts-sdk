# Simulation inputs and units

Simulation consumes a `PairSnapshot`, explicit user settings and, where required,
a quotation. It computes contract parameters and a predicted result without
sending a transaction. See the [quick start](../README.md#simulate-a-trade) for a
complete trade example.

| Input                                           | Purpose                                                        |
| ----------------------------------------------- | -------------------------------------------------------------- |
| `TradeInput`                                    | market trade or close simulation with a size-matched quotation |
| `PlaceInput`                                    | limit order placement                                          |
| `CrossLimitOrderInput`, `ScaledLimitOrderInput` | composite limit order strategies                               |
| `AddInput`, `RemoveInput`                       | range liquidity changes                                        |
| `AdjustInput`                                   | margin and leverage adjustments                                |

The exported constructor and `simulate` signatures are the reference for each
input's required snapshot, quotation and settings. Do not reuse a quotation for
a different signed size or combine unrelated snapshot heights.

## Units and validation

Contract amounts and exact arithmetic use `bigint`. Simulation size, prices and
ratios use the units specified by their types, frequently 18-decimal WAD. Token
transfers use the token's native decimals. Convert explicitly at the boundary;
do not pass a display number or assume a six-decimal token uses WAD on-chain.

`Side` expresses direction; signed size is positive for long and negative for
short. `PERP_EXPIRY` selects perpetuals; dated futures use their expiry timestamp.
`UserSetting` owns deadline, slippage, leverage and mark-price buffer choices.
Input and snapshot validation reports invalid parameters or simulation failures.
A successful simulation does not establish current allowance, wallet balance or
execution success after state changes.

## Base limit orders and liquidity

Base snapshots assume the upgraded order and liquidity checks. RPC and HTTP
queries carry the chain ID into the snapshot. When constructing a snapshot
manually, pass `chainId: 8453` for Base. If omitted, the SDK recognizes the
legacy Base Gate address. It does not detect the deployed implementation.

`PlaceInput` takes the larger of the entry margin and the margin at the mark
plus any loss from filling the entire order at its limit price. The same rule
applies to the resting leg of a cross-limit order. `ScaledLimitOrderInput`
splits the signed size first and rounds each deposit up to whole quote-token
units at the token's native precision. Sum the successful legs for the estimated
total. The batch transaction encodes leverage, so this estimate can change with
the mark before execution. The single-order buffer does not apply to batches.

`AddInput` requires a positive mark within the aligned range, including both
endpoints (`AddMarkOutOfRange`). A range that covers the mark can replenish
liquidity even when the distance between fair and mark exceeds the mark times
the initial margin ratio. The SDK never widens the range to include the mark.
Limit orders and margin withdrawals retain their own price deviation checks.

## Margin withdrawals

This preview assumes `Oyster.adjust` debits the amount credited to Gate. Earlier
deployments can debit more than Gate receives. Confirm the contract behavior for
each market before adopting the preview. The SDK does not detect it automatically.

`AdjustParam.net` and `TradeParam.amount` carry the signed request after validation.
When a position stays open, the projected withdrawal is capped by `amm.involvedFund`
and rounded down to whole quote-token units. For a request of 10 USDC with 3 USDC
available, the request stays at −10 USDC and the projected margin falls by 3 USDC.
Use `postPosition` to calculate leverage. For consecutive margin adjustments,
pass both `postPosition` and `updatedAmm` into the next snapshot. The change in
`involvedFund` gives the signed transfer for that adjustment, excluding funding
and social loss.

## From simulation to execution

Use the encoders from `/utils` to pack simulation parameters, then the typed
request builders from `/frontend` to select the contract method and arguments.
Instrument, gate, router and token builders keep each ABI's write methods and
argument tuples. Calldata encoders depend on function name and arguments, without
requiring unrelated transaction-envelope fields.

`contractCallEncoder` builds account, instrument and token transaction parameters
for frontend consumers. Relay options require the corresponding trader/router
addresses. Keep sender, beneficiary and target contract distinct.
See [transaction execution](transactions.md) for receipt and diagnostic handling.

For Gelato, pass `{ route: 'router', traderAddress, routerAddress, subAccountAddress }`.
For OneClickRouter, pass `{ route: 'oneClick', traderAddress, routerAddress }`.
