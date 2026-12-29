import { callGeminiGenerate } from './_gemini.js';

function parseBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string' && req.body.trim()) {
    return JSON.parse(req.body);
  }
  return {};
}

function buildGradePrompt({ word, pinyin, meanings, sentence, contextPrevLine, userAnswer, mode, quizMode }) {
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

  if (quizMode === 'listening') {
    return [
      'You are a fair, encouraging Mandarin Chinese tutor grading a LISTENING COMPREHENSION check from a TV drama.',
      'The learner heard this short scene WITHOUT subtitles and guessed what was happening or what the speaker meant.',
      contextPrevLine ? `Previous line in the scene: ${contextPrevLine}` : '',
      `Target spoken line: ${sentence || word}`,
      `Key phrase inside the line: ${word}${pinyin ? ` (${pinyin})` : ''}${meanings ? ` — ${meanings}` : ''}`,
      `Learner's English guess: "${userAnswer}"`,
      '',
      'Grade whether the learner caught the gist or context of what was said.',
      '- Accept paraphrases of the scene meaning, the emotional intent, OR the meaning of the key phrase as true.',
      '- Use "close" if they caught part of the context, tone, or roughly what was going on.',
      '- Use false if their guess missed the meaning of the scene.',
      '',
      'Return ONLY a JSON object with this exact shape:',
      '{',
      '  "correct": true | false | "close",',
      '  "feedback": "<one short, grounded sentence noting what they caught or missed>",',
      '  "sentenceTranslation": "<natural English translation of the target spoken line>"',
      '}',
    ]
      .filter(Boolean)
      .join('\n');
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
  const contextPrevLine = String(body.contextPrevLine || '').trim();
  const userAnswer = String(body.userAnswer || '').trim();
  const mode = body.mode === 'translate' ? 'translate' : 'grade';
  const quizMode = body.quizMode === 'listening' ? 'listening' : 'reading';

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
      contextPrevLine,
      userAnswer,
      mode,
      quizMode,
    });

    const { rawText } = await callGeminiGenerate({
      apiKey,
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.2,
        maxOutputTokens: 300,
        responseMimeType: 'application/json',
      },
      disableThinking: true,
      perAttemptTimeoutMs: 12000,
      maxTotalMs: 22000,
    });

    const cleaned = rawText
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/```$/i, '')
      .trim();

    const parsed = JSON.parse(cleaned);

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
    const status = err?.httpStatus === 429 ? 429 : 502;
    return res.status(status).json({
      error: 'LLM grading failed.',
      code: status === 429 ? 'RATE_LIMITED' : 'LLM_ERROR',
      detail: err?.message || String(err),
    });
  }
}
