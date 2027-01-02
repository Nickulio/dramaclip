/**
 * Picks the phrases of an episode that are worth a quiz: first by itself, then with a better taste. That
 * is Gemini's, or `goodPicks` when it was asked about this episode before.
 */
import { analyzeTranscript, buildStopsFromCuratedPicks } from './analyzer.js';

export async function pickPhrases({
  lines,
  lexicon,
  videoTitle = '',
  targetCount,
  minSpacingSeconds,
  knownWords = new Set(),
  seenWords = new Set(),
  excludeWords = new Set(),
  feedbackMap,
  goodPicks = null,
  keptStops = [],
  onlyChecked = false,
  onAskGemini = () => {},
}) {
  const result = analyzeTranscript({
    lines,
    lexicon,
    knownWords,
    seenWords,
    excludeWords,
    feedbackMap,
    targetCount,
    minSpacingSeconds,
    keptStops,
    onlyChecked,
  });
  const own = { stops: result.stops, stats: result.stats, curatedCount: 0 };
  if (!(result.candidates?.length >= 3) && !(result.sampleLines?.length >= 6)) return own;

  let picks = goodPicks;
  if (!picks) {
    onAskGemini();
    // It sees both the best candidates and lines from the whole episode
    picks = await askForPicks({
      videoTitle,
      targetCount,
      alreadySeenWords: [...excludeWords, ...seenWords]
        .filter((word) => lines.some(({ text }) => text.includes(word)))
        .slice(0, 120),
      candidates: result.candidates.map(({ _raw, ...c }) => c),
      sampleLines: result.sampleLines || [],
    });
  }
  if (picks.length === 0) return own;
  const stops = buildStopsFromCuratedPicks({
    curatorPool: result.candidates,
    parsedLines: result.parsedLines || [],
    lexicon,
    fallbackStops: result.stops,
    picks: picks.filter(({ word }) => !knownWords.has(word) && !excludeWords.has(word)),
    targetCount,
    minSpacingSeconds,
    keptStops,
  });
  if (stops.length === 0) return own;
  return { stops, stats: result.stats, curatedCount: stops.filter((stop) => stop.isCurated).length };
}

/** Nothing when offline or too slow: the app's own picks are good too. */
async function askForPicks(request) {
  try {
    const resp = await fetch('/api/curate-phrases', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(24000),
      body: JSON.stringify(request),
    });
    const { picks } = resp.ok ? await resp.json() : {};
    return Array.isArray(picks) ? picks : [];
  } catch {
    return [];
  }
}
