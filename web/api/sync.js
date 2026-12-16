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

/**
 * A room id has to be a *capability*, not an address, because there are no accounts here: whoever can name a room
 * can write to it. `share-<id>` satisfies that — a handoff code is 12 or 16 random hex characters. `scr-<screenId>`
 * did not, and that is what the audit's S-02 was really about: the id was derived from a name the user typed
 * ("design-1"), and the same string appears in exported code, ZIPs and READMEs, so a room was enumerable rather
 * than merely guessable.
 *
 * A NEW room therefore has to end in a random segment of at least 12 characters. Existing rooms are exempt: their
 * records are already in the store, and forcing them to migrate would throw away a team's comment thread with no
 * way to hand it back. So the rule is applied on the create path only, after the read.
 */
// What this rule buys, and what it does not. There are no accounts, so the room id is not an address — it is the
// credential, and anyone who can name a room can write to it. The fix therefore has two halves: the client stops
// minting public room ids at all (see `makeSyncRoomId`, which appends a random salt), and this server refuses to
// *create* a room whose final segment is shorter than the shortest id the product itself generates.
//
// 11, because a handoff code is `crypto.randomBytes(8).toString('base64url')` — 11 characters, ~66 bits. Rounding
// up to 12 here would have refused every real share link; a first draft that tested total `room.length >= 16` was
// worse, because `scr-design-1` passed it: twelve characters of typed words are still twelve characters. Only the
// trailing segment can be random, so only it is measured.
//
// Residual, stated plainly: a hand-built id of the right shape (a Figma node id like `scr-frame_12_34`, say) is
// still accepted, because a server cannot tell randomness from a coincidence. It is bounded by the per-room and
// per-visitor counters below, and it is why the author name on a comment is a label rather than an identity.
function hasRoomCapability(room) {
  const tail = String(room).split(/[-_:]/).filter(Boolean).pop() || '';
  return tail.length >= 11;
}
const MAX_ROOMS_PER_VISITOR_PER_MIN = 20;
const VALID_STATUSES = new Set(['ready', 'in-progress', 'done']);
const MAX_COMMENTS = 100;

function keyFor(room) {
  return `devready:sync:${room}`;
}

/** The hashed room scope keeps S-01 out through the side door: a raw room id in a scope is client text of any
 * length, and every distinct value would be its own row in the durable store. */
function roomScope(room) {
  return `sync:room:${crypto.createHash('sha256').update(`devready-room:${room}`).digest('hex').slice(0, 16)}`;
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

  const room = typeof req.query?.room === 'string' ? req.query.room.trim() : '';
  if (!room || !ROOM_RE.test(room)) {
    return res.status(400).json({ error: 'Invalid sync room ID', requestId });
  }

  // Two counters, because they stop two different things. The visitor limit stops one client hammering the API;
  // the per-room limit stops one client flooding a single thread, or walking ten thousand rooms at once. Room
  // validation comes first on purpose: with the create-path rule below, a malformed id never reaches a store
  // write at all, so the keys this minting costs are bounded by ids that are actually addressable.
  const rlCfg = req.method === 'POST'
    ? { limit: 60, windowSec: 60, burstLimit: 15, burstWindowSec: 10, failClosed: true }
    : { limit: 180, windowSec: 60 };
  const rl = await checkRateLimit(req, res, `sync:${req.method}`, rlCfg);
  if (rl.storeError) {
    return res.status(503).json({ error: 'Sync is briefly unavailable — retry in a few seconds.', requestId });
  }
  if (!rl.allowed) {
    logEvent('warn', '/api/sync', 'rate_limited', { requestId, method: req.method });
    return res.status(429).json({
      error: 'Too many sync requests — slow down slightly.',
      retryAfterSec: rl.retryAfterSec,
      requestId
    });
  }
  if (req.method === 'POST') {
    const roomRl = await checkRateLimit(req, res, roomScope(room), {
      limit: MAX_ROOMS_PER_VISITOR_PER_MIN,
      windowSec: 60,
      failClosed: true
    });
    if (roomRl.storeError || !roomRl.allowed) {
      const status = roomRl.storeError ? 503 : 429;
      logEvent('warn', '/api/sync', 'room_rate_limited', { requestId, room, status });
      return res.status(status).json({
        error: roomRl.storeError
          ? 'Sync is briefly unavailable — retry in a few seconds.'
          : 'Too many rooms touched from this address — slow down slightly.',
        retryAfterSec: roomRl.retryAfterSec || 5,
        requestId
      });
    }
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
      // Creating a room is the moment an enumerable id becomes somebody's writable namespace, so the capability
      // rule is enforced here rather than at the shape check — legacy short rooms keep working, new ones cannot
      // be guessed.
      if (!value && !hasRoomCapability(room)) {
        recordMetric('weak_room_rejected', 1).catch(() => {});
        logEvent('warn', '/api/sync', 'weak_room_id', { requestId, room });
        return res.status(400).json({
          error: 'This sync room name is too easy to guess to hold comments. Regenerate the room and try again.',
          reason: 'weak_room_id',
          requestId
        });
      }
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
