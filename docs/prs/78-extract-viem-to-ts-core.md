# PR #78 — Extract `@synfutures/viem-kit` and `@synfutures/viem-ledger` to `SynFutures/ts-core`

- Repository: `SynFutures/ts-sdk`
- PR URL: [PR #78](https://github.com/SynFutures/ts-sdk/pull/78)
- Tracking Issue: [Issue #77](https://github.com/SynFutures/ts-sdk/issues/77)
- Companion Repo: [SynFutures/ts-core](https://github.com/SynFutures/ts-core) (`private`, bootstrap commit `132c86f`)
- Branch: `chore/extract-viem-to-ts-core`
- Base: `main` (`2f4f5c995d2be87020dd5dd8a7a6edb90fe62334`)
- Examined on: `2026-12-17` (`Asia/Singapore`)

## Summary & Target DAG

Extracting `@synfutures/viem-kit` (`1.0.0`) and `@synfutures/viem-ledger` (`1.0.2`) into `SynFutures/ts-core` breaks the cross-repository cycle (`SynFutures/ts-sdk` ↔ `SynFutures/v3-contracts`) while keeping existing `@synfutures/*` package names and GitHub Packages histories so downstream consumers require zero import or scope renames.

```mermaid
%%{init: {"htmlLabels": false, "flowchart": {"htmlLabels": false, "nodeSpacing": 20, "rankSpacing": 32}}}%%
flowchart LR
    classDef ext fill:#f1f5f9,stroke:#64748b,color:#0f172a,stroke-width:1.5px,font-size:11px
    classDef base fill:#dcfce7,stroke:#16a34a,color:#0f172a,stroke-width:1.5px,font-size:11px
    classDef proto fill:#dbeafe,stroke:#2563eb,color:#0f172a,stroke-width:1.5px,font-size:11px
    classDef sdk fill:#fef3c7,stroke:#d97706,color:#0f172a,stroke-width:1.5px,font-size:11px

    L0["External Base\nviem + Ledger SDKs"]:::ext
    L1["SynFutures/ts-core\nviem-kit + viem-ledger"]:::base
    L2["Contracts & Spot\nv3 / anchored / spot"]:::proto
    L3["SynFutures/ts-sdk\nperpv3-ts + gov SDKs"]:::sdk

    L0 -->|"peer / runtime"| L1
    L1 -->|"runtime / deploy"| L2
    L2 -->|"v3-contracts dev"| L3
    L1 -->|"pinned 1.0.0"| L3

    linkStyle default font-size:11px
```

## Implemented Changes

`packages/perpv3-ts/package.json` switches from workspace linkage to the exact published GitHub Packages release:

```diff
--- a/packages/perpv3-ts/package.json
+++ b/packages/perpv3-ts/package.json
@@ -227,7 +227,7 @@
     ],
     "dependencies": {
-        "@synfutures/viem-kit": "workspace:1.0.0",
+        "@synfutures/viem-kit": "1.0.0",
         "viem": "catalog:"
     },
```

`pnpm-workspace.yaml` removes `patches/ledger-node-hid-1.0.1.patch` and Ledger-only overrides, keeps `nodeLinker: hoisted` / `hoistingLimits: workspaces` for PerpV3 devnet, and adds `packageExtensions` to restore `optional: true` on `@synfutures/viem-ledger` (compensating for GitHub Packages stripping `peerDependenciesMeta`):

```diff
--- a/pnpm-workspace.yaml
+++ b/pnpm-workspace.yaml
@@ -35,3 +35,9 @@ minimumReleaseAgeExclude:
     - '@synfutures/*'
+
+# GitHub Packages strips peerDependenciesMeta from npm packuments; keep viem-ledger optional.
+packageExtensions:
+    '@synfutures/viem-kit':
+        peerDependenciesMeta:
+            '@synfutures/viem-ledger':
+                optional: true
```

`scripts/publish-sdk.cjs` and `.github/workflows/release.yml` enforce an explicit 5-package allowlist (`perpv3-ts`, `airdrop`, `governance-sdk`, `oyster-governance`, `oyster-governance-data-source`), keep `release:version` offline (`--offline`) so `GITHUB_TOKEN` never needs cross-repo registry reads during version PRs, and verify the built consumer artifact inside `release` before `changesets/action`.

## Discussion & Verification Record

- **2026-12-17 11:32–12:00 SGT:** Evaluated repository cycle (`ts-sdk` ↔ `v3-contracts`) and cross-org consumers with `gpt-6.3-astra` (`xhigh`). User selected private `SynFutures/ts-core` keeping `@synfutures/viem-kit` & `@synfutures/viem-ledger` (zero consumer renames).
- **2026-12-17 12:01–12:12 SGT:** Bootstrapped [SynFutures/ts-core](https://github.com/SynFutures/ts-core) (`132c86f`, `100%` CI GREEN across 6 jobs + Security Scan, zero private product creds, release gated until GitHub Packages relinking). Opened [Issue #77](https://github.com/SynFutures/ts-sdk/issues/77) and Draft [PR #78](https://github.com/SynFutures/ts-sdk/pull/78) (`b389ee3`, `100%` CI GREEN).
- **2026-12-17 12:13–12:25 SGT:** Tier-1 `grok-4.7-high-fast` returned `0 must-fix`. Parallel Tier-2 (`gpt-6.3-astra` `xhigh` + `Gemini 4 Carbon High`) returned `0 P0 / 0 P1` and two actionable `[P2]` findings (`release.yml` built-artifact verification before publish, `release:version` `--offline` lockfile refresh) plus `[P3]` cleanups (stale `packages/perpv3-ts/docs/development.md` prose, `verify-consumer.mjs` auth env hygiene & `VIEM_KIT_TARBALL` guard). All addressed in the follow-up commit.

## Post-Merge Handoff (GitHub Packages Relinking)

1. Confirm existing reader access on `@synfutures/viem-kit` and `@synfutures/viem-ledger` across `SynFutures`, `AnchoredLabs`, `MondayTrade`, and `wildoyster`.
2. Grant `SynFutures/ts-core` Actions write access, unlink `SynFutures/ts-sdk`, and link `SynFutures/ts-core` on both packages (never delete packages).
3. Dispatch `ci.yml` (`mode=registry-access`) in `SynFutures/ts-core` and re-enable `push: branches: [main]` in `SynFutures/ts-core/.github/workflows/release.yml`.
