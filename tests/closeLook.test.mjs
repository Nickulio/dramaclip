import assert from 'node:assert/strict';
import test from 'node:test';
import { planLooks, replaceRange, timeCards } from '../src/closeLook.js';

const card = (start, dur, text) => ({ start, dur, text });
const endOf = (c) => c.start + c.dur;

/** The subtitle in each of the eight pictures of the second from `at` on. */
const picturesAt = (truth, at) =>
  Array.from({ length: 8 }, (_, k) => truth.find((c) => at + k / 8 >= c.start && at + k / 8 < endOf(c))?.text || '');

/**
 * Answers like Gemini does. Mostly right, but now and then a card that comes up during a second is
 * seen in all eight pictures of it, or one that goes is seen to the end.
 */
const lookingAt = (truth, { asked = [], isLazy = () => false } = {}) => async (moments) => {
  asked.push(moments);
  return moments.map((at) => {
    const pictures = picturesAt(truth, at);
    return isLazy(at) ? pictures.map(() => pictures[7] || pictures[0]) : pictures;
  });
};

function assertTimed(cards, truth, off = 0.16) {
  assert.deepEqual(cards.map((c) => c.text), truth.map((c) => c.text));
  cards.forEach((c, i) => {
    assert.ok(Math.abs(c.start - truth[i].start) <= off, `${c.text} comes at ${c.start}, not ${truth[i].start}`);
    assert.ok(Math.abs(endOf(c) - endOf(truth[i])) <= off, `${c.text} goes at ${endOf(c)}, not ${endOf(truth[i])}`);
  });
}

const truth = [
  card(10.4, 1.9, '我妈妈去吃饭了'),
  card(12.3, 1.4, '让我和南南姐姐玩'),
  card(13.7, 1.1, '那就好'),
  card(17.6, 1.6, '帮忙看孩子呢'),
  card(19.2, 2.1, '我回个工作信息'),
];
const rough = [card(11, 1, truth[0].text), card(12, 2, truth[1].text), card(14, 1, truth[2].text), card(18, 1, truth[3].text), card(19, 2, truth[4].text)];

test('every card gets the moment it comes and the moment it goes', async () => {
  const cards = await timeCards(rough, lookingAt(truth), [0, 30]);
  assertTimed(cards, truth);
  // Cards that followed each other still do, and a gap stays a gap
  assert.equal(endOf(cards[0]).toFixed(2), cards[1].start.toFixed(2));
  assert.ok(endOf(cards[2]) < 15 && cards[3].start > 17.4);
});

test('looks again where a change seems to be right between two seconds', async () => {
  const asked = [];
  const cards = await timeCards(rough, lookingAt(truth, { asked, isLazy: Number.isInteger }), [0, 30]);
  assertTimed(cards, truth, 0.25);
  assert.ok(asked.flat().some((at) => at % 1 === 0.5));
  assert.ok(asked.every((moments) => moments.length <= 10));
  assert.equal(new Set(asked.flat()).size, asked.flat().length);
});

test('follows cards that were read far off, and finds ones that were never read', async () => {
  const early = truth.map((c) => card(Math.round(c.start - 1.6), 1, c.text));
  assertTimed(await timeCards(early, lookingAt(truth), [0, 30]), truth);
  const late = truth.map((c) => card(Math.round(c.start + 1.6), 1, c.text));
  assertTimed(await timeCards(late, lookingAt(truth), [0, 30]), truth);
  assertTimed(await timeCards(rough.filter((_, i) => i !== 1), lookingAt(truth), [0, 30]), truth);
});

test('keeps the text that was read at full size', async () => {
  const blurry = truth.map((c) => card(c.start, c.dur, c.text.replace('妈妈', '妈').replace('南南', '楠楠')));
  assertTimed(await timeCards(rough, lookingAt(blurry), [0, 30]), truth);
  // Unless it holds two cards in one
  const glued = [card(17, 4, '帮忙看孩子呢 我回个工作信息'), ...rough.slice(0, 3)].sort((a, b) => a.start - b.start);
  assertTimed(await timeCards(glued, lookingAt(truth), [0, 30]), truth);
  // A card that was half read while it faded in is not one of its own
  const fading = [...truth.slice(0, 3), card(17.2, 0.4, '孩子呢'), ...truth.slice(3)];
  assertTimed(await timeCards(rough, lookingAt(fading), [0, 30]), [...truth.slice(0, 3), card(17.2, 2, '帮忙看孩子呢'), truth[4]]);
});

test('leaves the lines alone when the pictures tell another story', async () => {
  assert.equal(await timeCards(rough, async (moments) => moments.map(() => Array(8).fill('')), [0, 30]), null);
  assert.equal(await timeCards(rough, async () => null, [0, 30]), null);
  assert.deepEqual(await timeCards([], lookingAt(truth), [0, 30]), []);
  await assert.rejects(timeCards(rough, async () => { throw new Error('used up'); }, [0, 30]));
});

test('ranges follow each other, cut in the pauses, and give the whole episode', async () => {
  const lines = Array.from({ length: 200 }, (_, i) => card(12 + i * 3 + (i % 9 === 0 ? 0 : 0.4 * (9 - (i % 9))), 1.7, `第${i}个字幕真的很长`));
  const ranges = planLooks(lines);
  assert.ok(ranges.every(([from, until]) => Number.isInteger(from) && until - from <= 60));
  assert.ok(ranges.every(([from], i) => i === 0 || from === ranges[i - 1][1]));
  assert.ok(ranges.slice(0, -1).every(([, cut]) => !lines.some((l) => l.start < cut && endOf(l) > cut)));
  assert.deepEqual(planLooks([]), []);
  // Long stretches without a word are skipped
  assert.deepEqual(planLooks([card(5, 2, '你好'), card(500, 2, '再见')]).map(([from, until]) => until - from <= 60), [true, true]);

  let timed = lines.map((l) => card(Math.round(l.start - 0.4), 2, l.text));
  const look = lookingAt(lines);
  let untimed = planLooks(timed);
  // In any order, as the learner may start anywhere
  for (const range of [untimed[3], ...untimed.filter((_, i) => i !== 3)]) {
    const cards = await timeCards(timed, look, range);
    untimed = untimed.filter((other) => other !== range);
    timed = replaceRange(timed, cards, range, untimed);
    timed.forEach((l, i) => assert.ok(i === 0 || l.start >= endOf(timed[i - 1]) - 0.01));
  }
  assertTimed(timed, lines);
});

test('a card at a cut is neither lost nor doubled', async () => {
  // Dialogue without a single pause, and rough times on the wrong side of the cut
  const lines = Array.from({ length: 80 }, (_, i) => card(i * 1.6 + 0.1, 1.6, `第${i}个字幕真的很长`));
  for (const off of [-0.8, 0, 0.8]) {
    let timed = lines.map((l) => card(Math.max(0, l.start + off), 1.6, l.text));
    let untimed = planLooks(timed);
    assert.ok(untimed.length > 1);
    for (const range of [...untimed].reverse()) {
      const cards = await timeCards(timed, lookingAt(lines), range);
      untimed = untimed.filter((other) => other !== range);
      timed = replaceRange(timed, cards, range, untimed);
    }
    assertTimed(timed, lines);
  }
});
