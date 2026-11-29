const { spawnSync } = require('node:child_process');
const { mkdtempSync, readFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

// SHA-512 of each immutable 1.0.0 tarball released by derivation-tech/ts-sdk.
const releasedIntegrity = {
    '@derivation-tech/viem-kit':
        'sha512-tncyZqVgGgrzInxm5bZNQtjq0F66zXXQgsqeit2xNMbcDX/Ti1dlBWuodM9bD3wZr/ryvKQbqvEqyRCGQvoiwA==',
    '@derivation-tech/viem-ledger':
        'sha512-mMN8jJvHcliEeIGGHzOK1lEMRjj3JOdveqfNy+APZJciTxBpVJrx3xuJKekHm34nGcO5YGW5yf6VEegLlIUWZg==',
};
const viemPackages = Object.keys(releasedIntegrity);

async function checkAccess(env) {
    const registry = URL.parse(env.NPM_REGISTRY_URL);
    if (
        !registry ||
        registry.protocol !== 'https:' ||
        registry.username ||
        registry.password ||
        registry.search ||
        registry.hash
    )
        throw Error('Expected a trusted HTTPS registry URL without embedded credentials, query or fragment');
    if (env.NODE_TLS_REJECT_UNAUTHORIZED === '0') throw Error('Registry check requires TLS certificate verification');
    registry.pathname = registry.pathname.replace(/\/?$/, '/');

    async function metadata(path, label, token) {
        const headers = { accept: 'application/json' };
        if (token) headers.authorization = 'Bearer ' + token;
        let response;
        try {
            // All paths are fixed by this script. Registry-supplied URLs are never requested.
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
        if (!response.ok) throw Error('Registry returned HTTP ' + response.status + ' for ' + label);
        try {
            return await response.json();
        } catch {
            throw Error('Registry returned invalid metadata for ' + label);
        }
    }

    for (const name of viemPackages) {
        const pkg = await metadata(name.replace('/', '%2f'), name);
        const baseline = pkg?.versions?.['1.0.0'];
        if (
            pkg?.name !== name ||
            baseline?.name !== name ||
            baseline.version !== '1.0.0' ||
            baseline.dist?.integrity !== releasedIntegrity[name]
        ) {
            throw Error('Released 1.0.0 identity or integrity did not match for ' + name);
        }
        console.log('Anonymous registry metadata matches the original ' + name + '@1.0.0 tarball integrity');
    }

    const token = env.NODE_AUTH_TOKEN;
    if (!token) throw Error('Destination registry credential is required');
    const failures = [];
    let username;
    try {
        const identity = await metadata('-/whoami', 'publisher identity', token);
        if (typeof identity?.username !== 'string' || !identity.username.trim())
            throw Error('Registry returned no authenticated identity');
        username = identity.username;
        console.log('Registry authenticated the destination credential');
    } catch (error) {
        failures.push(error.message);
    }
    for (const name of viemPackages) {
        try {
            const acl = await metadata(
                '-/package/' + name.replace('/', '%2f') + '/collaborators',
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

function changeset(args) {
    const result = spawnSync('pnpm', ['exec', 'changeset', ...args], { stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) throw Error('Changesets failed: ' + (result.signal || result.status));
}

function publish(args) {
    if (process.env.VIEM_PUBLISH_ENABLED !== 'true') {
        const directory = mkdtempSync(join(tmpdir(), 'sdk-release-plan-'));
        try {
            const artifactOptions = args.filter(
                (arg) => arg === '--from-pack-dir' || arg.startsWith('--from-pack-dir=')
            );
            if (artifactOptions.length > 1) throw Error('Expected a single Changesets artifact directory');
            const artifactIndex = args.indexOf(artifactOptions[0]);
            let file;
            if (artifactIndex !== -1) {
                const option = args[artifactIndex];
                const artifacts =
                    option === '--from-pack-dir' ? args[artifactIndex + 1] : option.slice('--from-pack-dir='.length);
                if (!artifacts) throw Error('Expected a Changesets artifact directory');
                file = join(artifacts, 'publish-plan.json');
            } else {
                file = join(directory, 'publish-plan.json');
                changeset(['publish-plan', '--output', file]);
            }
            const { version, plan } = JSON.parse(readFileSync(file, 'utf8'));
            if (version !== 1 || !Array.isArray(plan)) throw Error('Unrecognized Changesets publish plan');
            for (const release of plan.flat()) {
                if (!release || !['publish', 'tag-only'].includes(release.kind) || typeof release.name !== 'string')
                    throw Error('Unrecognized Changesets publish plan entry');
                if (release.kind === 'publish' && viemPackages.includes(release.name))
                    throw Error('Viem publication is disabled during publisher handoff: ' + release.name);
            }
        } finally {
            rmSync(directory, { recursive: true, force: true });
        }
    }
    // Preserve the action's CHANGESETS_OUTPUT file, git tags and publish lifecycle.
    changeset(['publish', ...args]);
}

if (require.main === module) {
    const args = process.argv.slice(2);
    Promise.resolve()
        .then(() => (args.length === 1 && args[0] === '--check-access' ? checkAccess(process.env) : publish(args)))
        .catch((error) => {
            console.error(error.message);
            process.exitCode = 1;
        });
}

module.exports = { checkAccess };
