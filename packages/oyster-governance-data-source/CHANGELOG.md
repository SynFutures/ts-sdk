# @synfutures/oyster-governance-data-source

## 1.0.0

### Major Changes

- 2198e43: Migrate the four packages to viem. Replace ethers v5 plugin registration, signers, BigNumber and generated contract factories with standalone clients, typed ABIs, bigint amounts and unsigned transaction builders. The governance history reader takes a subgraph URL. The independent governance SDK exposes its root and `/tge` entry in both ESM and CommonJS. Each entry retains its original deployment selection and vault ABI.

    Applications using a legacy host should pin their last working pre-major package versions. See the [migration guide](https://github.com/SynFutures/ts-sdk/blob/main/docs/governance-viem.md) for deployment addresses, API replacements and transaction examples.

## 0.0.84

### Patch Changes

- 6af9876: Move the three ethers v5 Oyster plugins into this workspace. Preserve their package names, deep imports, contract bindings, and signer and provider integration. The airdrop plugin supports both chain-selected and explicitly supplied distributor addresses. The packages own their host types, transaction helpers and required contract bindings, so consumers can install each plugin independently.
