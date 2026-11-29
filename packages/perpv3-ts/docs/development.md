# Development and validation

Run workspace commands from the repository root. The dependency lockfile and
`package.json` scripts define the toolchain (Node.js 24 LTS from `.nvmrc`, pinned pnpm 12).
Run `nvm install && nvm use` before workspace commands; CI and release read the same Node version file.
Published SDK runtime support remains Node.js 22 or later. CI executes the packed ESM/CJS
consumer on Node 22 to check the lowest supported major version. Development and release
tools use Node 24. The workspace builds against the local `@derivation-tech/viem-kit`. Its explicit workspace version packs as the exact stable dependency `1.0.0`.

| Command                                                | Scope and effects                                               |
| ------------------------------------------------------ | --------------------------------------------------------------- |
| `pnpm run build`                                       | builds workspace packages in dependency order                   |
| `pnpm install --frozen-lockfile`                       | installs the locked workspace dependencies                      |
| `pnpm -C packages/perpv3-ts run build:check`           | checks production source types                                  |
| `pnpm -C packages/perpv3-ts run typecheck:build`       | checks the tsdown build configuration                           |
| `pnpm -C packages/perpv3-ts run typecheck:tests`       | checks all unit, devnet and live test source types              |
| `pnpm -C packages/perpv3-ts run typecheck:tools`       | checks devnet regeneration scripts without executing them       |
| `pnpm -C packages/perpv3-ts run typecheck:public`      | checks public ABI/type fixtures                                 |
| `pnpm -C packages/perpv3-ts run typecheck:examples`    | checks example source                                           |
| `pnpm -C packages/perpv3-ts run typecheck:docs`        | compiles TypeScript documentation examples                      |
| `pnpm -C packages/perpv3-ts run test:unit --runInBand` | runs unit tests, including local HTTP fixtures                  |
| `pnpm -C packages/perpv3-ts run build`                 | rewrites `dist` with ESM/CJS bundles and declarations           |
| `pnpm -C packages/perpv3-ts run verify:consumer`       | checks built tarball exports, types, runtime and browser bundle |
| `pnpm -C packages/perpv3-ts run verify`                | runs the static, unit, build and consumer checks above          |
| `pnpm -C packages/perpv3-ts run test:devnet`           | starts local Anvil and exercises the committed snapshot         |
| `pnpm -C packages/perpv3-ts run test`                  | runs unit and devnet suites                                     |

Workspace tasks run through pnpm scripts. tsdown builds the 11 public entries with
shared chunks and bundled declarations, preserving `.mjs`/`.cjs` and `.d.ts`/`.d.cts`
exports. Runtime dependencies remain external; sourcemaps omit embedded source contents. Oxlint uses the root `.oxlintrc.json` and its type-aware backend
to check unhandled and misused Promises in handwritten SDK
source and examples. Explicit `any` and unused variables are errors; only test and
typecheck fixtures allow deliberately unused values. Lint commands fail on warnings. CI runs workspace lint
and `format:check` before package verification. The workspace owns one pinned Prettier version;
`pnpm run format` formats maintained source, configuration and documentation. Generated ABIs,
fixed fixtures and devnet snapshots are excluded.

TypeScript 7.0.2 is pinned once in the workspace catalog. Source, examples, tools,
tests and documentation snippets use explicit source roots and ambient types.
Path mappings resolve relative to their config (or use absolute paths for generated
documentation checks); no compiler `baseUrl` or deprecation suppression is needed.
The bundled SDK uses `Bundler` resolution. Build-config checks use `--ignoreConfig` when passing a file to `tsc`.

Tests have three explicit scopes under `src/tests`:

- `unit/`: offline behavior and numerical fixtures; HTTP fixtures use loopback servers.
- `devnet/`: local Anvil integration against the committed deployment snapshot.
- `live/`: opt-in API/RPC checks, excluded from `test:unit`, `test` and CI verification.

Run live checks with `pnpm -C packages/perpv3-ts run test:live --runTestsByPath <test-path>`.
`live/observer.test.ts` requires `PERPV3_RPC_URL`, `PERPV3_CHAIN_ID` and
`PERPV3_INSTRUMENT`; `PERPV3_EXPIRY` defaults to perpetual and `PERPV3_OBSERVER`
can override the built-in deployment. `live/apiRpcParity.test.ts` requires a
non-empty `SIMULATE_PARITY_FIXTURE` matching the scenario types in
`src/tests/live/apiRpcParity/types.ts`, plus its RPC URL and a market API key in `SYNFUTURES_X_API_KEY` (or the scenario’s `apiKeyEnv`).
A selected live test fails on missing configuration or request errors. API/RPC parity pins RPC
reads to the API snapshot height and compares all quotation fields and independently simulated results, including funding
indices. A scenario block number must match that height; moving block tags are rejected.

Unit or devnet success does not establish parity with deployed APIs, production
configuration or hardware wallets. Keep dated run counts and logs in CI output
or release records rather than this guide.

## Local devnet

`devnet:check` verifies that the installed contract artifacts and preset match the
committed snapshot metadata. The harness uses pinned Anvil, assigns a separate loopback port to each run,
loads the local state and isolates tests with snapshot/revert. Workers receive
the started RPC through the run environment; they never fall back to a fixed port.
Teardown stops only the child process owned by that run.
Dated futures start from a timestamp derived from the snapshot's expiries.

Run `devnet:regen` only when intentionally refreshing contract artifacts or the
preset; it stages state, manifest and metadata before replacing the snapshot files.
Caught publication failures restore the prior files; abrupt process or machine failure during
the multi-file replacement is not crash-atomic. Use `devnet:regen -- --output-dir <directory>`
to inspect a separate snapshot without replacing the committed one. A stale-state failure should not be bypassed
by changing expected hashes. Dependency lifecycle scripts can be disabled when
platform binaries are already installed; inspect a missing Anvil binary before
approving its installation script.

## Demos

```sh
pnpm -C packages/perpv3-ts run demo --list
pnpm -C packages/perpv3-ts run demo --help
```

Execution requires explicit `--chain`, `--signer` and `--instrument`; there is no
retired-network or implicit account default. Demos can submit real transactions,
approve tokens and perform cleanup. Listing and help do not load signer settings
or execute a demo. Inspect the selected example and configuration before running
it. Numerical fixtures use synthetic addresses and network-independent names. They
preserve fixed regression inputs and expectations without selecting a live chain.

## Published package checks

`verify:consumer` checks the existing build through one `pnpm pack` tarball, with
lifecycle hooks disabled. It installs that tarball into an empty npm project and
resolves viem-kit from the configured `@derivation-tech` registry. Set
`NPM_CONFIG_USERCONFIG` to the path of the npmrc that maps the scope and grants read
access. If the file references `NODE_AUTH_TOKEN`, supply that environment variable
as well. Only the npm install subprocess receives the configuration and token.
The verifier runs strict `publint` and `attw --profile node16`, then
compiles and executes ESM/CJS consumers, checks all public entries and shared class/logger
identity, and bundles a browser consumer using a direct esbuild dependency.
TypeScript consumers must use exports-aware resolution (`Node16`, `NodeNext` or
`Bundler`); legacy `node10` resolution is not supported. The attw profile still checks
both CJS and ESM under Node16 resolution and bundler resolution.

Set `PERPV3_CONSUMER_NODE` to an absolute Node executable path to run the packed
consumer on another supported runtime. Package-check tools and TypeScript continue
to run on the development Node version.

## Release tooling

Create a changeset with
`pnpm changeset add --patch @synfutures/perpv3-ts --message 'Describe the change'`
from the workspace root. Choose `--minor` or `--major` when appropriate and review
the generated file before committing it.

Changesets 3 and `changesets/action@v2` share the root release commands:

- `pnpm run release:dry` reports the pending version plan without applying it.
- `pnpm run release:version` applies changesets and refreshes
  only the lockfile with lifecycle scripts disabled. It changes package versions,
  changelogs and the lockfile. With no pending changesets, Changesets exits with code 1
  and the command stops before refreshing the lockfile.
- `pnpm run release` publishes packages. Versioning and publishing require release authorization.

The workflow uses the v2 inputs `version-script`, `publish-script` and `github-token`.
Workflows use `scripts/configure-registry.cjs` to create a temporary npm
config preserving both private registry scopes (`@synfutures` and
`@derivation-tech`). pnpm reads it through `PNPM_CONFIG_NPMRC_AUTH_FILE`. Its token is
supplied through `NODE_AUTH_TOKEN` to workspace installation, publication and the dedicated packed-consumer check.
Within that check only the npm install subprocess receives credentials for a registry-backed kit.

Changesets 3 skips private-package versioning by default and defaults peer-dependent
bumps to patch. Describe incompatible public changes with an explicit changeset;
do not rely on a peer dependency update to select a breaking release.

Run `pnpm run test:release` to check native changeset creation, version plans,
changelogs, lockfile refresh, empty-release failure and the stable dependency
publication guard, plus registry URL validation and deferred token configuration.
The tests use disposable Git fixtures and installed tools, with registry dependencies
omitted and pnpm in offline mode. They do not apply
the checkout's pending changesets or publish packages. Both CI workflows run them.

The pnpm 12 workspace keeps overrides and dependency build permissions in
`pnpm-workspace.yaml`. Platform binaries are installed through optional dependencies;
package build hooks are explicitly disabled for Anvil, esbuild, unrs-resolver and
Parcel's watcher. Use `pnpm_config_*` for pnpm settings. The publish step also sets
`NPM_CONFIG_USERCONFIG` for tools that invoke npm. PerpV3's `prepublishOnly`
guard checks that the packed manifest declares an exact stable viem-kit version.
It rejects an effective pnpm override for viem-kit and conflicting optional or peer versions.

Installs are explicit. `verifyDepsBeforeRun: error` makes lint, tests and builds fail
when `node_modules` does not match the lockfile, instead of starting an installation
after CI has removed registry credentials. Run `pnpm install` again after changing
dependencies or catalog versions.

## Dependency updates

Review major upgrades against these current compatibility constraints:

- Jest uses SWC for transformation. The separate TypeScript checks validate source, tests, tools and consumers.
- Development stays on Node 24 LTS. Published SDK compatibility and `@types/node`
  stay on Node 22; a newer development runtime must not silently expand the SDK's APIs.
- To upgrade viem-kit, update the stable workspace dependency in the PerpV3 manifest, refresh
  the lockfile, and run the packed-consumer checks on Node 22 and 24.

Use small commits for configuration migration, dependency updates and mechanical
formatting. Validate the affected tools, then the package's full verification gate;
Anvil upgrades also require regenerating and testing the local snapshot.
