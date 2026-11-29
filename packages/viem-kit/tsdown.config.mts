import { defineConfig } from 'tsdown';

export default defineConfig({
    entry: ['src/index.ts', 'src/abis/index.ts', 'src/contracts/index.ts', 'src/utils/index.ts', 'src/node/index.ts'],
    outDir: 'dist',
    format: ['cjs', 'esm'],
    target: 'es2022',
    platform: 'neutral',
    deps: { neverBundle: [/^node:/, /^viem(?:\/|$)/, '@derivation-tech/viem-ledger'] },
    // Bundled CJS declarations leak rolldown's namespace helper; per-module output avoids it.
    unbundle: true,
    dts: { sourcemap: false },
    clean: true,
    sourcemap: true,
    outputOptions(options, format, { cjsDts }) {
        options.sourcemapExcludeSources = true;
        if (format === 'cjs' && !cjsDts) {
            // Node 22's fallback CommonJS lexer misses getter re-exports when code generation is disabled.
            // List the names statically while retaining the generated getters and shared module instances.
            options.footer = (chunk) =>
                chunk.isEntry ? `0 && (module.exports = { ${chunk.exports.join(', ')} });` : '';
        }
    },
    outExtensions({ format }) {
        return { js: format === 'es' ? '.mjs' : '.cjs' };
    },
});
