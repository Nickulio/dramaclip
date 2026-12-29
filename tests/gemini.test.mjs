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

/** Let the waits in a call pass at once. */
async function passTime(t, promise) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let isDone = false;
  const done = promise().finally(() => (isDone = true));
  done.catch(() => {});
  while (!isDone) {
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(500);
  }
  t.mock.timers.reset();
  return done;
}

test('waits out an overloaded model', async (t) => {
  const calls = mockModels(busy, busy, busy, () => answer('ok'));
  const { rawText } = await passTime(t, () => callGeminiGenerate({ apiKey: 'k', contents: [], busyRetries: 3 }));
  assert.equal(rawText, 'ok');
  assert.equal(new Set(calls).size, 1);
});

test('no answer in time counts as overloaded too', async (t) => {
  const hang = (url, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
  let asked = 0;
  mockModels();
  globalThis.fetch = (url, opts) => (++asked < 3 ? hang(url, opts) : answer('ok'));
  const { rawText } = await passTime(t, () =>
    callGeminiGenerate({ apiKey: 'k', contents: [], models: ['slow a', 'slow b'], busyRetries: 2, perAttemptTimeoutMs: 5000 })
  );
  assert.deepEqual([rawText, asked], ['ok', 3]);
});

test('models that are equally good take over from each other', async (t) => {
  const ask = (models, more) => callGeminiGenerate({ apiKey: 'k', contents: [], models, ...more });
  let calls = mockModels(busy, () => answer('from b'));
  assert.deepEqual(await ask(['a', 'b']), { rawText: 'from b', model: 'b' });
  assert.deepEqual(calls, ['a', 'b']);

  // The one that was overloaded a moment ago waits its turn
  calls = mockModels(() => answer('ok'));
  await ask(['a', 'b']);
  assert.deepEqual(calls, ['b']);

  calls = mockModels(busy, busy, busy, () => answer('ok'));
  await passTime(t, () => ask(['c', 'd'], { busyRetries: 5 }));
  assert.deepEqual(calls, ['c', 'd', 'c', 'd']);

  // With one used up for today the other can still help, now or in a few minutes
  mockModels(perDay, () => answer('ok'));
  assert.equal((await ask(['e', 'f'])).model, 'f');
  mockModels(perDay, busy);
  await assert.rejects(ask(['g', 'h']), { httpStatus: 503, dailyQuota: false });
  mockModels(perDay, perDay);
  await assert.rejects(ask(['i', 'j']), { httpStatus: 429, dailyQuota: true });

  // The tiny free quota of the big models is only for the day the small ones are gone
  calls = mockModels(busy, busy);
  await assert.rejects(ask(['k', 'l']), { httpStatus: 503 });
  assert.equal(calls.length, 2);
  mockModels(() => reply(404, {}), () => reply(404, {}), () => answer('from a successor'));
  assert.equal((await ask(['m', 'n'])).rawText, 'from a successor');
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

test('spaces between all characters are closed up with captions too', async () => {
  const { payload } = await askCues([
    { n: 1, s: '01:30.2', en: 'Hurry!', t: '快 点' },
    { n: 2, s: '01:31.4', en: 'Careful!', t: '小 心' },
    { n: 3, s: '01:33.0', en: 'Hurry!', t: '快 点 / 走 啊' },
    { n: 4, s: '01:35.0', en: "Let's go.", t: '我 们 走 吧' },
    { n: 5, s: '01:37.0', en: '(Office)', t: '' },
  ]);
  assert.deepEqual(payload.lines.map(({ text }) => text), ['快点', '小心', '快点', '走啊', '我们走吧']);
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

test('a close look returns every picture of every clip', async () => {
  const pictures = (n, texts) => ({ n, ...Object.fromEntries(texts.map((t, i) => [`p${i + 1}`, t])) });
  const change = [...Array(3).fill('你好'), ...Array(5).fill('我 们 走 吧')];
  mockModels(() => answer(JSON.stringify({ answers: [pictures(2, Array(8).fill('')), pictures(1, change)] })));
  let sent;
  const send = globalThis.fetch;
  globalThis.fetch = (url, opts) => {
    if (opts?.body) sent = JSON.parse(opts.body);
    return send(url, opts);
  };
  const { payload } = await ask({ mode: 'time', moments: '100,200.5' });
  assert.deepEqual(payload.texts, [[...Array(3).fill('你好'), ...Array(5).fill('我们走吧')], Array(8).fill('')]);
  // One second each, from half a second too
  const clips = sent.contents[0].parts.filter((part) => part.videoMetadata).map((part) => part.videoMetadata);
  assert.deepEqual(clips, [
    { startOffset: '100s', endOffset: '101s', fps: 8 },
    { startOffset: '200.5s', endOffset: '201.5s', fps: 8 },
  ]);

  mockModels(() => answer(JSON.stringify({ answers: [pictures(1, change)] })));
  assert.equal((await ask({ mode: 'time', moments: [100, 200] })).code, 502);
});

test('refuses parts that are too long, and looks at nothing', async () => {
  mockModels(() => answer('{"answers":[]}'));
  assert.equal((await ask({ cues: [[0, 2, 'a'], [5000, 5002, 'b']] })).code, 400);
  assert.equal((await ask({ mode: 'time', moments: '' })).code, 400);
  assert.equal((await ask({ mode: 'look' })).code, 400);
});
