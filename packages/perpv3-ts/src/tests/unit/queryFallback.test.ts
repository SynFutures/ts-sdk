import { describe, expect, jest, test } from '@jest/globals';
import { base, mainnet } from 'viem/chains';
import {
    createPublicClient,
    custom,
    decodeFunctionData,
    encodeFunctionData,
    encodeFunctionResult,
    multicall3Abi,
    type Address,
    type Chain,
    type Hex,
    type Transport,
} from 'viem';
import { getABI } from '../../abis';
import type { ApiSigner } from '../../apis/interfaces';
import { WAD } from '../../constants';
import { PerpClient } from '../../client';
import { wadToSqrtX96 } from '../../math';
import { inquireByBaseSize, type ApiConfig, type RpcConfig } from '../../queries';
import { fetchOnchainContext } from '../../queries/rpc';
import { QuotationWithSize, UserSetting } from '../../types';
import { mockPublicClient } from '../helpers/viem';

const CHAIN_ID = 8453;
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000' as Address;
const OBSERVER_ADDRESS = '0x0000000000000000000000000000000000000002' as Address;
const SQRT_PX96_ONE = 79228162514264337593543950336n; // 2^96

function buildRawContext(instrument: Address, expiry: number) {
    return {
        setting: {
            symbol: 'TEST',
            config: ZERO_ADDRESS,
            gate: ZERO_ADDRESS,
            market: ZERO_ADDRESS,
            quote: ZERO_ADDRESS,
            decimals: 18,
            initialMarginRatio: 100,
            maintenanceMarginRatio: 50,
            placePaused: false,
            fundingHour: 0,
            disableOrderRebate: false,
            param: {
                minMarginAmount: 0n,
                tradingFeeRatio: 0,
                protocolFeeRatio: 0,
                qtype: 0,
                tip: 0n,
            },
        },
        condition: 0,
        amm: {
            expiry,
            timestamp: 0,
            status: 1,
            tick: 0,
            sqrtPX96: SQRT_PX96_ONE,
            liquidity: 1n,
            totalLiquidity: 1n,
            totalShort: 0n,
            openInterests: 0n,
            totalLong: 0n,
            involvedFund: 0n,
            feeIndex: 0n,
            protocolFee: 0n,
            longSocialLossIndex: 0n,
            shortSocialLossIndex: 0n,
            longFundingIndex: 0n,
            shortFundingIndex: 0n,
            insuranceFund: 0n,
            settlementPrice: 0n,
        },
        priceData: {
            instrument,
            expiry,
            markPrice: 0n,
            spotPrice: 0n,
            benchmarkPrice: 0n,
            feeder0: ZERO_ADDRESS,
            feeder1: ZERO_ADDRESS,
            feeder0UpdatedAt: 0n,
            feeder1UpdatedAt: 0n,
        },
        portfolio: {
            oids: [],
            rids: [],
            position: {
                balance: 0n,
                size: 0n,
                entryNotional: 0n,
                entrySocialLossIndex: 0n,
                entryFundingIndex: 0n,
            },
            orders: [],
            ranges: [],
            ordersTaken: [],
        },
        quotation: {
            benchmark: 0n,
            sqrtFairPX96: 0n,
            tick: 0,
            mark: 0n,
            entryNotional: 0n,
            fee: 0n,
            minAmount: 0n,
            sqrtPostFairPX96: 0n,
            postTick: 0,
        },
        quoteState: {
            quote: ZERO_ADDRESS,
            decimals: 18,
            symbol: 'USDC',
            threshold: 0n,
            reserve: 0n,
            balance: 0n,
            allowance: 0n,
            fundFlow: {
                totalIn: 0n,
                totalOut: 0n,
            },
            pending: {
                timestamp: 0,
                native: false,
                amount: 0n,
                exemption: 0n,
            },
        },
        spacing: {
            pearl: 1,
            order: 1,
            range: 1,
        },
        blockInfo: {
            timestamp: 0,
            height: 0,
        },
    };
}

function buildMockRpcConfig(instrument: Address, expiry: number, blockHeight = 0): RpcConfig {
    const rawContext = buildRawContext(instrument, expiry);
    rawContext.blockInfo.height = blockHeight;
    const multicall = jest.fn();
    const readContract = jest.fn(async (request: unknown) => {
        const functionName = (request as { functionName?: string }).functionName;
        switch (functionName) {
            case 'fetchOnChainContext':
                return rawContext;
            case 'querySetting':
                return [0n];
            case 'inquireByTick':
                return [0n, rawContext.quotation] as const;
            case 'inquireByBase':
                return [rawContext.quotation, { timestamp: 0, height: 0 }] as const;
            case 'liquidityDetails':
                return [
                    { sqrtPX96: SQRT_PX96_ONE, tick: 0, liquidity: 1n },
                    [] as const,
                    [] as const,
                    { timestamp: 0, height: 0 },
                ] as const;
            default:
                throw new Error(`Unexpected readContract functionName: ${String(functionName)}`);
        }
    });

    const publicClient = mockPublicClient({ multicall, readContract });

    return {
        chainId: CHAIN_ID,
        publicClient,
        observer: { address: OBSERVER_ADDRESS, version: 'current' },
    };
}

describe('Base RPC context stability fee settings', () => {
    const instrument = '0x0000000000000000000000000000000000000010';
    const gate = '0x208B443983D8BcC8578e9D86Db23FbA547071270';
    const packedParam = 4n << 40n;

    test.each([0n, packedParam])('decodes setting %s at the height reported by the Observer', async (param) => {
        const context = buildRawContext(instrument, 1);
        Object.assign(context.setting.param, { tradingFeeRatio: 4, protocolFeeRatio: 3 });
        Object.assign(context.blockInfo, { height: 21 });
        const quotation = new QuotationWithSize(1n, {
            ...context.quotation,
            benchmark: WAD,
            mark: WAD,
            sqrtFairPX96: SQRT_PX96_ONE,
            sqrtPostFairPX96: wadToSqrtX96((106n * WAD) / 100n),
            entryNotional: 1n,
            fee: 1n,
        });
        const instrumentAbi = getABI('current', 'Instrument');
        const slot5 = (2n << 224n) | (param << 160n) | (3n << 144n) | (4n << 128n);
        const request = jest
            .fn<(_rpc: { method: string; params?: unknown }) => Promise<`0x${string}`>>()
            .mockResolvedValueOnce(
                encodeFunctionResult({
                    abi: getABI('current', 'Observer'),
                    functionName: 'fetchOnChainContext',
                    result: context,
                })
            )
            .mockResolvedValueOnce(
                encodeFunctionResult({ abi: instrumentAbi, functionName: 'querySetting', result: [slot5] })
            );
        const publicClient = createPublicClient({ transport: custom({ request }, { retryCount: 0 }) });
        const snapshot = await fetchOnchainContext(instrument, 1, {
            chainId: CHAIN_ID,
            publicClient,
            observer: { address: OBSERVER_ADDRESS, version: 'current' },
        });

        expect(request).toHaveBeenCalledTimes(2);
        expect(request.mock.calls[1][0]).toMatchObject({
            method: 'eth_call',
            params: [
                {
                    to: instrument,
                    data: encodeFunctionData({ abi: instrumentAbi, functionName: 'querySetting', args: [[5n]] }),
                },
                '0x15',
            ],
        });
        expect(snapshot.instrumentSetting.stabilityFeeRatioParam).toBe(param);
        expect(snapshot.chainId).toBe(CHAIN_ID);
        expect(snapshot.with({}).isBase).toBe(true);
        expect(snapshot.with({ chainId: 143, hasStabilityFee: true }).isBase).toBe(false);
        if (param !== 0n) expect(() => snapshot.validateTradeContext(quotation)).toThrow('TradeStabilityFeeLimit');
        expect(snapshot.validateTradeContext(quotation, undefined, { limitStabilityFeeRatio: 24 })).toBeUndefined();
        expect(snapshot.evaluateTradeStabilityFee(quotation, { limitStabilityFeeRatio: 24 })).toEqual({
            stabilityFeeRatio: param === 0n ? 0 : 24,
            stabilityFee: 0n,
            totalFee: 1n,
        });
    });

    test.each([
        [{ blockNumber: 0n }, { blockNumber: 0n }, 21],
        [{ blockTag: 'pending' }, { blockTag: 'pending' }, 999],
    ] as const)('pins the Base Gate fallback using %p', async (options, expected, height) => {
        const context = buildRawContext(instrument, 1);
        context.setting.gate = gate;
        context.blockInfo.height = height;
        const readContract = jest
            .fn<(_request: unknown) => Promise<unknown>>()
            .mockResolvedValueOnce(context)
            .mockResolvedValueOnce([packedParam << 160n]);
        const snapshot = await fetchOnchainContext(
            instrument,
            1,
            {
                chainId: mainnet.id,
                publicClient: mockPublicClient({ readContract }),
                observer: { address: OBSERVER_ADDRESS, version: 'current' },
            },
            undefined,
            undefined,
            options
        );
        expect(readContract).toHaveBeenLastCalledWith(
            expect.objectContaining({ functionName: 'querySetting', ...expected })
        );
        expect(snapshot.instrumentSetting.stabilityFeeRatioParam).toBe(packedParam);
    });

    test('batches pending Base context and querySetting([5n]) in one atomic pending multicall even with tiny batchSize', async () => {
        const context = buildRawContext(instrument, 1);
        context.blockInfo.height = 999; // unmined pending height must NOT be converted into blockNumber
        const instrumentAbi = getABI('current', 'Instrument');
        const observerResult = encodeFunctionResult({
            abi: getABI('current', 'Observer'),
            functionName: 'fetchOnChainContext',
            result: context,
        });
        const slot5Result = encodeFunctionResult({
            abi: instrumentAbi,
            functionName: 'querySetting',
            result: [packedParam << 160n],
        });
        const multicall3Abi = [
            {
                type: 'function',
                name: 'aggregate3',
                stateMutability: 'payable',
                inputs: [
                    {
                        name: 'calls',
                        type: 'tuple[]',
                        components: [
                            { name: 'target', type: 'address' },
                            { name: 'allowFailure', type: 'bool' },
                            { name: 'callData', type: 'bytes' },
                        ],
                    },
                ],
                outputs: [
                    {
                        name: 'returnData',
                        type: 'tuple[]',
                        components: [
                            { name: 'success', type: 'bool' },
                            { name: 'returnData', type: 'bytes' },
                        ],
                    },
                ],
            },
        ] as const;
        const request = jest.fn<(_rpc: { method: string; params?: unknown }) => Promise<`0x${string}`>>(async () =>
            encodeFunctionResult({
                abi: multicall3Abi,
                functionName: 'aggregate3',
                result: [
                    { success: true, returnData: observerResult },
                    { success: true, returnData: slot5Result },
                ],
            })
        );
        // Chainless client uses viem deployless multicall and batchSize: 0 overrides tiny client batchSize
        const publicClient = createPublicClient({
            batch: { multicall: { batchSize: 1 } },
            transport: custom({ request }, { retryCount: 0 }),
        });
        const snapshot = await fetchOnchainContext(
            instrument,
            1,
            {
                chainId: CHAIN_ID,
                publicClient,
                observer: { address: OBSERVER_ADDRESS, version: 'current' },
            },
            undefined,
            undefined,
            { blockTag: 'pending' }
        );

        expect(request).toHaveBeenCalledTimes(1);
        expect(request.mock.calls[0][0]).toMatchObject({
            method: 'eth_call',
            params: [expect.objectContaining({ data: expect.any(String) }), 'pending'],
        });
        expect((request.mock.calls[0][0].params as [{ to?: string }])[0].to).toBeUndefined();
        expect(snapshot.isPendingBlock).toBe(true);
        expect(snapshot.instrumentSetting.stabilityFeeRatioParam).toBe(packedParam);

        // Non-Base pending read stays a direct Observer eth_call (no multicall)
        const nonBaseRequest = jest.fn<(_rpc: { method: string; params?: unknown }) => Promise<`0x${string}`>>(
            async () => observerResult
        );
        const nonBaseClient = createPublicClient({ transport: custom({ request: nonBaseRequest }, { retryCount: 0 }) });
        const nonBaseSnapshot = await fetchOnchainContext(
            instrument,
            1,
            {
                chainId: mainnet.id,
                publicClient: nonBaseClient,
                observer: { address: OBSERVER_ADDRESS, version: 'current' },
            },
            undefined,
            undefined,
            { blockTag: 'pending' }
        );
        expect(nonBaseRequest).toHaveBeenCalledTimes(1);
        expect(nonBaseRequest.mock.calls[0][0]).toMatchObject({
            method: 'eth_call',
            params: [expect.objectContaining({ to: OBSERVER_ADDRESS }), 'pending'],
        });
        expect(nonBaseSnapshot.isPendingBlock).toBe(true);
    });
});

describe('PerpClient fallback (API -> rpcFallback)', () => {
    const userSetting = new UserSetting({
        deadlineSeconds: 10,
        slippageBps: 10,
        leverageWad: 1n * WAD,
        markPriceBufferInBps: 1,
    });

    test('rejects a known wrong RPC chain before reading, including after an API failure', async () => {
        const rpc = buildMockRpcConfig(ZERO_ADDRESS, 1);
        const wrongChain = { ...rpc, publicClient: { ...rpc.publicClient, chain: mainnet } };
        await expect(inquireByBaseSize(ZERO_ADDRESS, 1, 1n, wrongChain)).rejects.toThrow('RPC client chain 1');
        const signer = {
            sign: jest.fn(() => {
                throw new Error('API unavailable');
            }),
        };
        const client = new PerpClient({ chainId: CHAIN_ID, signer }, userSetting, ZERO_ADDRESS, 1, {
            rpcFallback: wrongChain,
        });
        await expect(client.inquire(1n)).rejects.toMatchObject({
            cause: expect.objectContaining({ message: expect.stringContaining('RPC client chain 1') }),
        });
        expect(signer.sign).toHaveBeenCalled();
        expect(rpc.publicClient.readContract).not.toHaveBeenCalled();
        expect(rpc.publicClient.multicall).not.toHaveBeenCalled();
        await expect(inquireByBaseSize(ZERO_ADDRESS, 1, 1n, rpc)).resolves.toBeDefined();
    });

    test('reads a pinned snapshot directly from the Observer with a chainless viem client', async () => {
        const abi = getABI('current', 'Observer');
        const response = encodeFunctionResult({
            abi,
            functionName: 'fetchOnChainContext',
            result: buildRawContext(ZERO_ADDRESS, 1),
        });
        const request = jest.fn(async (_rpc: { method: string; params?: unknown }) => response);
        const publicClient = createPublicClient({ transport: custom({ request }, { retryCount: 0 }) });
        const client = new PerpClient(
            { chainId: mainnet.id, publicClient, observer: { address: OBSERVER_ADDRESS, version: 'current' } },
            userSetting,
            ZERO_ADDRESS,
            1
        );
        const snapshot = await client.getSnapshot(undefined, undefined, { blockNumber: 21n });
        expect(snapshot.instrumentAddress).toBe(ZERO_ADDRESS);
        expect(request).toHaveBeenCalledTimes(1);
        expect(request.mock.calls[0][0]).toEqual(
            expect.objectContaining({
                method: 'eth_call',
                params: [expect.objectContaining({ to: OBSERVER_ADDRESS }), '0x15'],
            })
        );
    });

    test('reads the portfolio and the requested pearls in one pending eth_call', async () => {
        const abi = getABI('current', 'Observer');
        const context = buildRawContext(ZERO_ADDRESS, 1);
        const pearl = {
            liquidityGross: 0n,
            liquidityNet: 0n,
            nonce: 7,
            left: 0n,
            taken: 0n,
            fee: 0n,
            entrySocialLossIndex: 0n,
            entryFundingIndex: 0n,
        };
        const response = encodeFunctionResult({
            abi: multicall3Abi,
            functionName: 'aggregate3',
            result: [
                {
                    success: true,
                    returnData: encodeFunctionResult({ abi, functionName: 'fetchOnChainContext', result: context }),
                },
                {
                    success: true,
                    returnData: encodeFunctionResult({
                        abi: getABI('current', 'Instrument'),
                        functionName: 'querySetting',
                        result: [3n << 160n],
                    }),
                },
                {
                    success: true,
                    returnData: encodeFunctionResult({ abi, functionName: 'getPearls', result: [pearl] }),
                },
            ],
        });
        const request = jest.fn(async (_rpc: { method: string; params?: unknown }) => response);
        const publicClient = createPublicClient<Transport, Chain>({
            chain: base,
            transport: custom({ request }),
            batch: { multicall: { batchSize: 1 } },
        });
        const client = new PerpClient(
            { chainId: CHAIN_ID, publicClient, observer: { address: OBSERVER_ADDRESS, version: 'current' } },
            userSetting,
            ZERO_ADDRESS,
            1
        );
        const snapshot = await client.getSnapshot(OBSERVER_ADDRESS, undefined, {
            blockTag: 'pending',
            pearlTicks: [-20, -20],
        });
        expect(request).toHaveBeenCalledTimes(1);
        const [{ method, params }] = request.mock.calls[0];
        expect(method).toBe('eth_call');
        const [call, tag] = params as [{ to: Address; data: Hex }, string];
        expect(tag).toBe('pending');
        expect(call.to.toLowerCase()).toBe(base.contracts.multicall3.address.toLowerCase());
        const aggregate = decodeFunctionData({ abi: multicall3Abi, data: call.data });
        if (aggregate.functionName !== 'aggregate3') throw new Error('Expected an aggregate3 call');
        const [calls] = aggregate.args;
        expect(
            calls.map(({ target, callData }) => [
                target,
                decodeFunctionData({
                    abi: target === OBSERVER_ADDRESS ? abi : getABI('current', 'Instrument'),
                    data: callData,
                }),
            ])
        ).toEqual([
            [OBSERVER_ADDRESS, { functionName: 'fetchOnChainContext', args: [ZERO_ADDRESS, 1, OBSERVER_ADDRESS, 0n] }],
            [ZERO_ADDRESS, { functionName: 'querySetting', args: [[5n]] }],
            [OBSERVER_ADDRESS, { functionName: 'getPearls', args: [ZERO_ADDRESS, 1, [-20]] }],
        ]);
        expect(snapshot.instrumentSetting.stabilityFeeRatioParam).toBe(3n);
        expect(snapshot.getPearlNonce(-20)).toBe(7);
        expect(snapshot.getPearlNonce(-10)).toBeUndefined();
        expect(snapshot.with({ blockInfo: snapshot.blockInfo }).getPearlNonce(-20)).toBeUndefined();
    });

    test('compares the instrument address and expiry when matching pairs', () => {
        const instrument = '0x000000000000000000000000000000000000dead';
        const checksum = '0x000000000000000000000000000000000000dEaD';
        const client = new PerpClient({ chainId: CHAIN_ID }, userSetting, instrument, 1);
        expect(client.isForPair(checksum, 1)).toBe(true);
        expect(client.isForPair(ZERO_ADDRESS, 1)).toBe(false);
        expect(client.isForPair(checksum, 2)).toBe(false);
    });

    test('isolates default WebSockets and shares only an explicitly supplied client', () => {
        const config = { chainId: CHAIN_ID };
        const first = new PerpClient(config, userSetting, ZERO_ADDRESS, 1);
        const second = new PerpClient(config, userSetting, ZERO_ADDRESS, 1);
        expect(first.websocket).not.toBe(second.websocket);
        expect(new PerpClient(config, userSetting, ZERO_ADDRESS, 1, { websocket: first.websocket }).websocket).toBe(
            first.websocket
        );
    });

    test('rejects a legacy Observer context before sending an RPC request', async () => {
        const rpc = buildMockRpcConfig(ZERO_ADDRESS, 1);
        const client = new PerpClient(
            { ...rpc, observer: { ...rpc.observer, version: 'legacy' } },
            userSetting,
            ZERO_ADDRESS,
            1
        );
        await expect(client.getSnapshot()).rejects.toThrow('current Observer');
        expect(rpc.publicClient.multicall).not.toHaveBeenCalled();
    });

    test('reads each latest order book level at the height returned by its context', async () => {
        const config = buildMockRpcConfig(ZERO_ADDRESS, 1, 21);
        const client = new PerpClient(config, userSetting, ZERO_ADDRESS, 1);
        await client.getOrderBook();
        expect(config.publicClient.multicall).not.toHaveBeenCalled();
        const reads = jest.mocked(config.publicClient.readContract).mock.calls;
        expect(reads.length).toBeGreaterThan(1);
        expect(reads[0][0].functionName).toBe('fetchOnChainContext');
        for (const [request] of reads.slice(1)) expect(request).toMatchObject({ blockNumber: 21n });
        await expect(client.getOrderBook(1, { blockTag: 'pending' })).rejects.toThrow('cannot be pinned');
    });

    test('block zero bypasses the API and pins every liquidity read', async () => {
        const rpcFallback = buildMockRpcConfig(ZERO_ADDRESS, 0xffffffff);
        const signer = {
            sign: jest.fn(() => {
                throw new Error('unexpected API call');
            }),
        };
        const config = { chainId: CHAIN_ID, signer };
        const client = new PerpClient(config, userSetting, ZERO_ADDRESS, 0xffffffff, { rpcFallback });
        await client.getOrderBook(0, { blockNumber: 0n });
        expect(signer.sign).not.toHaveBeenCalled();
        expect(rpcFallback.publicClient.readContract).toHaveBeenCalledWith(
            expect.objectContaining({ blockNumber: 0n })
        );
        await expect(inquireByBaseSize(ZERO_ADDRESS, 0xffffffff, 1n, config, { blockTag: 'earliest' })).rejects.toThrow(
            'require an RPC'
        );
    });

    test.each([
        ['getSnapshot', (client: PerpClient) => client.getSnapshot()],
        ['getQuotation', (client: PerpClient) => client.getQuotation(0)],
        ['inquire', (client: PerpClient) => client.inquire(1n)],
        ['getOrderBook', (client: PerpClient) => client.getOrderBook(0)],
    ] as const)('%s retains both original errors when API and RPC fail', async (method, query) => {
        const apiError = new Error('API signer unavailable');
        const rpcError = new Error('RPC unavailable');
        const failRpc = jest.fn(async () => {
            throw rpcError;
        });
        const rpcFallback: RpcConfig = {
            chainId: CHAIN_ID,
            observer: { address: OBSERVER_ADDRESS, version: 'current' },
            publicClient: mockPublicClient({ multicall: failRpc, readContract: failRpc }),
        };
        const client = new PerpClient(
            {
                chainId: CHAIN_ID,
                signer: {
                    sign: () => {
                        throw apiError;
                    },
                },
            },
            userSetting,
            ZERO_ADDRESS,
            0xffffffff,
            { rpcFallback }
        );

        expect.assertions(4);
        try {
            await query(client);
        } catch (error) {
            expect(error).toBeInstanceOf(AggregateError);
            if (!(error instanceof AggregateError)) throw error;
            expect(error.message).toContain(`PerpClient.${method} failed`);
            expect(error.errors[0]).toBe(apiError);
            expect(error.errors[1]).toBe(rpcError);
        }
    });

    test('constructor throws on chainId mismatch between ApiConfig and rpcFallback', () => {
        const instrument = '0x0000000000000000000000000000000000000001' as Address;
        const expiry = 0xffffffff;
        const rpcFallback = buildMockRpcConfig(instrument, expiry);

        const apiConfig: ApiConfig = {
            chainId: CHAIN_ID + 1,
            signer: { sign: () => ({ 'X-Api-Nonce': 'test', 'X-Api-Sign': 'test', 'X-Api-Ts': 0 }) },
        };

        expect(() => new PerpClient(apiConfig, userSetting, instrument, expiry, { rpcFallback })).toThrow(
            'rpcFallback.chainId'
        );
    });

    test('getSnapshot falls back to rpcFallback when API fails', async () => {
        const instrument = '0x0000000000000000000000000000000000000001' as Address;
        const expiry = 0xffffffff;
        const rpcFallback = buildMockRpcConfig(instrument, expiry);

        const signer: ApiSigner = {
            sign: () => {
                throw new Error('signer not available');
            },
        };

        const apiConfig: ApiConfig = {
            chainId: CHAIN_ID,
            signer,
        };

        const client = new PerpClient(apiConfig, userSetting, instrument, expiry, { rpcFallback });
        const snapshot = await client.getSnapshot();
        expect(snapshot.instrumentAddress).toBe(instrument);
    });

    test('getQuotation falls back to rpcFallback when API fails', async () => {
        const instrument = '0x0000000000000000000000000000000000000001' as Address;
        const expiry = 0xffffffff;
        const rpcFallback = buildMockRpcConfig(instrument, expiry);

        const signer: ApiSigner = {
            sign: () => {
                throw new Error('signer not available');
            },
        };

        const apiConfig: ApiConfig = {
            chainId: CHAIN_ID,
            signer,
        };

        const client = new PerpClient(apiConfig, userSetting, instrument, expiry, { rpcFallback });
        const quotation = await client.getQuotation(0);
        expect(quotation.size).toBe(0n);
        expect(quotation.quotation.tick).toBe(0);
    });

    test('inquire falls back to rpcFallback when API fails', async () => {
        const instrument = '0x0000000000000000000000000000000000000001' as Address;
        const expiry = 0xffffffff;
        const rpcFallback = buildMockRpcConfig(instrument, expiry);

        const signer: ApiSigner = {
            sign: () => {
                throw new Error('signer not available');
            },
        };

        const apiConfig: ApiConfig = {
            chainId: CHAIN_ID,
            signer,
        };

        const client = new PerpClient(apiConfig, userSetting, instrument, expiry, { rpcFallback });
        const quotation = await client.inquire(1n);
        expect(quotation.tick).toBe(0);
    });

    test('getOrderBook falls back to rpcFallback when API fails', async () => {
        const instrument = '0x0000000000000000000000000000000000000001' as Address;
        const expiry = 0xffffffff;
        const rpcFallback = buildMockRpcConfig(instrument, expiry);

        const signer: ApiSigner = {
            sign: () => {
                throw new Error('signer not available');
            },
        };

        const apiConfig: ApiConfig = {
            chainId: CHAIN_ID,
            signer,
        };

        const client = new PerpClient(apiConfig, userSetting, instrument, expiry, { rpcFallback });

        // length=0 keeps the orderbook-side construction minimal for tests.
        const orderBook = await client.getOrderBook(0);
        expect(orderBook).not.toBeNull();
    });

    test('getOrderBook falls back to rpcFallback when API returns null', async () => {
        const instrument = '0x0000000000000000000000000000000000000001' as Address;
        const expiry = 0xffffffff;
        const rpcFallback = buildMockRpcConfig(instrument, expiry);

        const signer: ApiSigner = { sign: () => ({ 'X-Api-Nonce': 'test', 'X-Api-Sign': 'test', 'X-Api-Ts': 0 }) };
        const getSpy = jest.fn(async () => Response.json({ code: 0, data: null }));

        const apiConfig: ApiConfig = {
            chainId: CHAIN_ID,
            signer,
            fetch: getSpy,
        };

        const client = new PerpClient(apiConfig, userSetting, instrument, expiry, { rpcFallback });

        // length=0 keeps the orderbook-side construction minimal for tests.
        const orderBook = await client.getOrderBook(0);
        expect(orderBook).not.toBeNull();
        expect(getSpy).toHaveBeenCalled();
    });
});

describe('direct API query helpers', () => {
    test('notional quotes use the configured fetch and base URL', async () => {
        const customFetch = jest.fn(async (_url: Parameters<typeof fetch>[0]) =>
            Response.json({
                code: 0,
                data: {
                    benchmark: '0',
                    sqrtFairPX96: '0',
                    tick: 0,
                    mark: '0',
                    entryNotional: '0',
                    fee: '0',
                    minAmount: '0',
                    sqrtPostFairPX96: '0',
                    postTick: 0,
                    size: '1',
                },
            })
        );
        const signer: ApiSigner = { sign: () => ({ 'X-Api-Nonce': 'test', 'X-Api-Sign': 'test', 'X-Api-Ts': 0 }) };
        const client = new PerpClient(
            { chainId: CHAIN_ID, signer, baseUrl: 'https://custom.example', fetch: customFetch },
            new UserSetting({ slippageBps: 0, deadlineSeconds: 60, leverageWad: WAD }),
            ZERO_ADDRESS,
            1
        );
        await expect(
            client.market!.fetchFuturesInstrumentInquireByNotional({
                chainId: CHAIN_ID,
                instrument: ZERO_ADDRESS,
                expiry: 1,
                notional: '1',
                long: true,
            })
        ).resolves.toMatchObject({ tick: 0, size: 1n });
        expect(customFetch).toHaveBeenCalledTimes(1);
        const url = new URL(String(customFetch.mock.calls[0][0]));
        expect(url.origin + url.pathname).toBe('https://custom.example/v4/public/market/inquireByNotional');
    });

    test('inquireByBaseSize honors an explicit API fetch implementation', async () => {
        const instrument = '0x0000000000000000000000000000000000000001' as Address;
        const expiry = 0xffffffff;
        const signer: ApiSigner = { sign: () => ({ 'X-Api-Nonce': 'test', 'X-Api-Sign': 'test', 'X-Api-Ts': 0 }) };
        const customGetSpy = jest.fn(async () =>
            Response.json({
                code: 0,
                data: {
                    benchmark: '0',
                    sqrtFairPX96: '0',
                    tick: 0,
                    mark: '0',
                    entryNotional: '0',
                    fee: '0',
                    minAmount: '0',
                    sqrtPostFairPX96: '0',
                    postTick: 0,
                },
            })
        );

        const quotation = await inquireByBaseSize(instrument, expiry, 1n, {
            chainId: CHAIN_ID,
            signer,
            fetch: customGetSpy,
        });

        expect(quotation.tick).toBe(0);
        expect(customGetSpy).toHaveBeenCalled();
    });
});
