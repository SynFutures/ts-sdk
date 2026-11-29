const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { test } = require('node:test');
const { checkAccess } = require('../publish-sdk.cjs');

const script = resolve(__dirname, '../publish-sdk.cjs');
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
        const acl = '-/package/' + key + '/collaborators';
        authenticated.push(acl);
        records.set(acl, { publisher: name === kit ? 'write' : 'read-write' });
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
    records.set(authenticated[1], new Response('sensitive server error body', { status: 404 }));
    records.set(authenticated[2], { publisher: 'read-only' });
    await assert.rejects(checkAccess(credentials), {
        message:
            'Registry returned HTTP 404 for ' +
            kit +
            ' collaborator permissions\nThe registry did not confirm package write access for ' +
            ledger,
    });
    checkRequests([...anonymous, ...authenticated]);
});

test('unavailable identity and registries without package ACL support report all three outcomes', async (t) => {
    const { records, anonymous, authenticated, checkRequests } = registryFixture(t);
    records.set('-/whoami', new Response('sensitive server error body', { status: 403 }));
    records.set(authenticated[1], new Response('not JSON', { status: 200 }));
    records.set(authenticated[2], { publisher: 'read-write' });
    await assert.rejects(checkAccess(credentials), {
        message:
            'Registry returned HTTP 403 for publisher identity\nRegistry returned invalid metadata for ' +
            kit +
            ' collaborator permissions\nCannot verify ' +
            ledger +
            ' permission without a confirmed identity',
    });
    checkRequests([...anonymous, ...authenticated]);
});

function runRelease(t, releases, args = [], optIn = '') {
    const dir = mkdtempSync(join(tmpdir(), 'viem-publisher-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(
        join(dir, 'pnpm'),
        `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync('calls.jsonl', JSON.stringify(args) + '\\n');
if (args[2] === 'publish-plan') fs.writeFileSync(args[4], process.env.FIXTURE_PLAN);
`,
        { mode: 0o755 }
    );
    writeFileSync(join(dir, 'calls.jsonl'), '');
    writeFileSync(join(dir, 'publish-plan.json'), JSON.stringify({ version: 1, plan: [releases] }));
    const result = spawnSync(process.execPath, [script, ...args], {
        cwd: dir,
        env: {
            PATH: dir + ':' + process.env.PATH,
            VIEM_PUBLISH_ENABLED: optIn,
            FIXTURE_PLAN: JSON.stringify({ version: 1, plan: [releases] }),
        },
        encoding: 'utf8',
    });
    assert.ifError(result.error);
    const calls = readFileSync(join(dir, 'calls.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
    return { result, calls };
}

test('a frozen viem upload aborts the whole plan before Changesets publishes any packages', (t) => {
    for (const name of [kit, ledger]) {
        const { result, calls } = runRelease(t, [
            { name: '@synfutures/perpv3-ts', kind: 'publish' },
            { name, kind: 'publish' },
        ]);
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, /disabled during publisher handoff/);
        assert.deepEqual(
            calls.map((args) => args[2]),
            ['publish-plan']
        );
    }
});

test('unrelated releases, tags, and the original publish arguments survive the handoff gate', (t) => {
    const { result, calls } = runRelease(
        t,
        [
            { name: '@synfutures/perpv3-ts', kind: 'publish' },
            { name: kit, kind: 'tag-only' },
        ],
        ['--tag', 'next']
    );
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(calls[1], ['exec', 'changeset', 'publish', '--tag', 'next']);
    const enabled = runRelease(t, [{ name: ledger, kind: 'publish' }], [], 'true');
    assert.equal(enabled.result.status, 0);
    assert.deepEqual(enabled.calls, [['exec', 'changeset', 'publish']]);
});

test('prebuilt artifact plans follow the same scope gate', (t) => {
    const blocked = runRelease(t, [{ kind: 'publish', name: ledger }], ['--from-pack-dir=.']);
    assert.notEqual(blocked.result.status, 0);
    assert.match(blocked.result.stderr, /disabled during publisher handoff/);
    assert.deepEqual(blocked.calls, []);
    const permitted = runRelease(t, [{ kind: 'publish', name: '@synfutures/perpv3-ts' }], ['--from-pack-dir', '.']);
    assert.equal(permitted.result.status, 0);
    assert.deepEqual(permitted.calls, [['exec', 'changeset', 'publish', '--from-pack-dir', '.']]);
});

test('each package upload lifecycle enforces the handoff independently of the plan', () => {
    for (const name of ['viem-kit', 'viem-ledger']) {
        const manifest = require('../../packages/' + name + '/package.json');
        for (const [value, status] of [
            ['', 1],
            ['false', 1],
            ['true', 0],
        ]) {
            const result = spawnSync(manifest.scripts.prepublishOnly, {
                env: { PATH: process.env.PATH, VIEM_PUBLISH_ENABLED: value },
                shell: true,
                encoding: 'utf8',
            });
            assert.equal(result.status, status);
        }
    }
});
