import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ChainKit } from '@synfutures/viem-kit';
import { getAccount } from '@synfutures/viem-kit/node';
import { mainnet } from 'viem/chains';

// This fixture runs inside the disposable packed consumer, once per module format.
const type = process.argv[2];
const adapter = join('node_modules', '@synfutures', 'viem-ledger');
mkdirSync(adapter, { recursive: true });
writeFileSync(join(adapter, 'package.json'), JSON.stringify({ type, exports: './index.js' }));
const driver = 'viem-kit-fixture-missing-driver';
writeFileSync(join(adapter, 'index.js'), type === 'module' ? `import '${driver}'` : `require('${driver}')`);

await assert.rejects(getAccount(new ChainKit(mainnet), 'ledger'), {
    code: type === 'module' ? 'ERR_MODULE_NOT_FOUND' : 'MODULE_NOT_FOUND',
    message: /^Cannot find (?:module|package) 'viem-kit-fixture-missing-driver'/,
});
