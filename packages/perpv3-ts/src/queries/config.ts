import type { ContractDeployment } from '../abis';
import type { PublicClient } from 'viem';
import { ApiSigner, AuthInfo } from '../apis/interfaces';
import type { HttpClientConfig } from '../utils/http';
import type { ApiAuthSigner } from '../utils/mm';

export type BlockTag = 'latest' | 'earliest' | 'pending';

export interface ReadOptions {
    blockNumber?: bigint;
    blockTag?: BlockTag;
}

export interface SnapshotReadOptions extends ReadOptions {
    /** Aligned order ticks whose pearl nonces should be read in the same RPC call as the portfolio. */
    pearlTicks?: readonly number[];
}

// Configuration types for API and RPC
export interface ApiConfig extends HttpClientConfig {
    chainId: number;
    authInfo?: AuthInfo | Pick<ApiAuthSigner, 'sign'>;
    signer?: ApiSigner;
}

export interface RpcConfig {
    chainId: number;
    publicClient: PublicClient;
    observer: ContractDeployment;
}

// Type guards for config discrimination
export function isApiConfig(config: ApiConfig | RpcConfig): config is ApiConfig {
    return !('publicClient' in config);
}

export function isRpcConfig(config: ApiConfig | RpcConfig): config is RpcConfig {
    return 'publicClient' in config;
}
