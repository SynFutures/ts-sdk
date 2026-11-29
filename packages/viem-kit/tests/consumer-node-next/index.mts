import { sendContractTransaction } from '@synfutures/viem-kit';
import { WETH_ABI } from '@synfutures/viem-kit/abis';
import * as contracts from '@synfutures/viem-kit/contracts';
import { decodeContractError } from '@synfutures/viem-kit/utils';

void sendContractTransaction;
void WETH_ABI;
void contracts;
void decodeContractError;

import { getAccount, ArtifactHelper } from '@synfutures/viem-kit/node';
void getAccount;
void ArtifactHelper;

// @ts-expect-error Internal implementation paths are not public package exports.
type InternalDiagnostics = typeof import('@synfutures/viem-kit/utils/tx/diagnostics');
