# @synfutures/perpv3-ts

## 1.0.1

### Patch Changes

- 0af2c3e: Use `@synfutures/viem-kit@1.0.0` for queries, parsers and transaction helpers. Applications that import the kit directly should update their imports to the same package so both resolve the same client and parser classes. Ledger users can install the optional `@synfutures/viem-ledger@1.0.0` adapter.

## 1.0.0

### Major Changes

- 3c196bf: Migrate the SDK to the refactored `@derivation-tech/viem-kit` 1.0 API and remove legacy helpers.

    - Node.js 22 or newer is required, matching viem-kit.
    - Contract parsers use viem-kit's typed parser API. Transaction and event descriptions use
      ABI-inferred arguments, and decoded contract errors fall back to viem-kit's formatting
      unless a parser defines a custom message. Legacy parser compatibility is removed.
    - Build write requests inline as `TypedWriteRequest` objects with the ABIs from
      `@synfutures/perpv3-ts/abis`. `contractCallEncoder` keeps its encoding methods.
    - `splitSignature` and the direct `@noble/curves` dependency are removed. Use viem's
      `parseSignature`; for contracts that expect a traditional `v`, pass `yParity + 27`.
      ERC-20 permit calldata normalizes recovery values 0/1 to 27/28 and rejects other values.
    - Removed exports: `bigIntObjectCheckByKeys`, the `*_BIGINT_KEYS` lists and
      `decodeTradeWithStabilityFeeParam`. API decoders now convert integer fields themselves.
    - Free helper functions moved to module methods:

    | Removed helper family    | Replacement                 |
    | ------------------------ | --------------------------- |
    | MM helpers               | `MarketMakerModule` methods |
    | signed market helpers    | `MarketModule` methods      |
    | public portfolio helpers | `PublicModule` methods      |
    | token helpers            | `TokenModule` methods       |
    | history helpers          | `HistoryModule` methods     |
    - MM instrument `minMarginAmount` and `tip` are `bigint`, matching their decoded values.
    - WebSocket `TradeItem` drops the duplicated `instrument` field; use `instrumentAddress`. It
      adds the `trader` address sent by the server, which is absent when the server sends it
      empty. Trade items must carry their own `chainId`, `instrumentAddress` and `expiry`; the SDK
      no longer copies them from the message.
    - Retired ABC deployment defaults are removed; demos require explicit execution settings.
    - The default HTTP and public WebSocket endpoints move from `mainnet-api.monday.trade`, which
      lists no perpetual markets, to the Base deployment at `base-api.synfutures.com`. To keep
      another deployment, set `baseUrl` and the WebSocket URL (`wsOptions.url` in the `PerpClient` constructor options, or
      `url` on `PublicWebsocketClient`).
    - API request and response types follow the server contract. The server has no order-book
      `depth` parameter: `FetchMmOrderBookInput.depth` is removed, and `MmOrderBookSubscribeParams`
      is replaced by `OrderBookSubscribeParams`. `FetchFuturesPairKlineChartInput.endTime` and
      `FetchMmKlineInput.interval` are required. History `typeString` unions list the values the
      server sends: trades use `Market`, `Limit`, `Liquidity`, `Liquidation` or `Taker Over`,
      orders use `filled` or `cancelled`, and liquidity events use `add` or `remove`.
      `MarketFromApi.info.beacon` is optional, and `AmmFromApi.status` and
      `SettingFromApi.quoteParam.qtype` use the `Status` and `QuoteType` enums.
      `PortfolioFromApi.position` is the single optional position the server sends, not an array.

    - Pass named `deadlineSeconds`, `slippageBps` and `leverageWad` to `UserSetting`. Choose `ticks` or `pricesWad` for scaled orders.
    - Select the ABI by contract version. Use the Gate deployment descriptor from `getPerpInfo` in deposit and withdrawal encoders. The Base deployment pairs a current Observer with a legacy Gate.
    - Select a `direct`, `for` or `router` transaction route. Pass a signed permit directly to `encodePermit`. Regular approvals use `encodeApprove`.
    - Explicit block reads require RPC. RPC order books use the context block for every depth level. An account-free snapshot has a null quote state, and estimated prices expose their source.
    - API configuration accepts native fetch options. Signed module availability is explicit on `PerpClient.market` and `PerpClient.mm`. Each client owns its WebSocket unless a shared client is passed explicitly.
    - Wire normalization and HTTP URL helpers are internal. MM endpoints validate rows and pagination before exposing typed results.

    Liquidity limits include the observed AMM tick at zero slippage. Limit order ranges and single-tick checks share the same aligned price bounds. Scaled order simulations report the minimum total for their allocation ratios and expose per-level failures alongside the existing order slots. Observer snapshots use a single contract read and work with viem clients without chain metadata.

### Patch Changes

- 3c196bf: Build the SDK with TypeScript 7 and tsdown. Node ESM and CommonJS consumers share
  the same constructors across public entry points, including errors used with
  `instanceof`. Bundlers can still select the ESM browser entry points.

    HTTP requests use native `fetch`. The SDK uses viem 2.58.7 and accepts ws ^8.23.0
    as an optional peer. Expiry formatting uses native UTC dates.

- 3c196bf: Reject malformed data instead of substituting defaults.

    - HTTP and on-chain query payloads fail with an error that names the field when a required
      value is missing or has the wrong shape. Integers are decoded exactly, and unknown enum
      values such as an unsupported order status are rejected. Explicit zero values, such as
      zero funding hours, are preserved.
    - WebSocket stream payloads are validated before typed subscribers see them. Addresses must
      be 20-byte hex values and empty strings are no longer read as zero. A rejected payload is
      reported through `onInvalidStreamData`, whose event now includes the decoding `error`; raw
      subscribers still receive it.
    - A trades message is rejected as a whole when any item is malformed or belongs to a different
      chain, instrument or expiry than the message, instead of silently dropping that item. An
      item whose `trader` the server sends as `""` is delivered without `trader`.
    - Order-book depths whose `bids` or `asks` are `null` decode as empty sides. The server sends
      `null` for empty ratios, so typed order-book subscribers previously received no updates.
    - WebSocket clients ignore events from obsolete sockets and keep a wire subscription until
      its last local subscriber leaves, including overlapping trade pairs.
    - Packed parameters reject integer and address overflow before encoding; signed 48-bit
      conversion is corrected. Trade quotations must match the trade, cancel batches must have a
      valid size, and frontend trade prices serialize as unsigned WAD integer strings.
    - RPC order books and frontend depth charts share exact bigint depth traversal. Empty
      liquidity yields empty chart sides, and invalid chart pagination is rejected.
    - Automatic HTTP retries apply only to read-only requests.
    - HTTP responses with a non-zero `code` throw a `SynfError` carrying the server `msg`
      instead of resolving to empty data, and HTTP error messages read the server `msg` field.
    - HTTP order books read the server's `baseSize` into `baseQuantity`, which was previously
      always undefined, and decode `null` sides as empty. The on-chain context query keeps raw
      integers that the server sends as JSON numbers exact instead of rounding them. A market
      without a beacon no longer fails instrument decoding. Market pair info sends the
      `instrument` parameter, and the portfolio list uses `/v4/public/market/portfolio`. Portfolio
      lists decode the server's single position object, treat its empty struct as no position and
      read `null` lists as empty, so the on-chain context no longer fails for a trader without
      portfolios. Instrument feeder sources and AMMs, depth tick ids and gate and MM wallet
      portfolios also read `null` as empty. A non-JSON error page on the on-chain context query
      stays an HTTP error, so it is retried and reports its status.
    - History responses reject unknown `typeString` and `side` values.
    - A topic whose WebSocket SUBSCRIBE the server rejects is subscribed again by the next
      subscribe call or reconnect.

    - Limit-order collateral and batch leverage use the contract's full unsigned 128-bit range.
    - MM ticker queries return an array for both a single symbol and the full market. Account
      history downloads request the backend's download page size.
    - Malformed HTTP 200 envelopes throw. Explicit null data remains valid for nullable endpoints.
    - Trade subscriptions share a server topic across initial snapshot limits. Multichain common
      subscriptions use separate sockets to identify market-list updates without a chain ID.
    - API-backed simulation snapshots read the Observer once so quotations, prices and account state share one block.
    - Market candles validate timestamps, prices and volumes before exposing the opening timestamp alias.
    - The market list and pair detail validate token, pricing and funding fields while preserving exact decimal strings.
    - User volume details expose per-instrument volume and token information. A null details list from an empty account decodes to an empty array.
    - Market candle requests normalize instrument addresses so checksum and lowercase forms select the same indexed candles.
    - Token amounts in parsed descriptions use labeled base units when token precision is unavailable.
    - Each market-list WebSocket row validates its declared optional fields before typed dispatch.
    - Notional quotes through `PerpClient.market.fetchFuturesInstrumentInquireByNotional` use the client's configured base URL and fetch implementation.

## 0.2.9

### Patch Changes

- f1f9dff: Honor a caller-supplied HTTP client in `fetchFuturesInstrumentInquireByNotional`. Calls that omit the client continue using the default API endpoint.

## 0.2.7

### Patch Changes

- fb7dc0b: Expose portfolio orderInfo oid/orderId fields in WS stream types

## 0.2.6

### Patch Changes

- c6aa4c1: perpv3-ts: add impermanent loss helper and fix depth chart

## 0.2.5

### Patch Changes

- Export missing helpers via existing subpath exports. Replace exported const enum types (Side, Status, Condition, QuoteType) with normal enum so consumers with isolatedModules: true can access enum values.

## 0.2.4

### Patch Changes

- Bump deps

## 0.2.3

### Patch Changes

- Fix MM API request signing when query params need percent-encoding (e.g. symbol=BTC/USDC).

## 0.2.2

### Patch Changes

- Update base observer address

## 0.2.1

### Patch Changes

- • For orderbook, should the server push a full snapshot of the latest orderbook immediately
  • For trades, should the server push a batch of recent historical trades, before streaming new trade events

## 0.2.0

### Minor Changes

- Added `trades` subscription support to the WebSocket API
- Renamed `OrderBookLevel.baseQuantity` to `baseSize` and `OrderBookLevel.quoteQuantity` to `quoteSize`.

## 0.1.17

### Patch Changes

- @derivation-tech/viem-kit@0.0.3

## 0.1.16

### Patch Changes

- Update perp info

## 0.1.15

### Patch Changes

- Add moand testnet perp info

## 0.1.14

### Patch Changes

- Update api
- Updated dependencies
    - @derivation-tech/viem-kit@0.0.2

## 0.1.13

### Patch Changes

- First publish
- Updated dependencies
    - @derivation-tech/viem-kit@0.0.1
