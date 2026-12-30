/**
 * What was written down beforehand for the phrases of all series: right answers, answers that are almost
 * right, and mix-ups. scripts/add-series.mjs adds to them. Kept on the device, so they work offline too.
 */
import { getSetting, setSetting } from './db.js';

const KEY = 'answerLists';
const PATIENCE_MS = 3000;

let lists = null; // a promise, once somebody asked

async function download() {
  const resp = await fetch('/data/answers.json', { signal: AbortSignal.timeout(20000) });
  if (!resp.ok) throw new Error('The answers could not be loaded.');
  const latest = await resp.json();
  setSetting(KEY, latest).catch(() => {});
  return latest;
}

/** The ones from last time are there at once. The latest take over as soon as they are in. */
export function loadAnswerLists() {
  lists ||= getSetting(KEY, null)
    .catch(() => null)
    .then((saved) => {
      const latest = download();
      latest.then(() => (lists = latest)).catch(() => {});
      return saved || latest;
    })
    .catch(() => {
      lists = null; // tried again with the next quiz
      return {};
    });
  return lists;
}

/** { right, almost, wrong } for a phrase, or null when there is none, or it takes too long to load. */
export async function getAnswerList(word) {
  const tooLate = new Promise((resolve) => setTimeout(resolve, PATIENCE_MS, {}));
  return (await Promise.race([loadAnswerLists(), tooLate]))[word] || null;
}
