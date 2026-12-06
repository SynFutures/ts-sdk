import { BASE_GATE_ABI } from '../base/gate';

// Retain the historical event and Blast methods exported in 1.0.1.
export const LEGACY_GATE_ABI = [
    {
        name: 'Initialized',
        type: 'event',
        inputs: [
            {
                type: 'uint8',
                name: 'version',
            },
        ],
    },
    {
        name: 'claimYield',
        type: 'function',
        stateMutability: 'nonpayable',
        inputs: [
            {
                type: 'address',
                name: 'quote',
            },
            {
                type: 'address',
                name: 'to',
            },
        ],
        outputs: [],
    },
    {
        name: 'configureYieldMode',
        type: 'function',
        stateMutability: 'nonpayable',
        inputs: [
            {
                type: 'address',
                name: 'quote',
            },
            {
                type: 'uint8',
                name: 'yieldMode',
            },
        ],
        outputs: [],
    },
    {
        name: 'syncPointsOperator',
        type: 'function',
        stateMutability: 'nonpayable',
        inputs: [],
        outputs: [],
    },
    ...BASE_GATE_ABI,
] as const;
