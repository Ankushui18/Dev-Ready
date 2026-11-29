/**
 * Shared Production Runtime for DevReady Web Studio Serverless APIs
 *
 * Provides:
 * - 5A Durable Cloud Storage (Upstash Redis REST / Vercel KV REST) with timeouts,
 *   single transient retry, TTL policies, and bounded in-memory graceful fallback.
 * - 5B Security primitives: SHA-256 hashing, timing-safe comparison, rate limiting
 *   (Upstash atomic INCR+EXPIRE or in-memory fixed window), privacy-safe IP hashing.
 * - 5C Observability: structured single-line JSON logs with automatic secret redaction,
 *   request IDs, and lightweight operational usage metrics.
 */
import crypto from 'node:crypto';

export const TTL_POLICIES = {
  HANDOFF_DEFAULT_SEC: 7 * 24 * 60 * 60, // 7 days
  HANDOFF_MIN_SEC: 24 * 60 * 60, // 1 day
  HANDOFF_MAX_SEC: 30 * 24 * 60 * 60, // 30 days
  MCP_SEC: 7 * 24 * 60 * 60, // 7 days
  SYNC_SEC: 30 * 24 * 60 * 60, // 30 days
  METRICS_SEC: 30 * 24 * 60 * 60 // 30 days
};

const UPSTASH_TIMEOUT_MS = 4500;
const MAX_MEMORY_ENTRIES = 250;

const memoryKv = globalThis.__devreadyProdKv || new Map();
globalThis.__devreadyProdKv = memoryKv;

const memoryCounters = globalThis.__devreadyProdCounters || new Map();
globalThis.__devreadyProdCounters = memoryCounters;

const REDACTED_KEYS = new Set([
  'token',
  'revoketoken',
  'revokehash',
  'accesstoken',
  'access_token',
  'refreshtoken',
  'refresh_token',
  'secret',
  'client_secret',
  'authorization',
  'cookie',
  'ct',
  'iv',
  'key',
  'password'
]);

export function generateRequestId() {
  return `req_${crypto.randomBytes(6).toString('hex')}`;
}

export function hashSecret(val) {
  return crypto.createHash('sha256').update(String(val)).digest('hex');
}

export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
  } catch {
    return false;
  }
}

export function getClientIpHash(req) {
  const xff = req?.headers?.['x-forwarded-for'];
  const raw =
    (typeof xff === 'string' ? xff.split(',')[0].trim() : '') ||
    (typeof req?.headers?.['x-real-ip'] === 'string' ? req.headers['x-real-ip'].trim() : '') ||
    req?.socket?.remoteAddress ||
    'unknown';
  return crypto.createHash('sha256').update(`devready-ip:${raw}`).digest('hex').slice(0, 16);
}

function redactObject(input, depth = 0) {
  if (depth > 4 || input === null || input === undefined) return input;
  if (Array.isArray(input)) return input.slice(0, 20).map(v => redactObject(v, depth + 1));
  if (typeof input !== 'object') return input;
  const out = {};
  for (const [k, v] of Object.entries(input)) {
    if (REDACTED_KEYS.has(k.toLowerCase())) {
      out[k] = '[REDACTED]';
    } else {
      out[k] = redactObject(v, depth + 1);
    }
  }
  return out;
}

/** Emit structured single-line JSON log with automatic secret redaction */
export function logEvent(level, route, event, meta = {}) {
  const entry = {
    ts: new Date().toISOString(),
    level,
    service: 'devready-api',
    route,
    event,
    ...redactObject(meta)
  };
  if (process.env.DEVREADY_SILENT_LOGS !== '1') {
    const line = JSON.stringify(entry);
    if (level === 'error') {
      console.error(line);
    } else if (level === 'warn') {
      console.warn(line);
    } else {
      console.log(line);
    }
  }
  return entry;
}

export function getUpstashConfig() {
  const url = (process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '').trim();
  const token = (process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '').trim();
  if (url && token) {
    return { url: url.replace(/\/+$/, ''), token };
  }
  return null;
}

function pruneMemoryKv() {
  const now = Date.now();
  for (const [k, v] of memoryKv.entries()) {
    if (v.expiresAt <= now) memoryKv.delete(k);
  }
  while (memoryKv.size > MAX_MEMORY_ENTRIES) {
    const oldest = memoryKv.keys().next().value;
    if (oldest) memoryKv.delete(oldest);
    else break;
  }
}

async function upstashFetch(cfg, path, init = {}) {
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), UPSTASH_TIMEOUT_MS);
    try {
      const res = await fetch(`${cfg.url}${path}`, {
        ...init,
        headers: {
          Authorization: `Bearer ${cfg.token}`,
          ...(init.headers || {})
        },
        signal: controller.signal
      });
      clearTimeout(timer);
      if (res.status >= 500 && attempt === 0) {
        lastErr = new Error(`Upstash ${res.status}`);
        continue;
      }
      return res;
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
      if (attempt === 0) continue;
    }
  }
  throw lastErr || new Error('Upstash request failed');
}

/** Save JSON record under namespaced key with TTL and graceful fallback */
export async function kvSetJson(key, value, ttlSeconds, route = 'kv') {
  const serialized = JSON.stringify(value);
  const ttl = Math.max(1, Math.round(ttlSeconds));
  const cfg = getUpstashConfig();

  if (cfg) {
    try {
      const res = await upstashFetch(cfg, `/set/${encodeURIComponent(key)}?EX=${ttl}`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        body: serialized
      });
      if (res.ok) return { backend: 'upstash', degraded: false };
      logEvent('warn', route, 'storage_write_fallback', { status: res.status, keyPrefix: key.split(':').slice(0, 2).join(':') });
    } catch (err) {
      logEvent('warn', route, 'storage_write_error', { error: err instanceof Error ? err.message : 'unknown' });
    }
  }

  pruneMemoryKv();
  memoryKv.set(key, { data: serialized, expiresAt: Date.now() + ttl * 1000 });
  return { backend: 'memory', degraded: Boolean(cfg) };
}

/** Read JSON record under namespaced key with graceful fallback */
export async function kvGetJson(key, route = 'kv') {
  const cfg = getUpstashConfig();

  if (cfg) {
    try {
      const res = await upstashFetch(cfg, `/get/${encodeURIComponent(key)}`);
      if (res.ok) {
        const json = await res.json();
        if (json && typeof json.result === 'string') {
          return { value: JSON.parse(json.result), backend: 'upstash', degraded: false };
        }
        return { value: null, backend: 'upstash', degraded: false };
      }
      logEvent('warn', route, 'storage_read_fallback', { status: res.status });
    } catch (err) {
      logEvent('warn', route, 'storage_read_error', { error: err instanceof Error ? err.message : 'unknown' });
    }
  }

  pruneMemoryKv();
  const hit = memoryKv.get(key);
  if (!hit || hit.expiresAt <= Date.now()) {
    if (hit) memoryKv.delete(key);
    return { value: null, backend: 'memory', degraded: Boolean(cfg) };
  }
  return { value: JSON.parse(hit.data), backend: 'memory', degraded: Boolean(cfg) };
}

/** Delete record from Upstash (if enabled) and memory fallback */
export async function kvDelete(key, route = 'kv') {
  const cfg = getUpstashConfig();
  let deleted = false;
  if (cfg) {
    try {
      const res = await upstashFetch(cfg, `/del/${encodeURIComponent(key)}`, { method: 'POST' });
      deleted = res.ok;
    } catch (err) {
      logEvent('warn', route, 'storage_delete_error', { error: err instanceof Error ? err.message : 'unknown' });
    }
  }
  pruneMemoryKv();
  if (memoryKv.delete(key)) deleted = true;
  return deleted;
}

/** Ping storage backend and measure roundtrip latency */
export async function kvPing() {
  const cfg = getUpstashConfig();
  const t0 = Date.now();
  if (!cfg) {
    pruneMemoryKv();
    return {
      configured: false,
      backend: 'memory',
      ok: true,
      latencyMs: 0,
      memoryKeys: memoryKv.size
    };
  }
  try {
    const res = await upstashFetch(cfg, '/ping');
    const latencyMs = Date.now() - t0;
    if (!res.ok) {
      return { configured: true, backend: 'upstash', ok: false, latencyMs, error: `HTTP ${res.status}` };
    }
    return { configured: true, backend: 'upstash', ok: true, latencyMs };
  } catch (err) {
    return {
      configured: true,
      backend: 'upstash',
      ok: false,
      latencyMs: Date.now() - t0,
      error: err instanceof Error ? err.message : 'ping failed'
    };
  }
}

/** Fixed-window rate limiter using atomic Upstash INCR+EXPIRE or in-memory fallback */
export async function checkRateLimit(req, res, bucket, { limit = 60, windowSec = 60 } = {}) {
  const ipHash = getClientIpHash(req);
  const slot = Math.floor(Date.now() / (windowSec * 1000));
  const resetAtSec = (slot + 1) * windowSec;
  const retryAfterSec = Math.max(1, resetAtSec - Math.floor(Date.now() / 1000));
  const rlKey = `devready:rl:${bucket}:${ipHash}:${slot}`;

  let count = 1;
  const cfg = getUpstashConfig();
  if (cfg) {
    try {
      const incRes = await upstashFetch(cfg, `/incr/${encodeURIComponent(rlKey)}`, { method: 'POST' });
      if (incRes.ok) {
        const incJson = await incRes.json();
        count = Number(incJson?.result) || 1;
        if (count === 1) {
          // Best-effort TTL on first increment
          upstashFetch(cfg, `/expire/${encodeURIComponent(rlKey)}/${windowSec + 5}`, { method: 'POST' }).catch(() => {});
        }
      }
    } catch {
      // Fall back to in-memory counter on transient Redis issue
      count = incrementMemoryWindow(rlKey, windowSec);
    }
  } else {
    count = incrementMemoryWindow(rlKey, windowSec);
  }

  const remaining = Math.max(0, limit - count);
  res.setHeader('X-RateLimit-Limit', String(limit));
  res.setHeader('X-RateLimit-Remaining', String(remaining));
  res.setHeader('X-RateLimit-Reset', String(resetAtSec));

  if (count > limit) {
    res.setHeader('Retry-After', String(retryAfterSec));
    recordMetric('rate_limited', 1).catch(() => {});
    return { allowed: false, count, limit, remaining: 0, retryAfterSec };
  }
  return { allowed: true, count, limit, remaining, retryAfterSec };
}

function incrementMemoryWindow(key, windowSec) {
  const now = Date.now();
  const prev = memoryCounters.get(key);
  if (!prev || prev.expiresAt <= now) {
    // Prune stale buckets
    if (memoryCounters.size > 400) {
      for (const [k, v] of memoryCounters.entries()) {
        if (v.expiresAt <= now) memoryCounters.delete(k);
      }
    }
    memoryCounters.set(key, { count: 1, expiresAt: now + (windowSec + 5) * 1000 });
    return 1;
  }
  prev.count += 1;
  return prev.count;
}

const METRIC_NAMES = [
  'handoffs_created',
  'handoffs_viewed',
  'handoffs_revoked',
  'mcp_published',
  'mcp_rpc_calls',
  'mcp_rotated',
  'mcp_revoked',
  'sync_updates',
  'oauth_logins',
  'rate_limited',
  'errors'
];

/** Increment operational counter (Upstash + local mirror) */
export async function recordMetric(name, delta = 1) {
  if (!METRIC_NAMES.includes(name)) return;
  const memKey = `metric:${name}`;
  const cur = memoryCounters.get(memKey);
  memoryCounters.set(memKey, {
    count: (cur?.count || 0) + delta,
    expiresAt: Date.now() + TTL_POLICIES.METRICS_SEC * 1000
  });

  const cfg = getUpstashConfig();
  if (cfg) {
    try {
      await upstashFetch(cfg, `/incrby/${encodeURIComponent(`devready:metric:${name}`)}/${delta}`, {
        method: 'POST'
      });
    } catch {
      // Metrics are strictly non-fatal
    }
  }
}

/** Read aggregate usage metrics */
export async function readMetrics() {
  const cfg = getUpstashConfig();
  const metrics = {};

  if (cfg) {
    await Promise.all(
      METRIC_NAMES.map(async name => {
        try {
          const res = await upstashFetch(cfg, `/get/${encodeURIComponent(`devready:metric:${name}`)}`);
          if (res.ok) {
            const j = await res.json();
            metrics[name] = Number(j?.result) || 0;
            return;
          }
        } catch {
          // fallback below
        }
        metrics[name] = memoryCounters.get(`metric:${name}`)?.count || 0;
      })
    );
    return metrics;
  }

  for (const name of METRIC_NAMES) {
    metrics[name] = memoryCounters.get(`metric:${name}`)?.count || 0;
  }
  return metrics;
}

/** Reset in-memory rate limits / KV (used exclusively by automated regression tests) */
export function __resetRuntimeForTests() {
  memoryKv.clear();
  memoryCounters.clear();
}

export function applyCommonHeaders(res, { methods = 'GET, POST, OPTIONS', allowHeaders = 'Content-Type', requestId }) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', methods);
  res.setHeader('Access-Control-Allow-Headers', allowHeaders);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (requestId) res.setHeader('X-Request-Id', requestId);
}
