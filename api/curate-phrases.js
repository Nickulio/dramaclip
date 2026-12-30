import { callGeminiGenerate, isReadingOff } from './_gemini.js';
import { withoutEmDashes } from './_text.js';

function parseBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string' && req.body.trim()) {
    return JSON.parse(req.body);
  }
  return {};
}

function buildCuratePrompt({
  candidates,
  sampleLines,
  alreadySeenWords,
  targetCount,
  videoTitle,
}) {
  const candidateBlock = candidates.map((c, idx) => {
    const bits = [`${idx + 1}. ${c.word} (${c.pinyin}): ${c.meaning}`];
    if (c.isConversational) bits.push('[spoken]');
    if (c.hskLevel) bits.push(`[HSK${c.hskLevel}]`);
    if (c.episodeCount > 1) bits.push(`[${c.episodeCount}x]`);
    if (alreadySeenWords.includes(c.word)) bits.push('[already in notebook]');
    bits.push(`| "${String(c.sentence || '').slice(0, 60)}"`);
    return bits.join(' ');
  });

  const lineBlock = sampleLines.map((l) => `- ${String(l).slice(0, 72)}`);

  return [
    'You are an elite native Mandarin tutor helping a learner prove they can learn real conversational Chinese directly from a TV drama.',
    videoTitle ? `Episode: ${videoTitle}` : '',
    `Goal: Pick the ${targetCount} MOST genuinely useful, natural, everyday spoken Chinese phrases/expressions from this episode (spread across different parts of the episode, no synonyms or redundant overlaps).`,
    '',
    'RULES FOR PICKING:',
    '- You may pick from the candidate list OR spot even better multi-word spoken expressions directly inside the sample dialogue lines below!',
    '- Every picked "word" MUST appear verbatim (exact simplified characters) inside one of the candidate lines or sample dialogue lines.',
    '- STRONGLY PREFER phrases that natives say out loud all the time: sharp reactions, natural verb patterns, emotional/relationship words, idioms, slang, and everyday connectors.',
    alreadySeenWords.length > 0
      ? `- AVOID repeating phrases already in the learner's notebook whenever fresh options exist: ${alreadySeenWords.slice(0, 40).join('、')}`
      : '',
    '- AVOID: character names, surnames, places, historical/plot-only jargon, dry single textbook nouns (table, door, water, colleague), Day-1 greetings, and stiff written terms.',
    '- Length sweet spot: 2–5 characters (only pick a 1-character word if it is unusually expressive in speech).',
    '',
    'For EACH pick return:',
    '- "word": exact Mandarin phrase as written in the dialogue',
    '- "meaning": crisp, natural English meaning matching how it is used in THAT scene (not a raw dictionary dump)',
    '- "note": one short, vivid sentence (max 20 words) on how natives actually say it, its vibe/tone, or when to use it yourself',
    '- "label": short 1–2 word category (e.g. "Reaction", "Spoken idiom", "Everyday verb", "Relationship", "Connector")',
    '',
    'Return ONLY valid JSON with this exact shape:',
    '{"picks":[{"word":"...","meaning":"...","note":"...","label":"..."}]}',
    '',
    candidateBlock.length > 0 ? 'Scored candidates:' : '',
    ...candidateBlock,
    lineBlock.length > 0 ? '\nFull-episode dialogue samples (0% to 100%):' : '',
    ...lineBlock,
  ]
    .filter(Boolean)
    .join('\n');
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (isReadingOff()) return res.status(403).json({ error: 'Phrases are not picked on this site.', code: 'READING_OFF' });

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
  const rawSampleLines = Array.isArray(body.sampleLines) ? body.sampleLines : [];
  const rawSeen = Array.isArray(body.alreadySeenWords) ? body.alreadySeenWords : [];
  const targetCount = Math.max(1, Math.min(30, Number(body.targetCount) || 10));
  const videoTitle = String(body.videoTitle || '').trim().slice(0, 100);

  const candidates = rawCandidates
    .filter((c) => c && typeof c.word === 'string' && c.word.trim())
    .slice(0, 50)
    .map((c) => ({
      word: String(c.word).trim().slice(0, 16),
      pinyin: String(c.pinyin || '').trim().slice(0, 60),
      meaning: String(c.meaning || '').trim().slice(0, 140),
      sentence: String(c.sentence || '').trim().slice(0, 80),
      hskLevel: Number.isInteger(c.hskLevel) ? c.hskLevel : null,
      episodeCount: Number.isFinite(c.episodeCount) ? Math.max(1, Math.round(c.episodeCount)) : 1,
      isConversational: Boolean(c.isConversational),
    }));

  const sampleLines = rawSampleLines
    .filter((l) => typeof l === 'string' && l.trim().length >= 4)
    .slice(0, 80)
    .map((l) => l.trim().slice(0, 80));

  const alreadySeenWords = rawSeen
    .filter((w) => typeof w === 'string' && w.trim())
    .slice(0, 80)
    .map((w) => w.trim().slice(0, 16));

  if (candidates.length === 0 && sampleLines.length === 0) {
    return res.status(400).json({ error: 'No candidates or dialogue lines provided.' });
  }

  try {
    const prompt = buildCuratePrompt({
      candidates,
      sampleLines,
      alreadySeenWords,
      targetCount,
      videoTitle,
    });
    const { rawText } = await callGeminiGenerate({
      apiKey,
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: {
        maxOutputTokens: 4000,
        responseMimeType: 'application/json',
      },
      disableThinking: true,
      busyRetries: 2,
      perAttemptTimeoutMs: 12000,
      maxTotalMs: 20000,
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
      const word = String(item?.word || '').trim().slice(0, 14);
      if (!word || seen.has(word)) continue;
      if (!/[\u3400-\u4DBF\u4E00-\u9FFF]/.test(word)) continue;
      seen.add(word);
      picks.push({
        word,
        meaning: withoutEmDashes(item?.meaning).slice(0, 180),
        note: withoutEmDashes(item?.note).slice(0, 200),
        label: withoutEmDashes(item?.label).slice(0, 24),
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
