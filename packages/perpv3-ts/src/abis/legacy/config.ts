import { BASE_CONFIG_ABI } from '../base/config';

// Keep entries from the 1.0.1 export ahead of Base overloads for name-only lookups.
export const LEGACY_CONFIG_ABI = [
    {
        name: 'DisableLpWhitelist',
        type: 'event',
        inputs: [],
    },
    {
        name: 'SetBlastPointsAddress',
        type: 'event',
        inputs: [
            {
                type: 'address',
                name: 'blastPointsAddress',
            },
        ],
    },
    {
        name: 'SetBlastPointsOperator',
        type: 'event',
        inputs: [
            {
                type: 'address',
                name: 'blastPointsOperator',
            },
        ],
    },
    {
        name: 'SetLpWhitelist',
        type: 'event',
        inputs: [
            {
                type: 'address',
                name: 'user',
            },
            {
                type: 'bool',
                name: 'authorized',
            },
        ],
    },
    {
        name: 'blastPointsAddress',
        type: 'function',
        stateMutability: 'view',
        inputs: [],
        outputs: [
            {
                type: 'address',
            },
        ],
    },
    {
        name: 'blastPointsOperator',
        type: 'function',
        stateMutability: 'view',
        inputs: [],
        outputs: [
            {
                type: 'address',
            },
        ],
    },
    {
        name: 'disableLpWhitelist',
        type: 'function',
        stateMutability: 'nonpayable',
        inputs: [],
        outputs: [],
    },
    {
        name: 'isAuthorizedLp',
        type: 'function',
        stateMutability: 'view',
        inputs: [
            {
                type: 'address',
                name: 'user',
            },
        ],
        outputs: [
            {
                type: 'bool',
            },
        ],
    },
    {
        name: 'lpWhitelist',
        type: 'function',
        stateMutability: 'view',
        inputs: [
            {
                type: 'address',
                name: 'user',
            },
        ],
        outputs: [
            {
                type: 'bool',
                name: 'authorized',
            },
        ],
    },
    {
        name: 'openLp',
        type: 'function',
        stateMutability: 'view',
        inputs: [],
        outputs: [
            {
                type: 'bool',
            },
        ],
    },
    {
        name: 'setBlastPointsAddress',
        type: 'function',
        stateMutability: 'nonpayable',
        inputs: [
            {
                type: 'address',
                name: '_blastPointsAddress',
            },
        ],
        outputs: [],
    },
    {
        name: 'setBlastPointsOperator',
        type: 'function',
        stateMutability: 'nonpayable',
        inputs: [
            {
                type: 'address',
                name: '_blastPointsOperator',
            },
        ],
        outputs: [],
    },
    {
        name: 'setLpWhiteList',
        type: 'function',
        stateMutability: 'nonpayable',
        inputs: [
            {
                type: 'address[]',
                name: 'users',
            },
            {
                type: 'bool[]',
                name: 'flags',
            },
        ],
        outputs: [],
    },
    ...BASE_CONFIG_ABI,
] as const;
