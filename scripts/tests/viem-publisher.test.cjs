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

test('publisher preflight requires a secure registry before authenticating', async (t) => {
    const request = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected network request'));
    await assert.rejects(checkAccess({ ...credentials, NPM_REGISTRY_URL: 'http://example.invalid' }), /HTTPS/);
    await assert.rejects(checkAccess({ ...credentials, NODE_AUTH_TOKEN: '' }), /credentials/);
    assert.equal(request.mock.callCount(), 0);
});

test('publisher preflight checks both baselines and authenticated ACLs using only GET', async (t) => {
    let access = 'read-write';
    let status = 200;
    const urls = [];
    t.mock.method(globalThis, 'fetch', (url, options) => {
        urls.push(url.href);
        assert.equal(options.method || 'GET', 'GET');
        assert.equal(options.redirect, 'error');
        assert.equal(options.headers.authorization, 'Bearer fixture');
        const name = url.href.includes('viem-ledger') ? ledger : kit;
        if (url.href.endsWith('/-/whoami')) return Response.json({ username: 'publisher' });
        if (url.href.endsWith('/collaborators')) return Response.json({ publisher: access }, { status });
        return Response.json({
            name,
            versions: { '1.0.0': { name, version: '1.0.0', dist: { integrity: 'fixture' } } },
        });
    });
    await checkAccess(credentials);
    assert.deepEqual(urls, [
        registry + '-/whoami',
        ...[kit, ledger].flatMap((name) => {
            const key = name.replace('/', '%2f');
            return [registry + key, registry + '-/package/' + key + '/collaborators'];
        }),
    ]);
    access = 'read-only';
    await assert.rejects(checkAccess(credentials), /did not confirm package write access/);
    status = 404;
    await assert.rejects(checkAccess(credentials), /HTTP 404.*collaborator permissions/);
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
