const { spawnSync } = require('node:child_process');
const { existsSync, readFileSync, readdirSync, realpathSync, statSync } = require('node:fs');
const { isAbsolute, join, relative, resolve, sep } = require('node:path');
const { trustedRegistry } = require('./configure-registry.cjs');
const workspace = resolve(__dirname, '..');

const allowedPackages = new Set([
    '@synfutures/perpv3-ts',
    '@synfutures/airdrop',
    '@synfutures/governance-sdk',
    '@synfutures/oyster-governance',
    '@synfutures/oyster-governance-data-source',
]);
const managedDirs = ['perpv3-ts', 'airdrop', 'governance-sdk', 'oyster-governance', 'oyster-governance-data-source'];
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
    const missingStatuses = allowMissing === true ? [404] : Array.isArray(allowMissing) ? allowMissing : [];
    if (missingStatuses.includes(response.status)) return undefined;
    if (!response.ok) throw Error('Registry returned HTTP ' + response.status + ' for ' + label);
    try {
        return await response.json();
    } catch {
        throw Error('Registry returned invalid metadata for ' + label);
    }
}

async function checkAccess(env) {
    const registry = trustedRegistry(env);
    const token = env.NODE_AUTH_TOKEN;
    if (!token) throw Error('Destination registry credential is required');
    const failures = [];
    const isGitHubPackages = registry.hostname.replace(/\.$/, '').toLowerCase() === 'npm.pkg.github.com';
    let username;
    try {
        const identity = await metadata(
            registry,
            '-/whoami',
            'publisher identity',
            token,
            isGitHubPackages ? [401, 404] : false
        );
        if (identity === undefined) {
            console.log(
                'GitHub Packages did not return a /-/whoami identity for the token; verifying authenticated metadata'
            );
        } else {
            if (typeof identity?.username !== 'string' || !identity.username.trim())
                throw Error('Registry returned no authenticated identity');
            username = identity.username;
            console.log('Registry authenticated the destination credential');
        }
    } catch (error) {
        failures.push(error.message);
    }
    const supportsCollaborators = !isGitHubPackages;
    for (const dir of managedDirs) {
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
        if (!supportsCollaborators) {
            console.log(name + ': collaborator permissions endpoint not exposed by GitHub Packages');
            continue;
        }
        try {
            const acl = await metadata(
                registry,
                '-/package/' + key + '/collaborators',
                name + ' collaborator permissions',
                token,
                [404, 405, 501]
            );
            if (acl === undefined) {
                console.log(name + ': collaborator permissions endpoint not exposed by registry');
            } else {
                if (!username) throw Error('Cannot verify ' + name + ' permission without a confirmed identity');
                if (!acl || !Object.hasOwn(acl, username) || !['write', 'read-write'].includes(acl[username])) {
                    throw Error('The registry did not confirm package write access for ' + name);
                }
                console.log('Registry reports package write access for the authenticated identity on ' + name);
            }
        } catch (error) {
            failures.push(error.message);
        }
    }
    if (failures.length) throw Error(failures.join('\n'));
}

function checkManifest(manifest, registry) {
    if (typeof manifest.name !== 'string' || !allowedPackages.has(manifest.name))
        throw Error('Release package must be allowlisted for SynFutures/ts-sdk: ' + String(manifest.name));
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
        ['pnpm', 'strict-ssl'],
        ['npm', 'strict-ssl'],
    ]) {
        const cmd = spawnSync(tool, ['config', 'get', key, '--json'], {
            cwd,
            env,
            encoding: 'utf8',
            timeout: 15_000,
        });
        if (cmd.status !== 0 || cmd.error) throw Error('Could not verify ' + tool + ' registry configuration');
        let value;
        try {
            value = JSON.parse(cmd.stdout || 'null');
        } catch {
            throw Error('Invalid ' + tool + ' registry configuration');
        }
        if (key === 'strict-ssl') {
            // pnpm 12 returns null for the default; npm reports true.
            if (value !== true && value !== 'true' && !(tool === 'pnpm' && value === null))
                throw Error(tool + ' must verify registry TLS certificates');
        } else if (!value || trustedRegistry({ NPM_REGISTRY_URL: value }).href !== registry.href) {
            throw Error('The @synfutures registry must match the trusted release registry');
        }
    }
}

function checkPublishRouting(env, root = workspace) {
    const registry = trustedRegistry(env);
    if ([env.PNPM_CONFIG_STRICT_SSL, env.pnpm_config_strict_ssl].some((value) => value?.toLowerCase() === 'false'))
        throw Error('pnpm must verify registry TLS certificates');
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

function artifactDirectory(args) {
    const flag = '--from-pack-dir';
    const options = args.filter((arg) => arg === flag || arg.startsWith(flag + '='));
    if (options.length === 0) return;
    if (options.length !== 1) throw Error('Expected a single Changesets artifact directory');
    const option = options[0];
    const dir = option === flag ? args[args.indexOf(option) + 1] : option.slice(flag.length + 1);
    if (!dir || (option === flag && dir.startsWith('-'))) throw Error('Expected a Changesets artifact directory');
    return realpathSync(dir);
}

// Changesets writes paths relative to the selected pack directory. Check both
// the declared path and the path after following any in-tree symlinks.
function artifactFile(directory, path) {
    if (typeof path !== 'string' || !path || isAbsolute(path)) throw Error('Expected a relative artifact file path');
    const inside = (file) => {
        const local = relative(directory, file);
        return local !== '' && local !== '..' && !local.startsWith('..' + sep) && !isAbsolute(local);
    };
    const declared = resolve(directory, path);
    if (!inside(declared)) throw Error('Artifact file is outside the selected directory');
    const actual = realpathSync(declared);
    if (!inside(actual) || !statSync(actual).isFile())
        throw Error('Expected an artifact file inside the selected directory');
    return actual;
}

function checkPackedPlan(directory, registry) {
    const packed = readJson(artifactFile(directory, 'publish-plan.json'));
    if (packed?.version !== 1 || !Array.isArray(packed.plan) || !packed.plan.every(Array.isArray))
        throw Error('Unexpected Changesets artifact plan');
    for (const item of packed.plan.flat()) {
        if (
            typeof item?.name !== 'string' ||
            !/^@synfutures\/[a-z0-9][a-z0-9._-]*$/.test(item.name) ||
            typeof item.version !== 'string' ||
            !versionPattern.test(item.version)
        )
            throw Error('Unexpected release artifact identity');
        // Tag-only releases have a package name and version but no tarball.
        if (item.kind === 'tag-only') continue;
        if (item.kind !== 'publish') throw Error('Unexpected Changesets release entry');
        if (!allowedPackages.has(item.name)) throw Error('Unexpected release artifact identity');
        const archive = artifactFile(directory, item.tarball?.path);
        const tar = spawnSync('tar', ['-xOf', archive, 'package/package.json'], { encoding: 'utf8' });
        if (tar.status !== 0) throw Error('Cannot inspect release tarball');
        const manifest = JSON.parse(tar.stdout);
        if (manifest.name !== item.name || manifest.version !== item.version)
            throw Error('Unexpected release artifact identity');
        checkManifest(manifest, registry);
    }
}

async function publish(args, env) {
    const registry = trustedRegistry(env);
    const directory = artifactDirectory(args);
    if (directory) checkPackedPlan(directory, registry);
    checkPublishRouting(env);
    if (!env.NODE_AUTH_TOKEN) throw Error('Destination registry credential is required');
    if (args[0] === '--check-registry' && args.length === 1) return;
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

module.exports = { allowedPackages, artifactDirectory, checkAccess, checkPackedPlan, checkPublishRouting, managedDirs };
