import assert from 'node:assert/strict';
import test from 'node:test';
import { countMastery } from '../src/mastery.js';

test('counts a word once, as known or as on its way', () => {
  const hsk = { 你: 1, 好: 1, 用来: 2, 实在: 4 };
  const deck = [{ word: '好', intervalDays: 30 }, { word: '用来', intervalDays: 6 }, { word: '你', intervalDays: 0 }, { word: '老铁' }];
  const levels = countMastery(hsk, ['你', '反正'], deck);
  assert.deepEqual(levels[0], { level: 1, total: 2, known: 2, learning: 0 });
  assert.deepEqual(levels[1], { level: 2, total: 1, known: 0, learning: 1 });
  assert.deepEqual(levels[5], { level: 6, total: 0, known: 0, learning: 0 });
});
