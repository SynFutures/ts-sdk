# PR #64 — Cut over CI and release publishing to GitHub Packages

- Repository: `SynFutures/ts-sdk`
- PR URL: [PR #64](https://github.com/SynFutures/ts-sdk/pull/64)
- Branch: `chore/github-packages-cutover`
- Base: `main` (`8b3a0dff824224769dd37532d953c8c71ea598c4`)
- Code commit SHAs: `9616b4b48584ee5e90d25e869979dc4d743e9e72` (cutover), `982430eaba9009ea508e6bc3c770870b08c1c603` (`minimumReleaseAgeExclude`), `11f3fe5369d2d2488fd702afc770608bd3a127ea` (`registry-access` ref guard)
- Examined on: `2026-12-02` (`Asia/Shanghai`)

## Findings and scope

To retire the legacy private npm registry and the `@derivation-tech` scope across `SynFutures/ts-sdk`:

1. **Registry routing & CI/release credentials:** Both `.github/workflows/ci.yml` (`test`, `viem-compatibility`, `registry-access`) and `.github/workflows/release.yml` previously pointed to `secrets.TEAM_NPM_REGISTRY_URL` with `secrets.NPM_TOKEN`, and `scripts/configure-registry.cjs` emitted an extra `@derivation-tech:registry=...` line. They now target `https://npm.pkg.github.com` directly using `secrets.GH_PACKAGES_READ_TOKEN` for dependency installation and `secrets.GITHUB_TOKEN` (with `packages: write`) for publishing and `registry-access` checks.
2. **Publisher preflight compatibility (`scripts/publish-sdk.cjs`):** `verifyBaselines()` queried retired `@derivation-tech/viem-kit` and `@derivation-tech/viem-ledger` `1.0.0` tarballs, and `checkAccess()` failed on `/-/package/<pkg>/collaborators` (not exposed by GitHub Packages) and required `/-/whoami` (which can return `401`/`404` for an Actions `GITHUB_TOKEN`). `verifyBaselines()` is removed, `collaborators` is skipped on `npm.pkg.github.com` (and `404`/`405`/`501` treated as unsupported elsewhere), and `401`/`404` on `/-/whoami` on `npm.pkg.github.com` falls back to authenticated package metadata reads. **Preflight scope limitation on GitHub Packages:** on `npm.pkg.github.com`, `checkAccess()` verifies token authentication and package metadata visibility, not write ACLs, because GitHub Packages does not expose `/-/package/<pkg>/collaborators` or a dry-run write probe; write access is enforced by workflow `packages: write` plus GitHub Package Settings -> Manage Actions access, and a missing write grant still fails closed in the release job.
3. **GitHub Packages repository linkage:** Five non-private workspace manifests (`airdrop`, `governance-sdk`, `oyster-governance`, `oyster-governance-data-source`, `perpv3-ts`) lacked `"repository"` metadata (`viem-kit` and `viem-ledger` already declare `"repository"` with `"directory"`).
4. **Legacy code/artifact cleanup & pending changeset:** Removed `@derivation-tech/web3-core` and `@derivation-tech/viem-` checks from `scripts/verify-governance-consumers.cjs` and `packages/perpv3-ts/scripts/verify-consumer.mjs`, deleted untracked stale artifacts (`packages/governance-sdk/tge/`, `packages/governance-sdk/build/`, `packages/perpv3-ts/yarn.lock`), and added `.changeset/ws-advisory-viem-ledger.md` (`patch`) for PR `#63`'s `ws@8.23.0` bundle update in `@synfutures/viem-ledger`.
5. **First-party package release-age policy:** Initial PR CI ([run 46830646189](https://github.com/SynFutures/ts-sdk/actions/runs/46830646189)) failed `pnpm install --frozen-lockfile` with `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION` on `@synfutures/v3-contracts@0.0.2` (published to GitHub Packages at `2026-12-02T06:10:10Z`, within `pnpm@12.6.0`'s 24-hour default cutoff). Added `minimumReleaseAgeExclude: ['@synfutures/*']` in `pnpm-workspace.yaml` so newly seeded or published first-party `@synfutures/*` packages install without a 24-hour delay while keeping the cutoff for third-party dependencies.

## Registry and publish flow

```mermaid
%%{init: {'flowchart': {'htmlLabels': false, 'nodeSpacing': 20, 'rankSpacing': 28}}}%%
flowchart LR
    classDef chgNode fill:#fef3c7,stroke:#d97706,color:#0f172a,stroke-width:1.5px,font-size:11px
    classDef newNode fill:#dcfce7,stroke:#16a34a,color:#0f172a,stroke-width:1.5px,font-size:11px

    CFG["configure-registry.cjs\n@synfutures only"]:::chgNode
    CI["ci.yml / release.yml\nGH_PACKAGES_READ_TOKEN\npnpm install"]:::chgNode
    ACC["checkAccess()\nwhoami fallback\nno GHP ACL"]:::chgNode
    PUB["release.yml publish\nGITHUB_TOKEN\n+ repository URL"]:::newNode

    CFG -->|"npmrc"| CI
    CFG -->|"npmrc"| PUB
    ACC -->|"dispatch\naccess"| PUB

    linkStyle default font-size:10px
```

## Implemented changes

`.github/workflows/ci.yml` and `.github/workflows/release.yml` switch registry routing to `https://npm.pkg.github.com`, use `GH_PACKAGES_READ_TOKEN` for `pnpm install --frozen-lockfile`, grant `packages: write` with `GITHUB_TOKEN` for `registry-access` and `changesets/action`, and allow `registry-access` dispatch on any branch head (`startsWith(github.ref, 'refs/heads/')`, removing the retired `integrate/derivation-viem-packages` branch guard):

```diff
--- a/.github/workflows/ci.yml
+++ b/.github/workflows/ci.yml
@@ -23,10 +23,11 @@ jobs:
         if: >-
             github.event_name == 'workflow_dispatch' && inputs.mode == 'registry-access' &&
             github.repository == 'SynFutures/ts-sdk' && github.run_attempt == '1' &&
-            (github.ref == 'refs/heads/main' || github.ref == 'refs/heads/integrate/derivation-viem-packages')
+            startsWith(github.ref, 'refs/heads/')
         runs-on: ubuntu-latest
         permissions:
             contents: read
+            packages: write
@@ -44,8 +45,8 @@ jobs:
             - name: Verify package permissions
               env:
-                  NPM_REGISTRY_URL: ${{ secrets.TEAM_NPM_REGISTRY_URL }}
-                  NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}
+                  NPM_REGISTRY_URL: https://npm.pkg.github.com
+                  NODE_AUTH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
@@ -73,13 +74,13 @@ jobs:
             - name: Configure private registry
               env:
-                  NPM_REGISTRY_URL: ${{ secrets.TEAM_NPM_REGISTRY_URL }}
+                  NPM_REGISTRY_URL: https://npm.pkg.github.com
               run: node scripts/configure-registry.cjs
             - name: Install Dependencies
               env:
                   PNPM_CONFIG_NPMRC_AUTH_FILE: ${{ runner.temp }}/perpv3-registry.npmrc
                   NPM_CONFIG_USERCONFIG: ${{ runner.temp }}/perpv3-registry.npmrc
-                  NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}
+                  NODE_AUTH_TOKEN: ${{ secrets.GH_PACKAGES_READ_TOKEN }}
```

```diff
--- a/.github/workflows/release.yml
+++ b/.github/workflows/release.yml
@@ -13,6 +13,7 @@ jobs:
         runs-on: ubuntu-latest
         permissions:
             contents: write
+            packages: write
             pull-requests: write
@@ -28,13 +29,13 @@ jobs:
             - name: Configure private registry
               env:
-                  NPM_REGISTRY_URL: ${{ secrets.TEAM_NPM_REGISTRY_URL }}
+                  NPM_REGISTRY_URL: https://npm.pkg.github.com
               run: node scripts/configure-registry.cjs
             - name: Install Dependencies
               env:
                   PNPM_CONFIG_NPMRC_AUTH_FILE: ${{ runner.temp }}/perpv3-registry.npmrc
                   NPM_CONFIG_USERCONFIG: ${{ runner.temp }}/perpv3-registry.npmrc
-                  NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}
+                  NODE_AUTH_TOKEN: ${{ secrets.GH_PACKAGES_READ_TOKEN }}
@@ -58,8 +59,8 @@ jobs:
                   PNPM_CONFIG_NPMRC_AUTH_FILE: ${{ runner.temp }}/perpv3-registry.npmrc
                   NPM_CONFIG_USERCONFIG: ${{ runner.temp }}/perpv3-registry.npmrc
-                  NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}
-                  NPM_REGISTRY_URL: ${{ secrets.TEAM_NPM_REGISTRY_URL }}
+                  NODE_AUTH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
+                  NPM_REGISTRY_URL: https://npm.pkg.github.com
```

`scripts/configure-registry.cjs` removes the legacy `@derivation-tech:registry` scope mapping (with matching assertions in `scripts/tests/registry.test.cjs`):

```diff
--- a/scripts/configure-registry.cjs
+++ b/scripts/configure-registry.cjs
@@ -27,7 +27,7 @@ if (require.main === module) {
     const registry = trustedRegistry(process.env);
     if (!process.env.RUNNER_TEMP) throw new Error('RUNNER_TEMP must be set');
     // Never put a live token in this file. The token is resolved only in authenticated steps.
-    const content = `@synfutures:registry=${registry.href}\n@derivation-tech:registry=${registry.href}\n//${registry.host}${registry.pathname}:_authToken=\${NODE_AUTH_TOKEN}\n`;
+    const content = `@synfutures:registry=${registry.href}\n//${registry.host}${registry.pathname}:_authToken=\${NODE_AUTH_TOKEN}\n`;
     writeFileSync(join(process.env.RUNNER_TEMP, 'perpv3-registry.npmrc'), content, { mode: 0o600 });
 }
```

`scripts/publish-sdk.cjs` removes `releasedIntegrity`/`verifyBaselines()` and updates `checkAccess()` for GitHub Packages (`scripts/tests/viem-publisher.test.cjs` updated accordingly):

```diff
--- a/scripts/publish-sdk.cjs
+++ b/scripts/publish-sdk.cjs
-async function verifyBaselines(registry) { ... }
 async function checkAccess(env) {
     const registry = trustedRegistry(env);
-    await verifyBaselines(registry);
     const token = env.NODE_AUTH_TOKEN;
     if (!token) throw Error('Destination registry credential is required');
     const failures = [];
+    const isGitHubPackages = registry.hostname.replace(/\.$/, '').toLowerCase() === 'npm.pkg.github.com';
     let username;
     try {
-        const identity = await metadata(registry, '-/whoami', 'publisher identity', token);
+        const identity = await metadata(
+            registry,
+            '-/whoami',
+            'publisher identity',
+            token,
+            isGitHubPackages ? [401, 404] : false
+        );
+        if (identity === undefined) {
+            console.log('GitHub Packages did not return a /-/whoami identity for the token; verifying authenticated metadata');
+        } else { ... }
@@
+    const supportsCollaborators = !isGitHubPackages;
+        if (!supportsCollaborators) {
+            console.log(name + ': collaborator permissions endpoint not exposed by GitHub Packages');
+            continue;
+        }
         const acl = await metadata(
             registry,
             '-/package/' + key + '/collaborators',
             name + ' collaborator permissions',
-            token
+            token,
+            [404, 405, 501]
         );
```

Five non-private package manifests (`packages/{airdrop,governance-sdk,oyster-governance,oyster-governance-data-source,perpv3-ts}/package.json`) add `"repository"`, consumer verification scripts drop `@derivation-tech` remnants, and `.changeset/ws-advisory-viem-ledger.md` records the PR `#63` patch bump:

```diff
--- a/packages/airdrop/package.json
+++ b/packages/airdrop/package.json
@@ -3,6 +3,10 @@
     "version": "1.0.0",
     "author": "SynFutures",
     "license": "MIT",
+    "repository": {
+        "type": "git",
+        "url": "https://github.com/SynFutures/ts-sdk.git"
+    },
```

```diff
--- /dev/null
+++ b/.changeset/ws-advisory-viem-ledger.md
@@ -0,0 +1,5 @@
+---
+'@synfutures/viem-ledger': patch
+---
+
+Bundle ws@8.23.0 to resolve CVE-2026-140009 and update consumer verification override.
```

`pnpm-workspace.yaml` excludes first-party `@synfutures/*` packages from `pnpm@12.6.0`'s 24-hour `minimumReleaseAge` gate (`982430eaba`):

```diff
--- a/pnpm-workspace.yaml
+++ b/pnpm-workspace.yaml
@@ -36,3 +36,7 @@ allowBuilds:

 # Fail fast when node_modules does not match the lockfile; installs stay an explicit step.
 verifyDepsBeforeRun: error
+
+# First-party @synfutures packages on GitHub Packages may be consumed within 24h of publish/seed.
+minimumReleaseAgeExclude:
+    - '@synfutures/*'
```

## Verification

Validated on code commit `11f3fe5369d2d2488fd702afc770608bd3a127ea` (Node `v24.21.0`, `pnpm@12.6.0`):

- `pnpm config get minimumReleaseAgeExclude --json`: `["@synfutures/*"]`.
- `pnpm run format:check`: passed (`All matched files use Prettier code style!`).
- `pnpm run lint` (`oxlint --type-aware --deny-warnings .`): `Found 0 warnings and 0 errors.` across `299` files.
- `pnpm run test:release`: `35` passed, `0` failed (`registry.test.cjs`, `release.test.cjs`, `slack-notify.test.cjs`, `viem-publisher.test.cjs`, `viem-version.test.cjs`).
- `./node_modules/.bin/changeset status --since=origin/main`: detected `@synfutures/viem-ledger` (`patch`).
- GitHub Actions `workflow_dispatch` `mode=registry-access` ([run 46835523593](https://github.com/SynFutures/ts-sdk/actions/runs/46835523593) on `11f3fe53` / `82828089`): `SUCCESS` (`Registry authenticated the destination credential`; `@synfutures/viem-kit: latest 1.0.0; checkout version 1.0.0 is published`; `@synfutures/viem-ledger: latest 1.0.0; checkout version 1.0.0 is published`; collaborators check skipped on `npm.pkg.github.com`).
- GitHub Actions PR CI ([run 46831063451](https://github.com/SynFutures/ts-sdk/actions/runs/46831063451) on `30ab295f`): 6/6 PR jobs `SUCCESS` (`CI/Lint & Test` and 5x `CI/Viem consumers` matrix); PR CI re-run on current HEAD tracked on [PR #64](https://github.com/SynFutures/ts-sdk/pull/64).

## Discussion record

Times are in `Asia/Shanghai` (`UTC+08:00`).

| Time                   | Record                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-12-02 10:55–12:14 | **Round 1 cutover & cleanup.** Removed `@derivation-tech:registry`, `verifyBaselines()`, and collaborator-endpoint failures for GitHub Packages; added `repository` metadata, `packages: write` in `release.yml`, and cleaned stale remnants.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 2026-12-02 12:14–12:28 | **Round 1 verification.** `@verifier` verified `ts-sdk` lint, format, governance, `viem-kit`, and `viem-ledger` offline checks.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 2026-12-02 15:05–15:11 | **Gate 2 Pilot cutover & PR #64.** Replayed Round 1 onto `origin/main` (`8b3a0dff`), wired `ci.yml` and `release.yml` to `https://npm.pkg.github.com` (`GH_PACKAGES_READ_TOKEN` / `GITHUB_TOKEN`), added `/-/whoami` `401`/`404` fallback for `GITHUB_TOKEN`, added `.changeset/ws-advisory-viem-ledger.md` for PR `#63`, verified `format:check` / `lint` / `test:release` (`35/35`), committed `9616b4b4`, opened [PR #64](https://github.com/SynFutures/ts-sdk/pull/64), and committed initial tracker (`bdc6854`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 2026-12-02 15:12–15:17 | **CI `minimumReleaseAge` fix & green PR checks.** PR CI run `46830646189` failed `pnpm install --frozen-lockfile` because `@synfutures/v3-contracts@0.0.2` was seeded to GitHub Packages at `2026-12-02T06:10:10Z` (inside `pnpm@12.6.0`'s 24h cutoff). Added `minimumReleaseAgeExclude: ['@synfutures/*']` in `pnpm-workspace.yaml` (`982430eaba`), updated tracker (`30ab295f`), and confirmed 6/6 PR checks `SUCCESS` ([run 46831063451](https://github.com/SynFutures/ts-sdk/actions/runs/46831063451)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 2026-12-02 15:23–15:48 | **Mermaid contrast fix, Cursor `15:30`/`15:45` review response, and `registry-access` pass.** Updated Mermaid diagram to `<= 4` ranks with explicit `color:#0f172a,stroke-width:1.5px,font-size:11px` for dark/light contrast. Addressing Cursor's review: (a) `@synfutures/perpv3-ts@0.2.8` and `@synfutures/governance-sdk@0.0.6` were already seeded to GitHub Packages in Stage 1 (`seed-github-packages.sh`) with `SynFutures/ts-sdk` Actions `Write` access configured; (b) replaced stale `integrate/derivation-viem-packages` ref guard in `ci.yml` (`registry-access`) with `startsWith(github.ref, 'refs/heads/')` (`11f3fe53`) and ran `workflow_dispatch` `mode=registry-access` ([run 46835523593](https://github.com/SynFutures/ts-sdk/actions/runs/46835523593), `SUCCESS`); explicitly documented that on `npm.pkg.github.com`, `checkAccess()` verifies token authentication and package metadata visibility rather than write ACLs (write access is enforced by `packages: write` + GitHub Package Settings -> Manage Actions access, and missing write still fails closed in the release job); and (c) merging `#64` opens the Changesets `"Version Packages"` PR (`@synfutures/viem-ledger@1.0.1`), whose merge publishes `viem-ledger@1.0.1` plus current `main` versions (`perpv3-ts@1.0.1`, `governance-sdk@1.0.0`, `airdrop@1.0.0`, `oyster-governance*`), unblocking Stage 3 dapp upgrades. |
