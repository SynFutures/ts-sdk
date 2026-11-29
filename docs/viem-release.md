# Releasing the SynFutures viem packages

PerpV3 depends on an exact version of `@synfutures/viem-kit`. The kit's Node entry can load `@synfutures/viem-ledger` when that optional peer is installed. Consumers upgrading from the Derivation-tech packages should change the scope in their dependency declarations and imports, including subpaths such as `@synfutures/viem-kit/node`. Update direct kit imports and PerpV3 together so they resolve the same runtime classes.

A patch changeset for Kit alone also schedules a PerpV3 patch release and updates its exact Kit dependency.

## Planned release

| Package                   | Team registry latest on 2026-11-29 | Planned version |
| ------------------------- | ---------------------------------- | --------------- |
| `@synfutures/viem-kit`    | `0.0.3`                            | `1.0.0`         |
| `@synfutures/viem-ledger` | `0.0.4`                            | `1.0.0`         |
| `@synfutures/perpv3-ts`   | `1.0.0`                            | `1.0.1`         |

The two viem manifests already declare their planned `1.0.0` versions. The PerpV3 changeset increments its published version and its packed manifest pins `@synfutures/viem-kit@1.0.0`. The kit includes the early Node 22 named-export fix. The Ledger adapter supplies the WebSocket declarations needed by strict TypeScript consumers and bundles the patched native HID transport.

The former `@derivation-tech` packages have separate release histories. Their original `1.0.0` archives remain the reference for verifying the registry and the imported Ledger bundle.

## Registry verification

The destination's CI and release workflows use the same HTTPS registry from the Actions secret `TEAM_NPM_REGISTRY_URL`. The release workflow uses `NPM_TOKEN` for scoped access. Keep the endpoint and credential in Actions settings.

A repository maintainer can dispatch the CI workflow with `mode=registry-access` on the release branch under review or on `main`. The check verifies the two original archive hashes before using the credential, then checks the current SynFutures package metadata and collaborator permissions. A missing target version is expected before publication. If the registry does not expose collaborator permissions, ask its operator to confirm the destination credential's effective write grant for both packages. Successful authentication and package reads establish read access.

## Versioning and publishing

1. Review `pnpm run release:dry` for pending version bumps. The normal Changesets workflow opens the version PR. The two viem packages also appear in the publish plan when their manifest versions are absent from the registry.
2. Review the version PR and the packed artifacts. Run clean installs in separate projects for kit alone, kit with Ledger, and PerpV3. Check the optional adapter, the exact PerpV3 kit dependency, TypeScript declarations, and both CommonJS and ESM entry points.
3. When the release is approved, merge the version PR. The destination release workflow publishes the planned versions to the team registry. Verify the registry versions, dist-tags, archive SHA-512 values, and clean consumer installs from that registry before retiring the source repository.
