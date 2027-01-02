const SOLID_DAYS = 21; // a word that is this long between two reviews has stuck

/** How many words of each HSK level are known, and how many are on their way in the review deck. */
export function countMastery(hsk, knownWords, deck) {
  const levels = Array.from({ length: 6 }, (_, i) => ({ level: i + 1, total: 0, known: 0, learning: 0 }));
  for (const level of Object.values(hsk)) levels[level - 1].total += 1;
  const known = new Set(knownWords);
  for (const { word, intervalDays } of deck) if (intervalDays >= SOLID_DAYS) known.add(word);
  for (const word of known) if (hsk[word]) levels[hsk[word] - 1].known += 1;
  for (const { word } of deck) if (hsk[word] && !known.has(word)) levels[hsk[word] - 1].learning += 1;
  return levels;
}
