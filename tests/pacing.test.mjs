import test from 'node:test';
import assert from 'node:assert/strict';
import { describePacing } from '../src/pacing.js';

test('a long gap limits how many quizzes are promised', () => {
  const text = describePacing(30, 300);
  assert.match(text, /^About 9 quizzes in a 45-min episode, one every 5 min\./);
  assert.match(text, /no room for all 30/);
});

test('settings that fit together are described as they are', () => {
  assert.equal(describePacing(15, 90), 'About 15 quizzes in a 45-min episode, one every 3 min.');
  assert.equal(describePacing(30, 90), 'About 30 quizzes in a 45-min episode, one every 1.5 min.');
});
