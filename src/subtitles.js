/**
 * Parse .srt, .vtt, or pasted timestamped subtitle text into normalized [{ start, dur, text }].
 */

const CLOCK = '(?:\\d{1,3}:)?\\d{1,3}:\\d{2}(?:[.,]\\d{1,3})?';
// Matches: 00:01:23,456 --> 00:01:26,789  OR  01:23.456 --> 01:26.789
const TIME_RANGE_RE = new RegExp(`(${CLOCK})\\s*-->\\s*(${CLOCK})`);
const TIME_ONLY_RE = new RegExp(`^[\\[(]?(${CLOCK})[\\])]?$`);
const SIMPLE_RE = new RegExp(`^[\\[(]?(${CLOCK})(?![\\d:])[\\])]?\\s*[-–—]?\\s*(.+)$`);
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', lrm: '', rlm: '' };

export function hasChinese(text) {
  return /[\u3400-\u4DBF\u4E00-\u9FFF]/.test(text);
}

/**
 * Chinese subtitle files are often saved as GB18030, Big5 or UTF-16 instead of UTF-8, and reading
 * those as UTF-8 turns every line into question marks.
 */
export function decodeSubtitleBytes(buffer) {
  const bytes = new Uint8Array(buffer);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    // Both decoders accept almost any bytes, but only the right one yields everyday characters
    const everyday = (text) => (text.match(/[的是不我了你在有他这這]/g) || []).length;
    const simplified = new TextDecoder('gb18030').decode(bytes);
    const traditional = new TextDecoder('big5').decode(bytes);
    return everyday(traditional) > everyday(simplified) ? traditional : simplified;
  }
}

/** What is being said between two moments, from subtitles that are not split up like the Chinese ones. */
export function textBetween(lines, from, to) {
  return (lines || [])
    .filter(({ start, dur }) => Math.min(start + dur, to) - Math.max(start, from) > 0.5 * dur)
    .map(({ text }) => text.replace(/^- (.+) - \1$/, '$1')) // two people saying the same thing at once
    .join(' ');
}

function parseClock(raw) {
  const parts = String(raw).replace(',', '.').split(':').map(Number);
  return parts.reduce((total, n) => total * 60 + n, 0);
}

function cleanCueText(raw) {
  return String(raw || '')
    .replace(/\{\\[^}]*\}/g, '') // Strip ASS/SSA style overrides like {\an8}
    .replace(/<rt\b[^>]*>.*?<\/rt>/gi, '') // Drop ruby readings, keep the characters
    .replace(/<\/?(?:[a-z][^<>]*|[\d:.]+)>/gi, '') // Strip HTML/WebVTT tags like <i>, <c>, <00:01.000>
    .replace(/&(amp|lt|gt|quot|apos|nbsp|lrm|rlm);/g, (_, name) => ENTITIES[name])
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Parse standard SRT or WebVTT content into [{ start, dur, text }].
 */
export function parseSrtOrVtt(content) {
  const rows = String(content || '')
    .replace(/^\uFEFF/, '') // Strip UTF-8 BOM
    .split(/\r\n|\r|\n/)
    .map((row) => row.trim());

  // Find cues by their time rows, because blank rows between and inside cues are not reliable
  const timeRows = rows.flatMap((row, i) => (TIME_RANGE_RE.test(row) ? [i] : []));
  if (timeRows.length === 0) {
    // Fallback: pasted simple timestamped lines like "0:12 你好吗" or "[01:23] 我喜欢你"
    return parseSimpleTimestampedText(rows.join('\n'));
  }

  const lines = [];
  timeRows.forEach((at, i) => {
    const [, from, to] = rows[at].match(TIME_RANGE_RE);
    let end = timeRows[i + 1] ?? rows.length;
    // The row right above the next time is that cue's number (or name), not part of this text
    if (i + 1 < timeRows.length && (/^\d+$/.test(rows[end - 1]) || (rows[end - 1] && !rows[end - 2]))) end -= 1;

    let body = rows.slice(at + 1, end);
    const comment = body.findIndex((row, j) => j > 0 && !body[j - 1] && /^(NOTE|STYLE|REGION)\b/.test(row));
    if (comment !== -1) body = body.slice(0, comment);
    // In bilingual files keep the Chinese rows, so the translation never gives the quiz away
    const text = cleanCueText((body.some(hasChinese) ? body.filter(hasChinese) : body).join(' '));
    if (!text) return;

    const start = parseClock(from);
    const dur = parseClock(to) - start;
    lines.push({
      start: Number(start.toFixed(3)),
      dur: dur > 0 ? Number(dur.toFixed(3)) : 2.5,
      text,
    });
  });
  return lines.sort((a, b) => a.start - b.start);
}

/**
 * Parse pasted lines like:
 *   00:12 你今天怎么样？
 *   [1:05] 没关系，我们慢慢来。
 * or with each time on its own row, the way YouTube's transcript panel copies.
 */
export function parseSimpleTimestampedText(content) {
  const parsed = [];
  let waitingForText = null;

  for (const row of String(content || '').split(/\r?\n/).map((r) => r.trim()).filter(Boolean)) {
    const timeOnly = row.match(TIME_ONLY_RE);
    if (timeOnly) {
      waitingForText = parseClock(timeOnly[1]);
      continue;
    }
    const timed = row.match(SIMPLE_RE);
    const start = timed ? parseClock(timed[1]) : waitingForText;
    const text = cleanCueText(timed ? timed[2] : row);
    waitingForText = null;
    if (start !== null && text) parsed.push({ start: Number(start.toFixed(3)), dur: 0, text });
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
