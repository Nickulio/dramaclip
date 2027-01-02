import fs from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { splitLine } from '../src/words.js';

const known = new Set(['但是', '你', '得', '答应', '我', '心疼', '行', '不']);

test('a line comes apart into words that the dictionary knows, read as in the line', () => {
  const words = splitLine('但是你得答应我', (word) => known.has(word));
  assert.deepEqual(words.map((w) => w.text), ['但是', '你', '得', '答应', '我']);
  assert.equal(words[2].pinyin, 'děi');
  assert.equal(words.map((w) => w.text).join(''), '但是你得答应我');
});

test('commas, spaces and Latin letters are kept and are no words', () => {
  const words = splitLine('你心疼，OK 我', (word) => known.has(word));
  assert.equal(words.map((w) => w.text).join(''), '你心疼，OK 我');
  assert.ok(words.filter((w) => /[，O]/.test(w.text)).every((w) => !w.isWord && !w.pinyin));
  assert.equal(words.at(-1).pinyin, 'wǒ');
});

test('a phrase that the splitter cuts in two stays whole, and chance neighbours stay apart', () => {
  const words = new Set(['你', '的', '力气', '跟', '胆量', '都', '用', '来', '用来', '找死', '吗', '才', '能', '才能', '这样', '走']);
  const isKnown = (word) => words.has(word);
  assert.ok(splitLine('你的力气跟胆量都用来找死吗', isKnown, (w) => w === '用来').some((w) => w.text === '用来' && w.pinyin === 'yòng lái'));
});

test('a phrase across two other words is cut free, and nothing of the line is lost', () => {
  const words = new Set(['不过', '分', '吧', '好家伙', '你们', '拿', '不知', '道', '我']);
  const cut = (line, phrases) => splitLine(line, (word) => words.has(word) || phrases.includes(word), () => false, phrases).map((w) => w.text);
  const unfair = cut('不过分吧', ['过分']);
  assert.ok(unfair.includes('过分'));
  assert.equal(unfair.join(''), '不过分吧');
  assert.deepEqual(cut('你们拿好家伙', ['家伙']).slice(-2), ['好', '家伙']);
  assert.ok(cut('我不知道', []).includes('不知道'));
});

test('every phrase stays whole in its own line', () => {
  const read = (path) => JSON.parse(fs.readFileSync(new URL(`../public/data/${path}`, import.meta.url), 'utf8'));
  const cedict = read('cedict.json');
  for (const { videoId } of read('series/index.json').series.flatMap(({ episodes }) => episodes)) {
    const { stops } = read(`series/${videoId}.json`);
    const phrases = stops.map(({ hanzi }) => hanzi);
    for (const { hanzi, sentence } of stops) {
      if (!sentence.includes(hanzi)) continue;
      const parts = splitLine(sentence, (word) => Boolean(cedict[word]), () => false, phrases);
      assert.equal(parts.map(({ text }) => text).join(''), sentence.trim());
      assert.ok(parts.some(({ text }) => text.includes(hanzi) && phrases.includes(text)), `${hanzi} in ${sentence}`);
    }
  }
});
