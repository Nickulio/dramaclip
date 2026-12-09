const VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;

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

function scoreChineseTrack(track) {
  const lang = String(track?.languageCode || '').toLowerCase();
  if (!lang.startsWith('zh')) return -1;

  const isAsr = track?.kind === 'asr';
  const isExplicitSimplified =
    lang === 'zh-hans' ||
    lang === 'zh-cn' ||
    lang === 'zh-sg' ||
    lang.startsWith('zh-hans');
  const isGenericZh = lang === 'zh';

  if (!isAsr && isExplicitSimplified) return 420;
  if (!isAsr && isGenericZh) return 400;
  if (!isAsr) return 300;
  if (isAsr && isExplicitSimplified) return 220;
  if (isAsr && isGenericZh) return 200;
  return 100;
}

function pickBestChineseTrack(tracks) {
  if (!Array.isArray(tracks) || tracks.length === 0) return null;
  let best = null;
  let bestScore = -1;
  for (const track of tracks) {
    const score = scoreChineseTrack(track);
    if (score > bestScore) {
      bestScore = score;
      best = track;
    }
  }
  return bestScore > 0 ? best : null;
}

async function fetchCaptionTracksViaInnertube(videoId) {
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
          hl: 'zh-CN',
          gl: 'US',
        },
      },
      videoId,
    }),
  });

  if (!resp.ok) return null;
  const data = await resp.json();
  const tracks = data?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
  const title = data?.videoDetails?.title || null;
  const durationSeconds = Number(data?.videoDetails?.lengthSeconds || 0) || 0;
  return { tracks, title, durationSeconds };
}

async function fetchCaptionTracksViaWatchPage(videoId) {
  const resp = await fetch(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&hl=zh-CN`, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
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
  if (jsonStart === -1) return null;
  let depth = 0;
  let inStr = false;
  let escaped = false;
  let jsonEnd = -1;

  for (let i = jsonStart; i < html.length; i++) {
    const ch = html[i];
    if (inStr) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inStr = false;
      }
    } else {
      if (ch === '"') inStr = true;
      else if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          jsonEnd = i + 1;
          break;
        }
      }
    }
  }

  if (jsonEnd === -1) return null;
  const parsed = JSON.parse(html.slice(jsonStart, jsonEnd));
  const tracks = parsed?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
  const title = parsed?.videoDetails?.title || null;
  const durationSeconds = Number(parsed?.videoDetails?.lengthSeconds || 0) || 0;
  return { tracks, title, durationSeconds };
}

function parseJson3Captions(json) {
  const events = Array.isArray(json?.events) ? json.events : [];
  const lines = [];
  for (const ev of events) {
    if (!Array.isArray(ev.segs)) continue;
    const raw = ev.segs.map((s) => s?.utf8 || '').join('');
    const text = cleanCaptionText(raw);
    if (!text) continue;
    const start = Number(ev.tStartMs || 0) / 1000;
    const dur = Number(ev.dDurationMs || 0) / 1000;
    lines.push({
      start: Math.max(0, Number(start.toFixed(3))),
      dur: dur > 0 ? Number(dur.toFixed(3)) : 0,
      text,
    });
  }
  return normalizeLines(lines);
}

function parseXmlCaptions(xml) {
  const lines = [];

  // Format 1: <text start="1.23" dur="2.34">...</text>
  const textRe = /<text\b([^>]*)>([\s\S]*?)<\/text>/g;
  let m;
  while ((m = textRe.exec(xml)) !== null) {
    const attrs = m[1];
    const body = cleanCaptionText(m[2]);
    if (!body) continue;
    const startMatch = attrs.match(/\bstart="([^"]+)"/);
    const durMatch = attrs.match(/\bdur="([^"]+)"/);
    const start = startMatch ? parseFloat(startMatch[1]) : 0;
    const dur = durMatch ? parseFloat(durMatch[1]) : 0;
    lines.push({
      start: Math.max(0, Number(start.toFixed(3))),
      dur: dur > 0 ? Number(dur.toFixed(3)) : 0,
      text: body,
    });
  }

  if (lines.length > 0) return normalizeLines(lines);

  // Format 2 (srv3): <p t="1230" d="2340">...</p>
  const pRe = /<p\b([^>]*)>([\s\S]*?)<\/p>/g;
  while ((m = pRe.exec(xml)) !== null) {
    const attrs = m[1];
    const body = cleanCaptionText(m[2]);
    if (!body) continue;
    const tMatch = attrs.match(/\bt="([^"]+)"/);
    const dMatch = attrs.match(/\bd="([^"]+)"/);
    const start = tMatch ? parseFloat(tMatch[1]) / 1000 : 0;
    const dur = dMatch ? parseFloat(dMatch[1]) / 1000 : 0;
    lines.push({
      start: Math.max(0, Number(start.toFixed(3))),
      dur: dur > 0 ? Number(dur.toFixed(3)) : 0,
      text: body,
    });
  }

  return normalizeLines(lines);
}

function normalizeLines(rawLines) {
  const sorted = rawLines
    .filter((l) => l && l.text && Number.isFinite(l.start))
    .sort((a, b) => a.start - b.start);

  const merged = [];
  for (let i = 0; i < sorted.length; i++) {
    const cur = { ...sorted[i] };
    // Deduplicate identical consecutive lines at nearly the same timestamp
    const prev = merged[merged.length - 1];
    if (prev && prev.text === cur.text && Math.abs(prev.start - cur.start) < 0.4) {
      continue;
    }
    if (!cur.dur || cur.dur <= 0) {
      const next = sorted[i + 1];
      const inferred = next ? Math.min(5, Math.max(1.2, next.start - cur.start)) : 3.0;
      cur.dur = Number(inferred.toFixed(3));
    }
    merged.push(cur);
  }
  return merged;
}

async function downloadAndParseTrack(baseUrl) {
  // Try json3 first for cleanest structured segments
  const jsonUrl = baseUrl.includes('fmt=')
    ? baseUrl.replace(/fmt=[^&]+/, 'fmt=json3')
    : `${baseUrl}&fmt=json3`;

  try {
    const resp = await fetch(jsonUrl, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
    });
    if (resp.ok) {
      const text = await resp.text();
      if (text.trim().startsWith('{')) {
        const parsed = parseJson3Captions(JSON.parse(text));
        if (parsed.length > 0) return parsed;
      } else if (text.includes('<text') || text.includes('<p')) {
        const parsed = parseXmlCaptions(text);
        if (parsed.length > 0) return parsed;
      }
    }
  } catch {
    // Fall through to default XML URL
  }

  const xmlResp = await fetch(baseUrl, {
    headers: { 'User-Agent': 'Mozilla/5.0' },
  });
  if (!xmlResp.ok) {
    throw new Error(`Failed to fetch caption track (HTTP ${xmlResp.status})`);
  }
  const xmlText = await xmlResp.text();
  return parseXmlCaptions(xmlText);
}

export default async function handler(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const videoId = (req.query?.videoId || req.query?.v || url.searchParams.get('videoId') || url.searchParams.get('v') || '').trim();

  if (!VIDEO_ID_RE.test(videoId)) {
    return res.status(400).json({
      error: 'Invalid YouTube video ID.',
      code: 'INVALID_VIDEO_ID',
    });
  }

  try {
    let result = await fetchCaptionTracksViaInnertube(videoId).catch(() => null);
    if (!result || !result.tracks || result.tracks.length === 0) {
      result = await fetchCaptionTracksViaWatchPage(videoId).catch(() => null);
    }

    const tracks = result?.tracks || [];
    const chosen = pickBestChineseTrack(tracks);

    if (!chosen || !chosen.baseUrl) {
      const availableLanguages = tracks
        .map((t) => t.languageCode)
        .filter(Boolean);
      return res.status(404).json({
        error:
          'No Chinese captions found on YouTube for this video. Many cdramas have burned-in subtitles — let Gemini read them directly from the video, or upload an .srt/.vtt file.',
        code: 'NO_CHINESE_CAPTIONS',
        title: result?.title || null,
        durationSeconds: result?.durationSeconds || 0,
        availableLanguages,
      });
    }

    const lines = await downloadAndParseTrack(chosen.baseUrl);
    if (!lines || lines.length === 0) {
      return res.status(404).json({
        error:
          'A Chinese caption track was listed, but it contained no readable lines. Upload an .srt or .vtt file instead.',
        code: 'EMPTY_CAPTIONS',
        title: result?.title || null,
      });
    }

    if (typeof res.setHeader === 'function') {
      res.setHeader('Cache-Control', 'public, s-maxage=86400, stale-while-revalidate=604800');
    }

    return res.status(200).json({
      videoId,
      title: result?.title || null,
      durationSeconds: result?.durationSeconds || 0,
      languageCode: chosen.languageCode || 'zh',
      trackName: chosen.name?.simpleText || chosen.name?.runs?.[0]?.text || chosen.languageCode || 'Chinese',
      isAutoGenerated: chosen.kind === 'asr',
      lines,
    });
  } catch (err) {
    return res.status(502).json({
      error:
        'Could not reach YouTube to fetch Chinese captions right now. You can upload an .srt or .vtt subtitle file instead.',
      code: 'FETCH_FAILED',
      detail: err?.message || String(err),
    });
  }
}
