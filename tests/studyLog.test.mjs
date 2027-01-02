import test from 'node:test';
import assert from 'node:assert/strict';
import { describeGoal, formatMinutes, summarize } from '../src/studyLog.js';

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

test('the daily goal counts whole minutes and never goes over the top', () => {
  assert.deepEqual(describeGoal(0, 10), { percent: 0, progress: '0 of 10 min', message: 'Any few minutes count.' });
  assert.equal(describeGoal(599, 10).message, 'One more minute if you feel like it.');
  assert.equal(describeGoal(300, 10).percent, 50);
  assert.deepEqual(describeGoal(1500, 10), { percent: 100, progress: '25 min', message: 'Goal reached. Anything more is a bonus.' });
});
