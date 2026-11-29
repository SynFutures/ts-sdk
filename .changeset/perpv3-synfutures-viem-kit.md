---
'@synfutures/perpv3-ts': patch
---

Use `@synfutures/viem-kit@1.0.0` for queries, parsers and transaction helpers. Applications that import the kit directly should update their imports to the same package so both resolve the same client and parser classes. Ledger users can install the optional `@synfutures/viem-ledger@1.0.0` adapter.
