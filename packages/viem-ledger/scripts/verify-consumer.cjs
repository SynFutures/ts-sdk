const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { copyFileSync, mkdtempSync, rmSync, statSync, writeFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');

const packageDir = resolve(__dirname, '..');
const consumer = mkdtempSync(join(tmpdir(), 'viem-ledger-install-'));
const archive = join(consumer, 'ledger.tgz');
const name = require('../package.json').name;
const env = { PATH: process.env.PATH, NPM_CONFIG_USERCONFIG: '/dev/null', pnpm_config_ignore_scripts: 'true' };

function dependencyVersion(from, parents, name) {
    for (const parent of parents) from = createRequire(from.resolve(parent));
    return from(`${name}/package.json`).version;
}

function checkInstall() {
    // Upstream viem (<=2.58.8) pins an exact ws@8.21.0; scope consumer override to viem>ws only.
    writeFileSync(
        join(consumer, 'package.json'),
        JSON.stringify({
            private: true,
            dependencies: { [name]: 'file:ledger.tgz', viem: require('viem/package.json').version },
            overrides: { viem: { ws: '^8.23.0' } },
        })
    );
    execFileSync('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund'], {
        cwd: consumer,
        env,
        stdio: 'inherit',
    });
    const typeFixtures = ['mts', 'cts'].map((extension) => {
        const path = join(consumer, `consumer.${extension}`);
        copyFileSync(join(packageDir, 'tests/fixtures/consumer.ts'), path);
        return path;
    });
    execFileSync(
        'pnpm',
        [
            'exec',
            'tsc',
            '--ignoreConfig',
            '--noEmit',
            '--strict',
            '--module',
            'NodeNext',
            '--target',
            'ES2022',
            ...typeFixtures,
        ],
        { cwd: packageDir, env, stdio: 'inherit' }
    );
    const installed = createRequire(join(consumer, 'package.json'));
    assert.equal(typeof installed(name).ledgerToAccount, 'function');
    execFileSync(process.execPath, [join(packageDir, 'tests/fixtures/verify-hid.cjs'), installed.resolve(name)], {
        env,
        stdio: 'inherit',
    });
    const adapter = createRequire(installed.resolve(name));
    // Compare the module each SDK actually loads, including ethers' nested WebSocket dependency.
    for (const [parents, dependency] of [
        [['@ledgerhq/device-management-kit'], 'uuid'],
        [['@ledgerhq/device-transport-kit-node-hid'], 'uuid'],
        [['@ledgerhq/device-transport-kit-node-hid'], 'usb'],
        [['@ledgerhq/device-signer-kit-ethereum', 'ethers'], 'ws'],
        [['@ledgerhq/context-module', 'ethers'], 'ws'],
    ]) {
        assert.equal(
            dependencyVersion(adapter, parents, dependency),
            dependencyVersion(require, parents, dependency),
            [...parents, dependency].join(' -> ')
        );
    }
    execFileSync('npm', ['audit', '--omit=dev'], { cwd: consumer, env, stdio: 'inherit' });
}

try {
    const check = process.argv[2];
    execFileSync('pnpm', ['pack', '--out', archive], { cwd: packageDir, env });
    // npm embeds the tarball as base64 in a JSON document. Leave room for the manifest and README.
    const attachmentBytes = 4 * Math.ceil(statSync(archive).size / 3);
    assert.ok(attachmentBytes <= 10 * 1024 ** 2 - 128 * 1024, 'Packed Ledger exceeds the registry upload budget');
    const options = { cwd: packageDir, env, stdio: 'inherit' };
    if (!check || check === 'publint') execFileSync('pnpm', ['exec', 'publint', archive], options);
    if (!check || check === 'attw') execFileSync('pnpm', ['exec', 'attw', archive, '--entrypoints', '.'], options);
    if (!check) checkInstall();
} finally {
    rmSync(consumer, { recursive: true, force: true });
}
