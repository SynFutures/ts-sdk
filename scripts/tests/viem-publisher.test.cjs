const assert = require('node:assert/strict');
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { checkAccess, checkPublishRouting } = require('../publish-sdk.cjs');

const kit = '@derivation-tech/viem-kit';
const ledger = '@derivation-tech/viem-ledger';
const registry = 'https://example.invalid/repository/npm/';
const credentials = { NPM_REGISTRY_URL: registry, NODE_AUTH_TOKEN: 'fixture' };

const sourceIntegrity = {
    [kit]: 'sha512-tncyZqVgGgrzInxm5bZNQtjq0F66zXXQgsqeit2xNMbcDX/Ti1dlBWuodM9bD3wZr/ryvKQbqvEqyRCGQvoiwA==',
    [ledger]: 'sha512-mMN8jJvHcliEeIGGHzOK1lEMRjj3JOdveqfNy+APZJciTxBpVJrx3xuJKekHm34nGcO5YGW5yf6VEegLlIUWZg==',
};

function registryFixture(t) {
    const records = new Map();
    const anonymous = [];
    const authenticated = [];
    for (const name of [kit, ledger]) {
        const key = name.replace('/', '%2f');
        anonymous.push(key);
        records.set(key, {
            name,
            versions: {
                '1.0.0': {
                    name,
                    version: '1.0.0',
                    dist: {
                        integrity: sourceIntegrity[name],
                        tarball: 'http://untrusted.invalid/never-request-this.tgz',
                    },
                },
            },
        });
    }
    for (const dir of ['viem-kit', 'viem-ledger']) {
        const manifest = require('../../packages/' + dir + '/package.json');
        const name = '@synfutures/' + dir;
        const key = name.replace('/', '%2f');
        const latest = dir === 'viem-kit' ? '0.0.3' : '0.0.4';
        const available = dir === 'viem-kit' ? { [manifest.version]: { name, version: manifest.version } } : {};
        records.set(key, {
            name,
            'dist-tags': { latest },
            versions: { [latest]: { name, version: latest }, ...available },
        });
        const acl = '-/package/' + key + '/collaborators';
        authenticated.push(key, acl);
        records.set(acl, { publisher: dir === 'viem-kit' ? 'write' : 'read-write' });
    }
    authenticated.unshift('-/whoami');
    records.set('-/whoami', { username: 'publisher' });
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        requests.push({ url: url.href, options });
        const response = records.get(url.href.slice(registry.length));
        if (response instanceof Error) throw response;
        if (response instanceof Response) return response.clone();
        return Response.json(response);
    });
    function checkRequests(paths) {
        assert.deepEqual(
            requests.map(({ url }) => url),
            paths.map((path) => registry + path)
        );
        for (const [index, { options }] of requests.entries()) {
            assert.equal(options.method, 'GET');
            assert.equal(options.redirect, 'error');
            assert.equal(options.credentials, 'omit');
            assert.equal(
                options.headers.authorization,
                authenticated.includes(paths[index]) ? 'Bearer fixture' : undefined
            );
        }
    }
    return { records, anonymous, authenticated, checkRequests };
}

test('manual publisher preflight rejects insecure transports before making any request', async (t) => {
    const request = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected request'));
    for (const url of [
        'invalid',
        'http://example.invalid',
        'http://127.0.0.1',
        'https://user:password@example.invalid/',
        registry + '?token=private',
        registry + '#fragment',
    ]) {
        await assert.rejects(checkAccess({ ...credentials, NPM_REGISTRY_URL: url }), /trusted HTTPS registry URL/);
    }
    await assert.rejects(
        checkAccess({ ...credentials, NODE_TLS_REJECT_UNAUTHORIZED: '0' }),
        /requires TLS certificate verification/
    );
    assert.equal(request.mock.callCount(), 0);
});

test('both immutable anonymous registry records precede authenticated same-origin GET requests', async (t) => {
    const { anonymous, authenticated, checkRequests } = registryFixture(t);
    await checkAccess(credentials);
    checkRequests([...anonymous, ...authenticated]);
});

for (const name of [kit, ledger]) {
    test('a mismatched baseline for ' + name + ' prevents credential access', async (t) => {
        const { records, anonymous, checkRequests } = registryFixture(t);
        const path = name.replace('/', '%2f');
        records.get(path).versions['1.0.0'].dist.integrity = 'sha512-unrelated';
        const env = {
            NPM_REGISTRY_URL: registry,
            get NODE_AUTH_TOKEN() {
                throw Error('read the credential before authenticating the registry');
            },
        };
        await assert.rejects(checkAccess(env), /identity or integrity did not match/);
        checkRequests(anonymous.slice(0, anonymous.indexOf(path) + 1));
    });
}

test('a baseline redirect stops the probe without disclosing its location or authenticating', async (t) => {
    const { records, anonymous, checkRequests } = registryFixture(t);
    records.set(anonymous[0], new Error('A simulated redirect to a sensitive URL'));
    await assert.rejects(checkAccess(credentials), { message: 'Registry request failed for ' + kit });
    checkRequests(anonymous.slice(0, 1));
});

test('missing credentials are reported only after anonymous verification', async (t) => {
    const { anonymous, checkRequests } = registryFixture(t);
    await assert.rejects(checkAccess({ NPM_REGISTRY_URL: registry }), /credential is required/);
    checkRequests(anonymous);
});

test('both ACL outcomes are checked when one denies access or the API is unavailable', async (t) => {
    const { records, anonymous, authenticated, checkRequests } = registryFixture(t);
    records.set(authenticated[2], new Response('sensitive server error body', { status: 404 }));
    records.set(authenticated[4], { publisher: 'read-only' });
    await assert.rejects(checkAccess(credentials), {
        message:
            'Registry returned HTTP 404 for ' +
            '@synfutures/viem-kit' +
            ' collaborator permissions\nThe registry did not confirm package write access for ' +
            '@synfutures/viem-ledger',
    });
    checkRequests([...anonymous, ...authenticated]);
});

test('unavailable identity and registries without package ACL support report all three outcomes', async (t) => {
    const { records, anonymous, authenticated, checkRequests } = registryFixture(t);
    records.set('-/whoami', new Response('sensitive server error body', { status: 403 }));
    records.set(authenticated[2], new Response('not JSON', { status: 200 }));
    records.set(authenticated[4], { publisher: 'read-write' });
    await assert.rejects(checkAccess(credentials), {
        message:
            'Registry returned HTTP 403 for publisher identity\nRegistry returned invalid metadata for ' +
            '@synfutures/viem-kit' +
            ' collaborator permissions\nCannot verify ' +
            '@synfutures/viem-ledger' +
            ' permission without a confirmed identity',
    });
    checkRequests([...anonymous, ...authenticated]);
});

test('target state distinguishes a missing package, missing version and an already released version', async (t) => {
    const { records, authenticated } = registryFixture(t);
    const output = [];
    t.mock.method(console, 'log', (line) => output.push(line));
    await checkAccess(credentials);
    const kitVersion = require('../../packages/viem-kit/package.json').version;
    const ledgerVersion = require('../../packages/viem-ledger/package.json').version;
    assert.ok(output.includes('@synfutures/viem-kit: latest 0.0.3; checkout version ' + kitVersion + ' is published'));
    assert.ok(
        output.includes(
            '@synfutures/viem-ledger: latest 0.0.4; checkout version ' + ledgerVersion + ' is not published'
        )
    );
    records.set(authenticated[1], new Response('', { status: 404 }));
    await checkAccess(credentials);
    assert.ok(
        output.some((message) => message.includes('@synfutures/viem-kit@' + kitVersion + ': package not visible'))
    );
});

test('publication requires the actual pnpm scope mapping and package publishConfig to match the secure registry', (t) => {
    const root = mkdtempSync(join(tmpdir(), 'sdk-publish-routing-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const folder = join(root, 'packages', 'test');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\n');
    writeFileSync(join(root, 'package.json'), JSON.stringify({ private: true }));
    const setManifest = (publishConfig) =>
        writeFileSync(
            join(folder, 'package.json'),
            JSON.stringify({ name: '@synfutures/test', version: '1.0.0', publishConfig })
        );
    setManifest({});
    const file = join(root, 'test.npmrc');
    const env = {
        PATH: process.env.PATH,
        HOME: root,
        NPM_CONFIG_USERCONFIG: file,
        PNPM_CONFIG_NPMRC_AUTH_FILE: file,
        NPM_REGISTRY_URL: registry,
    };
    writeFileSync(file, '');
    assert.throws(() => checkPublishRouting(env, root), /registry must match/);
    writeFileSync(file, '@synfutures:registry=https://other.invalid/\n');
    assert.throws(() => checkPublishRouting(env, root), /registry must match/);
    writeFileSync(file, '@synfutures:registry=' + registry + '\nstrict-ssl=false\n');
    assert.throws(() => checkPublishRouting(env, root), /verify registry TLS/);
    writeFileSync(file, '@synfutures:registry=' + registry + '\n');
    assert.equal(checkPublishRouting(env, root).href, registry);
    setManifest({ registry: 'https://other.invalid/' });
    assert.throws(() => checkPublishRouting(env, root), /Unexpected publishConfig registry/);
    setManifest({ directory: '.publish' });
    mkdirSync(join(folder, '.publish'));
    writeFileSync(
        join(folder, '.publish/package.json'),
        JSON.stringify({
            name: '@synfutures/test',
            version: '1.0.0',
            publishConfig: { registry: 'https://other.invalid/' },
        })
    );
    assert.throws(() => checkPublishRouting(env, root), /Unexpected publishConfig registry/);
});
