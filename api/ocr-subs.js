import { callGeminiGenerate } from './_gemini.js';

const VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;
const HANZI_RE = /[\u3400-\u4DBF\u4E00-\u9FFF]/;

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
    if (resp.ok) {
      const data = await resp.json();
      const dur = Number(data?.videoDetails?.lengthSeconds || 0) || 0;
      if (dur > 0) {
        return {
          durationSeconds: dur,
          title: data?.videoDetails?.title || null,
        };
      }
    }
  } catch {
    // Fall through to watch page HTML fallback
  }

  // Fallback: extract lengthSeconds from YouTube watch page HTML (works even when Innertube skips it)
  try {
    const htmlResp = await fetch(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&hl=en`, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Cookie: 'CONSENT=YES+1',
      },
    });
    if (htmlResp.ok) {
      const html = await htmlResp.text();
      const lenMatch = html.match(/"lengthSeconds"\s*:\s*"(\d+)"/);
      const dur = lenMatch ? Number(lenMatch[1]) : 0;
      const titleMatch = html.match(/<title>([^<]+)<\/title>/i);
      const title = titleMatch ? titleMatch[1].replace(/\s*-\s*YouTube\s*$/i, '').trim() : null;
      return { durationSeconds: dur, title };
    }
  } catch {
    // Ignore
  }

  return { durationSeconds: 0, title: null };
}

function buildOcrPrompt(chunkStartSeconds, chunkEndSeconds) {
  const fmt = (sec) => {
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.0`;
  };
  return [
    'You are extracting FRAME-ACCURATE burned-in Chinese subtitle cards from a Chinese drama video clip so a synced Pinyin overlay can appear and disappear at the EXACT SAME MOMENT as the burned-in Chinese characters.',
    '',
    'CRITICAL TIMING RULES:',
    '1. Read the on-screen burned-in Chinese dialogue subtitles verbatim in Simplified Chinese (简体中文). Prioritize the exact characters shown visually on screen.',
    `2. For EVERY distinct visual subtitle card, record:`,
    `   - "s": EXACT tenth-of-a-second when the subtitle card FIRST APPEARS on screen ("MM:SS.d", e.g. "${fmt(chunkStartSeconds + 12).replace('.0', '.4')}"). NEVER round to whole seconds.`,
    `   - "e": EXACT tenth-of-a-second when that subtitle card DISAPPEARS or is replaced by the next card ("MM:SS.d", e.g. "${fmt(chunkStartSeconds + 14).replace('.0', '.1')}").`,
    `   - "t": Exact Simplified Chinese text visible on that card.`,
    `   This clip covers ${fmt(chunkStartSeconds)} to ${fmt(chunkEndSeconds)}.`,
    '3. Keep each visual subtitle card as its own entry. Do NOT merge two different cards, and do NOT invent durations longer than the text stays visible on screen.',
    '4. If a subtitle card vanishes during a pause in speech, "e" MUST match when it vanishes visually.',
    '5. Ignore opening/ending credits, watermarks, channel logos, episode title banners, and English-only text.',
    '',
    'Return ONLY a valid JSON object matching the schema:',
    '{"lines":[{"s":"05:13.2","e":"05:15.4","t":"等了两个月才来一个大包款"}]}',
    'If there are no burned-in Chinese dialogue subtitles in this segment, return {"lines":[]}.',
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
    const items = [];
    const objRe = /\{\s*"s"\s*:\s*([^,}]+)\s*,\s*"([ed])"\s*:\s*([^,}]+)\s*,\s*"t"\s*:\s*"((?:\\.|[^"\\])*)"\s*\}/g;
    let m;
    while ((m = objRe.exec(cleaned)) !== null) {
      try {
        const entry = {
          s: parseTimestampValue(m[1].replace(/"/g, '')),
          t: JSON.parse(`"${m[4]}"`),
        };
        entry[m[2]] = parseTimestampValue(m[3].replace(/"/g, ''));
        items.push(entry);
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
      const e = parseTimestampValue(item?.e ?? item?.end);
      const d = parseTimestampValue(item?.d ?? item?.dur ?? item?.duration);
      const t = String(item?.t ?? item?.text ?? '')
        .replace(/\r?\n+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      const computedDur =
        Number.isFinite(e) && Number.isFinite(s) && e > s
          ? e - s
          : Number.isFinite(d) && d > 0
            ? d
            : NaN;
      return { s, d: computedDur, t };
    })
    .filter((x) => Number.isFinite(x.s) && x.s >= 0 && x.t && HANZI_RE.test(x.t));

  if (raw.length === 0) return [];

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
      const dur = Number.isFinite(x.d) && x.d > 0 ? Math.min(12, Math.max(0.25, x.d)) : 2.0;
      return {
        start: Number(Math.max(0, absStart).toFixed(2)),
        dur: Number(dur.toFixed(2)),
        text: x.t,
      };
    })
    .filter((x) => x.start <= chunkEnd + 6)
    .sort((a, b) => a.start - b.start);

  const deduped = [];
  for (const line of shifted) {
    const prev = deduped[deduped.length - 1];
    if (prev && prev.text === line.text && Math.abs(line.start - (prev.start + prev.dur)) <= 0.6) {
      const combinedEnd = Math.max(prev.start + prev.dur, line.start + line.dur);
      prev.dur = Number(Math.min(12, combinedEnd - prev.start).toFixed(2));
      continue;
    }
    if (prev && prev.start + prev.dur > line.start) {
      prev.dur = Number(Math.max(0.2, line.start - prev.start).toFixed(2));
    }
    deduped.push(line);
  }

  return deduped;
}

function extractLinesArray(parsed) {
  if (Array.isArray(parsed)) return parsed;
  if (Array.isArray(parsed?.lines)) return parsed.lines;
  if (Array.isArray(parsed?.subtitles)) return parsed.subtitles;
  if (Array.isArray(parsed?.captions)) return parsed.captions;
  return [];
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
      ? Math.min(startSeconds + 360, requestedEnd)
      : startSeconds + 300;
  const fps = Math.min(3, Math.max(0.5, Number(body.fps) || 2));
  const chunkDuration = Math.max(10, endSeconds - startSeconds);

  try {
    const { rawText, model } = await callGeminiGenerate({
      apiKey,
      contents: [
        {
          parts: [
            {
              fileData: {
                fileUri: `https://www.youtube.com/watch?v=${videoId}`,
                mimeType: 'video/mp4',
              },
              videoMetadata: {
                startOffset: `${Math.floor(startSeconds)}s`,
                endOffset: `${Math.ceil(endSeconds)}s`,
                fps,
              },
            },
            {
              text: buildOcrPrompt(startSeconds, endSeconds),
            },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.05,
        maxOutputTokens: 8192,
        responseMimeType: 'application/json',
        responseSchema: {
          type: 'OBJECT',
          properties: {
            lines: {
              type: 'ARRAY',
              items: {
                type: 'OBJECT',
                properties: {
                  s: { type: 'STRING' },
                  e: { type: 'STRING' },
                  t: { type: 'STRING' },
                },
                required: ['s', 'e', 't'],
              },
            },
          },
          required: ['lines'],
        },
      },
      disableThinking: true,
      perAttemptTimeoutMs: 28000,
      maxTotalMs: 48000,
    });

    console.log(`[ocr-subs] ${videoId} ${startSeconds}-${endSeconds}s model=${model} rawLen=${rawText.length} sample=${rawText.slice(0, 220)}`);
    const parsed = repairAndParseJson(rawText);
    const lines = normalizeChunkLines(extractLinesArray(parsed), startSeconds, endSeconds);

    return res.status(200).json({
      videoId,
      startSeconds,
      endSeconds,
      model,
      lines,
    });
  } catch (err) {
    const status =
      err?.httpStatus === 429
        ? 429
        : err?.httpStatus === 400 || err?.httpStatus === 401 || err?.httpStatus === 403
          ? err.httpStatus
          : 502;
    const detail = String(err?.message || String(err)).trim();
    return res.status(status).json({
      error:
        status === 429
          ? `Gemini rate limit: ${detail}`
          : detail || 'Gemini subtitle extraction failed.',
      code: status === 429 ? 'RATE_LIMITED' : 'OCR_FAILED',
      detail,
    });
  }
}
