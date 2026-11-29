const { cpSync, mkdirSync, rmSync, writeFileSync } = require('node:fs');
const { join, relative, resolve, sep } = require('node:path');

const packageDir = resolve(__dirname, '..');
const stage = join(packageDir, '.publish');
const modules = join(packageDir, 'node_modules');
const manifest = require('../package.json');

// pnpm follows bundleDependencies in the staged tree. The normal Node and bundler
// exports use compiled modules, while ethers and ens-normalize also ship CDN builds.
function includeDependency(file) {
    const path = relative(modules, file).split(sep).join('/');
    if (path.endsWith('.map') || path.endsWith('.tsbuildinfo')) return false;
    if (path.startsWith('ethers/dist/') && path.endsWith('.js')) return false;
    if (path.startsWith('ethers/src.ts/') && path.endsWith('.ts') && !path.endsWith('.d.ts')) return false;
    if (/(?:^|\/)@noble\/(?:curves|hashes)\/src\/.+\.ts$/.test(path) && !path.endsWith('.d.ts')) return false;
    if (path.startsWith('@adraffy/ens-normalize/dist/') && (path.endsWith('.min.js') || path.endsWith('/all.js')))
        return false;
    if (path === 'aes-js/aes-js-4.0.0-beta.4.tgz') return false;
    return true;
}

rmSync(stage, { recursive: true, force: true });
mkdirSync(stage);
// These two pnpm settings belong to the workspace package that creates this directory.
delete manifest.publishConfig.directory;
delete manifest.publishConfig.linkDirectory;
if (Object.keys(manifest.publishConfig).length === 0) delete manifest.publishConfig;
writeFileSync(join(stage, 'package.json'), JSON.stringify(manifest, null, 4) + '\n');
for (const file of manifest.files) {
    cpSync(join(packageDir, file), join(stage, file), { recursive: true });
}
cpSync(modules, join(stage, 'node_modules'), { recursive: true, filter: includeDependency, verbatimSymlinks: true });
