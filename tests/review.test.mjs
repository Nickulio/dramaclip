import test from 'node:test';
import assert from 'node:assert/strict';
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
  assert.deepEqual([1, 2, 3, 4, 5, 6].filter((hsk) => fitsLevel(hsk, 3)), [3, 4, 5]);
  assert.ok(fitsLevel(null, 3));
  assert.ok(fitsLevel(1, 0));
});
