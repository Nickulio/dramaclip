const GEMINI_MODELS = ['gemini-2.5-flash', 'gemini-2.0-flash'];

function parseBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string' && req.body.trim()) {
    return JSON.parse(req.body);
  }
  return {};
}

function buildGradePrompt({ word, pinyin, meanings, sentence, userAnswer, mode }) {
  if (mode === 'translate') {
    return [
      'You are a concise Mandarin Chinese tutor helping a student watching a drama.',
      `Target word: ${word}${pinyin ? ` (${pinyin})` : ''}`,
      `Dictionary meanings: ${meanings || 'N/A'}`,
      `Subtitle sentence: ${sentence || word}`,
      '',
      'Return ONLY a JSON object with this exact shape:',
      '{"sentenceTranslation": "<natural English translation of the subtitle sentence>"}',
      'Keep the translation natural, accurate to how the target word is used in this sentence, and concise.',
    ].join('\n');
  }

  return [
    'You are a fair, encouraging Mandarin Chinese tutor grading a learner watching a show.',
    `Target Chinese word/phrase: ${word}${pinyin ? ` (${pinyin})` : ''}`,
    `CC-CEDICT meanings: ${meanings || 'N/A'}`,
    `Full subtitle sentence: ${sentence || '(no sentence provided)'}`,
    `Learner's English answer: "${userAnswer}"`,
    '',
    'Grade whether the learner understood the word/phrase in this context.',
    '- Accept synonyms, natural paraphrases, and minor spelling typos as true.',
    '- Use "close" if they got the general idea, a partial meaning, or slightly wrong nuance.',
    '- Use false if the answer is unrelated or wrong.',
    '',
    'Return ONLY a JSON object with this exact shape:',
    '{',
    '  "correct": true | false | "close",',
    '  "feedback": "<one short, helpful sentence explaining why>",',
    '  "sentenceTranslation": "<natural English translation of the full subtitle sentence>"',
    '}',
  ].join('\n');
}

async function callGemini(apiKey, prompt) {
  let lastErr = null;

  for (const model of GEMINI_MODELS) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(
      apiKey
    )}`;

    try {
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.2,
            maxOutputTokens: 220,
            responseMimeType: 'application/json',
          },
        }),
      });

      if (!resp.ok) {
        const errText = await resp.text().catch(() => '');
        lastErr = new Error(`Gemini ${model} HTTP ${resp.status}: ${errText.slice(0, 160)}`);
        // Retry with fallback model on 404/429/5xx
        if (resp.status === 404 || resp.status === 429 || resp.status >= 500) continue;
        throw lastErr;
      }

      const data = await resp.json();
      const rawText =
        data?.candidates?.[0]?.content?.parts
          ?.map((p) => p?.text || '')
          .join('')
          .trim() || '';

      if (!rawText) {
        lastErr = new Error(`Gemini ${model} returned empty content`);
        continue;
      }

      const cleaned = rawText
        .replace(/^```json\s*/i, '')
        .replace(/^```\s*/i, '')
        .replace(/```$/i, '')
        .trim();

      return JSON.parse(cleaned);
    } catch (err) {
      lastErr = err;
    }
  }

  throw lastErr || new Error('Gemini API call failed');
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed. Use POST.' });
  }

  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    return res.status(503).json({
      error: 'GEMINI_API_KEY is not configured on the server.',
      code: 'NO_API_KEY',
    });
  }

  let body;
  try {
    body = parseBody(req);
  } catch {
    return res.status(400).json({ error: 'Invalid JSON request body.' });
  }

  const word = String(body.word || '').trim();
  const pinyin = String(body.pinyin || '').trim();
  const meanings = String(body.meanings || body.meaning || '').trim();
  const sentence = String(body.sentence || '').trim();
  const userAnswer = String(body.userAnswer || '').trim();
  const mode = body.mode === 'translate' ? 'translate' : 'grade';

  if (!word) {
    return res.status(400).json({ error: 'Missing required field: word.' });
  }

  if (mode === 'grade' && !userAnswer) {
    return res.status(400).json({ error: 'Missing required field: userAnswer.' });
  }

  try {
    const prompt = buildGradePrompt({
      word,
      pinyin,
      meanings,
      sentence,
      userAnswer,
      mode,
    });
    const parsed = await callGemini(apiKey, prompt);

    if (mode === 'translate') {
      return res.status(200).json({
        sentenceTranslation: String(parsed?.sentenceTranslation || '').trim(),
      });
    }

    let correct = false;
    if (parsed?.correct === true || parsed?.correct === 'true') {
      correct = true;
    } else if (String(parsed?.correct).toLowerCase() === 'close') {
      correct = 'close';
    } else {
      correct = false;
    }

    const feedback =
      String(parsed?.feedback || '').trim() ||
      (correct === true
        ? 'Good answer.'
        : correct === 'close'
          ? 'Close — check the exact nuance below.'
          : 'Not quite — review the meaning below.');

    const sentenceTranslation = String(parsed?.sentenceTranslation || '').trim();

    return res.status(200).json({
      correct,
      feedback,
      sentenceTranslation,
    });
  } catch (err) {
    return res.status(502).json({
      error: 'LLM grading failed.',
      code: 'LLM_ERROR',
      detail: err?.message || String(err),
    });
  }
}
