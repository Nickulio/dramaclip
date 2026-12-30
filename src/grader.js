/**
 * Local fuzzy answer grader against CC-CEDICT English glosses.
 * Used in Milestone 2 and as the automatic offline/error fallback for Milestone 3's /api/grade LLM grader.
 * Returns { verdict: 'correct' | 'close' | 'incorrect', feedback: string, source: 'fuzzy' }.
 */

const STOPWORDS = new Set([
  'a', 'an', 'the', 'to', 'of', 'in', 'on', 'at', 'for', 'with', 'by', 'from',
  'as', 'be', 'is', 'are', 'was', 'were', 'been', 'being', 'it', 'its', 'this',
  'that', 'one', 'ones', "one's", 'sth', 'sb', 'someone', 'something', 'very',
  'really', 'or', 'and', 'about', 'into', 'out', 'up', 'down', 'make', 'do',
]);

// Apostrophes are already stripped when this runs (don't becomes dont)
const NEGATION =
  /\b(not|no|never|cannot|without|(ca|wo|do|does|did|is|are|was|were|have|has|had|could|should|would)nt)\b/;

function normalizeText(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ') // Strip parenthetical notes like (fig.), (idiom), (coll.)
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/-/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stemToken(tok) {
  if (tok.length <= 3) return tok;
  if (tok.endsWith('ies') && tok.length > 4) return tok.slice(0, -3) + 'y';
  if (tok.endsWith('ing') && tok.length > 5) return tok.slice(0, -3);
  if (tok.endsWith('ed') && tok.length > 4) return tok.slice(0, -2);
  if (tok.endsWith('es') && tok.length > 4) return tok.slice(0, -2);
  if (tok.endsWith('s') && !tok.endsWith('ss') && tok.length > 3) return tok.slice(0, -1);
  return tok;
}

function contentTokens(str) {
  const norm = normalizeText(str);
  if (!norm) return [];
  return norm
    .split(' ')
    .filter((w) => w.length > 0 && !STOPWORDS.has(w))
    .map(stemToken);
}

function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const dp = Array.from({ length: a.length + 1 }, (_, i) => i);
  for (let j = 1; j <= b.length; j++) {
    let prev = dp[0];
    dp[0] = j;
    for (let i = 1; i <= a.length; i++) {
      const temp = dp[i];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i] = Math.min(dp[i] + 1, dp[i - 1] + 1, prev + cost);
      prev = temp;
    }
  }
  return dp[a.length];
}

function tokenMatches(uTok, gTok) {
  if (uTok === gTok) return true;
  // Typos rarely change the first letter, but mother/brother, right/night and want/wait do not mean the same
  if (uTok.length >= 4 && gTok.length >= 4 && uTok[0] === gTok[0]) {
    if (uTok.startsWith(gTok) || gTok.startsWith(uTok)) return true;
    const shorter = Math.min(uTok.length, gTok.length);
    return shorter >= 6 && levenshtein(uTok, gTok) <= (shorter >= 9 ? 2 : 1);
  }
  return false;
}

export function gradeAnswerFuzzy({ userAnswer, meaning }) {
  const rawUser = String(userAnswer || '').trim();
  if (!rawUser) {
    return {
      verdict: 'incorrect',
      feedback: 'No answer entered.',
      source: 'fuzzy',
    };
  }

  const userNorm = normalizeText(rawUser);
  const userTokens = contentTokens(rawUser);

  const glosses = String(meaning || '')
    .split(/[;,]/)
    .map((g) => g.trim())
    .filter(Boolean);

  if (glosses.length === 0) {
    return {
      verdict: 'close',
      feedback: 'Compare your answer with the saved meaning below.',
      source: 'fuzzy',
    };
  }

  let bestScore = 0;

  for (const gloss of glosses) {
    const glossNorm = normalizeText(gloss);
    if (!glossNorm) continue;

    // Exact or clean substring match
    if (userNorm === glossNorm || (userNorm.length >= 3 && glossNorm === `to ${userNorm}`)) {
      return {
        verdict: 'correct',
        feedback: 'Spot on.',
        source: 'fuzzy',
      };
    }

    const glossTokens = contentTokens(gloss);
    if (glossTokens.length === 0 || userTokens.length === 0) continue;
    // "don't like" shares every word with "like"
    if (NEGATION.test(userNorm) !== NEGATION.test(glossNorm)) continue;

    // Check overlap of content tokens
    let matchedUser = 0;
    for (const ut of userTokens) {
      if (glossTokens.some((gt) => tokenMatches(ut, gt))) {
        matchedUser += 1;
      }
    }

    let matchedGloss = 0;
    for (const gt of glossTokens) {
      if (userTokens.some((ut) => tokenMatches(ut, gt))) {
        matchedGloss += 1;
      }
    }

    const precision = matchedUser / userTokens.length;
    const recall = matchedGloss / glossTokens.length;
    const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;

    // If every gloss content word was covered, treat as full match
    if (matchedGloss === glossTokens.length && precision >= 0.5) {
      bestScore = Math.max(bestScore, 1.0);
    } else if (matchedUser > 0 && glossTokens.length === 1) {
      bestScore = Math.max(bestScore, 0.9);
    } else {
      bestScore = Math.max(bestScore, f1);
    }
  }

  if (bestScore >= 0.72) {
    return {
      verdict: 'correct',
      feedback: 'Right meaning.',
      source: 'fuzzy',
    };
  }

  if (bestScore >= 0.35) {
    return {
      verdict: 'close',
      feedback: 'Close. Check the full definition below.',
      source: 'fuzzy',
    };
  }

  return {
    verdict: 'incorrect',
    feedback: 'Not quite. Review the meaning and sentence below.',
    source: 'fuzzy',
  };
}

/**
 * Grade a learner's English answer. One that clearly matches the meaning is checked right here, which is
 * instant and costs nothing. Only the rest goes to Gemini (/api/grade), and a guess about a whole scene
 * always does.
 */
export async function gradeAnswer({
  word,
  pinyin,
  meaning,
  sentence,
  contextPrevLine = '',
  sceneLines = [],
  sentenceTranslation = '',
  quizMode = 'reading',
  userAnswer,
}) {
  const known = [meaning, sentenceTranslation].filter(Boolean).join('; ');
  const local = gradeAnswerFuzzy({ userAnswer, meaning: known });
  if (quizMode !== 'listening' && local.verdict === 'correct') return { ...local, sentenceTranslation: '' };

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 14000);

  try {
    const resp = await fetch('/api/grade', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        word,
        pinyin,
        meanings: meaning,
        sentence,
        contextPrevLine,
        sceneLines,
        userAnswer,
        mode: 'grade',
        quizMode,
      }),
    });

    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }

    const data = await resp.json();
    const verdict = { true: 'correct', close: 'close', false: 'incorrect' }[String(data?.correct).toLowerCase()];
    if (!verdict) throw new Error('No verdict');

    return {
      verdict,
      feedback: String(data?.feedback || '').trim() || 'Review the meaning below.',
      sentenceTranslation: String(data?.sentenceTranslation || '').trim(),
      source: 'llm',
    };
  } catch {
    // Matching words can confirm an answer, but it can't prove a paraphrase wrong or judge a
    // whole scene, so the learner compares instead of being told "Not quite"
    return {
      verdict: 'unsure',
      feedback: `The AI checker is unavailable right now. ${
        quizMode === 'listening'
          ? 'Replay the scene with CC to compare.'
          : 'Compare with the meaning below.'
      }`,
      sentenceTranslation: '',
      source: 'self',
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

/** Translate the lines of many phrases with one request. Gives '' for what could not be translated. */
export async function translateAll(phrases) {
  if (phrases.length === 0) return [];
  try {
    const resp = await fetch('/api/grade', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(25000),
      body: JSON.stringify({ mode: 'translate-all', phrases }),
    });
    const { translations } = resp.ok ? await resp.json() : {};
    return phrases.map((_, i) => String(translations?.[i] || ''));
  } catch {
    return phrases.map(() => '');
  }
}

/**
 * Fetch an English contextual translation for the subtitle sentence (used on "I don't know").
 * Fails silently with empty string if /api/grade is unconfigured or offline.
 */
export async function fetchSentenceTranslation({ word, pinyin, meaning, sentence }) {
  if (!sentence) return '';
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 6000);

  try {
    const resp = await fetch('/api/grade', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        word,
        pinyin,
        meanings: meaning,
        sentence,
        mode: 'translate',
      }),
    });
    if (!resp.ok) return '';
    const data = await resp.json();
    return String(data?.sentenceTranslation || '').trim();
  } catch {
    return '';
  } finally {
    clearTimeout(timeoutId);
  }
}
