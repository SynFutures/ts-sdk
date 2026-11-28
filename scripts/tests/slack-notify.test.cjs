const assert = require('node:assert/strict');
const https = require('node:https');
const { EventEmitter } = require('node:events');
const { resolve } = require('node:path');
const { test } = require('node:test');
const { main } = require('../slack-notify.js');

const webhook = 'https://slack.example.invalid/test';

function captureNotifications(t) {
    const messages = [];
    t.mock.method(https, 'request', (url, options, respond) => {
        assert.equal(url, webhook);
        assert.equal(options.method, 'POST');
        const request = new EventEmitter();
        request.write = (body) => messages.push(JSON.parse(body).text);
        request.end = () => respond({ statusCode: 200, resume() {} });
        return request;
    });
    return messages;
}

test('sends one CI notification listing only the packages published by Changesets', async (t) => {
    const messages = captureNotifications(t);
    const kit = { name: '@derivation-tech/viem-kit', version: '1.0.0' };
    const ledger = { name: '@derivation-tech/viem-ledger', version: '1.0.0' };
    await main({
        SLACK_WEBHOOK_URL: webhook,
        PUBLISHED_PACKAGES: JSON.stringify([kit, ledger, kit]),
        SLACK_MESSAGE_SUFFIX: 'Release complete.',
    });
    assert.deepEqual(messages, [
        [kit, ledger]
            .map((pkg) => '📦 *' + pkg.name + '@' + pkg.version + '* has just been published to npm.')
            .concat('Release complete.')
            .join('\n'),
    ]);
});

test('skips absent webhooks and empty or malformed release outputs', async (t) => {
    const messages = captureNotifications(t);
    await main({});
    for (const output of ['', '[]', 'null', 'invalid', '[{}]']) {
        await main({ SLACK_WEBHOOK_URL: webhook, PUBLISHED_PACKAGES: output });
    }
    assert.deepEqual(messages, []);
});

test('a source package postpublish hook can report its own version', async (t) => {
    const messages = captureNotifications(t);
    for (const packageName of ['viem-kit', 'viem-ledger']) {
        const dir = resolve(__dirname, '../../packages', packageName);
        const manifest = require(resolve(dir, 'package.json'));
        assert.equal(manifest.scripts.postpublish, 'node ../../scripts/slack-notify.js');
        const cwd = t.mock.method(process, 'cwd', () => dir);
        try {
            await main({ SLACK_WEBHOOK_URL: webhook });
        } finally {
            cwd.mock.restore();
        }
        assert.equal(
            messages.at(-1),
            '📦 *' + manifest.name + '@' + manifest.version + '* has just been published to npm.'
        );
    }
    assert.equal(messages.length, 2);
});
