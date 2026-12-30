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

/** `replies` are [follows, contradicts] for each pair. The features put them into a few numbers. */
export function features(pairs, replies) {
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

/** 'correct', 'close' or 'incorrect'. */
export function judgeMeaning([meaning, plain]) {
  const alike = (meaning + plain) / 2;
  return alike >= -0.36 ? 'correct' : alike >= -0.5 ? 'close' : 'incorrect';
}

export function judgeScene([follows, contradicts]) {
  const fits = follows - contradicts;
  return fits >= 0.2 ? 'correct' : fits >= -0.05 ? 'close' : 'incorrect';
}
