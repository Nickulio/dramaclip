/** What YouTube says about a video: title, length, caption tracks, and why there may be none. */

const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&#(\d+);/g, (_, num) => String.fromCodePoint(Number(num)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function cleanCaptionText(text) {
  return decodeHtmlEntities(text)
    .replace(/<[^>]+>/g, '')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function fetchPlayerViaInnertube(videoId) {
  const resp = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip',
    },
    body: JSON.stringify({
      context: {
        client: {
          clientName: 'ANDROID',
          clientVersion: '20.10.38',
          hl: 'en',
          gl: 'US',
        },
      },
      videoId,
    }),
  });
  return resp.ok ? resp.json() : null;
}

async function fetchPlayerViaWatchPage(videoId) {
  const resp = await fetch(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&hl=en`, {
    headers: {
      'User-Agent': BROWSER_USER_AGENT,
      'Accept-Language': 'en,zh-CN;q=0.8',
      Cookie: 'CONSENT=YES+1',
    },
  });
  if (!resp.ok) return null;
  const html = await resp.text();
  const marker = 'ytInitialPlayerResponse = ';
  const startIdx = html.indexOf(marker);
  if (startIdx === -1) return null;

  // Walk balanced braces to extract JSON cleanly
  const jsonStart = html.indexOf('{', startIdx + marker.length);
  let depth = 0;
  let inStr = false;
  let escaped = false;
  for (let i = jsonStart; i !== -1 && i < html.length; i++) {
    const ch = html[i];
    if (inStr) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inStr = false;
    } else if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return JSON.parse(html.slice(jsonStart, i + 1));
  }
  return null;
}

/**
 * `status` says how far to trust an empty track list:
 * 'ok' means YouTube answered, so no tracks really means none. 'blocked' means YouTube would not
 * answer this server right now (it asks data centers to prove they are not a bot), 'unavailable'
 * means the video itself is private, removed or limited to some countries, and 'unreachable'
 * means no usable answer at all.
 */
export async function fetchVideoInfo(videoId) {
  const info = { status: 'unreachable', title: null, durationSeconds: 0, tracks: [] };
  for (const fetchPlayer of [fetchPlayerViaInnertube, fetchPlayerViaWatchPage]) {
    const player = await fetchPlayer(videoId).catch(() => null);
    if (!player) continue;
    info.title = info.title || player.videoDetails?.title || null;
    info.durationSeconds = info.durationSeconds || Number(player.videoDetails?.lengthSeconds) || 0;
    info.tracks = player.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
    const { status, reason } = player.playabilityStatus || {};
    if (status === 'OK' || info.tracks.length > 0) info.status = 'ok';
    else if (info.status !== 'ok') {
      // Private and age restricted videos ask for a sign-in too, but trying again won't help those
      const isBotCheck = status === 'LOGIN_REQUIRED' && !/private|\bage\b|inappropriate/i.test(reason);
      info.status = isBotCheck ? 'blocked' : 'unavailable';
    }
    if (info.tracks.length > 0) break;
  }
  return info;
}

export function trackName(track) {
  return track?.name?.simpleText || track?.name?.runs?.[0]?.text || track?.languageCode || '';
}

function parseJson3Captions(json) {
  const events = Array.isArray(json?.events) ? json.events : [];
  const lines = [];
  for (const ev of events) {
    if (!Array.isArray(ev.segs)) continue;
    const text = cleanCaptionText(ev.segs.map((s) => s?.utf8 || '').join(''));
    if (!text) continue;
    lines.push({
      start: Math.max(0, Number(ev.tStartMs || 0) / 1000),
      dur: Math.max(0, Number(ev.dDurationMs || 0) / 1000),
      text,
    });
  }
  return normalizeLines(lines);
}

function parseXmlCaptions(xml) {
  // Format 1: <text start="1.23" dur="2.34">...</text>, format 2 (srv3): <p t="1230" d="2340">...</p>
  for (const [tag, startAttr, durAttr, scale] of [
    ['text', 'start', 'dur', 1],
    ['p', 't', 'd', 1000],
  ]) {
    const lines = [];
    for (const [, attrs, body] of xml.matchAll(new RegExp(`<${tag}\\b([^>]*[^>/])>([\\s\\S]*?)</${tag}>`, 'g'))) {
      const text = cleanCaptionText(body);
      const read = (name) => parseFloat(attrs.match(new RegExp(`\\b${name}="([^"]+)"`))?.[1]) / scale || 0;
      if (text) lines.push({ start: Math.max(0, read(startAttr)), dur: Math.max(0, read(durAttr)), text });
    }
    if (lines.length > 0) return normalizeLines(lines);
  }
  return [];
}

function normalizeLines(rawLines) {
  const round = (n) => Number(n.toFixed(3));
  const sorted = rawLines
    .filter((l) => l.text && Number.isFinite(l.start))
    .sort((a, b) => a.start - b.start);

  const merged = [];
  for (let i = 0; i < sorted.length; i++) {
    const cur = { ...sorted[i], start: round(sorted[i].start) };
    // Deduplicate identical consecutive lines at nearly the same timestamp
    const prev = merged[merged.length - 1];
    if (prev && prev.text === cur.text && Math.abs(prev.start - cur.start) < 0.4) continue;
    if (!cur.dur) {
      const next = sorted[i + 1];
      cur.dur = next ? Math.min(5, Math.max(1.2, next.start - cur.start)) : 3;
    }
    cur.dur = round(cur.dur);
    // YouTube's auto captions keep a line up while the next one scrolls in, so end it where the next begins
    if (prev && prev.start + prev.dur > cur.start && cur.start > prev.start) {
      prev.dur = round(cur.start - prev.start);
    }
    merged.push(cur);
  }
  return merged;
}

/** Download one caption track as [{ start, dur, text }] in seconds. */
export async function fetchTrackLines(track) {
  const url = new URL(track.baseUrl, 'https://www.youtube.com');
  url.searchParams.set('fmt', 'json3');
  for (const attempt of ['json3', 'xml']) {
    if (attempt === 'xml') url.searchParams.delete('fmt');
    const resp = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } }).catch(() => null);
    const body = resp?.ok ? await resp.text() : '';
    const lines = body.trim().startsWith('{') ? parseJson3Captions(JSON.parse(body)) : parseXmlCaptions(body);
    if (lines.length > 0) return lines;
  }
  return [];
}
