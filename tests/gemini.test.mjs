import assert from 'node:assert/strict';
import test from 'node:test';
import { callGeminiGenerate } from '../api/_gemini.js';
import ocrSubs from '../api/ocr-subs.js';

const reply = (status, body) => ({ ok: status === 200, status, text: async () => JSON.stringify(body), json: async () => body });
const answer = (text) => reply(200, { candidates: [{ content: { parts: [{ text }] } }] });
const quota = (id, retryDelay = '27.4s') =>
  reply(429, {
    error: {
      code: 429,
      message: 'You exceeded your current quota.',
      details: [
        { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId: id }] },
        { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay },
      ],
    },
  });
const perDay = () => quota('GenerateRequestsPerDayPerProjectPerModel-FreeTier');
const busy = () => reply(503, { error: { message: 'high demand' } });
const perMinute = () => quota('GenerateRequestsPerMinutePerProjectPerModel-FreeTier');

/** Answer the calls to each model in turn, and count them. */
function mockModels(...replies) {
  const calls = [];
  console.log = () => {};
  globalThis.fetch = async (url) => {
    if (/\/models\?/.test(url)) return reply(200, { models: [] });
    calls.push(url.match(/models\/([^:]+)/)[1]);
    return replies[calls.length - 1]();
  };
  return calls;
}
const call = () => callGeminiGenerate({ apiKey: 'k', contents: [] }).then(() => null, (err) => err);

test('knows a used-up day from a busy minute', async () => {
  mockModels(perDay, perDay, perDay);
  let err = await call();
  assert.deepEqual([err.httpStatus, err.dailyQuota], [429, true]);

  mockModels(perDay, () => reply(404, {}), perDay);
  err = await call();
  assert.equal(err.dailyQuota, true);

  mockModels(perMinute, perDay, perDay);
  err = await call();
  assert.deepEqual([err.dailyQuota, err.retryAfterSeconds], [false, 28]);

  // Backups run out after a few calls, so only the preferred model's own trouble counts
  mockModels(busy, perDay, perDay);
  err = await call();
  assert.deepEqual([err.httpStatus, err.dailyQuota, err.retryAfterSeconds], [503, false, 0]);

  mockModels(perDay, busy, perDay);
  err = await call();
  assert.deepEqual([err.httpStatus, err.dailyQuota], [429, true]);

  mockModels(() => reply(429, { error: { message: 'Resource has been exhausted (e.g. check quota).' } }), perDay, perDay);
  err = await call();
  assert.equal(err.dailyQuota, false);
});

test('falls back to the next model and stops on a refused request', async () => {
  let calls = mockModels(() => reply(503, {}), () => answer('ok'));
  assert.deepEqual(await callGeminiGenerate({ apiKey: 'k', contents: [] }), { rawText: 'ok', model: calls[1] });
  calls = mockModels(() => reply(403, { error: { message: 'The caller does not have permission' } }));
  assert.equal((await call()).httpStatus, 403);
  assert.equal(calls.length, 1);
});

test('waits out an overloaded model, and leaves the backups alone if asked to', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = mockModels(busy, busy, busy, () => answer('ok'));
  const done = callGeminiGenerate({ apiKey: 'k', contents: [], busyRetries: 3 });
  for (let i = 0; i < 40; i++) {
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(500);
  }
  assert.equal((await done).rawText, 'ok');
  assert.equal(new Set(calls).size, 1);

  const only = mockModels(busy, () => answer('from a backup'));
  await assert.rejects(callGeminiGenerate({ apiKey: 'k', contents: [], useBackups: false }), { httpStatus: 503 });
  assert.equal(only.length, 1);
  mockModels(() => reply(404, {}), () => answer('from its successor'));
  const { rawText } = await callGeminiGenerate({ apiKey: 'k', contents: [], useBackups: false });
  assert.equal(rawText, 'from its successor');
});

test('a backup model that refuses the request never hides the real problem', async () => {
  const refuse = (message) => () => reply(400, { error: { message } });
  // 3.8 Flash refuses MINIMAL thinking, so it is asked again with LOW
  const bodies = [];
  const calls = mockModels(() => reply(503, {}), refuse('Thinking level is not supported for this model.'), () => answer('ok'));
  const send = globalThis.fetch;
  globalThis.fetch = (url, opts) => {
    if (opts?.body) bodies.push(JSON.parse(opts.body).generationConfig.thinkingConfig.thinkingLevel);
    return send(url, opts);
  };
  const { rawText } = await callGeminiGenerate({ apiKey: 'k', contents: [], disableThinking: true });
  assert.equal(rawText, 'ok');
  assert.deepEqual([calls[1] === calls[2], bodies], [true, ['MINIMAL', 'MINIMAL', 'LOW']]);

  mockModels(() => reply(503, {}), refuse('temperature is not supported'), refuse('temperature is not supported'));
  assert.equal((await call()).httpStatus, 503);
  mockModels(() => answer(''), refuse('temperature is not supported'), refuse('temperature is not supported'));
  assert.equal((await call()).httpStatus, 502);
});

async function ask(body) {
  process.env.GEMINI_API_KEY = 'k';
  const res = { status(code) { this.code = code; return this; }, json(payload) { this.payload = payload; return this; } };
  await ocrSubs({ method: 'POST', body: { videoId: 'JtK9c35l7Qs', startSeconds: 90, endSeconds: 180, ...body } }, res);
  return res;
}

const seconds = (from, texts) =>
  JSON.stringify({ answers: texts.map((t, i) => ({ at: `01:${String(from + i).padStart(2, '0')}`, t })) });

test('without captions, second by second sightings become cards', async () => {
  const seen = (texts) => seconds(30, [...texts, ...Array(30 - texts.length).fill('')]);
  mockModels(() => answer(seen(['', '回来啦', '回来啦', '你吃了吗', '你吃了嘛', ''])));
  assert.deepEqual((await ask({ endSeconds: 120 })).payload.lines, [
    { start: 91, dur: 2, text: '回来啦' },
    { start: 93, dur: 2, text: '你吃了吗' },
  ]);

  mockModels(() => answer(seen([])));
  assert.deepEqual((await ask({ endSeconds: 120 })).payload.lines, []);

  // Answers for a handful of seconds, or for another part of the video, must not pass as "nothing here"
  mockModels(() => answer(seconds(30, ['回来啦', '回来啦'])));
  assert.equal((await ask({ endSeconds: 120 })).code, 502);
  mockModels(() => answer(JSON.stringify({ answers: Array(30).fill({ at: '09:10', t: '回来啦' }) })));
  assert.equal((await ask({ endSeconds: 120 })).code, 502);

  mockModels(perDay, perDay, perDay);
  const spent = await ask();
  assert.deepEqual([spent.code, spent.payload.code], [429, 'DAILY_QUOTA']);
});

const cues = [[90.2, 91.4, 'Hurry!'], [91.4, 92.6, 'Careful!'], [93, 94.5, 'Hurry!'], [95, 96, "Let's go."], [97, 98, '(Office)']];
const askCues = (answers) => {
  mockModels(() => answer(JSON.stringify({ answers })));
  return ask({ cues });
};

test('with captions, every subtitle gets their exact times', async () => {
  const { payload } = await askCues([
    { n: 1, s: '01:30.2', en: 'Hurry!', t: '快点' },
    { n: 2, s: '01:31.4', en: 'Careful!', t: '小心' },
    { n: 3, s: '01:33.0', en: 'Hurry!', t: '快点' },
    { n: 4, s: '01:35.0', en: "Let's go.", t: '我们走吧' },
    { n: 5, s: '01:37.0', en: '(Office)', t: '' },
  ]);
  assert.deepEqual(payload.lines.map(({ start, text }) => [start, text]), [
    [90.2, '快点'],
    [91.4, '小心'],
    [93, '快点'],
    [95, '我们走吧'],
  ]);
});

test('a skipped subtitle never shifts the ones after it', async () => {
  const { payload } = await askCues([
    { n: 1, s: '01:30.2', en: 'Hurry!', t: '快点' },
    { n: 2, s: '01:33.0', en: 'Hurry!', t: '快点' },
    { n: 3, s: '01:35.0', en: "Let's go.", t: '我们走吧' },
    { n: 4, s: '01:37.0', en: '(Office)', t: '' },
  ]);
  assert.deepEqual(payload.lines.map(({ start, text }) => [start, text]), [[90.2, '快点'], [93, '快点'], [95, '我们走吧']]);

  assert.equal((await askCues([{ n: 1, s: '01:30.2', en: 'Hurry!', t: '快点' }])).code, 502);
});

test('a quick look returns one text per picture', async () => {
  mockModels(() => answer(JSON.stringify({ answers: [{ n: 2, t: '再见' }, { n: 1, t: 'Hello / 你好' }] })));
  const { payload } = await ask({ mode: 'look', moments: [100, 200, 300] });
  assert.deepEqual(payload.texts, ['Hello / 你好', '再见', '']);
});

test('refuses parts that are too long', async () => {
  mockModels(() => answer('{"answers":[]}'));
  assert.equal((await ask({ cues: [[0, 2, 'a'], [5000, 5002, 'b']] })).code, 400);
});
