/**
 * The small AI that checks answers on the device. It is downloaded once (about 90 MB), stays in the browser,
 * and then works offline too. Nothing anybody types leaves the device.
 */
const RETRY_MS = 60 * 1000;
const listeners = new Set();
let worker = null;
let status = { state: 'off', progress: 0 }; // 'off' | 'loading' | 'ready' | 'failed'
let failedAt = 0;
let lastId = 0;
const waiting = new Map(); // id -> what to do with the reply

function setStatus(changes) {
  status = { ...status, ...changes };
  listeners.forEach((listener) => listener(status));
}

export const smallAiStatus = () => status;

/** Calls `listener` with every change. Gives back a function that stops it. */
export function onSmallAiStatus(listener) {
  listeners.add(listener);
  listener(status);
  return () => listeners.delete(listener);
}

function fail() {
  worker?.terminate();
  worker = null; // tried again a bit later
  failedAt = Date.now();
  waiting.forEach((resolve) => resolve(null));
  waiting.clear();
  setStatus({ state: 'failed', progress: 0 });
}

/** Safe to call as often as you like. */
export function startSmallAi() {
  if (worker || typeof Worker === 'undefined' || Date.now() - failedAt < RETRY_MS) return;
  setStatus({ state: 'loading', progress: 0 });
  worker = new Worker(new URL('./smallAi.worker.js', import.meta.url), { type: 'module' });
  worker.onerror = fail;
  worker.onmessage = ({ data }) => {
    if (data.id) {
      waiting.get(data.id)?.(data.verdict || null);
      waiting.delete(data.id);
    } else if (data.isReady) setStatus({ state: 'ready', progress: 100 });
    else if (data.error) fail();
    else setStatus({ progress: Math.max(status.progress, data.progress) });
  };
}

/**
 * 'correct', 'close' or 'incorrect', or null when the AI is not here yet or takes too long. A `question` is
 * { answer, meaning, list } in Reading mode and { answer, scene } in Listening mode.
 */
export function askSmallAi(question, patienceMs = 6000) {
  startSmallAi();
  if (!worker || status.state !== 'ready') return Promise.resolve(null);
  const id = ++lastId;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      waiting.delete(id);
      resolve(null);
    }, patienceMs);
    waiting.set(id, (verdict) => {
      clearTimeout(timer);
      resolve(verdict);
    });
    worker.postMessage({ id, question });
  });
}
