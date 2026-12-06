import { BASE_INSTRUMENT_ABI } from '../base/instrument';

// Keep entries from the 1.0.1 export ahead of Base overloads for name-only lookups.
export const LEGACY_INSTRUMENT_ABI = [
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
                type: 'uint8',
                name: 'yieldMode',
            },
        ],
        outputs: [],
    },
    {
        name: 'setLeverage',
        type: 'function',
        stateMutability: 'nonpayable',
        inputs: [
            {
                type: 'uint8',
                name: 'leverage',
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
    ...BASE_INSTRUMENT_ABI,
] as const;

// Use these event definitions when a full ABI has an error with the same name.
export const LEGACY_INSTRUMENT_EVENTS_ABI: readonly Extract<
    (typeof LEGACY_INSTRUMENT_ABI)[number],
    { readonly type: 'event' }
>[] = LEGACY_INSTRUMENT_ABI.filter((item) => item.type === 'event');
