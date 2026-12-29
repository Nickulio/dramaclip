/**
 * Turns what Gemini reads off the screen into subtitle cards: episode time, one entry per card,
 * never overlapping. Gemini gets one time stamp per second of video, so these times are only good
 * to about a second. Episodes measured from the picture carry a `timingVersion` and skip all this.
 * Shared by /api/ocr-subs, the episode reader and the player.
 */
import { similarity } from './retimeStops.js';

const HANZI_RE = /[\u3400-\u4DBF\u4E00-\u9FFF]/;

// A burned-in card is one short row, so anything longer is several cards read as one
const MAX_CARD_CHARS = 16;
// Starts closer together than this are really one whole second shared by several cards
const SAME_START_SECONDS = 0.3;

const wordSegmenter =
  typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('zh', { granularity: 'word' }) : null;

const round = (n) => Number(n.toFixed(2));
const hanziCount = (text) => [...text].filter((ch) => HANZI_RE.test(ch)).length;
const shortestFor = (text) => 0.5 + hanziCount(text) * 0.12;
const typicalFor = (text) => 1 + hanziCount(text) * 0.2;
const longestFor = (text) => Math.min(12, 3 + hanziCount(text) * 0.4);

/** Accepts 125.4, "125.4", "02:05.4", "02:05,4" and "1:02:05.4". Anything else is NaN. */
export function parseTimestampValue(value) {
  if (typeof value === 'number') return value;
  const parts = String(value ?? '')
    .replace(',', '.')
    .split(':')
    .map((p) => parseFloat(p));
  return parts.length > 3 ? NaN : parts.reduce((total, n) => total * 60 + n, 0);
}

/** Parse the model's JSON. If it was cut off or malformed, keep every entry that is complete. */
export function repairAndParseJson(rawText) {
  const cleaned = String(rawText || '')
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```$/, '')
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const lines = [];
    for (const [entry] of cleaned.matchAll(/\{(?:[^{}"]|"(?:\\.|[^"\\])*")*\}/g)) {
      try {
        lines.push(JSON.parse(entry));
      } catch {
        // Skip a malformed entry
      }
    }
    if (lines.length > 0) return { lines };
    throw new Error('Could not parse Gemini subtitle JSON response');
  }
}

/** Share a stretch of time between cards in proportion to how much text each one holds. */
function shareTime(cards, from, until) {
  const total = cards.reduce((sum, c) => sum + hanziCount(c.text) + 1, 0);
  let at = from;
  return cards.map((card) => {
    const timed = { ...card, start: at, dur: ((until - from) * (hanziCount(card.text) + 1)) / total };
    at += timed.dur;
    return timed;
  });
}

/** Break text that holds several cards where it pauses, or else between words. */
export function splitCardText(text) {
  const texts = [];
  const add = (piece, glue, limit) => {
    const last = texts.length - 1;
    if (last >= 0 && hanziCount(texts[last] + piece) <= limit) texts[last] += glue + piece;
    else texts.push(piece);
  };
  for (const phrase of String(text).match(/[^\s，,。！？!?；;、]+[！？!?]*/g) || []) {
    const length = hanziCount(phrase);
    if (length <= MAX_CARD_CHARS || !wordSegmenter) {
      add(phrase, ' ', MAX_CARD_CHARS);
      continue;
    }
    // No pause to split at, so aim for even halves (or thirds) that end on a whole word
    const even = Math.ceil(length / Math.ceil(length / (MAX_CARD_CHARS - 2))) + 1;
    [...wordSegmenter.segment(phrase)].forEach(({ segment }, i) => {
      if (i === 0) texts.push(segment);
      else add(segment, '', even);
    });
  }
  return texts;
}

function splitMergedCard(card) {
  if (hanziCount(card.text) <= MAX_CARD_CHARS) return [card];
  const texts = splitCardText(card.text);
  return shareTime(texts.map((text) => ({ ...card, text })), card.start, card.start + card.dur);
}

/**
 * Put lines from one or many parts of an episode in order as clean cards: no repeats where two
 * parts meet, no overlaps, no blinking between back-to-back cards, no impossible durations.
 */
export function mergeOcrLines(allLines, endsAt = Infinity) {
  const sorted = allLines
    .filter((l) => l?.text && Number.isFinite(l.start))
    .map((l) => ({ ...l, dur: l.dur > 0 ? Math.min(l.dur, longestFor(l.text)) : typicalFor(l.text) }))
    .sort((a, b) => a.start - b.start);

  const unique = [];
  for (const line of sorted) {
    const prev = unique[unique.length - 1];
    // The same card seen by the parts on both sides of a cut, or repeated by the model
    if (prev?.text === line.text && line.start - (prev.start + prev.dur) <= 1.2) {
      prev.dur = Math.max(prev.dur, line.start + line.dur - prev.start);
    } else {
      unique.push(line);
    }
  }

  const split = unique.flatMap((line, i) => {
    const room = (unique[i + 1]?.start ?? endsAt) - line.start;
    const dur = Math.min(Math.max(line.dur, shortestFor(line.text)), room);
    return splitMergedCard({ ...line, dur });
  });

  // Whole-second answers can give neighbours the same start, so let them share the time there is
  const cards = [];
  for (let i = 0; i < split.length; ) {
    const from = split[i].start;
    let j = i + 1;
    while (j < split.length && split[j].start - from < SAME_START_SECONDS) j++;
    const group = split.slice(i, j);
    const needed = group.reduce((sum, c) => sum + shortestFor(c.text), from);
    const until = Math.min(Math.max(needed, ...group.map((c) => c.start + c.dur)), split[j]?.start ?? endsAt);
    cards.push(...(group.length > 1 ? shareTime(group, from, until) : group));
    i = j;
  }

  for (const card of cards) card.start = round(card.start);
  return cards.map((card, i) => {
    const room = (cards[i + 1]?.start ?? endsAt) - card.start;
    const dur = Math.max(card.dur, shortestFor(card.text));
    // A gap too short to notice would only make the pinyin blink
    return { ...card, dur: round(room - dur < 0.35 ? room : dur) };
  });
}

/**
 * Gemini's "what is on screen in this second" answers, as [moment, text]. Seconds count from where
 * the clip starts, which can be halfway into one, and it looks about in the middle of each.
 */
export function sightingsFrom(answers, clipStart, clipEnd) {
  const first = Math.floor(clipStart);
  const entries = (Array.isArray(answers) ? answers : [])
    .map((entry) => [parseTimestampValue(entry?.at), String(entry?.t ?? '').replace(/\s+/g, ' ').trim()])
    .filter(([second]) => second >= 0);
  // Some answers count from 00:00 instead of the time in the episode, see normalizeChunkLines
  const votes = entries.reduce(
    (sum, [second]) => sum + (second >= first && second < clipEnd) - (second < clipEnd - clipStart),
    0
  );
  const offset = clipStart - (votes < 0 ? 0 : first) + 0.5;
  return entries
    .map(([second, text]) => [round(second + offset), text])
    .filter(([at]) => at > clipStart && at < clipEnd);
}

/** Cards from looking once a second: each runs from its first to its last sighting. */
export function cardsFromSightings(sightings) {
  const cards = [];
  let isUp = false;
  for (const [at, text] of sightings) {
    const last = cards[cards.length - 1];
    // The same card can be read a character differently from one second to the next
    if (isUp && text && similarity(last.text, text) >= 0.75) last.dur = round(at + 0.5 - last.start);
    else if (text) cards.push({ start: round(at - 0.5), dur: 1, text });
    isUp = Boolean(text);
  }
  return cards;
}

/** Convert one part's answer to clean cards in episode time. */
export function normalizeChunkLines(rawLines, chunkStart, chunkEnd) {
  const raw = (Array.isArray(rawLines) ? rawLines : [])
    .map((item) => {
      const s = parseTimestampValue(item?.s ?? item?.start);
      const e = parseTimestampValue(item?.e ?? item?.end);
      const d = parseTimestampValue(item?.d ?? item?.dur ?? item?.duration);
      const text = String(item?.t ?? item?.text ?? '').replace(/\s+/g, ' ').trim();
      return { s, dur: e > s ? e - s : d > 0 ? d : 0, text };
    })
    .filter((x) => x.s >= 0 && HANZI_RE.test(x.text));

  // Times should be episode time, but some answers count from the start of the clip instead.
  // Every line that can only be one of the two votes; if none can tell, trust the prompt.
  const votes = raw.reduce(
    (sum, { s }) => sum + (s >= chunkStart && s <= chunkEnd) - (s <= chunkEnd - chunkStart),
    0
  );
  const shift = votes < 0 ? chunkStart : 0;

  const lines = [];
  for (const { s, dur, text } of raw) {
    // Nothing outside the clip was visible, so a card can neither start nor end out there.
    // Allow a little slack at the front, where whole-second answers round down.
    const at = s + shift;
    const start = Math.max(chunkStart, at);
    if (start - at <= 2 && start < chunkEnd) {
      lines.push({ start, dur: Math.max(0, Math.min(at + dur, chunkEnd) - start), text });
    }
  }
  return mergeOcrLines(lines, chunkEnd);
}
