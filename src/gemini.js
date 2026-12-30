/** Asks Gemini to read or look at a video, through /api/ocr-subs. */

/** What to say when that fails, when to try again, and whether everything else would fail too. */
function describeFailure(status, data) {
  if (data?.code === 'DAILY_QUOTA') {
    return { message: "Gemini's free limit for today is used up.", when: ' tomorrow', isFinal: true, isDaily: true };
  }
  if (data?.code === 'READING_OFF') return { message: data.error, when: '', isFinal: true };
  if (data?.code === 'NO_API_KEY') return { message: data.error, when: '', isFinal: true };
  if (status === 429) {
    return { message: 'Gemini needs a short break from us.', when: ' in a few minutes', isFinal: true, isShort: true };
  }
  if (status >= 400 && status < 500) {
    return { message: "Gemini can't open this video. It may be private or restricted.", when: '', isFinal: true };
  }
  const message = status === 0 ? 'The connection dropped.' : 'Gemini is too busy right now.';
  return { message, when: ' in a few minutes', isFinal: false };
}

export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'));
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Waits out the short breaks Gemini needs, and gives up with a reason we can show. */
export async function askGemini(videoId, request, { signal, onWait = () => {}, tries = 6 }) {
  for (let attempt = 1; ; attempt++) {
    let status = 0;
    let data = {};
    try {
      // Answers to GET are kept on the server, so another device gets the same episode for free.
      // Exact times are too long for a link.
      const resp = await (request.cues
        ? fetch('/api/ocr-subs', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal,
            body: JSON.stringify({ videoId, ...request }),
          })
        : fetch(`/api/ocr-subs?${new URLSearchParams({ videoId, ...request })}`, { signal }));
      data = await resp.json().catch(() => ({}));
      if (resp.ok && (data.lines || data.texts)) return data;
      status = resp.ok ? 0 : resp.status;
    } catch (err) {
      if (signal.aborted) throw err;
      // Dropped connection, or an iPad that went to sleep: try again like for a busy server
    }

    const failure = describeFailure(status, data);
    if ((failure.isFinal && !failure.isShort) || attempt >= tries) throw failure;

    const waitSeconds = Math.min(60, Math.max(attempt * 5, Number(data?.retryAfterSeconds) || 0));
    onWait(waitSeconds);
    await sleep(waitSeconds * 1000, signal);
  }
}
