/**
 * Voice answers. Browsers end a recording at the first short pause, which cuts people off while they
 * think. This keeps listening across those endings and only stops after a real silence.
 */
export const SILENCE_MS = 3000;
const FIRST_WORDS_MS = 8000; // time to start talking
const TOO_SHORT_MS = 300;

/** Some phones send every result again with a word added, so a longer version replaces the shorter one. */
export function joinSpeech(parts) {
  const kept = [];
  for (const part of parts.map((p) => String(p || '').trim()).filter(Boolean)) {
    const last = kept[kept.length - 1];
    if (last && part.toLowerCase().startsWith(last.toLowerCase())) kept.pop();
    kept.push(part);
  }
  return kept.join(' ');
}

/**
 * Starts listening. `onText` gets everything said so far. `onEnd` gets 'done', 'nothing', 'denied' or
 * 'unavailable'. The returned function stops at once, without calling `onEnd`.
 */
export function listen(Recognition, { onStart, onText, onEnd, silenceMs = SILENCE_MS, firstWordsMs = FIRST_WORDS_MS }) {
  let session = null;
  let earlier = ''; // said in sessions the browser has already ended
  let text = '';
  let quietTimer = null;
  let shortSessions = 0;
  let isOver = false;

  function stop() {
    isOver = true;
    clearTimeout(quietTimer);
    if (!session) return;
    session.onresult = session.onerror = session.onend = session.onstart = null;
    try {
      session.abort();
    } catch {
      // Already ended
    }
    session = null;
  }

  function finish(reason) {
    if (isOver) return;
    stop();
    onEnd(reason);
  }

  function waitForQuiet(ms) {
    clearTimeout(quietTimer);
    quietTimer = setTimeout(() => finish(text ? 'done' : 'nothing'), ms);
  }

  function startSession() {
    const startedAt = Date.now();
    session = new Recognition();
    session.lang = 'en-US';
    session.interimResults = true;
    session.continuous = true;
    session.maxAlternatives = 1;
    session.onstart = () => onStart?.();
    session.onresult = (event) => {
      const heard = joinSpeech(Array.from(event.results, (result) => result[0]?.transcript));
      const next = joinSpeech([earlier, heard]);
      if (!next || next === text) return;
      text = next;
      onText(text);
      waitForQuiet(silenceMs);
    };
    session.onerror = ({ error } = {}) => {
      if (error === 'not-allowed' || error === 'service-not-allowed') finish('denied');
      else if (error !== 'no-speech' && error !== 'aborted') finish('unavailable');
    };
    session.onend = () => {
      if (isOver) return;
      earlier = text;
      shortSessions = Date.now() - startedAt < TOO_SHORT_MS ? shortSessions + 1 : 0;
      if (shortSessions >= 3) {
        finish(text ? 'done' : 'unavailable');
        return;
      }
      try {
        startSession();
      } catch {
        finish(text ? 'done' : 'unavailable');
      }
    };
    session.start();
  }

  waitForQuiet(firstWordsMs);
  startSession();
  return stop;
}
