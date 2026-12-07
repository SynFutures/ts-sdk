import type { Address } from 'viem';

import type { ContractDeployment, NetworkDeployment } from './abis';
import { Errors } from './types';

// ============================================================================
// Type Definitions
// ============================================================================

export interface PerpInfo {
    readonly pearlSpacing: number;
    readonly orderSpacing: number;
    readonly rangeSpacing: number;
    readonly config: Address;
    readonly observer: ContractDeployment;
    readonly gate: ContractDeployment;
    readonly wethAddress?: Address;
    readonly guardian?: Address;
}

export interface ResolvedPerpInfo extends PerpInfo {
    readonly wethAddress: Address;
    readonly gate: ContractDeployment & NetworkDeployment;
    readonly observer: ContractDeployment & NetworkDeployment;
}

// ============================================================================
// Network Configurations
// ============================================================================

const PerpInfoMap: Record<number, ResolvedPerpInfo> = {
    8453: {
        // Base Mainnet
        pearlSpacing: 5,
        orderSpacing: 5,
        rangeSpacing: 50,
        config: '0xB63902d38738e353f3f52AdD203C418A0bFEa172',
        observer: { chainId: 8453, address: '0x16Ae357dFe705D1B9862132Dca02e07150876e3E', version: 'current' },
        gate: { chainId: 8453, address: '0x208B443983D8BcC8578e9D86Db23FbA547071270', version: 'legacy' },
        wethAddress: '0x4200000000000000000000000000000000000006',
        guardian: '0xBe0F37274AdADb32441acDB74791de159B0BD87E',
    },
    143: {
        // Monad Mainnet
        pearlSpacing: 1,
        orderSpacing: 1,
        rangeSpacing: 50,
        config: '0x15bC3C13cbf5903E78b97208ba1021E5dc1B4470',
        observer: { chainId: 143, address: '0x8301188F0a8E96a5e4f1A1CC84F41eBB9Fe8457d', version: 'current' },
        gate: { chainId: 143, address: '0x2E32345Bf0592bFf19313831B99900C530D37d90', version: 'current' },
        wethAddress: '0x3bd359C1119dA7Da1D913D1C4D2B7c461115433A',
        guardian: '0x5FE49fb8770A8009335B1d76496c3e07Ca04FC9F',
    },
    10143: {
        // Monad Testnet
        pearlSpacing: 1,
        orderSpacing: 1,
        rangeSpacing: 50,
        config: '0x0506087b6b9A514E924E8d262DF1D50f987635C0',
        observer: { chainId: 10143, address: '0x486F01dbd17F3EF4A3C889Abca7E22c2f4498e3f', version: 'current' },
        gate: { chainId: 10143, address: '0xD016AEd1584f3Ec2A09c722797989F64dA605c7e', version: 'current' },
        wethAddress: '0xFb8bf4c1CC7a94c73D209a149eA2AbEa852BC541',
        guardian: '0x206f0a544C3e0861f7D1AfBA02d627BA8fE2759c',
    },
};

// ============================================================================
// Helper Functions
// ============================================================================

/**
 * Get complete perp info for a given chain ID.
 * @throws {SynfError} if chainId is not supported
 */
export function getPerpInfo(chainId: number): ResolvedPerpInfo {
    const perpInfo = PerpInfoMap[chainId];
    if (!perpInfo) {
        throw Errors.unsupportedChain(chainId);
    }
    return perpInfo;
}
