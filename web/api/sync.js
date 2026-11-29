/**
 * Vercel Serverless Function: /api/sync
 *
 * Lightweight Team Sync API for shared screen handoff status (`ready` | `in-progress` | `done`)
 * and collaborative layer/screen review comments on shared links (?s=...) or synced rooms.
 *
 * Backed by Upstash Redis when UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN are configured
 * (30-day TTL), with automatic in-memory fallback for zero-config previews and local dev.
 */
import crypto from 'node:crypto';

const TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days
const ROOM_RE = /^[A-Za-z0-9_:-]{4,64}$/;
const VALID_STATUSES = new Set(['ready', 'in-progress', 'done']);
const MAX_COMMENTS = 100;

const memoryStore = globalThis.__devreadySyncStore || new Map();
globalThis.__devreadySyncStore = memoryStore;

function pruneMemory() {
  const now = Date.now();
  for (const [k, v] of memoryStore.entries()) {
    if (v.expiresAt <= now) memoryStore.delete(k);
  }
  while (memoryStore.size > 100) {
    const oldest = memoryStore.keys().next().value;
    if (oldest) memoryStore.delete(oldest);
    else break;
  }
}

function upstashConfig() {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (url && token) return { url: url.replace(/\/+$/, ''), token };
  return null;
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

async function readRoom(room) {
  const cfg = upstashConfig();
  if (cfg) {
    const res = await fetch(`${cfg.url}/get/devready:sync:${encodeURIComponent(room)}`, {
      headers: { Authorization: `Bearer ${cfg.token}` }
    });
    if (!res.ok) return { state: defaultState(room), backend: 'upstash' };
    const json = await res.json();
    if (!json || typeof json.result !== 'string') {
      return { state: defaultState(room), backend: 'upstash' };
    }
    return { state: JSON.parse(json.result), backend: 'upstash' };
  }
  pruneMemory();
  const hit = memoryStore.get(room);
  if (!hit || hit.expiresAt <= Date.now()) {
    return { state: defaultState(room), backend: 'memory' };
  }
  return { state: JSON.parse(hit.data), backend: 'memory' };
}

async function writeRoom(room, state) {
  const cfg = upstashConfig();
  const serialized = JSON.stringify(state);
  if (cfg) {
    const res = await fetch(`${cfg.url}/set/devready:sync:${encodeURIComponent(room)}?EX=${TTL_SECONDS}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        'Content-Type': 'text/plain; charset=utf-8'
      },
      body: serialized
    });
    if (!res.ok) throw new Error('Team sync write failed (' + res.status + ')');
    return 'upstash';
  }
  pruneMemory();
  memoryStore.set(room, { data: serialized, expiresAt: Date.now() + TTL_SECONDS * 1000 });
  return 'memory';
}

function cleanText(val, maxLen) {
  return typeof val === 'string' ? val.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, maxLen) : '';
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  const room = typeof req.query?.room === 'string' ? req.query.room.trim() : '';
  if (!room || !ROOM_RE.test(room)) {
    return res.status(400).json({ error: 'Invalid sync room ID' });
  }

  if (req.method === 'GET') {
    try {
      const { state, backend } = await readRoom(room);
      return res.status(200).json({ ...state, backend });
    } catch (err) {
      return res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load sync state' });
    }
  }

  if (req.method === 'POST') {
    let body = req.body;
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch {
        return res.status(400).json({ error: 'Invalid JSON body' });
      }
    }
    if (!body || typeof body !== 'object') {
      return res.status(400).json({ error: 'Invalid JSON body' });
    }

    try {
      const { state } = await readRoom(room);
      const now = new Date().toISOString();
      const author = cleanText(body.author, 48) || 'Teammate';
      const action = body.action;

      if (action === 'status') {
        const nextStatus = cleanText(body.status, 24);
        if (!VALID_STATUSES.has(nextStatus)) {
          return res.status(400).json({ error: 'Invalid status (expected ready, in-progress, or done)' });
        }
        state.status = nextStatus;
        state.updatedAt = now;
        state.updatedBy = author;
      } else if (action === 'comment') {
        const text = cleanText(body.text, 1000);
        if (!text) return res.status(400).json({ error: 'Comment text is required' });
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
        if (!commentId) return res.status(400).json({ error: 'commentId is required' });
        state.comments = (Array.isArray(state.comments) ? state.comments : []).map(c =>
          c.id === commentId ? { ...c, resolved: !c.resolved } : c
        );
        state.updatedAt = now;
        state.updatedBy = author;
      } else if (action === 'delete') {
        const commentId = cleanText(body.commentId, 64);
        if (!commentId) return res.status(400).json({ error: 'commentId is required' });
        state.comments = (Array.isArray(state.comments) ? state.comments : []).filter(c => c.id !== commentId);
        state.updatedAt = now;
        state.updatedBy = author;
      } else {
        return res.status(400).json({ error: 'Unsupported action (expected status, comment, resolve, or delete)' });
      }

      const backend = await writeRoom(room, state);
      return res.status(200).json({ ...state, backend });
    } catch (err) {
      return res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update sync state' });
    }
  }

  return res.status(405).json({ error: 'Method not allowed' });
}
