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
    const perp = { name: '@synfutures/perpv3-ts', version: '2.0.0' };
    const gov = { name: '@synfutures/governance-sdk', version: '1.0.0' };
    await main({
        SLACK_WEBHOOK_URL: webhook,
        PUBLISHED_PACKAGES: JSON.stringify([perp, gov, perp]),
        SLACK_MESSAGE_SUFFIX: 'Release complete.',
    });
    assert.deepEqual(messages, [
        [perp, gov]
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

test('a source package invocation without PUBLISHED_PACKAGES reports its own version', async (t) => {
    const messages = captureNotifications(t);
    for (const packageName of ['perpv3-ts', 'governance-sdk']) {
        const dir = resolve(__dirname, '../../packages', packageName);
        const manifest = require(resolve(dir, 'package.json'));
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
