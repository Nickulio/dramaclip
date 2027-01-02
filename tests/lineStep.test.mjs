import test from 'node:test';
import assert from 'node:assert/strict';
import { pauseBetween, stepLine } from '../src/lineStep.js';

const lines = [
  { start: 10, dur: 2 },
  { start: 12, dur: 3 }, // right after the first
  { start: 20, dur: 1 },
];

test('steps go to the line before and after', () => {
  assert.equal(stepLine(lines, 13, 1), lines[2]);
  assert.equal(stepLine(lines, 13, -1), lines[0]);
  assert.equal(stepLine(lines, 5, 1), lines[0]);
  assert.equal(stepLine(lines, 5, -1), lines[0]);
  assert.equal(stepLine(lines, 21, 1), undefined);
});

test('pressing quickly goes one line further every time', () => {
  // A jump lands 0.15 s before its line
  assert.equal(stepLine(lines, 20 - 0.15, -1), lines[1]);
  assert.equal(stepLine(lines, 12 - 0.15, -1), lines[0]);
  assert.equal(stepLine(lines, 10 - 0.15, 1), lines[1]);
});

test('a pause comes once at the end of each line, before the next subtitle', () => {
  const pauses = [];
  for (let t = 0; t < 30; t += 0.25) {
    const pause = pauseBetween(lines, t, t + 0.25);
    if (pause) pauses.push([pause.time, pause.line]);
  }
  assert.deepEqual(pauses, [[11.9, lines[0]], [14.9, lines[1]], [20.9, lines[2]]]);
});
