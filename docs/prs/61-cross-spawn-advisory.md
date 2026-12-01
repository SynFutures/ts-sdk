# PR #61 — Patch cross-spawn CVE-2026-137199 to 7.1.2

- Repository: `SynFutures/ts-sdk`
- PR URL: [Draft PR #61](https://github.com/SynFutures/ts-sdk/pull/61)
- Issue URL: [Issue #60](https://github.com/SynFutures/ts-sdk/issues/60)
- Branch: `fix/cross-spawn-advisory`
- Base: `main` (`62908bb4948983bf58e113a8b2f40eadb0da32af`)
- Verified commit SHA: `7730e3dc14fc1b118c0bf6df12225129f03925ff`
- Examined on: `2026-12-01` (`Asia/Shanghai`)

## Findings and scope

Critical advisory **CVE-2026-137199** ([GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m)) affects `cross-spawn@7.0.6` in `pnpm-lock.yaml` on `main` (`62908bb4948983bf58e113a8b2f40eadb0da32af`), pulled in transitively via `execa@5.1.1`.

| Lockfile path                                   | Before  | Resolved in PR |
| ----------------------------------------------- | ------- | -------------- |
| `pnpm-lock.yaml` (`execa@5.1.1 -> cross-spawn`) | `7.0.6` | `7.1.2`        |

## Implemented changes

`pnpm-workspace.yaml` adds a scoped `overrides:` entry keeping `cross-spawn` within the `7.x` line at `^7.1.0`:

```diff
     # Jest and its Istanbul coverage tools still request affected glob and minimatch majors.
     'glob@>=9 <=14.0.1': '^14.0.2'
     'minimatch@>=7 <11.0.1': '^11.0.1'
+    'cross-spawn@>=7.0.0 <7.1.0': '^7.1.0'
```

`pnpm-lock.yaml` records the override and updates `cross-spawn` from `7.0.6` to `7.1.2` (with 0 remaining occurrences of `7.0.6`):

```diff
   glob@>=9 <=14.0.1: ^14.0.2
   minimatch@>=7 <11.0.1: ^11.0.1
+  cross-spawn@>=7.0.0 <7.1.0: ^7.1.0
@@
-  cross-spawn@7.0.6:
-    resolution: {integrity: sha512-uV2QOWP2nWzsy2aMp8aRibhi9dlzF5Hgh5SHaB9OiTGEyDTiJJyx0uy51QXdyWbtAHNua4XJzUKca3OzKUd3vA==}
+  cross-spawn@7.1.2:
+    resolution: {integrity: sha512-8BPK2r+sKWC8sDinRwLwrFMq2lXTBBwzYYEB9LiCznfMurOi4FOvQflq3XOLGG+HPdMSVpe+k/s96+AtDEOgPg==}
     engines: {node: '>= 8'}
@@
-  cross-spawn@7.0.6:
+  cross-spawn@7.1.2:
     dependencies:
       path-key: 3.1.1
       shebang-command: 2.0.0
       which: 2.0.2
@@
   execa@5.1.1:
     dependencies:
-      cross-spawn: 7.0.6
+      cross-spawn: 7.1.2
```

## Verification

Validated on Node `v24.21.0` and `pnpm@12.6.0` (via `corepack`) against the committed lockfile state (`7730e3dc14fc1b118c0bf6df12225129f03925ff`):

- `grep -n "cross-spawn" pnpm-lock.yaml`: resolves `cross-spawn@7.1.2` only (0 occurrences of `7.0.6`).
- `corepack pnpm install --frozen-lockfile`: passed supply-chain verification across 620 lockfile entries.
- `corepack pnpm build`: passed across all 7 workspace build targets.
- `corepack pnpm lint`: `Found 0 warnings and 0 errors.` across 299 files.
- `corepack pnpm test`: passed all workspace checks:
    - `verify:governance`: 5 tests passed (`@synfutures/airdrop`: 2 passed; `@synfutures/oyster-governance`: 3 passed).
    - `verify:viem`: `@synfutures/viem-ledger` 57 passed (`node --test`), `publint` & `attw` clean; `@synfutures/viem-kit` 18 test suites / 217 passed, packed consumer verification passed, `publint` & `attw` clean.
    - `@synfutures/perpv3-ts`: 36 unit suites / 406 passed + 9 devnet suites / 28 passed.

## Discussion record

Times are in `Asia/Shanghai` (`UTC+08:00`).

| Time                   | Record                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-12-01 22:09       | **Task assignment.** Assigned Critical CVE-2026-137199 (`GHSA-ghv9-86vm-4v8m`, `cross-spawn`) in `SynFutures/ts-sdk`. Created isolated worktree at `fix/cross-spawn-advisory` from `origin/main` (`62908bb4`).                                                                                                                                                                                                                                                                     |
| 2026-12-01 22:10       | **Issue filed.** Opened [Issue #60](https://github.com/SynFutures/ts-sdk/issues/60) documenting `cross-spawn@7.0.6` under `execa@5.1.1`.                                                                                                                                                                                                                                                                                                                                           |
| 2026-12-01 22:11–22:14 | **Implemented and cleaned lockfile.** Added `'cross-spawn@>=7.0.0 <7.1.0': '^7.1.0'` to `pnpm-workspace.yaml` and regenerated `pnpm-lock.yaml`. Reverted an extraneous local registry `tarball:` metadata diff on `@synfutures/v3-contracts@0.0.2` and verified `corepack pnpm install --frozen-lockfile`.                                                                                                                                                                         |
| 2026-12-01 22:16       | **Verified.** `corepack pnpm build`, `corepack pnpm lint` (0 warnings, 0 errors), and `corepack pnpm test` (governance 5, viem-ledger 57, viem-kit 217, perpv3-ts 406 unit + 28 devnet) all passed.                                                                                                                                                                                                                                                                                |
| 2026-12-01 22:17       | **Draft PR opened.** Committed code/lockfile (`7730e3dc`), pushed branch, and opened [Draft PR #61](https://github.com/SynFutures/ts-sdk/pull/61) linking `Closes #60`.                                                                                                                                                                                                                                                                                                            |
| 2026-12-01 22:22       | **Independent review (`verifier-beta`).** Verified PR #61 (`7730e3dc` / tracker `a115c8db`) with no findings: `pnpm-lock.yaml` resolves `cross-spawn` to `7.1.2` (0 `7.0.6`), `corepack pnpm install --frozen-lockfile`, `build`, `lint` (0 warnings, 0 errors), and `test` (`verify:governance` 5, `viem-ledger` 57, `viem-kit` 217, `perpv3-ts` 406 unit + 28 devnet) re-verified. [Verification comment](https://github.com/SynFutures/ts-sdk/pull/61#issuecomment-7314134032). |
