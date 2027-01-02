import test from 'node:test';
import assert from 'node:assert/strict';
import { meaningOf, splitSenses } from '../src/senses.js';

test('a long entry is cut after three senses, a short one stays whole', () => {
  assert.deepEqual(splitSenses('to kill; to slay; to murder; to hurt'), { short: 'to kill; to slay; to murder', rest: 'to hurt' });
  assert.deepEqual(splitSenses('to be used for'), { short: 'to be used for', rest: '' });
  assert.deepEqual(splitSenses(undefined), { short: '', rest: '' });
});

test('a character means what it means the way it is read', () => {
  assert.match(meaningOf('说', 'shuō', { pinyin: 'shuì', meaning: 'to persuade' }), /^to say/);
  assert.equal(meaningOf('汤', 'tàng', { pinyin: 'shāng', meaning: 'rushing current' }), '(when read shāng) rushing current');
  assert.equal(meaningOf('听说', 'tīng shuō', { pinyin: 'tīng shuō', meaning: 'to hear' }), 'to hear');
  // A tone that is only lost or changed by its neighbour is the same word
  assert.equal(meaningOf('子', 'zi', { pinyin: 'zǐ', meaning: 'son' }), 'son');
  assert.equal(meaningOf('一', 'yí', { pinyin: 'yī', meaning: 'one' }), 'one');
});

test('notes about pronunciation are not meanings', () => {
  assert.equal(splitSenses('you (courteous, as opposed to informal 你[ni3]); Taiwan pr. [nin4]').short, 'you (courteous, as opposed to informal 你)');
});
