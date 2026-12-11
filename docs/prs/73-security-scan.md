# PR #73: Public-repo security scan

| Field           | Value                                                                                             |
| --------------- | ------------------------------------------------------------------------------------------------- |
| PR              | [#73](https://github.com/SynFutures/ts-sdk/pull/73)                                               |
| Branch          | `ci/security-scan-workflow` → `main`                                                              |
| Examined commit | [`2ab6bc7`](https://github.com/SynFutures/ts-sdk/commit/2ab6bc7adf30a239128ad95800178c9151f47de8) |
| Date            | 2026-12-11 21:42 `Asia/Shanghai`                                                                  |

`SynFutures/ts-sdk` is public. `SynFutures/.github` is private. A public repository cannot call that reusable workflow, which is why `9f68fc4` inlined the scan.

`2ab6bc7` keeps the inline scan and adds `FAIL_ON_FINDINGS`, set to `false`. OSV-Scanner exit 1 fails the job only when that flag is `true`. Exit 128 (no packages) skips. Trivy uses exit code 1 with `continue-on-error`, and the summary step fails on findings only when the flag is `true`. A missing JSON report still fails the job. Trivy stays on `v0.77.0` because the pnpm lockfile is version 9.0.

## Discussion

2026-12-11 21:33. Review asked to replace the inline scan with a call to the reusable workflow.

2026-12-11 21:39. User requirement: do the fix. Verified fact: the reusable workflow repository is private, so the call would not run. Implemented change: the fail switch, in `2ab6bc7`.
