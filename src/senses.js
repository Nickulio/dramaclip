import { everydayMeaning, isOtherReading } from './readings.js';

const SHOWN = 3;
const NOT_A_SENSE = /^(Taiwan pr\.|also pr\.|CL:)/;

/** A dictionary entry such as "to kill; to slay; to murder; ..." as the first senses and the rest. */
export function splitSenses(entry, count = SHOWN) {
  const senses = String(entry || '')
    .replace(/\[[a-z: ]+\d[^\]]*\]/gi, '') // the pinyin of other words, in numbers
    .split(';')
    .map((sense) => sense.trim())
    .filter((sense) => sense && !NOT_A_SENSE.test(sense));
  return { short: senses.slice(0, count).join('; '), rest: senses.slice(count).join('; ') };
}

/** What a word means the way it is read here. `entry` is what the dictionary has, if anything. */
export function meaningOf(word, pinyin, entry) {
  const meaning = everydayMeaning(word, pinyin) || entry?.meaning || '';
  const isOther = !everydayMeaning(word, pinyin) && isOtherReading(word, pinyin, entry?.pinyin);
  return isOther ? `(when read ${entry.pinyin}) ${meaning}` : meaning;
}
