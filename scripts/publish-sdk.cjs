const { spawnSync } = require('node:child_process');
const { existsSync, readFileSync, readdirSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { trustedRegistry } = require('./configure-registry.cjs');
const workspace = resolve(__dirname, '..');

// SHA-512 of each immutable 1.0.0 tarball released by derivation-tech/ts-sdk.
const releasedIntegrity = {
    '@derivation-tech/viem-kit':
        'sha512-tncyZqVgGgrzInxm5bZNQtjq0F66zXXQgsqeit2xNMbcDX/Ti1dlBWuodM9bD3wZr/ryvKQbqvEqyRCGQvoiwA==',
    '@derivation-tech/viem-ledger':
        'sha512-mMN8jJvHcliEeIGGHzOK1lEMRjj3JOdveqfNy+APZJciTxBpVJrx3xuJKekHm34nGcO5YGW5yf6VEegLlIUWZg==',
};
const versionPattern =
    /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*)?(?:\+[\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*)?$/;
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

async function metadata(registry, path, label, token, allowMissing = false) {
    const headers = { accept: 'application/json' };
    if (token) headers.authorization = 'Bearer ' + token;
    let response;
    try {
        response = await fetch(new URL(path, registry), {
            method: 'GET',
            headers,
            credentials: 'omit',
            redirect: 'error',
            signal: AbortSignal.timeout(15_000),
        });
    } catch {
        throw Error('Registry request failed for ' + label);
    }
    if (allowMissing && response.status === 404) return undefined;
    if (!response.ok) throw Error('Registry returned HTTP ' + response.status + ' for ' + label);
    try {
        return await response.json();
    } catch {
        throw Error('Registry returned invalid metadata for ' + label);
    }
}

async function verifyBaselines(registry) {
    for (const [name, integrity] of Object.entries(releasedIntegrity)) {
        const pkg = await metadata(registry, name.replace('/', '%2f'), name);
        const baseline = pkg?.versions?.['1.0.0'];
        if (
            pkg?.name !== name ||
            baseline?.name !== name ||
            baseline.version !== '1.0.0' ||
            baseline.dist?.integrity !== integrity
        )
            throw Error('Released 1.0.0 identity or integrity did not match for ' + name);
        console.log('Anonymous registry metadata matches the original ' + name + '@1.0.0 tarball integrity');
    }
}

async function checkAccess(env) {
    const registry = trustedRegistry(env);
    await verifyBaselines(registry);
    const token = env.NODE_AUTH_TOKEN;
    if (!token) throw Error('Destination registry credential is required');
    const failures = [];
    let username;
    try {
        const identity = await metadata(registry, '-/whoami', 'publisher identity', token);
        if (typeof identity?.username !== 'string' || !identity.username.trim())
            throw Error('Registry returned no authenticated identity');
        username = identity.username;
        console.log('Registry authenticated the destination credential');
    } catch (error) {
        failures.push(error.message);
    }
    for (const dir of ['viem-kit', 'viem-ledger']) {
        const { name, version } = readJson(join(workspace, 'packages', dir, 'package.json'));
        if (name !== '@synfutures/' + dir || typeof version !== 'string' || !versionPattern.test(version))
            throw Error('Invalid release manifest for ' + dir);
        const key = name.replace('/', '%2f');
        try {
            const pkg = await metadata(registry, key, name, token, true);
            if (pkg === undefined) {
                console.log(name + '@' + version + ': package not visible (HTTP 404); creation permission unverified');
            } else {
                const latest = pkg?.['dist-tags']?.latest;
                const entry = pkg?.versions?.[version];
                if (
                    pkg?.name !== name ||
                    !pkg.versions ||
                    typeof pkg.versions !== 'object' ||
                    (latest !== undefined &&
                        (typeof latest !== 'string' || latest.length > 128 || !versionPattern.test(latest))) ||
                    (entry !== undefined && (entry?.name !== name || entry.version !== version))
                )
                    throw Error('Registry returned invalid package metadata for ' + name);
                console.log(
                    name +
                        ': latest ' +
                        (latest || '(unset)') +
                        '; checkout version ' +
                        version +
                        (entry ? ' is published' : ' is not published')
                );
            }
        } catch (error) {
            failures.push(error.message);
        }
        try {
            const acl = await metadata(
                registry,
                '-/package/' + key + '/collaborators',
                name + ' collaborator permissions',
                token
            );
            if (!username) throw Error('Cannot verify ' + name + ' permission without a confirmed identity');
            if (!acl || !Object.hasOwn(acl, username) || !['write', 'read-write'].includes(acl[username])) {
                throw Error('The registry did not confirm package write access for ' + name);
            }
            console.log('Registry reports package write access for the authenticated identity on ' + name);
        } catch (error) {
            failures.push(error.message);
        }
    }
    if (failures.length) throw Error(failures.join('\n'));
}

function checkManifest(manifest, registry) {
    if (typeof manifest.name !== 'string' || !manifest.name.startsWith('@synfutures/'))
        throw Error('Release package must use the @synfutures scope');
    for (const key of ['registry', '@synfutures:registry']) {
        const explicit = manifest.publishConfig?.[key];
        if (explicit !== undefined && trustedRegistry({ NPM_REGISTRY_URL: explicit }).href !== registry.href)
            throw Error('Unexpected publishConfig registry for ' + manifest.name);
    }
}

function checkDirectory(cwd, registry, env) {
    // Changesets runs pnpm from each package directory. Check pnpm's effective
    // mapping there so a workspace setting, local npmrc, or env override cannot
    // silently send a package to the default registry.
    for (const [tool, key] of [
        ['pnpm', '@synfutures:registry'],
        ['npm', 'strict-ssl'],
    ]) {
        const cmd = spawnSync(tool, ['config', 'get', key, '--json'], {
            cwd,
            env,
            encoding: 'utf8',
            timeout: 15_000,
        });
        if (cmd.status !== 0 || cmd.error) throw Error('Could not verify pnpm registry configuration');
        let value;
        try {
            value = JSON.parse(cmd.stdout || 'null');
        } catch {
            throw Error('Invalid pnpm registry configuration');
        }
        if (key === 'strict-ssl') {
            if (value === false || value === 'false') throw Error('pnpm must verify registry TLS certificates');
        } else if (!value || trustedRegistry({ NPM_REGISTRY_URL: value }).href !== registry.href) {
            throw Error('The @synfutures registry must match the trusted release registry');
        }
    }
}

function checkPublishRouting(env, root = workspace) {
    const registry = trustedRegistry(env);
    checkDirectory(root, registry, env);
    for (const dir of readdirSync(join(root, 'packages'), { withFileTypes: true })) {
        const cwd = join(root, 'packages', dir.name);
        if (!dir.isDirectory() || !existsSync(join(cwd, 'package.json'))) continue;
        const manifest = readJson(join(cwd, 'package.json'));
        if (manifest.private) continue;
        checkManifest(manifest, registry);
        checkDirectory(cwd, registry, env);
        if (manifest.publishConfig?.directory) {
            const stage = resolve(cwd, manifest.publishConfig.directory);
            if (existsSync(join(stage, 'package.json'))) {
                const packed = readJson(join(stage, 'package.json'));
                if (packed.name !== manifest.name || packed.version !== manifest.version)
                    throw Error('Unexpected staged release manifest');
                checkManifest(packed, registry);
                checkDirectory(stage, registry, env);
            }
        }
    }
    return registry;
}

async function publish(args, env) {
    const registry = trustedRegistry(env);
    await verifyBaselines(registry);
    checkPublishRouting(env);
    if (!env.NODE_AUTH_TOKEN) throw Error('Destination registry credential is required');
    if (args[0] === '--check-registry' && args.length === 1) return;
    // Check prebuilt manifests too: pnpm's tarball publication skips package hooks.
    const flags = args.filter((arg) => arg === '--from-pack-dir' || arg.startsWith('--from-pack-dir='));
    if (flags.length > 1) throw Error('Expected a single Changesets artifact directory');
    if (flags.length) {
        const dir =
            flags[0] === '--from-pack-dir'
                ? args[args.indexOf(flags[0]) + 1]
                : flags[0].slice('--from-pack-dir='.length);
        if (!dir) throw Error('Expected a Changesets artifact directory');
        const packed = readJson(join(dir, 'publish-plan.json'));
        if (packed.version !== 1 || !Array.isArray(packed.plan)) throw Error('Unexpected Changesets artifact plan');
        for (const item of packed.plan.flat()) {
            if (item.kind === 'tag-only') continue;
            const tar = spawnSync('tar', ['-xOf', resolve(dir, item.tarball.path), 'package/package.json'], {
                encoding: 'utf8',
            });
            if (tar.status !== 0) throw Error('Cannot inspect release tarball');
            const manifest = JSON.parse(tar.stdout);
            if (manifest.name !== item.name || manifest.version !== item.version)
                throw Error('Unexpected release artifact identity');
            checkManifest(manifest, registry);
        }
    }
    // Preserve the action's CHANGESETS_OUTPUT file, git tags and publish lifecycle.
    const result = spawnSync('pnpm', ['exec', 'changeset', 'publish', ...args], { stdio: 'inherit', env });
    if (result.error) throw result.error;
    if (result.status !== 0) throw Error('Changesets failed: ' + (result.signal || result.status));
}

if (require.main === module) {
    const args = process.argv.slice(2);
    Promise.resolve()
        .then(() =>
            args.length === 1 && args[0] === '--check-access' ? checkAccess(process.env) : publish(args, process.env)
        )
        .catch((error) => {
            console.error(error.message);
            process.exitCode = 1;
        });
}

module.exports = { checkAccess, checkPublishRouting };
