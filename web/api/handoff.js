/**
 * Vercel Serverless Function: /api/handoff
 *
 * Production-hardened E2E encrypted DevReady Inspect Bundle transfer API:
 * - 5A: durable TTL storage (1–30 days) in Upstash Redis or Supabase/Postgres, with graceful fallback
 * - 5B: Rate limiting, share-link permissions (view/comment, maxViews burn-after-N),
 *       owner-only access auditing (?audit=1&token=...), SHA-256 timingSafeEqual revocation
 * - 5C: Structured JSON logs, X-Request-Id tracing, and operational metrics
 */
import crypto from 'node:crypto';
import {
  applyCommonHeaders,
  checkBotGuard,
  checkRateLimit,
  generateRequestId,
  getClientIpHash,
  hashSecret,
  kvDelete,
  kvGetJson,
  kvIncrCounter,
  kvSetJson,
  logEvent,
  recordMetric,
  safeEqual,
  TTL_POLICIES
} from './_lib/runtime.js';

const MAX_BYTES = 4 * 1024 * 1024; // 4 MB compressed+encrypted ceiling
const MAX_AUDIT_EVENTS = 25;
const ALLOWED_ACCESS = new Set(['view', 'comment']);

function makeId() {
  return crypto.randomBytes(8).toString('base64url');
}

function makeRevokeToken() {
  return crypto.randomBytes(18).toString('base64url');
}

function keyFor(id) {
  return `devready:${id}`;
}

// A separate key, deliberately not inside the record. The whole point is that the number a view is allowed or
// refused by has to be written by the store as it is read; anything stored in the payload moves under a
// concurrent reader, which is the defect this replaces.
function viewCountKey(id) {
  return `devready:${id}:views`;
}

function appendAudit(record, event, req, requestId, meta = {}) {
  const entry = {
    event,
    at: new Date().toISOString(),
    requestId,
    ipHash: getClientIpHash(req).slice(0, 10),
    ...meta
  };
  const prev = Array.isArray(record.auditLog) ? record.auditLog : [];
  record.auditLog = [entry, ...prev].slice(0, MAX_AUDIT_EVENTS);
}

export default async function handler(req, res) {
  const requestId = generateRequestId();
  const startedAt = Date.now();
  applyCommonHeaders(res, {
    req,
    cors: 'plugin',
    methods: 'GET, POST, DELETE, OPTIONS',
    allowHeaders: 'Content-Type',
    requestId
  });

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  const guard = checkBotGuard(req, { requireJsonOnWrite: true });
  if (!guard.ok) {
    recordMetric('bot_blocked', 1).catch(() => {});
    logEvent('warn', '/api/handoff', 'bot_blocked', { requestId, reason: guard.reason });
    return res.status(guard.status).json({ error: guard.error, requestId });
  }

  // Dual-window rate limit: burst protection + sustained per-minute ceiling
  // Creating a handoff is the one write that leaves something behind for 30 days, so it is the one that must
  // not be governed by a per-instance counter. Reads stay fail-open: a KV blip should not lock anyone out of a
  // link they were already looking at.
  const rlCfg = req.method === 'POST'
    ? { limit: 30, windowSec: 60, burstLimit: 12, burstWindowSec: 10, failClosed: true }
    : { limit: 120, windowSec: 60 };
  const rl = await checkRateLimit(req, res, `handoff:${req.method}`, rlCfg);
  if (rl.storeError) {
    return res.status(503).json({ error: 'Sharing is briefly unavailable — retry in a few seconds.', requestId });
  }
  if (!rl.allowed) {
    logEvent('warn', '/api/handoff', 'rate_limited', { requestId, method: req.method });
    return res.status(429).json({
      error: 'Too many requests — please wait a moment and try again.',
      retryAfterSec: rl.retryAfterSec,
      requestId
    });
  }

  if (req.method === 'GET') {
    const id = typeof req.query?.id === 'string' ? req.query.id.trim() : '';
    const wantsAudit = req.query?.audit === '1' || req.query?.audit === 'true';
    const token = typeof req.query?.token === 'string' ? req.query.token.trim() : '';

    if (!id || !/^[A-Za-z0-9_-]{4,32}$/.test(id)) {
      return res.status(400).json({ error: 'Invalid handoff ID', requestId });
    }

    try {
      const { value: record, backend, durable } = await kvGetJson(keyFor(id), '/api/handoff');
      if (!record) {
        return res.status(404).json({ error: 'Handoff link expired or revoked', requestId });
      }

      // Check logical expiry in addition to Redis TTL
      if (record.expiresAt && new Date(record.expiresAt).getTime() <= Date.now()) {
        await kvDelete(keyFor(id), '/api/handoff');
        await kvDelete(viewCountKey(id), '/api/handoff');
        return res.status(404).json({ error: 'Handoff link expired', requestId });
      }

      // Owner-only audit inspection (?audit=1&token=<revokeToken>) — does NOT increment viewCount
      if (wantsAudit) {
        if (!token || !record.revokeHash || !safeEqual(record.revokeHash, hashSecret(token))) {
          return res.status(403).json({ error: 'Invalid owner token for audit log', requestId });
        }
        return res.status(200).json({
          id,
          name: record.name,
          permissions: record.permissions || { access: 'comment', maxViews: null },
          viewCount: record.viewCount || 0,
          lastAccessedAt: record.lastAccessedAt || null,
          createdAt: record.createdAt,
          expiresAt: record.expiresAt,
          auditLog: record.auditLog || [],
          backend,
          durable: durable === true
        });
      }

      const maxViews = record.permissions?.maxViews;
      const remainingSec = record.expiresAt
        ? Math.max(60, Math.round((new Date(record.expiresAt).getTime() - Date.now()) / 1000))
        : TTL_POLICIES.HANDOFF_DEFAULT_SEC;

      // The counter is the gate. Reading `record.viewCount`, comparing it, and writing it back is a
      // check-then-act: N parallel readers all see N-1, all pass, and the link outlives the limit the Share
      // modal sells as a control. The increment and the comparison now happen in one store command
      // (`kvIncrCounter`), so exactly one reader can be the Nth view whatever the timing.
      //
      // `viewCounterSeeded` covers the upgrade: a link created before this change has history in its payload and
      // nothing in the counter key, so the first bump folds that history in. If two readers race on that first
      // bump the total overshoots, which burns the link *sooner* — the failure lands on the side of the owner's
      // promise rather than the reader's convenience.
      const seeded = record.viewCounterSeeded === true;
      const counted = await kvIncrCounter(viewCountKey(id), remainingSec, {
        delta: seeded ? 1 : (Number(record.viewCount) || 0) + 1,
        route: '/api/handoff'
      });
      const views = counted.count;
      const overLimit = typeof maxViews === 'number' && maxViews > 0 && views > maxViews;

      if (overLimit) {
        await kvDelete(keyFor(id), '/api/handoff');
        await kvDelete(viewCountKey(id), '/api/handoff');
        return res.status(404).json({ error: 'Handoff link reached its maximum view limit', requestId });
      }

      // Update view counter & audit trail
      record.viewCount = views;
      record.viewCounterSeeded = true;
      record.lastAccessedAt = new Date().toISOString();
      appendAudit(record, 'viewed', req, requestId, {
        // Honest bookkeeping for the owner's audit log: `durable: false` means the count is per instance, which
        // is the memory-backed deployment it asked for; `degraded: true` means a durable store was configured and
        // did not answer, so this particular view was counted locally. Silence on both would be a claim that the
        // limit held when the code no longer knows that it did.
        viewCount: views,
        ...(counted.degraded ? { viewLimit: 'degraded' } : {}),
        ...(!counted.durable && !counted.degraded ? { viewLimit: 'per-instance' } : {})
      });

      const atLimit = typeof maxViews === 'number' && maxViews > 0 && views >= maxViews;
      if (atLimit) {
        // Burn-after-N-views: delete right after delivering final allowed view
        await kvDelete(keyFor(id), '/api/handoff');
        await kvDelete(viewCountKey(id), '/api/handoff');
      } else {
        await kvSetJson(keyFor(id), record, remainingSec, '/api/handoff');
      }

      recordMetric('handoffs_viewed', 1).catch(() => {});
      logEvent('info', '/api/handoff', 'handoff_viewed', {
        requestId,
        id,
        viewCount: record.viewCount,
        backend,
        durationMs: Date.now() - startedAt
      });

      // Never expose revokeHash or detailed auditLog to public readers
      const { revokeHash: _omitHash, auditLog: _omitAudit, ...publicRecord } = record;
      return res.status(200).json(publicRecord);
    } catch (err) {
      recordMetric('errors', 1).catch(() => {});
      logEvent('error', '/api/handoff', 'handoff_read_error', {
        requestId,
        error: err instanceof Error ? err.message : 'unknown'
      });
      return res.status(500).json({ error: 'Failed to load bundle', requestId });
    }
  }

  if (req.method === 'DELETE') {
    const id = typeof req.query?.id === 'string' ? req.query.id.trim() : '';
    const token = typeof req.query?.token === 'string' ? req.query.token.trim() : '';
    if (!id || !/^[A-Za-z0-9_-]{4,32}$/.test(id) || !token) {
      return res.status(400).json({ error: 'Missing id or revoke token', requestId });
    }
    try {
      const { value: record } = await kvGetJson(keyFor(id), '/api/handoff');
      if (!record) {
        return res.status(200).json({ revoked: true, alreadyGone: true, requestId });
      }
      if (!record.revokeHash || !safeEqual(record.revokeHash, hashSecret(token))) {
        return res.status(403).json({ error: 'Invalid revoke token', requestId });
      }
      const del = await kvDelete(keyFor(id), '/api/handoff');
      // Revoke removes the counter as well, so a link that no longer exists does not leave a `views` key behind.
      // Deliberately not awaited into `del`: a counter that refuses to die must not turn a confirmed revoke of
      // the payload into an unconfirmed one, and the key expires on its own TTL regardless.
      await kvDelete(viewCountKey(id), '/api/handoff').catch(() => {});
      if (!del.deleted) {
        // The owner is holding a live link and was told it is gone. Say so, and say it with a status code, so the
        // panel can offer a retry instead of printing "revoked".
        recordMetric('revoke_failed', 1).catch(() => {});
        logEvent('error', '/api/handoff', 'handoff_revoke_unconfirmed', {
          requestId,
          id,
          backend: del.backend,
          durationMs: Date.now() - startedAt
        });
        return res.status(502).json({
          error: 'The link could not be revoked right now — it is still active. Please try again.',
          reason: del.reason || 'delete_not_confirmed',
          revoked: false,
          retry: true,
          requestId
        });
      }
      recordMetric('handoffs_revoked', 1).catch(() => {});
      logEvent('info', '/api/handoff', 'handoff_revoked', {
        requestId,
        id,
        durationMs: Date.now() - startedAt
      });
      return res.status(200).json({ revoked: true, requestId });
    } catch (err) {
      recordMetric('errors', 1).catch(() => {});
      logEvent('error', '/api/handoff', 'handoff_revoke_error', {
        requestId,
        error: err instanceof Error ? err.message : 'unknown'
      });
      return res.status(500).json({ error: 'Failed to revoke link', requestId });
    }
  }

  if (req.method === 'POST') {
    try {
      let body = req.body;
      if (typeof body === 'string') {
        try {
          body = JSON.parse(body);
        } catch {
          return res.status(400).json({ error: 'Invalid JSON body', requestId });
        }
      }
      if (!body || typeof body !== 'object') {
        return res.status(400).json({ error: 'Invalid JSON body', requestId });
      }

      const payloadStr = JSON.stringify(body);
      if (Buffer.byteLength(payloadStr, 'utf8') > MAX_BYTES) {
        return res.status(413).json({ error: 'Bundle exceeds 4 MB transfer limit', requestId });
      }
      if (body.v !== 1 || (body.enc !== true && body.enc !== false)) {
        return res.status(400).json({ error: 'Unsupported bundle envelope format', requestId });
      }
      if (body.enc === true && (typeof body.iv !== 'string' || !body.iv || typeof body.ct !== 'string' || !body.ct)) {
        return res.status(400).json({ error: 'Encrypted envelope requires iv and ct', requestId });
      }
      if (body.enc === false && (typeof body.data !== 'string' || !body.data)) {
        return res.status(400).json({ error: 'Plain envelope requires data', requestId });
      }

      // Share permissions & TTL policy (clamped 1..30 days)
      const rawPerms = body.permissions && typeof body.permissions === 'object' ? body.permissions : {};
      const access = ALLOWED_ACCESS.has(rawPerms.access) ? rawPerms.access : 'comment';
      const rawTtlDays = Number(rawPerms.ttlDays ?? body.ttlDays);
      const ttlDays = Number.isFinite(rawTtlDays) ? Math.max(1, Math.min(30, Math.round(rawTtlDays))) : 7;
      const ttlSeconds = Math.max(
        TTL_POLICIES.HANDOFF_MIN_SEC,
        Math.min(TTL_POLICIES.HANDOFF_MAX_SEC, ttlDays * 24 * 60 * 60)
      );
      const rawMaxViews = Number(rawPerms.maxViews);
      const maxViews =
        Number.isFinite(rawMaxViews) && rawMaxViews >= 1 && rawMaxViews <= 10000
          ? Math.round(rawMaxViews)
          : null;

      const id = makeId();
      const revokeToken = makeRevokeToken();
      const nowIso = new Date().toISOString();
      const record = {
        v: 1,
        enc: Boolean(body.enc),
        iv: typeof body.iv === 'string' ? body.iv : undefined,
        ct: typeof body.ct === 'string' ? body.ct : undefined,
        data: typeof body.data === 'string' ? body.data : undefined,
        name: typeof body.name === 'string' ? body.name.slice(0, 120) : 'Untitled Frame',
        permissions: { access, maxViews, ttlDays },
        viewCount: 0,
        lastAccessedAt: null,
        revokeHash: hashSecret(revokeToken),
        createdAt: nowIso,
        expiresAt: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
        auditLog: []
      };
      appendAudit(record, 'created', req, requestId);

      const { backend, durable, degraded } = await kvSetJson(keyFor(id), record, ttlSeconds, '/api/handoff');
      recordMetric('handoffs_created', 1).catch(() => {});
      logEvent('info', '/api/handoff', 'handoff_created', {
        requestId,
        id,
        backend,
        degraded,
        ttlDays,
        access,
        maxViews,
        durationMs: Date.now() - startedAt
      });

      return res.status(201).json({
        id,
        revokeToken,
        backend,
        // The client offers a short ?s= link only when the answer says the row outlives this request.
        durable: durable === true,
        degraded,
        permissions: record.permissions,
        expiresAt: record.expiresAt,
        ttlDays,
        requestId
      });
    } catch (err) {
      recordMetric('errors', 1).catch(() => {});
      logEvent('error', '/api/handoff', 'handoff_write_error', {
        requestId,
        error: err instanceof Error ? err.message : 'unknown'
      });
      return res.status(500).json({ error: 'Failed to store bundle', requestId });
    }
  }

  return res.status(405).json({ error: 'Method not allowed', requestId });
}
