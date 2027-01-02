/** Quizzes that fit the learner. The level is the HSK level they are at, or 0 for everything. */
import { analyzeTranscript } from './analyzer.js';
import { getSetting } from './db.js';
import { loadLexicalData } from './dictionary.js';
import { textBetween } from './subtitles.js';

const REACH = 2; // how many levels above their own still make a good quiz

export const LEVELS = [
  { level: 0, label: 'No level: show me everything' },
  { level: 1, label: 'HSK 1: first words' },
  { level: 2, label: 'HSK 2: simple everyday talk' },
  { level: 3, label: 'HSK 3: simple conversations' },
  { level: 4, label: 'HSK 4: most everyday topics' },
  { level: 5, label: 'HSK 5: films and the news' },
  { level: 6, label: 'HSK 6: nearly everything' },
];

export const getLevel = async () => Number(await getSetting('hskLevel', 0)) || 0;

/** Everyday phrases are on no HSK list, and are good at any level. */
export function fitsLevel(hskLevel, level) {
  if (!level || !hskLevel) return true;
  return Number(hskLevel) >= level && Number(hskLevel) <= level + REACH;
}

/** The words that are too easy or too hard. */
export function wordsOutside(lexicon, level) {
  if (!level) return [];
  return Object.keys(lexicon.hsk).filter((word) => !fitsLevel(lexicon.hsk[word], level));
}

/** Trades the phrases that do not fit for others from the same episode, as many as there are. */
export async function fitStops(stops, { lines, english, knownWords, level, gapSeconds = 90 }) {
  const kept = stops.filter((stop) => fitsLevel(stop.hskLevel, level));
  const missing = stops.length - kept.length;
  if (missing === 0) return stops;
  const lexicon = await loadLexicalData();
  const { stops: picks } = analyzeTranscript({
    lines,
    lexicon,
    knownWords,
    excludeWords: new Set([...knownWords, ...stops.map((stop) => stop.hanzi), ...wordsOutside(lexicon, level)]),
    targetCount: 30,
    minSpacingSeconds: gapSeconds / 2,
  });
  // Words with a level are sure to fit it, so the others only fill up what is left
  const surest = [...picks.filter((pick) => pick.hskLevel), ...picks.filter((pick) => !pick.hskLevel)];
  for (const { lineIndex, _raw, ...pick } of surest) {
    if (kept.length >= stops.length) break;
    if (!fitsLevel(pick.hskLevel, level)) continue;
    if (kept.some((stop) => Math.abs(stop.timestamp - pick.timestamp) < gapSeconds)) continue;
    kept.push({ ...pick, sentenceTranslation: textBetween(english, pick.lineStart, pick.lineEnd) });
  }
  return kept.sort((a, b) => a.timestamp - b.timestamp);
}
