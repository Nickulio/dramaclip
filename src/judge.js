import { MEANING, MEANING_TOGETHER, SCENE, SCENE_TOGETHER } from './judgeWeights.js';

/**
 * What the small AI is asked about an answer, and what its replies add up to. The AI only says how likely it
 * is that one English sentence follows from another, or contradicts it (see smallAi.worker.js). What that
 * means for a verdict was learned from 10,000 answers that were written and marked for this app.
 */
const quoted = (text) => `It means "${text}".`;
const tidy = (text) => String(text || '').toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ').replace(/[.!\s]+$/, '').trim();

const split = (text) => text.split(/[;/]/).map(tidy).filter(Boolean);
/** The meanings in "a; b (note)", without the notes unless there is nothing else. */
function splitMeaning(meaning) {
  const text = String(meaning || '');
  const main = split(text.replace(/\([^)]*\)/g, ' '));
  return main.length ? main : split(text.replace(/[()]/g, ' '));
}

/** The pairs of sentences to compare for an answer in Reading mode. */
export function meaningPairs({ answer, meaning, list }) {
  const said = tidy(answer);
  const glosses = splitMeaning(meaning).slice(0, 2);
  const right = (list?.right || []).filter((entry) => !glosses.includes(entry)).slice(0, 2);
  const wrong = (list?.wrong || []).slice(0, 1);
  const both = (kind, text, wrap) => [
    { kind: `${kind}>`, texts: [wrap(said), wrap(text)] },
    { kind: `${kind}<`, texts: [wrap(text), wrap(said)] },
  ];
  const plain = (text) => text;
  return [
    ...glosses.flatMap((text) => [...both('meaning', text, quoted), ...both('plain', text, plain)]),
    ...right.flatMap((text) => both('right', text, quoted)),
    ...wrong.flatMap((text) => both('wrong', text, quoted)),
  ];
}

/** For Listening mode: the whole scene, and every two sentences of it. */
export function scenePairs({ answer, scene }) {
  const said = tidy(answer);
  const sentences = scene.match(/[^.!?]+[.!?]*/g)?.map((part) => part.trim()).filter(Boolean) || [scene];
  const pieces = sentences.length > 2 ? sentences.slice(1).map((part, i) => `${sentences[i]} ${part}`).slice(0, 6) : [];
  return [
    { kind: 'scene', texts: [scene, said] },
    ...pieces.map((piece) => ({ kind: 'piece', texts: [piece, said] })),
  ];
}

const countWords = (text) => text.toLowerCase().split(/\s+/).filter(Boolean).length;
const saysNot = (text) =>
  /\b(not|no|never|without|nothing|nobody|isn'?t|don'?t|doesn'?t|didn'?t|can'?t|cannot|won'?t|wasn'?t|aren'?t)\b/i.test(text) ? 1 : 0;

// "They talk about food" is true, but does not show much
const isVague = (text) =>
  /\b(some|something|someone|somebody|somewhere|somehow|stuff|things?)\b|\b(talk|talks|talking|chat|chatting|conversation|discuss|discussing|argue|arguing) (about|over)\b|\bit'?s about\b/i.test(text) ? 1 : 0;

/** Puts `replies`, which are [follows, contradicts] for each pair, into a few numbers. */
function sumUp(pairs, replies) {
  const of = (kind) => replies.filter((_, i) => pairs[i].kind === kind);
  const best = (kind, side) => Math.max(0, ...of(kind).map((reply) => reply[side]));
  const alike = (kind) => {
    const back = of(`${kind}<`);
    const scores = of(`${kind}>`).map(([yes, no], i) => (yes + back[i][0] - no - back[i][1]) / 2);
    return Math.max(-1, ...scores);
  };
  return pairs[0].kind === 'scene'
    ? [best('scene', 0), best('scene', 1), best('piece', 0), Math.min(1, ...of('piece').map((reply) => reply[1]))]
    : [
        ...['meaning', 'plain', 'right', 'wrong'].map(alike),
        ...['meaning', 'plain', 'right', 'wrong'].flatMap((kind) => [best(`${kind}>`, 0), best(`${kind}<`, 0)]),
      ];
}

/** All the numbers a verdict is made of. `known` is what the prepared lists say about the answer. */
export function features(question, pairs, replies) {
  const sums = sumUp(pairs, replies);
  const { answer, meaning, known, scene } = question;
  if (scene) {
    return [...sums, sums[0] - sums[1], Math.min(1, countWords(answer) / 15), saysNot(answer), isVague(answer)];
  }
  const isNegated = [saysNot(answer), saysNot(meaning)];
  return [
    ...sums,
    sums[0] + sums[1],
    sums[2] - sums[3],
    known === 'close' ? 1 : 0,
    known === 'incorrect' ? 1 : 0,
    Math.min(1, countWords(answer) / 10),
    ...isNegated,
    isNegated[0] === isNegated[1] ? 0 : 1,
  ];
}

const add = (values, weights, start) => values.reduce((sum, value, k) => sum + value * weights[k], start);
const rowsOf = (weights, width) => (_, i) => weights.slice(i * width, (i + 1) * width);

/** Runs numbers through learned weights. Gives the chances of 'correct', 'close' and 'incorrect'. */
function weigh(numbers, { mean, sd, a, b, c, d }) {
  const inputs = numbers.map((value, k) => (value - mean[k]) / sd[k]);
  const hidden = b ? b.map(rowsOf(a, inputs.length)).map((row, i) => Math.tanh(add(inputs, row, b[i]))) : inputs;
  const scores = d.map(rowsOf(c, hidden.length)).map((row, i) => add(hidden, row, d[i]));
  const top = Math.max(...scores);
  const sizes = scores.map((score) => Math.exp(score - top));
  const total = add(sizes, [1, 1, 1], 0);
  return sizes.map((size) => size / total);
}

/** What the small AI thinks of an answer. */
export const judge = (question, numbers) => weigh(numbers, question.scene ? SCENE : MEANING);

/** Together with the tutor, who makes other mistakes. `lean` is how it leans between the three words. */
export const judgeTogether = (question, chances, lean) =>
  weigh([...chances.map((chance) => Math.log(chance + 0.01)), ...lean], question.scene ? SCENE_TOGETHER : MEANING_TOGETHER);

const VERDICTS = ['correct', 'close', 'incorrect'];

/** The verdict, or 'unsure' when it could just as well be another one. A scene has more than one good summary. */
export function decide(chances, isScene = false) {
  const best = Math.max(...chances);
  return best < (isScene ? 0.5 : 0.55) ? 'unsure' : VERDICTS[chances.indexOf(best)];
}
