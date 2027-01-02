const EPISODE_MINUTES = 45;
const round = (n) => Math.round(n * 10) / 10;

/** What the two pacing sliders come to in an episode of usual length. */
export function describePacing(wanted, gapSeconds) {
  const room = Math.max(1, Math.floor((EPISODE_MINUTES * 60) / gapSeconds));
  const count = Math.min(wanted, room);
  const text = `About ${count} quizzes in a ${EPISODE_MINUTES}-min episode, one every ${round(EPISODE_MINUTES / count)} min.`;
  return wanted > room ? `${text} That gap leaves no room for all ${wanted}: make it shorter to get more.` : text;
}

/** The quizzes that fit the learner's own pacing: never closer together than the gap, and spread over the whole episode. */
export function spaceOut(stops, wanted, gapSeconds) {
  const apart = [];
  for (const stop of [...stops].sort((a, b) => a.timestamp - b.timestamp)) {
    if (apart.length === 0 || stop.timestamp - apart.at(-1).timestamp >= gapSeconds) apart.push(stop);
  }
  if (apart.length <= wanted) return apart;
  return Array.from({ length: wanted }, (_, i) => apart[Math.floor((i * apart.length) / wanted)]);
}
