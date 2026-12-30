import { createHash } from 'node:crypto';
import type { Abi } from 'viem';
import {
    decodeEventLog,
    decodeFunctionData,
    encodeAbiParameters,
    encodeErrorResult,
    encodeEventTopics,
    encodeFunctionData,
    getAddress,
    toEventSelector,
    toFunctionSelector,
    toFunctionSignature,
    zeroAddress,
} from 'viem';
import { formatAbiItem } from 'viem/utils';
import { decodeContractError } from '@synfutures/viem-kit/utils';
import * as rootEntry from '../../index';
import {
    BASE_CEX_MARKET_ABI,
    BASE_CONFIG_ABI,
    BASE_DEX_V2_MARKET_ABI,
    BASE_GATE_ABI,
    BASE_INSTRUMENT_ABI,
    BASE_INSTRUMENT_EVENTS_ABI,
    BASE_OBSERVER_ABI,
    BASE_LEGACY_OBSERVER_ABI,
    CURRENT_OBSERVER_ABI,
    CURRENT_GATE_ABI,
    CURRENT_INSTRUMENT_ABI,
    CURRENT_INSTRUMENT_EVENTS_ABI,
    CURRENT_ONE_CLICK_ROUTER_ABI,
    LEGACY_CONFIG_ABI,
    LEGACY_GATE_ABI,
    LEGACY_INSTRUMENT_ABI,
    LEGACY_INSTRUMENT_EVENTS_ABI,
    LEGACY_CEX_MARKET_ABI,
    LEGACY_DEX_V2_MARKET_ABI,
    LEGACY_OBSERVER_ABI,
    ONE_CLICK_ROUTER_ABI,
    getABI,
} from '../../abis';
import { WAD } from '../../constants';
import { getPerpInfo } from '../../info';
import type { PerpInfo, ResolvedPerpInfo } from '../../info';
import { asUint128 } from '../../math';
import { createGateParser, createInstrumentParser } from '../../parsers';
import { encodeBatchPlaceParam, encodeTradeParam } from '../../utils/encode';

function packFundingIndex(longFundingIndex: bigint, shortFundingIndex: bigint): bigint {
    const low = asUint128(longFundingIndex);
    const high = asUint128(shortFundingIndex);
    return (high << 128n) | low;
}

function abiSignature(item: Abi[number]): string {
    return 'name' in item ? `${item.type} ${toFunctionSignature(formatAbiItem(item))}` : item.type;
}

function abiName(item: Abi[number]): string {
    return 'name' in item ? `${item.type} ${item.name.toLowerCase()}` : item.type;
}

// Hash complete ABI entries using sorted object keys and an order-independent entry list.
function abiFingerprint(abi: Abi): string {
    const entries = abi.map((item) =>
        JSON.stringify(item, (_key, value: unknown) => {
            if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
            const record = value as Record<string, unknown>;
            return Object.fromEntries(
                Object.keys(record)
                    .sort()
                    .map((key) => [key, record[key]])
            );
        })
    );
    return createHash('sha256').update(entries.sort().join('\n')).digest('hex');
}

// Pin the published SDK (798c6c8) and normalized Base compiler artifacts (d8cb92db6).
// Instrument also includes forwarded library and proxy errors and the new Base LP, order, access and OI errors.
const abiBaselines = [
    {
        contract: 'Config',
        base: BASE_CONFIG_ABI,
        legacy: LEGACY_CONFIG_ABI,
        baseFingerprint: '5bcb82d991ceeab7ef51602907bf67ca50c980a38adeb892e1ed63746339235e',
        legacy101Count: 42,
        legacy101Fingerprint: 'f7d8720bb876f3e7c16a4ce64964742b2ce341f065944494c801b0ed485b28bf',
        baseAdditions: [
            'event EnableLpWhitelistForQuote(address,bool)',
            'event SetLpWhitelistForQuote(address,address,bool)',
            'function enableLpWhitelistForQuote(address,bool)',
            'function restrictLp(address)',
        ],
    },
    {
        contract: 'Gate',
        base: BASE_GATE_ABI,
        legacy: LEGACY_GATE_ABI,
        baseFingerprint: '34e36429959820ec4abec5c056a0d11551e4615aba98ffaa8bac27d320abeb5b',
        legacy101Count: 50,
        legacy101Fingerprint: '60184adb7b3eab8661691a2d8d8ca7f4c41310aa054e34d4c106145e1869c804',
        baseAdditions: [],
    },
    {
        contract: 'Instrument',
        base: BASE_INSTRUMENT_ABI,
        legacy: LEGACY_INSTRUMENT_ABI,
        baseFingerprint: '0dc2793a38c495dd329e2538efac0707a96220344068ba6e0171396e4f1120ed',
        legacy101Count: 124,
        legacy101Fingerprint: '34644a6b58c820bd0bbf7fbe69effbec93447e16ea3d1e1433592b5b8ab4d710',
        baseAdditions: [
            'error AddMarkOutOfRange()',
            'error InstrumentContractAccessDenied()',
            'error InvalidOrderLeverage()',
            'error OiCapExceeded()',
            'error BadInitialMarginRatio()',
            'error BadMaintenanceMarginRatio()',
            'error FairDeviation()',
            'error ForbidNegativeAdjust()',
            'error PlacePaused()',
            'function batchPlace(bytes32[3])',
            'function fundingHour()',
            'function placePaused()',
            'function setFundingHour(uint8)',
            'function setPlacePaused(bool)',
            'event PlacePaused(bool)',
            'event UpdateFundingHour(uint8)',
        ],
    },
    {
        contract: 'Observer',
        base: BASE_LEGACY_OBSERVER_ABI,
        legacy: LEGACY_OBSERVER_ABI,
        baseFingerprint: 'efe5e721c601f9fb2d6e522deb6ca2e36552bfba10ae072649d98d6eacd9cc9c',
        legacy101Count: 27,
        legacy101Fingerprint: 'b9e2d225f142c62bcac8386e498c8c08e6a954b7c309cf56e54c1e35c7884605',
        baseAdditions: ['function inquireByTick(address,uint32,int24)', 'function sizeToTick(address,uint32,int24)'],
    },
] satisfies {
    contract: string;
    base: Abi;
    legacy: Abi;
    baseFingerprint: string;
    legacy101Count: number;
    legacy101Fingerprint: string;
    baseAdditions: string[];
}[];

describe('S1: Base spacing, WETH metadata, ABI parity, and signed UpdateFundingIndex', () => {
    describe('getPerpInfo spacing and wethAddress', () => {
        test('accepts 1.0.1 metadata literals and resolves a required WETH address', () => {
            const oldInfo = {
                pearlSpacing: 1,
                orderSpacing: 5,
                rangeSpacing: 50,
                config: zeroAddress,
                observer: { address: zeroAddress, version: 'current' },
                gate: { address: zeroAddress, version: 'legacy' },
            } satisfies PerpInfo;
            const resolved: ResolvedPerpInfo = getPerpInfo(8453);
            expect(oldInfo).not.toHaveProperty('wethAddress');
            expect(getAddress(resolved.wethAddress)).toBe(resolved.wethAddress);
        });

        test('configures Base (8453) with 5/5/50 spacing and canonical WETH', () => {
            const base = getPerpInfo(8453);
            expect(base.pearlSpacing).toBe(5);
            expect(base.orderSpacing).toBe(5);
            expect(base.rangeSpacing).toBe(50);
            expect(base.wethAddress).toBe('0x4200000000000000000000000000000000000006');
            expect(getAddress(base.wethAddress)).toBe(base.wethAddress);
            expect(base.gate.version).toBe('legacy');
            expect(base.observer.version).toBe('current');
        });

        test('preserves Monad (143) and Monad Testnet (10143) 1/1/50 spacing and WMON addresses', () => {
            const monad = getPerpInfo(143);
            expect(monad.pearlSpacing).toBe(1);
            expect(monad.orderSpacing).toBe(1);
            expect(monad.rangeSpacing).toBe(50);
            expect(monad.wethAddress).toBe('0x3bd359C1119dA7Da1D913D1C4D2B7c461115433A');
            expect(getAddress(monad.wethAddress)).toBe(monad.wethAddress);

            const monadTestnet = getPerpInfo(10143);
            expect(monadTestnet.pearlSpacing).toBe(1);
            expect(monadTestnet.orderSpacing).toBe(1);
            expect(monadTestnet.rangeSpacing).toBe(50);
            expect(monadTestnet.wethAddress).toBe('0xFb8bf4c1CC7a94c73D209a149eA2AbEa852BC541');
            expect(getAddress(monadTestnet.wethAddress)).toBe(monadTestnet.wethAddress);
        });
    });

    describe('Base ABI provenance and 1.0.1 compatibility', () => {
        test.each(abiBaselines)(
            '$contract retains every 1.0.1 entry and adds only distinct Base names',
            ({ base, legacy, baseFingerprint, legacy101Count, legacy101Fingerprint, baseAdditions }) => {
                expect(abiFingerprint(base)).toBe(baseFingerprint);
                expect(new Set(legacy.map(abiName)).size).toBe(legacy.length);

                const additionSignatures = new Set(baseAdditions);
                const published = legacy.filter((item) => !additionSignatures.has(abiSignature(item)));
                expect(published).toHaveLength(legacy101Count);
                expect(abiFingerprint(published)).toBe(legacy101Fingerprint);

                const publishedNames = new Set(published.map(abiName));
                const additions = base.filter((item) => !publishedNames.has(abiName(item)));
                expect(additions.map(abiSignature)).toEqual(baseAdditions);
                expect(legacy.filter((item) => additionSignatures.has(abiSignature(item)))).toEqual(additions);
            }
        );

        test('resolves the deployed contracts by chain and keeps the old Observer explicit', () => {
            expect(getABI(8453, 'Gate')).toBe(BASE_GATE_ABI);
            expect(getABI(8453, 'Instrument')).toBe(BASE_INSTRUMENT_ABI);
            expect(getABI(getPerpInfo(8453).gate, 'Gate')).toBe(BASE_GATE_ABI);
            expect(getABI(8453, 'Observer')).toBe(BASE_OBSERVER_ABI);
            expect(BASE_OBSERVER_ABI).toBe(CURRENT_OBSERVER_ABI);
            expect(
                BASE_LEGACY_OBSERVER_ABI.some((entry) => entry.type === 'function' && entry.name === 'getSetting')
            ).toBe(true);
            expect(getABI(143, 'Instrument')).toBe(CURRENT_INSTRUMENT_ABI);
            expect(getABI(10143, 'Gate')).toBe(CURRENT_GATE_ABI);
            expect(() => getABI(1, 'Gate')).toThrow('Unsupported ABI deployment');
        });

        test('exports Base market aliases and omits Blast methods from the Base ABIs', () => {
            expect(rootEntry.BASE_CEX_MARKET_ABI).toBe(BASE_CEX_MARKET_ABI);
            expect(rootEntry.BASE_DEX_V2_MARKET_ABI).toBe(BASE_DEX_V2_MARKET_ABI);
            expect(BASE_CEX_MARKET_ABI).toBe(LEGACY_CEX_MARKET_ABI);
            expect(BASE_DEX_V2_MARKET_ABI).toBe(LEGACY_DEX_V2_MARKET_ABI);
            expect(abiFingerprint(BASE_CEX_MARKET_ABI)).toBe(
                '456a8f8dbf0d292719a82833f0a67c8791560d7e7666441aeb85c8e33d957394'
            );
            expect(abiFingerprint(BASE_DEX_V2_MARKET_ABI)).toBe(
                '198a15ea517dabba755c29b02869621eae95a2d3e7de2b28b5187a153fd233ce'
            );
            const exports: Abi = [
                ...BASE_CONFIG_ABI,
                ...BASE_GATE_ABI,
                ...BASE_INSTRUMENT_ABI,
                ...BASE_OBSERVER_ABI,
                ...BASE_CEX_MARKET_ABI,
                ...BASE_DEX_V2_MARKET_ABI,
            ];
            const names = exports.flatMap((item) => ('name' in item ? [item.name] : []));
            expect(
                names.filter((name) => /blastPoints|claimYield|configureYieldMode|syncPointsOperator/i.test(name))
            ).toEqual([]);
        });

        test('encodes batchPlace via the legacy selector and decodes it via the Base ABI', () => {
            const batchArgs = encodeBatchPlaceParam({
                expiry: 0xffffffff,
                ticks: [-100, -200],
                ratios: [5000, 5000],
                size: 1n * WAD,
                leverage: 3n * WAD,
                deadline: 1_800_000_000,
            });
            const calldata = encodeFunctionData({
                abi: getABI('legacy', 'Instrument'),
                functionName: 'batchPlace',
                args: [batchArgs],
            });
            expect(decodeFunctionData({ abi: BASE_INSTRUMENT_ABI, data: calldata })).toEqual({
                functionName: 'batchPlace',
                args: [batchArgs],
            });
        });

        test('encodes the published leverage and LP calls by bare name on the legacy ABIs', () => {
            const user = '0x0000000000000000000000000000000000001111';
            const leverage = encodeFunctionData({
                abi: LEGACY_INSTRUMENT_ABI,
                functionName: 'setLeverage',
                args: [3],
            });
            const authorized = encodeFunctionData({
                abi: LEGACY_CONFIG_ABI,
                functionName: 'isAuthorizedLp',
                args: [user],
            });
            const whitelist = encodeFunctionData({
                abi: LEGACY_CONFIG_ABI,
                functionName: 'setLpWhiteList',
                args: [[user], [true]],
            });
            expect(leverage.slice(0, 10)).toBe(toFunctionSelector('setLeverage(uint8)'));
            expect(authorized.slice(0, 10)).toBe(toFunctionSelector('isAuthorizedLp(address)'));
            expect(whitelist.slice(0, 10)).toBe(toFunctionSelector('setLpWhiteList(address[],bool[])'));
        });

        test('encodes the compiled leverage and per-quote LP calls by bare name on the Base ABIs', () => {
            const user = '0x0000000000000000000000000000000000001111';
            const quote = '0x0000000000000000000000000000000000002222';
            const leverage = encodeFunctionData({
                abi: BASE_INSTRUMENT_ABI,
                functionName: 'setLeverage',
                args: [500, 250],
            });
            const authorized = encodeFunctionData({
                abi: BASE_CONFIG_ABI,
                functionName: 'isAuthorizedLp',
                args: [quote, user],
            });
            const whitelist = encodeFunctionData({
                abi: BASE_CONFIG_ABI,
                functionName: 'setLpWhiteList',
                args: [[quote], [user], [true]],
            });
            expect(leverage.slice(0, 10)).toBe(toFunctionSelector('setLeverage(uint16,uint16)'));
            expect(authorized.slice(0, 10)).toBe(toFunctionSelector('isAuthorizedLp(address,address)'));
            expect(whitelist.slice(0, 10)).toBe(toFunctionSelector('setLpWhiteList(address[],address[],bool[])'));
        });

        test('decodes historical Initialized(uint8) logs from Gate and Instrument', () => {
            const topics = [toEventSelector('Initialized(uint8)')] as const;
            const data = encodeAbiParameters([{ type: 'uint8' }], [1]);
            const expected = { eventName: 'Initialized', args: { version: 1 } };
            expect(decodeEventLog({ abi: LEGACY_GATE_ABI, topics: [...topics], data })).toEqual(expected);
            expect(decodeEventLog({ abi: LEGACY_INSTRUMENT_ABI, topics: [...topics], data })).toEqual(expected);
            const base: Abi = [...BASE_GATE_ABI, ...BASE_INSTRUMENT_ABI];
            expect(base.some((item) => item.type === 'event' && item.name === 'Initialized')).toBe(false);
        });
    });

    describe('latest ABIs expose OneClickRouter and ERC-2771 / Instrument events and errors', () => {
        test('exports CURRENT_ONE_CLICK_ROUTER_ABI from abis and root entrypoints', () => {
            expect(CURRENT_ONE_CLICK_ROUTER_ABI).toBe(ONE_CLICK_ROUTER_ABI);
            expect(rootEntry.CURRENT_ONE_CLICK_ROUTER_ABI).toBe(CURRENT_ONE_CLICK_ROUTER_ABI);
            expect(rootEntry.ONE_CLICK_ROUTER_ABI).toBe(CURRENT_ONE_CLICK_ROUTER_ABI);

            const executeEntry = CURRENT_ONE_CLICK_ROUTER_ABI.find(
                (x) => x.type === 'function' && x.name === 'execute'
            );
            expect(executeEntry?.stateMutability).toBe('nonpayable');

            const user = '0x0000000000000000000000000000000000001111';
            const target = '0x0000000000000000000000000000000000002222';
            const tradeForCalldata = encodeFunctionData({
                abi: CURRENT_INSTRUMENT_ABI,
                functionName: 'tradeFor',
                args: [
                    user,
                    encodeTradeParam({
                        expiry: 0xffffffff,
                        size: 1n * WAD,
                        amount: 100n * WAD,
                        limitTick: 10,
                        deadline: 1_800_000_000,
                    }),
                ],
            });
            const encoded = encodeFunctionData({
                abi: CURRENT_ONE_CLICK_ROUTER_ABI,
                functionName: 'execute',
                args: [user, [target], [tradeForCalldata]],
            });
            expect(decodeFunctionData({ abi: CURRENT_ONE_CLICK_ROUTER_ABI, data: encoded })).toEqual({
                functionName: 'execute',
                args: [user, [target], [tradeForCalldata]],
            });
        });

        test('CURRENT_GATE_ABI and CURRENT_INSTRUMENT_ABI include forwarder and missing event/error entries', () => {
            const gateFns = CURRENT_GATE_ABI.filter((x) => x.type === 'function').map((x) => x.name);
            const gateErrors = CURRENT_GATE_ABI.filter((x) => x.type === 'error').map((x) => x.name);
            expect(gateFns).toContain('isTrustedForwarder');
            expect(gateErrors).toContain('InvalidForwarderContext');
            expect(CURRENT_GATE_ABI.every((entry) => typeof entry.name === 'string')).toBe(true);

            const instFns = CURRENT_INSTRUMENT_ABI.filter((x) => x.type === 'function').map((x) => x.name);
            const instErrors = CURRENT_INSTRUMENT_ABI.filter((x) => x.type === 'error').map((x) => x.name);
            const instEvents = CURRENT_INSTRUMENT_ABI.filter((x) => x.type === 'event').map((x) => x.name);
            expect(instFns).toContain('isTrustedForwarder');
            expect(instErrors).toEqual(
                expect.arrayContaining(['InvalidForwarderContext', 'NotAllowedViaHandler', 'PlacePaused'])
            );
            expect(instEvents).toEqual(expect.arrayContaining(['PlacePaused', 'UpdateDisableOrderRebate']));
        });
    });

    test('decodes the six-field Base UpdateParam receipt through the public parser', async () => {
        const parser = createInstrumentParser({ chainId: 8453 });
        const event = BASE_INSTRUMENT_EVENTS_ABI.find((item) => item.name === 'UpdateParam')!;
        const param = {
            minMarginAmount: 1n,
            tradingFeeRatio: 2,
            protocolFeeRatio: 3,
            stabilityFeeRatioParam: 987654321n,
            qtype: 1,
            tip: 4n,
        };
        const log = decodeEventLog({
            abi: parser.abi,
            eventName: 'UpdateParam',
            topics: [toEventSelector(event)],
            data: encodeAbiParameters(event.inputs, [param]),
        });
        expect(log.args).toEqual({ param });
        expect(await parser.parseEvent?.({ eventName: 'UpdateParam', args: { param } })).toContain(
            'stabilityFeeRatioParam: 987654321'
        );
    });

    test.each(['AddMarkOutOfRange', 'InstrumentContractAccessDenied', 'InvalidOrderLeverage', 'OiCapExceeded'])(
        'decodes the forwarded Base Instrument error %s',
        async (name) => {
            const parser = createInstrumentParser({ chainId: 8453 });
            const data = toFunctionSelector(`${name}()`);
            const error = decodeContractError(data, parser.abi);
            expect(error).toMatchObject({ name });
            expect(await parser.parseError?.(error)).toBe(name);
        }
    );

    test('decodes and formats the Gate InvalidForwarderContext error', async () => {
        const parser = createGateParser();
        const revert = encodeErrorResult({ abi: parser.abi, errorName: 'InvalidForwarderContext' });
        expect(await parser.parseError?.(decodeContractError(revert, parser.abi))).toBe('InvalidForwarderContext');
    });

    test.each([
        { version: 'current', abi: CURRENT_INSTRUMENT_ABI, events: CURRENT_INSTRUMENT_EVENTS_ABI },
        { version: 'legacy', abi: LEGACY_INSTRUMENT_ABI, events: LEGACY_INSTRUMENT_EVENTS_ABI },
        { version: 'Base', abi: BASE_INSTRUMENT_ABI, events: BASE_INSTRUMENT_EVENTS_ABI },
    ])('matches all $version Instrument events and round-trips a PlacePaused log', async ({ abi, events }) => {
        expect(events).toEqual(abi.filter((item) => item.type === 'event'));
        const [topic] = encodeEventTopics({ abi: events, eventName: 'PlacePaused' });
        expect(topic).toBe(toEventSelector('PlacePaused(bool)'));
        const log = decodeEventLog({
            abi,
            eventName: 'PlacePaused',
            topics: [topic],
            data: encodeAbiParameters([{ type: 'bool' }], [true]),
        });
        expect(log).toEqual({ eventName: 'PlacePaused', args: { paused: true } });
        if (!log.args) throw new Error('PlacePaused log is missing its paused flag');
        expect(await createInstrumentParser().parseEvent?.({ eventName: log.eventName, args: log.args })).toBe(
            'PlacePaused(paused: true)'
        );
    });

    describe('Instrument parser decodes signed int128 halves in UpdateFundingIndex', () => {
        const parser = createInstrumentParser();

        test.each([
            [0n, 0n, 'UpdateFundingIndex(longFundingIndex: 0, shortFundingIndex: 0)'],
            [
                1_250_000_000_000_000_000n,
                500_000_000_000_000_000n,
                'UpdateFundingIndex(longFundingIndex: 1.25, shortFundingIndex: 0.5)',
            ],
            [
                -1_500_000_000_000_000_000n,
                2_250_000_000_000_000_000n,
                'UpdateFundingIndex(longFundingIndex: -1.5, shortFundingIndex: 2.25)',
            ],
            [
                750_000_000_000_000_000n,
                -3_125_000_000_000_000_000n,
                'UpdateFundingIndex(longFundingIndex: 0.75, shortFundingIndex: -3.125)',
            ],
            [-2n * WAD, -4n * WAD, 'UpdateFundingIndex(longFundingIndex: -2, shortFundingIndex: -4)'],
        ])('formats long=%s, short=%s as %s', async (longIdx, shortIdx, expected) => {
            const packed = packFundingIndex(longIdx, shortIdx);
            const topics = encodeEventTopics({
                abi: CURRENT_INSTRUMENT_ABI,
                eventName: 'UpdateFundingIndex',
            });
            const data = encodeAbiParameters([{ type: 'uint256' }], [packed]);
            const decodedLog = decodeEventLog({
                abi: CURRENT_INSTRUMENT_ABI,
                topics: topics as [`0x${string}`, ...`0x${string}`[]],
                data,
            });
            expect(await parser.parseEvent?.(decodedLog)).toBe(expected);
        });

        test('formats UpdateDisableOrderRebate and handler custom errors', async () => {
            expect(
                await parser.parseEvent?.({
                    eventName: 'UpdateDisableOrderRebate',
                    args: { disableOrderRebate: false },
                })
            ).toBe('UpdateDisableOrderRebate(disableOrderRebate: false)');

            expect(
                await parser.parseError?.({
                    kind: 'custom',
                    name: 'NotAllowedViaHandler',
                    args: [],
                    message: 'NotAllowedViaHandler',
                })
            ).toBe('NotAllowedViaHandler');

            expect(
                await parser.parseError?.({
                    kind: 'custom',
                    name: 'InvalidForwarderContext',
                    args: [],
                    message: 'InvalidForwarderContext',
                })
            ).toBe('InvalidForwarderContext');
        });
    });
});
