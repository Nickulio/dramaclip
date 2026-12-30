import assert from 'node:assert/strict';
import { test } from 'node:test';
import { joinSpeech, listen } from '../src/listen.js';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A browser that plays back a script: each session is a list of [after ms, words] and then ends by itself. */
function fakeRecognition(sessions) {
  const started = [];
  return class {
    static started = started;
    start() {
      const script = sessions[started.length] || [];
      started.push(this);
      this.timers = script.map(([at, words]) =>
        setTimeout(() => {
          if (words === null) this.onend?.();
          else if (words.startsWith('!')) this.onerror?.({ error: words.slice(1) });
          else this.onresult?.({ results: [[{ transcript: words }]] });
        }, at)
      );
    }
    abort() {
      this.timers.forEach(clearTimeout);
    }
  };
}

function run(sessions, options = {}) {
  const Recognition = fakeRecognition(sessions);
  const texts = [];
  return new Promise((resolve) => {
    const startedAt = Date.now();
    listen(Recognition, {
      silenceMs: 200,
      firstWordsMs: 500,
      onText: (text) => texts.push(text),
      onEnd: (reason) => resolve({ reason, text: texts.at(-1) || '', ms: Date.now() - startedAt, sessions: Recognition.started.length }),
      ...options,
    });
  });
}

test('a pause that makes the browser give up does not end the answer', async () => {
  const { reason, text, sessions } = await run([
    [[320, 'he wants'], [350, null]],
    [[120, 'to give up'], [340, null]],
    [],
  ]);
  assert.equal(reason, 'done');
  assert.equal(text, 'he wants to give up');
  assert.ok(sessions >= 2);
});

test('stops after the silence, counted from the last word', async () => {
  const { ms } = await run([[[50, 'give'], [200, 'give up']]]);
  assert.ok(ms >= 390 && ms < 520, `stopped after ${ms}ms`);
});

test('says why nothing was written down', async () => {
  assert.equal((await run([[]])).reason, 'nothing');
  assert.equal((await run([[[20, '!no-speech'], [30, null]], [[310, null]], []])).reason, 'nothing');
  assert.equal((await run([[[20, '!not-allowed']]])).reason, 'denied');
  assert.equal((await run([[[20, '!network']]])).reason, 'unavailable');
});

test('stopping by hand is silent and final', async () => {
  let ended = false;
  const Recognition = fakeRecognition([[[50, 'hello'], [80, null]]]);
  const stop = listen(Recognition, { silenceMs: 60, firstWordsMs: 200, onText() {}, onEnd: () => (ended = true) });
  await wait(20);
  stop();
  await wait(250);
  assert.equal(ended, false);
  assert.equal(Recognition.started.length, 1);
});

test('phones that repeat themselves do not double the answer', () => {
  assert.equal(joinSpeech(['he', 'he wants', 'He wants to give up']), 'He wants to give up');
  assert.equal(joinSpeech(['he left', ' because he was angry']), 'he left because he was angry');
});
