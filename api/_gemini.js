/**
 * Shared Gemini REST client for Vercel Serverless Functions.
 *
 * Configure an optional GEMINI_MODEL environment variable to pin a specific model.
 * Defaults to the current Flash model with automatic fallback to the next-newest Flash
 * model and live /v1beta/models discovery so model deprecations never break the app.
 */

export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
export const FALLBACK_GEMINI_MODELS = ['gemini-3.8-flash', 'gemini-3.7-flash'];

let cachedDiscoveredModels = null;
let cachedAt = 0;
const MODEL_CACHE_TTL_MS = 10 * 60 * 1000;

function scoreFlashModel(modelId) {
  const id = modelId.toLowerCase();
  if (!id.includes('gemini') || !id.includes('flash')) return -1;
  if (/(image|tts|audio|live|embed|aqa|vision|computer-use|robotics|exp-0|2\.0-flash|2\.5-flash)/i.test(id)) {
    return -1;
  }

  let score = 100;
  const verMatch = id.match(/gemini-(\d+(?:\.\d+)?)/);
  if (verMatch) {
    score += parseFloat(verMatch[1]) * 20;
  }
  if (id === DEFAULT_GEMINI_MODEL) score += 80;
  if (id === 'gemini-3.8-flash') score += 40;
  if (id.includes('lite')) score += 10;
  if (id.includes('preview') || id.includes('exp')) score -= 8;
  if (/\d{2}-\d{2}/.test(id)) score -= 5;
  return score;
}

async function discoverFlashModels(apiKey) {
  const now = Date.now();
  if (cachedDiscoveredModels && now - cachedAt < MODEL_CACHE_TTL_MS) {
    return cachedDiscoveredModels;
  }

  try {
    const resp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?pageSize=100&key=${encodeURIComponent(
        apiKey
      )}`,
      { signal: AbortSignal.timeout(4000) }
    );
    if (resp.ok) {
      const data = await resp.json();
      const models = Array.isArray(data?.models) ? data.models : [];
      const ranked = models
        .filter(
          (m) =>
            Array.isArray(m.supportedGenerationMethods) &&
            m.supportedGenerationMethods.includes('generateContent')
        )
        .map((m) => String(m.name || '').replace(/^models\//, ''))
        .map((id) => ({ id, score: scoreFlashModel(id) }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score)
        .map((x) => x.id);

      if (ranked.length > 0) {
        cachedDiscoveredModels = [...new Set(ranked)].slice(0, 4);
        cachedAt = now;
        return cachedDiscoveredModels;
      }
    }
  } catch {
    // Non-fatal; static list still applies
  }

  return [];
}

export function getConfiguredModelList() {
  const envModel = (process.env.GEMINI_MODEL || '').trim().replace(/^models\//, '');
  const list = [];
  if (envModel) list.push(envModel);
  list.push(DEFAULT_GEMINI_MODEL, ...FALLBACK_GEMINI_MODELS);
  return [...new Set(list)];
}

/** Google names the limit that was hit. A per-day one will not come back by waiting a few seconds. */
function readQuotaError(errJson) {
  const details = Array.isArray(errJson?.error?.details) ? errJson.error.details : [];
  const quotaIds = details.flatMap((d) => d?.violations || []).map((v) => String(v?.quotaId || ''));
  return {
    daily: quotaIds.some((id) => /PerDay/i.test(id)),
    retryAfterSeconds: Math.ceil(parseFloat(details.find((d) => d?.retryDelay)?.retryDelay)) || 0,
  };
}

/**
 * Call Gemini generateContent using GEMINI_MODEL (or DEFAULT_GEMINI_MODEL) with fallback
 * to the next-newest Flash model and live /v1beta/models discovery on 404.
 */
export async function callGeminiGenerate({
  apiKey,
  contents,
  generationConfig = {},
  disableThinking = false,
  busyRetries = 0, // extra tries of the preferred model when Google says it is overloaded
  perAttemptTimeoutMs = 24000,
  maxTotalMs = 48000,
}) {
  const startedAt = Date.now();
  const modelsToTry = getConfiguredModelList();
  let discoveredAppended = false;
  const errors = [];
  const quotaErrors = [];
  let firstStatus = 0; // Why the preferred model failed

  for (let i = 0; i < modelsToTry.length; i++) {
    const remainingTotal = maxTotalMs - (Date.now() - startedAt);
    if (remainingTotal <= 1500) {
      errors.push('Total request deadline reached');
      break;
    }

    const model = modelsToTry[i];
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model
    )}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const isGemini3 = /gemini-3/i.test(model);
    const attemptConfigs = disableThinking
      ? isGemini3
        ? [
            { ...generationConfig, thinkingConfig: { thinkingLevel: 'MINIMAL' } },
            // Gemini 3.8 Flash refuses MINIMAL, and its default would spend the whole answer on thinking
            { ...generationConfig, thinkingConfig: { thinkingLevel: 'LOW' } },
            { ...generationConfig },
          ]
        : [
            { ...generationConfig, thinkingConfig: { thinkingBudget: 0 } },
            { ...generationConfig },
          ]
      : [{ ...generationConfig }];

    for (let cfgIdx = 0; cfgIdx < attemptConfigs.length; cfgIdx++) {
      const rem = maxTotalMs - (Date.now() - startedAt);
      if (rem <= 1500) break;

      const cfg = attemptConfigs[cfgIdx];
      const attemptTimeout = Math.min(perAttemptTimeoutMs, rem);
      const attemptStart = Date.now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), attemptTimeout);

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

        console.log(
          `[gemini] ${model} cfg#${cfgIdx} -> HTTP ${resp.status} (${Date.now() - attemptStart}ms)`
        );

        if (!resp.ok) {
          const errText = await resp.text().catch(() => '');
          let brief = errText.slice(0, 260);
          let errJson = null;
          try {
            errJson = JSON.parse(errText);
            if (errJson?.error?.message) brief = errJson.error.message;
          } catch {
            // Keep raw slice
          }

          if (
            resp.status === 400 &&
            cfgIdx + 1 < attemptConfigs.length &&
            /thinking/i.test(brief)
          ) {
            continue;
          }

          if (resp.status === 503 && i === 0 && busyRetries > 0) {
            busyRetries -= 1;
            cfgIdx -= 1;
            await new Promise((resolve) => setTimeout(resolve, 1500));
            continue;
          }

          if (resp.status === 429) quotaErrors.push(readQuotaError(errJson));
          errors.push(`${model} (HTTP ${resp.status}): ${brief}`);
          firstStatus = firstStatus || resp.status;

          // If a static model returns 404, query /v1beta/models once to append any newer active Flash models
          if (resp.status === 404 && !discoveredAppended) {
            discoveredAppended = true;
            const live = await discoverFlashModels(apiKey);
            for (const m of live) {
              if (!modelsToTry.includes(m)) modelsToTry.push(m);
            }
          }

          // A backup model that dislikes the request says nothing about why we needed a backup
          if (resp.status === 404 || resp.status === 429 || resp.status >= 500 || i > 0) {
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
          errors.push(`${model}: timed out after ${Math.round(attemptTimeout / 1000)}s`);
          break;
        }
        if (
          err?.httpStatus &&
          err.httpStatus < 500 &&
          err.httpStatus !== 404 &&
          err.httpStatus !== 429
        ) {
          throw err;
        }
        errors.push(`${model}: ${err?.message || String(err)}`);
        break;
      } finally {
        clearTimeout(timer);
      }
    }
    firstStatus = firstStatus || 502; // Timed out or answered nothing
  }

  const finalErr = new Error(errors.join(' | ') || 'Gemini API call failed');
  finalErr.httpStatus = quotaErrors.length > 0 ? 429 : firstStatus;
  // Only "come back tomorrow" when every model that exists is out for the day
  finalErr.dailyQuota =
    quotaErrors.length > 0 &&
    quotaErrors.every((q) => q.daily) &&
    errors.every((e) => /HTTP 4(04|29)\)/.test(e));
  finalErr.retryAfterSeconds = quotaErrors[0]?.retryAfterSeconds || 0;
  throw finalErr;
}
