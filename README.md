# SynFutures TypeScript SDK

The workspace maintains [`@synfutures/perpv3-ts`](packages/perpv3-ts/README.md),
a TypeScript SDK for SynFutures V3 queries, simulations, calldata and contract parsers.

The four governance and airdrop packages expose standalone viem clients. Choose the
entry that matches your deployment in the [major-version migration guide](docs/governance-viem.md).

- `@synfutures/airdrop` reads and builds Merkle distributor claims.
- `@synfutures/oyster-governance` reads Oyster staking positions and builds vault calls.
- `@synfutures/oyster-governance-data-source` queries the governance subgraph.
- [`@synfutures/governance-sdk`](packages/governance-sdk/README.md) exposes the independent governance deployment and a configurable `/tge` entry.

Run `pnpm run verify:governance` for the package tests and `pnpm run test:governance-consumers`
to install and audit each packed package in a separate empty project.

The workspace also maintains [viem-kit](packages/viem-kit/README.md) and
[viem-ledger](packages/viem-ledger/README.md) under their existing
`@derivation-tech` names. Run `pnpm run verify:viem` to build both packages
and check their types, unit tests and packed consumers. Run the kit's local
chain tests with `pnpm -C packages/viem-kit run test:anvil`.

Ledger’s build stages the patched HID transport, native prebuilds and third-party
notices in `packages/viem-ledger/.publish`. Use `pnpm -C packages/viem-ledger pack`
to produce the release archive. The package tests exercise signing with a
scripted device and load the native transport without a connected Ledger.
The [original package development guide](https://github.com/SynFutures/ts-sdk/blob/a169a792aaa4654a381e1b834737fc5d2aa00442/docs/development.md)
is preserved at the source release commit.

## Development

Use Node.js 24 LTS (pinned in `.nvmrc`) and the pnpm version pinned in `package.json`.
Published PerpV3 runtime support starts at Node.js 22. Configure registry access for
`@synfutures` (development contract artifacts) and `@derivation-tech` (viem-kit).

```sh
nvm install
nvm use
pnpm install --frozen-lockfile
pnpm run build
NPM_CONFIG_USERCONFIG="$HOME/.npmrc" pnpm -C packages/perpv3-ts run verify
pnpm -C packages/perpv3-ts run test:devnet
```

`verify` covers static checks, unit tests, bundle generation and a packed
consumer. Devnet tests are separate and run on a local Anvil snapshot.
See [development and validation](packages/perpv3-ts/docs/development.md) for
individual commands, snapshot handling and test boundaries.

PerpV3 builds against the local viem-kit workspace package. Its packed dependency is pinned to the exact stable version, currently `1.0.0`.
The packed consumer uses `NPM_CONFIG_USERCONFIG` to find the scoped npm configuration.
Adjust the path above if your configuration lives elsewhere.

## Documentation

- [Package overview and quick start](packages/perpv3-ts/README.md)
- [Queries, HTTP and WebSocket data](packages/perpv3-ts/docs/data.md)
- [Simulation inputs and units](packages/perpv3-ts/docs/simulation.md)
- [Transactions and parsers](packages/perpv3-ts/docs/transactions.md)

## Changes and releases

Add a changeset with the native Changesets CLI, selecting the package and appropriate
bump explicitly:

```sh
pnpm changeset add --patch @synfutures/perpv3-ts --message 'Describe the change'
```

Use `--minor` or `--major` for larger changes. Inspect the generated changeset before
committing it; `pnpm run release:dry` reports the pending release plan without
applying versions. The workspace has no fixed-version package group.

`pnpm run release:version` applies changesets and refreshes only the lockfile, with
lifecycle scripts disabled. `pnpm run release` publishes packages. Versioning and
publishing are separate operations and require release authorization.
Changesets 3 and `changesets/action@v2` share these commands.

See the [viem package release cutover](docs/viem-release.md) for publishing ownership and verification.

The PerpV3 `prepublishOnly` check requires an exact stable viem-kit version in the
packed manifest and rejects a workspace override for that dependency.
