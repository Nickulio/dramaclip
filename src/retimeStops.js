const DEFAULT_WINDOW_SECONDS = 12;

/** Leave a short breath after the line, but pause before the next card can flash up. */
function pausePoint(lineEnd, nextStart) {
  const gap = Number.isFinite(nextStart) ? nextStart - lineEnd : Infinity;
  return Number((lineEnd + Math.min(0.2, gap - 0.1)).toFixed(2));
}

/** Where a line starts and ends, and where to pause after it. */
export function stopTiming(line, nextLineStart) {
  const lineStart = Math.max(0, Number(line?.start) || 0);
  const dur = Math.min(8, Math.max(1.2, Number(line?.dur) || 2.5));
  // Cards that do not overlap are timed precisely enough to stop before the next one appears
  const isPrecise = nextLineStart >= lineStart + (Number(line?.dur) || 0) - 0.01;
  const nextStart = isPrecise ? nextLineStart : Infinity;
  const lineEnd = Number(Math.min(lineStart + dur, nextStart).toFixed(2));
  return { lineStart, lineEnd, stopTimestamp: pausePoint(lineEnd, nextStart) };
}

/** How alike two lines are, from 0 to 1, ignoring punctuation and spacing. */
export function similarity(a, b) {
  const chars = (text) => String(text || '').match(/[\p{L}\p{N}]/gu) || [];
  const rest = chars(b);
  const total = chars(a).length + rest.length;
  let shared = 0;
  for (const ch of chars(a)) {
    const at = rest.indexOf(ch);
    if (at >= 0) {
      rest.splice(at, 1);
      shared += 1;
    }
  }
  return total > 0 ? (2 * shared) / total : 0;
}

/**
 * Move an auto-generated stop onto the subtitle card that actually shows its word.
 * Used when an episode's subtitle timings get more precise: the learner keeps the same
 * stop (id, reviews, notes) while its pause point, replay range and sentence follow the
 * real on-screen card. Returns the original stop when nothing nearby resembles its line.
 */
export function retimeStop(stop, lines, windowSeconds = DEFAULT_WINDOW_SECONDS) {
  const hanzi = String(stop?.hanzi || '').trim();
  if (!hanzi || !Array.isArray(lines)) return stop;
  const from = Number(stop.lineStart ?? stop.timestamp) || 0;
  const to = Math.max(from, Number(stop.lineEnd ?? stop.timestamp) || from);

  let best = null;
  let bestScore = Infinity;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const start = Number(line?.start) || 0;
    if (start > to + windowSeconds) break;
    const end = start + (Number(line.dur) || 0);
    // Zero when the card overlaps the old line, otherwise the gap between them
    const distance = Math.max(0, start - to, from - end);
    if (distance > windowSeconds) continue;

    const text = String(line?.text || '');
    const hasWord = text.includes(hanzi);
    const alike = similarity(text, stop.sentence);
    // A word that was misread or split over two cards still belongs to the card with most of its line
    if (!hasWord && alike < 0.5) continue;
    // Words repeat between neighbouring cards, so the card that says the same thing beats a closer one
    const score = distance + (1 - alike) * windowSeconds + (hasWord ? 0 : 2 * windowSeconds);
    if (score < bestScore) {
      best = { start, end, text: hasWord ? text : stop.sentence, nextStart: Number(lines[i + 1]?.start) };
      bestScore = score;
    }
  }
  if (!best) return stop;

  const sentence = best.text.trim();
  return {
    ...stop,
    lineStart: Number(best.start.toFixed(2)),
    lineEnd: Number(best.end.toFixed(2)),
    timestamp: pausePoint(best.end, best.nextStart),
    sentence,
    // A translation belongs to the exact sentence it was written for
    sentenceTranslation: sentence === stop.sentence ? stop.sentenceTranslation || '' : '',
  };
}
