const { writeFileSync } = require('node:fs');
const { join } = require('node:path');

function trustedRegistry(env) {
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
    if (
        ['registry.npmjs.org', 'registry.npmjs.com', 'registry.yarnpkg.com'].includes(
            registry.hostname.replace(/\.$/, '')
        )
    )
        throw Error('A private registry is required for SDK releases');
    if (env.NODE_TLS_REJECT_UNAUTHORIZED === '0') throw Error('Registry check requires TLS certificate verification');
    registry.pathname = registry.pathname.replace(/\/?$/, '/');
    return registry;
}

if (require.main === module) {
    const registry = trustedRegistry(process.env);
    if (!process.env.RUNNER_TEMP) throw new Error('RUNNER_TEMP must be set');
    // Never put a live token in this file. The token is resolved only in authenticated steps.
    const content = `@synfutures:registry=${registry.href}\n@derivation-tech:registry=${registry.href}\n//${registry.host}${registry.pathname}:_authToken=\${NODE_AUTH_TOKEN}\n`;
    writeFileSync(join(process.env.RUNNER_TEMP, 'perpv3-registry.npmrc'), content, { mode: 0o600 });
}

module.exports = { trustedRegistry };
