import { decodeFunctionData, ethAddress, zeroAddress, type Address, type Hex } from 'viem';
import { CURRENT_GATE_ABI, CURRENT_GELATO_RELAY_ROUTER_ABI, CURRENT_INSTRUMENT_ABI } from '../../abis';
import {
    GATE_NATIVE_TOKEN_ADDRESS as FrontendGateNativeTokenAddress,
    ONE_CLICK_ROUTER_EXECUTE_ABI as FrontendOneClickRouterExecuteAbi,
    contractCallEncoder,
    isGateNativeToken,
    normalizeGateTokenAddress,
    type CalldataRoute,
    type CancelOrderEncodingOptions,
    type TransactionRoute,
} from '../../frontend';
import { GATE_NATIVE_TOKEN_ADDRESS, ONE_CLICK_ROUTER_EXECUTE_ABI } from '../../index';
import { createGateParser } from '../../parsers';
import { ParamsEncodeError, PERP_EXPIRY, Side, UserSetting, ValidationError } from '../../types';
import {
    decodeAddParam,
    decodeBatchPlaceParam,
    decodeDepositParam,
    decodePlaceParam,
    decodeTradeParam,
    decodeWithdrawParam,
} from '../../utils/decode';
import {
    encodeAddParam,
    encodeAdjustParam,
    encodeBatchPlaceParam,
    encodeCancelParam,
    encodeDepositParam,
    encodePlaceParam,
    encodeRemoveParam,
    encodeTradeParam,
    encodeWithdrawParam,
} from '../../utils/encode';

const DEFAULT_REFERRAL_CODE = '\xff\xff\x00\x00\x00\x00\x00\x00';
const ZERO_PREFIX_REFERRAL_CODE = '\x00\x01\x00\x00\x00\x00\x00\x00';
const ASCII_REFERRAL_CODE = 'AB123456';

const gateAddress = '0x208B443983D8BcC8578e9D86Db23FbA547071270' as const;
const gate = { address: gateAddress, version: 'current' } as const;
const legacyGate = { address: gateAddress, version: 'legacy' } as const;
const instrumentAddress = '0x0000000000000000000000000000000000000011' as const;
const instrument = { address: instrumentAddress, version: 'current' } as const;
const traderAddress = '0x0000000000000000000000000000000000000022' as const;
const routerAddress = '0x0000000000000000000000000000000000000099' as const;
const subAccountAddress = '0x0000000000000000000000000000000000000100' as const;
const baseWethAddress = '0x4200000000000000000000000000000000000006' as const;
const usdcAddress = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' as const;

const now = 1_700_000_000;
const deadline = now + 1800;
const userSetting = new UserSetting({
    deadlineSeconds: 1800,
    slippageBps: 50,
    leverageWad: 5_000_000_000_000_000_000n,
});

const decodeGate = (data: Hex) => decodeFunctionData({ abi: CURRENT_GATE_ABI, data });
const decodeInstrument = (data: Hex) => decodeFunctionData({ abi: CURRENT_INSTRUMENT_ABI, data });
const decodeOneClick = (data: Hex) => decodeFunctionData({ abi: ONE_CLICK_ROUTER_EXECUTE_ABI, data });
const decodeGelato = (data: Hex) => decodeFunctionData({ abi: CURRENT_GELATO_RELAY_ROUTER_ABI, data });

const top64Bits = (page0: Hex): bigint => BigInt(page0) >> 192n;
const stabilityFeeBits = (page0: Hex): number => Number((BigInt(page0) >> 88n) & 0xffffn);

beforeEach(() => {
    jest.spyOn(Date, 'now').mockReturnValue(now * 1000);
});

afterEach(() => {
    jest.restoreAllMocks();
});

describe('S2: Gate native token normalization and deposit/withdraw guards', () => {
    const nativeAliases: readonly Address[] = [
        zeroAddress,
        ethAddress,
        ethAddress.toLowerCase() as Address,
        GATE_NATIVE_TOKEN_ADDRESS,
        GATE_NATIVE_TOKEN_ADDRESS.toLowerCase() as Address,
    ];

    it('exports identical GATE_NATIVE_TOKEN_ADDRESS and ONE_CLICK_ROUTER_EXECUTE_ABI from root and /frontend', () => {
        expect(GATE_NATIVE_TOKEN_ADDRESS).toBe('0x1d6B1d2AD091bec4aAe6A131C92008701531FdaF');
        expect(FrontendGateNativeTokenAddress).toBe(GATE_NATIVE_TOKEN_ADDRESS);
        expect(FrontendOneClickRouterExecuteAbi).toBe(ONE_CLICK_ROUTER_EXECUTE_ABI);
    });

    it.each(nativeAliases)(
        'normalizes native token alias %s before packing direct Gate.deposit and Gate.withdraw',
        (alias) => {
            expect(isGateNativeToken(alias)).toBe(true);
            expect(normalizeGateTokenAddress(alias)).toEqual({
                tokenAddress: GATE_NATIVE_TOKEN_ADDRESS,
                isNativeToken: true,
            });

            const amount = 2_500_000_000_000_000_000n;
            const depositTx = contractCallEncoder.encodeDeposit({ tokenAddress: alias, amount }, gate);
            expect(depositTx).toMatchObject({ to: gateAddress, value: amount });
            const decodedDeposit = decodeGate(depositTx.data);
            expect(decodedDeposit).toEqual({
                functionName: 'deposit',
                args: [encodeDepositParam(GATE_NATIVE_TOKEN_ADDRESS, amount)],
            });
            expect(decodeDepositParam(decodedDeposit.args[0] as Hex)).toEqual({
                token: GATE_NATIVE_TOKEN_ADDRESS.toLowerCase(),
                quantity: amount,
            });

            const legacyDepositTx = contractCallEncoder.encodeDeposit({ tokenAddress: alias, amount }, legacyGate);
            expect(legacyDepositTx).toMatchObject({ to: gateAddress, value: amount });

            const withdrawTx = contractCallEncoder.encodeWithdraw({ tokenAddress: alias, amount }, gate);
            expect(withdrawTx).toMatchObject({ to: gateAddress, value: 0n });
            const decodedWithdraw = decodeGate(withdrawTx.data);
            expect(decodedWithdraw).toEqual({
                functionName: 'withdraw',
                args: [encodeWithdrawParam(GATE_NATIVE_TOKEN_ADDRESS, amount)],
            });
            expect(decodeWithdrawParam(decodedWithdraw.args[0] as Hex)).toEqual({
                token: GATE_NATIVE_TOKEN_ADDRESS.toLowerCase(),
                quantity: amount,
            });
        }
    );

    it.each([false, true])('round-trips native transfers with ERC-20 metadata resolver enabled: %s', async (lookup) => {
        const getTokenInfo = jest.fn(async (token: string) => {
            throw new Error(`Unknown ERC-20 token ${token}`);
        });
        const { parseTransaction, parseEvent } = createGateParser({
            nativeTokenAddress: zeroAddress,
            getTokenInfo: lookup ? getTokenInfo : undefined,
        });
        if (!parseTransaction || !parseEvent) throw new Error('Gate parser is missing');

        const param = { tokenAddress: zeroAddress, amount: 10n ** 18n };
        const transfers = [
            ['deposit', contractCallEncoder.encodeDeposit(param, gate)],
            ['withdraw', contractCallEncoder.encodeWithdraw(param, gate)],
        ] as const;
        for (const [functionName, tx] of transfers) {
            const decoded = decodeGate(tx.data);
            if (decoded.functionName !== functionName) throw new Error(`Expected ${functionName}`);
            await expect(parseTransaction(decoded)).resolves.toBe(
                `${functionName}(arg: { token: ${GATE_NATIVE_TOKEN_ADDRESS.toLowerCase()}, quantity: 1 NATIVE })`
            );
        }

        for (const eventName of ['Deposit', 'Withdraw'] as const) {
            await expect(
                parseEvent({
                    eventName,
                    args: {
                        quote: GATE_NATIVE_TOKEN_ADDRESS,
                        trader: traderAddress,
                        quantity: 10n ** 18n,
                    },
                })
            ).resolves.toBe(
                `${eventName}(quote: ${GATE_NATIVE_TOKEN_ADDRESS}, trader: ${traderAddress}, quantity: 1 NATIVE)`
            );
        }
        expect(getTokenInfo).not.toHaveBeenCalled();
    });

    it('keeps WETH and ERC-20 tokens un-aliased with value = 0n on direct and delegated deposits/withdrawals', () => {
        for (const erc20 of [baseWethAddress, usdcAddress]) {
            expect(isGateNativeToken(erc20)).toBe(false);
            expect(normalizeGateTokenAddress(erc20)).toEqual({
                tokenAddress: erc20,
                isNativeToken: false,
            });

            const amount = 500_000_000n;
            const directDeposit = contractCallEncoder.encodeDeposit({ tokenAddress: erc20, amount }, gate);
            expect(directDeposit).toMatchObject({ to: gateAddress, value: 0n });
            expect(decodeGate(directDeposit.data)).toEqual({
                functionName: 'deposit',
                args: [encodeDepositParam(erc20, amount)],
            });

            const oneClickDeposit = contractCallEncoder.encodeDeposit({ tokenAddress: erc20, amount }, gate, {
                route: 'oneClick',
                traderAddress,
                routerAddress,
            });
            expect(oneClickDeposit).toMatchObject({ to: routerAddress, value: 0n });
            const outer = decodeOneClick(oneClickDeposit.data);
            expect(outer.functionName).toBe('execute');
            const [user, targets, callDatas] = outer.args as readonly [string, readonly string[], readonly Hex[]];
            expect([user, targets]).toEqual([traderAddress, [gateAddress]]);
            expect(decodeGate(callDatas[0])).toEqual({
                functionName: 'depositFor',
                args: [traderAddress, encodeDepositParam(erc20, amount)],
            });
        }
    });

    it.each(nativeAliases)('rejects delegated depositFor for native alias %s on all delegated routes', (alias) => {
        for (const amount of [1n, 0n]) {
            expect(() =>
                contractCallEncoder.encodeDeposit({ tokenAddress: alias, amount }, gate, {
                    route: 'for',
                    traderAddress,
                })
            ).toThrow(ParamsEncodeError);

            expect(() =>
                contractCallEncoder.encodeDeposit({ tokenAddress: alias, amount }, gate, {
                    route: 'oneClick',
                    traderAddress,
                    routerAddress,
                })
            ).toThrow('OneClickRouter.execute is nonpayable');

            expect(() =>
                contractCallEncoder.encodeDeposit({ tokenAddress: alias, amount }, gate, {
                    route: 'router',
                    routerType: 'gelato',
                    traderAddress,
                    routerAddress,
                    subAccountAddress,
                })
            ).toThrow('OneClickRouter.execute is nonpayable');
        }
    });

    it.each(nativeAliases)(
        'allows delegated native withdrawFor via OneClickRouter.execute and Gelato with value = 0n',
        (alias) => {
            const amount = 1_250_000_000_000_000_000n;
            const expectedWithdrawArg = encodeWithdrawParam(GATE_NATIVE_TOKEN_ADDRESS, amount);

            const oneClickWithdraw = contractCallEncoder.encodeWithdraw({ tokenAddress: alias, amount }, gate, {
                route: 'oneClick',
                traderAddress,
                routerAddress,
            });
            expect(oneClickWithdraw).toMatchObject({ to: routerAddress, value: 0n });
            const oneClickOuter = decodeOneClick(oneClickWithdraw.data);
            const [user, targets, callDatas] = oneClickOuter.args as readonly [
                string,
                readonly string[],
                readonly Hex[],
            ];
            expect([user, targets]).toEqual([traderAddress, [gateAddress]]);
            expect(decodeGate(callDatas[0])).toEqual({
                functionName: 'withdrawFor',
                args: [traderAddress, expectedWithdrawArg],
            });

            const gelatoWithdraw = contractCallEncoder.encodeWithdraw({ tokenAddress: alias, amount }, gate, {
                route: 'router',
                traderAddress,
                routerAddress,
                subAccountAddress,
            });
            expect(gelatoWithdraw).toMatchObject({ to: routerAddress, value: 0n });
            const gelatoOuter = decodeGelato(gelatoWithdraw.data);
            expect(gelatoOuter.functionName).toBe('batch');
            const [sub, gelatoUser, target, inner, userPaid] = gelatoOuter.args as readonly [
                string,
                string,
                string,
                Hex,
                boolean,
            ];
            expect([sub, gelatoUser, target, userPaid]).toEqual([subAccountAddress, traderAddress, gateAddress, false]);
            expect(decodeGate(inner)).toEqual({
                functionName: 'withdrawFor',
                args: [traderAddress, expectedWithdrawArg],
            });
            expect(
                contractCallEncoder.encodeWithdraw({ tokenAddress: alias, amount }, gate, {
                    route: 'router',
                    routerType: 'gelato',
                    traderAddress,
                    routerAddress,
                    subAccountAddress,
                })
            ).toEqual(gelatoWithdraw);
        }
    );

    it('rejects malformed token addresses before packing', () => {
        expect(() => normalizeGateTokenAddress('0x1234' as Address)).toThrow(ParamsEncodeError);
    });
});

describe('S2: OneClickRouter.execute instrument routing and CrossLimitOrder multicall protection', () => {
    const oneClickRoute = {
        route: 'oneClick',
        traderAddress,
        routerAddress,
    } as const;

    const gelatoRoute = {
        route: 'router',
        routerType: 'gelato',
        traderAddress,
        routerAddress,
        subAccountAddress,
    } as const;

    it('encodes delegated cross limit orders via OneClickRouter.execute([instrument, instrument], [tradeFor, placeFor])', () => {
        const crossParam = {
            instrument,
            expiry: PERP_EXPIRY,
            side: Side.LONG,
            tradeSize: 2_000_000_000_000_000_000n,
            tradeMargin: 400_000_000_000_000_000n,
            tradeLimitTick: 120,
            orderSize: 3_000_000_000_000_000_000n,
            orderMargin: 600_000_000_000_000_000n,
            orderTick: 100,
            userSetting,
            limitStabilityFeeRatio: 150,
            referralCode: ASCII_REFERRAL_CODE,
        } as const;

        const oneClickTx = contractCallEncoder.encodeCrossLimitOrder(crossParam, oneClickRoute);
        expect(oneClickTx).toMatchObject({ to: routerAddress, value: 0n });
        const outer = decodeOneClick(oneClickTx.data);
        expect(outer.functionName).toBe('execute');
        const [user, contractList, calldataList] = outer.args as readonly [string, readonly string[], readonly Hex[]];
        expect([user, contractList]).toEqual([traderAddress, [instrumentAddress, instrumentAddress]]);
        expect(calldataList).toHaveLength(2);
        expect(decodeInstrument(calldataList[0])).toEqual({
            functionName: 'tradeFor',
            args: [
                traderAddress,
                encodeTradeParam({
                    expiry: PERP_EXPIRY,
                    size: 2_000_000_000_000_000_000n,
                    amount: 400_000_000_000_000_000n,
                    limitTick: 120,
                    deadline,
                    limitStabilityFeeRatio: 150,
                    referralCode: ASCII_REFERRAL_CODE,
                }),
            ],
        });
        expect(decodeInstrument(calldataList[1])).toEqual({
            functionName: 'placeFor',
            args: [
                traderAddress,
                encodePlaceParam({
                    expiry: PERP_EXPIRY,
                    size: 3_000_000_000_000_000_000n,
                    amount: 600_000_000_000_000_000n,
                    tick: 100,
                    deadline,
                    referralCode: ASCII_REFERRAL_CODE,
                }),
            ],
        });

        const gelatoTx = contractCallEncoder.encodeCrossLimitOrder(crossParam, gelatoRoute);
        expect(gelatoTx).toMatchObject({ to: routerAddress, value: 0n });
        expect(decodeGelato(gelatoTx.data).functionName).toBe('batchMulticall');

        const innerTx = contractCallEncoder.encodeCrossLimitOrder(crossParam, { route: 'for', traderAddress });
        expect(innerTx).toMatchObject({ to: instrumentAddress, value: 0n });
        expect(decodeInstrument(innerTx.data)).toEqual({ functionName: 'multicall', args: [calldataList] });
    });

    it('routes placeFor, adjustMargin tradeFor, batchPlaceFor, addFor, removeFor, and batched cancelFor via OneClickRouter.execute', () => {
        const limitTx = contractCallEncoder.encodeLimitOrder(
            {
                instrument,
                expiry: PERP_EXPIRY,
                side: Side.SHORT,
                baseQuantity: 1_000_000_000_000_000_000n,
                amount: 200_000_000_000_000_000n,
                tick: -50,
                userSetting,
                referralCode: DEFAULT_REFERRAL_CODE,
            },
            oneClickRoute
        );
        const [, , [limitInner]] = decodeOneClick(limitTx.data).args as readonly [
            string,
            readonly string[],
            readonly Hex[],
        ];
        expect(decodeInstrument(limitInner)).toEqual({
            functionName: 'placeFor',
            args: [
                traderAddress,
                encodePlaceParam({
                    expiry: PERP_EXPIRY,
                    size: -1_000_000_000_000_000_000n,
                    amount: 200_000_000_000_000_000n,
                    tick: -50,
                    deadline,
                    referralCode: DEFAULT_REFERRAL_CODE,
                }),
            ],
        });

        const adjustTx = contractCallEncoder.encodeAdjustMargin(
            {
                instrument,
                expiry: PERP_EXPIRY,
                transferIn: false,
                margin: 50_000_000_000_000_000n,
                userSetting,
                referralCode: ASCII_REFERRAL_CODE,
            },
            oneClickRoute
        );
        const [, , [adjustInner]] = decodeOneClick(adjustTx.data).args as readonly [
            string,
            readonly string[],
            readonly Hex[],
        ];
        expect(decodeInstrument(adjustInner)).toEqual({
            functionName: 'tradeFor',
            args: [
                traderAddress,
                encodeAdjustParam({
                    expiry: PERP_EXPIRY,
                    net: -50_000_000_000_000_000n,
                    deadline,
                    referralCode: ASCII_REFERRAL_CODE,
                }),
            ],
        });

        const scaledTx = contractCallEncoder.encodeBatchPlaceScaledLimitOrder(
            {
                instrument,
                expiry: PERP_EXPIRY,
                side: Side.LONG,
                baseQuantity: 4_000_000_000_000_000_000n,
                leverage: 2_000_000_000_000_000_000n,
                ticks: [-100, -50],
                ratios: [4000, 6000],
                userSetting,
                referralCode: ASCII_REFERRAL_CODE,
            },
            oneClickRoute
        );
        const [, , [scaledInner]] = decodeOneClick(scaledTx.data).args as readonly [
            string,
            readonly string[],
            readonly Hex[],
        ];
        expect(decodeInstrument(scaledInner)).toEqual({
            functionName: 'batchPlaceFor',
            args: [
                traderAddress,
                encodeBatchPlaceParam({
                    expiry: PERP_EXPIRY,
                    size: 4_000_000_000_000_000_000n,
                    leverage: 2_000_000_000_000_000_000n,
                    ticks: [-100, -50],
                    ratios: [4000, 6000],
                    deadline,
                    referralCode: ASCII_REFERRAL_CODE,
                }),
            ],
        });

        const addTx = contractCallEncoder.encodeAddLiquidity(
            {
                instrument,
                expiry: PERP_EXPIRY,
                tickDeltaLower: 50,
                tickDeltaUpper: 100,
                amount: 1_000_000_000_000_000_000n,
                limitTicks: 12345,
                userSetting,
                referralCode: DEFAULT_REFERRAL_CODE,
            },
            oneClickRoute
        );
        const [, , [addInner]] = decodeOneClick(addTx.data).args as readonly [
            string,
            readonly string[],
            readonly Hex[],
        ];
        expect(decodeInstrument(addInner)).toEqual({
            functionName: 'addFor',
            args: [
                traderAddress,
                encodeAddParam({
                    expiry: PERP_EXPIRY,
                    tickDeltaLower: 50,
                    tickDeltaUpper: 100,
                    amount: 1_000_000_000_000_000_000n,
                    limitTicks: 12345,
                    deadline,
                    referralCode: DEFAULT_REFERRAL_CODE,
                }),
            ],
        });

        const removeTx = contractCallEncoder.encodeRemoveLiquidity(
            {
                instrument,
                expiry: PERP_EXPIRY,
                tickLower: -100,
                tickUpper: 100,
                limitTicks: 0,
                traderAddress,
                userSetting,
            },
            oneClickRoute
        );
        const [, , [removeInner]] = decodeOneClick(removeTx.data).args as readonly [
            string,
            readonly string[],
            readonly Hex[],
        ];
        expect(decodeInstrument(removeInner)).toEqual({
            functionName: 'removeFor',
            args: [
                encodeRemoveParam({
                    expiry: PERP_EXPIRY,
                    target: traderAddress,
                    tickLower: -100,
                    tickUpper: 100,
                    limitTicks: 0,
                    deadline,
                }),
            ],
        });

        const cancelTx = contractCallEncoder.encodeCancelOrder(
            {
                instrument,
                expiry: PERP_EXPIRY,
                ticks: [10, 20, 30],
                userSetting,
            },
            { ...oneClickRoute, maxCancelCount: 2 }
        );
        const [cancelUser, cancelTargets, cancelCallDatas] = decodeOneClick(cancelTx.data).args as readonly [
            string,
            readonly string[],
            readonly Hex[],
        ];
        expect([cancelUser, cancelTargets]).toEqual([traderAddress, [instrumentAddress, instrumentAddress]]);
        expect(cancelCallDatas.map(decodeInstrument)).toEqual([
            {
                functionName: 'cancelFor',
                args: [traderAddress, encodeCancelParam({ expiry: PERP_EXPIRY, ticks: [10, 20], deadline })],
            },
            {
                functionName: 'cancelFor',
                args: [traderAddress, encodeCancelParam({ expiry: PERP_EXPIRY, ticks: [30], deadline })],
            },
        ]);
    });

    it('preserves 1.0.1 TransactionRoute exclusion narrowing and validates CalldataRoute combinations strictly', () => {
        const narrowLegacyTransactionRoute = (r: TransactionRoute): Address | null => {
            if (r.route === 'direct' || r.route === 'for') {
                return null;
            }
            const sub: Address = r.subAccountAddress;
            return sub;
        };
        const narrowCalldataRoute = (r: CalldataRoute): Address | undefined => {
            if (r.route === 'router') {
                const sub: Address = r.subAccountAddress;
                return sub;
            }
            if (r.route === 'oneClick') {
                const sub: undefined = r.subAccountAddress;
                return sub;
            }
            return undefined;
        };
        const narrowLegacyCancelOptions = (o: CancelOrderEncodingOptions): Address | null => {
            if (o.route === 'direct' || o.route === 'for') {
                return null;
            }
            const sub: Address = o.subAccountAddress;
            return sub;
        };
        expect(narrowLegacyTransactionRoute(gelatoRoute)).toBe(subAccountAddress);
        expect(narrowLegacyTransactionRoute({ route: 'direct' })).toBeNull();
        expect(narrowLegacyCancelOptions({ ...gelatoRoute, maxCancelCount: 4 })).toBe(subAccountAddress);
        expect(narrowLegacyCancelOptions({ route: 'direct', maxCancelCount: 4 })).toBeNull();
        expect(narrowCalldataRoute(gelatoRoute)).toBe(subAccountAddress);
        expect(narrowCalldataRoute(oneClickRoute)).toBeUndefined();

        const marketParam = {
            instrument,
            expiry: PERP_EXPIRY,
            side: Side.LONG,
            baseQuantity: 1n,
            margin: 1n,
            limitTick: 0,
            userSetting,
        } as const;

        expect(() =>
            contractCallEncoder.encodeMarketOrder(marketParam, {
                route: 'oneClick',
                traderAddress,
                routerAddress,
                subAccountAddress,
            } as never)
        ).toThrow(ParamsEncodeError);

        expect(() =>
            contractCallEncoder.encodeMarketOrder(marketParam, {
                route: 'router',
                traderAddress,
                routerAddress,
            } as never)
        ).toThrow(ValidationError);

        expect(() =>
            contractCallEncoder.encodeMarketOrder(marketParam, {
                route: 'router',
                routerType: 'oneClick',
                traderAddress,
                routerAddress,
                subAccountAddress,
            } as never)
        ).toThrow('routerType "oneClick" requires route "oneClick"');

        expect(() =>
            contractCallEncoder.encodeMarketOrder(marketParam, {
                route: 'oneClick',
                routerType: 'gelato',
                traderAddress,
                routerAddress,
            } as never)
        ).toThrow('routerType "gelato" requires route "router"');

        expect(() =>
            contractCallEncoder.encodeMarketOrder(marketParam, {
                route: 'oneClick',
                routerType: 'unknown',
                traderAddress,
                routerAddress,
            } as never)
        ).toThrow('Unknown router type');

        expect(() =>
            contractCallEncoder.encodeMarketOrder(marketParam, {
                route: 'direct',
                routerType: 'oneClick',
            } as never)
        ).toThrow('Router addresses require the router route');
    });
});

describe('S2: referralCode and Base limitStabilityFeeRatio bit-packing', () => {
    it('packs limitStabilityFeeRatio into bits 88..103 and referralCode into bits 192..255 of TradeParam page0', () => {
        const defaultEncoded = encodeTradeParam({
            expiry: PERP_EXPIRY,
            size: -10n,
            amount: 5n,
            limitTick: -25,
            deadline,
        });
        expect(stabilityFeeBits(defaultEncoded[0])).toBe(0);
        expect(top64Bits(defaultEncoded[0])).toBe(0n);
        const decodedDefault = decodeTradeParam(defaultEncoded);
        expect(decodedDefault).toEqual({
            expiry: PERP_EXPIRY,
            size: -10n,
            amount: 5n,
            limitTick: -25,
            deadline,
        });
        expect('limitStabilityFeeRatio' in decodedDefault).toBe(false);
        expect('referralCode' in decodedDefault).toBe(false);

        const emptyRefEncoded = encodeTradeParam({
            expiry: PERP_EXPIRY,
            size: -10n,
            amount: 5n,
            limitTick: -25,
            deadline,
            limitStabilityFeeRatio: 0,
            referralCode: '',
        });
        expect(emptyRefEncoded).toEqual(defaultEncoded);

        const maxEncoded = encodeTradeParam({
            expiry: PERP_EXPIRY,
            size: -10n,
            amount: 5n,
            limitTick: -25,
            deadline,
            limitStabilityFeeRatio: 65535,
            referralCode: DEFAULT_REFERRAL_CODE,
        });
        expect(stabilityFeeBits(maxEncoded[0])).toBe(65535);
        expect(top64Bits(maxEncoded[0])).toBe(0xffff000000000000n);
        // Bits 104..191 remain zero-padded.
        expect((BigInt(maxEncoded[0]) >> 104n) & ((1n << 88n) - 1n)).toBe(0n);
        const decodedMax = decodeTradeParam(maxEncoded);
        expect(decodedMax).toEqual({
            expiry: PERP_EXPIRY,
            size: -10n,
            amount: 5n,
            limitTick: -25,
            deadline,
            limitStabilityFeeRatio: 65535,
            referralCode: DEFAULT_REFERRAL_CODE,
        });
        expect(encodeTradeParam(decodedMax)).toEqual(maxEncoded);
    });

    it('preserves leading-zero bytes in referralCode across trade, place, adjust, add, and batchPlace', () => {
        const tradeEncoded = encodeTradeParam({
            expiry: PERP_EXPIRY,
            size: 1n,
            amount: 1n,
            limitTick: 10,
            deadline,
            limitStabilityFeeRatio: 250,
            referralCode: ZERO_PREFIX_REFERRAL_CODE,
        });
        expect(stabilityFeeBits(tradeEncoded[0])).toBe(250);
        expect(top64Bits(tradeEncoded[0])).toBe(0x0001000000000000n);
        const decodedTrade = decodeTradeParam(tradeEncoded);
        expect(decodedTrade).toEqual({
            expiry: PERP_EXPIRY,
            size: 1n,
            amount: 1n,
            limitTick: 10,
            deadline,
            limitStabilityFeeRatio: 250,
            referralCode: ZERO_PREFIX_REFERRAL_CODE,
        });
        expect(encodeTradeParam(decodedTrade)).toEqual(tradeEncoded);

        const placeEncoded = encodePlaceParam({
            expiry: PERP_EXPIRY,
            size: 1n,
            amount: 2n,
            tick: -10,
            deadline,
            referralCode: ASCII_REFERRAL_CODE,
        });
        expect(top64Bits(placeEncoded[0])).toBe(0x4142313233343536n);
        const decodedPlace = decodePlaceParam(placeEncoded);
        expect(decodedPlace).toEqual({
            expiry: PERP_EXPIRY,
            size: 1n,
            amount: 2n,
            tick: -10,
            deadline,
            referralCode: ASCII_REFERRAL_CODE,
        });
        expect(encodePlaceParam(decodedPlace)).toEqual(placeEncoded);

        const adjustEncoded = encodeAdjustParam({
            expiry: PERP_EXPIRY,
            net: -100n,
            deadline,
            referralCode: ZERO_PREFIX_REFERRAL_CODE,
        });
        expect(stabilityFeeBits(adjustEncoded[0])).toBe(0);
        expect(top64Bits(adjustEncoded[0])).toBe(0x0001000000000000n);

        const addEncoded = encodeAddParam({
            expiry: PERP_EXPIRY,
            tickDeltaLower: 50,
            tickDeltaUpper: 150,
            amount: 1000n,
            limitTicks: 42,
            deadline,
            referralCode: ASCII_REFERRAL_CODE,
        });
        expect(top64Bits(addEncoded[0])).toBe(0x4142313233343536n);
        const decodedAdd = decodeAddParam(addEncoded);
        expect(decodedAdd).toEqual({
            expiry: PERP_EXPIRY,
            tickDeltaLower: 50,
            tickDeltaUpper: 150,
            amount: 1000n,
            limitTicks: 42,
            deadline,
            referralCode: ASCII_REFERRAL_CODE,
        });
        expect(encodeAddParam(decodedAdd)).toEqual(addEncoded);

        const batchEncoded = encodeBatchPlaceParam({
            expiry: PERP_EXPIRY,
            size: 100n,
            leverage: 10n,
            ticks: [5, 10, 15, 20],
            ratios: [2500, 2500, 2500, 2500],
            deadline,
            referralCode: DEFAULT_REFERRAL_CODE,
        });
        expect(top64Bits(batchEncoded[0])).toBe(0xffff000000000000n);
        const decodedBatch = decodeBatchPlaceParam(batchEncoded);
        expect(decodedBatch).toEqual({
            expiry: PERP_EXPIRY,
            size: 100n,
            leverage: 10n,
            ticks: [5, 10, 15, 20],
            ratios: [2500, 2500, 2500, 2500],
            deadline,
            referralCode: DEFAULT_REFERRAL_CODE,
        });
        expect(encodeBatchPlaceParam(decodedBatch)).toEqual(batchEncoded);
    });

    it.each([-1, 65536, 1.5, Number.NaN])('rejects invalid limitStabilityFeeRatio %s', (limitStabilityFeeRatio) => {
        expect(() =>
            encodeTradeParam({
                expiry: PERP_EXPIRY,
                size: 1n,
                amount: 1n,
                limitTick: 0,
                deadline,
                limitStabilityFeeRatio,
            })
        ).toThrow(ParamsEncodeError);
    });

    it('packs a six-byte UTF-8 channel even when it occupies five UTF-16 code units', () => {
        const encoded = encodeTradeParam({
            expiry: PERP_EXPIRY,
            size: 1n,
            amount: 1n,
            limitTick: 0,
            deadline,
            referralCode: 'ABé1234',
        });
        expect(top64Bits(encoded[0])).toBe(0x4142c3a931323334n);
        const decoded = decodeTradeParam(encoded);
        expect(decoded.referralCode).toBe('ABé1234');
        expect(encodeTradeParam(decoded)).toEqual(encoded);
    });

    it('decodes the trade fields when the optional referral channel contains invalid UTF-8', () => {
        const invalidReferralPrefix = 0x4142ff3132333435n << 192n;
        const withInvalidReferral = (word: Hex): Hex =>
            `0x${((BigInt(word) & ((1n << 192n) - 1n)) | invalidReferralPrefix).toString(16).padStart(64, '0')}`;

        const trade = encodeTradeParam({ expiry: PERP_EXPIRY, size: 1n, amount: 1n, limitTick: 0, deadline });
        expect(decodeTradeParam([withInvalidReferral(trade[0]), trade[1]])).toEqual(decodeTradeParam(trade));

        const place = encodePlaceParam({ expiry: PERP_EXPIRY, size: 1n, amount: 1n, tick: 0, deadline });
        expect(decodePlaceParam([withInvalidReferral(place[0]), place[1]])).toEqual(decodePlaceParam(place));

        const add = encodeAddParam({
            expiry: PERP_EXPIRY,
            tickDeltaLower: 50,
            tickDeltaUpper: 150,
            amount: 1000n,
            limitTicks: 42,
            deadline,
        });
        expect(decodeAddParam([withInvalidReferral(add[0]), add[1]])).toEqual(decodeAddParam(add));

        const batch = encodeBatchPlaceParam({
            expiry: PERP_EXPIRY,
            size: 100n,
            leverage: 10n,
            ticks: [5, 10],
            ratios: [5000, 5000],
            deadline,
        });
        expect(decodeBatchPlaceParam([withInvalidReferral(batch[0]), batch[1], batch[2]])).toEqual(
            decodeBatchPlaceParam(batch)
        );
    });

    it('round-trips the leading UTF-8 byte order mark in a referral channel', () => {
        const referralCode = 'AB\uFEFF123';
        const words = encodeTradeParam({
            expiry: PERP_EXPIRY,
            size: 1n,
            amount: 1n,
            limitTick: 0,
            deadline,
            referralCode,
        });
        const decoded = decodeTradeParam(words);
        expect(decoded.referralCode).toBe(referralCode);
        expect(encodeTradeParam(decoded)).toEqual(words);
    });

    it.each(['A', 'ABé123', 'ABé12345', '123456789', '\u0100B123456', '😀123456', 'AB12345€'])(
        'rejects malformed referralCode %s',
        (referralCode) => {
            expect(() =>
                encodeTradeParam({
                    expiry: PERP_EXPIRY,
                    size: 1n,
                    amount: 1n,
                    limitTick: 0,
                    deadline,
                    referralCode,
                })
            ).toThrow(ParamsEncodeError);
        }
    );
});
