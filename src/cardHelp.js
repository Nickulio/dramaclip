/**
 * What the quiz and study card say besides the meaning: hints before an answer, why an answer was not it,
 * and a phrase taken apart. All of it comes from the subtitles, the answer lists and the dictionary.
 */
import { meaningOfChar } from './charMeanings.js';
import { gradeAnswer, parse } from './grader.js';
import { splitLine } from './words.js';

const withoutNotes = (text) => text.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();

/** The senses of a meaning: "(slang) cool; great" has two. A semicolon inside brackets does not count. */
function splitSenses(meaning) {
  return String(meaning || '')
    .split(/;(?![^(]*\))/)
    .map((sense) => sense.trim())
    .filter(Boolean);
}

const MOST_LETTERS = 44;
/** The first senses of a long entry, and the rest to fold away. */
export function shortMeaning(meaning) {
  const senses = splitSenses(meaning);
  let count = 1;
  while (count < Math.min(senses.length, 3) && senses.slice(0, count + 1).join('; ').length <= MOST_LETTERS) count++;
  return { short: senses.slice(0, count).join('; '), rest: senses.slice(count).join('; ') };
}

/** Each character of a phrase with its reading in it and its own meaning. */
export function wordByWord({ hanzi, pinyin = '' }, lookUp) {
  const text = [...String(hanzi || '')];
  const spoken = splitLine(hanzi).flatMap((part) => part.pinyin.split(' ')).filter(Boolean);
  const given = pinyin.toLowerCase().split(/\s+/);
  const readings = given.length === text.length ? given : spoken;
  return readings.length === text.length
    ? text.map((char, i) => ({ char, reading: readings[i], meaning: meaningOfChar(char, readings[i], lookUp) }))
    : [];
}

// --- Hints ---

const kindOfWord = ({ meaning, isChengyu }) => {
  const senses = splitSenses(meaning).map(withoutNotes).filter(Boolean);
  if (isChengyu) return 'It is an old saying. It means more than its characters do one by one.';
  if (senses.length > 0 && senses.every((sense) => /^to (?!the\b)/.test(sense))) return 'It is a verb, so the answer starts with "to".';
  if (/[!?]$/.test(senses[0] || '')) return 'It is something people say as a whole, not one word.';
  if (/^(a|an|the) /.test(senses[0] || '')) return 'It is a noun: a person, a thing or an idea.';
  return '';
};

const BLANK = '____';
/** The English line without the phrase, or '' when it cannot be told where the phrase is in it. */
export function blankOut(line, answers) {
  const tokens = String(line || '').split(/(\s+)/);
  const stems = tokens.map((token) => parse(token).words.map(({ stem }) => stem));
  const wanted = answers.map((answer) => parse(withoutNotes(answer)).words.map(({ stem }) => stem)).filter((words) => words.length > 0);
  const secret = new Set(wanted.flat());
  let best = null;
  for (const words of wanted) {
    for (let from = 0; from < tokens.length; from += 2) {
      let found = 0;
      let to = from;
      for (; to < tokens.length && found < words.length; to += 2) {
        if (stems[to].length === 0) {
          if (found === 0) break;
        } else if (stems[to].includes(words[found])) found += 1;
        else break;
      }
      if (found === words.length && (!best || words.length > best.size)) best = { from, to: to - 2, size: words.length };
    }
  }
  if (!best) return '';
  const after = tokens[best.to].match(/[^\p{L}\p{N}]*$/u)[0];
  const before = tokens[best.from].match(/^[^\p{L}\p{N}]*/u)[0];
  const rest = [...tokens.slice(0, best.from), ...tokens.slice(best.to + 1)];
  if (parse(rest.join('')).words.length === 0) return ''; // only the blank would be left
  // Answers of little words only, such as "like", have no stems to compare
  const little = answers.map((answer) => parse(withoutNotes(answer))).filter(({ plain, words }) => plain && words.length === 0);
  const left = ` ${parse(rest.join('')).plain} `;
  const isLeaking = little.some(({ plain }) => left.includes(` ${plain} `)) || stems.some((words, i) => (i < best.from || i > best.to) && words.some((stem) => secret.has(stem)));
  return isLeaking ? '' : [...tokens.slice(0, best.from), before + BLANK + after, ...tokens.slice(best.to + 1)].join('');
}

/** Up to two hints, the vaguest first. None of them holds the answer. */
export function hintsFor(clip, list) {
  const kind = kindOfWord(clip);
  const blanked = blankOut(clip.sentenceTranslation, [...splitSenses(clip.meaning), ...(list?.right || [])]);
  const first = withoutNotes(splitSenses(clip.meaning)[0] || '').replace(/^(to|a|an|the) /i, '').split(/[/,]/)[0].trim();
  const size = first.split(' ').length;
  const letter = first.match(/^\p{L}/u)?.[0];
  return [
    kind,
    blanked && `In the English line: "${blanked}"`,
    letter && `In English it is ${size === 1 ? 'one word' : `${size} words`}, and starts with "${letter.toLowerCase()}".`,
  ]
    .filter(Boolean)
    .slice(0, 2);
}

// --- Why not ---

const isRight = (userAnswer, meaning, list = null) =>
  Boolean(meaning) && gradeAnswer({ userAnswer, meaning, list }).verdict === 'correct';

/** The words of an entry that the answer leaves out, when all it says is part of it. */
function leftOut(answer, sense) {
  const said = parse(answer).words.map(({ stem }) => stem);
  const words = withoutNotes(sense).split(' ');
  const stems = words.map((word) => parse(word).words[0]?.stem);
  if (said.length === 0 || !said.every((stem) => stems.includes(stem))) return '';
  return words.filter((_, i) => stems[i] && !said.includes(stems[i])).join(' ').replace(/[,.!?]+$/, '');
}

/**
 * One sentence on why an answer was not it, or '' when nothing certain can be said. `lists` has the answers
 * of all phrases, and `lookUp` is the dictionary.
 */
export function whyNotRight(answer, clip, { verdict, lists = {}, lookUp = () => null }) {
  const { hanzi, meaning, sentence = '' } = clip;
  const list = lists[hanzi] || null;
  if (verdict === 'close') {
    const senses = splitSenses(meaning);
    const missing = senses.map((sense) => leftOut(answer, sense)).find(Boolean);
    if (missing) return `Close: it also says "${missing}".`;
    return senses[0] ? `Close: more exactly it is "${withoutNotes(senses[0]) || senses[0]}".` : '';
  }
  if (verdict !== 'incorrect') return '';
  if (/opposite/.test(gradeAnswer({ userAnswer: answer, meaning, list }).feedback)) return 'That is the opposite of it.';
  const parts = wordByWord(clip, lookUp);
  if (parts.length > 1) {
    const part = parts.find((one) => isRight(answer, one.meaning));
    if (part) return `That is the meaning of ${part.char}. This is ${hanzi}.`;
  }
  const isWord = (text) => Boolean(lookUp(text));
  for (const { text, isWord: isHanzi } of splitLine(sentence, isWord)) {
    if (isHanzi && text.length > 1 && !hanzi.includes(text) && !text.includes(hanzi) && isRight(answer, lookUp(text)?.meaning, lists[text])) {
      return `That is ${text}, another word in this line.`;
    }
  }
  const said = parse(answer).plain;
  const other = Object.keys(lists).filter((word) => word !== hanzi && lists[word].right?.some((entry) => parse(entry).plain === said));
  const alike = other.find((word) => [...word].some((char) => hanzi.includes(char))) || (other.length === 1 ? other[0] : '');
  return alike ? `That would be ${alike}. This is ${hanzi}.` : '';
}
