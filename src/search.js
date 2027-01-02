/** One way to search everywhere: Chinese, English, and pinyin with or without tones and spaces. */
import { toPinyin } from './pinyin.js';

const TONES = /[\u0300-\u0304\u0306\u0307\u030a-\u036f]/g; // all but the dots of \u00fc
export const plain = (text) =>
  String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(TONES, '')
    .normalize('NFC')
    .replace(/u:|\u00fc/g, 'v')
    .replace(/[\s\p{P}]+/gu, '');

/** What a line or a card can be found by. `pinyin` is worked out when it is not given. */
export function searchable({ hanzi = '', pinyin = '', english = '' }) {
  return [hanzi, pinyin || (hanzi && toPinyin(hanzi)), english].map(plain).join('|');
}

/** `index` comes from searchable(). Typing nothing finds everything. */
export function matches(index, query) {
  const wanted = plain(query);
  return !wanted || index.includes(wanted) || (wanted.includes('v') && index.includes(wanted.replaceAll('v', 'u')));
}
