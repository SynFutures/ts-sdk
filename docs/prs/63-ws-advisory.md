# PR #63 — Patch ws CVE-2026-140009 to 8.23.0

- Repository: `SynFutures/ts-sdk`
- PR URL: [PR #63](https://github.com/SynFutures/ts-sdk/pull/63)
- Issue URL: [Issue #62](https://github.com/SynFutures/ts-sdk/issues/62)
- Branch: `fix/ws-advisory`
- Base: `main` (`5182dd6130baa0ee7f031fab8d05edebf8133381`)
- Verified commit SHA: `1618d2e571e512e4adb4827ba853a39ef756a035`
- Examined on: `2026-12-02` (`Asia/Shanghai`)

## Findings and scope

Overnight High advisory **CVE-2026-140009** ([GHSA-37g9-w4hg-h9qr](https://github.com/advisories/GHSA-37g9-w4hg-h9qr), published `2026-12-01T18:12:48Z`, fixed in `ws@8.23.0`) causes memory exhaustion DoS via unbounded automatic `pong` responses in `ws` (`8.0.0 - 8.22.2`). Following PR `#61`'s merge on `main`, the `Changesets` workflow ([run 46780500578](https://github.com/SynFutures/ts-sdk/actions/runs/46780500578)) failed in `Verify Viem Packages` (`packages/viem-ledger/scripts/verify-consumer.cjs` -> `npm audit --omit=dev`). Notice no `.changeset/*.md` entries were pending on `main`, so no npm release was skipped.

Two sources contributed `ws@8.21.0` during clean-consumer checks:

1. **Bundled dependency in `@synfutures/viem-ledger`:** `pnpm-workspace.yaml` pinned `'ws@8.17.1': '8.21.0'`, so `@ledgerhq/* -> ethers -> ws@8.21.0` was bundled inside the packed tarball.
2. **Upstream `viem` peer dependency (`2.58.7` and `2.58.8` `latest`):** Both `viem@2.58.7` and `viem@2.58.8` hard-pin an exact dependency `"ws": "8.21.0"`, causing fresh `npm install` consumer tests (`verify-consumer.cjs` and `scripts/verify-governance-consumers.cjs`) to install `ws@8.21.0` under `viem` even after `@synfutures/viem-ledger`'s own bundled `ws` is upgraded to `8.23.0`.

User selected **Option A** over Option B (waiting in Draft PR for `viem >= 2.58.9`): upgrade the workspace/lockfile `ws` override to `^8.23.0` AND scope `overrides: { viem: { ws: '^8.23.0' } }` inside the clean-consumer fixture `package.json`s so CI audits `@synfutures/*` and bundled `@ledgerhq/*` deps strictly while overriding only upstream `viem`'s exact `ws@8.21.0` pin.

## Implemented changes

`pnpm-workspace.yaml` replaces the `ws@8.17.1 -> 8.21.0` pin with `'ws@>=8.0.0 <8.23.0': '^8.23.0'`:

```diff
 overrides:
     # The Ledger SDKs and ethers pin affected uuid and ws releases.
     'uuid@11.0.3': '11.1.1'
-    'ws@8.17.1': '8.21.0'
+    'ws@>=8.0.0 <8.23.0': '^8.23.0'
```

`pnpm-lock.yaml` refreshes all workspace/bundled `ws` resolutions from `8.21.0` to `8.23.0` (`0` occurrences of `8.21.0`):

```diff
 overrides:
   uuid@11.0.3: 11.1.1
-  ws@8.17.1: 8.21.0
+  ws@>=8.0.0 <8.23.0: ^8.23.0
@@
-  ws@8.21.0:
-    resolution: {integrity: sha512-Vsp28b7DRcimFQvrqu2Wek3z1iYxDCWqHYB8Qsnk/S4RfaCQzPGPyBNuVjJV3cd6UiKtUtp6sNM77gWvzcCH+g==}
+  ws@8.23.0:
+    resolution: {integrity: sha512-wCkmX8QMOrKjgO8HW2WyDbTSGeqkocxgDzS9iR79rEAexty6/2qzilx3Ag8Tqf9ykop3irLKle0MtVn5qjVnoQ==}
```

Both clean-consumer audit fixtures add a narrowly scoped `overrides: { viem: { ws: '^8.23.0' } }`:

```diff
--- a/packages/viem-ledger/scripts/verify-consumer.cjs
+++ b/packages/viem-ledger/scripts/verify-consumer.cjs
@@ -17,11 +17,13 @@ function dependencyVersion(from, parents, name) {
 }

 function checkInstall() {
+    // Upstream viem (<=2.58.8) pins an exact ws@8.21.0; scope consumer override to viem>ws only.
     writeFileSync(
         join(consumer, 'package.json'),
         JSON.stringify({
             private: true,
             dependencies: { [name]: 'file:ledger.tgz', viem: require('viem/package.json').version },
+            overrides: { viem: { ws: '^8.23.0' } },
         })
     );
```

```diff
--- a/scripts/verify-governance-consumers.cjs
+++ b/scripts/verify-governance-consumers.cjs
@@ -37,7 +37,16 @@ try {
         console.log('Verifying @synfutures/' + name);
         mkdirSync(app);
         execFileSync('pnpm', ['pack', '--out', tarball], { cwd: pkg, stdio: 'inherit' });
-        writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'consumer', version: '1.0.0', private: true }));
+        // Upstream viem (<=2.58.8) pins an exact ws@8.21.0; scope consumer override to viem>ws only.
+        writeFileSync(
+            join(app, 'package.json'),
+            JSON.stringify({
+                name: 'consumer',
+                version: '1.0.0',
+                private: true,
+                overrides: { viem: { ws: '^8.23.0' } },
+            })
+        );
```

## Verification

Validated on `1618d2e571e512e4adb4827ba853a39ef756a035` (Node `v24.21.0`, `pnpm@12.6.0` via `corepack`):

- `pnpm-lock.yaml`: `0` remaining occurrences of `ws@8.21.0`; all `ws` entries resolve to `8.23.0`; `0` unrelated `@synfutures/v3-contracts` diffs.
- `corepack pnpm run format:check`: passed (`All matched files use Prettier code style`).
- `corepack pnpm run lint`: `Found 0 warnings and 0 errors.` across 299 files.
- `corepack pnpm run build`: passed across all 7 workspace build targets.
- `corepack pnpm run test:governance-consumers`: `0 production vulnerabilities` across `@synfutures/airdrop`, `@synfutures/oyster-governance`, `@synfutures/oyster-governance-data-source`, and `@synfutures/governance-sdk`.
- `corepack pnpm run test`: passed all workspace checks:
    - `verify:governance`: passed (airdrop `2/2`, governance-sdk `2/2`, oyster-governance `3+2/3+2`, oyster-governance-data-source `3/3`).
    - `verify:viem`: `@synfutures/viem-ledger` `57/57` passed, `publint` & `attw` clean, packed consumer `npm audit --omit=dev` reported `found 0 vulnerabilities`; `@synfutures/viem-kit` `18` test suites / `217` passed, `publint` & `attw` clean.
    - `@synfutures/perpv3-ts`: `36` unit suites / `406` passed + `9` devnet suites / `28` passed.
- `corepack pnpm audit --prod`: `No known vulnerabilities found`.
- `node packages/perpv3-ts/scripts/verify-consumer.mjs`: passed on Node `24.21.0` (`11` ESM/CJS entries).

## Discussion record

Times are in `Asia/Shanghai` (`UTC+08:00`).

| Time                   | Record                                                                                                                                                                                                                                                                                                                                                                                                        |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-12-02 09:10–09:24 | **Post-merge CI inspection.** Diagnosed `Changesets` run `46780500578` failure (`npm audit --omit=dev` on `@synfutures/viem-ledger` hitting overnight advisory `GHSA-37g9-w4hg-h9qr` on `ws@8.21.0`). Confirmed `0` pending `.changeset` entries.                                                                                                                                                             |
| 2026-12-02 09:43–09:47 | **Issue filed & lockfile refreshed.** User requested opening an Issue + PR. Opened [Issue #62](https://github.com/SynFutures/ts-sdk/issues/62), updated `pnpm-workspace.yaml` to `'ws@>=8.0.0 <8.23.0': '^8.23.0'`, regenerated `pnpm-lock.yaml` (reverted extraneous local registry tarball diff on `@synfutures/v3-contracts@0.0.2`), and verified `@synfutures/viem-ledger` bundled `ws@8.23.0` was clean. |
| 2026-12-02 09:48–09:53 | **Upstream `viem` pin identified; Option A selected.** Verified `viem@2.58.7` and `viem@2.58.8` (`latest`) hard-pin `"ws": "8.21.0"`. Presented Option A vs Option B to user; user approved Option A (`2026-12-02 09:53`).                                                                                                                                                                                    |
| 2026-12-02 09:55–09:57 | **Implemented, verified, and PR opened.** Added `overrides: { viem: { ws: '^8.23.0' } }` in `verify-consumer.cjs` and `verify-governance-consumers.cjs`, passed full local suite (`format:check`, `lint`, `build`, `test:governance-consumers`, `test`, `audit --prod`, `verify-consumer.mjs`), committed `1618d2e5`, and opened [PR #63](https://github.com/SynFutures/ts-sdk/pull/63).                      |
