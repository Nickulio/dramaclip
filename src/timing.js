/**
 * Makes the times of a saved episode better in the background, while the learner looks through its
 * phrases or watches: every line gets a close look at the picture, a few minutes ahead of the learner.
 */
import {
  CLOSE_LOOK_TIMING_VERSION,
  PARTLY_TIMED_VERSION,
  planLooks,
  replaceRange,
  timeCards,
} from './closeLook.js';
import { getSetting, getTranscript, setSetting, upgradeEpisodeTiming } from './db.js';
import { fetchCaptions } from './episodeReader.js';
import { CAN_READ } from './edition.js';
import { askGemini, sleep } from './gemini.js';
import { mergeOcrLines } from './ocrLines.js';

// Far enough to stay ahead, and no more than that: looking takes a good part of Gemini's free limits
const AHEAD_SECONDS = 5 * 60;
const CHECK_MS = 5000;
const HOUR = 60 * 60 * 1000;

/** The lines as they are now, and the ranges that still need a close look. */
function whatIsLeft(saved) {
  const isDone = saved?.source !== 'gemini-ocr' || saved.timingVersion >= CLOSE_LOOK_TIMING_VERSION;
  if (isDone) return { lines: saved?.lines || [], untimed: [] };
  // Lines that were timed by eye can hold several cards or overlap
  const lines = saved.timingVersion > 0 ? saved.lines : mergeOcrLines(saved.lines);
  return { lines, untimed: saved.untimed || planLooks(lines) };
}

function saveRange(videoId, range, cards) {
  return upgradeEpisodeTiming(videoId, (saved) => {
    const { lines, untimed } = whatIsLeft(saved);
    const left = untimed.filter(([from]) => from !== range[0]);
    // Done already, by another tab or by the video's own captions
    if (left.length === untimed.length) return null;
    return {
      lines: replaceRange(lines, cards, range, left),
      timingVersion: left.length > 0 ? PARTLY_TIMED_VERSION : CLOSE_LOOK_TIMING_VERSION,
      untimed: left,
    };
  });
}

/** YouTube may have held the video's own captions back when it was read. Ask again, but not all the time. */
async function findCues(videoId, signal) {
  const nextCheckKey = `timingCheck:${videoId}`;
  if (Date.now() < (await getSetting(nextCheckKey, 0))) return [];
  const { status, cues } = await fetchCaptions(videoId, signal);
  if (cues.length === 0) await setSetting(nextCheckKey, Date.now() + (status === 'ok' ? 72 : 1) * HOUR);
  return cues;
}

async function improve(job) {
  const { videoId, controller } = job;
  const { signal } = controller;
  if (whatIsLeft(await getTranscript(videoId)).untimed.length === 0) return;
  let cues = [];
  findCues(videoId, signal).then((found) => (cues = found), () => {});

  const timeRange = async (lines, [from, until]) => {
    if (cues.length === 0) {
      const look = async (moments) => (await askGemini(videoId, { mode: 'time', moments }, { signal })).texts;
      return timeCards(lines, look, [from, until]);
    }
    // Captions say exactly when each subtitle is up, so reading it again beats any look
    const own = cues.filter(([start]) => start >= from && start < until);
    return own.length > 0 ? (await askGemini(videoId, { mode: 'read', cues: own }, { signal })).lines : [];
  };

  const unclear = new Set(); // ranges where the pictures did not show what was read, such as a song
  let misses = 0;
  let failures = 0;
  while (misses < 3 && failures < 3) {
    const { lines, untimed } = whatIsLeft(await getTranscript(videoId));
    if (untimed.length === 0) return;
    const position = job.getPosition();
    const range = untimed.find(
      ([from, until]) => until > position && from < position + AHEAD_SECONDS && !unclear.has(from)
    );
    try {
      if (!range) {
        await sleep(CHECK_MS, signal);
        continue;
      }
      const cards = await timeRange(lines, range);
      if (signal.aborted) return;
      failures = 0;
      misses = cards ? 0 : misses + 1;
      if (!cards) unclear.add(range[0]);
      else if (await saveRange(videoId, range, cards)) job.onImproved();
    } catch (err) {
      if (signal.aborted || (err.isFinal && !err.isShort)) return;
      failures += 1;
      await sleep(60 * 1000, signal);
    }
  }
}

let job = null;

/**
 * Start improving an episode, and keep at it until the function this returns is called. `getPosition`
 * tells where the learner is, and `onImproved` hears about every change that was saved. When the
 * player takes over from the analyze view, the work simply goes on.
 */
export function keepImprovingTiming(videoId, { getPosition, onImproved }) {
  if (!CAN_READ) return () => {};
  if (job?.videoId !== videoId || job.isOver) {
    job?.controller.abort();
    const mine = { videoId, controller: new AbortController(), getPosition, onImproved };
    job = mine;
    // Without all this the lines are still right, just not timed as well
    improve(mine)
      .catch(() => {})
      .finally(() => (mine.isOver = true));
  }
  const mine = job;
  clearTimeout(mine.stopTimer);
  if (mine.hasNews) onImproved();
  Object.assign(mine, { getPosition, onImproved, hasNews: false });
  return () => {
    if (mine.onImproved !== onImproved) return;
    mine.onImproved = () => (mine.hasNews = true);
    mine.stopTimer = setTimeout(() => mine.controller.abort(), 3000);
  };
}
