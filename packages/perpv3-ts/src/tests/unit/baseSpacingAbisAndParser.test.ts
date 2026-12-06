import {
    decodeEventLog,
    decodeFunctionData,
    encodeAbiParameters,
    encodeEventTopics,
    encodeFunctionData,
    getAddress,
} from 'viem';
import * as rootEntry from '../../index';
import {
    CURRENT_GATE_ABI,
    CURRENT_INSTRUMENT_ABI,
    CURRENT_ONE_CLICK_ROUTER_ABI,
    LEGACY_CONFIG_ABI,
    LEGACY_GATE_ABI,
    LEGACY_INSTRUMENT_ABI,
    LEGACY_OBSERVER_ABI,
    ONE_CLICK_ROUTER_ABI,
    getABI,
} from '../../abis';
import { WAD } from '../../constants';
import { getPerpInfo } from '../../info';
import { asUint128 } from '../../math';
import { createInstrumentParser } from '../../parsers';
import { encodeBatchPlaceParam, encodeTradeParam } from '../../utils/encode';

function packFundingIndex(longFundingIndex: bigint, shortFundingIndex: bigint): bigint {
    const low = asUint128(longFundingIndex);
    const high = asUint128(shortFundingIndex);
    return (high << 128n) | low;
}

describe('S1: Base spacing, WETH metadata, ABI parity, and signed UpdateFundingIndex', () => {
    describe('getPerpInfo spacing and wethAddress', () => {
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

    describe('legacy ABIs match Base (origin/base-main) without Blast-only entries', () => {
        test('LEGACY_INSTRUMENT_ABI supports batchPlace, setPlacePaused, setFundingHour, and removes Blast methods', () => {
            const fnNames = LEGACY_INSTRUMENT_ABI.filter((x) => x.type === 'function').map((x) => x.name);
            expect(fnNames).toEqual(
                expect.arrayContaining([
                    'batchPlace',
                    'setPlacePaused',
                    'placePaused',
                    'setFundingHour',
                    'fundingHour',
                    'setLeverage',
                ])
            );
            expect(fnNames).not.toContain('claimYield');
            expect(fnNames).not.toContain('configureYieldMode');
            expect(fnNames).not.toContain('syncPointsOperator');
            expect(fnNames).not.toContain('tradeFor');

            const eventNames = LEGACY_INSTRUMENT_ABI.filter((x) => x.type === 'event').map((x) => x.name);
            expect(eventNames).toEqual(expect.arrayContaining(['PlacePaused', 'UpdateFundingHour']));

            const errorNames = LEGACY_INSTRUMENT_ABI.filter((x) => x.type === 'error').map((x) => x.name);
            expect(errorNames).toEqual(
                expect.arrayContaining(['PlacePaused', 'TradeStabilityFeeLimit', 'ForbidNegativeAdjust'])
            );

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
            expect(decodeFunctionData({ abi: LEGACY_INSTRUMENT_ABI, data: calldata })).toEqual({
                functionName: 'batchPlace',
                args: [batchArgs],
            });
        });

        test('LEGACY_CONFIG_ABI, LEGACY_GATE_ABI, and LEGACY_OBSERVER_ABI match Base deployment', () => {
            const configFns = LEGACY_CONFIG_ABI.filter((x) => x.type === 'function').map((x) => x.name);
            expect(configFns).toEqual(
                expect.arrayContaining([
                    'restrictLp',
                    'enableLpWhitelistForQuote',
                    'isAuthorizedLp',
                    'lpWhitelist',
                    'setLpWhiteList',
                ])
            );
            expect(configFns).not.toContain('blastPointsAddress');
            expect(configFns).not.toContain('blastPointsOperator');
            expect(configFns).not.toContain('setBlastPointsAddress');
            expect(configFns).not.toContain('setBlastPointsOperator');
            expect(configFns).not.toContain('openLp');
            expect(configFns).not.toContain('disableLpWhitelist');

            const gateFns = LEGACY_GATE_ABI.filter((x) => x.type === 'function').map((x) => x.name);
            expect(gateFns).not.toContain('claimYield');
            expect(gateFns).not.toContain('configureYieldMode');
            expect(gateFns).not.toContain('syncPointsOperator');

            const observerFns = LEGACY_OBSERVER_ABI.filter((x) => x.type === 'function').map((x) => x.name);
            expect(observerFns).toEqual(expect.arrayContaining(['inquireByTick', 'sizeToTick']));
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
            expect(CURRENT_GATE_ABI.some((x) => x.type === 'receive' && x.stateMutability === 'payable')).toBe(true);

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

        test('formats PlacePaused, UpdateDisableOrderRebate, and handler custom errors', async () => {
            expect(
                await parser.parseEvent?.({
                    eventName: 'PlacePaused',
                    args: { paused: true },
                })
            ).toBe('PlacePaused(paused: true)');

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
