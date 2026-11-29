import type { Address } from 'viem';
import { DEFAULT_PUBLIC_WS_URL } from './constants';
import {
    attachWebSocketListener,
    buildWebSocketHeaders,
    createWebSocket,
    extractWebSocketMessageText,
    normalizeWebSocketCloseEvent,
    WS_READY_STATE,
    type WebSocketFactory,
    type WebSocketLike,
} from './websocket/transport';
import {
    buildPublicWsRequest,
    buildWsRequestParams,
    wsTopicKey,
    wsTopics,
    buildWsRequestResultEvent,
    isPublicWsAckMessage,
    isPublicWsStreamMessage,
    type PendingPublicWsRequest,
    type PublicWsAckMessage,
    type PublicWsRequestMethod,
    type PublicWsRequestResultEvent,
    type PublicWsStreamMetadata,
    type PublicWsWireMessage,
    type PublicWsWireStreamMessage,
} from './websocket/protocol';
import {
    decodeCommonStreamData,
    decodeInstrumentBasicInfoStreamData,
    decodeInstrumentStreamData,
    decodeKlineStreamData,
    decodeOrderBookStream,
    decodePortfolioStreamData,
    decodeTradesStreamData,
    mergeStreamMetadata,
} from './websocket/normalizers';
import { parseOptionalNumber } from './codecs';
import {
    PublicWsSubscriptionRegistry,
    type RawSubscriptionRecord,
    type StreamHandler,
    type TradesSubscriptionRecord,
} from './websocket/subscriptions';
import type { BlockInfo } from '../types';

export type {
    PublicWsAckMessage,
    PublicWsRequestMethod,
    PublicWsRequestResultEvent,
    PublicWsStreamMetadata,
    PublicWsWireMessage,
    PublicWsWireStreamMessage,
} from './websocket/protocol';

// ---------------------------------------------------------------------------
// Stream payloads
// ---------------------------------------------------------------------------

export type GenericStreamData = Record<string, unknown>;

export type OrderBookStreamData = {
    chainId: number;
    instrument: Address;
    expiry: number | string;
    depths: Record<string, OrderBookDepth>;
};

export type PortfolioStreamType = 'order' | 'range' | 'position' | 'gate';
export type PortfolioOrderInfo = {
    /**
     * Packed order key (tick + nonce) for limit orders (decimal string from WS).
     */
    oid?: string;
    /**
     * Client order ID (used for /orderId API).
     */
    orderId?: string;
    /**
     * Order update type (e.g. 'placed', 'canceled').
     */
    type?: string;
};
export type PortfolioStreamData = {
    chainId?: number;
    userAddress: Address;
    instrument?: Address;
    expiry?: number | string;
    type: PortfolioStreamType;
    orderInfo?: PortfolioOrderInfo;
};

export type KlineStreamData = {
    chainId: number;
    instrument: Address;
    expiry: number | string;
    interval: string;
    open?: number;
    high?: number;
    low?: number;
    close?: number;
    baseVolume?: number;
    quoteVolume?: number;
    volumeUSD?: number;
    timestamp?: number;
    startTime?: number;
    endTime?: number;
};

export type InstrumentStreamData = {
    chainId: number;
    instrument: Address;
    symbol?: string;
    expiry: number | string;
    markPrice?: string;
    fairPrice?: string;
};

export type InstrumentBasicInfoStreamData = {
    chainId: number;
    instrument: Address;
    expiry: number | string;
    symbol?: string;
};

export type MarketPairInfoChangedData = InstrumentStreamData;

export type MarketListItem = {
    instrumentAddr?: Address;
    expiry?: number | string;
    symbol?: string;
    fairPrice?: string;
    markPrice?: string;
    baseToken?: Record<string, unknown>;
    quoteToken?: Record<string, unknown>;
    fairPriceChange24h?: string;
    baseVolume24h?: string;
    openInterests?: string;
    tvl?: string;
    volume24hUsd?: string;
    tvlUsd?: string;
    openInterestsUsd?: string;
    longOi?: string;
    shortOi?: string;
    periods1hFunding?: Record<string, unknown>;
    last1hFunding?: Record<string, unknown>;
    fundingRatePerHour?: string;
    quoteVolume24h?: string;
    fullSymbol?: string;
    updateTime?: number;
    marketType?: string;
    poolFee24h?: string;
    maxLeverage?: number;
    spotPrice?: string;
    condition?: number;
    ammStatus?: number;
};

export type MarketListChangedData = {
    chainId: number;
    data: MarketListItem[];
};

export type BlockNumChangedData = {
    chainId: number;
    blockNum: number;
    blockTime?: number;
};

export type TradesTokenInfo = {
    address: string;
    symbol: string;
    decimals: number;
    image: string;
    price: number;
};

export type TradesStreamData = {
    chainId: number;
    instrument: Address;
    expiry: number;
    data: TradeItem[];
};

export type TradeItem = {
    id: string;
    chainId: number;
    instrumentAddress: Address;
    expiry: number;
    /** Absent when the server sends an empty trader for the item. */
    trader?: Address;
    size: string;
    balance: string;
    price: string;
    tradeFee: string;
    protocolFee: string;
    timestamp: number;
    txHash: string;
    type: string;
    symbol: string;
    baseToken: TradesTokenInfo;
    quoteToken: TradesTokenInfo;
    typeString: string;
    side: string;
    event: string;
    markPrice: string;
    fairPrice: string;
};

// ---------------------------------------------------------------------------
// Stream messages
// ---------------------------------------------------------------------------

type BaseStreamMetadata = PublicWsStreamMetadata;

type OrderBookStreamMessage = BaseStreamMetadata & {
    stream: 'orderBook';
    data: OrderBookStreamData;
};

type PortfolioStreamMessage = BaseStreamMetadata & {
    stream: 'portfolio';
    data: PortfolioStreamData;
};

type KlineStreamMessage = BaseStreamMetadata & {
    stream: 'kline';
    data: KlineStreamData;
};

type InstrumentStreamMessage = BaseStreamMetadata & {
    stream: 'instrument';
    data: InstrumentStreamData;
};

type InstrumentBasicInfoStreamMessage = BaseStreamMetadata & {
    stream: 'instrumentBasicInfo';
    data: InstrumentBasicInfoStreamData;
};

type MarketPairInfoChangedStreamMessage = BaseStreamMetadata & {
    stream: 'marketPairInfoChanged';
    data: MarketPairInfoChangedData;
};

type MarketListChangedStreamMessage = BaseStreamMetadata & {
    stream: 'marketListChanged';
    data: MarketListItem[];
};

type BlockNumChangedStreamMessage = BaseStreamMetadata & {
    stream: 'blockNumChanged';
    data: BlockNumChangedData;
};

type TradesStreamMessage = BaseStreamMetadata & {
    stream: 'trades';
    data: unknown[];
};

type RawStreamMessage = BaseStreamMetadata & {
    stream: string;
    data: GenericStreamData;
};

type KnownStreamMessage =
    | OrderBookStreamMessage
    | PortfolioStreamMessage
    | KlineStreamMessage
    | InstrumentStreamMessage
    | InstrumentBasicInfoStreamMessage
    | MarketPairInfoChangedStreamMessage
    | MarketListChangedStreamMessage
    | BlockNumChangedStreamMessage
    | TradesStreamMessage;

export type PublicStreamMessage = KnownStreamMessage | RawStreamMessage;

// ---------------------------------------------------------------------------
// Subscribe params
// ---------------------------------------------------------------------------

export interface OrderBookSubscribeParams {
    chainId: number;
    instrument: Address;
    expiry: number;
    type: 'orderBook';
}

export interface MmTradesSubscribeParams {
    chainId: number;
    /**
     * The pairs to subscribe to.
     * Example: ['pair_expiry', 'pair2_expiry']
     */
    pairs: string[];
    type: 'trades';
}

export interface PortfolioSubscribeParams {
    chainId: number;
    /**
     * Trader address (portfolio owner) to subscribe to.
     * Note: this is the on-chain beneficiary/owner address, not necessarily the tx sender.
     */
    userAddress: Address;
    type: 'portfolio';
}

export interface KlineSubscribeParams {
    chainId: number;
    instrument: Address;
    expiry: number;
    interval: string;
    type: 'kline';
}

export interface InstrumentSubscribeParams {
    chainId: number;
    instrument: Address;
    expiry: number;
    type: 'instrument';
}

export interface InstrumentBasicInfoSubscribeParams {
    chainId: number;
    instrument: Address;
    expiry: number;
    type: 'instrumentBasicInfo';
}

export interface CommonSubscribeParams {
    chainId: number;
    type: 'common';
}

export interface RawSubscribeParams {
    type: string;
    chainId?: number;
    instrument?: Address;
    expiry?: number | string;
    params?: Record<string, unknown>;
}

export type PublicWsSubscribeParams =
    | OrderBookSubscribeParams
    | MmTradesSubscribeParams
    | PortfolioSubscribeParams
    | KlineSubscribeParams
    | InstrumentSubscribeParams
    | InstrumentBasicInfoSubscribeParams
    | CommonSubscribeParams
    | RawSubscribeParams;

// ---------------------------------------------------------------------------
// Order book helpers
// ---------------------------------------------------------------------------

export interface OrderBookLevel {
    tick: number;
    price: string;
    baseSize: string;
    quoteSize: string;
    baseSum: string;
    quoteSum: string;
}

export interface OrderBookDepth {
    blockInfo?: BlockInfo;
    bids: OrderBookLevel[];
    asks: OrderBookLevel[];
}

// ---------------------------------------------------------------------------
// Client options
// ---------------------------------------------------------------------------

export type InvalidStreamDataEvent = {
    stream: string;
    message: PublicWsWireStreamMessage;
    merged: GenericStreamData;
    /** Decoding failure that names the rejected field. */
    error: unknown;
};

export interface PublicWebsocketClientOptions {
    url?: string;
    /** Custom handshake headers require a wsFactory that supports them. */
    headers?: Record<string, string>;
    wsFactory?: WebSocketFactory;
    autoReconnect?: boolean;
    reconnectDelayMs?: number;
    pingIntervalMs?: number;
    maxReconnectAttempts?: number;
    /**
     * Called with every parsed WS message (wire): stream payloads and request ACKs.
     */
    onMessage?: (message: PublicWsWireMessage) => void;
    /**
     * Called with request ACKs like `{ id, result }` for SUBSCRIBE/UNSUBSCRIBE requests.
     */
    onRequestResult?: (event: PublicWsRequestResultEvent) => void;
    onError?: (error: unknown) => void;
    /**
     * Called when a stream payload fails validation and is dropped for typed subscribers.
     * Raw subscribers still receive the merged payload.
     */
    onInvalidStreamData?: (event: InvalidStreamDataEvent) => void;
    onReconnectFailed?: (attempts: number) => void;
    onDisconnect?: (event?: { code?: number; reason?: string }) => void;
}

export interface PublicWebsocketSubscription {
    unsubscribe: () => void;
}

/**
 * Public WebSocket client for SynFutures public streams.
 * Supports orderBook, portfolio, trades, kline, instrument (incl. marketPairInfoChanged),
 * instrumentBasicInfo, common (blockNumChanged/marketListChanged), and raw fallback.
 */
class PublicWebsocketConnection {
    private readonly url: string;
    private readonly headers: Record<string, string>;
    private readonly wsFactory?: WebSocketFactory;
    private readonly autoReconnect: boolean;
    private readonly reconnectDelayMs: number;
    private readonly pingIntervalMs: number;
    private readonly onMessage?: (message: PublicWsWireMessage) => void;
    private readonly onRequestResult?: (event: PublicWsRequestResultEvent) => void;
    private readonly onError?: (error: unknown) => void;
    private readonly onInvalidStreamData?: (event: InvalidStreamDataEvent) => void;
    private readonly onReconnectFailed?: (attempts: number) => void;
    private readonly onDisconnect?: (event?: { code?: number; reason?: string }) => void;
    private readonly maxReconnectAttempts: number;

    private readonly pendingRequests = new Map<number, PendingPublicWsRequest>();

    private socket: WebSocketLike | null = null;
    private pingTimer?: ReturnType<typeof setInterval>;
    private reconnectTimer?: ReturnType<typeof setTimeout>;
    private manuallyClosed = false;
    private reconnectAttempts = 0;
    private readonly subscriptions = new PublicWsSubscriptionRegistry();

    private readonly activeTopics = new Set<string>();

    constructor(
        options?: PublicWebsocketClientOptions,
        protected readonly requestIds = { next: 1 }
    ) {
        this.url = options?.url ?? DEFAULT_PUBLIC_WS_URL;
        this.headers = buildWebSocketHeaders(this.url, options?.headers);
        this.wsFactory = options?.wsFactory;
        this.autoReconnect = options?.autoReconnect ?? true;
        this.reconnectDelayMs = options?.reconnectDelayMs ?? 1_000;
        this.pingIntervalMs = options?.pingIntervalMs ?? 30_000;
        this.onMessage = options?.onMessage;
        this.onRequestResult = options?.onRequestResult;
        this.onError = options?.onError;
        this.onInvalidStreamData = options?.onInvalidStreamData;
        this.onReconnectFailed = options?.onReconnectFailed;
        this.onDisconnect = options?.onDisconnect;
        this.maxReconnectAttempts =
            options?.maxReconnectAttempts !== undefined
                ? options.maxReconnectAttempts
                : options?.reconnectDelayMs !== undefined
                  ? Number.POSITIVE_INFINITY
                  : 10;
    }

    // -----------------------------------------------------------------------
    // Lifecycle
    // -----------------------------------------------------------------------

    public connect(): void {
        this.connectSocket();
    }

    private connectSocket(): void {
        if (
            this.socket &&
            (this.socket.readyState === WS_READY_STATE.CONNECTING || this.socket.readyState === WS_READY_STATE.OPEN)
        ) {
            return;
        }

        this.manuallyClosed = false;
        const socket = createWebSocket(this.url, this.headers, this.wsFactory);
        this.socket = socket;

        attachWebSocketListener(socket, 'open', () => {
            if (this.socket === socket) this.handleOpen();
        });
        attachWebSocketListener(socket, 'message', (event: unknown) => {
            if (this.socket === socket) this.handleIncomingMessage(event);
        });
        attachWebSocketListener(socket, 'error', (event: unknown) => {
            if (this.socket === socket) this.onError?.(event);
        });
        attachWebSocketListener(socket, 'close', (event: unknown) => {
            if (this.socket === socket) this.handleClose(normalizeWebSocketCloseEvent(event));
        });
    }

    public close(): void {
        this.manuallyClosed = true;
        this.clearTimers();
        this.pendingRequests.clear();
        const socket = this.socket;
        this.socket = null;
        this.activeTopics.clear();
        socket?.close();
        this.reconnectAttempts = 0;
        if (socket) this.onDisconnect?.();
    }

    // -----------------------------------------------------------------------
    // Subscribe helpers
    // -----------------------------------------------------------------------

    public subscribeOrderBook(
        params: OrderBookSubscribeParams,
        handler: StreamHandler<OrderBookStreamData, OrderBookSubscribeParams>
    ): PublicWebsocketSubscription {
        const record = this.subscriptions.addOrderBook(params, handler);
        this.connect();
        this.sendSubscribeIfOpen(params);

        return { unsubscribe: () => this.unsubscribeOrderBook(record.id) };
    }

    public subscribePortfolio(
        params: PortfolioSubscribeParams,
        handler: StreamHandler<PortfolioStreamData, PortfolioSubscribeParams>
    ): PublicWebsocketSubscription {
        const record = this.subscriptions.addPortfolio(params, handler);
        this.connect();
        this.sendSubscribeIfOpen(params);

        return { unsubscribe: () => this.unsubscribePortfolio(record.id) };
    }

    public subscribeKline(
        params: KlineSubscribeParams,
        handler: StreamHandler<KlineStreamData, KlineSubscribeParams>
    ): PublicWebsocketSubscription {
        const record = this.subscriptions.addKline(params, handler);
        this.connect();
        this.sendSubscribeIfOpen(params);

        return { unsubscribe: () => this.unsubscribeKline(record.id) };
    }

    public subscribeInstrument(
        params: InstrumentSubscribeParams,
        handler: StreamHandler<InstrumentStreamData | MarketPairInfoChangedData, InstrumentSubscribeParams>
    ): PublicWebsocketSubscription {
        const record = this.subscriptions.addInstrument(params, handler);
        this.connect();
        this.sendSubscribeIfOpen(params);

        return { unsubscribe: () => this.unsubscribeInstrument(record.id) };
    }

    public subscribeInstrumentBasicInfo(
        params: InstrumentBasicInfoSubscribeParams,
        handler: StreamHandler<InstrumentBasicInfoStreamData, InstrumentBasicInfoSubscribeParams>
    ): PublicWebsocketSubscription {
        const record = this.subscriptions.addInstrumentBasicInfo(params, handler);
        this.connect();
        this.sendSubscribeIfOpen(params);

        return { unsubscribe: () => this.unsubscribeInstrumentBasicInfo(record.id) };
    }

    public subscribeCommon(
        params: CommonSubscribeParams,
        handler: StreamHandler<MarketListChangedData | BlockNumChangedData, CommonSubscribeParams>
    ): PublicWebsocketSubscription {
        const record = this.subscriptions.addCommon(params, handler);
        this.connect();
        this.sendSubscribeIfOpen(params);

        return { unsubscribe: () => this.unsubscribeCommon(record.id) };
    }

    public subscribeRaw(
        params: RawSubscribeParams,
        handler: StreamHandler<GenericStreamData, RawSubscribeParams>,
        streams?: string | string[]
    ): PublicWebsocketSubscription {
        const record = this.subscriptions.addRaw(params, handler, streams);
        this.connect();
        this.sendSubscribeIfOpen(params);

        return { unsubscribe: () => this.unsubscribeRaw(record.id) };
    }

    public subscribeTrades(
        params: MmTradesSubscribeParams,
        handler: StreamHandler<TradesStreamData, MmTradesSubscribeParams>
    ): PublicWebsocketSubscription {
        if (!params.pairs?.length) {
            throw new Error('Trades subscription requires a non-empty `pairs` array.');
        }
        const record = this.subscriptions.addTrades(params, handler);
        this.connect();
        this.sendSubscribeIfOpen(params);

        return { unsubscribe: () => this.unsubscribeTrades(record.id) };
    }

    // -----------------------------------------------------------------------
    // Unsubscribe helpers
    // -----------------------------------------------------------------------

    private unsubscribeOrderBook(id: number): void {
        const record = this.subscriptions.removeOrderBook(id);
        if (!record) return;
        this.sendUnsubscribeIfOpen(record.params);
    }

    private unsubscribePortfolio(id: number): void {
        const record = this.subscriptions.removePortfolio(id);
        if (!record) return;
        this.sendUnsubscribeIfOpen(record.params);
    }

    private unsubscribeTrades(id: number): void {
        const record = this.subscriptions.removeTrades(id);
        if (!record) return;
        this.sendUnsubscribeIfOpen(record.params);
    }

    private unsubscribeKline(id: number): void {
        const record = this.subscriptions.removeKline(id);
        if (!record) return;
        this.sendUnsubscribeIfOpen(record.params);
    }

    private unsubscribeInstrument(id: number): void {
        const record = this.subscriptions.removeInstrument(id);
        if (!record) return;
        this.sendUnsubscribeIfOpen(record.params);
    }

    private unsubscribeInstrumentBasicInfo(id: number): void {
        const record = this.subscriptions.removeInstrumentBasicInfo(id);
        if (!record) return;
        this.sendUnsubscribeIfOpen(record.params);
    }

    private unsubscribeCommon(id: number): void {
        const record = this.subscriptions.removeCommon(id);
        if (!record) return;
        this.sendUnsubscribeIfOpen(record.params);
    }

    private unsubscribeRaw(id: number): void {
        const record = this.subscriptions.removeRaw(id);
        if (!record) return;
        this.sendUnsubscribeIfOpen(record.params);
    }

    // -----------------------------------------------------------------------
    // Connection internals
    // -----------------------------------------------------------------------

    private handleOpen(): void {
        this.startPing();
        this.resubscribeAll();
        this.reconnectAttempts = 0;
    }

    private handleClose(event?: { code?: number; reason?: string }): void {
        this.clearTimers();
        this.socket = null;
        this.activeTopics.clear();
        this.pendingRequests.clear();

        this.onDisconnect?.(event);

        if (this.manuallyClosed || !this.autoReconnect) return;
        if (this.reconnectAttempts >= this.maxReconnectAttempts) {
            this.onReconnectFailed?.(this.reconnectAttempts);
            return;
        }

        const delay = Math.min(this.reconnectDelayMs * Math.pow(2, this.reconnectAttempts), 30_000);
        this.reconnectTimer = setTimeout(() => this.connectSocket(), delay);
        this.reconnectAttempts++;
    }

    private startPing(): void {
        if (this.pingIntervalMs <= 0) return;
        this.pingTimer = setInterval(() => this.sendRaw('ping'), this.pingIntervalMs);
    }

    private clearTimers(): void {
        if (this.pingTimer) {
            clearInterval(this.pingTimer);
            this.pingTimer = undefined;
        }
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = undefined;
        }
    }

    private resubscribeAll(): void {
        for (const params of this.subscriptions.params()) this.sendSubscribeIfOpen(params);
    }

    private sendSubscribeIfOpen(params: object): void {
        this.updateWireTopics('SUBSCRIBE', params, (key) => !this.activeTopics.has(key));
    }

    private sendUnsubscribeIfOpen(params: object): void {
        const retained = new Set([...this.subscriptions.params()].flatMap(wsTopics).map(wsTopicKey));
        this.updateWireTopics('UNSUBSCRIBE', params, (key) => this.activeTopics.has(key) && !retained.has(key));
    }

    private updateWireTopics(method: PublicWsRequestMethod, params: object, include: (key: string) => boolean): void {
        if (this.socket?.readyState !== WS_READY_STATE.OPEN) return;
        const topics = wsTopics(params).filter((topic) => {
            const key = wsTopicKey(topic);
            if (!include(key)) return false;
            if (method === 'SUBSCRIBE') this.activeTopics.add(key);
            else this.activeTopics.delete(key);
            return true;
        });
        if (!topics.length) return;
        const wire = buildWsRequestParams(params);
        if (Array.isArray(wire.pairs)) wire.pairs = topics.flatMap((topic) => topic.pairs as string[]);
        this.sendRequest(method, wire);
    }

    private sendRequest(method: PublicWsRequestMethod, params: object): void {
        const id = this.requestIds.next++;
        const request = buildPublicWsRequest(id, method, params);
        this.pendingRequests.set(id, { method, params: request.params, sentAtMs: Date.now() });
        this.sendRaw(JSON.stringify(request));
    }

    private sendRaw(payload: string): void {
        if (this.socket?.readyState === WS_READY_STATE.OPEN) {
            this.socket.send(payload);
        }
    }

    // -----------------------------------------------------------------------
    // Message handling
    // -----------------------------------------------------------------------

    private handleIncomingMessage(event: unknown): void {
        const text = extractWebSocketMessageText(event);
        if (!text || text === 'pong') return;

        let parsed: unknown;
        try {
            parsed = JSON.parse(text);
        } catch {
            return;
        }

        if (isPublicWsAckMessage(parsed)) {
            this.onMessage?.(parsed);
            this.handleWsAckMessage(parsed);
            return;
        }

        if (!isPublicWsStreamMessage(parsed)) return;
        this.onMessage?.(parsed);

        const message = parsed;

        const merged = mergeStreamMetadata(message);

        switch (message.stream) {
            case 'orderBook':
                this.notifyRawSubscribers(message.stream, merged);
                this.dispatchDecoded(message, merged, decodeOrderBookStream, (data) =>
                    this.notifyOrderBookSubscribers(data)
                );
                break;
            case 'portfolio':
                this.dispatchDecoded(message, merged, decodePortfolioStreamData, (data) =>
                    this.notifyPortfolioSubscribers(data)
                );
                this.notifyRawSubscribers(message.stream, merged);
                break;
            case 'kline':
                this.dispatchDecoded(message, merged, decodeKlineStreamData, (data) =>
                    this.notifyKlineSubscribers(data)
                );
                this.notifyRawSubscribers(message.stream, merged);
                break;
            case 'instrument':
            case 'marketPairInfoChanged':
                this.dispatchDecoded(message, merged, decodeInstrumentStreamData, (data) =>
                    this.notifyInstrumentSubscribers(data)
                );
                this.notifyRawSubscribers(message.stream, merged);
                break;
            case 'instrumentBasicInfo':
                this.dispatchDecoded(message, merged, decodeInstrumentBasicInfoStreamData, (data) =>
                    this.notifyInstrumentBasicInfoSubscribers(data)
                );
                this.notifyRawSubscribers(message.stream, merged);
                break;
            case 'marketListChanged':
            case 'blockNumChanged':
                this.notifyCommonSubscribers(message, merged);
                this.notifyRawSubscribers(message.stream, merged);
                break;
            case 'trades':
                this.dispatchDecoded(message, merged, decodeTradesStreamData, (data) =>
                    this.notifyTradesSubscribers(data)
                );
                this.notifyRawSubscribers(message.stream, merged);
                break;
            default:
                this.notifyRawSubscribers(message.stream, merged);
                break;
        }
    }

    /**
     * Decodes a typed stream payload and notifies subscribers. A decoding failure is reported through
     * `onInvalidStreamData` and never escapes the socket callback; subscriber errors are not caught here.
     */
    private dispatchDecoded<T>(
        message: PublicWsWireStreamMessage,
        merged: GenericStreamData,
        decode: (data: GenericStreamData) => T,
        notify: (data: T) => void
    ): void {
        let decoded: T;
        try {
            decoded = decode(merged);
        } catch (error) {
            this.reportInvalidStreamData(message, merged, error);
            return;
        }
        notify(decoded);
    }

    private reportInvalidStreamData(
        message: PublicWsWireStreamMessage,
        merged: GenericStreamData,
        error: unknown
    ): void {
        this.onInvalidStreamData?.({ stream: message.stream, message, merged, error });
    }

    private notifyOrderBookSubscribers(data: OrderBookStreamData): void {
        for (const record of this.subscriptions.orderBooks()) {
            if (this.orderBookMatches(record.params, data)) {
                record.handler(data, { params: record.params });
            }
        }
    }

    private notifyPortfolioSubscribers(data: PortfolioStreamData): void {
        for (const record of this.subscriptions.portfolios()) {
            if (this.portfolioMatches(record.params, data)) {
                record.handler(data, { params: record.params });
            }
        }
    }

    private notifyKlineSubscribers(data: KlineStreamData): void {
        for (const record of this.subscriptions.klines()) {
            if (this.klineMatches(record.params, data)) {
                record.handler(data, { params: record.params });
            }
        }
    }

    private notifyInstrumentSubscribers(data: InstrumentStreamData | MarketPairInfoChangedData): void {
        for (const record of this.subscriptions.instruments()) {
            if (this.instrumentMatches(record.params, data)) {
                record.handler(data, { params: record.params });
            }
        }
    }

    private notifyInstrumentBasicInfoSubscribers(data: InstrumentBasicInfoStreamData): void {
        for (const record of this.subscriptions.instrumentBasicInfos()) {
            if (this.instrumentBasicInfoMatches(record.params, data)) {
                record.handler(data, { params: record.params });
            }
        }
    }

    private notifyCommonSubscribers(message: PublicWsWireStreamMessage, data: GenericStreamData): void {
        for (const record of this.subscriptions.commons()) {
            if (!this.commonMatches(record.params, data, message.stream)) continue;
            // chainId may fall back to the subscription, so decoding happens per subscriber.
            let decoded: MarketListChangedData | BlockNumChangedData;
            try {
                decoded = decodeCommonStreamData(data, message.stream, record.params);
            } catch (error) {
                this.reportInvalidStreamData(message, data, error);
                return;
            }
            record.handler(decoded, { params: record.params });
        }
    }

    private notifyRawSubscribers(stream: string, data: GenericStreamData): void {
        for (const record of this.subscriptions.raws()) {
            if (this.rawMatches(stream, record, data)) {
                record.handler(data, { params: record.params });
            }
        }
    }

    private notifyTradesSubscribers(data: TradesStreamData): void {
        for (const record of this.subscriptions.trades()) {
            if (this.tradesMatches(record, data)) {
                record.handler(data, { params: record.params });
            }
        }
    }

    private handleWsAckMessage(message: PublicWsAckMessage): void {
        const request = this.pendingRequests.get(message.id);
        this.pendingRequests.delete(message.id);
        const event = buildWsRequestResultEvent(message, request);
        // A rejected SUBSCRIBE leaves its topics inactive, so a later subscribe or reconnect retries them.
        if (!event.ok && request?.method === 'SUBSCRIBE') {
            for (const topic of wsTopics(request.params)) this.activeTopics.delete(wsTopicKey(topic));
        }

        this.onRequestResult?.(event);
    }

    // -----------------------------------------------------------------------
    // Matching
    // -----------------------------------------------------------------------

    private orderBookMatches(params: OrderBookSubscribeParams, data: OrderBookStreamData): boolean {
        return (
            data.chainId === params.chainId &&
            sameAddress(data.instrument, params.instrument) &&
            expiryMatches(data.expiry, params.expiry)
        );
    }

    private portfolioMatches(params: PortfolioSubscribeParams, data: PortfolioStreamData): boolean {
        if (data.chainId !== undefined && data.chainId !== params.chainId) return false;
        return sameAddress(data.userAddress, params.userAddress);
    }

    private klineMatches(params: KlineSubscribeParams, data: KlineStreamData): boolean {
        return (
            data.chainId === params.chainId &&
            sameAddress(data.instrument, params.instrument) &&
            expiryMatches(data.expiry, params.expiry) &&
            data.interval === params.interval
        );
    }

    private instrumentMatches(
        params: InstrumentSubscribeParams,
        data: InstrumentStreamData | MarketPairInfoChangedData
    ): boolean {
        return (
            data.chainId === params.chainId &&
            sameAddress(data.instrument, params.instrument) &&
            expiryMatches(data.expiry, params.expiry)
        );
    }

    private instrumentBasicInfoMatches(
        params: InstrumentBasicInfoSubscribeParams,
        data: InstrumentBasicInfoStreamData
    ): boolean {
        return (
            data.chainId === params.chainId &&
            sameAddress(data.instrument, params.instrument) &&
            expiryMatches(data.expiry, params.expiry)
        );
    }

    private commonMatches(params: CommonSubscribeParams, data: GenericStreamData, stream: string): boolean {
        const chainId = parseOptionalNumber((data as { chainId?: number }).chainId);
        if (chainId !== undefined && chainId !== params.chainId) return false;
        // For now accept both blockNumChanged and marketListChanged under common.
        return stream === 'blockNumChanged' || stream === 'marketListChanged';
    }

    private rawMatches(stream: string, record: RawSubscriptionRecord, data: GenericStreamData): boolean {
        if (!record.streams.includes(stream)) return false;

        const expectedChainId = parseOptionalNumber(record.params.chainId);
        const dataChainId = parseOptionalNumber((data as { chainId?: number }).chainId);
        if (expectedChainId !== undefined && dataChainId !== undefined && expectedChainId !== dataChainId) return false;

        const expectedInstrument = record.params.instrument;
        const dataInstrument = (data as { instrument?: Address }).instrument;
        const normalizedDataInstrument = typeof dataInstrument === 'string' ? dataInstrument.toLowerCase() : undefined;
        if (
            expectedInstrument &&
            normalizedDataInstrument &&
            expectedInstrument.toLowerCase() !== normalizedDataInstrument
        ) {
            return false;
        }

        const expectedExpiry = parseOptionalNumber(record.params.expiry);
        const dataExpiry = parseOptionalNumber((data as { expiry?: number | string }).expiry);
        if (expectedExpiry !== undefined && dataExpiry !== undefined && expectedExpiry !== dataExpiry) return false;

        return true;
    }

    private tradesMatches(record: TradesSubscriptionRecord, data: TradesStreamData): boolean {
        if (data.chainId !== record.params.chainId) return false;

        const instrument = data.instrument.toLowerCase();
        const pair = `${instrument}_${data.expiry}`;
        return record.pairSet.has(pair);
    }
}

// Market-list and portfolio frames may omit chainId. Keep those subscriptions for
// different chains on different sockets so the connection identifies the source.
export class PublicWebsocketClient extends PublicWebsocketConnection {
    private primaryChain?: number;
    private readonly otherChains = new Map<number, { connection: PublicWebsocketConnection; subscribers: number }>();
    private readonly options: PublicWebsocketClientOptions;

    constructor(options: PublicWebsocketClientOptions = {}) {
        super(options);
        this.options = { ...options };
    }

    override connect(): void {
        super.connect();
        for (const { connection } of this.otherChains.values()) connection.connect();
    }

    override close(): void {
        for (const { connection } of this.otherChains.values()) connection.close();
        super.close();
    }

    override subscribePortfolio(
        params: PortfolioSubscribeParams,
        handler: StreamHandler<PortfolioStreamData, PortfolioSubscribeParams>
    ): PublicWebsocketSubscription {
        if (this.onPrimaryChain(params.chainId)) return super.subscribePortfolio(params, handler);
        return this.subscribeOnOtherChain(params.chainId, (connection) =>
            connection.subscribePortfolio(params, handler)
        );
    }

    override subscribeCommon(
        params: CommonSubscribeParams,
        handler: StreamHandler<MarketListChangedData | BlockNumChangedData, CommonSubscribeParams>
    ): PublicWebsocketSubscription {
        if (this.onPrimaryChain(params.chainId)) return super.subscribeCommon(params, handler);
        return this.subscribeOnOtherChain(params.chainId, (connection) => connection.subscribeCommon(params, handler));
    }

    override subscribeRaw(
        params: RawSubscribeParams,
        handler: StreamHandler<GenericStreamData, RawSubscribeParams>,
        streams?: string | string[]
    ): PublicWebsocketSubscription {
        const wire = buildWsRequestParams(params);
        if (wire.type === 'common' || wire.type === 'portfolio') {
            const chainId = parseOptionalNumber(wire.chainId) ?? 0;
            if (!this.onPrimaryChain(chainId)) {
                return this.subscribeOnOtherChain(chainId, (connection) =>
                    connection.subscribeRaw(params, handler, streams)
                );
            }
        }
        return super.subscribeRaw(params, handler, streams);
    }

    private onPrimaryChain(chainId: number): boolean {
        this.primaryChain ??= chainId;
        return chainId === this.primaryChain;
    }

    private subscribeOnOtherChain(
        chainId: number,
        subscribe: (connection: PublicWebsocketConnection) => PublicWebsocketSubscription
    ): PublicWebsocketSubscription {
        const group = this.otherChains.get(chainId) ?? {
            connection: new PublicWebsocketConnection(this.options, this.requestIds),
            subscribers: 0,
        };
        const subscription = subscribe(group.connection);
        this.otherChains.set(chainId, group);
        group.subscribers++;
        let subscribed = true;
        return {
            unsubscribe: () => {
                if (!subscribed) return;
                subscribed = false;
                subscription.unsubscribe();
                if (--group.subscribers === 0) {
                    this.otherChains.delete(chainId);
                    group.connection.close();
                }
            },
        };
    }
}

function sameAddress(a: string, b: string): boolean {
    return a.toLowerCase() === b.toLowerCase();
}

/** A non-numeric expiry label on the stream cannot be compared, so it does not filter the subscriber. */
function expiryMatches(dataExpiry: number | string, expected: number): boolean {
    const expiry = parseOptionalNumber(dataExpiry);
    return expiry === undefined || expiry === expected;
}
