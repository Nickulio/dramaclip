/** What was studied on which day: seconds watched, and how the quizzes went. The newest 120 days are kept. */
import { getSetting, setSetting } from './db.js';
import { localDateKey } from './sm2.js';

const KEY = 'studyLog';
const KEPT_DAYS = 120;
const EMPTY = { seconds: 0, right: 0, almost: 0, missed: 0 };

let queue = Promise.resolve(); // one after the other, or two at once would lose one

/** Adds to today. A negative number takes something back. */
export function addToLog(changes) {
  queue = queue
    .then(async () => {
      const log = await getSetting(KEY, {});
      const day = localDateKey();
      const today = { ...EMPTY, ...log[day] };
      for (const [key, by] of Object.entries(changes)) today[key] = Math.max(0, today[key] + by);
      const days = Object.entries({ ...log, [day]: today }).sort(([a], [b]) => (a < b ? 1 : -1));
      await setSetting(KEY, Object.fromEntries(days.slice(0, KEPT_DAYS)));
    })
    .catch(() => {});
  return queue;
}

export const kindOfVerdict = (verdict) => ({ correct: 'right', close: 'almost' })[verdict] || 'missed';

/** The last seven days, today at the end, with everything before in the totals. */
export function summarize(log, now = new Date()) {
  const week = Array.from({ length: 7 }, (_, i) => {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6 + i);
    return { date, ...EMPTY, ...log[localDateKey(date)] };
  });
  const total = { ...EMPTY };
  for (const day of Object.values(log)) for (const key of Object.keys(EMPTY)) total[key] += Number(day[key]) || 0;
  const answers = total.right + total.almost + total.missed;
  return { week, total, answers, accuracy: answers > 0 ? Math.round((total.right / answers) * 100) : null };
}

export const readSummary = async () => summarize(await getSetting(KEY, {}));

export function formatMinutes(seconds) {
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export const GOALS = [5, 10, 20];
export const DEFAULT_GOAL = 10;

/** How today is going against the goal, in words that never blame anybody. */
export function describeGoal(seconds, goalMinutes) {
  const minutes = Math.floor(seconds / 60);
  const isMet = minutes >= goalMinutes;
  const left = goalMinutes - minutes;
  return {
    percent: Math.min(100, Math.round((seconds / 60 / goalMinutes) * 100)),
    progress: isMet ? `${minutes} min` : `${minutes} of ${goalMinutes} min`,
    message: isMet
      ? 'Goal reached. Anything more is a bonus.'
      : seconds < 30
        ? 'Any few minutes count.'
        : `${left === 1 ? 'One more minute' : `${left} more minutes`} if you feel like it.`,
  };
}
