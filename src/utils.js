/**
 * Extract an 11-character YouTube video ID from a URL or raw ID.
 */
export function extractYouTubeId(input) {
  if (!input) return null;
  const trimmed = input.trim();

  // Direct 11-char ID
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) {
    return trimmed;
  }

  // Try parsing as URL (prepend https:// if user pasted youtube.com/... without protocol)
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const url = new URL(candidate);
    const host = url.hostname.replace(/^www\./, '').replace(/^m\./, '');

    if (host === 'youtu.be') {
      const seg = url.pathname.split('/').filter(Boolean)[0];
      if (seg && /^[a-zA-Z0-9_-]{11}$/.test(seg)) return seg;
    }

    if (host === 'youtube.com' || host === 'youtube-nocookie.com' || host === 'music.youtube.com') {
      const vParam = url.searchParams.get('v');
      if (vParam && /^[a-zA-Z0-9_-]{11}$/.test(vParam)) return vParam;

      const parts = url.pathname.split('/').filter(Boolean);
      if (
        parts.length >= 2 &&
        ['embed', 'shorts', 'live', 'v'].includes(parts[0]) &&
        /^[a-zA-Z0-9_-]{11}$/.test(parts[1])
      ) {
        return parts[1];
      }
    }
  } catch {
    // Fall through to regex fallback
  }

  const fallbackMatch = trimmed.match(/(?:v=|youtu\.be\/|\/embed\/|\/shorts\/)([a-zA-Z0-9_-]{11})/);
  return fallbackMatch ? fallbackMatch[1] : null;
}

/**
 * Fetch a YouTube video's title via public oEmbed endpoint (best-effort, fails gracefully).
 */
export async function fetchYouTubeTitle(videoId) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 4500);
  try {
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(
      `https://www.youtube.com/watch?v=${videoId}`
    )}&format=json`;
    const resp = await fetch(oembedUrl, { signal: controller.signal });
    if (!resp.ok) return null;
    const json = await resp.json();
    return json?.title ? String(json.title).trim() : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Format seconds as MM:SS or H:MM:SS.
 */
export function formatTime(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  if (hrs > 0) {
    return `${hrs}:${pad(mins)}:${pad(secs)}`;
  }
  return `${mins}:${pad(secs)}`;
}

/**
 * Parse a timestamp string like "1:23", "01:02:03", or "83" into seconds.
 */
export function parseTimeInput(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, value);
  const str = String(value || '').trim();
  if (!str) return 0;
  if (/^\d+(\.\d+)?$/.test(str)) {
    return Math.max(0, parseFloat(str));
  }
  const parts = str.split(':').map((p) => Number(p));
  if (parts.some((n) => Number.isNaN(n) || n < 0)) return 0;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

/**
 * Extract individual CJK Hanzi characters from a string for character-by-character handwriting quizzes.
 */
export function extractHanziChars(text) {
  if (!text) return [];
  const matches = String(text).match(/[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/g);
  return matches || [];
}

/**
 * Auto-grade a handwriting attempt according to DramaClip rules:
 * 0 mistakes (no hints) = Perfect
 * 1-3 mistakes (no hints) = Okay
 * 4+ mistakes OR needed hints = Missed
 */
export function computeHandwritingGrade(totalMistakes, neededHint) {
  if (neededHint || totalMistakes >= 4) return 'missed';
  if (totalMistakes === 0) return 'perfect';
  return 'okay';
}

export function gradeLabel(grade) {
  switch (grade) {
    case 'perfect':
      return 'Perfect';
    case 'okay':
      return 'Okay';
    case 'missed':
      return 'Missed';
    default:
      return '';
  }
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
