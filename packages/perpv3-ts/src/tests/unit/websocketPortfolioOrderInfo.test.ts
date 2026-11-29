import type { Address } from 'viem';
import { PublicWebsocketClient, type PortfolioStreamData } from '../../apis/websocket';
import { createFakeWebSocketFactory, type FakeWebSocket } from '../helpers/fakeWebSocket';

describe('PublicWebsocketClient portfolio orderInfo passthrough', () => {
    it('passes through portfolio orderInfo.oid (string) as-is', () => {
        const sockets: FakeWebSocket[] = [];
        const handler = jest.fn<void, [PortfolioStreamData]>();

        const mixedCaseUserAddress = '0xB09C8ca5407EeAE12511596De181FdB92d2aB26c' as Address;

        const client = new PublicWebsocketClient({
            url: 'ws://localhost',
            pingIntervalMs: 0,
            autoReconnect: false,
            wsFactory: createFakeWebSocketFactory(sockets),
        });

        client.subscribePortfolio({ chainId: 143, userAddress: mixedCaseUserAddress, type: 'portfolio' }, (payload) =>
            handler(payload)
        );

        expect(sockets).toHaveLength(1);
        const socket = sockets[0];
        socket.open();

        socket.message(
            JSON.stringify({
                stream: 'portfolio',
                data: {
                    type: 'order',
                    userAddress: mixedCaseUserAddress,
                    instrument: '0x73Ada1Ea346cc3908f41CF67a040f0ACd7808BE0',
                    expiry: '4294967295',
                    orderInfo: {
                        oid: '1869451624454',
                        orderId: '1030054447319000011',
                        type: 'placed',
                    },
                },
            })
        );

        expect(handler).toHaveBeenCalledTimes(1);
        expect(handler.mock.calls[0][0]).toMatchObject({
            type: 'order',
            userAddress: mixedCaseUserAddress,
            orderInfo: {
                oid: '1869451624454',
                orderId: '1030054447319000011',
                type: 'placed',
            },
        });

        client.close();
    });

    it('isolates portfolio frames that omit chainId onto the subscribed chain socket', () => {
        const sockets: FakeWebSocket[] = [];
        const user = '0xB09C8ca5407EeAE12511596De181FdB92d2aB26c' as Address;
        const base = jest.fn<void, [PortfolioStreamData]>();
        const monad = jest.fn<void, [PortfolioStreamData]>();
        const raw = jest.fn<void, [Record<string, unknown>]>();
        const client = new PublicWebsocketClient({
            url: 'ws://localhost',
            pingIntervalMs: 0,
            autoReconnect: false,
            wsFactory: createFakeWebSocketFactory(sockets),
        });

        client.subscribePortfolio({ chainId: 8453, userAddress: user, type: 'portfolio' }, base);
        const rawSub = client.subscribeRaw(
            { type: 'portfolio', params: { chainId: 143, userAddress: user } },
            raw,
            'portfolio'
        );
        const monadSub = client.subscribePortfolio({ chainId: 143, userAddress: user, type: 'portfolio' }, monad);
        const frame = JSON.stringify({
            stream: 'portfolio',
            data: { type: 'order', userAddress: user, expiry: '4294967295' },
        });
        const [baseSocket, monadSocket] = sockets;
        baseSocket.open();
        monadSocket.open();

        baseSocket.message(frame);
        expect(base).toHaveBeenCalledTimes(1);
        expect(monad).not.toHaveBeenCalled();
        expect(raw).not.toHaveBeenCalled();

        monadSocket.message(frame);
        expect(base).toHaveBeenCalledTimes(1);
        expect(monad).toHaveBeenCalledTimes(1);
        expect(raw).toHaveBeenCalledTimes(1);

        rawSub.unsubscribe();
        expect(monadSocket.readyState).toBe(1);
        monadSub.unsubscribe();
        expect(monadSocket.readyState).toBe(3);
        client.close();
    });
});
