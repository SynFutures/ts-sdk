import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { PairSnapshot, UserSetting, ValidationError } from '@synfutures/perpv3-ts';
import { LoggerFactory, TransactionRevertedError } from '@synfutures/viem-kit';

const require = createRequire(import.meta.url);
const types = require('@synfutures/perpv3-ts/types');
assert.equal(PairSnapshot, types.PairSnapshot);
assert.equal(ValidationError, types.ValidationError);
assert.throws(() => new UserSetting({ deadlineSeconds: 60, slippageBps: 100, leverageWad: 0n }), types.ValidationError);

const requireFromPerp = createRequire(require.resolve('@synfutures/perpv3-ts'));
const kitUtils = requireFromPerp('@synfutures/viem-kit/utils');
assert.equal(LoggerFactory, kitUtils.LoggerFactory);
assert.equal(TransactionRevertedError, kitUtils.TransactionRevertedError);
