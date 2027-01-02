/** The data of the shows that are in the app: what was corrected by hand stays correct. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { at, catalogFile, loadWordCheck, readEpisodes, readJson, scenesFile } from '../scripts/lib/files.mjs';
import { findProblems, saysPhrase, wordsAround } from '../scripts/lib/words.mjs';

const { series } = readJson(catalogFile);
const episodes = readEpisodes();
const answers = readJson(at('public/data/answers.json'));
const isWord = loadWordCheck();
const stops = episodes.flatMap(({ videoId, stops: list }) => list.map((stop) => ({ ...stop, videoId })));
const nameOf = ({ videoId, hanzi }) => `${hanzi} in ${videoId}`;

const LEVELS = ['Easier', 'Medium', 'Harder'];
// The dictionary has these longer words too, but in their lines the phrase stands by itself
const ON_ITS_OWN = new Set(['剪头发', '添麻烦', '好家伙']);

test('every quiz phrase is in its sentence, and the sentence is a subtitle', () => {
  const linesOf = new Map(episodes.map(({ videoId, lines }) => [videoId, lines]));
  for (const stop of stops) {
    assert.ok(stop.sentence.includes(stop.hanzi), nameOf(stop));
    const line = linesOf.get(stop.videoId).find(({ start }) => Math.abs(start - stop.lineStart) < 0.02);
    // 妳 and 你 is the one difference there is
    assert.equal(line?.text.trim().replaceAll('妳', '你'), stop.sentence, nameOf(stop));
    assert.ok(stop.timestamp > stop.lineStart && stop.lineEnd > stop.lineStart, nameOf(stop));
  }
});

test('every quiz phrase has one syllable for each character', () => {
  for (const stop of stops) {
    const syllables = stop.pinyin.split(' ');
    const characters = [...stop.hanzi];
    const isErhua = characters.at(-1) === '儿' && syllables.length === characters.length - 1 && /r$/.test(syllables.at(-1));
    assert.ok(syllables.length === characters.length || isErhua, `${nameOf(stop)}: ${stop.pinyin}`);
    assert.match(stop.pinyin, /^[a-zāáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜü ]+$/, nameOf(stop));
  }
});

test('every quiz phrase has a short meaning, a translation and answers', () => {
  for (const stop of stops) {
    assert.ok(stop.meaning.length > 1 && stop.meaning.length <= 60, `${nameOf(stop)}: ${stop.meaning}`);
    assert.match(stop.sentenceTranslation, /^[^a-z].*[.?!:…"']$/, `${nameOf(stop)}: ${stop.sentenceTranslation}`);
    const { right = [], almost, wrong } = answers[stop.hanzi] || {};
    assert.ok(right.length >= 2 && almost && wrong, nameOf(stop));
  }
});

test('quiz phrases are whole words, and at least 90 seconds apart', () => {
  for (const { videoId, stops: list } of episodes) {
    const problems = findProblems(list, (word) => !ON_ITS_OWN.has(word) && isWord(word));
    assert.deepEqual(problems, [], videoId);
  }
});

test('a phrase that is cut out of a longer word is found', () => {
  const words = new Set(['年轻', '年轻人', '用来', '来找']);
  const has = (word) => words.has(word);
  assert.deepEqual(wordsAround('我们可以救两个年轻人', '年轻', has), ['年轻人']);
  assert.deepEqual(wordsAround('都用来找死吗', '用来', has), []);
  assert.equal(saysPhrase('我们可以救两个年轻人', { hanzi: '年轻', pinyin: 'nián qīng' }, has), false);
  assert.equal(saysPhrase('你还年轻', { hanzi: '年轻', pinyin: 'nián qīng' }, has), true);
  const close = [{ hanzi: '用来', sentence: '用来', timestamp: 10 }, { hanzi: '年轻', sentence: '年轻', timestamp: 90 }];
  assert.deepEqual(findProblems(close, has), ['用来 and 年轻 are only 80 seconds apart']);
});

test('the catalogue knows every show and episode', () => {
  const byId = new Map(episodes.map((episode) => [episode.videoId, episode]));
  for (const show of series) {
    for (const key of ['name', 'note', 'contentNote']) assert.ok(show[key], `${key} of ${show.id}`);
    assert.ok(show.genres.length > 0 && LEVELS.includes(show.difficulty), show.id);
    for (const { videoId, phraseCount, titleEn, about, difficulty } of show.episodes) {
      assert.equal(phraseCount, byId.get(videoId).stops.length, videoId);
      assert.ok(titleEn && about && LEVELS.includes(difficulty), videoId);
    }
  }
});

test('the scenes of a phrase are other lines that the shows really have', () => {
  const linesOf = new Map(episodes.map(({ videoId, lines }) => [videoId, new Map(lines.map(({ start, text }) => [start, text.trim()]))]));
  const scenes = readJson(scenesFile);
  const quizzed = new Map();
  for (const { hanzi, sentence } of stops) quizzed.set(hanzi, [...(quizzed.get(hanzi) || []), sentence]);
  assert.ok(Object.keys(scenes).length > quizzed.size * 0.8);
  for (const [hanzi, list] of Object.entries(scenes)) {
    assert.ok(quizzed.has(hanzi), `${hanzi} is no quiz phrase, run node scripts/build-scenes.mjs`);
    assert.ok(list.length > 0 && list.length <= 4, hanzi);
    for (const [videoId, start, line, english] of list) {
      assert.equal(linesOf.get(videoId)?.get(start), line, hanzi);
      assert.ok(line.includes(hanzi) && !quizzed.get(hanzi).includes(line) && typeof english === 'string', `${hanzi}: ${line}`);
    }
  }
  assert.ok(JSON.stringify(scenes).length < 300000);
});

test('no em-dashes anywhere', () => {
  for (const data of [series, answers, readJson(scenesFile), stops]) assert.doesNotMatch(JSON.stringify(data), /—/);
});
