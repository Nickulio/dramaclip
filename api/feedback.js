const ALLOWED_RATINGS = new Set(['useful', 'not_useful', 'cleared']);

function cleanString(value, maxLen = 120) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

/**
 * Lightweight feedback endpoint for per-phrase usefulness votes.
 * Emits a structured JSON event to Vercel Logs so cross-user ratings can be
 * reviewed via `vercel logs` or Dashboard -> Logs without an external database.
 */
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }

  let body = req.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      return res.status(400).json({ ok: false, error: 'Invalid JSON body' });
    }
  }

  const word = cleanString(body?.word, 24);
  const rating = cleanString(body?.rating, 16);

  if (!word || !ALLOWED_RATINGS.has(rating)) {
    return res.status(400).json({ ok: false, error: 'Valid word and rating are required' });
  }

  const event = {
    event: 'phrase_feedback',
    ts: new Date().toISOString(),
    word,
    rating,
    pinyin: cleanString(body?.pinyin, 80) || undefined,
    meaning: cleanString(body?.meaning, 160) || undefined,
    videoId: cleanString(body?.videoId, 20) || undefined,
    hskLevel: Number.isInteger(body?.hskLevel) ? body.hskLevel : undefined,
    isChengyu: typeof body?.isChengyu === 'boolean' ? body.isChengyu : undefined,
    source: cleanString(body?.source, 24) || 'teach_card',
  };

  console.log(JSON.stringify(event));

  return res.status(200).json({ ok: true, recorded: true });
}
