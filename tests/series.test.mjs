import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readLists, wordsToAvoid } from '../scripts/lib/answers.mjs';
import { addToCatalog } from '../scripts/lib/catalog.mjs';
import { guessEpisode, makeId, planSeason } from '../scripts/lib/plan.mjs';
import { findVideos } from '../scripts/lib/youtube.mjs';
import { isReadingOff } from '../api/_gemini.js';
import { pickPhrases } from '../src/phrasePicker.js';
import { findEpisode } from '../src/series.js';

test('reads the series and the episode from a title', () => {
  const cases = [
    ['[MULTI SUB] Love Story in the 1970s EP16｜Chen Fei Yu & Sun Qian｜Watch Full Episode', 'Love Story in the 1970s', 16],
    ['【ENG SUB】Hidden Love EP05 | 偷偷藏不住 | Zhao Lusi', 'Hidden Love', 5],
    ['【FULL】藏海传 第03集 肖战', '藏海传', 3],
    ['FULL EP01：The Double | 墨雨云间', 'The Double', 1],
    ['难哄 The First Frost - Episode 7 (Bai Jingting)', '难哄 The First Frost', 7],
  ];
  for (const [title, series, num] of cases) assert.deepEqual(guessEpisode(title), { series, num });
  assert.equal(makeId('Love Story in the 1970s!'), 'love-story-in-the-1970s');
  assert.equal(makeId('难哄 The First Frost'), '难哄-the-first-frost');
});

test('a season is its episodes in order, without trailers and doubles', () => {
  const { plan, skipped } = planSeason([
    { videoId: 'trailer', title: 'Hidden Love Official Trailer', seconds: 90 },
    { videoId: 'two', title: 'Hidden Love EP02', seconds: 2700 },
    { videoId: 'one', title: 'Hidden Love EP01', seconds: 2700 },
    { videoId: 'again', title: 'Hidden Love EP02 HD', seconds: 2700 },
    { videoId: 'short', title: 'Hidden Love EP03', seconds: 300 },
  ]);
  assert.equal(plan.name, 'Hidden Love');
  assert.deepEqual(plan.episodes.map(({ num, videoId }) => [num, videoId]), [[1, 'one'], [2, 'two']]);
  assert.deepEqual(skipped.map(({ videoId }) => videoId), ['trailer', 'again', 'short']);
});

test('finds the videos on both kinds of playlist page', () => {
  const page = {
    a: [
      { playlistVideoRenderer: { videoId: 'old', title: { runs: [{ text: 'Old ' }, { text: 'page' }] }, lengthSeconds: '61' } },
      {
        lockupViewModel: {
          contentId: 'new',
          contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
          metadata: { lockupMetadataViewModel: { title: { content: 'New page' } } },
          contentImage: { badge: { text: '45:41' } },
        },
      },
      { lockupViewModel: { contentId: 'list', contentType: 'LOCKUP_CONTENT_TYPE_PLAYLIST' } },
    ],
  };
  assert.deepEqual(findVideos(page), [
    { videoId: 'old', title: 'Old page', seconds: 61 },
    { videoId: 'new', title: 'New page', seconds: 2741 },
  ]);
});

const stop = (hanzi, note = '') => ({ hanzi, pinyin: '', meaning: '', sentence: hanzi, note, timestamp: 2, lineStart: 1 });
const episode = (num, stops) => ({ videoId: `v${num}`, num, title: '', duration: 60, timingVersion: 1, lines: [], stops });

test('the catalog holds a season once, and only new episodes make it news', () => {
  const plan = { id: 'a', name: 'A' };
  const first = addToCatalog(null, plan, [episode(1, [stop('放弃'), stop('反正', 'tip')])], '2026-01-01');
  const both = addToCatalog({ series: [{ id: 'b', episodes: [] }, ...first.series] }, plan, [episode(1, [stop('放弃')])], '2026-02-02');
  assert.deepEqual(both.series.map(({ id }) => id), ['a', 'b']);
  assert.equal(both.series[0].updatedAt, '2026-01-01');
  const more = addToCatalog(first, plan, [episode(1, [stop('放弃')]), episode(2, [stop('放弃'), stop('同志')])], '2026-03-03');
  assert.equal(more.series[0].updatedAt, '2026-03-03');
  assert.equal(more.series[0].addedAt, '2026-01-01');
  assert.deepEqual(first.series[0].phrases.map(({ hanzi }) => hanzi), ['反正', '放弃']);
  assert.deepEqual(more.series[0].phrases.map(({ epNum, hanzi }) => epNum + hanzi), ['1放弃', '2同志']);
  assert.equal(findEpisode(more.series, 'v2').episode.num, 2);
  assert.equal(findEpisode(more.series, 'other'), null);
});

test('an episode gets another edition when something in it changes', () => {
  const editionOf = (ep) => addToCatalog(null, { id: 'a' }, [ep]).series[0].episodes[0].edition;
  const before = editionOf(episode(1, [stop('放弃')]));
  assert.equal(editionOf(episode(1, [stop('放弃')])), before);
  assert.notEqual(editionOf(episode(1, [stop('反正')])), before);
  assert.notEqual(editionOf({ ...episode(1, [stop('放弃')]), english: [{ start: 1, dur: 1, text: 'Hi' }] }), before);
});

test('a phrase comes back once at most, and not too soon', () => {
  const uses = new Map([['放弃', [1]], ['反正', [1, 9]], ['同志', [8]]]);
  assert.deepEqual([...wordsToAvoid(uses, 5)], ['放弃', '反正', '同志']);
  assert.deepEqual([...wordsToAvoid(uses, 10)], ['反正', '同志']);
});

test('lists of answers never contradict themselves', () => {
  const phrases = [{ hanzi: '放弃', meaning: 'give up' }, { hanzi: '反正', meaning: 'anyway' }];
  const written = {
    lists: [{ n: 1, right: ['Give up', 'quit', 'abandon', '放弃'], almost: ['stop', 'giving up'], wrong: ['to quit', 'keep going', 'renounce'] }],
  };
  const lookUp = () => ({ meaning: 'to renounce; to abandon' });
  assert.deepEqual(readLists('```json\n' + JSON.stringify(written) + '\n```', phrases, lookUp), {
    放弃: { right: ['give up', 'quit', 'abandon'], almost: ['stop'], wrong: ['keep going'] },
  });
});

test('episodes are only read outside the live site', () => {
  const before = { ...process.env };
  process.env.VERCEL_ENV = 'production';
  assert.equal(isReadingOff(), true);
  process.env.VERCEL_ENV = 'preview';
  assert.equal(isReadingOff(), false);
  process.env = before;
});

test('phrases that were picked before are used again without asking', async () => {
  const lexicon = {
    cedict: {},
    hsk: {},
    freq: {},
    toSimplified: (text) => text,
    lookupWord: (word) => (word.length > 1 ? { word, pinyin: 'x', meaning: `meaning of ${word}`, hskLevel: 3, freqRank: 500 } : null),
  };
  const texts = ['我们真的不能放弃', '他反正也吃不了', '你到底怎么回事', '这件事真了不起', '我赶紧回去看看', '大夫马上就来'];
  const lines = texts.map((text, i) => ({ start: i * 100, dur: 2, text }));
  const { stops } = await pickPhrases({
    lines,
    lexicon,
    targetCount: 5,
    minSpacingSeconds: 45,
    goodPicks: [{ word: '反正', meaning: 'anyway', note: 'Said a lot.' }],
  });
  assert.equal(stops.find(({ hanzi }) => hanzi === '反正')?.note, 'Said a lot.');
});
