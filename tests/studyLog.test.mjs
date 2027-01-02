import test from 'node:test';
import assert from 'node:assert/strict';
import { formatMinutes, summarize } from '../src/studyLog.js';

test('the week ends today, empty days included, and older days only count in the totals', () => {
  const log = { '2026-12-01': { seconds: 600, right: 1 }, '2026-12-31': { seconds: 90, right: 3, almost: 1 }, '2027-01-01': { seconds: 30, missed: 1 } };
  const { week, total, answers, accuracy } = summarize(log, new Date(2027, 0, 1, 23, 30));
  assert.deepEqual(week.map((day) => day.seconds), [0, 0, 0, 0, 0, 90, 30]);
  assert.equal(total.seconds, 720);
  assert.equal(answers, 6);
  assert.equal(accuracy, 67);
});

test('nothing studied yet has no accuracy', () => {
  assert.equal(summarize({}).accuracy, null);
  assert.equal(formatMinutes(3900), '1 h 5 min');
  assert.equal(formatMinutes(100), '2 min');
});
