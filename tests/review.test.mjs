import test from 'node:test';
import assert from 'node:assert/strict';
import { cardKey, describeDue, splitTwins } from '../src/deck.js';
import { toAnki, toCsv } from '../src/exportDeck.js';
import { fitsLevel } from '../src/level.js';

const card = { hanzi: '千万', pinyin: 'qiān wàn', meaning: 'be sure to; "whatever"', sentence: '千万一定', sentenceTranslation: 'You <must>.', note: '=1+1', hskLevel: 4 };

test('a spreadsheet gets every column, and no cell can act as a formula', () => {
  const [head, row] = toCsv([card]).split('\r\n');
  assert.equal(head, '\ufeff"Chinese","Pinyin","Meaning","Sentence","Translation","Note","HSK"');
  assert.equal(row, `"千万","qiān wàn","be sure to; ""whatever""","千万一定","You <must>.","'=1+1","4"`);
});

test('Anki gets front, back and tags', () => {
  const rows = toAnki([card, { hanzi: '你好', pinyin: 'nǐ hǎo', meaning: 'hi' }]).split('\n');
  assert.equal(rows[4], '千万\tqiān wàn<br>be sure to; "whatever"<br>千万一定<br>You &lt;must&gt;.\tdramaclip hsk4');
  assert.equal(rows[5], '你好\tnǐ hǎo<br>hi\tdramaclip');
});

test('a level asks for its own words and a little above, and everyday phrases always fit', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6].filter((hsk) => fitsLevel(hsk, 3)), [3, 4]);
  assert.deepEqual([1, 2, 3, 4, 5, 6].filter((hsk) => fitsLevel(hsk, 4)), [4, 5, 6]);
  assert.ok(fitsLevel(null, 3));
  assert.ok(fitsLevel(1, 0));
});

test('an export survives quotes, line breaks, and what Anki or a spreadsheet takes for its own', () => {
  const odd = { hanzi: '#"你"', pinyin: '', meaning: '"a"\tb\r\nc', sentence: '=HYPERLINK("x")', sentenceTranslation: '-1', note: '@x', hskLevel: null };
  assert.equal(toCsv([odd]).split('\r\n')[1], `"#""你""","","""a"" b c","'=HYPERLINK(""x"")","'-1","'@x",""`);
  assert.equal(toAnki([odd]).split('\n')[4], '&#35;"你"\t&quot;a" b c<br>=HYPERLINK("x")<br>-1\tdramaclip');
});

test('spaces and punctuation do not make another phrase', () => {
  assert.equal(cardKey('好 不好？'), cardKey('好不好'));
  assert.notEqual(cardKey('好不好'), cardKey('不好'));
  const { cards, extra } = splitTwins([
    { word: '好不好？', reviewCount: 1 },
    { word: '好不好', reviewCount: 4 },
    { word: '用来' },
  ]);
  assert.deepEqual(cards.map(({ word }) => word), ['好不好', '用来']);
  assert.deepEqual(extra.map(({ word }) => word), ['好不好？']);
});

test('a card says in plain words when it comes back', () => {
  const now = new Date(2026, 9, 5, 21, 30).getTime();
  const at = (day, hour = 4) => new Date(2026, 9, day, hour).getTime();
  assert.equal(describeDue(now - 5, now), 'Due now');
  assert.equal(describeDue(at(5, 23), now), 'Comes back later today');
  assert.equal(describeDue(at(6), now), 'Comes back tomorrow');
  assert.equal(describeDue(at(8), now), 'Comes back in 3 days');
  assert.equal(describeDue(at(36), now), 'Comes back in 1 month');
  assert.equal(describeDue(at(66), now), 'Comes back in 2 months');
});
