import assert from 'node:assert/strict';
import test from 'node:test';
import { buildCues, cardsFromReading, matchToScreen, planParts, snapToCues } from '../src/captionClock.js';

const line = (start, end, text) => ({ start, dur: end - start, text });
const spans = (cards) => cards.map(({ start, dur, text }) => [start, Number((start + dur).toFixed(2)), text]);

test('cues follow the captions and skip songs', () => {
  const cues = buildCues([line(1, 2, 'Hi'), line(2, 9, '♪ la la ♪'), line(10, 12, 'Line'), line(10.02, 13, '(Sign)'), line(12.5, 14, 'Next')]);
  assert.deepEqual(cues, [[1, 2, 'Hi'], [10, 12.5, 'Line / (Sign)'], [12.5, 14, 'Next']]);
});

test('a Chinese track keeps its own times and borrows the translation', () => {
  const cues = buildCues([line(1, 2, '你好'), line(2.1, 4, '再见')], [line(0.9, 2.05, 'Hello'), line(2.1, 3, 'Good'), line(3, 4, 'bye')]);
  assert.deepEqual(cues, [[1, 2, 'Hello'], [2.1, 4, 'Good bye']]);
});

test('parts stay short and never include long stretches without dialogue', () => {
  const cues = [...Array(60)].map((_, i) => [i * 3, i * 3 + 2, 'x']).concat([[1000, 1002, 'x']]);
  const parts = planParts(cues);
  assert.equal(parts.flatMap((p) => p.cues).length, 61);
  assert.ok(parts.every((p) => p.end - p.start <= 90 && p.cues.length <= 45));
  assert.deepEqual([parts.at(-1).start, parts.at(-1).end], [1000, 1002]);
});

test('cards take the exact caption times', () => {
  const cues = [[1.25, 2.5, ''], [2.5, 4, ''], [6, 7, '']];
  assert.deepEqual(spans(cardsFromReading(cues, ['你好', '', '再见']) ), [[1.25, 2.6, '你好'], [6, 7.1, '再见']]);
});

test('two cards in one caption share its time, and one card can span two captions', () => {
  assert.deepEqual(spans(cardsFromReading([[10, 14, '']], ['主任 / 刚才咱们在球场上'])), [
    [10, 11, '主任'],
    [11, 14.1, '刚才咱们在球场上'],
  ]);
  assert.deepEqual(spans(cardsFromReading([[1, 2, ''], [2.1, 3, '']], ['我们走吧', '我们走吧'])), [[1, 3.1, '我们走吧']]);
});

test("a neighbour's subtitle does not show up twice", () => {
  const cards = cardsFromReading([[1, 3, ''], [3, 5, '']], ['主任 / 拍了很多照片', '拍了很多照片']);
  assert.deepEqual(spans(cards), [[1, 3, '主任'], [3, 5.1, '拍了很多照片']]);
});

test('a track translated back from English is told apart from the real one', () => {
  const screen = [{ start: 10, dur: 1, text: '到站了' }, { start: 20, dur: 1, text: '江棉一厂' }];
  assert.equal(matchToScreen([line(9.5, 12, '到站了'), line(19.5, 22, '江棉一厂')], screen), 1);
  assert.ok(matchToScreen([line(9.5, 12, '我们到了'), line(19.5, 22, '江城第一纺织厂')], screen) < 0.8);
});

test('late captions fix the times but never touch the words', () => {
  const texts = ['你好', '今天真冷', '我们回家吧', '快点', '等等我', '好的'];
  const cues = texts.map((_, i) => [i * 2.5 + 0.4, i * 2.5 + 2.1, `English ${i}`]);
  const rough = texts.map((text, i) => ({ start: Math.round(i * 2.5), dur: 2, text }));
  const snapped = snapToCues(rough, cues);
  assert.deepEqual(snapped.map((c) => c.text), texts);
  assert.deepEqual(snapped.map((c) => c.start), cues.map(([start]) => start));
  assert.equal(snapToCues(rough, []), rough);
});
