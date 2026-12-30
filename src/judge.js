import { MEANING, SCENE } from './judgeWeights.js';

/**
 * What the small AI is asked about an answer, and what its replies add up to. The AI only says how likely it
 * is that one English sentence follows from another, or contradicts it. See smallAi.worker.js.
 */
const quoted = (text) => `It means "${text}".`;
const tidy = (text) => String(text || '').toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ').replace(/[.!\s]+$/, '').trim();

const splitMeaning = (meaning) =>
  String(meaning || '')
    .replace(/\([^)]*\)/g, ' ')
    .split(/[;/]/)
    .map(tidy)
    .filter(Boolean);

/** The pairs of sentences to compare for an answer in Reading mode. */
export function meaningPairs({ answer, meaning, list }) {
  const said = tidy(answer);
  const glosses = splitMeaning(meaning).slice(0, 3);
  const right = (list?.right || []).filter((entry) => !glosses.includes(entry)).slice(0, 4);
  const wrong = (list?.wrong || []).slice(0, 3);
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
  if (scene) return [...sums, sums[0] - sums[1], Math.min(1, countWords(answer) / 15), saysNot(answer)];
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

const VERDICTS = ['correct', 'close', 'incorrect'];

/**
 * 'correct', 'close' or 'incorrect'. How much each number counts was learned from 8,000 answers that were
 * written and marked for this app, see judgeWeights.js.
 */
export function judge(question, numbers) {
  const { mean, sd, a, b, c, d } = question.scene ? SCENE : MEANING;
  const inputs = numbers.map((value, k) => (value - mean[k]) / sd[k]);
  const hidden = b.map((start, i) => Math.tanh(inputs.reduce((sum, x, k) => sum + a[i * inputs.length + k] * x, start)));
  const scores = d.map((start, i) => hidden.reduce((sum, x, k) => sum + c[i * hidden.length + k] * x, start));
  return VERDICTS[scores.indexOf(Math.max(...scores))];
}
