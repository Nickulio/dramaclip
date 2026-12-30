/**
 * The tutor: a bigger AI on the device. It is a second judge next to the small AI, and writes a short comment
 * on every answer. It is a download of about 470 MB and needs a graphics chip, so it is only there for people
 * who turn it on.
 */
import { createAi } from './aiWorker.js';
import { getSetting, setSetting } from './db.js';

const SETTING = 'tutorOn';
const LOADING_KEY = 'dramaclip-tutor-loading';

export const tutor = createAi(() => new Worker(new URL('./tutor.worker.js', import.meta.url), { type: 'module' }));

// When a device runs out of memory the page simply closes, and nobody is left to say so. The note that is
// still there the next time tells that this happened
const note = {
  write: () => localStorage.setItem(LOADING_KEY, '1'),
  erase: () => localStorage.removeItem(LOADING_KEY),
  isThere: () => localStorage.getItem(LOADING_KEY) === '1',
};
tutor.onStatus(({ state }) => {
  try {
    if (state === 'ready' || state === 'failed') note.erase();
  } catch {}
});

let possible = null;
/** Whether this device has what it takes. */
export function canHaveTutor() {
  possible ||= (async () => {
    const adapter = await navigator.gpu?.requestAdapter();
    return Boolean(adapter?.features.has('shader-f16'));
  })().catch(() => false);
  return possible;
}

export const isTutorOn = () => getSetting(SETTING, false).catch(() => false);

export async function turnTutor(isOn) {
  await setSetting(SETTING, isOn);
  if (isOn) await startTutor();
  else tutor.stop();
}

/** Gets it going for people who turned it on. */
export async function startTutor() {
  if (!(await isTutorOn()) || !(await canHaveTutor())) return;
  try {
    if (note.isThere() && tutor.status().state === 'off') {
      note.erase();
      await setSetting(SETTING, false);
      return;
    }
    if (tutor.status().state !== 'ready') note.write();
  } catch {}
  tutor.start();
}

/** How it leans between right, almost and wrong, or null when there is no tutor. See judge.js. */
export const askTutorToJudge = ({ hanzi }, { answer, meaning, scene }) =>
  tutor.ask({ isJudging: true, hanzi, answer, meaning, scene }, { patienceMs: 8000 });

/** What it wrote so far, without a half sentence at the end when `isDone`. */
function tidy(text, isDone) {
  const plain = text.replace(/\s*[\u2013\u2014]\s*/g, ', ').replace(/\s+/g, ' ').trim();
  return isDone && !/[.!?")]$/.test(plain) ? plain.replace(/[^.!?]*$/, '').trim() : plain;
}

/** A comment on an answer that was checked, or '' when there is no tutor. `onText` gets it as it is written. */
export async function askTutor(answer, verdict, clip, { isListening = false, onText = () => {} } = {}) {
  if (isListening && !clip.sceneEnglish) return '';
  const { hanzi, meaning, sentence, sentenceTranslation: translation } = clip;
  const question = isListening
    ? { answer, verdict, scene: clip.sceneEnglish }
    : { answer, verdict, hanzi, meaning, sentence, translation };
  const text = await tutor.ask(question, { patienceMs: 45000, onText: (part) => onText(tidy(part, false)) });
  return tidy(text || '', true);
}
