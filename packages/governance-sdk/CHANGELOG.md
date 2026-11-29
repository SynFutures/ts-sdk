# @synfutures/governance-sdk

## 1.0.0

### Major Changes

- 2198e43: Migrate the four packages to viem. Replace ethers v5 plugin registration, signers, BigNumber and generated contract factories with standalone clients, typed ABIs, bigint amounts and unsigned transaction builders. The governance history reader takes a subgraph URL. The independent governance SDK exposes its root and `/tge` entry in both ESM and CommonJS. Each entry retains its original deployment selection and vault ABI.

    Applications using a legacy host should pin their last working pre-major package versions. See the [migration guide](https://github.com/SynFutures/ts-sdk/blob/main/docs/governance-viem.md) for deployment addresses, API replacements and transaction examples.

## 0.0.6

### Patch Changes

- eab11e4: Add a provider-scoped unsigned airdrop and staking client, governance history and next-day simulations at `@synfutures/governance-sdk/tge`. Preserve the existing ethers v5 signer client and its published deep imports.
