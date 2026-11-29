import { createRequire } from 'node:module';
import type { EventEmitter } from 'node:events';
import {
    DeviceActionStatus,
    DeviceManagementKitBuilder,
    type DeviceManagementKit,
    type DeviceSessionId,
    type ExecuteDeviceActionReturnType,
} from '@ledgerhq/device-management-kit';
import { nodeHidTransportFactory } from '@ledgerhq/device-transport-kit-node-hid';
import { filter, firstValueFrom, map, timeout, TimeoutError } from 'rxjs';

export interface LedgerSession {
    dmk: DeviceManagementKit;
    sessionId: DeviceSessionId;
}

interface OwnedSession extends LedgerSession {
    close(): void;
}
// Serialize ownership changes independently of each device's signing queue.
let defaultSession = Promise.resolve<OwnedSession | undefined>(undefined);
const queues = new WeakMap<DeviceManagementKit, Map<DeviceSessionId, Promise<unknown>>>();

/** Serialize confirmation and signing together, including accounts sharing an injected session. */
export function inSession<T>(session: LedgerSession, operation: () => Promise<T>): Promise<T> {
    return enqueue(session, () => {
        try {
            session.dmk.getConnectedDevice({ sessionId: session.sessionId });
        } catch (error) {
            throw deviceError(error, 'Ledger session is disconnected');
        }
        return operation();
    });
}

function enqueue<T>(session: LedgerSession, operation: () => Promise<T>): Promise<T> {
    let sessions = queues.get(session.dmk);
    if (!sessions) {
        sessions = new Map();
        queues.set(session.dmk, sessions);
    }
    const previous = sessions.get(session.sessionId) ?? Promise.resolve();
    const result = previous.catch(() => undefined).then(operation);
    sessions.set(session.sessionId, result);
    void result
        .finally(() => {
            if (sessions.get(session.sessionId) === result) sessions.delete(session.sessionId);
        })
        .catch(() => undefined);
    return result;
}

function deviceError(error: unknown, context: string): Error {
    if (error instanceof Error) return error;
    const { _tag, errorCode, message } = (typeof error === 'object' && error !== null ? error : {}) as Record<
        string,
        unknown
    >;
    const detail = [_tag, errorCode === undefined ? undefined : `[${String(errorCode)}]`, message]
        .filter((part) => typeof part === 'string' && part.length > 0)
        .join(' ');
    return new Error(detail ? `${context}: ${detail}` : context, { cause: error });
}

export async function runAction<T>(
    action: ExecuteDeviceActionReturnType<T, unknown, unknown>,
    timeoutMs: number
): Promise<T> {
    try {
        return await firstValueFrom(
            action.observable.pipe(
                filter(
                    (state) =>
                        state.status === DeviceActionStatus.Completed ||
                        state.status === DeviceActionStatus.Error ||
                        state.status === DeviceActionStatus.Stopped
                ),
                map((state) => {
                    if (state.status === DeviceActionStatus.Completed) return state.output;
                    if (state.status === DeviceActionStatus.Error) {
                        throw state.error;
                    }
                    throw new Error('Ledger device action stopped');
                }),
                timeout({ first: timeoutMs })
            )
        );
    } catch (error) {
        // Unsubscribe alone does not cancel the underlying device action.
        try {
            action.cancel();
        } catch (cancelError) {
            throw new AggregateError([error, cancelError], 'Ledger device action and cancellation failed', {
                cause: cancelError,
            });
        }
        if (error instanceof TimeoutError)
            throw new Error(`Ledger device action timed out after ${timeoutMs} ms`, { cause: error });
        throw deviceError(error, 'Ledger device action failed');
    }
}

export function getDefaultSession(): Promise<LedgerSession> {
    const next = defaultSession.then(async (session) => {
        if (session) {
            try {
                session.dmk.getConnectedDevice({ sessionId: session.sessionId });
                return session;
            } catch (error) {
                await enqueue(session, async () => session.close());
                if (!missingSession(error)) throw deviceError(error, 'Could not check Ledger session');
            }
        }
        return connect();
    });
    defaultSession = next.catch(() => undefined);
    return next;
}

function missingSession(error: unknown): boolean {
    return (error as { _tag?: string } | null)?._tag === 'DeviceSessionNotFound';
}

async function connect(): Promise<OwnedSession> {
    // Node HID 1.0.1 registers global listeners, but DMK.close() only closes sessions.
    // Resolve the transport's own usb instance; consumers may have another usb version.
    const transportRequire = createRequire(require.resolve('@ledgerhq/device-transport-kit-node-hid'));
    const { usb } = transportRequire('usb') as { usb: EventEmitter };
    const sources: ReadonlyArray<readonly [EventEmitter, string]> = [
        [usb, 'attach'],
        [usb, 'detach'],
        [process, 'exit'],
    ];
    const ownedListeners: Array<Array<(...args: unknown[]) => void>> = sources.map(() => []);
    const dmk = new DeviceManagementKitBuilder()
        .addTransport((args) => {
            // DMK constructs transports lazily, when discovery first accesses the transport service.
            const existing = sources.map(([emitter, event]) => new Set(emitter.listeners(event)));
            try {
                return nodeHidTransportFactory(args);
            } finally {
                sources.forEach(([emitter, event], index) => {
                    ownedListeners[index] = emitter
                        .listeners(event)
                        .filter((listener) => !existing[index].has(listener)) as Array<(...args: unknown[]) => void>;
                });
            }
        })
        .build();
    const close = () => {
        try {
            dmk.close();
        } finally {
            // The transport's destroy() removes ALL usb listeners, including caller-owned ones.
            sources.forEach(([emitter, event], index) => {
                for (const listener of ownedListeners[index]) emitter.removeListener(event, listener);
            });
        }
    };
    try {
        const device = await (async () => {
            try {
                return await firstValueFrom(dmk.startDiscovering({}).pipe(timeout({ first: 10_000 })));
            } catch (error) {
                if (
                    error instanceof TimeoutError ||
                    (error as { _tag?: string } | null)?._tag === 'NoAccessibleDeviceError'
                ) {
                    throw new Error('Ledger device not found. Connect and unlock the device.', { cause: error });
                }
                throw deviceError(error, 'Ledger discovery failed');
            } finally {
                await dmk.stopDiscovering();
            }
        })();
        const sessionId = await dmk.connect({ device });
        return { dmk, sessionId, close };
    } catch (error) {
        close();
        throw deviceError(error, 'Ledger connection failed');
    }
}

/** Close the shared HID connection after queued operations. Injected sessions remain caller-owned. */
export function disconnectLedger(): Promise<void> {
    const closed = defaultSession.then((session) => {
        if (!session) return;
        return enqueue(session, async () => {
            try {
                await session.dmk.disconnect({ sessionId: session.sessionId });
            } catch (error) {
                if (!missingSession(error)) throw deviceError(error, 'Ledger disconnect failed');
            } finally {
                session.close();
            }
        });
    });
    defaultSession = closed.then(
        () => undefined,
        () => undefined
    );
    return closed;
}
