import { callGeminiGenerate } from './_gemini.js';
import { withoutEmDashes } from './_text.js';

function parseBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string' && req.body.trim()) {
    return JSON.parse(req.body);
  }
  return {};
}

function buildGradePrompt({ word, pinyin, meanings, sentence, contextPrevLine, sceneLines, userAnswer, mode, quizMode }) {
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
    const cleanScene = Array.isArray(sceneLines)
      ? sceneLines.map((l) => String(l || '').trim()).filter(Boolean).slice(-6)
      : [];
    const sceneBlock =
      cleanScene.length >= 2
        ? [
            'Full mini-scene dialogue leading up to this pause:',
            ...cleanScene.map((l, idx) => `${idx + 1}. ${l}`),
          ].join('\n')
        : [
            contextPrevLine ? `Previous line in the scene: ${contextPrevLine}` : '',
            `Spoken line: ${sentence || word}`,
          ]
            .filter(Boolean)
            .join('\n');

    return [
      'You are a fair, encouraging Mandarin Chinese tutor grading a LISTENING COMPREHENSION check from a TV drama.',
      'The learner heard this short scene WITHOUT subtitles and guessed what was happening or what the characters were talking about.',
      sceneBlock,
      word && word !== sentence
        ? `Key phrase inside the exchange: ${word}${pinyin ? ` (${pinyin})` : ''}${meanings ? `: ${meanings}` : ''}`
        : '',
      `Learner's English guess: "${userAnswer}"`,
      '',
      'Grade whether the learner understood the OVERALL SCENE or conversation exchange (not just the final phrase).',
      '- Accept accurate summaries of the scene, what either speaker meant, the emotional tone/situation, OR the key point of the exchange as true.',
      '- Use "close" if they caught part of the conversation or general idea.',
      '- Use false if their guess missed what happened in the scene.',
      '',
      'Return ONLY a JSON object with this exact shape:',
      '{',
      '  "correct": true | false | "close",',
      '  "feedback": "<one short, grounded sentence noting what they caught or missed across the scene>",',
      '  "sentenceTranslation": "<concise 1 to 2 sentence natural English summary/translation of the mini-scene exchange>"',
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

  // Real cards are short. The caps stop anyone from using this as a free general-purpose chatbot.
  const field = (value, max) => String(value || '').trim().slice(0, max);
  const word = field(body.word, 120);
  const pinyin = field(body.pinyin, 200);
  const meanings = field(body.meanings || body.meaning, 600);
  const sentence = field(body.sentence, 200);
  const contextPrevLine = field(body.contextPrevLine, 200);
  const sceneLines = Array.isArray(body.sceneLines)
    ? body.sceneLines.map((l) => field(l, 200)).filter(Boolean).slice(-6)
    : [];
  const userAnswer = field(body.userAnswer, 500);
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
      sceneLines,
      userAnswer,
      mode,
      quizMode,
    });

    const { rawText } = await callGeminiGenerate({
      apiKey,
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: {
        maxOutputTokens: 1000,
        responseMimeType: 'application/json',
      },
      disableThinking: true,
      // An answer takes about a second and the app waits 14, so a model that hangs has to make room soon
      perAttemptTimeoutMs: 6000,
      maxTotalMs: 20000,
    });

    const cleaned = rawText
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/```$/i, '')
      .trim();

    const parsed = JSON.parse(cleaned);

    if (mode === 'translate') {
      return res.status(200).json({
        sentenceTranslation: withoutEmDashes(parsed?.sentenceTranslation),
      });
    }

    const verdict = String(parsed?.correct).toLowerCase();
    if (!['true', 'false', 'close'].includes(verdict)) throw new Error('The answer had no verdict.');
    const correct = verdict === 'close' ? 'close' : verdict === 'true';

    const feedback =
      withoutEmDashes(parsed?.feedback) ||
      (correct === true
        ? 'Good answer.'
        : correct === 'close'
          ? 'Close. Check the exact nuance below.'
          : 'Not quite. Review the meaning below.');

    const sentenceTranslation = withoutEmDashes(parsed?.sentenceTranslation);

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
