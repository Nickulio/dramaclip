/**
 * Shared Gemini REST client for Vercel Serverless Functions.
 *
 * Configure an optional GEMINI_MODEL environment variable to pin a specific model.
 * Defaults to the current Flash model with automatic fallback to the next-newest Flash
 * model and live /v1beta/models discovery so model deprecations never break the app.
 */

export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const SECOND_GEMINI_MODEL = 'gemini-3.1-flash-lite'; // just as good, and rarely overloaded at the same time
export const FALLBACK_GEMINI_MODELS = [SECOND_GEMINI_MODEL, 'gemini-3.8-flash', 'gemini-3.7-flash'];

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

/**
 * Reading whole episodes is off on the live site, where every visitor would use the owner's free limit.
 * It works in `npm run dev`, scripts/add-series.mjs and preview deployments.
 */
export const isReadingOff = () => process.env.VERCEL_ENV === 'production' && !process.env.ALLOW_READING;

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

/** Models that read an episode equally well. Each has its own limits, so one can take over from the other. */
export function getReadingModels() {
  return [...new Set([getConfiguredModelList()[0], DEFAULT_GEMINI_MODEL, SECOND_GEMINI_MODEL])];
}

// Models that just said they are overloaded go to the back of the line for a minute
const REST_MS = 60 * 1000;
const overloadedAt = new Map();
const isResting = (model) => Date.now() - (overloadedAt.get(model) ?? -REST_MS) < REST_MS;

/** One try of one model: either { rawText }, or what went wrong as { status, quota, message }. */
async function askModel({ apiKey, model, contents, generationConfig, disableThinking, perAttemptTimeoutMs, timeLeft }) {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const thinkingConfigs = !disableThinking
    ? [null]
    : /gemini-3/i.test(model)
      ? // Gemini 3.8 Flash refuses MINIMAL, and its default would spend the whole answer on thinking
        [{ thinkingLevel: 'MINIMAL' }, { thinkingLevel: 'LOW' }, null]
      : [{ thinkingBudget: 0 }, null];

  for (const [i, thinkingConfig] of thinkingConfigs.entries()) {
    const timeoutMs = Math.min(perAttemptTimeoutMs, timeLeft());
    const attemptStart = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          contents,
          generationConfig: thinkingConfig ? { ...generationConfig, thinkingConfig } : generationConfig,
        }),
      });
      console.log(`[gemini] ${model} cfg#${i} -> HTTP ${resp.status} (${Date.now() - attemptStart}ms)`);

      if (resp.ok) {
        const candidate = (await resp.json())?.candidates?.[0];
        const rawText = (candidate?.content?.parts || []).map((p) => p?.text || '').join('').trim();
        if (rawText) return { rawText };
        return { status: 502, message: `empty output (${candidate?.finishReason || 'EMPTY'})` };
      }

      const errText = await resp.text().catch(() => '');
      let errJson = null;
      try {
        errJson = JSON.parse(errText);
      } catch {
        // Not JSON, so shown as it came
      }
      const brief = errJson?.error?.message || errText.slice(0, 260);
      if (resp.status === 400 && i + 1 < thinkingConfigs.length && /thinking/i.test(brief)) continue;
      return {
        status: resp.status,
        quota: resp.status === 429 ? readQuotaError(errJson) : null,
        message: `HTTP ${resp.status}: ${brief}`,
      };
    } catch (err) {
      // No answer in time is just another way to be overloaded
      if (err?.name === 'AbortError') {
        return { status: 503, message: `timed out after ${Math.round(timeoutMs / 1000)}s` };
      }
      return { status: 502, message: err?.message || String(err) };
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Call Gemini generateContent. `models` do the job equally well, best first: when one is overloaded
 * the next takes over, and when all are this waits a little and goes round again. Without `models`
 * that is just GEMINI_MODEL (or DEFAULT_GEMINI_MODEL), with the fallbacks after it, and with live
 * /v1beta/models discovery for the day a model is gone.
 *
 * When everything fails, the error says why the main models did: the backups have a free quota of a
 * few calls a day, so theirs being used up says nothing about when to try again.
 */
export async function callGeminiGenerate({
  apiKey,
  contents,
  generationConfig = {},
  disableThinking = false,
  models = null,
  busyRetries = 0, // times to go round again when Google says the models are overloaded
  perAttemptTimeoutMs = 24000,
  maxTotalMs = 48000,
}) {
  const startedAt = Date.now();
  const timeLeft = () => maxTotalMs - (Date.now() - startedAt);
  const configured = getConfiguredModelList();
  const main = [...(models || configured.slice(0, 1))].sort((a, b) => isResting(a) - isResting(b));
  const errors = [];
  const ask = async (model) => {
    const result = await askModel({
      apiKey,
      model,
      contents,
      generationConfig,
      disableThinking,
      perAttemptTimeoutMs,
      timeLeft,
    });
    if (!result.rawText) errors.push(`${model}: ${result.message}`);
    return result;
  };

  const failures = new Map();
  let turn = main;
  for (let round = 0, waitMs = 1500; turn.length > 0; round++, waitMs = Math.min(waitMs * 2, 8000)) {
    for (const model of turn) {
      if (timeLeft() <= 1500) break;
      const result = await ask(model);
      if (result.rawText) return { rawText: result.rawText, model };
      failures.set(model, result);
      if (result.status === 503) overloadedAt.set(model, Date.now());
      const isRefused = result.status >= 400 && result.status < 500 && ![404, 429].includes(result.status);
      if (isRefused && model === main[0]) {
        throw Object.assign(new Error(errors.join(' | ')), { httpStatus: result.status });
      }
    }
    // Overloaded: that usually passes within seconds, so wait a little longer every time
    turn = turn.filter((model) => failures.get(model)?.status === 503);
    if (turn.length === 0 || round >= busyRetries || timeLeft() <= waitMs + 12000) break;
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }

  // A model that no longer exists was not really one of the main ones
  const reasons = [...failures.values()].filter(({ status }) => status === 429 || status >= 500);
  const backups = models && reasons.length > 0 ? [] : configured.filter((model) => !failures.has(model));
  let isGone = [...failures.values()].some(({ status }) => status === 404);
  for (let i = 0; i < backups.length || isGone; i++) {
    if (isGone) {
      isGone = false;
      const known = new Set([...failures.keys(), ...backups]);
      backups.push(...(await discoverFlashModels(apiKey)).filter((model) => !known.has(model)));
    }
    if (i >= backups.length || timeLeft() <= 1500) break;
    const result = await ask(backups[i]);
    if (result.rawText) return { rawText: result.rawText, model: backups[i] };
    failures.set(backups[i], result);
    if (reasons.length === 0 && result.status !== 404) reasons.push(result);
    isGone = result.status === 404 && !cachedDiscoveredModels;
  }

  // If one is used up for today and another only busy, it is worth trying again soon
  const reason = reasons.find(({ quota }) => !quota?.daily) || reasons[0];
  throw Object.assign(new Error(errors.join(' | ') || 'Gemini API call failed'), {
    httpStatus: reason?.status || 404,
    dailyQuota: Boolean(reason?.quota?.daily),
    retryAfterSeconds: reason?.quota?.retryAfterSeconds || 0,
  });
}
