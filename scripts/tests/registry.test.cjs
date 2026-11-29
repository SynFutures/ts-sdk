const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { existsSync, mkdtempSync, readFileSync, rmSync, statSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { dirname, join, resolve } = require('node:path');
const { test } = require('node:test');

const script = resolve(__dirname, '../configure-registry.cjs');

function configure(t, registry) {
    const directory = mkdtempSync(join(tmpdir(), 'perpv3-registry-'));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const result = spawnSync(process.execPath, [script], {
        env: { RUNNER_TEMP: directory, NPM_REGISTRY_URL: registry, NODE_AUTH_TOKEN: 'fixture-token-never-written' },
        encoding: 'utf8',
        timeout: 10_000,
    });
    assert.ifError(result.error);
    return { result, file: join(directory, 'perpv3-registry.npmrc') };
}

for (const registry of ['https://registry.example.invalid', 'https://registry.example.invalid/repository/npm/']) {
    test(`registry config preserves both scopes and deferred authentication: ${registry}`, (t) => {
        const { result, file } = configure(t, registry);
        assert.equal(result.status, 0, result.stderr);
        const normalized = registry.endsWith('/') ? registry : `${registry}/`;
        const authPath = normalized.slice('https:'.length);
        assert.equal(
            readFileSync(file, 'utf8'),
            `@synfutures:registry=${normalized}\n@derivation-tech:registry=${normalized}\n${authPath}:_authToken=\${NODE_AUTH_TOKEN}\n`
        );
        assert.equal(statSync(file).mode & 0o777, 0o600);
        assert.equal(result.stdout, '');
        // Use the same step-local config as the frozen install; query only public test values.
        for (const client of ['pnpm', 'npm']) {
            for (const scope of ['@synfutures', '@derivation-tech']) {
                const config = spawnSync(client, ['config', 'get', scope + ':registry'], {
                    cwd: dirname(file),
                    env: {
                        PATH: process.env.PATH,
                        XDG_CONFIG_HOME: dirname(file),
                        PNPM_CONFIG_NPMRC_AUTH_FILE: file,
                        NPM_CONFIG_USERCONFIG: file,
                        NODE_AUTH_TOKEN: '',
                    },
                    encoding: 'utf8',
                    timeout: 10_000,
                });
                assert.ifError(config.error);
                assert.equal(config.status, 0, config.stderr);
                assert.equal(config.stdout.trim(), normalized, client + ' ' + scope + ' routing');
            }
        }
    });
}

for (const registry of [
    '',
    'invalid',
    'file:///tmp/registry',
    'http://registry.example.invalid',
    'https://registry.npmjs.org',
    'https://user:password@example.invalid',
    'https://example.invalid/?token=value',
    'https://example.invalid/#fragment',
]) {
    test(`registry config rejects invalid or credential-bearing input: ${registry}`, (t) => {
        const { result, file } = configure(t, registry);
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, /Expected a trusted HTTPS registry URL|A private registry is required/);
        assert.equal(existsSync(file), false);
    });
}

test('a clean consumer resolves PerpV3’s exact kit dependency from the candidate tarballs', async (t) => {
    const { writeFileSync, mkdirSync } = require('node:fs');
    const { installConsumer } = await import('../../packages/perpv3-ts/scripts/install-consumer.mjs');
    const dir = mkdtempSync(join(tmpdir(), 'perpv3-local-consumer-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const kit = '@synfutures/viem-kit';
    const perp = '@synfutures/perpv3-ts';
    const dependencies = {};
    for (const pkg of [
        { name: kit, version: '1.0.0' },
        { name: perp, version: '1.0.1', dependencies: { [kit]: '1.0.0' } },
    ]) {
        const dest = join(dir, pkg.name.split('/')[1]);
        mkdirSync(join(dest, 'package'), { recursive: true });
        writeFileSync(join(dest, 'package/package.json'), JSON.stringify(pkg));
        const archive = join(dest, 'candidate.tgz');
        const packed = spawnSync('tar', ['-czf', archive, 'package'], { cwd: dest });
        assert.equal(packed.status, 0);
        dependencies[pkg.name] = 'file:' + archive;
    }
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ private: true, dependencies }));
    await installConsumer(dir, {
        PATH: process.env.PATH,
        npm_config_offline: 'true',
        npm_config_cache: join(dir, 'cache'),
    });
    for (const name of [kit, perp])
        assert.equal(JSON.parse(readFileSync(join(dir, 'node_modules', name, 'package.json'))).name, name);
});
