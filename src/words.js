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

// Two words that often only happen to stand next to each other
const CHANCE_PAIRS = new Set(['才能', '人才', '会上', '地上', '过年', '中学', '上天', '天上', '和气', '都会', '从中', '个人', '好家', '不同', '本人', '要点', '还好', '大都', '就是说']);

/** Puts back together what was cut in two, such as 用来. */
function joinCompounds(parts, isCompound) {
  const joined = [];
  for (let i = 0; i < parts.length; i++) {
    let word = parts[i];
    let whole = '';
    for (let j = i; j < parts.length && whole.length < 6; j++) {
      whole += parts[j];
      if (j > i && !CHANCE_PAIRS.has(whole) && isCompound(whole)) {
        word = whole;
        parts = [...parts.slice(0, i), whole, ...parts.slice(j + 1)];
        break;
      }
    }
    joined.push(word);
  }
  return joined;
}

// Common words that the browser's own splitter cuts in the wrong place
const ALWAYS_WHOLE = new Set(['不知道']);

/** Cuts around `phrases` that lie across two words: 不过|分 becomes 不|过分. */
function freePhrases(parts, phrases) {
  let cut = parts;
  for (const phrase of phrases) {
    if (cut.includes(phrase)) continue;
    const start = cut.join('').indexOf(phrase);
    if (start < 0) continue;
    const end = start + phrase.length;
    let at = 0;
    cut = cut.flatMap((part) => {
      const from = at;
      at += part.length;
      if (at <= start || from >= end) return [part];
      const before = part.slice(0, Math.max(0, start - from));
      const after = part.slice(Math.max(0, end - from));
      return [before, from <= start ? phrase : '', at >= end ? after : ''].filter(Boolean);
    });
  }
  return cut;
}

/**
 * A subtitle line as the words in it: [{ text, pinyin, isWord }]. The pinyin comes from the whole line, so
 * 得 in 你得走 is read the way it is said there. `isWord` is false for commas and spaces. What `isCompound`
 * says yes to is put back together, and `phrases`, the ones the episode asks about, always stay in one piece.
 */
export function splitLine(line, isWord = () => true, isCompound = () => false, phrases = []) {
  const text = String(line || '').trim();
  const readings = [];
  for (const item of pinyinItems(text)) {
    for (let i = 0; i < item.origin.length; i++) readings.push(item.isZh && i === 0 ? item.pinyin : '');
  }
  const parts = segmenter ? [...segmenter.segment(text)].map(({ segment }) => segment) : [text];
  let at = 0;
  const words = parts.flatMap((part) => (HANZI.test(part) && !isWord(part) ? splitUnknown(part, isWord) : [part]));
  const whole = joinCompounds(words, (word) => ALWAYS_WHOLE.has(word) || phrases.includes(word) || isCompound(word));
  return freePhrases(whole, phrases)
    .map((part) => {
      const pinyin = readings.slice(at, at + part.length).filter(Boolean).join(' ');
      at += part.length;
      return { text: part, pinyin, isWord: HANZI.test(part) };
    });
}
