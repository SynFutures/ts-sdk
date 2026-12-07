import { CURRENT_GATE_ABI } from './monad/gate';
import { LEGACY_GATE_ABI } from './legacy/gate';
import { CURRENT_OBSERVER_ABI } from './monad/observer';
import { LEGACY_OBSERVER_ABI } from './legacy/observer';
import { CURRENT_CONFIG_ABI } from './monad/config';
import { LEGACY_CONFIG_ABI } from './legacy/config';
import { CURRENT_INSTRUMENT_ABI } from './monad/instrument';
import { LEGACY_INSTRUMENT_ABI } from './legacy/instrument';
import { CEX_MARKET_ABI } from './monad/cexMarket';
import { LEGACY_CEX_MARKET_ABI } from './legacy/cexMarket';
import { DEX_V2_MARKET_ABI } from './monad/dexV2Market';
import { LEGACY_DEX_V2_MARKET_ABI } from './legacy/dexV2Market';

import { BASE_GATE_ABI } from './base/gate';
import { BASE_CONFIG_ABI } from './base/config';
import { BASE_INSTRUMENT_ABI } from './base/instrument';
import type { Address } from 'viem';

export type AbiVersion = 'legacy' | 'current';

/** Version-based deployments accepted by SDK 1.0.1. */
export interface ContractDeployment {
    readonly address: Address;
    readonly version: AbiVersion;
}

export interface NetworkDeployment {
    readonly address: Address;
    readonly chainId: number;
}

export type Deployment = ContractDeployment | NetworkDeployment;

const monad = {
    Gate: CURRENT_GATE_ABI,
    Observer: CURRENT_OBSERVER_ABI,
    Config: CURRENT_CONFIG_ABI,
    Instrument: CURRENT_INSTRUMENT_ABI,
    CexMarket: CEX_MARKET_ABI,
    DexV2Market: DEX_V2_MARKET_ABI,
} as const;

const base = {
    Gate: BASE_GATE_ABI,
    Observer: CURRENT_OBSERVER_ABI,
    Config: BASE_CONFIG_ABI,
    Instrument: BASE_INSTRUMENT_ABI,
    CexMarket: LEGACY_CEX_MARKET_ABI,
    DexV2Market: LEGACY_DEX_V2_MARKET_ABI,
} as const;

const legacy = {
    Gate: LEGACY_GATE_ABI,
    Observer: LEGACY_OBSERVER_ABI,
    Config: LEGACY_CONFIG_ABI,
    Instrument: LEGACY_INSTRUMENT_ABI,
    CexMarket: LEGACY_CEX_MARKET_ABI,
    DexV2Market: LEGACY_DEX_V2_MARKET_ABI,
} as const;

const deployments = { 8453: base, 143: monad, 10143: monad, current: monad, legacy } as const;
export type ABISet = typeof monad | typeof legacy;
type Selector = number | AbiVersion;
type SelectedSet<S extends Selector> = S extends keyof typeof deployments
    ? (typeof deployments)[S]
    : typeof base | typeof monad;
type ContractName = keyof ABISet;

export function getABISet<S extends Selector>(selector: S): SelectedSet<S>;
export function getABISet(selector: Selector) {
    if (!Object.hasOwn(deployments, selector)) throw new RangeError(`Unsupported ABI deployment: ${selector}`);
    return deployments[selector as keyof typeof deployments];
}

export function getABI<S extends Selector, K extends ContractName>(selector: S, contractName: K): SelectedSet<S>[K];
export function getABI<K extends ContractName>(deployment: Deployment, contractName: K): (typeof base | ABISet)[K];
export function getABI(target: Selector | Deployment, contractName: ContractName) {
    const selector = typeof target === 'object' ? ('chainId' in target ? target.chainId : target.version) : target;
    return getABISet(selector)[contractName];
}

export * from './monad/gate';
export * from './legacy/gate';
export * from './monad/observer';
export * from './legacy/observer';
export * from './monad/config';
export * from './legacy/config';
export * from './monad/instrument';
export * from './legacy/instrument';
export * from './monad/cexMarket';
export * from './legacy/cexMarket';
export * from './monad/dexV2Market';
export * from './legacy/dexV2Market';
export * from './monad/guardian';
export * from './monad/erc20WithPermit';
export * from './monad/gelatoRelayRouter';
export * from './monad/oneClickRouter';
export * from './base/config';
export * from './base/gate';
export * from './base/instrument';
export { BASE_LEGACY_OBSERVER_ABI } from './base/legacyObserver';
export { CURRENT_OBSERVER_ABI as BASE_OBSERVER_ABI } from './monad/observer';
export { LEGACY_CEX_MARKET_ABI as BASE_CEX_MARKET_ABI } from './legacy/cexMarket';
export { LEGACY_DEX_V2_MARKET_ABI as BASE_DEX_V2_MARKET_ABI } from './legacy/dexV2Market';
