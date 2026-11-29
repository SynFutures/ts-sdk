import * as core from '@synfutures/viem-kit';
import * as utils from '@synfutures/viem-kit/utils';
if ('getAccount' in core || 'ArtifactHelper' in utils) throw new Error('Node tooling leaked into core');
globalThis.viemKitSmoke = { core, utils };
