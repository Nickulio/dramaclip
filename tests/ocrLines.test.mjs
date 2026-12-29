// Run with: node --test
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cardsFromSeconds,
  closeUp,
  mergeOcrLines,
  normalizeChunkLines,
  parseTimestampValue,
  repairAndParseJson,
} from '../src/ocrLines.js';

const line = (s, e, t) => ({ s, e, t });
const texts = (lines) => lines.map((l) => l.text);
const starts = (lines) => lines.map((l) => l.start);
function assertClean(lines) {
  lines.forEach((l, i) => {
    assert.ok(l.dur > 0, `no time on screen: ${JSON.stringify(l)}`);
    const next = lines[i + 1];
    if (next) assert.ok(l.start + l.dur <= next.start + 1e-6, `overlap: ${JSON.stringify([l, next])}`);
  });
}

test('reads every way the model writes a time', () => {
  for (const v of [125.4, '125.4', '125.4s', '02:05.4', '02:05,4', '0:02:05.4']) assert.equal(parseTimestampValue(v), 125.4);
  for (const v of ['', null, undefined, 'abc', '1:2:3:4', '02:']) assert.ok(Number.isNaN(parseTimestampValue(v)));
});

test('tells episode time from clip time, even when every line sits near the clip start', () => {
  assert.deepEqual(starts(normalizeChunkLines([line('01:32.0', '01:34.0', '回来啦')], 90, 180)), [92]);
  assert.deepEqual(starts(normalizeChunkLines([line('01:31', '01:33', '回来啦'), line('01:34', '01:35', '哎周叔')], 90, 180)), [91, 94]);
  assert.deepEqual(starts(normalizeChunkLines([line('01:28', '01:29.5', '回来啦')], 90, 180)), [178]);
  assert.deepEqual(starts(normalizeChunkLines([line('00:05', '00:06', '好'), line('01:28', '01:29', '走吧')], 90, 180)), [95, 178]);
  assert.deepEqual(starts(normalizeChunkLines([line('60:10', '60:12', '好的')], 3600, 3690)), [3610]);
  assert.deepEqual(starts(normalizeChunkLines([line('1:00:10', '1:00:12', '好的')], 3600, 3690)), [3610]);
});

test('drops what the clip could not have shown', () => {
  const lines = normalizeChunkLines(
    [line('00:45', '00:46', '幻觉'), line('02:00', '02:02', '你好'), line('02:58', '03:04', '走吧'), line('03:04', '03:06', '下一段')],
    90,
    180
  );
  assert.deepEqual(texts(lines), ['你好', '走吧']);
  assert.ok(lines[1].start + lines[1].dur <= 180);
});

test('separates cards that were joined into one entry', () => {
  const lines = normalizeChunkLines([line('02:00', '02:07', '在这个阳光明媚的日子里 我们迎来了机电二厂与江棉一厂的 篮球友谊赛')], 90, 180);
  assert.deepEqual(texts(lines), ['在这个阳光明媚的日子里', '我们迎来了机电二厂与江棉一厂的', '篮球友谊赛']);
  assertClean(lines);
  assert.equal(lines[0].start, 120);
  // A short line with a pause in it is one card
  assert.deepEqual(texts(normalizeChunkLines([line('02:00', '02:03', '没关系 我们慢慢来')], 90, 180)), ['没关系 我们慢慢来']);
  // Nothing to split at: still short cards, and no character lost
  const long = '他们用饱满的热情和昂扬的斗志向我们传达团结一致永不言败的体育精神';
  const parts = normalizeChunkLines([line('02:10', '02:20', long)], 90, 180);
  assert.equal(texts(parts).join(''), long);
  assert.ok(parts.length >= 2 && parts.every((l) => l.text.length <= 16));
});

test('closes up answers with a space between all characters', () => {
  // Real answers for a whole scene of Meet Yourself
  const scene = ['我 妈 妈 去 吃 饭 了', '果 然', '你 这 话 在 这 说 合 适 吗', '1 6 0 3 不 能 卖', '妈', '您 好  您 的 房 卡'];
  const closed = ['我妈妈去吃饭了', '果然', '你这话在这说合适吗', '1603不能卖', '妈', '您好 您的房卡'];
  const seconds = scene.map((t, i) => ({ at: `18:${10 + 2 * i}`, t }));
  assert.deepEqual(cardsFromSeconds(seconds).map(({ t }) => t), closed);
  assert.deepEqual(texts(normalizeChunkLines(scene.map((t, i) => line(1090 + 2 * i, 1092 + 2 * i, t)), 1080, 1170)), closed);
  // Saved before this was noticed
  const saved = scene.slice(0, 3).map((text, i) => ({ start: 1090 + 2 * i, dur: 2, text }));
  assert.deepEqual(texts(mergeOcrLines(saved)), closed.slice(0, 3));

  // From The Truth Within: nearly all, and a slip into Polish
  assert.deepEqual(closeUp(['你 怎么 来 了', '我 是 河 城市 公 安 局', '跟 mnie 一点关系都没有']), [
    '你怎么来了',
    '我是河城市公安局',
    '跟我一点关系都没有',
  ]);

  // Ordinary answers keep the gaps they have
  const plain = ['没事 您穿着短裙不方便', '妈 爸', '好 谢谢', '701房 明白', '来 来 来'];
  assert.deepEqual(texts(normalizeChunkLines(plain.map((t, i) => line(100 + 3 * i, 102 + 3 * i, t)), 90, 180)), plain);
});

test('gives cards that share a whole second their own turn', () => {
  const lines = normalizeChunkLines(
    [line('02:05', '02:06', '费霓'), line('02:05', '02:06', '林梅'), line('02:05', '02:07', '周叔'), line('02:06', '02:08', '你们都来了')],
    90,
    180
  );
  assertClean(lines);
  assert.equal(lines.length, 4);
  assert.ok(lines.every((l) => l.dur >= 0.3));
});

test('keeps one copy when the model repeats itself or two parts meet inside a card', () => {
  assert.equal(normalizeChunkLines(Array.from({ length: 40 }, () => line('02:05', '02:07', '加油')), 90, 180).length, 1);
  for (const [a, b] of [
    [{ start: 88.5, dur: 1.5 }, { start: 90, dur: 1.5 }],
    [{ start: 88.5, dur: 3.5 }, { start: 90, dur: 2 }],
    [{ start: 88, dur: 1 }, { start: 90, dur: 2 }],
  ]) {
    const merged = mergeOcrLines([{ ...b, text: '你到底想说什么' }, { ...a, text: '你到底想说什么' }]);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].start, a.start);
    assert.equal(merged[0].start + merged[0].dur, b.start + b.dur);
  }
});

test('closes tiny gaps, keeps real ones, and keeps durations believable', () => {
  const [a, b, c] = mergeOcrLines([
    { start: 10, dur: 1.8, text: '你怎么才来啊' },
    { start: 12, dur: 60, text: '我不是故意的' },
    { start: 40, dur: 0.1, text: '反正他也吃不了' },
  ]);
  assert.equal(a.start + a.dur, 12);
  assert.ok(b.dur < 7);
  assert.ok(c.dur > 1.2);
});

test('saves whole entries from a cut-off or messy answer', () => {
  const good = '{"s":"02:05","e":"02:07","t":"他说\\"走\\"，{好}"}';
  for (const raw of [
    `{"lines":[${good},{"s":"02:08","e":"02:09","t":"再`,
    `{"lines":[{"e":"02:07","t":"他说\\"走\\"，{好}","s":"02:05"},{"e":"02`,
    `{"lines":[${good},]}`,
    `Here you go:\n\`\`\`json\n{"lines":[${good}]}\n\`\`\`\nDone`,
  ]) {
    const { lines } = repairAndParseJson(raw);
    assert.equal(lines.length, 1);
    assert.deepEqual(normalizeChunkLines(lines, 90, 180), [{ start: 125, dur: 2, text: '他说"走"，{好}' }]);
  }
  assert.throws(() => repairAndParseJson('{"lines":['));
  assert.throws(() => repairAndParseJson(''));
  for (const junk of [null, undefined, 'x', {}, [null, {}, 5, { s: null, t: '好' }, { s: '02:01', t: null }, line('02:01', '02:02', 'Hello')]]) {
    assert.deepEqual(normalizeChunkLines(junk, 90, 180), []);
  }
});

test('whatever comes in, cards come out in order, inside the clip, never overlapping', () => {
  let seed = 7;
  const rand = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const words = ['好', '加油', '回来啦', '没关系 我们慢慢来', '在这个阳光明媚的日子里我们迎来了机电二厂', '你去哪 我不知道 你问他 他也不知道 那就算了吧 走'];
  for (let round = 0; round < 3000; round++) {
    const from = 90 * rand(40);
    const raw = Array.from({ length: 1 + rand(40) }, () => {
      const s = from + rand(95) - 2;
      return { s, e: s + rand(5) - 1, t: words[rand(words.length)] };
    });
    const lines = normalizeChunkLines(raw, from, from + 90);
    assertClean(lines);
    assert.ok(lines.every((l) => l.start >= from && l.start < from + 90 + 1e-6));
    assertClean(mergeOcrLines(lines)); // The app merges the parts again on the device
  }
});
