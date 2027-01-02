import { pinyinItems } from './pinyin.js';

const segmenter = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter('zh', { granularity: 'word' }) : null;
const HANZI = /[\u4e00-\u9fff]/;

/** The dictionary's longest words first. Only single characters are left when it knows none of them. */
function splitUnknown(text, isWord) {
  const words = [];
  let i = 0;
  while (i < text.length) {
    let size = Math.min(6, text.length - i);
    while (size > 1 && !isWord(text.slice(i, i + size))) size -= 1;
    words.push(text.slice(i, i + size));
    i += size;
  }
  return words;
}

/**
 * A subtitle line as the words in it: [{ text, pinyin, isWord }]. The pinyin comes from the whole line, so
 * 得 in 你得走 is read the way it is said there. `isWord` is false for commas and spaces.
 */
export function splitLine(line, isWord = () => true) {
  const text = String(line || '').trim();
  const readings = [];
  for (const item of pinyinItems(text)) {
    for (let i = 0; i < item.origin.length; i++) readings.push(item.isZh && i === 0 ? item.pinyin : '');
  }
  const parts = segmenter ? [...segmenter.segment(text)].map(({ segment }) => segment) : [text];
  let at = 0;
  return parts
    .flatMap((part) => (HANZI.test(part) && !isWord(part) ? splitUnknown(part, isWord) : [part]))
    .map((part) => {
      const pinyin = readings.slice(at, at + part.length).filter(Boolean).join(' ');
      at += part.length;
      return { text: part, pinyin, isWord: HANZI.test(part) };
    });
}
