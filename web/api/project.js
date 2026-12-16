/**
 * Vercel Serverless Function: /api/project — a shared team workspace.
 *
 * Why this exists. The studio's screens live in IndexedDB, in one browser, on one machine. Two people
 * could comment on the same room (that is /api/sync) but neither could ever see the other's actual
 * workspace — imports, annotations, statuses, generated code — because there was nowhere shared for the
 * workspace itself to live. A project row in the durable store fixes that: save once, get a link, and
 * everyone with the link is looking at the same screens.
 *
 * The model, in three rules:
 * - The project id is the read capability. 11 random base64url characters, not enumerable, so "anyone
 *   with the link can read" is the sharing model — the same one the studio already uses for handoff links.
 * - Writing needs the project token, returned once at creation and kept by the owner's browser. It is
 *   stored as a sha-256 hash and compared with safeEqual, so a reader can never become a writer by
 *   looking at a response, and a leak of the row is not a leak of the secret.
 * - Every write carries the revision the client last saw. The store only accepts it if that revision is
 *   still current (devready_cas in web/supabase/schema.sql does it in one statement), so a second writer
 *   is refused with the current revision instead of silently replacing the first one's work.
 *
 * Payload policy: structure only. Raster backdrops, embedded data URLs, snapshot trees and each browser's
 * own change log are stripped here rather than trusted to the sender, because every join re-reads the row
 * and because sharing logs between two clients never converges. What a browser then does
 * with a bundle is the browser's business — the studio decodes a shared project through the same
 * validateBundle path as a pasted code, which is where sanitising happens. The caps below (screens, depth,
 * nodes, bytes) exist so a hostile body cannot make this function think for very long or grow a row past
 * what a free Postgres tier should hold.
 */
import crypto from 'node:crypto';
import {
  applyCommonHeaders,
  checkBotGuard,
  checkRateLimit,
  rateScope,
  generateRequestId,
  hashSecret,
  kvCas,
  kvDelete,
  kvGetJson,
  kvGetWithRev,
  kvSetJson,
  logEvent,
  recordMetric,
  safeEqual
} from './_lib/runtime.js';

const PROJECT_ID_RE = /^[A-Za-z0-9_-]{8,20}$/;
const MAX_SCREENS = 24;
const MAX_NODES = 20000;
const MAX_DEPTH = 60;
const MAX_SVG_BYTES = 200 * 1024;
const MAX_PROJECT_BYTES = 3 * 1024 * 1024;
const PROJECT_TTL_SEC = 90 * 24 * 60 * 60; // refreshed on every write: an abandoned workspace drains away
const PRESENCE_TTL_SEC = 45 * 60;
const PRESENCE_ALIVE_SEC = 5 * 60;
const MAX_VIEWERS = 12;

function projectKey(id) {
  return `devready:project:${id}`;
}

function presenceKey(id) {
  return `devready:presence:${id}`;
}

function cleanText(val, maxLen) {
  return typeof val === 'string' ? val.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, maxLen) : '';
}

function newId() {
  return crypto.randomBytes(8).toString('base64url').slice(0, 11);
}

function newToken() {
  return crypto.randomBytes(24).toString('base64url');
}

/**
 * Drop the fields that make a bundle heavy but useless in a shared row, and bound what is left.
 * Returns the cleaned screens plus how many bytes were thrown away, so the response can say so.
 */
function leanScreens(input) {
  const list = Array.isArray(input) ? input.slice(0, MAX_SCREENS) : [];
  let nodes = 0;
  let dropped = 0;
  const walk = (node, depth) => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return null;
    if (depth > MAX_DEPTH || nodes++ > MAX_NODES) return null;
    const out = { ...node };
    for (const heavy of ['screenshot', 'screenshotDataUrl', 'rootSnapshot', 'previewHtml']) {
      if (out[heavy] !== undefined) {
        dropped += typeof out[heavy] === 'string' ? out[heavy].length : 64;
        delete out[heavy];
      }
    }
    if (typeof out.svg === 'string' && out.svg.length > MAX_SVG_BYTES) {
      dropped += out.svg.length - MAX_SVG_BYTES;
      out.svg = out.svg.slice(0, MAX_SVG_BYTES);
    }
    if (Array.isArray(out.children)) {
      const kids = [];
      for (const child of out.children) {
        const next = walk(child, depth + 1);
        if (next) kids.push(next);
      }
      out.children = kids;
    }
    return out;
  };

  const cleaned = [];
  for (const screen of list) {
    if (!screen || typeof screen !== 'object') continue;
    const next = { ...screen };
    // Same list as the layer walk: a screen-level preview or snapshot is exactly as heavy as a layer-level
    // one, and the client's projection (src/lib/sharedProject.ts HEAVY_BUNDLE_FIELDS) strips these three.
    for (const heavy of ['screenshot', 'screenshotDataUrl', 'previewHtml']) {
      if (next[heavy] !== undefined) {
        dropped += typeof next[heavy] === 'string' ? next[heavy].length : 64;
        delete next[heavy];
      }
    }
    const root = walk(next.root, 0);
    if (!root) continue;
    next.root = root;
    // A browser's change log is not workspace state: two people syncing their logs to each other is a
    // conversation with no end, and the snapshots inside it are the heaviest thing in the row. The log
    // stays where it happened; the client's `buildProjectScreen` drops it for the same reason.
    if (next.history !== undefined) {
      dropped += Array.isArray(next.history) ? next.history.length * 256 : 64;
      delete next.history;
    }
    // Assets are the point of the Assets tab, but an embedded PNG is not; keep SVG source, drop bytes.
    if (Array.isArray(next.assets)) {
      next.assets = next.assets.slice(0, 120).map(a => {
        if (!a || typeof a !== 'object') return null;
        if (a.dataUrl !== undefined) dropped += typeof a.dataUrl === 'string' ? a.dataUrl.length : 64;
        const { dataUrl, ...rest } = a;
        if (typeof rest.svg === 'string' && rest.svg.length > MAX_SVG_BYTES) {
          dropped += rest.svg.length - MAX_SVG_BYTES;
          rest.svg = rest.svg.slice(0, MAX_SVG_BYTES);
        }
        return rest;
      }).filter(Boolean);
      if (!next.assets.length) delete next.assets;
    }
    if (typeof next.name === 'string') next.name = cleanText(next.name, 96) || next.name.slice(0, 96);
    next.source = 'shared-project';
    cleaned.push(next);
  }
  return { screens: cleaned, droppedBytes: dropped };
}

async function readPresence(id) {
  const { value } = await kvGetJson(presenceKey(id), '/api/project');
  const now = Date.now();
  const viewers = Array.isArray(value?.viewers)
    ? value.viewers
        .filter(v => v && typeof v.id === 'string' && Number.isFinite(Number(v.lastSeenAt)) && now - Number(v.lastSeenAt) < PRESENCE_ALIVE_SEC * 1000)
        .slice(0, MAX_VIEWERS)
        .map(v => ({ id: String(v.id).slice(0, 48), name: cleanText(v.name, 48) || 'Teammate', lastSeenAt: Number(v.lastSeenAt) }))
    : [];
  return viewers;
}

export default async function handler(req, res) {
  const requestId = generateRequestId();
  const startedAt = Date.now();
  applyCommonHeaders(res, {
    req,
    cors: 'strict',
    methods: 'GET, POST, DELETE, OPTIONS',
    allowHeaders: 'Content-Type',
    requestId
  });

  if (req.method === 'OPTIONS') return res.status(204).end();

  const guard = checkBotGuard(req, { requireTrustedOrigin: true, requireJsonOnWrite: true });
  if (!guard.ok) {
    recordMetric('bot_blocked', 1).catch(() => {});
    return res.status(guard.status).json({ error: guard.error, reason: guard.reason, requestId });
  }

  const method = req.method;
  const body = (method === 'POST' && req.body && typeof req.body === 'object' ? req.body : {}) || {};
  const action = typeof body.action === 'string' ? body.action : '';
  const id = cleanText(req.query?.id ?? body.id, 20);

  // Only `ping` gets a looser ceiling, so only `ping` belongs in the key. Anything else a caller puts in
  // `body.action` used to become part of `devready:rl:project:POST:<that>` — a free way to get a fresh bucket
  // per request and a fresh KV row per guess. See rateScope() in _lib/runtime.js.
  const scope = rateScope(`project:${method}`, action, ['ping']);
  const rlCfg =
    method === 'POST' && action === 'ping'
      ? { limit: 180, windowSec: 60 }
      : method === 'POST'
        ? { limit: 40, windowSec: 60, burstLimit: 12, burstWindowSec: 10, failClosed: true }
        : { limit: 240, windowSec: 60 };
  const rl = await checkRateLimit(req, res, scope, rlCfg);
  if (rl.storeError) {
    return res.status(503).json({ error: 'Workspace service is briefly unavailable — retry in a few seconds.', retryAfterSec: rl.retryAfterSec, requestId });
  }
  if (!rl.allowed) {
    return res.status(429).json({ error: 'Too many workspace requests — slow down slightly.', retryAfterSec: rl.retryAfterSec, requestId });
  }

  if (id && !PROJECT_ID_RE.test(id)) {
    return res.status(400).json({ error: 'Invalid project id', requestId });
  }

  // --- presence: "who else has this open", never a revision bump, so it can sit next to editing ------
  if (method === 'POST' && action === 'ping') {
    if (!id) return res.status(400).json({ error: 'id is required', requestId });
    const me = { id: cleanText(body.viewerId, 48) || 'anonymous', name: cleanText(body.viewerName, 48) || 'Teammate', lastSeenAt: Date.now() };
    try {
      const others = (await readPresence(id)).filter(v => v.id !== me.id);
      const viewers = [me, ...others].slice(0, MAX_VIEWERS);
      await kvSetJson(presenceKey(id), { viewers }, PRESENCE_TTL_SEC, '/api/project');
      return res.status(200).json({ viewers, requestId });
    } catch (err) {
      logEvent('warn', '/api/project', 'presence_error', { requestId, error: err instanceof Error ? err.message : 'unknown' });
      return res.status(500).json({ error: 'Presence unavailable', requestId });
    }
  }

  // --- read: full payload, or just the revision for a cheap poll -------------------------------------
  if (method === 'GET') {
    if (!id) return res.status(400).json({ error: 'id is required', requestId });
    try {
      const metaOnly = req.query?.meta === '1';
      if (metaOnly) {
        const { value, rev, backend, durable, degraded } = await kvGetWithRev(projectKey(id), '/api/project');
        if (!value) return res.status(404).json({ error: 'Workspace not found or expired', backend, durable, requestId });
        return res.status(200).json({
          id,
          name: cleanText(value.name, 96),
          rev,
          screens: Array.isArray(value.screens) ? value.screens.length : 0,
          updatedAt: value.updatedAt || null,
          updatedBy: cleanText(value.updatedBy, 48),
          viewers: await readPresence(id),
          backend,
          durable: durable === true,
          degraded: degraded === true,
          requestId
        });
      }
      const { value, rev, backend, durable, degraded } = await kvGetWithRev(projectKey(id), '/api/project');
      if (!value) return res.status(404).json({ error: 'Workspace not found or expired', backend, durable, requestId });
      return res.status(200).json({
        id,
        name: cleanText(value.name, 96),
        rev,
        screens: Array.isArray(value.screens) ? value.screens : [],
        createdAt: value.createdAt || null,
        updatedAt: value.updatedAt || null,
        updatedBy: cleanText(value.updatedBy, 48),
        viewers: await readPresence(id),
        backend,
        durable: durable === true,
        degraded: degraded === true,
        requestId
      });
    } catch (err) {
      recordMetric('errors', 1).catch(() => {});
      logEvent('error', '/api/project', 'project_read_error', { requestId, error: err instanceof Error ? err.message : 'unknown' });
      return res.status(500).json({ error: 'Failed to load workspace', requestId });
    }
  }

  // --- write: create (no id) or compare-and-swap update (id + token + rev) ---------------------------
  if (method === 'POST') {
    const { screens: lean, droppedBytes } = leanScreens(body.screens);
    if (!lean.length) {
      return res.status(400).json({ error: 'screens is required — send at least one imported screen', requestId });
    }
    const name = cleanText(body.name, 96) || lean[0]?.name || 'Shared workspace';
    const payload = {
      name,
      screens: lean,
      updatedAt: new Date().toISOString(),
      updatedBy: cleanText(body.author, 48) || 'Teammate'
    };
    const serialized = JSON.stringify(payload);
    if (serialized.length > MAX_PROJECT_BYTES) {
      return res.status(413).json({
        error: `A shared workspace is limited to ${Math.round(MAX_PROJECT_BYTES / 1024)} kB of structure (this is ${Math.round(serialized.length / 1024)} kB)`,
        requestId
      });
    }

    try {
      if (!id) {
        const projectId = newId();
        const token = newToken();
        const record = { ...payload, createdAt: payload.updatedAt, tokenHash: hashSecret(token) };
        const written = await kvCas(projectKey(projectId), 0, record, PROJECT_TTL_SEC, '/api/project');
        if (!written.ok) {
          // A collision on 11 random characters is not realistic; if the store says no, say no.
          return res.status(503).json({ error: written.error || 'Workspace store unavailable', requestId });
        }
        recordMetric('workspaces_created', 1).catch(() => {});
        logEvent('info', '/api/project', 'project_created', {
          requestId,
          id: projectId,
          screens: lean.length,
          bytes: serialized.length,
          strippedBytes: droppedBytes,
          backend: written.backend,
          durable: written.durable,
          durationMs: Date.now() - startedAt
        });
        return res.status(201).json({
          id: projectId,
          token,
          rev: written.rev,
          screens: lean.length,
          bytes: serialized.length,
          strippedBytes: droppedBytes,
          backend: written.backend,
          durable: written.durable === true,
          expiresAfter: `${Math.round(PROJECT_TTL_SEC / 86400)} days of inactivity`,
          requestId
        });
      }

      const existing = await kvGetWithRev(projectKey(id), '/api/project');
      if (!existing.value) return res.status(404).json({ error: 'Workspace not found or expired', requestId });
      const token = cleanText(req.headers?.['x-devready-token'] || body.token, 96);
      if (!token || !existing.value.tokenHash || !safeEqual(existing.value.tokenHash, hashSecret(token))) {
        return res.status(403).json({ error: 'This link is read-only — the edit token is required to save', requestId });
      }
      const expectRev = Number.isFinite(Number(body.rev)) ? Math.max(0, Math.floor(Number(body.rev))) : existing.rev;
      const record = { ...payload, createdAt: existing.value.createdAt || null, tokenHash: existing.value.tokenHash };
      const written = await kvCas(projectKey(id), expectRev, record, PROJECT_TTL_SEC, '/api/project');
      if (!written.ok) {
        if (written.error === 'store-unavailable') {
          return res.status(503).json({ error: 'Workspace store unavailable', requestId });
        }
        recordMetric('workspaces_conflicts', 1).catch(() => {});
        return res.status(409).json({
          error: 'Someone saved this workspace first',
          rev: written.conflictRev ?? existing.rev,
          localRev: expectRev,
          serverUpdatedAt: existing.value.updatedAt || null,
          atomic: written.atomic === true,
          requestId
        });
      }
      recordMetric('workspaces_saved', 1).catch(() => {});
      logEvent('info', '/api/project', 'project_updated', {
        requestId,
        id,
        rev: written.rev,
        screens: lean.length,
        bytes: serialized.length,
        strippedBytes: droppedBytes,
        atomic: written.atomic === true,
        backend: written.backend,
        durationMs: Date.now() - startedAt
      });
      return res.status(200).json({
        id,
        rev: written.rev,
        screens: lean.length,
        bytes: serialized.length,
        strippedBytes: droppedBytes,
        backend: written.backend,
        durable: written.durable === true,
        requestId
      });
    } catch (err) {
      recordMetric('errors', 1).catch(() => {});
      logEvent('error', '/api/project', 'project_write_error', { requestId, error: err instanceof Error ? err.message : 'unknown' });
      return res.status(500).json({ error: 'Failed to save workspace', requestId });
    }
  }

  // --- leave: drop presence, and delete only with the token ------------------------------------------
  if (method === 'DELETE') {
    if (!id) return res.status(400).json({ error: 'id is required', requestId });
    try {
      const existing = await kvGetWithRev(projectKey(id), '/api/project');
      if (!existing.value) return res.status(200).json({ deleted: false, alreadyGone: true, requestId });
      const token = cleanText(req.query?.token || body.token, 96);
      if (!token || !safeEqual(existing.value.tokenHash, hashSecret(token))) {
        return res.status(403).json({ error: 'The edit token is required to delete a workspace', requestId });
      }
      const del = await kvDelete(projectKey(id), '/api/project');
      await kvDelete(presenceKey(id), '/api/project');
      if (!del.deleted) {
        // A workspace that reports deleted while its row lives on is both a lie and a leak: the members think they
        // have removed the design, and the id keeps serving it until the TTL.
        recordMetric('project_delete_unconfirmed', 1).catch(() => {});
        logEvent('error', '/api/project', 'project_delete_unconfirmed', { requestId, id, backend: del.backend });
        return res.status(502).json({
          error: 'The workspace could not be deleted right now — it is still reachable. Please try again.',
          reason: del.reason || 'delete_not_confirmed',
          deleted: false,
          retry: true,
          requestId
        });
      }
      recordMetric('workspaces_deleted', 1).catch(() => {});
      return res.status(200).json({ deleted: true, requestId });
    } catch (err) {
      logEvent('error', '/api/project', 'project_delete_error', { requestId, error: err instanceof Error ? err.message : 'unknown' });
      return res.status(500).json({ error: 'Failed to delete workspace', requestId });
    }
  }

  return res.status(405).json({ error: 'Method not allowed', requestId });
}

/** Exported for the regression suite: the caps are the contract, not implementation detail. */
export const __limits = { MAX_SCREENS, MAX_NODES, MAX_DEPTH, MAX_PROJECT_BYTES, PROJECT_TTL_SEC, PRESENCE_ALIVE_SEC };
export const __leanScreens = leanScreens;
