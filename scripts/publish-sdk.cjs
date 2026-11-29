const { spawnSync } = require('node:child_process');
const { mkdtempSync, readFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const viemPackages = ['@derivation-tech/viem-kit', '@derivation-tech/viem-ledger'];

async function checkAccess(env) {
    if (!env.NPM_REGISTRY_URL || !env.NODE_AUTH_TOKEN) throw Error('Destination registry credentials are required');
    const registry = new URL(env.NPM_REGISTRY_URL);
    if (
        (registry.protocol !== 'https:' &&
            !(registry.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(registry.hostname))) ||
        registry.username ||
        registry.password ||
        registry.search ||
        registry.hash
    )
        throw Error('Expected an HTTPS registry URL or an isolated loopback registry');
    registry.pathname = registry.pathname.replace(/\/?$/, '/');

    async function metadata(path, label) {
        let response;
        try {
            response = await fetch(new URL(path, registry), {
                headers: { authorization: 'Bearer ' + env.NODE_AUTH_TOKEN, accept: 'application/json' },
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

    const { username } = await metadata('-/whoami', 'publisher identity');
    if (typeof username !== 'string' || !username) throw Error('Registry returned no authenticated identity');
    for (const name of viemPackages) {
        const key = name.replace('/', '%2f');
        const pkg = await metadata(key, name);
        const baseline = pkg.versions?.['1.0.0'];
        if (pkg.name !== name || baseline?.name !== name || baseline.version !== '1.0.0' || !baseline.dist?.integrity)
            throw Error('Released 1.0.0 metadata is missing for ' + name);
        console.log('Verified released baseline ' + name + '@1.0.0');
        const collaborators = await metadata('-/package/' + key + '/collaborators', name + ' collaborator permissions');
        if (!['write', 'read-write'].includes(collaborators[username]))
            throw Error('The registry did not confirm package write access for ' + name);
        console.log('Registry reports package write access for the authenticated identity on ' + name);
    }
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
