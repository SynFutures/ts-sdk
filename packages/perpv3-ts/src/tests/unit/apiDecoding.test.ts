import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Address } from 'viem';
import { getApiData, requireApiData, type ApiEnvelope } from '../../apis/base';
import {
    decodeDepthChartLiquidityDetails,
    decodeFuturesInstrument,
    decodeGateBalances,
    decodeMmInstrumentInfoList,
    decodeMmPositionList,
    decodeMmWalletBalance,
    decodeOrderBookSteps,
    decodePortfolioList,
    decodeQuotation,
    decodeQuotationWithSize,
} from '../../apis/decoders';
import { parseJsonPreservingLargeIntegers, toBigIntValue } from '../../apis/codecs';
import { buildOnChainContextFromQuery } from '../../apis/utils';
import fixture from '../fixtures/simulation-context.json';
import { MarketModule } from '../../apis/market';
import { HistoryModule } from '../../apis/history';
import { PublicModule } from '../../apis/public';
import { KlineInterval, type ApiSigner } from '../../apis/interfaces';
import { fetchOnchainContext } from '../../queries/api';
import { HttpClient } from '../../utils';
import { apiEnvelopeResponse, httpResponse } from '../helpers/http';
import { SynfError } from '../../types/error';

const signer: ApiSigner = {
    sign: () => ({
        'X-Api-Nonce': 'nonce',
        'X-Api-Sign': 'signature',
        'X-Api-Ts': 1,
    }),
};

function createMarketModule(payload: unknown): MarketModule {
    const httpClient = new HttpClient();
    jest.spyOn(httpClient, 'get').mockResolvedValue(apiEnvelopeResponse(payload));
    return new MarketModule(httpClient, signer);
}

function createHttpClient(payload: unknown): HttpClient {
    const httpClient = new HttpClient();
    jest.spyOn(httpClient, 'get').mockResolvedValue(apiEnvelopeResponse(payload));
    return httpClient;
}

function createInstrumentPayload(instrument: string, expiry: number, markPrice: bigint): Record<string, unknown> {
    const quote = '0x0000000000000000000000000000000000000002';
    const market = '0x0000000000000000000000000000000000000003';
    return {
        instrumentAddr: instrument,
        symbol: 'TEST-USDC',
        condition: 0,
        placePaused: false,
        fundingHour: 8,
        disableOrderRebate: false,
        spotPrice: '111',
        base: {
            address: '0x0000000000000000000000000000000000000000',
            decimals: 18,
            symbol: 'TEST',
        },
        quote: {
            address: quote,
            decimals: 18,
            symbol: 'USDC',
        },
        displayBase: {
            address: '0x0000000000000000000000000000000000000000',
            decimals: 18,
            symbol: 'TEST',
        },
        displayQuote: {
            address: quote,
            decimals: 18,
            symbol: 'USDC',
        },
        instrumentType: 1,
        marketType: 'LINK',
        minOrderValue: '1',
        minRangeValue: '1',
        minTickDelta: 1,
        minTradeValue: '1',
        market: {
            config: {
                dailyInterestRate: 0,
                feederSource: [],
            },
            feeder: null,
            info: {
                addr: market,
                beacon: '0x0000000000000000000000000000000000000004',
                type: 'LINK',
            },
        },
        setting: {
            initialMarginRatio: 1000,
            maintenanceMarginRatio: 500,
            quoteParam: {
                minMarginAmount: '1',
                tradingFeeRatio: 10,
                protocolFeeRatio: 5,
                qtype: 0,
                tip: '0',
            },
        },
        amms: [
            {
                expiry,
                timestamp: 1,
                status: 1,
                tick: 0,
                sqrtPX96: '1',
                liquidity: '1',
                totalLiquidity: '1',
                totalShort: '0',
                openInterests: '0',
                totalLong: '0',
                involvedFund: '0',
                feeIndex: '0',
                protocolFee: '0',
                longSocialLossIndex: '0',
                shortSocialLossIndex: '0',
                longFundingIndex: '0',
                shortFundingIndex: '0',
                insuranceFund: '0',
                settlementPrice: '0',
                blockInfo: {
                    timestamp: 1,
                    height: 1,
                },
                fairPrice: markPrice.toString(),
                instrumentAddr: instrument,
                markPrice: markPrice.toString(),
            },
        ],
        blockInfo: {
            timestamp: 1,
            height: 1,
        },
    };
}

function createInquirePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        benchmark: '100',
        sqrtFairPX96: '200',
        tick: 1,
        mark: '300',
        entryNotional: '400',
        fee: '5',
        minAmount: '6',
        sqrtPostFairPX96: '700',
        postTick: 2,
        ...overrides,
    };
}

describe('API decoding', () => {
    it('rejects empty instrument and portfolio objects', () => {
        expect(() => decodeFuturesInstrument({})).toThrow('Invalid futures instrument.instrumentAddr');
        expect(() => decodePortfolioList({})).toThrow('Invalid portfolio list.address');
    });

    it('rejects malformed order-book arrays instead of replacing them with empty arrays', () => {
        expect(() =>
            decodeOrderBookSteps({
                '0.01': {
                    bids: 'invalid',
                    asks: [],
                },
            })
        ).toThrow('Invalid order book 0.01.bids: expected array');
    });

    it('rejects malformed MM wallet portfolio arrays', () => {
        expect(() =>
            decodeMmWalletBalance({
                address: '0x0000000000000000000000000000000000000001',
                portfolios: {},
                isBlacklisted: false,
                pendingDuration: '1',
            })
        ).toThrow('Invalid MM wallet portfolios: expected array');
    });

    it('decodes MM instrument bigint fields to the declared domain type', () => {
        const [instrument] = decodeMmInstrumentInfoList([
            {
                base: { symbol: 'BTC' },
                disableMakerOrderRebate: false,
                fundingIntervalHour: 8,
                initialMarginRatio: 1000,
                instrumentAddress: '0x0000000000000000000000000000000000000001',
                instrumentCondition: 'NORMAL',
                maintenanceMarginRatio: 500,
                market: {
                    address: '0x0000000000000000000000000000000000000002',
                    type: 'CEX',
                },
                minMarginAmount: '100',
                protocolFeeRatio: 10,
                quote: {
                    address: '0x0000000000000000000000000000000000000003',
                    symbol: 'USDC',
                    decimals: 6,
                },
                quoteType: 'STABLE',
                symbol: 'BTC/USDC',
                tip: '2',
                tradingFeeRatio: 20,
            },
        ]);

        expect(instrument?.minMarginAmount).toBe(100n);
        expect(instrument?.tip).toBe(2n);
    });

    it('unwraps falsy API envelope data without treating it as missing', () => {
        const response = apiEnvelopeResponse(0);

        expect(getApiData(response)).toBe(0);
    });

    it.each(['<html>gateway</html>', null, [], {}, { data: [] }, { code: '0', data: null }, { code: 0 }])(
        'rejects malformed HTTP 200 envelopes instead of returning empty history',
        async (body) => {
            const client = new HttpClient();
            jest.spyOn(client, 'get').mockResolvedValue(httpResponse(body));
            const history = new HistoryModule(client, signer);
            await expect(
                history.fetchTradeHistory({ chainId: 8453, userAddress: '0x0000000000000000000000000000000000000001' })
            ).rejects.toThrow('Invalid API response envelope');
        }
    );

    it('preserves explicit null data', () => {
        expect(getApiData(apiEnvelopeResponse(null))).toBeNull();
    });

    it('unwraps required falsy API envelope data', () => {
        const response = apiEnvelopeResponse(0);

        expect(requireApiData(response, 'server time')).toBe(0);
    });

    it('throws when required API envelope data is missing', () => {
        const response = apiEnvelopeResponse(null);

        expect(() => requireApiData(response, 'server time')).toThrow('Missing API response data for server time');
    });

    it('does not silently default missing inquire-by-tick size to zero', async () => {
        const market = createMarketModule(createInquirePayload());

        await expect(
            market.fetchFuturesInstrumentInquireByTick({
                chainId: 1,
                instrument: '0x0000000000000000000000000000000000000001',
                expiry: 1,
                tick: 1,
            })
        ).rejects.toThrow('Invalid size: expected integer string');
    });

    it('does not silently default missing inquire-by-notional size to zero', async () => {
        const market = createMarketModule(createInquirePayload());

        await expect(
            market.fetchFuturesInstrumentInquireByNotional({
                chainId: 1,
                instrument: '0x0000000000000000000000000000000000000001',
                expiry: 1,
                notional: '100',
                long: true,
            })
        ).rejects.toThrow('Invalid size: expected integer string');
    });

    it('keeps explicit zero inquire size', async () => {
        const market = createMarketModule(createInquirePayload({ size: '0' }));

        const result = await market.fetchFuturesInstrumentInquireByTick({
            chainId: 1,
            instrument: '0x0000000000000000000000000000000000000001',
            expiry: 1,
            tick: 1,
        });

        expect(result?.size).toBe(0n);
    });

    it('uses one Observer response for the quoted snapshot and omits unrequested account and quote data', async () => {
        const instrument = fixture.instrumentAddress as Address;
        const expiry = fixture.context.amm.expiry;
        const data = pascalCase(fixture.context) as Record<string, unknown>;
        data.Quotation = pascalCase(createInquirePayload());
        const config = {
            chainId: 8453,
            signer,
            fetch: async (url: Parameters<typeof fetch>[0]) => {
                expect(new URL(String(url)).pathname).toBe('/v4/public/market/getOnChainContext/onChainQuery');
                return Response.json({ code: 0, data });
            },
        };
        const snapshot = await fetchOnchainContext(instrument, expiry, config);
        expect(snapshot.quotation).toBeUndefined();
        expect(snapshot.quoteState).toBeNull();
        expect((await fetchOnchainContext(instrument, expiry, config, undefined, 1n)).quotation).toBeDefined();
        delete data.Quotation;
        await expect(fetchOnchainContext(instrument, expiry, config, undefined, 1n)).rejects.toThrow(
            'Quotation missing'
        );
        delete data.QuoteState;
        await expect(fetchOnchainContext(instrument, expiry, config, instrument)).rejects.toThrow(
            'quote state missing'
        );
    });

    it('decodes a market without a beacon and rejects unknown enum codes', () => {
        const instrument = '0x0000000000000000000000000000000000000001';
        const payload = createInstrumentPayload(instrument, 1, 1n);
        const market = payload.market as { info: Record<string, unknown> };
        // The live Base API sends an empty beacon for LINK markets.
        market.info.beacon = '';
        expect(decodeFuturesInstrument(payload)?.market.info).toEqual({
            addr: '0x0000000000000000000000000000000000000003',
            type: 'LINK',
        });

        const [amm] = payload.amms as Record<string, unknown>[];
        amm.status = 99;
        expect(() => decodeFuturesInstrument(payload)).toThrow(
            'Invalid futures instrument.amms[0].status: unsupported value 99'
        );
        amm.status = 1;
        (payload.setting as { quoteParam: Record<string, unknown> }).quoteParam.qtype = 9;
        expect(() => decodeFuturesInstrument(payload)).toThrow(
            'Invalid futures instrument.setting.quoteParam.qtype: unsupported value 9'
        );
    });

    it('throws the server message for business errors returned with HTTP 200', () => {
        const response = httpResponse<ApiEnvelope<null>>({ code: 12000003, msg: 'invalid size format', data: null });

        expect(() => getApiData(response)).toThrow(SynfError);
        expect(() => getApiData(response)).toThrow('invalid size format');
    });

    it('decodes quotation fields through a typed endpoint decoder', () => {
        const quotation = decodeQuotation(createInquirePayload({ tick: '12', postTick: '13' }));

        expect(quotation).toMatchObject({
            benchmark: 100n,
            sqrtFairPX96: 200n,
            tick: 12,
            mark: 300n,
            entryNotional: 400n,
            fee: 5n,
            minAmount: 6n,
            sqrtPostFairPX96: 700n,
            postTick: 13,
        });
    });

    it('requires size for by-tick quotation decoding', () => {
        expect(() => decodeQuotationWithSize(createInquirePayload())).toThrow('Invalid size: expected integer string');
    });

    it('decodes and sorts order book steps', () => {
        const decoded = decodeOrderBookSteps({
            '0.01': {
                bids: [
                    { tick: 1, baseSize: '10', baseSum: '10', quoteSize: '20', quoteSum: '20', price: '2' },
                    { tick: 3, baseSize: '30', baseSum: '40', quoteSize: '60', quoteSum: '80', price: '4' },
                ],
                asks: [
                    { tick: 5, baseSize: '50', baseSum: '50', quoteSize: '100', quoteSum: '100', price: '10' },
                    { tick: 4, baseSize: '40', baseSum: '90', quoteSize: '80', quoteSum: '180', price: '8' },
                ],
            },
        });

        expect(decoded['0.01']?.bids.map((entry) => entry.tick)).toEqual([3, 1]);
        expect(decoded['0.01']?.asks.map((entry) => entry.tick)).toEqual([4, 5]);
        expect(decoded['0.01']?.bids[0]?.baseQuantity).toBe(30n);
        expect(decoded['0.01']?.asks[0]?.quoteSum).toBe(180n);
    });

    it('decodes null order book sides from the server as empty levels', () => {
        // Shape captured from the Base public API: an empty side is serialized as `null`.
        expect(decodeOrderBookSteps({ '10': { bids: null, asks: null } })).toEqual({ '10': { bids: [], asks: [] } });
    });

    it('decodes MM wallet balances and positions without module-level casts', () => {
        const wallet = decodeMmWalletBalance({
            address: '0x0000000000000000000000000000000000000001',
            isBlacklisted: false,
            pendingDuration: '9',
            portfolios: [
                {
                    quote: '0x0000000000000000000000000000000000000002',
                    decimals: 18,
                    balance: '100',
                    pendingBalance: { timestamp: 1, native: false, amount: '2', exemption: '3' },
                    totalInBalance: '200',
                    totalOutBalance: '50',
                    reservedBalance: '10',
                    thresholdBalance: '5',
                    maxWithdrawable: '95',
                    symbol: 'USDC',
                },
            ],
        });
        const positions = decodeMmPositionList([
            {
                balance: '100',
                size: '-2',
                entryNotional: '90',
                entrySocialLossIndex: '1',
                entryFundingIndex: '2',
                side: 1,
                entryPrice: '45',
                lastUpdateTime: 10,
                lastUpdateTxHash: '0xabc',
                instrumentAddr: '0x0000000000000000000000000000000000000003',
                expiry: 100,
                symbol: 'BTC-USDC',
            },
        ]);

        expect(wallet.pendingDuration).toBe(9n);
        expect(wallet.portfolios[0]?.balance).toBe(100n);
        expect(wallet.portfolios[0]?.pendingBalance.amount).toBe(2n);
        expect(positions[0]?.size).toBe(-2n);
        expect(positions[0]?.entryFundingIndex).toBe(2n);
    });

    it('decodes portfolio and gate balance payloads through endpoint decoders', () => {
        const portfolio = decodePortfolioList({
            address: '0x0000000000000000000000000000000000000001',
            instruments: [],
            portfolios: [
                {
                    blockInfo: { timestamp: 1, height: 2 },
                    instrumentAddr: '0x0000000000000000000000000000000000000002',
                    traderAddr: '0x0000000000000000000000000000000000000003',
                    expiry: 100,
                    position: {
                        balance: '10',
                        size: '-2',
                        entryNotional: '30',
                        entrySocialLossIndex: '0',
                        entryFundingIndex: '4',
                        entryPrice: '15',
                        side: 1,
                    },
                    orders: [
                        {
                            tick: 1,
                            nonce: 2,
                            oid: 3,
                            balance: '3',
                            size: '4',
                            side: 2,
                            taken: '5',
                            limitPrice: '6',
                        },
                    ],
                    ranges: [
                        {
                            tickLower: 1,
                            tickUpper: 2,
                            liquidity: '7',
                            sqrtEntryPX96: '8',
                            entryFeeIndex: '9',
                            balance: '10',
                            entryPrice: '11',
                            expiry: 100,
                            instrumentAddr: '0x0000000000000000000000000000000000000002',
                            lowerPrice: '12',
                            rid: 4,
                            traderAddr: '0x0000000000000000000000000000000000000003',
                            upperPrice: '13',
                        },
                    ],
                },
            ],
        });
        const gateBalances = decodeGateBalances([
            {
                quote: '0x0000000000000000000000000000000000000004',
                decimals: 18,
                balance: '100',
                pendingBalance: { amount: '2', exemption: '3' },
                totalInBalance: '200',
                totalOutBalance: '50',
            },
        ]);

        expect(portfolio.portfolios[0]?.position?.balance).toBe(10n);
        expect(portfolio.portfolios[0]?.orders[0]?.limitPrice).toBe(6n);
        expect(gateBalances?.[0]?.balance).toBe(100n);
        expect(gateBalances?.[0]?.pendingBalance.amount).toBe(2n);
    });

    it('decodes portfolio lists the server leaves empty', () => {
        // Shapes from the Base public API: nil Go slices arrive as `null`, and a missing position as the
        // zero-valued struct.
        expect(
            decodePortfolioList({
                address: '0x0000000000000000000000000000000000000001',
                instruments: null,
                portfolios: null,
            })
        ).toEqual({ address: '0x0000000000000000000000000000000000000001', instruments: [], portfolios: [] });

        const portfolio = decodePortfolioList({
            address: '0x0000000000000000000000000000000000000001',
            instruments: [],
            portfolios: [
                {
                    blockInfo: { timestamp: 1, height: 2 },
                    instrumentAddr: '0x0000000000000000000000000000000000000002',
                    traderAddr: '0x0000000000000000000000000000000000000003',
                    expiry: 100,
                    position: {
                        balance: '',
                        size: '',
                        entryNotional: '',
                        entrySocialLossIndex: '',
                        entryFundingIndex: '',
                        side: 0,
                        entryPrice: '',
                        lastUpdateTime: 0,
                        lastUpdateTxHash: '',
                    },
                    orders: [],
                    ranges: [],
                },
            ],
        });
        expect(portfolio.portfolios[0]?.position).toBeUndefined();
    });

    it('decodes other list fields the server leaves empty', () => {
        // go-backend builds these with `var x []T` + append, or copies them from gRPC/cache structs, so empty
        // lists arrive as `null`.
        const payload = createInstrumentPayload('0x0000000000000000000000000000000000000001', 1, 1n);
        (payload.market as { config: Record<string, unknown> }).config.feederSource = null;
        payload.amms = null;
        const instrument = decodeFuturesInstrument(payload);
        expect(instrument?.market.config.feederSource).toEqual([]);
        expect(instrument?.amms).toEqual([]);

        expect(decodeGateBalances(null)).toEqual([]);
        expect(
            decodeMmWalletBalance({
                address: '0x0000000000000000000000000000000000000001',
                isBlacklisted: false,
                pendingDuration: '0',
                portfolios: null,
            }).portfolios
        ).toEqual([]);
        expect(
            decodeDepthChartLiquidityDetails({
                amm: { liquidity: '0', sqrtPX96: '1', tick: 0 },
                blockInfo: { timestamp: 1, height: 2 },
                length: 0,
                pearls: [],
                size: 0,
                stepRatio: 1,
                tick2Pearl: {},
                tickDelta: 1,
                tids: null,
            }).tids
        ).toEqual([]);
    });

    it('decodes depth chart liquidity details and normalizes tick pearls', () => {
        const details = decodeDepthChartLiquidityDetails({
            amm: {
                liquidity: '100',
                sqrtPX96: '200',
                tick: 1,
            },
            blockInfo: { timestamp: 1, height: 2 },
            length: 1,
            pearls: [],
            size: 10,
            stepRatio: 1,
            tick2Pearl: {
                '3': ['40', '50'],
            },
            tickDelta: 1,
            tids: [3],
        });

        expect(details.amm.liquidity).toBe(100n);
        expect(details.tick2Pearl.get(3)).toEqual({ liquidityNet: 40n, left: 50n });
    });
});

function pascalCase(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(pascalCase);
    if (value !== null && typeof value === 'object')
        return Object.fromEntries(
            Object.entries(value).map(([key, item]) => [key[0].toUpperCase() + key.slice(1), pascalCase(item)])
        );
    return value;
}

describe('PascalCase on-chain query decoding', () => {
    test('identifies an older Base snapshot by Gate only when the chain is unknown', () => {
        const raw = pascalCase(fixture.context) as { Setting: { Gate: string } };
        raw.Setting.Gate = '0x208B443983D8BcC8578e9D86Db23FbA547071270';
        const snapshot = buildOnChainContextFromQuery(raw, { accountRequested: false, quotationRequested: false });
        expect(snapshot.isBase).toBe(true);
        expect(snapshot.with({ chainId: 143 }).isBase).toBe(false);
    });

    test('preserves valid zeros and snapshot values', () => {
        const snapshot = buildOnChainContextFromQuery(pascalCase(fixture.context), {
            accountRequested: true,
            quotationRequested: false,
        });
        expect(snapshot.amm.liquidity).toBe(BigInt(fixture.context.amm.liquidity));
        expect(snapshot.instrumentSetting.fundingHour).toBe(0);
        expect(snapshot.portfolio.position.size).toBe(0n);
        expect(snapshot.instrumentSetting.stabilityFeeRatioParam).toBeUndefined();
    });
    test.each([
        ['StabilityFeeRatioParam', '1234605616436508552'],
        ['stabilityFeeRatioParam', '0'],
    ])('preserves Setting.Param.%s', (key, value) => {
        const raw = pascalCase(fixture.context) as { Setting: { Param: Record<string, unknown> } };
        raw.Setting.Param[key] = value;
        const snapshot = buildOnChainContextFromQuery(raw, { accountRequested: false, quotationRequested: false });
        expect(snapshot.instrumentSetting.stabilityFeeRatioParam).toBe(BigInt(value));
        expect(snapshot.instrumentSetting.quoteParam.stabilityFeeRatioParam).toBe(BigInt(value));
    });
    test('rejects empty nested structures at the HTTP boundary', async () => {
        const market = createMarketModule({ Setting: {}, Amm: {}, PriceData: {}, Spacing: {}, BlockInfo: {} });
        await expect(
            market.fetchMarketOnChainContextQuery({
                chainId: 8453,
                instrument: '0x0000000000000000000000000000000000001000',
                expiry: 1,
            })
        ).rejects.toThrow('Setting.Param');
    });
    test('keeps on-chain integers that the server sends as unsafe JSON numbers', async () => {
        // The live endpoint writes raw uint256 values such as SqrtPX96 as JSON numbers, not strings.
        const text = JSON.stringify({ code: 0, msg: '', data: pascalCase(fixture.context) }).replace(
            /"(\d{16,})"/g,
            '$1'
        );
        let requestCount = 0;
        const server = createServer((_req, res) => {
            requestCount += 1;
            // A gateway error page first: it must surface as a retryable HTTP error, not a JSON SyntaxError.
            if (requestCount === 1) {
                res.writeHead(502, { 'Content-Type': 'text/html' });
                res.end('<html><body>502 Bad Gateway</body></html>');
                return;
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(text);
        });
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        try {
            const { port } = server.address() as AddressInfo;
            const httpClient = new HttpClient({ baseUrl: `http://127.0.0.1:${port}`, retries: 1, timeout: 2_000 });
            const market = new MarketModule(httpClient, signer);

            const snapshot = await market.fetchMarketOnChainContextQuery({
                chainId: 8453,
                instrument: fixture.instrumentAddress as Address,
                expiry: fixture.context.amm.expiry,
            });

            expect(requestCount).toBe(2);
            expect(snapshot?.chainId).toBe(8453);
            expect(snapshot?.with({}).isBase).toBe(true);
            expect(BigInt(fixture.context.amm.sqrtPX96) > BigInt(Number.MAX_SAFE_INTEGER)).toBe(true);
            expect(snapshot?.amm.sqrtPX96).toBe(BigInt(fixture.context.amm.sqrtPX96));
            expect(snapshot?.amm.liquidity).toBe(BigInt(fixture.context.amm.liquidity));
        } finally {
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }
    });
    test('parses JSON with exact large integers and ordinary numbers', () => {
        expect(parseJsonPreservingLargeIntegers('{"a":948762293131447213047873171696,"b":0.5,"c":7}')).toEqual({
            a: '948762293131447213047873171696',
            b: 0.5,
            c: 7,
        });
    });
    test.each([false, 0, 'invalid'])('rejects malformed optional portfolio %s', (Portfolio) => {
        const raw = pascalCase(fixture.context) as Record<string, unknown>;
        expect(() =>
            buildOnChainContextFromQuery({ ...raw, Portfolio }, { accountRequested: true, quotationRequested: false })
        ).toThrow('Portfolio');
    });
    test.each([null, undefined, '', 'broken', '1.5', '1e-1', '1e999999999', 1.5, Number.MAX_SAFE_INTEGER + 1])(
        'rejects invalid integer %s',
        (value) => {
            expect(() => toBigIntValue(value)).toThrow('Invalid bigint');
        }
    );
    test.each([
        ['0', 0n],
        ['1.2e3', 1200n],
        ['-12.00', -12n],
        ['0e-5', 0n],
    ] as const)('preserves exact integer %s', (value, expected) => {
        expect(toBigIntValue(value)).toBe(expected);
    });
});

describe('API request contracts', () => {
    const instrument = '0x0000000000000000000000000000000000000001';

    function requestedUrls(payload: unknown): { httpClient: HttpClient; urls: () => string[] } {
        const httpClient = new HttpClient();
        const get = jest.spyOn(httpClient, 'get').mockResolvedValue(apiEnvelopeResponse(payload));
        return { httpClient, urls: () => get.mock.calls.map(([url]) => url) };
    }

    test('decodes complete candles, including zero values, and rejects malformed rows', async () => {
        const candle = {
            openTimestamp: 0,
            closeTimestamp: 60,
            open: 1.5,
            high: 2,
            low: 1,
            close: 2,
            quoteVolume: 0,
            baseVolume: 0,
            symbol: 'ETH/USDC',
        };
        const read = (data: unknown) =>
            createMarketModule(data).fetchFuturesPairKlineChart({
                chainId: 8453,
                instrument,
                expiry: 4294967295,
                interval: KlineInterval.MINUTE,
                endTime: 60,
            });
        await expect(read([candle])).resolves.toEqual([{ ...candle, timestamp: 0 }]);
        await expect(read(null)).resolves.toEqual([]);
        await expect(read({})).rejects.toThrow('market kline');
        await expect(read([{ ...candle, openTimestamp: undefined }])).rejects.toThrow('market kline[0].openTimestamp');
        await expect(read([{ ...candle, closeTimestamp: 1.5 }])).rejects.toThrow('closeTimestamp');
        await expect(read([{ ...candle, high: false }])).rejects.toThrow('market kline[0].high');
    });

    test('validates market pairs and funding fields without rounding decimal metrics', async () => {
        const baseToken = { address: instrument, symbol: 'ETH' };
        const quoteToken = { address: instrument, symbol: 'USDC', decimals: 6 };
        const funding = { long: '-0.001', short: '0.001' };
        const pair = {
            instrumentAddr: instrument,
            expiry: 4294967295,
            symbol: 'ETH/USDC',
            baseToken,
            quoteToken,
            periods1hFunding: funding,
            last1hFunding: funding,
            fairPrice: '123.00000000000000001',
            markPrice: '123',
            fairPriceChange24h: '-0.25',
            baseVolume24h: '0',
            openInterests: '0',
            tvl: '0',
            volume24hUsd: '0',
            tvlUsd: '0',
            openInterestsUsd: '0',
            longOi: '0',
            shortOi: '0',
            fundingRatePerHour: '0',
            quoteVolume24h: '0',
        };
        const list = (data: unknown) => createMarketModule(data).fetchMarketPairList({ chainId: 8453 });
        await expect(list([pair])).resolves.toEqual([{ ...pair, chainId: 8453 }]);
        await expect(list([])).resolves.toEqual([]);
        await expect(list(null)).resolves.toBeUndefined();
        await expect(list({})).rejects.toThrow('market pairs');
        await expect(list([pair, { ...pair, markPrice: 'NaN' }])).rejects.toThrow('market pairs[1].markPrice');
        await expect(list([{ ...pair, quoteToken: { ...quoteToken, address: '0x' } }])).rejects.toThrow(
            'quoteToken.address'
        );
        await expect(list([{ ...pair, last1hFunding: {} }])).rejects.toThrow('last1hFunding.long');
        await expect(
            createMarketModule({ ...pair, expiry: -1 }).fetchMarketPairInfo({
                chainId: 8453,
                address: instrument,
                expiry: 1,
            })
        ).rejects.toThrow('market pair.expiry');
    });

    test('reads per-instrument user volumes and distinguishes absent details from an empty account', async () => {
        const read = (data: unknown) =>
            createMarketModule(data).fetchUserTotalValue({ chainId: 8453, userAddress: instrument });
        const token = { address: instrument, symbol: 'ETH', decimals: 18 };
        const row = {
            instrumentAddress: instrument,
            expiry: 4294967295,
            quoteAddress: instrument,
            quoteVolume: '123.456000000000000001',
            volumeUsd: '124.05',
            baseToken: token,
            quoteToken: token,
            symbol: 'ETH/USDC',
        };
        const data = { totalVolumeUsd: '124.05', details: [row] };
        await expect(read(data)).resolves.toEqual(data);
        await expect(read(null)).resolves.toBeUndefined();
        await expect(read({ totalVolumeUsd: '0', details: null })).resolves.toEqual({
            totalVolumeUsd: '0',
            details: [],
        });
        await expect(read({ totalVolumeUsd: '0' })).rejects.toThrow('user volume.details');
        await expect(read({ ...data, totalVolumeUsd: 0 })).rejects.toThrow('user volume.totalVolumeUsd');
        await expect(read({ ...data, details: [{ ...row, volumeUsd: '' }] })).rejects.toThrow('details[0].volumeUsd');
        await expect(read({ ...data, details: [{ ...row, baseToken: { ...token, decimals: -1 } }] })).rejects.toThrow(
            'baseToken.decimals'
        );
    });

    test('sends the parameter names the public API validates', async () => {
        const { httpClient, urls } = requestedUrls(null);
        const market = new MarketModule(httpClient, signer);
        await market.fetchMarketPairInfo({ chainId: 8453, address: instrument, expiry: 4294967295 });
        const checksumAddress = '0x04d72Fb4803b4E02F14971e5bD092375Eb330749';
        await market.fetchFuturesPairKlineChart({
            chainId: 8453,
            instrument: checksumAddress,
            expiry: 4294967295,
            interval: KlineInterval.HOUR,
            endTime: 1_790_000_000,
        });
        await new PublicModule(httpClient, signer).fetchPortfolioList({ chainId: 8453, userAddress: instrument });

        expect(urls()).toEqual([
            `/v4/public/market/marketPairInfo?chainId=8453&expiry=4294967295&instrument=${instrument}`,
            `/v4/public/market/kline?chainId=8453&endTime=1790000000&expiry=4294967295&instrument=${checksumAddress.toLowerCase()}&interval=1h&limit=1000`,
            `/v4/public/market/portfolio?chainId=8453&userAddress=${instrument}`,
        ]);
    });

    test('uses the endpoint-specific download flags for account and trade history', async () => {
        const { httpClient, urls } = requestedUrls({ list: [] });
        const history = new HistoryModule(httpClient, signer);
        const params = { chainId: 8453, userAddress: instrument, download: true };
        await history.fetchAccountBalanceHistory(params);
        await history.fetchTradeHistory(params);
        expect(urls()).toEqual([
            `/v4/public/history/fundFlow?chainId=8453&downLoad=true&userAddress=${instrument}`,
            `/v4/public/history/trade?chainId=8453&download=true&userAddress=${instrument}`,
        ]);
    });

    test('validates closed history enums and keeps observed server values', async () => {
        // typeString and side values observed on the Base mainnet history API.
        const trade = { id: '1', timestamp: 2, typeString: 'Market', side: 'long' };
        const limit = { id: '2', timestamp: 3, typeString: 'Limit', side: 'short' };
        const { httpClient } = requestedUrls({ list: [trade, limit] });
        const history = new HistoryModule(httpClient, signer);

        await expect(history.fetchTradeHistory({ chainId: 8453, userAddress: instrument })).resolves.toEqual([
            limit,
            trade,
        ]);

        jest.spyOn(httpClient, 'get').mockResolvedValue(
            apiEnvelopeResponse({ list: [trade, { ...trade, typeString: 'market' }] })
        );
        await expect(history.fetchTradeHistory({ chainId: 8453, userAddress: instrument })).rejects.toThrow(
            'Invalid tradeHistory.list[1].typeString: unsupported value market'
        );

        // Order history never carries placements, and liquidity history uses lower-case add/remove.
        jest.spyOn(httpClient, 'get').mockResolvedValue(
            apiEnvelopeResponse({ list: [{ ...trade, typeString: 'place' }] })
        );
        await expect(history.fetchOrdersHistory({ chainId: 8453, userAddress: instrument })).rejects.toThrow(
            'Invalid ordersHistory.list[0].typeString: unsupported value place'
        );
        const removal = { id: '3', typeString: 'remove' };
        jest.spyOn(httpClient, 'get').mockResolvedValue(apiEnvelopeResponse({ list: [removal] }));
        await expect(history.fetchLiquidityHistory({ chainId: 8453, userAddress: instrument })).resolves.toEqual([
            removal,
        ]);
        jest.spyOn(httpClient, 'get').mockResolvedValue(
            apiEnvelopeResponse({ list: [{ id: '4', typeString: 'Add' }] })
        );
        await expect(history.fetchLiquidityHistory({ chainId: 8453, userAddress: instrument })).rejects.toThrow(
            'Invalid liquidityHistory.list[0].typeString: unsupported value Add'
        );
    });
});
