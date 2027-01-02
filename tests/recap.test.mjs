import test from 'node:test';
import assert from 'node:assert/strict';
import { creditsStart, episodeAfter, sumUp } from '../src/recap.js';

test('the credits start after the last line and the last quiz', () => {
  const lines = [{ start: 10, dur: 2 }, { start: 2500, dur: 3 }];
  assert.equal(creditsStart(lines, [], 2640), 2505);
  assert.equal(creditsStart(lines, [], 2740), 2595); // a last scene without words
  assert.equal(creditsStart(lines, [{ timestamp: 2504 }], 2640), 2506);
  assert.equal(creditsStart(lines, [], 6000), Infinity); // subtitles for the first half only
  assert.equal(creditsStart([], [], 2740), Infinity);
  assert.equal(creditsStart(lines, [], 0), Infinity);
});

test('a recap counts every phrase once', () => {
  const clips = [
    { hanzi: '心疼', lastGrade: 'perfect' },
    { hanzi: '千万', lastGrade: 'okay' },
    { hanzi: '到底', lastGrade: 'missed' },
    { hanzi: '礼拜', lastGrade: null },
  ];
  const deck = [
    { word: '心疼', videoId: 'a', clipId: '1' },
    { word: '千万', videoId: 'a', clipId: '2', starredAt: 5 },
    { word: '告别', videoId: 'a', clipId: null },
    { word: '别的', videoId: 'b', clipId: null },
  ];
  const recap = sumUp({ videoId: 'a', clips, deck, known: ['算了'] });
  assert.deepEqual(recap.learned, ['心疼', '千万', '算了']);
  assert.deepEqual(recap.missed, [clips[2]]);
  assert.deepEqual(recap.saved, ['千万', '告别']);
});

test('the next episode is the next number, also when one is missing', () => {
  const series = { episodes: [{ num: 4 }, { num: 1 }, { num: 2 }] };
  assert.equal(episodeAfter({ series, episode: series.episodes[2] }).episode.num, 4);
  assert.equal(episodeAfter({ series, episode: series.episodes[0] }), null);
  assert.equal(episodeAfter(null), null);
});
