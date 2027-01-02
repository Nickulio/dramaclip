/** What the dictionary of the app says about a phrase in a line, for the scripts that work with whole episodes. */
import { splitLine } from '../../src/words.js';

const LONGEST = 6;

/** The longer dictionary words that the phrase is only a part of in this line, such as 年轻人 for 年轻. */
export function wordsAround(line, phrase, isWord) {
  const found = new Set();
  for (let at = line.indexOf(phrase); at !== -1; at = line.indexOf(phrase, at + 1)) {
    const end = at + phrase.length;
    for (let from = Math.max(0, end - LONGEST); from <= at; from++) {
      for (let to = end; to <= Math.min(line.length, from + LONGEST); to++) {
        const word = line.slice(from, to);
        if (word !== phrase && isWord(word)) found.add(word);
      }
    }
  }
  return [...found];
}

const sound = (pinyin) => pinyin.normalize('NFD').replace(/[^a-z]/gi, '').toLowerCase();

/** Whether the line really says this phrase: as words of its own, and read the same way. */
export function saysPhrase(line, { hanzi, pinyin }, isWord) {
  if (!line.includes(hanzi) || wordsAround(line, hanzi, isWord).length > 0) return false;
  const word = splitLine(line, (text) => text === hanzi || isWord(text), (text) => text === hanzi).find(({ text }) => text === hanzi);
  return Boolean(word) && sound(word.pinyin) === sound(pinyin);
}

/** What is wrong with the quiz stops of an episode, in plain words. */
export function findProblems(stops, isWord, minGap = 90) {
  const problems = [];
  const sorted = [...stops].sort((a, b) => a.timestamp - b.timestamp);
  sorted.forEach(({ hanzi, sentence, timestamp }, i) => {
    const gap = i > 0 ? timestamp - sorted[i - 1].timestamp : minGap;
    if (gap < minGap) problems.push(`${sorted[i - 1].hanzi} and ${hanzi} are only ${Math.round(gap)} seconds apart`);
    const longer = wordsAround(sentence, hanzi, isWord);
    if (longer.length > 0) problems.push(`${hanzi} may be cut out of ${longer.join(', ')} in "${sentence}"`);
  });
  return problems;
}
