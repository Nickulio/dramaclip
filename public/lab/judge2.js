const words = (t) => t.toLowerCase().split(/\s+/).filter(Boolean).length;
const no = (t) => (/\b(not|no|never|without|nothing|nobody|isn'?t|don'?t|doesn'?t|didn'?t|can'?t|cannot|won'?t|wasn'?t|aren'?t)\b/i.test(t) ? 1 : 0);
export const extra = {
  meaning: (f, q, lib) => [...f, f[0] + f[1], f[2] - f[3], lib === 'close' ? 1 : 0, lib === 'incorrect' ? 1 : 0, Math.min(1, words(q.answer) / 10), no(q.answer), no(q.meaning), no(q.answer) !== no(q.meaning) ? 1 : 0],
  scene: (f, q) => [...f, f[0] - f[1], Math.min(1, words(q.answer) / 15), no(q.answer)],
};
