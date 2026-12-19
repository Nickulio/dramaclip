import { callGeminiGenerate } from './_gemini.js';

function parseBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string' && req.body.trim()) {
    return JSON.parse(req.body);
  }
  return {};
}

function buildCuratePrompt({ candidates, targetCount, videoTitle }) {
  const compactList = candidates.map((c, idx) => {
    const bits = [`${idx + 1}. ${c.word} (${c.pinyin}) — ${c.meaning}`];
    if (c.isConversational) bits.push('[spoken]');
    if (c.hskLevel) bits.push(`[HSK${c.hskLevel}]`);
    if (c.episodeCount > 1) bits.push(`[${c.episodeCount}x]`);
    bits.push(`| Line: "${String(c.sentence || '').slice(0, 60)}"`);
    return bits.join(' ');
  });

  return [
    'You are a native Mandarin tutor curating the MOST useful, real-world conversational Chinese phrases from a TV drama episode for a learner.',
    videoTitle ? `Episode: ${videoTitle}` : '',
    `Goal: Pick the best ${targetCount} phrases from the numbered candidate list below (spread naturally across the episode — avoid choosing redundant/similar words).`,
    '',
    'PRIORITIZE:',
    '- Real everyday spoken phrases, reactions, emotional/relationship words, slang, discourse glue, and useful idioms that natives actually say in daily conversation.',
    '- Vivid verbs and expressions where knowing the phrase immediately unlocks real-life Mandarin.',
    '',
    'AVOID:',
    '- Character names, surnames, places, brands, or plot-specific jargon.',
    '- Dry single textbook nouns/objects (like table, chair, door, day, month) or ultra-basic Day-1 greetings.',
    '- Stiff, archaic, or overly literary words nobody says out loud.',
    '',
    'For EACH chosen item:',
    '- "word" MUST exactly match one of the candidate words listed below.',
    '- "meaning": crisp, natural English meaning matching how it is used in THAT specific line (not a raw dictionary dump).',
    '- "note": one short, practical sentence (max 18 words) on how natives actually use it or its vibe/tone.',
    '',
    'Return ONLY valid JSON with this exact shape:',
    '{"picks":[{"word":"...","meaning":"...","note":"..."}]}',
    '',
    'Candidates:',
    ...compactList,
  ]
    .filter(Boolean)
    .join('\n');
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed. Use POST.' });
  }

  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    return res.status(503).json({
      error: 'GEMINI_API_KEY is not configured.',
      code: 'NO_API_KEY',
    });
  }

  let body;
  try {
    body = parseBody(req);
  } catch {
    return res.status(400).json({ error: 'Invalid JSON body.' });
  }

  const rawCandidates = Array.isArray(body.candidates) ? body.candidates : [];
  const targetCount = Math.max(1, Math.min(30, Number(body.targetCount) || 10));
  const videoTitle = String(body.videoTitle || '').trim().slice(0, 100);

  const candidates = rawCandidates
    .filter((c) => c && typeof c.word === 'string' && c.word.trim())
    .slice(0, 60)
    .map((c) => ({
      word: String(c.word).trim().slice(0, 16),
      pinyin: String(c.pinyin || '').trim().slice(0, 60),
      meaning: String(c.meaning || '').trim().slice(0, 140),
      sentence: String(c.sentence || '').trim().slice(0, 80),
      hskLevel: Number.isInteger(c.hskLevel) ? c.hskLevel : null,
      episodeCount: Number.isFinite(c.episodeCount) ? Math.max(1, Math.round(c.episodeCount)) : 1,
      isConversational: Boolean(c.isConversational),
    }));

  if (candidates.length === 0) {
    return res.status(400).json({ error: 'No candidates provided.' });
  }

  const allowedWords = new Set(candidates.map((c) => c.word));

  try {
    const prompt = buildCuratePrompt({ candidates, targetCount, videoTitle });
    const { rawText } = await callGeminiGenerate({
      apiKey,
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.25,
        maxOutputTokens: 1600,
        responseMimeType: 'application/json',
      },
      disableThinking: true,
      perAttemptTimeoutMs: 10000,
      maxTotalMs: 16000,
    });

    const cleaned = rawText
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/```$/i, '')
      .trim();

    const parsed = JSON.parse(cleaned);
    const rawPicks = Array.isArray(parsed?.picks) ? parsed.picks : [];
    const seen = new Set();
    const picks = [];

    for (const item of rawPicks) {
      const word = String(item?.word || '').trim();
      if (!word || !allowedWords.has(word) || seen.has(word)) continue;
      seen.add(word);
      picks.push({
        word,
        meaning: String(item?.meaning || '').trim().slice(0, 180),
        note: String(item?.note || '').trim().slice(0, 180),
      });
      if (picks.length >= targetCount * 2) break;
    }

    if (picks.length === 0) {
      return res.status(502).json({ error: 'Curator returned no valid picks.' });
    }

    return res.status(200).json({ picks });
  } catch (err) {
    const status = err?.httpStatus === 429 ? 429 : 502;
    return res.status(status).json({
      error: 'Conversational curation failed.',
      detail: err?.message || String(err),
    });
  }
}
