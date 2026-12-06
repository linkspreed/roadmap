// Robust fetch wrapper: timeouts, retries with exponential backoff + jitter,
// Retry-After / GitHub rate-limit headers, and typed errors for callers.

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const jitter = (ms) => ms + Math.floor(Math.random() * Math.min(1500, ms * 0.25 + 250));
const backoff = (attempt) => jitter(Math.min(30_000, 1000 * 2 ** attempt));

/** Longest wait we accept inside a single request before handing control back to the caller. */
const MAX_INLINE_WAIT_MS = 90_000;

export class RateLimitError extends Error {
  constructor(message, waitMs) {
    super(message);
    this.name = 'RateLimitError';
    this.waitMs = waitMs;
  }
}

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
  }
}

function retryAfterMs(res) {
  const v = res.headers.get('retry-after');
  if (v == null) return null;
  const n = Number(v);
  if (Number.isFinite(n)) return Math.max(0, n * 1000);
  const d = Date.parse(v);
  return Number.isFinite(d) ? Math.max(0, d - Date.now()) : null;
}

/** Detects Jira (429) and GitHub (403/429 primary + secondary) rate limiting. */
function rateLimit(res, body) {
  const s = res.status;
  if (s !== 429 && s !== 403) return { limited: false };
  const remaining = res.headers.get('x-ratelimit-remaining');
  const secondary = /secondary rate limit|abuse detection/i.test(body);
  if (s === 403 && remaining !== '0' && !secondary) return { limited: false }; // real permission error
  const ra = retryAfterMs(res);
  if (ra != null) return { limited: true, wait: ra };
  if (remaining === '0') {
    const reset = Number(res.headers.get('x-ratelimit-reset'));
    if (reset) return { limited: true, wait: Math.max(0, reset * 1000 - Date.now()) + 1000 };
  }
  return { limited: true, wait: secondary ? 60_000 : null };
}

/**
 * @param {object} opts
 * @param {string} opts.label        Log-safe description of the call (no secrets).
 * @param {boolean} opts.idempotent  If false, never retry after the request may have reached the server.
 * @param {boolean} opts.exposeBody  If false, error bodies are not included in messages (public logs).
 */
export async function request(url, init, { label, idempotent = true, exposeBody = true, retries = 6, timeoutMs = 45_000 } = {}) {
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    } catch (err) {
      if (idempotent && attempt < retries) {
        await sleep(backoff(attempt));
        continue;
      }
      throw new Error(`${label} -> network error (${err.name})`);
    }

    if (res.ok) {
      if (res.status === 204) return null;
      const text = await res.text();
      return text ? JSON.parse(text) : null;
    }

    const body = await res.text().catch(() => '');
    const rl = rateLimit(res, body);
    if (rl.limited) {
      // A rate-limited request was not processed, so retrying is safe even for POST.
      const wait = rl.wait ?? backoff(attempt);
      if (attempt >= retries || wait > MAX_INLINE_WAIT_MS) {
        throw new RateLimitError(`${label} -> rate limited (HTTP ${res.status})`, wait);
      }
      await sleep(jitter(wait));
      continue;
    }

    if (idempotent && (res.status >= 500 || res.status === 408) && attempt < retries) {
      await sleep(retryAfterMs(res) ?? backoff(attempt));
      continue;
    }

    const detail = exposeBody ? `: ${body.slice(0, 300)}` : '';
    throw new HttpError(res.status, `${label} -> HTTP ${res.status}${detail}`);
  }
}

/** Returns a function that spaces out calls by at least `minIntervalMs`. */
export function pacer(minIntervalMs) {
  let next = 0;
  return async () => {
    const now = Date.now();
    const wait = Math.max(0, next - now);
    next = Math.max(now, next) + minIntervalMs;
    if (wait) await sleep(wait);
  };
}

/** Runs `fn` over `items` with at most `limit` in parallel. */
export async function pool(items, limit, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
}
