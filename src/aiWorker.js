/** Talks to an AI in a worker: starts it, says how far the download is, and sends questions to it. */
const RETRY_MS = 60 * 1000;

export function createAi(makeWorker) {
  const listeners = new Set();
  const waiting = new Map(); // id -> { resolve, onText }
  let worker = null;
  let failedAt = 0;
  let lastId = 0;
  let status = { state: 'off', progress: 0 }; // 'off' | 'loading' | 'ready' | 'failed'

  function setStatus(changes) {
    status = { ...status, ...changes };
    listeners.forEach((listener) => listener(status));
  }

  function stop(state) {
    worker?.terminate();
    worker = null;
    waiting.forEach(({ resolve }) => resolve(null));
    waiting.clear();
    setStatus({ state, progress: 0 });
  }

  function fail() {
    failedAt = Date.now(); // tried again a bit later
    stop('failed');
  }

  function receive({ data }) {
    const { id, text, isReady, error, progress } = data;
    if (id && text !== undefined) waiting.get(id)?.onText?.(text);
    else if (id) {
      waiting.get(id)?.resolve(data.answer || null);
      waiting.delete(id);
    } else if (isReady) setStatus({ state: 'ready', progress: 100 });
    else if (error) fail();
    else setStatus({ progress: Math.max(status.progress, progress) });
  }

  /** Safe to call as often as you like. */
  function start() {
    if (worker || typeof Worker === 'undefined' || Date.now() - failedAt < RETRY_MS) return;
    setStatus({ state: 'loading', progress: 0 });
    worker = makeWorker();
    worker.onerror = fail;
    worker.onmessage = receive;
  }

  /** The answer to a question, or null when the AI is not here yet or takes too long. */
  function ask(question, { patienceMs = 6000, onText = null } = {}) {
    if (!worker || status.state !== 'ready') return Promise.resolve(null);
    const id = ++lastId;
    return new Promise((resolve) => {
      const giveUp = setTimeout(() => {
        waiting.delete(id);
        resolve(null);
      }, patienceMs);
      waiting.set(id, {
        onText,
        resolve: (answer) => {
          clearTimeout(giveUp);
          resolve(answer);
        },
      });
      worker.postMessage({ id, question });
    });
  }

  return {
    start,
    stop: () => stop('off'),
    ask,
    status: () => status,
    /** Waits until it is ready, or will not be for now. */
    settled: () =>
      new Promise((resolve) => {
        const check = ({ state }) => {
          if (state === 'loading') return;
          listeners.delete(check);
          resolve();
        };
        listeners.add(check);
        check(status);
      }),
    /** Calls `listener` now and with every change. Gives back a function that stops it. */
    onStatus(listener) {
      listeners.add(listener);
      listener(status);
      return () => listeners.delete(listener);
    },
  };
}
