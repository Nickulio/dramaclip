import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseBackup, readBackup } from '../src/backup.js';

const data = {
  videos: [{ id: 'a', lastPosition: 3 }],
  clips: [{ id: 'c', videoId: 'a', timestamp: 4, hanzi: '用来' }],
  transcripts: [{ videoId: 'a', lines: [{ start: 1, dur: 2, text: '你好' }] }],
  reviewDeck: [{ word: '用来', dueAt: 5 }],
  knownWords: [{ word: '好' }],
  settings: [{ key: 'hskLevel', value: 3 }],
};
const without = (store, row) => ({ data: { ...data, [store]: [...data[store], row] } });

test('a good backup is read, also an old one without every part', () => {
  assert.deepEqual(readBackup({ data }), data);
  assert.deepEqual(readBackup({ data: { knownWords: [{ word: '好' }] } }).clips, []);
  assert.deepEqual(parseBackup(JSON.stringify({ app: 'Dramaclip', data })).data, data);
});

test('one bad row is enough to leave everything as it is', () => {
  const bad = [
    ['videos', null], ['videos', {}], ['clips', { id: 'x', videoId: 'a', timestamp: 'soon', hanzi: '' }],
    ['transcripts', { videoId: 'a', lines: [{ text: '?' }] }], ['reviewDeck', { word: 7 }], ['reviewDeck', { word: '好', dueAt: 'x' }], ['settings', 'x'],
  ];
  for (const [store, row] of bad) assert.throws(() => readBackup(without(store, row)), /damaged/, store);
  assert.throws(() => readBackup({ data: { ...data, clips: {} } }), /damaged/);
});

test('other files and files that were cut off say what they are', () => {
  for (const text of ['hello', '[]', 'null', '{"data":{}}', '{"data":{"cards":[]}}']) assert.throws(() => parseBackup(text), /isn't a Dramaclip backup/);
  assert.throws(() => parseBackup(JSON.stringify({ app: 'Dramaclip', data }).slice(0, 90)), /damaged/);
});
