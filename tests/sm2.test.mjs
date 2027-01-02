import assert from 'node:assert/strict';
import { test } from 'node:test';
import { computeNextSM2 } from '../src/sm2.js';

const evening = (date) => new Date(2026, 9, date, 21, 15).getTime(); // from October on, across a change of the clock
const daysUntil = (card, now) => Math.round((new Date(card.dueAt).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 864e5);

/** Answers a card on the day it is due, one answer after the other, and tells how long each wait was. */
function study(answers) {
  let day = 1;
  let card = null;
  return answers.map((rating) => {
    const now = evening(day);
    assert.ok(!card || card.dueAt <= now, 'it is due by then');
    card = computeNextSM2(card, rating, now);
    const wait = daysUntil(card, now);
    if (wait > 0) assert.equal(new Date(card.dueAt).getHours(), 4);
    day += wait;
    return wait;
  });
}

test('over the weeks right answers wait longer and longer', () => {
  assert.deepEqual(study(['good', 'good', 'good', 'good', 'good']), [1, 6, 15, 38, 95]);
});

test('almost right comes back sooner than right, but still later each time', () => {
  const almost = study(['hard', 'hard', 'hard', 'hard', 'hard']);
  assert.deepEqual(almost, [1, 2, 3, 4, 5]);
  const mixed = study(['good', 'good', 'hard', 'good']);
  assert.deepEqual(mixed.slice(0, 3), [1, 6, 7]);
  assert.ok(mixed[3] > 7 && mixed[3] < 38);
});

test('a missed one is due at once, starts over, and grows slower than before', () => {
  const waits = study(['good', 'good', 'good', 'again', 'good', 'good', 'good']);
  assert.deepEqual(waits.slice(0, 6), [1, 6, 15, 0, 1, 6]);
  assert.ok(waits[6] < 15 && waits[6] > 6);
  const often = study(Array(12).fill('again').concat('good', 'good', 'good'));
  assert.deepEqual(often.slice(-3), [1, 6, 8]); // never so hard that it stops growing
});

test('practice before it is due changes nothing, and a miss does', () => {
  const learned = computeNextSM2(computeNextSM2(null, 'good', evening(1)), 'good', evening(2));
  const early = computeNextSM2(learned, 'good', evening(4));
  assert.equal(early.dueAt, learned.dueAt);
  assert.equal(early.intervalDays, learned.intervalDays);
  assert.equal(computeNextSM2(learned, 'again', evening(4)).dueAt, evening(4));
});
