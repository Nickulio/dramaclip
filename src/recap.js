/** The end of an episode: when it is over, what was learned in it, and which one comes after. */

const AFTER_LAST_LINE = 2; // seconds
const CREDITS = 145; // seconds of song and names at the end of nearly every episode
const MIN_COVERED = 0.8; // subtitles that stop earlier than this were cut off, and say nothing about the end

/** When the talking is over and only the credits are left, not a last scene without words, or Infinity when the subtitles do not tell. */
export function creditsStart(lines, stops, duration) {
  const last = lines.at(-1);
  if (!last || !(duration > 0)) return Infinity;
  const end = Math.max(last.start + last.dur, ...stops.map((stop) => stop.timestamp));
  return end < duration * MIN_COVERED ? Infinity : Math.max(end + AFTER_LAST_LINE, duration - CREDITS);
}

/**
 * The phrases of an episode by how their last quiz went, and what was put in Review by hand. `deck` is all of
 * the learner's review cards, `known` the words marked as known on this visit, which are no clips any more.
 */
export function sumUp({ videoId, clips, deck, known = [] }) {
  const asked = clips.filter((clip) => clip.lastGrade);
  const missed = asked.filter((clip) => clip.lastGrade === 'missed');
  const learned = [...new Set([...asked.filter((clip) => clip.lastGrade !== 'missed').map((clip) => clip.hanzi), ...known])];
  const saved = deck.filter((card) => card.videoId === videoId && (!card.clipId || card.starredAt)).map((card) => card.word);
  return { learned, missed, saved };
}

/** `found` is { series, episode }. Null after the last one. */
export function episodeAfter(found) {
  if (!found) return null;
  const { series, episode } = found;
  const later = series.episodes.filter(({ num }) => num > episode.num).sort((a, b) => a.num - b.num);
  return later[0] ? { series, episode: later[0] } : null;
}

/** Calls `onTick` with the seconds left, now and every second, and then `onDone`. Returns how to stop it. */
export function countDown(seconds, { onTick, onDone }) {
  let left = seconds;
  onTick(left);
  const timer = setInterval(() => {
    left -= 1;
    if (left > 0) {
      onTick(left);
      return;
    }
    clearInterval(timer);
    onDone();
  }, 1000);
  return () => clearInterval(timer);
}
