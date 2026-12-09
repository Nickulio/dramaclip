/**
 * Parse .srt, .vtt, or pasted timestamped subtitle text into normalized [{ start, dur, text }].
 */

function parseClock(raw) {
  const str = String(raw || '').trim().replace(',', '.');
  const parts = str.split(':').map((p) => parseFloat(p));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 1) return parts[0];
  return null;
}

function cleanCueText(raw) {
  return String(raw || '')
    .replace(/\{\\[^}]*\}/g, '') // Strip ASS/SSA style overrides like {\an8}
    .replace(/<[^>]+>/g, '') // Strip HTML/WebVTT tags like <i>, <c>
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Parse standard SRT or WebVTT content into [{ start, dur, text }].
 */
export function parseSrtOrVtt(content) {
  const cleaned = String(content || '')
    .replace(/^\uFEFF/, '') // Strip UTF-8 BOM
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');

  const blocks = cleaned.split(/\n{2,}/);
  const lines = [];

  // Matches: 00:01:23,456 --> 00:01:26,789  OR  01:23.456 --> 01:26.789
  const TIME_RANGE_RE =
    /((?:\d{1,2}:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?)\s*-->\s*((?:\d{1,2}:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?)/;

  for (const block of blocks) {
    const rawLines = block
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (rawLines.length === 0) continue;

    // Skip WEBVTT header, NOTE, STYLE, REGION blocks
    const firstUpper = rawLines[0].toUpperCase();
    if (
      firstUpper.startsWith('WEBVTT') ||
      firstUpper.startsWith('NOTE') ||
      firstUpper.startsWith('STYLE') ||
      firstUpper.startsWith('REGION')
    ) {
      continue;
    }

    const timeIdx = rawLines.findIndex((l) => TIME_RANGE_RE.test(l));
    if (timeIdx === -1) continue;

    const match = rawLines[timeIdx].match(TIME_RANGE_RE);
    const start = parseClock(match[1]);
    const end = parseClock(match[2]);
    if (start === null) continue;

    const text = cleanCueText(rawLines.slice(timeIdx + 1).join(' '));
    if (!text) continue;

    const dur =
      end !== null && end > start
        ? Number((end - start).toFixed(3))
        : 2.5;

    lines.push({
      start: Number(start.toFixed(3)),
      dur,
      text,
    });
  }

  if (lines.length > 0) {
    return lines.sort((a, b) => a.start - b.start);
  }

  // Fallback: pasted simple timestamped lines like "0:12 你好吗" or "[01:23] 我喜欢你"
  return parseSimpleTimestampedText(cleaned);
}

/**
 * Parse pasted lines like:
 *   00:12 你今天怎么样？
 *   [1:05] 没关系，我们慢慢来。
 */
export function parseSimpleTimestampedText(content) {
  const rows = String(content || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const SIMPLE_RE = /^[\[\(]?((?:\d{1,2}:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?)[\]\)]?\s*[-–—]?\s*(.+)$/;
  const parsed = [];

  for (const row of rows) {
    const m = row.match(SIMPLE_RE);
    if (!m) continue;
    const start = parseClock(m[1]);
    const text = cleanCueText(m[2]);
    if (start === null || !text) continue;
    parsed.push({ start: Number(start.toFixed(3)), dur: 0, text });
  }

  parsed.sort((a, b) => a.start - b.start);
  for (let i = 0; i < parsed.length; i++) {
    const next = parsed[i + 1];
    const inferred = next
      ? Math.min(5, Math.max(1.5, next.start - parsed[i].start))
      : 3.0;
    parsed[i].dur = Number(inferred.toFixed(3));
  }

  return parsed;
}
