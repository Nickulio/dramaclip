/** Going through an episode line by line. Lines are { start, dur }, in order, and times are in seconds. */

const LEAD = 0.2; // a jump lands a moment before its line, and that still counts as being there
const BREATH = 0.1; // pausing takes the player a moment, and the next subtitle must not flash up

const indexAt = (lines, now) => lines.findLastIndex(({ start }) => start <= now + LEAD);

/** The line before (-1) or after (1) the one that is being said, or was said last. */
export function stepLine(lines, now, step) {
  const at = indexAt(lines, now);
  return step < 0 ? lines[Math.max(0, at - 1)] : lines[at + 1];
}

/** Where to pause after a line, with its subtitle still up. */
export function pauseAfter(lines, i) {
  const { start, dur } = lines[i];
  const end = Math.min(start + dur, lines[i + 1]?.start ?? Infinity);
  return Math.max(start + 0.2, end - BREATH);
}

/** The pause between two moments, as { time, line }, if a line ends there. */
export function pauseBetween(lines, from, to) {
  for (let i = Math.max(0, indexAt(lines, from) - 1); i < lines.length && lines[i].start <= to; i++) {
    const time = pauseAfter(lines, i);
    if (time > from && time <= to) return { time, line: lines[i] };
  }
  return null;
}
