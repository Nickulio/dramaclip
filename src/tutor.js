/**
 * The tutor: a bigger AI on the device. It is a second judge next to the small AI, and writes a short comment
 * on answers in Reading mode. It comes by itself with the first quiz, a download of about 470 MB, on devices
 * that can handle it.
 */
import { createAi } from './aiWorker.js';

const HERE_KEY = 'dramaclip-tutor-here'; // it was downloaded before
const LOADING_KEY = 'dramaclip-tutor-loading';
const TOO_HEAVY_KEY = 'dramaclip-tutor-too-heavy';
const MOST_FAILURES = 2;

export const tutor = createAi(() => new Worker(new URL('./tutor.worker.js', import.meta.url), { type: 'module' }));

// Storage can be switched off, and then nothing is remembered
const note = (key, isThere) => {
  try {
    if (isThere) localStorage.setItem(key, '1');
    else localStorage.removeItem(key);
  } catch {}
};
const has = (key) => {
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
};

// When a device runs out of memory the page simply closes, and nobody is left to say so. The note that is
// still there the next time tells that this happened. Leaving the page is no crash, so that takes it away
if (has(LOADING_KEY)) note(TOO_HEAVY_KEY, true);
const noteLoading = () => note(LOADING_KEY, tutor.status().state === 'loading' && document.visibilityState === 'visible');
document.addEventListener('visibilitychange', noteLoading);
window.addEventListener('pagehide', () => note(LOADING_KEY, false));

let failures = 0;
tutor.onStatus(({ state }) => {
  if (state === 'ready') note(HERE_KEY, true);
  if (state === 'failed') failures++;
  noteLoading();
});

let possible = null;
/** Whether this device has what it takes. A phone has too little memory for it, and often a data plan. */
export function canHaveTutor() {
  if (has(TOO_HEAVY_KEY)) return Promise.resolve(false);
  possible ||= (async () => {
    const isPhone = matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 600;
    if (isPhone || navigator.deviceMemory < 4 || navigator.connection?.saveData) return false;
    const adapter = await navigator.gpu?.requestAdapter();
    return Boolean(adapter?.features.has('shader-f16'));
  })().catch(() => false);
  return possible;
}

/** Gets it going. Without `mayDownload` only if it was downloaded before. */
export async function startTutor({ mayDownload }) {
  if (failures >= MOST_FAILURES || !(mayDownload || has(HERE_KEY)) || !(await canHaveTutor())) return;
  tutor.start();
}

/** How it leans between right, almost and wrong, or null when there is no tutor. See judge.js. */
export const askTutorToJudge = ({ hanzi }, { answer, meaning, scene }) =>
  tutor.ask({ isJudging: true, hanzi, answer, meaning, scene }, { patienceMs: 4000 });

/** What it wrote so far, without a half sentence at the end when `isDone`. */
function tidy(text, isDone) {
  const plain = text.replace(/\s*[\u2013\u2014]\s*/g, ', ').replace(/\s+/g, ' ').trim();
  return isDone && !/[.!?")]$/.test(plain) ? plain.replace(/[^.!?]*$/, '').trim() : plain;
}

/**
 * A comment on a checked answer in Reading mode, or '' when there is no tutor. `onText` gets it as it is
 * written. There are none on scenes in Listening mode, because it made things up about them.
 */
export async function askTutor(answer, verdict, clip, onText) {
  const { hanzi, meaning, sentence, sentenceTranslation: translation } = clip;
  const question = { answer, verdict, hanzi, meaning, sentence, translation };
  const text = await tutor.ask(question, { patienceMs: 45000, onText: (part) => onText(tidy(part, false)) });
  return tidy(text || '', true);
}
