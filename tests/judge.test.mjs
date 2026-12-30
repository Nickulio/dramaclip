import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decide, features, judge, judgeTogether, meaningPairs, scenePairs } from '../src/judge.js';
import * as weights from '../src/judgeWeights.js';

const list = { right: ['give up', 'quit', 'abandon', 'let go of'], almost: ['stop'], wrong: ['give back', 'put down'] };
const question = { answer: 'Throw in the towel.', meaning: 'to give up; to quit (a habit)', list, known: 'unsure' };

/** Lets the small AI say the same about every pair of a kind: [follows, contradicts]. */
function verdict(asked, says) {
  const pairs = asked.scene ? scenePairs(asked) : meaningPairs(asked);
  const replies = pairs.map(({ kind }) => says[kind.replace(/[<>]/, '')] || [0, 0]);
  return decide(judge(asked, features(asked, pairs, replies)), Boolean(asked.scene));
}

test('the small AI gets a handful of pairs, both ways round', () => {
  const pairs = meaningPairs(question);
  assert.equal(pairs.length, 14);
  assert.deepEqual(pairs[0].texts, ['It means "throw in the towel".', 'It means "to give up".']);
  assert.deepEqual(pairs[1].texts, [...pairs[0].texts].reverse());
  assert.ok(!pairs.some(({ texts }) => texts.join().includes('habit')));
});

test('a meaning that is only a note is still compared', () => {
  assert.deepEqual(meaningPairs({ answer: 'x', meaning: '(softens a question)' })[2].texts, ['x', 'softens a question']);
});

test('what the small AI says decides the verdict', () => {
  const yes = [0.98, 0.01];
  const no = [0.01, 0.97];
  assert.equal(verdict(question, { meaning: yes, plain: yes, right: yes, wrong: no }), 'correct');
  assert.equal(verdict(question, { meaning: no, plain: no, right: no, wrong: yes }), 'incorrect');
  const scene = 'Have you eaten? Not yet. Come on. Noodles are on me.';
  const kinds = (reply) => ({ scene: reply, piece: reply, sentence: reply });
  assert.equal(verdict({ answer: 'he buys her noodles', scene }, kinds(yes)), 'correct');
  assert.equal(verdict({ answer: 'she is mad at him', scene }, kinds(no)), 'incorrect');
});

test('the tutor can tip a verdict', () => {
  for (const asked of [question, { answer: 'he pays', scene: 'Noodles are on me.' }]) {
    assert.equal(decide(judgeTogether(asked, [0.4, 0.25, 0.35], [5, 1, -4])), 'correct');
    assert.equal(decide(judgeTogether(asked, [0.35, 0.25, 0.4], [-5, -3, 2])), 'incorrect');
  }
});

test('a toss-up is left to the learner', () => {
  assert.equal(decide([0.4, 0.2, 0.4]), 'unsure');
  assert.equal(decide([0.1, 0.8, 0.1]), 'close');
  assert.equal(decide([0.3, 0.12, 0.58]), 'incorrect');
  assert.equal(decide([0.3, 0.12, 0.58], true), 'unsure'); // there are many good ways to sum up a scene
});

test('the learned numbers fit together', () => {
  for (const [name, { mean, sd, a, b, c, d }] of Object.entries(weights)) {
    const width = b ? b.length : mean.length;
    assert.equal(sd.length, mean.length, name);
    if (b) assert.equal(a.length, mean.length * width, name);
    assert.equal(c.length, 3 * width, name);
    assert.equal(d.length, 3, name);
    assert.ok([mean, sd, a || [], b || [], c, d].flat().every(Number.isFinite), name);
    assert.ok(sd.every((value) => value > 0), name);
  }
});
