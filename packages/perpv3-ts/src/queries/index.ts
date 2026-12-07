import type { Address } from 'viem';
import type { IFuturesOrderBookAllSteps } from '../apis/interfaces';
import { Errors, type PairSnapshot, type Quotation } from '../types';
import {
    createQueryMarketModule,
    fetchOnchainContext as fetchOnchainContextFromApi,
    inquireByTick as inquireByTickFromApi,
} from './api';
import {
    fetchOnchainContext as fetchOnchainContextFromRpc,
    inquireByBaseSize as inquireByBaseSizeFromRpc,
    fetchOrderBookFromObserver as fetchOrderBookFromObserverRpc,
    inquireByTick as inquireByTickFromRpc,
    type FetchOrderBookOptions,
} from './rpc';
import { isApiConfig } from './config';
import type { ApiConfig, ReadOptions, RpcConfig, SnapshotReadOptions } from './config';

// ============================================================================
// Unified Data Fetching Functions
// ============================================================================

function assertApiReadOptions(options?: ReadOptions): void {
    if (options?.blockNumber !== undefined || options?.blockTag !== undefined) {
        throw Errors.apiRequestFailed('Block-specific queries require an RPC configuration');
    }
}

/**
 * Unified context fetcher that routes to API or RPC based on config type.
 * Automatically fetches portfolio if traderAddress is provided, and quotation if signedSize is provided.
 *
 * @param instrumentAddress - Instrument contract address
 * @param expiry - Expiry timestamp
 * @param config - API or RPC configuration
 * @param traderAddress - Optional trader address to fetch portfolio
 * @param signedSize - Optional signed size to fetch quotation
 * @param options - Optional read options (blockNumber, blockTag) - requires an RPC configuration
 * @returns PairSnapshot with required fields and optional quotation
 */
export async function fetchOnchainContext(
    instrumentAddress: Address,
    expiry: number,
    config: ApiConfig | RpcConfig,
    traderAddress?: Address,
    signedSize?: bigint,
    options?: SnapshotReadOptions
): Promise<PairSnapshot> {
    if (isApiConfig(config)) {
        if (options?.pearlTicks?.length) throw Errors.apiRequestFailed('Reading snapshot pearl nonces requires RPC');
        assertApiReadOptions(options);
        return fetchOnchainContextFromApi(instrumentAddress, expiry, config, traderAddress, signedSize);
    }
    return fetchOnchainContextFromRpc(instrumentAddress, expiry, config, traderAddress, signedSize, options);
}

/**
 * Unified inquire by tick function that routes to API or RPC based on config type.
 *
 * @param instrumentAddress - Instrument contract address
 * @param expiry - Expiry timestamp
 * @param tick - Target tick
 * @param config - API or RPC configuration
 * @param options - Optional read options (blockNumber, blockTag) - requires an RPC configuration
 * @returns Object with size and quotation
 */
export async function inquireByTick(
    instrumentAddress: Address,
    expiry: number,
    tick: number,
    config: ApiConfig | RpcConfig,
    options?: ReadOptions
): Promise<{ size: bigint; quotation: Quotation }> {
    if (isApiConfig(config)) {
        assertApiReadOptions(options);
        return inquireByTickFromApi(instrumentAddress, expiry, tick, config);
    }
    return inquireByTickFromRpc(instrumentAddress, expiry, tick, config, options);
}

/**
 * Unified inquire by signed base size function.
 * Routes to API or RPC based on config type.
 */
export async function inquireByBaseSize(
    instrumentAddress: Address,
    expiry: number,
    signedSize: bigint,
    config: ApiConfig | RpcConfig,
    options?: ReadOptions
): Promise<Quotation> {
    if (isApiConfig(config)) {
        assertApiReadOptions(options);
        const { signer } = config;
        if (!signer) {
            throw Errors.apiRequestFailed('Signer is required for inquireByBaseSize');
        }
        const market = createQueryMarketModule(config);
        const quotation = await market.fetchFuturesInstrumentInquire({
            chainId: config.chainId,
            instrument: instrumentAddress,
            expiry,
            size: signedSize.toString(),
        });
        if (!quotation) {
            throw Errors.missingQuotation();
        }
        return quotation;
    }
    return inquireByBaseSizeFromRpc(instrumentAddress, expiry, signedSize, config, options);
}

/**
 * Unified order book fetcher that routes to API or RPC based on config type.
 * Returns the same IFuturesOrderBookAllSteps structure as /market/orderBook.
 *
 * @param instrument - Instrument contract address
 * @param expiry - Expiry timestamp (PERP_EXPIRY for perpetuals)
 * @param config - API or RPC configuration
 * @param length - Optional order book depth (default: 10) - only used for RPC
 * @param options - Optional read options (blockNumber, blockTag) - only used for RPC
 * @returns Order book data with bids/asks
 */
export async function fetchOrderBook(
    instrument: Address,
    expiry: number,
    config: ApiConfig | RpcConfig,
    length?: number,
    options?: ReadOptions
): Promise<IFuturesOrderBookAllSteps | null> {
    if (isApiConfig(config)) {
        assertApiReadOptions(options);
        const { signer } = config;
        if (!signer) {
            throw Errors.apiRequestFailed('Signer is required for fetchOrderBook');
        }
        const market = createQueryMarketModule(config);
        return market.fetchFuturesPairOrderBook({
            chainId: config.chainId,
            address: instrument,
            expiry,
        });
    }

    const fetchOptions: FetchOrderBookOptions | undefined =
        length !== undefined || options ? { length, ...options } : undefined;
    return fetchOrderBookFromObserverRpc(instrument, expiry, config, fetchOptions);
}

// Re-export types
export type { FetchOrderBookOptions } from './rpc';
export type { ApiConfig, RpcConfig, ReadOptions, SnapshotReadOptions, BlockTag } from './config';
export { isApiConfig, isRpcConfig } from './config';
