/** Repairs what people type in a hurry, so that neither the lists nor the small AI trip over it. */
const SLANG = {
  u: 'you', ur: 'your', r: 'are', im: "i'm", ive: "i've", dont: "don't", cant: "can't", wont: "won't", didnt: "didn't",
  doesnt: "doesn't", isnt: "isn't", arent: "aren't", wasnt: "wasn't", wouldnt: "wouldn't", couldnt: "couldn't",
  shouldnt: "shouldn't", hadnt: "hadn't", havent: "haven't", hasnt: "hasn't", thats: "that's", whats: "what's",
  theres: "there's", theyre: "they're", youre: "you're", alot: 'a lot', gonna: 'going to', wanna: 'want to',
  gotta: 'have to', kinda: 'kind of', sorta: 'sort of', dunno: "don't know", gimme: 'give me', lemme: 'let me',
  cuz: 'because', bc: 'because', coz: 'because', ofc: 'of course', nvm: 'never mind', idc: "i don't care",
  idk: "i don't know", tbh: 'to be honest', ngl: 'honestly', brb: 'be right back', rn: 'right now', nbd: 'no big deal',
  np: 'no problem', omg: 'oh my god', wtf: 'what the heck', wth: 'what the heck', smth: 'something', sth: 'something',
  smthn: 'something', sb: 'somebody', ppl: 'people', pls: 'please', plz: 'please', thx: 'thanks', srsly: 'seriously',
  sry: 'sorry', sus: 'suspicious', deffo: 'definitely', def: 'definitely', prob: 'probably', probs: 'probably',
  convo: 'conversation', abt: 'about', w: 'with', tho: 'though', thru: 'through', jelly: 'jealous', mins: 'minutes',
};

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

/** The closest of `words`, the first one if there are more, when it is no further off than `most`. */
function closest(typed, words, most) {
  let best = null;
  let steps = most + 1;
  for (const word of words) {
    if (Math.abs(word.length - typed.length) >= steps || word.length < 3) continue;
    const typos = countTypos(typed, word);
    // Hardly anybody gets the first letter wrong
    if (typos < steps && (typos === 0 || word[0] === typed[0])) [best, steps] = [word, typos];
  }
  return best;
}

/**
 * `known` is a list of English words, the most common first, and `hints` are texts with the words that are
 * likely here, such as the meaning of the phrase.
 */
export function fixTypos(text, known, hints = []) {
  const vocabulary = (known.set ||= new Set(known));
  const common = (known.common ||= known.slice(0, 12000));
  const expected = [...new Set(hints.join(' ').toLowerCase().match(/[a-z]{3,}/g) || [])];
  const expectedSet = new Set(expected);
  const isWord = (word) => vocabulary.has(word) || expectedSet.has(word);

  const fix = (typed) => {
    const word = typed.toLowerCase();
    if (Object.hasOwn(SLANG, word)) return SLANG[word];
    if (word.length < 3 || word.includes("'") || isWord(word)) return typed;
    // "woood", "omggg"
    const calm = [word.replace(/(.)\1{2,}/g, '$1$1'), word.replace(/(.)\1+/g, '$1')].find(isWord);
    if (calm) return calm;
    return (
      closest(word, expected, word.length >= 6 ? 2 : 1) ||
      (word.length >= 4 && closest(word, common, 1)) ||
      (word.length >= 8 && closest(word, common, 2)) ||
      typed
    );
  };
  return String(text || '').replace(/[’‘`]/g, "'").replace(/[a-z']+/gi, fix);
}
