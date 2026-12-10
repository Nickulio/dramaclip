/**
 * Shared Gemini REST client for Vercel Serverless Functions.
 * Automatically discovers available Flash models via /v1beta/models so model deprecations
 * never break grading or burned-in subtitle OCR.
 */

const FALLBACK_MODELS = [
  'gemini-2.5-flash',
  'gemini-flash-latest',
  'gemini-2.5-flash-lite',
];

let cachedModels = null;
let cachedAt = 0;
const MODEL_CACHE_TTL_MS = 10 * 60 * 1000;

function scoreFlashModel(modelId) {
  const id = modelId.toLowerCase();
  if (!id.includes('gemini')) return -1;
  if (!id.includes('flash')) return -1;
  // Exclude specialized non-general-purpose variants
  if (/(image|tts|audio|live|embed|aqa|vision|computer-use|robotics|exp-0|2\.0-flash)/i.test(id)) {
    return -1;
  }

  let score = 100;
  // Prefer fast stable 2.5-flash / latest flash for low-latency OCR & grading alongside 3.x
  const verMatch = id.match(/gemini-(\d+(?:\.\d+)?)/);
  if (verMatch) {
    score += parseFloat(verMatch[1]) * 20;
  }
  if (id === 'gemini-2.5-flash') score += 45;
  if (id === 'gemini-flash-latest') score += 35;
  if (id.includes('lite')) score -= 12;
  if (id.includes('preview') || id.includes('exp')) score -= 8;
  if (/\d{2}-\d{2}/.test(id)) score -= 5;
  return score;
}

export async function resolveFlashModels(apiKey) {
  const now = Date.now();
  if (cachedModels && now - cachedAt < MODEL_CACHE_TTL_MS) {
    return cachedModels;
  }

  try {
    const resp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?pageSize=100&key=${encodeURIComponent(
        apiKey
      )}`
    );
    if (resp.ok) {
      const data = await resp.json();
      const models = Array.isArray(data?.models) ? data.models : [];
      const ranked = models
        .filter((m) =>
          Array.isArray(m.supportedGenerationMethods) &&
          m.supportedGenerationMethods.includes('generateContent')
        )
        .map((m) => String(m.name || '').replace(/^models\//, ''))
        .map((id) => ({ id, score: scoreFlashModel(id) }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score)
        .map((x) => x.id);

      if (ranked.length > 0) {
        // Keep top 4 distinct models to try
        cachedModels = [...new Set(ranked)].slice(0, 4);
        cachedAt = now;
        return cachedModels;
      }
    }
  } catch {
    // Fall back to static defaults
  }

  return FALLBACK_MODELS;
}

/**
 * Call Gemini generateContent across resolved Flash models with clean error aggregation.
 */
export async function callGeminiGenerate({
  apiKey,
  contents,
  generationConfig = {},
  disableThinking = false,
  perAttemptTimeoutMs = 26000,
}) {
  const models = await resolveFlashModels(apiKey);
  const errors = [];
  let sawRateLimit = false;
  let lastStatus = 502;

  for (const model of models) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model
    )}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const isGemini3 = /gemini-3/i.test(model);
    const attemptConfigs = disableThinking
      ? isGemini3
        ? [
            { ...generationConfig, thinkingConfig: { thinkingLevel: 'MINIMAL' } },
            { ...generationConfig, thinkingConfig: { thinkingBudget: 0 } },
            { ...generationConfig },
          ]
        : [
            { ...generationConfig, thinkingConfig: { thinkingBudget: 0 } },
            { ...generationConfig, thinkingConfig: { thinkingLevel: 'MINIMAL' } },
            { ...generationConfig },
          ]
      : [{ ...generationConfig }];

    for (let cfgIdx = 0; cfgIdx < attemptConfigs.length; cfgIdx++) {
      const cfg = attemptConfigs[cfgIdx];
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), perAttemptTimeoutMs);
      try {
        const resp = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            contents,
            generationConfig: cfg,
          }),
        });

        if (!resp.ok) {
          lastStatus = resp.status;
          const errText = await resp.text().catch(() => '');
          let brief = errText.slice(0, 220);
          try {
            const errJson = JSON.parse(errText);
            if (errJson?.error?.message) brief = errJson.error.message;
          } catch {
            // Keep raw slice
          }

          // If thinkingConfig variant isn't supported on this model, try next config on same model
          if (
            resp.status === 400 &&
            cfgIdx + 1 < attemptConfigs.length &&
            /thinking/i.test(brief)
          ) {
            continue;
          }

          if (resp.status === 429) sawRateLimit = true;
          errors.push(`${model} (HTTP ${resp.status}): ${brief}`);

          if (resp.status === 404 || resp.status === 429 || resp.status >= 500) {
            break;
          }

          const hardErr = new Error(errors.join(' | '));
          hardErr.httpStatus = resp.status;
          throw hardErr;
        }

        const data = await resp.json();
        const rawText =
          data?.candidates?.[0]?.content?.parts
            ?.map((p) => p?.text || '')
            .join('')
            .trim() || '';

        if (!rawText) {
          const finishReason = data?.candidates?.[0]?.finishReason || 'EMPTY';
          errors.push(`${model}: empty output (${finishReason})`);
          break;
        }

        return { rawText, model };
      } catch (err) {
        if (err?.name === 'AbortError') {
          errors.push(`${model}: timed out after ${Math.round(perAttemptTimeoutMs / 1000)}s`);
          break;
        }
        if (err?.httpStatus && err.httpStatus < 500 && err.httpStatus !== 404 && err.httpStatus !== 429) {
          throw err;
        }
        errors.push(`${model}: ${err?.message || String(err)}`);
        break;
      } finally {
        clearTimeout(timer);
      }
    }
  }

  const finalErr = new Error(errors.join(' | ') || 'Gemini API call failed');
  finalErr.httpStatus = sawRateLimit ? 429 : lastStatus;
  throw finalErr;
}
