import test from 'node:test';
import assert from 'node:assert/strict';
import { matches, searchable } from '../src/search.js';

const line = searchable({ hanzi: '都用来找死吗', english: 'Is it all for courting death?' });

test('pinyin is found with and without tones and spaces', () => {
  for (const query of ['yong lai', 'yonglai', 'yòng lái', 'YONGLAI', '用来', 'courting death', '']) assert.ok(matches(line, query), query);
  assert.ok(!matches(line, 'boat'));
});

test('nü can be typed as nv or nu', () => {
  const card = searchable({ hanzi: '女儿', pinyin: 'nǚ ér' });
  for (const query of ['nver', 'nü er', 'nǚ']) assert.ok(matches(card, query), query);
});
