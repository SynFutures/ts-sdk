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

The foundational viem packages (`@synfutures/viem-kit` and `@synfutures/viem-ledger`) have been extracted to [`SynFutures/ts-core`](https://github.com/SynFutures/ts-core).

## Development

Use Node.js 24 LTS (pinned in `.nvmrc`) and the pnpm version pinned in `package.json`.
Published PerpV3 runtime support starts at Node.js 22. Configure the `@synfutures`
scope to use the team's HTTPS registry for development contract artifacts and released SDKs.

```sh
nvm install
nvm use
pnpm install --frozen-lockfile
pnpm run build
pnpm -C packages/perpv3-ts run verify
pnpm -C packages/perpv3-ts run test:devnet
```

`verify` covers static checks, unit tests, bundle generation and a packed
consumer. Devnet tests are separate and run on a local Anvil snapshot.
See [development and validation](packages/perpv3-ts/docs/development.md) for
individual commands, snapshot handling and test boundaries.

PerpV3 depends on an exact published version of `@synfutures/viem-kit` (currently `1.0.0`, maintained in [`SynFutures/ts-core`](https://github.com/SynFutures/ts-core)).
The packed consumer installs both the PerpV3 and kit tarballs into an empty project (or a candidate tarball via `VIEM_KIT_TARBALL`).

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

The PerpV3 `prepublishOnly` check requires an exact stable viem-kit version in the
packed manifest and rejects a workspace override for that dependency.
