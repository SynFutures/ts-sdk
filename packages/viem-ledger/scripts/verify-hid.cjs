// Run in a separate process: transport 1.0.1 captures node-hid's enumerator on import.
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');

async function check() {
    const adapter = createRequire(process.argv[2]);
    const name = '@ledgerhq/device-transport-kit-node-hid';
    const native = createRequire(adapter.resolve(name))('node-hid');
    const ledger = { vendorId: 0x2c97, productId: 0x4015 };
    const apdu = { ...ledger, usagePage: 0xffa0, path: 'apdu' };
    const fido = { ...ledger, usagePage: 0xf1d0, path: 'fido' };
    let devices;
    native.devicesAsync = async () => devices;
    const { NodeHidTransport } = adapter(name);
    const transport = new NodeHidTransport({}, () => ({ debug() {}, info() {} }));
    // Load native modules for this host before exercising the Linux enumeration branch.
    Object.defineProperty(process, 'platform', { value: 'linux' });
    try {
        for (devices of [[apdu, fido], [fido, apdu], [fido]]) {
            const found = (await transport.getDevices()).unsafeCoerce();
            assert.deepEqual(found, devices.includes(apdu) ? [apdu] : []);
        }
    } finally {
        transport.destroy();
    }
}
check().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
