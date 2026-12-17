import { installConsumer } from './install-consumer.mjs';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import { log } from 'node:console';

const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));
const consumerNode = process.env.PERPV3_CONSUMER_NODE || process.execPath;
const temporary = mkdtempSync(join(tmpdir(), 'perpv3-consumer-'));
const consumer = join(temporary, 'consumer');
const env = {
    PATH: process.env.PATH,
    TMPDIR: temporary,
    pnpm_config_userconfig: '/dev/null',
    PNPM_CONFIG_NPMRC_AUTH_FILE: '/dev/null',
    pnpm_config_ignore_scripts: 'true',
};
function run(command, args, cwd = consumer) {
    return execFileSync(command, args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}
try {
    mkdirSync(consumer);
    // Pack the candidate PerpV3 build and pair it with the exact installed (or explicitly supplied) viem-kit archive.
    const kit = '@synfutures/viem-kit';
    const archivePath = join(temporary, 'perpv3.tgz');
    let kitArchive = join(temporary, 'viem-kit.tgz');
    run('pnpm', ['pack', '--out', archivePath], packageDir);
    if (process.env.VIEM_KIT_TARBALL) {
        kitArchive = resolve(process.env.VIEM_KIT_TARBALL);
        assert(existsSync(kitArchive), `VIEM_KIT_TARBALL not found: ${kitArchive}`);
    } else {
        let dir = dirname(createRequire(join(packageDir, 'package.json')).resolve(kit));
        while (dir !== dirname(dir)) {
            const pkgPath = join(dir, 'package.json');
            if (existsSync(pkgPath) && JSON.parse(readFileSync(pkgPath, 'utf8')).name === kit) break;
            dir = dirname(dir);
        }
        assert.equal(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).name, kit);
        run('pnpm', ['pack', '--out', kitArchive], dir);
    }
    log(run('pnpm', ['exec', 'publint', archivePath, '--strict'], packageDir).trim());
    // The SDK uses exports-aware resolution (Node16/NodeNext/Bundler), not legacy node10.
    log(run('pnpm', ['exec', 'attw', archivePath, '--profile', 'node16'], packageDir).trim());
    const fixture = {
        private: true,
        type: 'module',
        dependencies: { [manifest.name]: `file:${archivePath}`, [kit]: `file:${kitArchive}` },
        devDependencies: { '@types/node': manifest.devDependencies['@types/node'] },
    };
    writeFileSync(join(consumer, 'package.json'), JSON.stringify(fixture));
    await installConsumer(consumer, env);
    const installed = join(consumer, 'node_modules', manifest.name);
    const packed = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'));
    assert(!Object.values(packed.dependencies).includes('catalog:'), 'Unresolved catalog dependency');
    const installedKit = JSON.parse(readFileSync(join(consumer, 'node_modules', kit, 'package.json'), 'utf8'));
    assert.equal(
        packed.dependencies[kit],
        installedKit.version,
        'Packed viem-kit pin must match the candidate tarball'
    );
    const fromPerp = createRequire(join(installed, 'package.json'));
    const fromApp = createRequire(join(consumer, 'package.json'));
    assert.equal(fromPerp.resolve(kit), fromApp.resolve(kit), 'PerpV3 and its consumer must use the same viem-kit');
    cpSync(join(packageDir, 'typecheck/consumer.ts'), join(consumer, 'index.mts'));
    cpSync(join(packageDir, 'typecheck/consumer.ts'), join(consumer, 'index.cts'));
    writeFileSync(
        join(consumer, 'tsconfig.json'),
        JSON.stringify({
            compilerOptions: {
                target: 'ES2022',
                module: 'NodeNext',
                moduleResolution: 'NodeNext',
                strict: true,
                skipLibCheck: true,
                outDir: 'dist',
            },
            include: ['index.mts', 'index.cts'],
        })
    );
    run('pnpm', ['exec', 'tsc', '-p', join(consumer, 'tsconfig.json')], packageDir);
    run(consumerNode, ['--disallow-code-generation-from-strings', 'dist/index.mjs']);
    run(consumerNode, ['--disallow-code-generation-from-strings', 'dist/index.cjs']);
    cpSync(join(packageDir, 'typecheck/mixed-consumer.mjs'), join(consumer, 'mixed-consumer.mjs'));
    run(consumerNode, ['--disallow-code-generation-from-strings', 'mixed-consumer.mjs']);
    const entries = Object.keys(packed.exports).filter((key) => key !== './package.json');
    const importAll = entries
        .map(
            (entry, i) => `import * as e${i} from '${manifest.name}${entry === '.' ? '' : entry.slice(1)}'; void e${i};`
        )
        .join('\n');
    writeFileSync(join(consumer, 'entries.mjs'), importAll);
    writeFileSync(
        join(consumer, 'entries.cjs'),
        entries.map((entry) => `require('${manifest.name}${entry === '.' ? '' : entry.slice(1)}');`).join('\n')
    );
    run(consumerNode, ['--disallow-code-generation-from-strings', 'entries.mjs']);
    run(consumerNode, ['--disallow-code-generation-from-strings', 'entries.cjs']);
    const browser = join(temporary, 'browser.cjs');
    const bundle = await build({
        entryPoints: [join(consumer, 'dist/index.mjs')],
        outfile: browser,
        platform: 'browser',
        format: 'iife',
        bundle: true,
        metafile: true,
        logLevel: 'silent',
    });
    assert(
        !Object.keys(bundle.metafile.inputs).some(
            (name) => name.includes('viem-ledger') || name.includes('/viem-kit/dist/node/')
        ),
        'Node tooling entered browser bundle'
    );
    run(consumerNode, ['--disallow-code-generation-from-strings', browser]);

    const {
        outputFiles: [gateBundle],
    } = await build({
        stdin: {
            contents: `import { CURRENT_GATE_ABI } from '${manifest.name}/abis'; console.log(CURRENT_GATE_ABI.length);`,
            resolveDir: consumer,
        },
        platform: 'browser',
        format: 'esm',
        bundle: true,
        minify: true,
        write: false,
    });
    const gateBundleBytes = gateBundle.contents.length;
    assert(gateBundleBytes < 15_000, `Gate-only browser bundle is ${gateBundleBytes} bytes (expected < 15,000)`);
    assert.doesNotMatch(gateBundle.text, /TradeStabilityFeeLimit|UpdateFundingIndex/);
    log(`Packed Gate-only browser bundle: ${gateBundleBytes} bytes`);

    log(
        `Packed consumer passed on Node ${run(consumerNode, ['-p', 'process.versions.node']).trim()}: ${entries.length} ESM/CJS entries, NodeNext types, shared entry identity, calldata/parser runtime, browser bundle, clean npm install`
    );
} catch (error) {
    if (error.stdout) log(error.stdout.toString());
    if (error.stderr) log(error.stderr.toString());
    throw error;
} finally {
    rmSync(temporary, { recursive: true, force: true });
}
