const VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;
const HANZI_RE = /[\u3400-\u4DBF\u4E00-\u9FFF]/;

const MODELS = [
  { name: 'gemini-2.5-flash', supportsThinkingBudget: true },
  { name: 'gemini-2.0-flash', supportsThinkingBudget: false },
];

function parseBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string' && req.body.trim()) {
    return JSON.parse(req.body);
  }
  return {};
}

async function fetchVideoDuration(videoId) {
  try {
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
    if (!resp.ok) return { durationSeconds: 0, title: null };
    const data = await resp.json();
    return {
      durationSeconds: Number(data?.videoDetails?.lengthSeconds || 0) || 0,
      title: data?.videoDetails?.title || null,
    };
  } catch {
    return { durationSeconds: 0, title: null };
  }
}

function buildOcrPrompt(chunkDurationSeconds) {
  return [
    'You are reading burned-in Chinese subtitles directly from a Chinese drama/show video clip.',
    '',
    'INSTRUCTIONS:',
    '1. Read the on-screen burned-in Chinese dialogue subtitles verbatim in Simplified Chinese (简体中文). Prioritize the exact characters shown on screen over audio guesses so homophones and character names are 100% accurate.',
    '2. Use the audio to verify exact start times and catch brief spoken lines if subtitles flash quickly.',
    '3. Ignore opening/ending credits, watermarks, channel logos, episode title banners, and English-only text.',
    `4. Give timestamps in SECONDS relative to the start of THIS clip (from 0 to ${Math.round(chunkDurationSeconds)}).`,
    '5. Merge duplicate consecutive frames showing the exact same subtitle line into a single entry covering its full duration.',
    '',
    'Return ONLY a valid JSON object with this exact compact schema:',
    '{"lines":[{"s":12.5,"d":2.8,"t":"你不要误会，我真的没有别的意思。"}]}',
    'Where "s" = start time in seconds (number), "d" = duration in seconds (number), "t" = Simplified Chinese subtitle text.',
    'If there is no spoken dialogue or Chinese subtitle in this segment (e.g. intro music only), return {"lines":[]}.',
  ].join('\n');
}

function parseTimestampValue(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  const str = String(v || '').trim();
  if (!str) return NaN;
  if (/^\d+(\.\d+)?$/.test(str)) return parseFloat(str);
  const parts = str.split(':').map((p) => parseFloat(p));
  if (parts.some((n) => !Number.isFinite(n))) return NaN;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return NaN;
}

function repairAndParseJson(rawText) {
  const cleaned = String(rawText || '')
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```$/i, '')
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch {
    // If maxOutputTokens truncated the JSON array mid-entry, salvage all complete objects
    const items = [];
    const objRe = /\{\s*"s"\s*:\s*([^,}]+)\s*,\s*"d"\s*:\s*([^,}]+)\s*,\s*"t"\s*:\s*"((?:\\.|[^"\\])*)"\s*\}/g;
    let m;
    while ((m = objRe.exec(cleaned)) !== null) {
      try {
        items.push({
          s: parseTimestampValue(m[1].replace(/"/g, '')),
          d: parseTimestampValue(m[2].replace(/"/g, '')),
          t: JSON.parse(`"${m[3]}"`),
        });
      } catch {
        // Skip malformed entry
      }
    }
    if (items.length > 0) return { lines: items };
    throw new Error('Could not parse Gemini subtitle JSON response');
  }
}

function normalizeChunkLines(rawLines, chunkStart, chunkEnd) {
  const raw = (Array.isArray(rawLines) ? rawLines : [])
    .map((item) => {
      const s = parseTimestampValue(item?.s ?? item?.start);
      const d = parseTimestampValue(item?.d ?? item?.dur ?? item?.duration);
      const t = String(item?.t ?? item?.text ?? '')
        .replace(/\r?\n+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      return { s, d, t };
    })
    .filter((x) => Number.isFinite(x.s) && x.s >= 0 && x.t && HANZI_RE.test(x.t));

  if (raw.length === 0) return [];

  // Detect whether Gemini returned absolute timestamps (already >= chunkStart) vs clip-relative (0..chunkDur)
  const chunkDur = Math.max(10, chunkEnd - chunkStart);
  let treatAsAbsolute = false;
  if (chunkStart >= 30) {
    const startsInAbsoluteWindow = raw.filter(
      (x) => x.s >= chunkStart - 3 && x.s <= chunkEnd + 10
    ).length;
    const startsInRelativeWindow = raw.filter((x) => x.s <= chunkDur + 5).length;
    if (startsInAbsoluteWindow > startsInRelativeWindow) {
      treatAsAbsolute = true;
    }
  }

  const shifted = raw
    .map((x) => {
      const absStart = treatAsAbsolute ? x.s : chunkStart + x.s;
      const dur = Number.isFinite(x.d) && x.d > 0 ? Math.min(10, Math.max(0.8, x.d)) : 2.5;
      return {
        start: Number(Math.max(0, absStart).toFixed(2)),
        dur: Number(dur.toFixed(2)),
        text: x.t,
      };
    })
    .filter((x) => x.start <= chunkEnd + 8)
    .sort((a, b) => a.start - b.start);

  // Deduplicate identical consecutive lines
  const deduped = [];
  for (const line of shifted) {
    const prev = deduped[deduped.length - 1];
    if (prev && prev.text === line.text && Math.abs(line.start - prev.start) < 6) {
      const combinedEnd = Math.max(prev.start + prev.dur, line.start + line.dur);
      prev.dur = Number(Math.min(10, combinedEnd - prev.start).toFixed(2));
      continue;
    }
    deduped.push(line);
  }

  return deduped;
}

async function callGeminiVideoOcr({ apiKey, videoId, startSeconds, endSeconds, fps }) {
  const chunkDuration = Math.max(10, endSeconds - startSeconds);
  const prompt = buildOcrPrompt(chunkDuration);
  const youtubeUrl = `https://www.youtube.com/watch?v=${videoId}`;

  let lastStatus = 502;
  let lastErr = null;

  for (const model of MODELS) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model.name}:generateContent?key=${encodeURIComponent(
      apiKey
    )}`;

    const generationConfig = {
      temperature: 0.1,
      maxOutputTokens: 4096,
      responseMimeType: 'application/json',
    };
    if (model.supportsThinkingBudget) {
      generationConfig.thinkingConfig = { thinkingBudget: 0 };
    }

    try {
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                {
                  fileData: {
                    fileUri: youtubeUrl,
                  },
                  videoMetadata: {
                    startOffset: `${Math.floor(startSeconds)}s`,
                    endOffset: `${Math.ceil(endSeconds)}s`,
                    fps,
                  },
                },
                {
                  text: prompt,
                },
              ],
            },
          ],
          generationConfig,
        }),
      });

      if (!resp.ok) {
        lastStatus = resp.status;
        const errText = await resp.text().catch(() => '');
        lastErr = new Error(`${model.name} HTTP ${resp.status}: ${errText.slice(0, 220)}`);
        if (resp.status === 404 || resp.status === 429 || resp.status >= 500) {
          continue;
        }
        throw lastErr;
      }

      const data = await resp.json();
      const rawText =
        data?.candidates?.[0]?.content?.parts
          ?.map((p) => p?.text || '')
          .join('')
          .trim() || '';

      if (!rawText) {
        lastErr = new Error(`${model.name} returned empty output`);
        continue;
      }

      const parsed = repairAndParseJson(rawText);
      const lines = normalizeChunkLines(parsed?.lines, startSeconds, endSeconds);
      return { lines, model: model.name };
    } catch (err) {
      lastErr = err;
    }
  }

  const err = lastErr || new Error('Gemini video OCR failed');
  err.httpStatus = lastStatus;
  throw err;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed. Use POST.' });
  }

  let body;
  try {
    body = parseBody(req);
  } catch {
    return res.status(400).json({ error: 'Invalid JSON request body.' });
  }

  const videoId = String(body.videoId || '').trim();
  if (!VIDEO_ID_RE.test(videoId)) {
    return res.status(400).json({ error: 'Invalid YouTube video ID.', code: 'INVALID_VIDEO_ID' });
  }

  // Lightweight metadata lookup when client needs video duration before chunking
  if (body.mode === 'meta') {
    const meta = await fetchVideoDuration(videoId);
    return res.status(200).json({
      videoId,
      durationSeconds: meta.durationSeconds,
      title: meta.title,
    });
  }

  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    return res.status(503).json({
      error:
        'GEMINI_API_KEY is not configured on the server. Add GEMINI_API_KEY in Vercel Environment Variables to read burned-in subtitles automatically.',
      code: 'NO_API_KEY',
    });
  }

  const startSeconds = Math.max(0, Number(body.startSeconds) || 0);
  const requestedEnd = Number(body.endSeconds);
  const endSeconds =
    Number.isFinite(requestedEnd) && requestedEnd > startSeconds
      ? Math.min(startSeconds + 360, requestedEnd) // Cap chunk at 6 minutes max for reliability
      : startSeconds + 300;
  const fps = Math.min(1, Math.max(0.25, Number(body.fps) || 0.5));

  try {
    const { lines, model } = await callGeminiVideoOcr({
      apiKey,
      videoId,
      startSeconds,
      endSeconds,
      fps,
    });

    return res.status(200).json({
      videoId,
      startSeconds,
      endSeconds,
      model,
      lines,
    });
  } catch (err) {
    const status = err?.httpStatus === 429 ? 429 : 502;
    return res.status(status).json({
      error:
        status === 429
          ? 'Gemini free-tier rate limit reached momentarily. Waiting before retrying…'
          : 'Gemini could not read subtitles for this segment. Make sure the YouTube video is public and GEMINI_API_KEY is valid.',
      code: status === 429 ? 'RATE_LIMITED' : 'OCR_FAILED',
      detail: err?.message || String(err),
    });
  }
}
