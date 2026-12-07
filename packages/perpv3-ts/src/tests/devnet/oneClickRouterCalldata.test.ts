import { brotliDecompressSync } from 'node:zlib';
import {
    concatHex,
    encodeAbiParameters,
    encodeFunctionData,
    erc20Abi,
    getCreate2Address,
    keccak256,
    parseAbi,
    parseSignature,
    parseEther,
    parseEventLogs,
    stringToHex,
    toFunctionSelector,
    zeroAddress,
    type Address,
    type Hash,
    type Hex,
} from 'viem';

import {
    contractCallEncoder,
    GATE_NATIVE_TOKEN_ADDRESS,
    ONE_CLICK_ROUTER_EXECUTE_ABI,
    type OneClickRouterRoute,
} from '../../frontend';
import { sqrtX96ToTick } from '../../math';
import { PERP_EXPIRY, Side, UserSetting } from '../../types';
import { encodeAddParam } from '../../utils/encode';
import { createDevnetContext, createDevnetHelpers } from './devnet';

const ctx = createDevnetContext();
const { publicClient } = ctx;
const { admin, trader } = ctx.walletClients;

beforeAll(async () => {
    fixture = await deployFixture();
});

let fixture: Awaited<ReturnType<typeof deployFixture>>;

describe('devnet OneClickRouter calldata (v3-contracts 5bd3b4f35)', () => {
    it('executes tradeFor and placeFor in order and rejects a forwarded Instrument.multicall', async () => {
        const { delegate, gate, instrument, route } = fixture;
        const deposit = contractCallEncoder.encodeDeposit(
            { tokenAddress: zeroAddress, amount: parseEther('10') },
            gate
        );
        await waitForSuccess(await trader.sendTransaction(deposit));

        const tradeSize = parseEther('1');
        const orderSize = parseEther('2');
        const orderTick = -100;
        const quote = await publicClient.readContract({
            address: instrument.address,
            abi: instrumentAbi,
            functionName: 'inquire',
            args: [PERP_EXPIRY, tradeSize],
        });
        const crossLimit = {
            instrument,
            expiry: PERP_EXPIRY,
            side: Side.LONG,
            tradeSize,
            tradeMargin: parseEther('1'),
            tradeLimitTick: 100,
            orderSize,
            orderMargin: parseEther('1'),
            orderTick,
            userSetting: new UserSetting({ deadlineSeconds: 1800, slippageBps: 50, leverageWad: parseEther('5') }),
        };
        const { timestamp } = await publicClient.getBlock();
        const deadline = crossLimit.userSetting.getDeadline(Number(timestamp));
        jest.spyOn(crossLimit.userSetting, 'getDeadline').mockReturnValue(deadline);
        const inner = contractCallEncoder.encodeCrossLimitOrder(crossLimit, {
            route: 'for',
            traderAddress: route.traderAddress,
        });
        const nestedExecution = encodeFunctionData({
            abi: ONE_CLICK_ROUTER_EXECUTE_ABI,
            functionName: 'execute',
            args: [route.traderAddress, [inner.to], [inner.data]],
        });

        // Sending with an explicit gas limit bypasses estimation so Anvil mines the reverting transaction.
        const revertedHash = await delegate.sendTransaction({
            to: route.routerAddress,
            data: nestedExecution,
            gas: 1_000_000n,
        });
        const reverted = await publicClient.waitForTransactionReceipt({ hash: revertedHash });
        expect(reverted.status).toBe('reverted');
        const trace: { failed: boolean; returnValue: string } = await publicClient.transport.request({
            method: 'debug_traceTransaction',
            params: [revertedHash, { disableStorage: true, disableStack: true }],
        });
        expect(trace.failed).toBe(true);
        expect(trace.returnValue.replace(/^0x/, '')).toBe(toFunctionSelector('NotAllowedViaHandler()').slice(2));

        const receipt = await waitForSuccess(
            await delegate.sendTransaction(contractCallEncoder.encodeCrossLimitOrder(crossLimit, route))
        );
        const events = parseEventLogs({ abi: instrumentAbi, eventName: ['Trade', 'Place'], logs: receipt.logs });
        expect(events).toMatchObject([
            {
                address: instrument.address.toLowerCase(),
                eventName: 'Trade',
                args: {
                    expiry: PERP_EXPIRY,
                    trader: route.traderAddress,
                    size: tradeSize,
                    sqrtPX96: quote.sqrtPostFairPX96,
                },
            },
            {
                address: instrument.address.toLowerCase(),
                eventName: 'Place',
                args: { expiry: PERP_EXPIRY, trader: route.traderAddress, tick: orderTick, order: { size: orderSize } },
            },
        ]);
        const trade = events[0];
        if (trade?.eventName !== 'Trade') throw new Error('Expected a Trade event before Place');
        expect(sqrtX96ToTick(trade.args.sqrtPX96)).toBe(quote.postTick);
    });

    it('wraps a direct native deposit and sends unwrapped ETH to the trader through withdrawFor', async () => {
        const { delegate, gate, route, weth } = fixture;
        const amount = parseEther('1');
        const transfer = { tokenAddress: zeroAddress, amount };
        const reserve = () =>
            publicClient.readContract({
                address: gate.address,
                abi: gateAbi,
                functionName: 'reserveOf',
                args: [weth, route.traderAddress],
            });
        const wrappedBalance = () =>
            publicClient.readContract({
                address: weth,
                abi: erc20Abi,
                functionName: 'balanceOf',
                args: [gate.address],
            });

        const beforeReserve = await reserve();
        const beforeWrapped = await wrappedBalance();
        const deposit = contractCallEncoder.encodeDeposit(transfer, gate);
        expect(deposit.value).toBe(amount);
        const deposited = await waitForSuccess(await trader.sendTransaction(deposit));
        expect(parseEventLogs({ abi: gateAbi, eventName: 'Deposit', logs: deposited.logs })).toMatchObject([
            { args: { quote: GATE_NATIVE_TOKEN_ADDRESS, trader: route.traderAddress, quantity: amount } },
        ]);
        expect(await reserve()).toBe(beforeReserve + amount);
        expect(await wrappedBalance()).toBe(beforeWrapped + amount);

        const nativeBefore = await publicClient.getBalance({ address: route.traderAddress });
        const withdraw = contractCallEncoder.encodeWithdraw(transfer, gate, route);
        expect(withdraw.value).toBe(0n);
        await waitForSuccess(await delegate.sendTransaction(withdraw));
        expect(await reserve()).toBe(beforeReserve);
        expect(await wrappedBalance()).toBe(beforeWrapped);
        expect(await publicClient.getBalance({ address: route.traderAddress })).toBe(nativeBefore + amount);
    });
});

async function waitForSuccess(hash: Hash) {
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    expect(receipt.status).toBe('success');
    return receipt;
}

const addressArgs = [{ type: 'address' }] as const;

async function deploy(bytecode: Hex, constructorArgs: Hex = '0x') {
    const receipt = await waitForSuccess(await admin.sendTransaction({ data: concatHex([bytecode, constructorArgs]) }));
    const address = receipt.contractAddress;
    if (!address || !(await publicClient.getCode({ address }))) {
        throw new Error('Fixture deployment produced no contract code');
    }
    return address;
}

async function deployProxy(implementation: Address, initialization: Hex) {
    // Transparent proxy admin uses a separate address so fixture signers can access the implementation.
    const proxyAdmin = '0x000000000000000000000000000000000000dEaD';
    return deploy(
        bytecode.TransparentUpgradeableProxy,
        encodeAbiParameters(
            [{ type: 'address' }, { type: 'address' }, { type: 'bytes' }],
            [implementation, proxyAdmin, initialization]
        )
    );
}

async function deployFixture() {
    const { createUserWallet } = createDevnetHelpers(ctx, zeroAddress);
    const delegate = createUserWallet(2);
    const traderAddress = trader.account.address;
    const adminAddress = admin.account.address;

    const routerAddress = await deployProxy(
        await deploy(bytecode.OneClickRouter),
        encodeFunctionData({ abi: routerAbi, functionName: 'initialize', args: [adminAddress] })
    );
    const config = await deployProxy(
        await deploy(bytecode.Config),
        encodeFunctionData({ abi: configAbi, functionName: 'initialize', args: [adminAddress] })
    );
    const weth = await deploy(bytecode.WETH);
    const gateAddress = await deployProxy(
        await deploy(
            bytecode.Gate,
            encodeAbiParameters(
                [{ type: 'address' }, { type: 'address' }, { type: 'address' }],
                [weth, config, routerAddress]
            )
        ),
        encodeFunctionData({ abi: gateAbi, functionName: 'initialize' })
    );
    const gate = { address: gateAddress, version: 'current' } as const;
    const instrument = await launchInstrument(gate, config, weth, routerAddress);

    await waitForSuccess(
        await admin.writeContract({
            address: routerAddress,
            abi: routerAbi,
            functionName: 'setAllowedTargets',
            args: [[gateAddress, instrument.address], true],
        })
    );
    const operatorRole = await publicClient.readContract({
        address: routerAddress,
        abi: routerAbi,
        functionName: 'OPERATOR_ROLE',
    });
    await waitForSuccess(
        await admin.writeContract({
            address: routerAddress,
            abi: routerAbi,
            functionName: 'grantRole',
            args: [operatorRole, adminAddress],
        })
    );

    const deadline = Number((await publicClient.getBlock()).timestamp) + 3600;
    const delegatee = delegate.account.address;
    const signature = await trader.signTypedData({
        domain: { name: 'OneClickRouter', version: '1', chainId: ctx.chain.id, verifyingContract: routerAddress },
        types: {
            Delegate: [
                { name: 'user', type: 'address' },
                { name: 'delegatee', type: 'address' },
                { name: 'nonce', type: 'uint64' },
                { name: 'deadline', type: 'uint32' },
            ],
        },
        primaryType: 'Delegate',
        message: { user: traderAddress, delegatee, nonce: 0n, deadline },
    });
    const { yParity, r, s } = parseSignature(signature);
    await waitForSuccess(
        await admin.writeContract({
            address: routerAddress,
            abi: routerAbi,
            functionName: 'delegateBySig',
            args: [traderAddress, delegatee, yParity + 27, r, s, deadline],
        })
    );
    expect(
        await publicClient.readContract({
            address: routerAddress,
            abi: routerAbi,
            functionName: 'delegateState',
            args: [traderAddress],
        })
    ).toEqual([delegatee, 1n]);

    const route = { route: 'oneClick', traderAddress, routerAddress } satisfies OneClickRouterRoute;
    return { delegate, gate, instrument, route, weth };
}

async function launchInstrument(
    gate: { address: Address; version: 'current' },
    config: Address,
    weth: Address,
    routerAddress: Address
) {
    let linked = bytecode.Instrument;
    for (const library of ['Broker', 'LibQuery', 'Liquidity', 'Oyster'] as const) {
        const address = await deploy(bytecode[library]);
        const id = keccak256(stringToHex(`contracts/libraries/${library}.sol:${library}`)).slice(2, 36);
        linked = linked.replaceAll(`__$${id}$__`, address.slice(2)) as Hex;
    }
    const implementation = await deploy(linked, encodeAbiParameters(addressArgs, [routerAddress]));
    const beacon = await deploy(
        bytecode.Beacon,
        encodeAbiParameters([{ type: 'address' }, { type: 'address' }], [implementation, admin.account.address])
    );
    const market = await deploy(
        bytecode.ChainlinkMarket,
        encodeAbiParameters([{ type: 'address' }, { type: 'address' }], [config, gate.address])
    );
    const feeder = await deploy(
        bytecode.MockChainlinkFeeder,
        encodeAbiParameters([{ type: 'uint8' }, { type: 'int256' }], [18, parseEther('1')])
    );

    await waitForSuccess(
        await admin.writeContract({
            address: config,
            abi: configAbi,
            functionName: 'setQuoteParam',
            args: [
                [weth],
                [{ minMarginAmount: parseEther('0.01'), tradingFeeRatio: 10, protocolFeeRatio: 0, qtype: 2, tip: 0n }],
            ],
        })
    );
    const marketType = 'LINK';
    const baseSymbol = 'TEST';
    await waitForSuccess(
        await admin.writeContract({
            address: config,
            abi: configAbi,
            functionName: 'setMarketInfo',
            args: [marketType, market, beacon],
        })
    );
    const salt = keccak256(
        encodeAbiParameters(
            [{ type: 'string' }, { type: 'string' }, { type: 'address' }],
            [marketType, baseSymbol, weth]
        )
    );
    const instrument = getCreate2Address({
        from: gate.address,
        salt,
        bytecode: concatHex([bytecode.InstrumentProxy, encodeAbiParameters(addressArgs, [beacon])]),
    });
    await waitForSuccess(
        await admin.writeContract({
            address: market,
            abi: marketAbi,
            functionName: 'setFeeder',
            args: [
                [instrument],
                [
                    {
                        ftype: 0,
                        scaler0: 0n,
                        aggregator0: feeder,
                        heartBeat0: 3600,
                        scaler1: 0n,
                        aggregator1: zeroAddress,
                        heartBeat1: 0,
                    },
                ],
            ],
        })
    );

    const liquidity = parseEther('1000');
    await waitForSuccess(
        await admin.sendTransaction(
            contractCallEncoder.encodeDeposit({ tokenAddress: zeroAddress, amount: liquidity }, gate)
        )
    );
    await waitForSuccess(
        await admin.writeContract({
            address: gate.address,
            abi: gateAbi,
            functionName: 'launch',
            args: [
                marketType,
                instrument,
                encodeAbiParameters([{ type: 'string' }, { type: 'address' }], [baseSymbol, weth]),
                encodeAddParam({
                    expiry: PERP_EXPIRY,
                    tickDeltaLower: 1000,
                    tickDeltaUpper: 1000,
                    amount: liquidity,
                    limitTicks: 0,
                    deadline: 0,
                }),
            ],
        })
    );
    expect(await publicClient.getCode({ address: instrument })).toBeDefined();
    return { address: instrument, version: 'current' } as const;
}

// ABI fragments extracted from the same Foundry artifacts as the creation bytecode.
const routerAbi = parseAbi([
    'function initialize(address admin)',
    'function setAllowedTargets(address[] targets, bool allowed)',
    'function OPERATOR_ROLE() view returns (bytes32)',
    'function grantRole(bytes32 role, address account)',
    'function delegateBySig(address user, address delegatee, uint8 v, bytes32 r, bytes32 s, uint32 deadline) payable',
    'function delegateState(address) view returns (address delegatee, uint64 nonce)',
]);

const configAbi = parseAbi([
    'function initialize(address admin)',
    'function setQuoteParam(address[] coins, (uint128 minMarginAmount, uint16 tradingFeeRatio, uint16 protocolFeeRatio, uint8 qtype, uint128 tip)[] params)',
    'function setMarketInfo(string mtype, address market, address beacon)',
]);

const gateAbi = parseAbi([
    'function initialize()',
    'function launch(string mtype, address instrument, bytes data, bytes32[2] addArgs) returns (int24 tickLower, int24 tickUpper, (uint128 liquidity, uint128 entryFeeIndex, uint96 balance, uint160 sqrtEntryPX96) range)',
    'function reserveOf(address quote, address user) view returns (uint256 balance)',
    'event Deposit(address indexed quote, address indexed trader, uint256 quantity)',
]);

const instrumentAbi = parseAbi([
    'function inquire(uint32 expiry, int256 size) view returns ((uint256 benchmark, uint160 sqrtFairPX96, int24 tick, uint256 mark, uint256 entryNotional, uint256 fee, uint256 minAmount, uint160 sqrtPostFairPX96, int24 postTick))',
    'event Trade(uint32 indexed expiry, address indexed trader, int256 size, uint256 amount, int256 takenSize, uint256 takenValue, uint256 entryNotional, uint16 feeRatio, uint160 sqrtPX96, uint256 mark)',
    'event Place(uint32 indexed expiry, address indexed trader, int24 tick, uint32 nonce, (uint128 balance, int128 size) order)',
]);

const marketAbi = parseAbi([
    'function setFeeder(address[] instruments, (uint8 ftype, uint64 scaler0, address aggregator0, uint24 heartBeat0, uint64 scaler1, address aggregator1, uint24 heartBeat1)[] priceFeeders)',
]);

// Compiled from SynFutures/v3-contracts 5bd3b4f35677279057c6dd73ab91342eb06ecd93.
// In that checkout, run `forge build --offline --force --skip test --skip script`.
// The repository pins optimizer runs to 200. OneClickRouter uses solc 0.8.24 (Cancun)
// and the other contracts use solc 0.8.19 (Paris).
// The fixture is a Brotli-compressed JSON object mapping Foundry artifact names to
// bytecode.object, retaining Instrument's link placeholders for the deployed libraries.
const bytecode = JSON.parse(
    brotliDecompressSync(
        Buffer.from(
            `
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
`,
            'base64'
        )
    ).toString('utf8')
) as Record<
    | 'OneClickRouter'
    | 'Gate'
    | 'Instrument'
    | 'WETH'
    | 'Config'
    | 'Beacon'
    | 'TransparentUpgradeableProxy'
    | 'ChainlinkMarket'
    | 'MockChainlinkFeeder'
    | 'Broker'
    | 'Liquidity'
    | 'Oyster'
    | 'LibQuery'
    | 'InstrumentProxy',
    Hex
>;
