# PR #75 — Bump Bundled `usb` in `@synfutures/viem-ledger` to `2.19.2`

- Repository: [SynFutures/ts-sdk](https://github.com/SynFutures/ts-sdk)
- PR URL: [SynFutures/ts-sdk#75](https://github.com/SynFutures/ts-sdk/pull/75)
- Issue URL: [SynFutures/ts-sdk#74](https://github.com/SynFutures/ts-sdk/issues/74)
- Branch: `fix/viem-ledger-usb-bump`
- Base: `main` (`c24aa71`)
- Examined commit: `21d8553` (`2026-12-14`)

## 1. Motivation & Scope

During Tier-2 cross-AI review of [AnchoredLabs/anchored-contracts#315](https://github.com/AnchoredLabs/anchored-contracts/pull/315), we observed that `@synfutures/viem-ledger@1.0.1` bundles `usb@2.18.0` via `@ledgerhq/device-transport-kit-node-hid@1.0.1` (`"usb": "^2.16.0"`). Upgrading `usb` to `2.19.2` (latest `2.x` `libusb` dist-tag, published `2026-11-21`) brings in the `node-usb#962` hotplug callback cleanup fix while staying within `^2.16.0`, keeping `patches/ledger-node-hid-1.0.1.patch` unchanged, and keeping the packed tarball well within the 10 MB registry upload budget.

## 2. Implemented Changes (`21d8553`)

### `pnpm-workspace.yaml`

```diff
 overrides:
-    # The Ledger SDKs and ethers pin affected uuid and ws releases.
+    # The Ledger SDKs and ethers pin affected uuid, ws, and older usb releases (node-usb#962 hotplug cleanup fix).
     'uuid@11.0.3': '11.1.1'
     'ws@>=8.0.0 <8.23.0': '^8.23.0'
+    'usb@>=2.0.0 <2.19.2': '^2.19.2'
```

### `pnpm-lock.yaml` (excerpt — `usb@2.18.0` → `2.19.2` + explicit GitHub Packages tarball URL for `@synfutures/v3-contracts@0.0.2`; `patches/ledger-node-hid-1.0.1.patch` unchanged)

```diff
+  '@synfutures/v3-contracts@0.0.2':
+    resolution: {integrity: sha512-bTaYIvi1ffcdziEV93tUGfjDfnF82PEiYmLgcQOX9v3Ih7BZ+J6JgjA6SMhnNnmYbwVEFfUuBeRhhgkhsTfPDw==, tarball: https://npm.pkg.github.com/download/@synfutures/v3-contracts/0.0.2/c5726dede46ed68e8468a01206bda2c5617c0090}
...
-  usb@2.18.0:
-    resolution: {integrity: sha512-klAJPUTaSxRvTgrIh7om6UTrgRxdzioD+rJc/MaoiN8+OGdqRzai39tR00asnoCesPNikItWB9zBZoo0pJsWaA==}
+  usb@2.19.2:
+    resolution: {integrity: sha512-uBrNQO5H1LLlMOpt37lzj77GdIxOLM841CLHdmqteWDNQ9jv86kE/sFmNRcr3kH92wILuu0OSTPx0WUjwig8dQ==}
```

_(GitHub Packages serves tarballs at `/download/@scope/pkg/<version>/<sha>` rather than npm's default `/@scope/pkg/-/pkg-ver.tgz`; recording the explicit `tarball:` URL emitted by `pnpm install` fixes cold-cache CI `HTTP 404` failures on `pnpm install --frozen-lockfile`.)_

### `packages/viem-ledger/scripts/verify-consumer.cjs`

```diff
     for (const [parents, dependency] of [
         [['@ledgerhq/device-management-kit'], 'uuid'],
         [['@ledgerhq/device-transport-kit-node-hid'], 'uuid'],
+        [['@ledgerhq/device-transport-kit-node-hid'], 'usb'],
         [['@ledgerhq/device-signer-kit-ethereum', 'ethers'], 'ws'],
         [['@ledgerhq/context-module', 'ethers'], 'ws'],
     ]) {
```

### `.changeset/bump-viem-ledger-usb.md`

Adds a `patch` changeset for `@synfutures/viem-ledger` (`1.0.1` → `1.0.2`).

## 3. Validation Evidence (`21d8553`)

1. `corepack pnpm install --frozen-lockfile`: PASS (`619` supply-chain entries verified, `0` extraneous lockfile diffs).
2. `corepack pnpm run format:check`: PASS (`All matched files use Prettier code style!`).
3. `corepack pnpm run lint`: PASS (`Found 0 warnings and 0 errors.` across `309` files).
4. `corepack pnpm run build:viem`: PASS.
5. `corepack pnpm --filter @synfutures/viem-ledger run verify:compatibility`: PASS (`57/57`, `workspace usb: 2.19.2`).
6. `corepack pnpm --filter @synfutures/viem-ledger run verify:consumer`: PASS (`publint`, `attw`, clean-consumer install, `tsc --strict`, `verify-hid.cjs`, bundled `usb@2.19.2` parity, `npm audit --omit=dev` `0` vulnerabilities).
7. `corepack pnpm audit --prod`: PASS (`No known vulnerabilities found`).

## 4. Timestamped Discussion Record (`Asia/Shanghai`, `UTC+08:00`)

1. **`2026-12-13 10:25 SGT`** — Tier-2 review of [AnchoredLabs/anchored-contracts#315](https://github.com/AnchoredLabs/anchored-contracts/pull/315) noted `@synfutures/viem-ledger@1.0.1` bundled `usb@2.18.0` vs `2.19.x` (`node-usb#962`).
2. **`2026-12-14 09:02–09:08 SGT`** — User authorized bumping `SynFutures/ts-sdk` (`"bump for synfutures/ts-sdk"`). Opened [Issue #74](https://github.com/SynFutures/ts-sdk/issues/74), added `'usb@>=2.0.0 <2.19.2': '^2.19.2'` override + bundled `usb` parity check in `verify-consumer.cjs` + patch changeset, verified full local build/tests/consumer tarball (`57/57` + `0` vulnerabilities), and opened [PR #75](https://github.com/SynFutures/ts-sdk/pull/75).
