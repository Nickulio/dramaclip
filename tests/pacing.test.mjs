import test from 'node:test';
import assert from 'node:assert/strict';
import { describePacing, spaceOut } from '../src/pacing.js';

test('a long gap limits how many quizzes are promised', () => {
  const text = describePacing(30, 300);
  assert.match(text, /^About 9 quizzes in a 45-min episode, one every 5 min\./);
  assert.match(text, /no room for all 30/);
});

test('settings that fit together are described as they are', () => {
  assert.equal(describePacing(15, 90), 'About 15 quizzes in a 45-min episode, one every 3 min.');
  assert.equal(describePacing(30, 90), 'About 30 quizzes in a 45-min episode, one every 1.5 min.');
});

test('quizzes are never closer than the gap, and fewer of them cover the whole episode', () => {
  const stops = [300, 40, 83, 600, 900, 1200, 1500, 1800].map((timestamp) => ({ timestamp }));
  const times = (...args) => spaceOut(stops, ...args).map(({ timestamp }) => timestamp);
  assert.deepEqual(times(15, 90), [40, 300, 600, 900, 1200, 1500, 1800]);
  assert.deepEqual(times(3, 90), [40, 600, 1200]);
  assert.deepEqual(times(15, 600), [40, 900, 1500]);
  assert.deepEqual(spaceOut([], 5, 90), []);
});
