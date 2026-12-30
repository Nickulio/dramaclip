/**
 * Checks a learner's English answer on the device: instantly, offline, and for any number of people
 * without anything to pay for. It compares with what was written down for the phrase beforehand: right
 * answers, answers that are almost right, and mix-ups (see answerLists.js). An answer that is none of
 * those is never called wrong. The learner then compares it with the meaning, and decides.
 */

import { LOOKALIKES } from './lookalikes.js';

/** Fixed expressions mean something else than their words, so each of them counts as one word. */
const EXPRESSIONS = [
  'by the way', 'on the way', 'along the way', 'in the way', 'at first', 'at last', 'at least', 'at most',
  'at once', 'in the end', 'after all', 'of course', 'for sure', 'in fact', 'right now', 'right away', 'just now',
  'no wonder', 'all right', 'so so', 'each other', 'one another', 'how come', 'what for', 'from now on',
  'or else', 'no way', 'come on', 'on earth', 'in front', 'used to', 'have to', 'even if', 'even though',
  'for now', 'as well', 'only if', 'a lot', 'all the time', 'more or less', 'believe it or not', 'whether or not',
  'rhyme or reason', 'how about', 'what if', 'give in', 'going to',
];

/** Words that hardly change what an answer means. */
const FILLER = new Set(
  `a an the to be is are am was were been being it its this that these those there here i you he she we they me him
  her us them my your his their our one ones someone something somebody sth sb do does did will would can could
  should may might of for with at from about as in on into and or if so oh like get got gets getting`.split(/\s+/)
);

/** With one of these too many, an answer means something else: "give up" is not "give". */
const PARTICLES = new Set('up down out off over away back by through around along under'.split(' '));
const CHANGERS = new Set('stop quit avoid less lack fail hardly refuse half ex'.split(' '));
/** Words that can come on top without changing what is meant: "very smart" is "smart", but "fat man" is not "man". */
const SOFTENERS = new Set(
  `very really so too quite just please now then also much totally super kind sort bit actually still even again all
  such give make take have mean means think guess maybe probably`.split(/\s+/)
);
const NEGATIONS = new Set('not no never without nothing none nobody neither'.split(' '));

const KEEP_ENDING = new Set(
  `really only family early likely lovely friendly reply supply apply rely ugly silly daily holiday business this
  always news perhaps sometimes besides embarrass guess miss lens bus plus thing bring sing king ring string nothing
  anything something everything morning evening wedding during need feed speed seed indeed red bed shed yes dress`.split(/\s+/)
);

const IRREGULAR = Object.fromEntries(
  `gave:give given:give forgave:forgive forgiven:forgive forgot:forget forgotten:forget went:go gone:go goes:go
  thought:think felt:feel understood:understand misunderstood:misunderstand broke:break broken:break came:come
  left:leave made:make said:say knew:know known:know took:take taken:take met:meet wrote:write written:write
  ate:eat eaten:eat lost:lose bought:buy brought:bring caught:catch told:tell kept:keep held:hold found:find
  heard:hear became:become chose:choose chosen:choose saw:see seen:see spoke:speak spoken:speak fought:fight
  hid:hide hidden:hide threw:throw thrown:throw drove:drive driven:drive began:begin begun:begin ran:run paid:pay
  sent:send spent:spend stood:stand taught:teach wore:wear worn:wear won:win meant:mean children:child
  men:man women:woman wives:wife lives:life ok:okay neighbour:neighbor flavour:flavor
  honour:honor colour:color mum:mom grey:gray cancelled:cancel`
    .split(/\s+/)
    .map((pair) => pair.split(':'))
);

const NOT_ENDINGS = /\b(ca|wo|do|does|did|is|are|was|were|have|has|had|could|should|would|must)n'?t\b/g;
const SHORT_FORMS = /\b(i|you|he|she|it|we|they|that|there|what|who|how|where|let|here)'?(m|s|re|ve|ll|d)\b/g;
const REAL_WORDS = new Set(['its', 'were', 'well', 'ill', 'hell', 'shell', 'id', 'wed', 'shed', 'hed', 'whore']);

function clean(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\bcannot\b/g, 'can not')
    .replace(NOT_ENDINGS, (_, verb) => `${{ ca: 'can', wo: 'will' }[verb] || verb} not`)
    .replace(SHORT_FORMS, (whole, word) => (REAL_WORDS.has(whole) ? whole : word))
    .replace(/'s\b/g, '')
    .replace(/'/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function stem(word) {
  if (IRREGULAR[word]) return stem(IRREGULAR[word]);
  if (word.length <= 3 || KEEP_ENDING.has(word)) return word;
  let base = word
    .replace(/(?:iness|ily)$/, 'y')
    .replace(/(?:ness|ly)$/, '')
    .replace(/ies$/, 'y')
    .replace(/ied$/, 'y');
  if (/(?:ing|ed)$/.test(base) && base.length > 4) {
    base = base.replace(/(?:ing|ed)$/, '').replace(/([bdgmnprt])\1$/, '$1');
  } else if (/(?:s|x|z|ch|sh)es$/.test(base)) base = base.slice(0, -2);
  else if (/[^su]s$/.test(base)) base = base.slice(0, -1);
  return base.length > 3 ? base.replace(/e$/, '').replace(/y$/, 'i') : base;
}

/** The words that carry the meaning of an answer, and whether it says that something is not so. */
function parse(text) {
  let plain = ` ${clean(text)} `;
  for (const expression of EXPRESSIONS) {
    plain = plain.replaceAll(` ${expression} `, ` ${expression.replaceAll(' ', '')} `);
  }
  const words = plain.trim().split(' ').filter(Boolean);
  const isNegative = words.filter((word) => NEGATIONS.has(word)).length % 2 === 1;
  const rest = words.filter((word) => !FILLER.has(word) && !NEGATIONS.has(word));
  return { plain: words.join(' '), isNegative, words: rest.map((word) => ({ word, stem: stem(word) })) };
}

/** Steps from one word to the other: letters added, left out, changed, or two of them swapped. */
function countTypos(a, b) {
  const rows = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) rows[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const isOther = a[i - 1] !== b[j - 1];
      rows[i][j] = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + isOther);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        rows[i][j] = Math.min(rows[i][j], rows[i - 2][j - 2] + 1);
      }
    }
  }
  return rows[a.length][b.length];
}

function isSameWord(a, b) {
  if (a.stem === b.stem) return true;
  // Typos rarely change the first letter, and mother/brother or right/night are none
  const length = Math.min(a.word.length, b.word.length);
  if (a.word[0] !== b.word[0] || length < 5) return false;
  if (LOOKALIKES.has(a.word) && LOOKALIKES.has(b.word)) return false;
  const allowed = length >= 9 ? 2 : 1;
  return countTypos(a.word, b.word) <= allowed || (length >= 6 && countTypos(a.stem, b.stem) <= allowed - 1);
}

/** How well an answer says the same as an entry, from 0 to 1. From GOOD on it does. */
const GOOD = 0.6;
function compare(answer, entry) {
  if (answer.plain === entry.plain) return { score: 1 };
  if (answer.words.length === 0 && entry.words.length === 0) {
    // "if it were" for "if": little words are all there is
    const said = answer.plain.split(' ');
    const isIn = answer.isNegative === entry.isNegative && entry.plain.split(' ').every((word) => said.includes(word));
    return { score: isIn && said.length < 5 ? 0.8 : 0 };
  }
  if (answer.words.length === 0 || entry.words.length === 0) return { score: 0 };
  const hasAll = entry.words.every((word) => answer.words.some((other) => isSameWord(word, other)));
  if (!hasAll) return { score: 0 };
  const extra = answer.words.filter((word) => !entry.words.some((other) => isSameWord(word, other)));
  if (extra.some(({ word, stem: base }) => PARTICLES.has(word) || CHANGERS.has(base))) return { score: 0 };
  // In a longer entry the rest still says it: "clean up the room" for "clean up"
  const others = extra.filter(({ word }) => !SOFTENERS.has(word));
  if (others.length > entry.words.length / 2 || extra.length > others.length + 2) return { score: 0 };
  if (answer.isNegative !== entry.isNegative) return { score: 0, isOpposite: extra.length === 0 };
  return { score: 0.98 - extra.length * 0.12 };
}

/** Somebody who translates the whole subtitle understood the phrase in it too. */
function translatesLine(answer, translation) {
  const line = parse(translation);
  if (line.words.length < 3 || line.isNegative !== answer.isNegative) return false;
  const found = line.words.filter((word) => answer.words.some((other) => isSameWord(word, other))).length;
  return found / line.words.length >= 0.75 && answer.words.length <= line.words.length + 3;
}

const splitMeaning = (meaning) =>
  String(meaning || '')
    .replace(/\([^)]*\)/g, ' ')
    .split(/[;,/:]/)
    .map((part) => part.trim())
    .filter(Boolean);

/** "give up / quit" or "give up or quit" are two answers, but "or else" and "more or less" are one. */
function splitAnswer(text) {
  const parts = String(text || '').split(/[,;/]/);
  const all = parts.flatMap((part) => (clean(part).split(' ').length > 2 && !hasExpression(part) ? part.split(/\bor\b/i) : [part]));
  return all.filter((part) => clean(part)).slice(0, 4);
}
const hasExpression = (text) => EXPRESSIONS.some((e) => / or /.test(` ${e} `) && ` ${clean(text)} `.includes(` ${e} `));

const VERDICTS = {
  correct: 'Right meaning.',
  close: 'The full meaning is below.',
  incorrect: 'Here is what it means.',
  unsure: 'Compare your answer with the meaning below. Did you have it?',
};
const give = (verdict, feedback = VERDICTS[verdict]) => ({ verdict, feedback });

/**
 * `list` is what was written down for this phrase: { right, almost, wrong }. Answers with a `verdict`:
 * 'correct', 'close', 'incorrect', or 'unsure' when the learner has to compare.
 */
export function gradeAnswer({ userAnswer, meaning, sentenceTranslation = '', quizMode = 'reading', list = null }) {
  // What happened in a whole scene can be said in countless ways
  if (quizMode === 'listening') return give('unsure', 'Compare your answer with the scene below.');

  const answers = splitAnswer(userAnswer).map(parse);
  const best = (entries = []) => {
    const results = entries.map(parse).flatMap((entry) => answers.map((answer) => compare(answer, entry)));
    return { score: Math.max(0, ...results.map(({ score }) => score)), isOpposite: results.some((r) => r.isOpposite) };
  };
  const right = best([...splitMeaning(meaning), ...(list?.right || [])]);
  const almost = best(list?.almost);
  const wrong = best(list?.wrong);

  if (right.score >= GOOD && right.score >= Math.max(almost.score, wrong.score)) return give('correct');
  if (almost.score >= GOOD && almost.score >= wrong.score) return give('close');
  if (wrong.score >= GOOD) return give('incorrect');
  if (translatesLine(parse(userAnswer), sentenceTranslation)) return give('correct', 'Right, that is the whole line.');
  if (right.isOpposite && list) return give('incorrect', 'That is the opposite. Here is what it means.');
  return give('unsure');
}
