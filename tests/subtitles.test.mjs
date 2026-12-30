import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeSubtitleBytes, parseSrtOrVtt, textBetween } from '../src/subtitles.js';

const two = [
  { start: 1, dur: 1, text: '你好' },
  { start: 5, dur: 2, text: '再见' },
];

test('reads cues however the blank rows are laid out', () => {
  for (const file of [
    '1\n00:00:01,000 --> 00:00:02,000\n你好\n\n2\n00:00:05,000 --> 00:00:07,000\n再见\n',
    '1\n00:00:01,000 --> 00:00:02,000\n你好\n \n2\n00:00:05,000 --> 00:00:07,000\n再见\n',
    '1\n00:00:01,000 --> 00:00:02,000\n你好\n2\n00:00:05,000 --> 00:00:07,000\n再见',
    '1\r\n00:00:01,000 --> 00:00:02,000\r\n\r\n你好\r\n\r\n2\r\n00:00:05,000 --> 00:00:07,000\r\n再见\r\n',
    '1\r00:00:01,000 --> 00:00:02,000\r你好\r\r2\r00:00:05,000 --> 00:00:07,000\r再见\r',
    '\uFEFFWEBVTT\n00:01.000 --> 00:02.000\n你好\n\nNOTE 说明\n不要显示\n\n00:05.000 --> 00:07.000 line:90%\n再见',
    'WEBVTT\nKind: captions\n\nSTYLE\n::cue { color: red }\n\nintro\n00:01.000 --> 00:02.000\n<v 费霓>你<00:01.500><c>好</c></v>\n\nend\n00:05.000 --> 00:07.000\n{\\an8}再见&nbsp;',
  ]) assert.deepEqual(parseSrtOrVtt(file), two, JSON.stringify(file));
});

test('keeps only the Chinese rows of a bilingual file', () => {
  assert.deepEqual(
    parseSrtOrVtt('1\n00:00:01,000 --> 00:00:02,000\n你好\nHello there\n\n2\n00:00:05,000 --> 00:00:07,000\nGoodbye\n再见\n'),
    two
  );
});

test('reads pasted lines, with the time beside or above the text', () => {
  for (const pasted of ['0:01 你好\n[0:05] 再见', '0:01\n你好\n0:05\n再见']) {
    assert.deepEqual(parseSrtOrVtt(pasted).map((l) => [l.start, l.text]), [[1, '你好'], [5, '再见']]);
  }
  assert.deepEqual(parseSrtOrVtt('1:02:03\n再见').map((l) => [l.start, l.text]), [[3723, '再见']]);
  assert.deepEqual(parseSrtOrVtt('没有时间'), []);
});

test('reads Chinese files that are not UTF-8', () => {
  const srt = (text) => `1\n00:00:01,000 --> 00:00:02,000\n${text}\n`;
  const bytes = (hex) => Uint8Array.from(Buffer.from(hex, 'hex')).buffer;
  const head = Buffer.from('1\n00:00:01,000 --> 00:00:02,000\n').toString('hex');
  assert.equal(decodeSubtitleBytes(bytes(`${head}c4e3d4f5c3b4b2c5c0b4b0a120ced2b2bbcac7b9cad2e2b5c40a`)), srt('你怎么才来啊 我不是故意的'));
  assert.equal(decodeSubtitleBytes(bytes(`${head}a741abe7bbf2a47ea8d3b0da20a7daa4a3ac4fac47b74eaaba0a`)), srt('你怎麼才來啊 我不是故意的'));
  assert.equal(decodeSubtitleBytes(Uint8Array.from(Buffer.from(`\uFEFF${srt('你好')}`, 'utf16le')).buffer), srt('你好'));
  assert.equal(decodeSubtitleBytes(new TextEncoder().encode(srt('你好')).buffer), srt('你好'));
});

test('the English of a scene is what is mostly said within it', () => {
  const lines = [
    { start: 0, dur: 4, text: 'Before.' },
    { start: 5, dur: 2, text: 'Are you home?' },
    { start: 8, dur: 3, text: '- Yes. - Yes.' },
    { start: 11, dur: 4, text: '- After. - Later.' },
  ];
  assert.equal(textBetween(lines, 3, 11.5), 'Are you home? Yes.');
  assert.equal(textBetween(lines, 11, 15), '- After. - Later.');
  assert.equal(textBetween(undefined, 0, 9), '');
});
