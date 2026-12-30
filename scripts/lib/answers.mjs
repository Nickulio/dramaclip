/** public/data/answers.json: the answers that src/grader.js compares with, written once for every phrase. */
import { gradeAnswer } from '../../src/grader.js';

export function writePrompt(phrases) {
  return [
    'English speakers learn Mandarin from a drama and get asked what a phrase means. Their typed answers are checked',
    'against lists. Write these lists. Each row has a number, the phrase, its meaning, and the subtitle it is in:',
    ...phrases.map(({ hanzi, meaning, sentence }, i) => `${i + 1} | ${hanzi} | ${meaning} | ${sentence}`),
    '',
    'For each phrase:',
    '- "right": 8 to 14 short, different English answers that show the learner knows it, the way people really type',
    '  them: synonyms, casual wordings, other correct senses of the phrase.',
    '- "almost": 1 to 3 answers that are related but too vague or too narrow.',
    '- "wrong": 2 to 4 typical mix-ups: its characters taken literally, a similar looking word, the opposite.',
    '  Never anything a dictionary lists as a meaning of the phrase.',
    'Lower case, no more than 6 words each, no pinyin and no explanations.',
    '',
    'Return ONLY a JSON object with this exact shape:',
    '{"lists": [{"n": <number of the row>, "right": ["..."], "almost": ["..."], "wrong": ["..."]}]}',
  ].join('\n');
}

const tidy = (entries) => [
  ...new Set((Array.isArray(entries) ? entries : []).map((entry) => String(entry).toLowerCase().trim())),
].filter((entry) => /[a-z]/.test(entry) && entry.length <= 50);

/** The lists for these phrases from what Gemini wrote. `lookUp` gives a word's dictionary entry: that is never wrong. */
export function readLists(rawText, phrases, lookUp = () => null) {
  const { lists = [] } = JSON.parse(rawText.replace(/^```(?:json)?\s*|```\s*$/gi, ''));
  const byWord = {};
  phrases.forEach(({ hanzi, meaning }, i) => {
    const allMeanings = `${meaning}; ${lookUp(hanzi)?.meaning || ''}`;
    const written = lists.find((row) => Number(row?.n) === i + 1);
    const right = tidy(written?.right);
    if (right.length < 3) return;
    const without = (entries, list, known) =>
      entries.filter((userAnswer) => !['correct', 'close'].includes(gradeAnswer({ userAnswer, meaning: known, list }).verdict));
    const almost = without(tidy(written.almost), { right }, meaning);
    byWord[hanzi] = { right, almost, wrong: without(tidy(written.wrong), { right, almost }, allMeanings) };
  });
  return byWord;
}

const APART = 8; // episodes

/** Every phrase at most twice in a season, and far apart: once to learn it, once to see if it stayed. */
export function wordsToAvoid(uses, num) {
  return new Set([...uses].filter(([, nums]) => nums.length >= 2 || num - nums.at(-1) < APART).map(([word]) => word));
}
