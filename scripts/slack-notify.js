#!/usr/bin/env node
'use strict';

const https = require('https');
const { readFileSync } = require('fs');
const { resolve } = require('path');

function getPublishedPackages(rawPublished) {
    // Source-package postpublish hooks run from the package directory.
    const entries =
        rawPublished === undefined
            ? [JSON.parse(readFileSync(resolve(process.cwd(), 'package.json'), 'utf8'))]
            : JSON.parse(rawPublished);
    if (!Array.isArray(entries)) throw new TypeError('Expected a published package list');

    const packages = new Set();
    for (const pkg of entries) {
        if (typeof pkg?.name === 'string' && pkg.name.trim() && typeof pkg.version === 'string' && pkg.version.trim()) {
            packages.add(pkg.name.trim() + '@' + pkg.version.trim());
        }
    }
    return packages;
}

function buildPayload(packages, extraText) {
    const lines = Array.from(packages, (pkg) => `📦 *${pkg}* has just been published to npm.`);
    if (extraText) lines.push(extraText);
    return { text: lines.join('\n') };
}

function postToSlack(webhookUrl, payload) {
    return new Promise((resolvePromise) => {
        try {
            const request = https.request(
                webhookUrl,
                {
                    method: 'POST',
                    signal: AbortSignal.timeout(10_000),
                    headers: {
                        'Content-Type': 'application/json',
                    },
                },
                (response) => {
                    response.resume();
                    const status = response.statusCode ?? 0;
                    if (status >= 200 && status < 300) {
                        resolvePromise({ ok: true });
                    } else {
                        console.error(`[slack-notify] Slack responded with status ${status}`);
                        resolvePromise({ ok: false });
                    }
                }
            );

            request.on('error', (err) => {
                console.error(`[slack-notify] Failed to reach Slack webhook: ${err.code || 'request error'}`);
                resolvePromise({ ok: false });
            });

            request.write(JSON.stringify(payload));
            request.end();
        } catch (error) {
            console.error(`[slack-notify] Unexpected error: ${error.code || 'request error'}`);
            resolvePromise({ ok: false });
        }
    });
}

async function main(env = process.env) {
    const webhookUrl = env.SLACK_WEBHOOK_URL?.trim();
    if (!webhookUrl) return;

    let packages;
    try {
        packages = getPublishedPackages(env.PUBLISHED_PACKAGES);
    } catch {
        console.warn('[slack-notify] Could not read published package metadata; skipping notification.');
        return;
    }
    if (!packages.size) return;

    const result = await postToSlack(webhookUrl, buildPayload(packages, env.SLACK_MESSAGE_SUFFIX));
    if (result.ok) {
        console.log('[slack-notify] Slack notification sent.');
    } else {
        console.warn('[slack-notify] Slack notification failed.');
    }
}

if (require.main === module) {
    main().catch(() => console.error('[slack-notify] Could not send Slack notification.'));
}

module.exports = { main };
