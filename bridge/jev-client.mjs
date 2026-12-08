/**
 * Minimal TypeSafe AI (Jev / System One) HTTP client for the local bridge.
 *
 * Direct vendor API only. No gateway support: a different gateway has different paths, model ids and
 * error envelopes, so only the base URL is configurable (JEV_BASE_URL).
 *
 * Rules:
 *  - never throws (returns { ok:false, reason });
 *  - at most 2 HTTP calls per decide() (chunking included, retry included);
 *  - never logs or echoes the API key or the Authorization header;
 *  - never sends anything except the explicitly whitelisted `state` object and the questions.
 */

export const JEV_DEFAULT_BASE_URL = 'https://api.typesafe.ai/v1/systemone';
export const JEV_DEFAULT_MODEL = 'jev-latest';
export const JEV_DEFAULT_TIMEOUT_MS = 4000;
export const JEV_MAX_CALLS_PER_DECIDE = 2;

function normaliseEndpoint(baseUrl) {
  const trimmed = String(baseUrl || JEV_DEFAULT_BASE_URL).replace(/\/+$/, '');
  if (/\/v1\/systemone$/.test(trimmed)) {
    return { decide: trimmed, models: trimmed.replace(/\/systemone$/, '/models') };
  }
  return { decide: `${trimmed}/v1/systemone`, models: `${trimmed}/v1/models` };
}

function errorMessage(body) {
  if (!body || typeof body !== 'object') return '';
  const detail = body.detail;
  if (typeof detail === 'string') return detail.slice(0, 200);
  if (Array.isArray(detail)) {
    return detail.map((d) => String(d?.msg || d?.type || '')).filter(Boolean).join('; ').slice(0, 200);
  }
  if (detail && typeof detail === 'object') return String(detail.message || detail.error || '').slice(0, 200);
  if (typeof body.error === 'string') return body.error.slice(0, 200);
  if (body.error && typeof body.error === 'object') return String(body.error.message || '').slice(0, 200);
  if (typeof body.message === 'string') return body.message.slice(0, 200);
  return '';
}

function chunkQuestions(questions, size) {
  const entries = Object.entries(questions || {});
  const chunks = [];
  const limit = Math.max(1, Number(size) || 25);
  for (let i = 0; i < entries.length; i += limit) {
    chunks.push(Object.fromEntries(entries.slice(i, i + limit)));
  }
  return chunks;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createJevClient({
  apiKey = '',
  model = JEV_DEFAULT_MODEL,
  baseUrl = JEV_DEFAULT_BASE_URL,
  fetchImpl = fetch,
  timeoutMs = JEV_DEFAULT_TIMEOUT_MS,
  maxQuestionsPerCall = 25,
  maxCallsPerDecide = JEV_MAX_CALLS_PER_DECIDE,
  logger = console
} = {}) {
  const key = String(apiKey || '').trim();
  const endpoints = normaliseEndpoint(baseUrl);
  const chosenModel = String(model || JEV_DEFAULT_MODEL);

  function logFailure(reason) {
    // Reason/status only: never the key, the Authorization header or the request body.
    try {
      logger?.warn?.(`[jev] decision unavailable: ${reason}`);
    } catch {
      // logging must never break the bridge
    }
  }

  async function request(url, { method = 'GET', body = null, signal } = {}) {
    return fetchImpl(url, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal
    });
  }

  /** One HTTP attempt with its own timeout. Returns { ok, status, data, reason, retryAfterSec }. */
  async function attempt(url, { method = 'GET', payload = null } = {}) {
    const controller = new AbortController();
    const ms = Math.max(250, Number(timeoutMs) || JEV_DEFAULT_TIMEOUT_MS);
    let timer = null;
    // Race the request against an explicit timer as well: a fetch implementation that ignores the
    // AbortSignal must still not hang the bridge arm forever.
    const timedOut = new Promise((_resolve, reject) => {
      timer = setTimeout(() => {
        try { controller.abort(); } catch { /* ignore */ }
        const err = new Error('Jev request timed out');
        err.name = 'AbortError';
        reject(err);
      }, ms);
    });
    timedOut.catch(() => {});
    try {
      const response = await Promise.race([
        request(url, { method, body: payload, signal: controller.signal }),
        timedOut
      ]);
      const status = Number(response?.status) || 0;
      const retryAfterSec = Number(response?.headers?.get?.('retry-after')) || 0;
      let data = null;
      try {
        data = await Promise.race([response.json(), timedOut]);
      } catch {
        data = null;
      }
      if (status < 200 || status >= 300) {
        return {
          ok: false,
          status,
          reason: status === 429 ? 'rate-limited' : `http-${status}`,
          message: errorMessage(data),
          retryAfterSec
        };
      }
      if (data == null) return { ok: false, status, reason: 'invalid-json' };
      return { ok: true, status, data };
    } catch (err) {
      const aborted = err?.name === 'AbortError' || controller.signal.aborted;
      return { ok: false, status: 0, reason: aborted ? 'timeout' : 'unreachable' };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Ask one batched decision question set. Never throws.
   * @returns {Promise<{ok:boolean, answers?:object, model?:string, calls:number, reason?:string}>}
   */
  async function decide({ state = {}, questions = {} } = {}) {
    if (!key) return { ok: false, reason: 'no-key', calls: 0 };
    const chunks = chunkQuestions(questions, maxQuestionsPerCall);
    if (chunks.length === 0) return { ok: false, reason: 'no-questions', calls: 0 };

    let calls = 0;
    let returnedModel = null;
    const answers = {};
    const callBudget = Math.max(1, Math.min(2, Number(maxCallsPerDecide) || JEV_MAX_CALLS_PER_DECIDE));

    for (const chunk of chunks) {
      if (calls >= callBudget) break;
      let result = null;
      while (calls < callBudget) {
        calls += 1;
        result = await attempt(endpoints.decide, {
          method: 'POST',
          payload: { model: chosenModel, state, questions: chunk }
        });
        if (result.ok) break;
        // 429: honour Retry-After once, but only while a call remains in the per-arm budget.
        if (result.reason === 'rate-limited' && calls < callBudget) {
          const waitMs = Math.max(0, Math.min(1500, (Number(result.retryAfterSec) || 0) * 1000));
          if (waitMs > 0) await sleep(waitMs);
          continue;
        }
        break;
      }
      if (!result?.ok) {
        const reason = result?.reason || 'unreachable';
        logFailure(reason);
        return { ok: false, reason, calls };
      }
      const payload = result.data;
      if (!payload || typeof payload !== 'object' || !payload.answers || typeof payload.answers !== 'object') {
        logFailure('invalid-answers');
        return { ok: false, reason: 'invalid-answers', calls };
      }
      Object.assign(answers, payload.answers);
      if (typeof payload.model === 'string' && payload.model) returnedModel = payload.model;
    }

    return { ok: true, answers, model: returnedModel || chosenModel, calls };
  }

  /** Cheapest key check: GET /v1/models. Sends no flight data to the model. Never throws. */
  async function testJevKey() {
    if (!key) return { ok: false, reason: 'no-key', models: [] };
    const result = await attempt(endpoints.models, { method: 'GET' });
    if (!result.ok) {
      logFailure(result.reason);
      return { ok: false, reason: result.reason, models: [] };
    }
    const list = Array.isArray(result.data?.data)
      ? result.data.data
      : (Array.isArray(result.data?.models) ? result.data.models : []);
    const models = list
      .map((m) => (typeof m === 'string' ? m : m?.id || m?.name || ''))
      .filter(Boolean);
    return { ok: true, models };
  }

  return {
    decide,
    testJevKey,
    model: chosenModel,
    baseUrl: endpoints
  };
}
