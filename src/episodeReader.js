/**
 * How to get exact Chinese subtitles out of any episode. The video's own captions (in any language)
 * say when each subtitle is up, and Gemini reads the Chinese off the screen. What is needed differs
 * per video, so a quick look at a few moments comes first.
 */
import { getSetting, getTranscript, setSetting, upgradeEpisodeTiming } from './db.js';
import { matchToScreen, planParts, snapToCues } from './captionClock.js';
import { mergeOcrLines } from './ocrLines.js';
import { similarity } from './retimeStops.js';

const ROUGH_PART_SECONDS = 90;
const LOOKS = 5;
// Nobody says this many characters in the one second a picture is taken from, so they must be printed
const TOO_LONG_TO_HEAR = 9;
const HOUR = 60 * 60 * 1000;

const chineseOnly = (text) => String(text || '').replace(/[^\u3400-\u4DBF\u4E00-\u9FFF]/g, '');

/** Saved with a transcript: its times come from the video's own captions, not from Gemini's eye. */
export const CAPTION_TIMING_VERSION = 1;

/** What the video's own captions can tell us. No answer is not an error, just no help. */
export async function fetchCaptions(videoId, signal) {
  const nothing = { status: 'unreachable', title: null, durationSeconds: 0, cues: [], chinese: null };
  try {
    const resp = await fetch(`/api/transcript?videoId=${encodeURIComponent(videoId)}`, { signal });
    const payload = resp.ok ? await resp.json() : null;
    return Array.isArray(payload?.cues) ? payload : nothing;
  } catch (err) {
    if (signal?.aborted) throw err;
    return nothing;
  }
}

/** Cut an episode into parts for Gemini to read. */
export function planReading({ cues, durationSeconds }) {
  if (cues.length > 0) return planParts(cues);
  // Whole seconds, so every device asks for exactly the same parts and can share the answers
  const length = Math.floor(durationSeconds);
  const parts = [];
  for (let start = 0; start < length; start += ROUGH_PART_SECONDS) {
    parts.push({ start, end: Math.min(length, start + ROUGH_PART_SECONDS), cues: [] });
  }
  return parts;
}

/**
 * Whole seconds at which to look at the picture: a handful of lines, each near its start and again
 * near its end. All the starts come first, so the two looks at one line are far apart.
 */
export function pickMoments(cues) {
  // Up for two to three seconds is long enough to look twice, and short enough to be a single card.
  // Gemini sees about the middle of a second. Translations in brackets describe signs.
  const lines = cues
    .filter(([, , hint]) => !/^[([=]/.test(hint))
    .map(([start, end]) => ({ from: Math.ceil(start - 0.25), to: Math.floor(end - 0.65), length: end - start }))
    .filter(({ from, to }) => to > from);
  const picked = Array.from({ length: LOOKS }, (_, i) =>
    lines
      .slice(Math.floor((i * lines.length) / LOOKS), Math.floor(((i + 1) * lines.length) / LOOKS))
      .reduce((best, line) => (best && Math.abs(best.length - 2.6) <= Math.abs(line.length - 2.6) ? best : line), null)
  ).filter(Boolean);
  return [...picked.map(({ from }) => from), ...picked.map(({ to }) => to)];
}

/** The same without captions: the middle of the longest lines in the scenes that were read. */
export function pickLongLines(cards) {
  return cards
    .filter(({ text }) => chineseOnly(text).length >= TOO_LONG_TO_HEAR)
    .sort((a, b) => b.dur - a.dur)
    .slice(0, 2 * LOOKS)
    .map(({ start, dur }) => Math.floor(start + (dur - 1) / 2));
}

/**
 * What the pictures at those moments say about this video:
 *   'read'                the Chinese is burned in, so read the whole episode
 *   'captions-on-screen'  the video's own Chinese captions say word for word what is burned in
 *   'captions-only'       nothing Chinese is burned in, but the video has Chinese captions
 *   'listen'              no Chinese to read anywhere, so it has to be written down by ear
 *
 * With nothing to read, Gemini fills in what it hears, so text only counts as printed if it is too
 * long to have been heard, or the same at the start and the end of a line: guesses by ear differ,
 * because each second holds other words. `cards` is what was read there, if the times are rough.
 */
export function judgePictures({ moments, texts, chinese, cards = null }) {
  const seen = moments.map((at, i) => ({ start: at, dur: 1, text: chineseOnly(texts[i]) }));
  const otherLook = (i) => seen[(i + seen.length / 2) % seen.length].text;
  const wasRead = ({ start, text }) =>
    cards.some((card) => Math.abs(card.start - start) < 4 && similarity(card.text, text) >= 0.6);
  const printed = seen
    .filter((look, i) => {
      if (look.text.length >= TOO_LONG_TO_HEAR) return !cards || wasRead(look);
      return !cards && look.text && similarity(look.text, otherLook(i)) >= 0.75;
    })
    // The same words over and over are no proof
    .filter((look, i, all) => all.findIndex(({ text }) => similarity(text, look.text) >= 0.75) === i);
  if (printed.length < 2) return chinese ? 'captions-only' : 'listen';
  // Some "Chinese" tracks are machine translated back from English, so they have to prove themselves
  const isSame = chinese && !chinese.isAutoGenerated && matchToScreen(chinese.lines, printed) >= 0.8;
  return isSame ? 'captions-on-screen' : 'read';
}

/** Put the lines of all parts together. Rough ones still need cleaning up, exact ones must stay exact. */
export function joinParts(lines, isExact) {
  if (!isExact) return mergeOcrLines(lines);
  const sorted = [...lines].sort((a, b) => a.start - b.start);
  return sorted.filter((line, i) => i === 0 || line.start > sorted[i - 1].start);
}

/**
 * Give an episode that could only be timed by eye the exact times of its captions, once YouTube
 * shares them. Costs nothing: the Chinese has been read already. True if the times got better.
 */
export async function improveSavedTiming(videoId) {
  const saved = await getTranscript(videoId);
  if (saved?.source !== 'gemini-ocr' || saved.timingVersion >= CAPTION_TIMING_VERSION || !saved.lines?.length) return false;
  const nextCheckKey = `timingCheck:${videoId}`;
  if (Date.now() < (await getSetting(nextCheckKey, 0))) return false;

  const { status, cues } = await fetchCaptions(videoId);
  await setSetting(nextCheckKey, Date.now() + (status === 'ok' ? 72 : 1) * HOUR);
  const rough = mergeOcrLines(saved.lines);
  const lines = snapToCues(rough, cues);
  if (lines === rough) return false;
  return upgradeEpisodeTiming(videoId, { lines, timingVersion: CAPTION_TIMING_VERSION });
}
