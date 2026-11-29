# Viem package publisher handoff

Both packages keep their registry names, `@derivation-tech/viem-kit` and `@derivation-tech/viem-ledger`. Their source publisher in `derivation-tech/ts-sdk` released version 1.0.0. Importing that source requires no release or new dist-tag.

## Before enabling the destination

1. Set the dedicated Actions secret `VIEM_REGISTRY_CHECK_URL` to the registry operator's verified HTTPS origin. A repository maintainer can start a fresh CI dispatch on the reviewed branch with `mode=registry-access`. The check first reads both 1.0.0 records anonymously and compares their SHA-512 integrities with the released archives. It then uses the destination Actions credential to identify its account and read collaborator permissions for each package. The check sends only GET requests and rejects redirects.
2. Use a trusted HTTPS endpoint supplied by the registry operator. Record confirmation that the **destination token itself** can publish both packages. A read-only token can still identify an account that has write permission. If the registry lacks the collaborator API, an administrator can confirm the principal, effective token permissions, and both package ACLs, or verify the same permissions with an authorized staging publish. A local registry rehearsal verifies packaging and upload size.
3. Before switching publishers, disable the source release workflow and wait for every queued or running source release to finish. Recheck both published versions and record the workflow and registry evidence in the handoff. Keep the source available for rollback.
4. Set the destination repository variable `VIEM_PUBLISH_ENABLED` to `true` only after these checks. An unset or different value keeps both packages frozen. Ordinary Changesets releases can continue when their publish plan contains only existing SynFutures packages. A plan containing a pending viem upload stops before it can publish any part of a coordinated release.

## First destination release

The existing 1.0.0 releases are immutable. Both viem package manifests stay at 1.0.0 in the import. The release plan includes a viem-kit patch for named ESM exports on earlier Node.js 22 versions when string code generation is disabled, and a viem-ledger patch for missing WebSocket declarations in strict TypeScript consumers. Changesets also plans a PerpV3 patch to update its exact viem-kit dependency. Run `pnpm run release:dry` to review all three versions before release. Merge the generated version PR when the fix is authorized for a real release. The existing release workflow builds and verifies the workspace, then runs Changesets with the private registry configuration for both scopes. Check the uploaded versions, dist-tags, and clean consumer installs using registry tarballs, including the Ledger bundle and an installation without the optional Ledger peer. Record the destination workflow run and package integrities before archiving the source.

The optional destination `SLACK_WEBHOOK_URL` and `SLACK_MESSAGE_SUFFIX` configure post-release notification. Changesets supplies the packages actually published. Keep webhook credentials outside package manifests and source control.

For rollback, disable destination viem publication and drain its release jobs before re-enabling the source publisher. Reconcile versions and changelogs with the registry first.
