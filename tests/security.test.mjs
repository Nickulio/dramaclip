import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { test } from 'node:test';
import transcript from '../api/transcript.js';
import curatePhrases from '../api/curate-phrases.js';
import ocrSubs from '../api/ocr-subs.js';

const read = (path) => fs.readFileSync(new URL(path, import.meta.url), 'utf8');
const config = JSON.parse(read('../vercel.json'));
const policy = config.headers[0].headers.find(({ key }) => key === 'Content-Security-Policy').value;

test('the browser may run the script in index.html, and no other inline script', () => {
  const inline = [...read('../index.html').matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
  assert.equal(inline.length, 1);
  // Changed the script? Then put the new hash into vercel.json
  assert.ok(policy.includes(`'sha256-${createHash('sha256').update(inline[0]).digest('base64')}'`));
  assert.doesNotMatch(policy.match(/script-src[^;]*/)[0], /unsafe-inline|'unsafe-eval'/);
});

test('the browser may load the engine of the AIs, from exactly the version that is installed', () => {
  const { version } = JSON.parse(read('../node_modules/onnxruntime-web/package.json'));
  assert.ok(policy.includes(`https://cdn.jsdelivr.net/npm/onnxruntime-web@${version}/dist/`));
});

test('a learner can record and hear themselves, and nothing else may play or listen', () => {
  assert.match(policy, /media-src blob:;/);
  const permissions = config.headers[0].headers.find(({ key }) => key === 'Permissions-Policy').value;
  assert.match(permissions, /microphone=\(self\)/);
  assert.match(permissions, /camera=\(\)/);
});

test('nothing runs on the server of the live site', async () => {
  process.env.VERCEL_ENV = 'production';
  try {
    for (const handler of [transcript, curatePhrases, ocrSubs]) {
      let status = 0;
      const res = { setHeader() {}, status: (code) => ((status = code), res), json: () => res };
      await handler({ method: 'GET', url: '/?videoId=JtK9c35l7Qs', query: { videoId: 'JtK9c35l7Qs' } }, res);
      assert.equal(status, 403);
    }
  } finally {
    delete process.env.VERCEL_ENV;
  }
});
