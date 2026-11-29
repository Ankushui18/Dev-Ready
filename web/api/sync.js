/**
 * Vercel Serverless Function: /api/sync
 *
 * Production-hardened Team Sync API:
 * - 5A: Upstash Redis durable storage (30-day TTL) with graceful fallback
 * - 5B: Rate limiting, room/status validation, comment length & count caps
 * - 5C: Structured JSON logs, X-Request-Id tracing, and usage metrics
 */
import crypto from 'node:crypto';
import {
  applyCommonHeaders,
  checkBotGuard,
  checkRateLimit,
  generateRequestId,
  kvGetJson,
  kvSetJson,
  logEvent,
  recordMetric,
  TTL_POLICIES
} from './_lib/runtime.js';

const ROOM_RE = /^[A-Za-z0-9_:-]{4,64}$/;
const VALID_STATUSES = new Set(['ready', 'in-progress', 'done']);
const MAX_COMMENTS = 100;

function keyFor(room) {
  return `devready:sync:${room}`;
}

function defaultState(room) {
  return {
    room,
    status: null,
    updatedAt: null,
    updatedBy: null,
    comments: []
  };
}

function cleanText(val, maxLen) {
  return typeof val === 'string'
    ? val.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, maxLen)
    : '';
}

export default async function handler(req, res) {
  const requestId = generateRequestId();
  const startedAt = Date.now();
  applyCommonHeaders(res, { req, cors: 'strict', methods: 'GET, POST, OPTIONS', requestId });

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  const guard = checkBotGuard(req, { requireTrustedOrigin: true, requireJsonOnWrite: true });
  if (!guard.ok) {
    recordMetric('bot_blocked', 1).catch(() => {});
    logEvent('warn', '/api/sync', 'bot_blocked', { requestId, reason: guard.reason });
    return res.status(guard.status).json({ error: guard.error, requestId });
  }

  const rlCfg = req.method === 'POST'
    ? { limit: 60, windowSec: 60, burstLimit: 15, burstWindowSec: 10 }
    : { limit: 180, windowSec: 60 };
  const rl = await checkRateLimit(req, res, `sync:${req.method}`, rlCfg);
  if (!rl.allowed) {
    logEvent('warn', '/api/sync', 'rate_limited', { requestId, method: req.method });
    return res.status(429).json({
      error: 'Too many sync requests — slow down slightly.',
      retryAfterSec: rl.retryAfterSec,
      requestId
    });
  }

  const room = typeof req.query?.room === 'string' ? req.query.room.trim() : '';
  if (!room || !ROOM_RE.test(room)) {
    return res.status(400).json({ error: 'Invalid sync room ID', requestId });
  }

  if (req.method === 'GET') {
    try {
      const { value, backend, degraded } = await kvGetJson(keyFor(room), '/api/sync');
      const state = value || defaultState(room);
      return res.status(200).json({ ...state, backend, degraded, requestId });
    } catch (err) {
      recordMetric('errors', 1).catch(() => {});
      logEvent('error', '/api/sync', 'sync_read_error', {
        requestId,
        error: err instanceof Error ? err.message : 'unknown'
      });
      return res.status(500).json({ error: 'Failed to load sync state', requestId });
    }
  }

  if (req.method === 'POST') {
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

    try {
      const { value } = await kvGetJson(keyFor(room), '/api/sync');
      const state = value || defaultState(room);
      const now = new Date().toISOString();
      const author = cleanText(body.author, 48) || 'Teammate';
      const action = body.action;

      if (action === 'status') {
        const nextStatus = cleanText(body.status, 24);
        if (!VALID_STATUSES.has(nextStatus)) {
          return res.status(400).json({ error: 'Invalid status (expected ready, in-progress, or done)', requestId });
        }
        state.status = nextStatus;
        state.updatedAt = now;
        state.updatedBy = author;
      } else if (action === 'comment') {
        const text = cleanText(body.text, 1000);
        if (!text) return res.status(400).json({ error: 'Comment text is required', requestId });
        const comment = {
          id: `cmt-${crypto.randomBytes(6).toString('base64url')}`,
          author,
          text,
          layerId: cleanText(body.layerId, 96) || undefined,
          layerName: cleanText(body.layerName, 96) || undefined,
          resolved: false,
          createdAt: now
        };
        state.comments = [comment, ...(Array.isArray(state.comments) ? state.comments : [])].slice(0, MAX_COMMENTS);
        state.updatedAt = now;
        state.updatedBy = author;
      } else if (action === 'resolve') {
        const commentId = cleanText(body.commentId, 64);
        if (!commentId) return res.status(400).json({ error: 'commentId is required', requestId });
        state.comments = (Array.isArray(state.comments) ? state.comments : []).map(c =>
          c.id === commentId ? { ...c, resolved: !c.resolved } : c
        );
        state.updatedAt = now;
        state.updatedBy = author;
      } else if (action === 'delete') {
        const commentId = cleanText(body.commentId, 64);
        if (!commentId) return res.status(400).json({ error: 'commentId is required', requestId });
        state.comments = (Array.isArray(state.comments) ? state.comments : []).filter(c => c.id !== commentId);
        state.updatedAt = now;
        state.updatedBy = author;
      } else {
        return res.status(400).json({
          error: 'Unsupported action (expected status, comment, resolve, or delete)',
          requestId
        });
      }

      const { backend, degraded } = await kvSetJson(keyFor(room), state, TTL_POLICIES.SYNC_SEC, '/api/sync');
      recordMetric('sync_updates', 1).catch(() => {});
      logEvent('info', '/api/sync', 'sync_updated', {
        requestId,
        room,
        action,
        backend,
        degraded,
        durationMs: Date.now() - startedAt
      });

      return res.status(200).json({ ...state, backend, degraded, requestId });
    } catch (err) {
      recordMetric('errors', 1).catch(() => {});
      logEvent('error', '/api/sync', 'sync_write_error', {
        requestId,
        error: err instanceof Error ? err.message : 'unknown'
      });
      return res.status(500).json({ error: 'Failed to update sync state', requestId });
    }
  }

  return res.status(405).json({ error: 'Method not allowed', requestId });
}
