/**
 * Shared Serverless Runtime for DevReady Web Studio APIs
 *
 * Milestone 5 + Security & Bot-Defense Hardening:
 * - 5A Durable Storage: one store interface over Upstash Redis REST, Supabase/PostgREST (see
 *        web/supabase/schema.sql) or a bounded in-memory map, with timeouts, one retry on 5xx and
 *        graceful degradation. Callers learn which one answered via { backend, durable }.
 * - 5B Security & Bot Defense:
 *     - Anti-spoof IP extraction (trusted edge headers before rightmost XFF)
 *     - Dual-window burst + sustained rate limiting (429 + Retry-After / X-RateLimit-*)
 *     - Automated exploit-scanner UA blocking & cross-origin CSRF/Origin enforcement
 *     - Route-scoped CORS (strict app origins vs plugin sandbox vs public MCP)
 *     - SHA-256 token hashing + constant-time comparison
 * - 5C Observability: Structured JSON logs with secret redaction, X-Request-Id & metrics
 */
import crypto from 'node:crypto';

/**
 * Store deadlines. Both durable paths were already bounded — a hung PostgREST or Upstash call would otherwise pin
 * a Lambda until the platform kills it — but the numbers were module constants, so the guarantee could not be
 * exercised without waiting six seconds per test case, and an untestable bound is a claim rather than a property.
 * Overridable via `DEVREADY_STORE_TIMEOUT_MS`, read per call instead of once at import so a test can shorten it
 * after the module loads. Clamped to 100ms–30s: a typo of `5` would turn every store read into a failure, which
 * looks to an operator exactly like an outage.
 */
const UPSTASH_TIMEOUT_MS = 4500;
const SUPABASE_TIMEOUT_MS = 6000;

function storeTimeoutMs(fallback) {
  const n = Number(process.env.DEVREADY_STORE_TIMEOUT_MS);
  return Number.isFinite(n) && n >= 100 && n <= 30000 ? n : fallback;
}
const MAX_MEMORY_ENTRIES = 120;

const memoryKv = new Map(); // key -> { value: string, expiresAt: number }
const memoryCounters = new Map(); // key -> { count: number, expiresAt: number }

export const TTL_POLICIES = {
  HANDOFF_DEFAULT_SEC: 7 * 24 * 60 * 60, // 7 days
  HANDOFF_MIN_SEC: 24 * 60 * 60,         // 1 day
  HANDOFF_MAX_SEC: 30 * 24 * 60 * 60,    // 30 days
  MCP_SEC: 7 * 24 * 60 * 60,             // 7 days
  MCP_DEFAULT_SEC: 7 * 24 * 60 * 60,     // 7 days alias
  SYNC_SEC: 30 * 24 * 60 * 60,           // 30 days
  SYNC_DEFAULT_SEC: 30 * 24 * 60 * 60,   // 30 days alias
  METRICS_SEC: 90 * 24 * 60 * 60         // 90 days
};

const REDACTED_KEYS = new Set([
  'token',
  'accesstoken',
  'access_token',
  'refreshtoken',
  'refresh_token',
  'revoketoken',
  'revokehash',
  'secret',
  'client_secret',
  'authorization',
  'cookie',
  'set-cookie',
  'password',
  'apikey',
  'api_key',
  'x-figma-token',
  'service_role_key',
  'supabase_service_role_key',
  'supabase_key',
  'anon_key'
]);

const SCANNER_UA_RE =
  /\b(sqlmap|nikto|nmap|masscan|zgrab|dirbuster|gobuster|ffuf|acunetix|nessus|openvas|wpscan|nuclei|havij|netsparker|appscan|burpsuite|hydra|metasploit)\b/i;

export function generateRequestId() {
  return `req_${crypto.randomBytes(6).toString('hex')}`;
}

export function sha256Hex(val) {
  return crypto.createHash('sha256').update(String(val)).digest('hex');
}

export const hashSecret = sha256Hex;

export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
  } catch {
    return false;
  }
}

/**
 * Anti-spoof client IP extraction:
 * Prefers platform-managed edge headers (Vercel / Cloudflare / Nginx x-real-ip)
 * that clients cannot forge. Falls back to the rightmost entry of x-forwarded-for
 * (appended by the edge proxy) rather than the spoofable leftmost value.
 */
export function getClientIpHash(req) {
  const headers = req?.headers || {};
  const vercelIp = typeof headers['x-vercel-forwarded-for'] === 'string'
    ? headers['x-vercel-forwarded-for'].split(',').pop().trim()
    : '';
  const cfIp = typeof headers['cf-connecting-ip'] === 'string'
    ? headers['cf-connecting-ip'].trim()
    : '';
  const realIp = typeof headers['x-real-ip'] === 'string'
    ? headers['x-real-ip'].trim()
    : '';
  const xff = typeof headers['x-forwarded-for'] === 'string'
    ? headers['x-forwarded-for'].split(',').map(s => s.trim()).filter(Boolean)
    : [];
  const xffIp = xff.length > 0 ? xff[xff.length - 1] : '';

  const raw = vercelIp || cfIp || realIp || xffIp || req?.socket?.remoteAddress || 'unknown';
  // SHA-256 of a literal string is a lookup table: an IPv4 address space is 4.3 billion values, and a pepper
  // that ships in public source is not a secret. With DEVREADY_IP_SALT set this becomes an HMAC, so reversing
  // the stored viewer key needs the deployment's secret rather than a laptop and an afternoon. Without it the
  // hash is still stable (the feature works) and PRIVACY.md's wording is what has to stay honest.
  const pepper = process.env.DEVREADY_IP_SALT;
  return pepper
    ? crypto.createHmac('sha256', pepper).update(String(raw)).digest('hex').slice(0, 16)
    : crypto.createHash('sha256').update(`devready-ip:${raw}`).digest('hex').slice(0, 16);
}

/**
 * Determine whether an Origin header belongs to a trusted DevReady deployment or local dev host.
 *
 * `patternHosts` is the difference between "this origin may read" and "this origin may write". The two patterns
 * below match hosts that are **not ours to control**: any Vercel account can create a project named
 * `devready-studio-anything`, and any e2b user has a host under `.e2b.app`. They exist so a developer's preview
 * deployment or agent sandbox can talk to the API without editing env vars, which is fine for GETs and for the
 * CORS echo, and is not fine as an answer to "did this cross-site write come from us?".
 *
 * State-changing requests therefore pass `patternHosts: false`, leaving only three ways in: the request is
 * same-origin, it is the exact production host, or an operator listed it in `DEVREADY_ALLOWED_ORIGINS`.
 */
export function isTrustedOrigin(origin, req, { patternHosts = true } = {}) {
  if (!origin || typeof origin !== 'string') return false;
  let parsed;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
  const host = parsed.hostname.toLowerCase();

  // Match the current request's own host
  const reqHostRaw = String(req?.headers?.['x-forwarded-host'] || req?.headers?.host || '').split(':')[0].toLowerCase();
  if (reqHostRaw && host === reqHostRaw) return true;

  // The production host is trusted for reads and writes alike.
  if (host === 'devready-studio.vercel.app') return true;

  // Optional custom domain allowlist via env — also the escape hatch for a preview deployment that must write.
  const extra = (process.env.DEVREADY_ALLOWED_ORIGINS || '')
    .split(',')
    .map(s => s.trim().toLowerCase())
    .filter(Boolean);
  if (extra.includes(origin.toLowerCase()) || extra.includes(host)) return true;

  // Below here: conveniences that match hosts anyone can register, so they never authorise a write.
  if (!patternHosts) return false;
  if (/^devready-studio-[a-z0-9-]+\.vercel\.app$/.test(host)) return true;
  if (host === 'localhost' || host === '127.0.0.1') return true;
  if (/^[a-z0-9-]+\.e2b\.app$/.test(host)) return true;

  return false;
}

/**
 * Automated Bot, Scanner & Cross-Site Write Defense
 * Returns { ok: true } or { ok: false, status, error, reason }.
 */
export function checkBotGuard(req, { requireTrustedOrigin = false, requireJsonOnWrite = false } = {}) {
  const headers = req?.headers || {};
  const ua = typeof headers['user-agent'] === 'string' ? headers['user-agent'] : '';

  // 1. Block known automated vulnerability scanners & exploit tools
  if (ua && SCANNER_UA_RE.test(ua)) {
    return { ok: false, status: 403, error: 'Automated scanner requests are blocked.', reason: 'scanner_ua' };
  }

  // 2. Enforce JSON content type on state-changing POST requests when requested
  if (requireJsonOnWrite && req.method === 'POST') {
    const ct = typeof headers['content-type'] === 'string' ? headers['content-type'].toLowerCase() : '';
    if (ct && !ct.includes('application/json') && !ct.includes('text/plain')) {
      return { ok: false, status: 415, error: 'Unsupported Content-Type (expected application/json).', reason: 'bad_content_type' };
    }
  }

  // 3. Block cross-site browser POSTs from untrusted websites on sensitive routes
  if (requireTrustedOrigin && (req.method === 'POST' || req.method === 'DELETE')) {
    const origin = typeof headers.origin === 'string' ? headers.origin.trim() : '';
    const secFetchSite = typeof headers['sec-fetch-site'] === 'string' ? headers['sec-fetch-site'].toLowerCase() : '';

    // Writes only accept an origin this deployment actually controls (see isTrustedOrigin).
    if (origin && !isTrustedOrigin(origin, req, { patternHosts: false })) {
      return { ok: false, status: 403, error: 'Cross-origin request blocked.', reason: 'untrusted_origin' };
    }
    if (secFetchSite === 'cross-site' && !isTrustedOrigin(origin, req, { patternHosts: false })) {
      return { ok: false, status: 403, error: 'Cross-site write request blocked.', reason: 'cross_site_fetch' };
    }
  }

  return { ok: true };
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

/**
 * Supabase / PostgREST storage — the second durable backend.
 *
 * `web/supabase/schema.sql` creates one table and one function; everything the API needs (JSON records
 * with a logical expiry, and an atomic increment for rate-limit windows and metrics) lives there, so no
 * client library, no migration tool and no extra runtime dependency are involved — just fetch().
 *
 * A row that cannot be reached, a missing table or a blocked RLS policy must never take a handoff down:
 * every failure logs and falls back to the bounded in-memory store, exactly like an Upstash outage does.
 */
export function getSupabaseConfig() {
  const raw = (process.env.SUPABASE_URL || process.env.SUPABASE_PROJECT_URL || '').trim();
  const key = (
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    ''
  ).trim();
  if (!raw || !key) return null;
  let parsed;
  try {
    parsed = new URL(raw.replace(/\/+$/, ''));
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  const path = parsed.pathname.replace(/\/+$/, '');
  const rest = /\/rest\/v1$/.test(path) ? `${parsed.origin}${path}` : `${parsed.origin}${path}/rest/v1`;
  const rpcPrefix = (process.env.SUPABASE_KV_RPC || '').trim() || 'devready_incr';
  const base = rpcPrefix.replace(/_incr$/, '');
  return {
    url: rest,
    key,
    table: (process.env.SUPABASE_KV_TABLE || '').trim() || 'devready_kv',
    rpc: rpcPrefix,
    // The three write paths PostgREST is asked to run; named off one prefix so a custom schema only
    // needs SUPABASE_KV_RPC, and each can still be overridden on its own.
    casRpc: (process.env.SUPABASE_CAS_RPC || '').trim() || `${base}_cas`,
    revRpc: (process.env.SUPABASE_REV_RPC || '').trim() || `${base}_rev`
  };
}

/**
 * Which store the API writes to. Upstash wins when both are configured — it has native TTL and a cheaper
 * INCR — then Supabase (queryable, backed up, and free at this scale), then the bounded in-memory map.
 * `DEVREADY_STORE=upstash|supabase|memory` pins one, which is what the tests and any migration use.
 */
export function getStoreConfig() {
  const forced = (process.env.DEVREADY_STORE || '').trim().toLowerCase();
  if (forced !== 'supabase' && forced !== 'memory') {
    const upstash = getUpstashConfig();
    if (upstash) return { kind: 'upstash', upstash };
  }
  if (forced !== 'upstash' && forced !== 'memory') {
    const supabase = getSupabaseConfig();
    if (supabase) return { kind: 'supabase', supabase };
  }
  return { kind: 'memory' };
}

/**
 * Compare-and-set on a revision, for anything more than one person writes at a time — today the shared
 * team workspace. Postgres answers in one statement (`devready_cas` in web/supabase/schema.sql), because
 * two clients that both read rev 7 and then both write would each "win", and one person's work would
 * vanish with nothing to show for it. Backends without an atomic compare (Redis, memory) fall back to
 * read-check-write: the check is honest, the race window is not closed, so `atomic: false` is reported and
 * callers must treat a conflict as "retry from the server copy" rather than a corruption guarantee.
 */
export async function kvGetWithRev(key, route = '/api') {
  const store = getStoreConfig();
  const envelope = await kvGetJson(key, route);
  const value = envelope.value;
  const rev = value && typeof value === 'object' && Number.isFinite(Number(value.rev)) ? Number(value.rev) : 0;
  const payload = value && typeof value === 'object' && 'value' in value ? value.value : null;
  return { rev, value: rev > 0 ? payload : null, backend: envelope.backend, durable: envelope.durable, degraded: envelope.degraded };
}

export async function kvCas(key, expectRev, value, ttlSec, route = '/api') {
  const store = getStoreConfig();

  if (store.kind === 'supabase') {
    try {
      const res = await supabaseFetch(
        store.supabase,
        `/rpc/${encodeURIComponent(store.supabase.casRpc)}`,
        {
          method: 'POST',
          headers: supabaseHeaders({ Prefer: 'return=representation' }),
          body: JSON.stringify({
            p_key: key,
            p_expect_rev: Math.max(0, Math.floor(expectRev)),
            p_value: value,
            p_ttl: Math.max(60, Math.floor(ttlSec))
          })
        }
      );
      if (!res.ok) throw new Error(await supabaseErrorText(res));
      const rows = await res.json();
      const rev = readRpcCount(rows);
      if (typeof rev === 'number') {
        return { ok: true, rev, atomic: true, backend: 'supabase', durable: true, degraded: false };
      }
      // No row back means the revision moved under us. Say what it moved to, so the client can merge.
      const current = await supabaseFetch(
        store.supabase,
        `/rpc/${encodeURIComponent(store.supabase.revRpc)}`,
        { method: 'POST', headers: supabaseHeaders(), body: JSON.stringify({ p_key: key }) }
      ).catch(() => null);
      let conflictRev = null;
      if (current && current.ok) {
        try {
          conflictRev = readRpcCount(await current.json());
        } catch {
          conflictRev = null;
        }
      }
      return { ok: false, conflictRev, atomic: true, backend: 'supabase', durable: true, degraded: false };
    } catch (err) {
      logEvent('warn', route, 'storage_cas_unavailable', {
        backend: 'supabase',
        reason: err instanceof Error ? err.message : 'unknown'
      });
      return { ok: false, error: 'store-unavailable', atomic: false, backend: 'supabase', durable: false, degraded: true };
    }
  }

  // Read-check-write, for Redis / memory / tests. Same contract, weaker guarantee — see the note above.
  const before = await kvGetJson(key, route);
  const envelope = before.value;
  const currentRev = envelope && typeof envelope === 'object' && Number.isFinite(Number(envelope.rev)) ? Number(envelope.rev) : 0;
  if (currentRev !== Math.max(0, Math.floor(expectRev))) {
    return { ok: false, conflictRev: currentRev, atomic: false, backend: before.backend, durable: before.durable, degraded: before.degraded };
  }
  const nextRev = currentRev + 1;
  const written = await kvSetJson(key, { rev: nextRev, value }, ttlSec, route);
  return {
    ok: true,
    rev: nextRev,
    atomic: false,
    backend: written.backend,
    durable: written.durable,
    degraded: written.degraded
  };
}


/**
 * Delete rows that are past their own expiry. Only Postgres needs it — Redis keys carry a native TTL and
 * the memory map prunes itself — but on a free Supabase tier nothing else sweeps the table, so this runs
 * from the daily /api/keepalive cron (which also counts as activity and keeps the project unpaused).
 */
export async function kvSweepExpired(route = '/api') {
  const store = getStoreConfig();
  if (store.kind === 'supabase') {
    const cfg = store.supabase;
    try {
      const res = await supabaseFetch(cfg, `/${cfg.table}?expires_at=lt.${encodeURIComponent(new Date().toISOString())}`, {
        method: 'DELETE',
        headers: supabaseHeaders({ Prefer: 'return=representation' })
      });
      if (!res.ok) throw new Error(await supabaseErrorText(res));
      let rows = [];
      try {
        rows = await res.json();
      } catch {
        rows = [];
      }
      return { backend: 'supabase', swept: Array.isArray(rows) ? rows.length : 0 };
    } catch (err) {
      logEvent('warn', route, 'storage_sweep_failed', { reason: err instanceof Error ? err.message : 'unknown' });
      return { backend: 'supabase', swept: 0, error: err instanceof Error ? err.message : 'sweep failed' };
    }
  }
  if (store.kind === 'memory') {
    const before = memoryKv.size;
    pruneMemoryKv();
    return { backend: 'memory', swept: before - memoryKv.size };
  }
  // Redis expires rows on its own; a sweep would be a full keyspace scan for nothing.
  return { backend: 'upstash', swept: 0, skipped: 'native-ttl' };
}

/** Which backends survive a cold start. Callers offer short links only on these. */
const DURABLE_BACKENDS = new Set(['upstash', 'supabase']);
export function isDurableBackend(backend) {
  return DURABLE_BACKENDS.has(String(backend || ''));
}

async function supabaseFetch(cfg, path, init = {}) {
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), storeTimeoutMs(SUPABASE_TIMEOUT_MS));
    try {
      const res = await fetch(`${cfg.url}${path}`, {
        ...init,
        headers: {
          apikey: cfg.key,
          Authorization: `Bearer ${cfg.key}`,
          Accept: 'application/json',
          ...(init.headers || {})
        },
        signal: controller.signal
      });
      clearTimeout(timer);
      if (res.status >= 500 && attempt === 0) {
        lastErr = new Error(`Supabase HTTP ${res.status}`);
        continue;
      }
      return res;
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
    }
  }
  throw lastErr || new Error('Supabase request failed');
}

/** PostgREST wants JSON in both directions, always. */
function supabaseHeaders(extra = {}) {
  return { 'Content-Type': 'application/json', ...extra };
}

/** A PostgREST error body explains a misconfigured table far better than a status code does. */
async function supabaseErrorText(res) {
  try {
    const text = typeof res.text === 'function' ? await res.text() : '';
    const parsed = text ? JSON.parse(text) : null;
    const message = parsed?.message || parsed?.error || text;
    return `HTTP ${res.status}${message ? `: ${String(message).slice(0, 180)}` : ''}`;
  } catch {
    return `HTTP ${res.status}`;
  }
}

function isRowExpired(row) {
  if (!row || typeof row !== 'object') return false;
  const raw = row.expires_at ?? row.expiresAt;
  if (!raw) return false;
  const at = Date.parse(String(raw));
  return Number.isFinite(at) && at <= Date.now();
}

/** PostgREST wraps a scalar-returning RPC in a row; accept the shapes it actually produces. */
function readRpcCount(json) {
  const first = Array.isArray(json) ? json[0] : json;
  if (typeof first === 'number') return Number.isFinite(first) ? first : null;
  if (typeof first === 'string') return Number.isFinite(Number(first)) ? Number(first) : null;
  if (first && typeof first === 'object') {
    for (const value of Object.values(first)) {
      const n = Number(value);
      if (Number.isFinite(n)) return n;
    }
  }
  return null;
}

async function supabaseIncr(cfg, key, ttlSec, delta) {
  const res = await supabaseFetch(cfg, `/rpc/${encodeURIComponent(cfg.rpc)}`, {
    method: 'POST',
    headers: supabaseHeaders({ Prefer: 'return=representation' }),
    body: JSON.stringify({ p_key: key, p_ttl: Math.max(1, Math.floor(ttlSec)), p_delta: delta })
  });
  if (!res.ok) throw new Error(await supabaseErrorText(res));
  const count = readRpcCount(await res.json());
  if (count === null) throw new Error('Supabase RPC returned no counter');
  return count;
}

/**
 * A durable, single-key counter — the primitive for any decision of the form "is this the Nth time?".
 *
 * It exists because the read-then-write alternative is not a counter but a suggestion: two requests that both
 * read 2 of a 3-view link both pass the gate, and the link outlives its own limit. The rate limiter met this
 * first and solved it the same way (`evalWindowLimit`), so this is that shape, exported: Postgres increments in
 * one statement (`devready_incr`, atomic across instances), Upstash answers with a single `INCR`, and with no
 * durable store configured the count is per instance — reported as `durable: false` rather than called atomic.
 * `degraded` keeps the meaning the limiter gave it: a durable store *was* configured and did not answer, so the
 * number came from this process's memory.
 *
 * Returns the count *after* the increment, because that is what a caller compares against a limit. A stored
 * record must never be that comparison: it is the thing that moves under a concurrent reader.
 */
export async function kvIncrCounter(key, ttlSec, { delta = 1, route = '/api' } = {}) {
  const step = Math.max(1, Math.floor(Number(delta) || 1));
  const store = getStoreConfig();

  if (store.kind === 'supabase') {
    try {
      const count = await supabaseIncr(store.supabase, key, ttlSec, step);
      return { count, backend: 'supabase', durable: true, degraded: false };
    } catch (err) {
      logEvent('warn', route, 'counter_fallback', {
        backend: 'supabase',
        reason: err instanceof Error ? err.message : 'unknown'
      });
      return { count: incrementMemoryWindow(key, ttlSec, step), backend: 'memory', durable: false, degraded: true };
    }
  }

  if (store.kind === 'upstash') {
    try {
      const res = await upstashFetch(store.upstash, `/incr/${encodeURIComponent(key)}/${step}`, { method: 'POST' });
      if (!res.ok) throw new Error(`Upstash INCR ${res.status}`);
      const j = await res.json();
      const count = Number(j?.result);
      if (!Number.isFinite(count) || count < 1) throw new Error('Upstash INCR returned no count');
      if (count === step) {
        // Only the first bump sets the expiry, so the counter's life starts with the first view of the link.
        upstashFetch(store.upstash, `/expire/${encodeURIComponent(key)}/${Math.max(60, Math.floor(ttlSec))}`, { method: 'POST' })
          .catch(() => {});
      }
      return { count, backend: 'upstash', durable: true, degraded: false };
    } catch (err) {
      logEvent('warn', route, 'counter_fallback', {
        backend: 'upstash',
        reason: err instanceof Error ? err.message : 'unknown'
      });
      return { count: incrementMemoryWindow(key, ttlSec, step), backend: 'memory', durable: false, degraded: true };
    }
  }

  // No durable store configured. As the rate limiter's note says: this is the deployment's chosen mode, not an
  // outage, so `degraded` stays false and only `durable` says what the number is worth.
  return { count: incrementMemoryWindow(key, ttlSec, step), backend: 'memory', durable: false, degraded: false };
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
    const timer = setTimeout(() => controller.abort(), storeTimeoutMs(UPSTASH_TIMEOUT_MS));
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
        lastErr = new Error(`Upstash HTTP ${res.status}`);
        continue;
      }
      return res;
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
    }
  }
  throw lastErr || new Error('Upstash request failed');
}

/** PostgREST hands back a jsonb column parsed, a text column as a string. Accept both. */
function supabaseRowValue(row) {
  const raw = row ? row.value : undefined;
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }
  return raw === undefined ? null : raw;
}

export async function kvSetJson(key, value, ttlSec, route = '/api') {
  const serialized = JSON.stringify(value);
  const store = getStoreConfig();
  const ttl = Math.max(60, Math.floor(ttlSec));

  if (store.kind === 'upstash') {
    try {
      const res = await upstashFetch(store.upstash, `/set/${encodeURIComponent(key)}?EX=${ttl}`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: serialized
      });
      if (res.ok) {
        return { backend: 'upstash', durable: true, degraded: false };
      }
      throw new Error(`Upstash SET returned ${res.status}`);
    } catch (err) {
      logEvent('warn', route, 'storage_fallback_write', {
        backend: 'upstash',
        reason: err instanceof Error ? err.message : 'unknown'
      });
    }
  } else if (store.kind === 'supabase') {
    const cfg = store.supabase;
    try {
      const res = await supabaseFetch(cfg, `/${cfg.table}?on_conflict=key`, {
        method: 'POST',
        headers: supabaseHeaders({ Prefer: 'resolution=merge-duplicates,return=minimal' }),
        body: JSON.stringify([{ key, value, expires_at: new Date(Date.now() + ttl * 1000).toISOString() }])
      });
      if (!res.ok) throw new Error(await supabaseErrorText(res));
      return { backend: 'supabase', durable: true, degraded: false };
    } catch (err) {
      logEvent('warn', route, 'storage_fallback_write', {
        backend: 'supabase',
        reason: err instanceof Error ? err.message : 'unknown'
      });
    }
  }

  pruneMemoryKv();
  memoryKv.set(key, { value: serialized, expiresAt: Date.now() + ttlSec * 1000 });
  return { backend: 'memory', durable: false, degraded: store.kind !== 'memory' };
}

export async function kvGetJson(key, route = '/api') {
  const store = getStoreConfig();

  if (store.kind === 'upstash') {
    try {
      const res = await upstashFetch(store.upstash, `/get/${encodeURIComponent(key)}`);
      if (res.ok) {
        const j = await res.json();
        if (typeof j?.result === 'string') {
          return { value: JSON.parse(j.result), backend: 'upstash', durable: true, degraded: false };
        }
        return { value: null, backend: 'upstash', durable: true, degraded: false };
      }
      throw new Error(`Upstash GET returned ${res.status}`);
    } catch (err) {
      logEvent('warn', route, 'storage_fallback_read', {
        backend: 'upstash',
        reason: err instanceof Error ? err.message : 'unknown'
      });
    }
  } else if (store.kind === 'supabase') {
    const cfg = store.supabase;
    try {
      const res = await supabaseFetch(
        cfg,
        `/${cfg.table}?select=value,expires_at&key=eq.${encodeURIComponent(key)}&limit=1`
      );
      if (!res.ok) throw new Error(await supabaseErrorText(res));
      const rows = await res.json();
      const hit = Array.isArray(rows) && rows.length ? rows[0] : null;
      // The row outliving its own expiry is the only cleanup a schedule-less Postgres guarantees, so the
      // store enforces it, not just the handoff route that wrote it.
      if (hit && isRowExpired(hit)) {
        supabaseFetch(cfg, `/${cfg.table}?key=eq.${encodeURIComponent(key)}`, { method: 'DELETE' }).catch(() => {});
        return { value: null, backend: 'supabase', durable: true, degraded: false };
      }
      return { value: hit ? supabaseRowValue(hit) : null, backend: 'supabase', durable: true, degraded: false };
    } catch (err) {
      logEvent('warn', route, 'storage_fallback_read', {
        backend: 'supabase',
        reason: err instanceof Error ? err.message : 'unknown'
      });
    }
  }

  const degraded = store.kind !== 'memory';
  const entry = memoryKv.get(key);
  if (!entry) return { value: null, backend: 'memory', durable: false, degraded };
  if (entry.expiresAt <= Date.now()) {
    memoryKv.delete(key);
    return { value: null, backend: 'memory', durable: false, degraded };
  }
  return { value: JSON.parse(entry.value), backend: 'memory', durable: false, degraded };
}

export async function kvDelete(key, route = '/api') {
  const store = getStoreConfig();
  let deletedFromRemote = false;

  if (store.kind === 'upstash') {
    try {
      const res = await upstashFetch(store.upstash, `/del/${encodeURIComponent(key)}`, { method: 'POST' });
      if (res.ok) deletedFromRemote = true;
    } catch (err) {
      logEvent('warn', route, 'storage_fallback_delete', {
        backend: 'upstash',
        reason: err instanceof Error ? err.message : 'unknown'
      });
    }
  } else if (store.kind === 'supabase') {
    const cfg = store.supabase;
    try {
      const res = await supabaseFetch(cfg, `/${cfg.table}?key=eq.${encodeURIComponent(key)}`, { method: 'DELETE' });
      if (res.ok) deletedFromRemote = true;
    } catch (err) {
      logEvent('warn', route, 'storage_fallback_delete', {
        backend: 'supabase',
        reason: err instanceof Error ? err.message : 'unknown'
      });
    }
  }

  const deletedFromMem = memoryKv.delete(key);

  /**
   * `deleted` has to mean "removed from the backend that holds the record", not "something reported success".
   * The old expression was `deletedFromRemote || deletedFromMem`, and in production the memory map never contains
   * a durable key, so a failed store DELETE could still be answered by a local `true` from a key that happened to
   * be cached there. Revoked links came back.
   *
   * So the answer follows whoever owns the data: a memory-only deployment deletes from the map, and anything with
   * a durable store has to hear from the store. Callers that *revoke* something must check this and answer 5xx —
   * reporting `revoked: true` when the row is alive is worse than an outage, because the user stops trying.
   */
  const ownsKey = store.kind === 'memory' ? deletedFromMem : deletedFromRemote;
  if (!ownsKey) {
    logEvent('warn', route, 'storage_delete_unconfirmed', { key: key.slice(0, 48), backend: store.kind });
  }
  return {
    deleted: ownsKey,
    backend: store.kind,
    durable: store.kind !== 'memory',
    ...(ownsKey ? {} : { reason: 'delete_not_confirmed' })
  };
}

/** Which backend the API is actually talking to, checked the way the health route wants it. */
export async function kvPing() {
  const store = getStoreConfig();
  const startedAt = Date.now();
  if (store.kind === 'supabase') {
    const cfg = store.supabase;
    try {
      const res = await supabaseFetch(cfg, `/${cfg.table}?select=key&limit=1`, { headers: supabaseHeaders() });
      const latencyMs = Date.now() - startedAt;
      if (res.ok) return { configured: true, backend: 'supabase', ok: true, latencyMs };
      const detail = await supabaseErrorText(res);
      // A 4xx here is almost always the schema step being skipped, so say which file to run.
      const hint = res.status === 404 || res.status === 400 ? ' — run web/supabase/schema.sql in the project' : '';
      return { configured: true, backend: 'supabase', ok: false, latencyMs, error: `${detail}${hint}` };
    } catch (err) {
      return {
        configured: true,
        backend: 'supabase',
        ok: false,
        latencyMs: Date.now() - startedAt,
        error: err instanceof Error ? err.message : 'Ping failed'
      };
    }
  }

  const cfg = store.kind === 'upstash' ? store.upstash : null;
  if (!cfg) {
    pruneMemoryKv();
    return {
      configured: false,
      backend: 'memory',
      ok: true,
      latencyMs: Date.now() - startedAt,
      memoryKeys: memoryKv.size
    };
  }

  try {
    const res = await upstashFetch(cfg, '/ping');
    const latencyMs = Date.now() - startedAt;
    if (!res.ok) {
      return { configured: true, backend: 'upstash', ok: false, latencyMs, error: `HTTP ${res.status}` };
    }
    const j = await res.json();
    return {
      configured: true,
      backend: 'upstash',
      ok: j?.result === 'PONG',
      latencyMs
    };
  } catch (err) {
    return {
      configured: true,
      backend: 'upstash',
      ok: false,
      latencyMs: Date.now() - startedAt,
      error: err instanceof Error ? err.message : 'Ping failed'
    };
  }
}

async function evalWindowLimit(scope, ipHash, limit, windowSec) {
  const bucket = Math.floor(Date.now() / (windowSec * 1000));
  const resetAtSec = (bucket + 1) * windowSec;
  const retryAfterSec = Math.max(1, resetAtSec - Math.floor(Date.now() / 1000));
  const rlKey = `devready:rl:${scope}:${ipHash}:${bucket}`;

  const store = getStoreConfig();
  let count = 1;

  if (store.kind === 'supabase') {
    // Counting in Postgres has to go through the RPC: a read-then-write would let two requests both see
    // the old number and sail past the limit. See devready_incr in web/supabase/schema.sql.
    try {
      count = await supabaseIncr(store.supabase, rlKey, windowSec + 5, 1);
      return { count, limit, remaining: Math.max(0, limit - count), resetAtSec, retryAfterSec, degraded: false };
    } catch (err) {
      logEvent('warn', '/api', 'ratelimit_fallback', {
        reason: err instanceof Error ? err.message : 'unknown'
      });
      count = incrementMemoryWindow(rlKey, windowSec);
      return { count, limit, remaining: Math.max(0, limit - count), resetAtSec, retryAfterSec, degraded: true };
    }
  }

  const cfg = store.kind === 'upstash' ? store.upstash : null;
  if (cfg) {
    try {
      const res = await upstashFetch(cfg, `/incr/${encodeURIComponent(rlKey)}`, { method: 'POST' });
      if (res.ok) {
        const j = await res.json();
        count = Number(j?.result) || 1;
        if (count === 1) {
          upstashFetch(cfg, `/expire/${encodeURIComponent(rlKey)}/${windowSec + 5}`, { method: 'POST' }).catch(() => {});
        }
      } else {
        throw new Error(`Upstash INCR ${res.status}`);
      }
      return { count, limit, remaining: Math.max(0, limit - count), resetAtSec, retryAfterSec, degraded: false };
    } catch {
      count = incrementMemoryWindow(rlKey, windowSec);
      return { count, limit, remaining: Math.max(0, limit - count), resetAtSec, retryAfterSec, degraded: true };
    }
  }

  // No durable store configured: this is the deployment's chosen mode, not an outage. A local or memory-backed
  // deploy has always counted requests per instance, and `/api/handoff` already answers `durable: false` so the
  // app offers a portable link instead. Treating it as `degraded` would make `failClosed` refuse every write and
  // turn a development deployment into a 503 — which is exactly what the web suite caught on the first run.
  // `degraded` therefore means "a durable store was configured and did not answer", and nothing else.
  count = incrementMemoryWindow(rlKey, windowSec);
  return { count, limit, remaining: Math.max(0, limit - count), resetAtSec, retryAfterSec, degraded: false };
}

/**
 * Build a rate-limit scope from a fixed vocabulary.
 *
 * A scope is part of a KV key (`devready:rl:<scope>:<ip>:<bucket>`), so a scope that contains anything the
 * client controls is two bugs at once: every new value opens a fresh bucket, which makes the limit
 * unreachable, and each one writes a row that has to be swept. `action` fields in request bodies are exactly
 * that — a caller can send a new string per request for free. So routes name the actions they actually
 * branch on, and everything else collapses into one bucket that is still limited.
 */
export function rateScope(route, action, known = [], fallback = 'other') {
  // A non-array vocabulary is a caller bug, and the failure mode is silent: `'callback'.includes('')` is true,
  // so a string would let every request through on one empty bucket. Reject it rather than honour it.
  const list = Array.isArray(known) ? known : [];
  const a = String(action || '').trim().toLowerCase().slice(0, 24);
  return `${route}:${a && list.includes(a) ? a : fallback}`;
}

/**
 * Dual-window per-IP rate limiter (optional short burst window + sustained window)
 * backed by Upstash Redis when configured, falling back to bounded in-memory counters.
 *
 * `failClosed: true` turns the in-memory fallback off for a route that cannot afford an unbounded caller —
 * a per-instance counter in a scale-to-zero runtime is not a limit, it is a polite suggestion. Reads should
 * stay open (a 500 in KV should not take the product down); writes and publishes should not.
 */
export async function checkRateLimit(req, res, scope, { limit, windowSec, burstLimit, burstWindowSec = 10, failClosed = false }) {
  const ipHash = getClientIpHash(req);

  // Check rapid bot burst first when configured
  if (typeof burstLimit === 'number' && burstLimit > 0) {
    const burst = await evalWindowLimit(`${scope}:burst`, ipHash, burstLimit, burstWindowSec);
    if (burst.count > burst.limit) {
      res.setHeader('X-RateLimit-Limit', String(burst.limit));
      res.setHeader('X-RateLimit-Remaining', '0');
      res.setHeader('X-RateLimit-Reset', String(burst.resetAtSec));
      res.setHeader('Retry-After', String(burst.retryAfterSec));
      recordMetric('rate_limited', 1).catch(() => {});
      return { allowed: false, count: burst.count, limit: burst.limit, remaining: 0, retryAfterSec: burst.retryAfterSec, burst: true };
    }
  }

  const sustained = await evalWindowLimit(scope, ipHash, limit, windowSec);
  if (failClosed && sustained.degraded) {
    // The store that makes the limit real is not answering. A route that opted into failClosed would rather
    // shed this request than accept an unlimited one; the caller retries in a few seconds.
    res.setHeader('Retry-After', '5');
    res.setHeader('X-RateLimit-Limit', String(limit));
    res.setHeader('X-RateLimit-Remaining', '0');
    recordMetric('ratelimit_store_error', 1).catch(() => {});
    return { allowed: false, storeError: true, count: sustained.count, limit, remaining: 0, retryAfterSec: 5 };
  }
  res.setHeader('X-RateLimit-Limit', String(sustained.limit));
  res.setHeader('X-RateLimit-Remaining', String(sustained.remaining));
  res.setHeader('X-RateLimit-Reset', String(sustained.resetAtSec));

  if (sustained.count > sustained.limit) {
    res.setHeader('Retry-After', String(sustained.retryAfterSec));
    recordMetric('rate_limited', 1).catch(() => {});
    return { allowed: false, count: sustained.count, limit: sustained.limit, remaining: 0, retryAfterSec: sustained.retryAfterSec };
  }
  return { allowed: true, count: sustained.count, limit: sustained.limit, remaining: sustained.remaining, retryAfterSec: sustained.retryAfterSec };
}

/**
 * An in-process counter with an expiry. Synchronous on purpose: Node's single thread means nothing interleaves
 * between the read and the write, so within one instance this is a real atomic increment. Across instances it is
 * not, which is what `kvIncrCounter` reports as `durable: false` instead of pretending otherwise. `delta` lets a
 * caller fold pre-existing history into the first bump.
 */
function incrementMemoryWindow(key, windowSec, delta = 1) {
  const now = Date.now();
  const prev = memoryCounters.get(key);
  if (!prev || prev.expiresAt <= now) {
    if (memoryCounters.size > 500) {
      for (const [k, v] of memoryCounters.entries()) {
        if (v.expiresAt <= now) memoryCounters.delete(k);
      }
    }
    memoryCounters.set(key, { count: delta, expiresAt: now + (windowSec + 5) * 1000 });
    return delta;
  }
  prev.count += delta;
  return prev.count;
}

const METRIC_NAMES = [
  'handoffs_created',
  'workspaces_created',
  'workspaces_saved',
  'workspaces_conflicts',
  'workspaces_deleted',
  'handoffs_viewed',
  'handoffs_revoked',
  'mcp_published',
  'mcp_rpc_calls',
  'mcp_rotated',
  'mcp_revoked',
  'sync_updates',
  'oauth_logins',
  'rate_limited',
  'bot_blocked',
  'errors'
];

export async function recordMetric(name, delta = 1) {
  if (!METRIC_NAMES.includes(name)) return;
  const memKey = `metric:${name}`;
  const cur = memoryCounters.get(memKey);
  memoryCounters.set(memKey, {
    count: (cur?.count || 0) + delta,
    expiresAt: Date.now() + TTL_POLICIES.METRICS_SEC * 1000
  });

  const store = getStoreConfig();
  if (store.kind === 'upstash') {
    try {
      await upstashFetch(store.upstash, `/incrby/${encodeURIComponent(`devready:metric:${name}`)}/${delta}`, {
        method: 'POST'
      });
    } catch {
      // Metrics are strictly non-fatal
    }
  } else if (store.kind === 'supabase') {
    try {
      await supabaseIncr(store.supabase, `devready:metric:${name}`, TTL_POLICIES.METRICS_SEC, delta);
    } catch {
      // Metrics are strictly non-fatal
    }
  }
}

export async function readMetrics() {
  const store = getStoreConfig();
  const metrics = {};

  if (store.kind === 'supabase') {
    // One query for all counters, rather than one RPC each.
    try {
      const cfg = store.supabase;
      const res = await supabaseFetch(
        cfg,
        `/${cfg.table}?select=key,value&key=like.${encodeURIComponent('devready:metric:*')}`,
        { headers: supabaseHeaders() }
      );
      if (!res.ok) throw new Error(await supabaseErrorText(res));
      const rows = await res.json();
      for (const name of METRIC_NAMES) metrics[name] = 0;
      for (const row of Array.isArray(rows) ? rows : []) {
        const name = String(row.key || '').replace('devready:metric:', '');
        if (!METRIC_NAMES.includes(name)) continue;
        const value = row.value;
        metrics[name] = Number(typeof value === 'object' && value ? value.n : value) || 0;
      }
      return metrics;
    } catch (err) {
      logEvent('warn', '/api/health', 'metrics_read_fallback', {
        reason: err instanceof Error ? err.message : 'unknown'
      });
      for (const name of METRIC_NAMES) metrics[name] = memoryCounters.get(`metric:${name}`)?.count || 0;
      return metrics;
    }
  }

  const cfg = store.kind === 'upstash' ? store.upstash : null;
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

export function __resetRuntimeForTests() {
  memoryKv.clear();
  memoryCounters.clear();
}

/**
 * Apply security & route-scoped CORS headers.
 * cors modes:
 *   - 'strict' : only echo trusted DevReady origins (blocks third-party site cross-origin fetches)
 *   - 'plugin' : allows trusted DevReady origins + Figma plugin sandboxed iframe (Origin: null)
 *   - 'public' : wildcard '*' (for MCP Streamable HTTP IDE clients like Cursor / Claude Code)
 */
export function applyCommonHeaders(
  res,
  { req = null, cors = 'strict', methods = 'GET, POST, OPTIONS', allowHeaders = 'Content-Type', requestId }
) {
  const origin = typeof req?.headers?.origin === 'string' ? req.headers.origin.trim() : '';

  if (cors === 'public') {
    res.setHeader('Access-Control-Allow-Origin', '*');
  } else if (cors === 'plugin') {
    if (origin === 'null') {
      // Figma plugin ui.html runs inside a sandboxed iframe with Origin: null
      res.setHeader('Access-Control-Allow-Origin', 'null');
      res.setHeader('Vary', 'Origin');
    } else if (isTrustedOrigin(origin, req)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    } else if (!origin) {
      res.setHeader('Access-Control-Allow-Origin', 'https://devready-studio.vercel.app');
    }
  } else {
    // strict
    if (isTrustedOrigin(origin, req)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
  }

  res.setHeader('Access-Control-Allow-Methods', methods);
  res.setHeader('Access-Control-Allow-Headers', allowHeaders);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  if (requestId) res.setHeader('X-Request-Id', requestId);
}
