/**
 * Shared team workspaces — the client half of /api/project.
 *
 * The studio's screens live in IndexedDB, so a workspace is one person's browser unless something holds a
 * copy for everybody. This module talks to that something: create a project, push the lean structure of
 * the workspace, poll a revision number, and merge what came back.
 *
 * Two rules here are what keep the feature calm in use:
 *
 * 1. **What we send is what we fingerprint.** Every push carries the projection from `buildProjectScreens`,
 *    and the local change detection hashes that same projection. So a screen that differs from the shared
 *    copy only in its PNG backdrop or its diff snapshots — both local-only, both stripped before sending —
 *    never looks "dirty", and applying someone else's update never bounces straight back into a push. A
 *    regression test pins the client projection against the server's, because if those two ever drift the
 *    two browsers start shouting at each other.
 *
 * 2. **A write is never blind.** Every push carries the revision it was based on; the server accepts it
 *    only while that revision is still current and answers 409 with the real one. On a conflict this module
 *    stops (it does not retry, and it does not overwrite) and hands the choice to the UI: take theirs, or
 *    rebase onto their revision and send again.
 */
import type { DevReadyBundle } from '../types';

const SETTINGS_KEY = 'devready-shared-project-settings-v1';
const VIEWER_KEY = 'devready-shared-project-viewer-v1';

export interface SharedProjectSettings {
  id: string;
  /** The edit token, returned once at creation and kept only in this browser. */
  token?: string;
  rev: number;
  name: string;
  enabled: boolean;
  lastSyncedAt?: number;
  /** Fingerprint of the projection last sent or received — see rule 1 above. */
  fingerprint?: string;
}

export interface ProjectViewer {
  id: string;
  name: string;
  lastSeenAt: number;
}

export interface ProjectMeta {
  id: string;
  name: string;
  rev: number;
  screens: number;
  updatedAt: string | null;
  updatedBy: string;
  viewers: ProjectViewer[];
  backend: string;
  durable: boolean;
  degraded?: boolean;
}

export interface ProjectPayload extends Omit<ProjectMeta, 'screens'> {
  screens: DevReadyBundle[];
}

export interface ProjectCapabilities {
  /** Can the deployment keep a workspace between requests? Without this, sharing is disabled in the UI. */
  durable: boolean;
  backend: string;
  checkedAt: number;
}

export type PushOutcome =
  | { kind: 'saved'; rev: number; bytes: number; strippedBytes: number; screens: number; durable: boolean }
  | { kind: 'conflict'; serverRev: number; atomic: boolean }
  | { kind: 'forbidden' }
  | { kind: 'gone' }
  | { kind: 'too-big'; message: string }
  | { kind: 'error'; message: string };

const HEAVY_BUNDLE_FIELDS = ['screenshot', 'screenshotDataUrl', 'previewHtml'];
const HEAVY_LAYER_FIELDS = ['screenshot', 'screenshotDataUrl', 'rootSnapshot', 'previewHtml'];
const MAX_SVG_BYTES = 200 * 1024;

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) }
  });
  const text = await res.text();
  const data = text ? (JSON.parse(text) as T & { error?: string }) : ({} as T);
  if (!res.ok) {
    const err = new Error((data as { error?: string }).error || `Request failed (${res.status})`);
    (err as Error & { status?: number }).status = res.status;
    (err as Error & { data?: unknown }).data = data;
    throw err;
  }
  return data;
}

/**
 * The projection a shared workspace is made of: structure, tokens, annotations, vectors — and nothing
 * that only ever mattered on the sender's screen (raster, snapshots, each browser's own change log).
 * Mirrors the server's strip list on purpose; keep the two in step (web/api/project.js `leanScreens`) and
 * the pinning test will complain if you don't.
 */
function leanLayer(node: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...node };
  for (const field of HEAVY_LAYER_FIELDS) delete out[field];
  const svg = out.svg;
  if (typeof svg === 'string' && svg.length > MAX_SVG_BYTES) out.svg = svg.slice(0, MAX_SVG_BYTES);
  if (Array.isArray(out.children)) {
    out.children = (out.children as unknown[]).filter(c => c && typeof c === 'object').map(c => leanLayer(c as Record<string, unknown>));
  }
  return out;
}

export function buildProjectScreen(bundle: DevReadyBundle): DevReadyBundle {
  const next: Record<string, unknown> = { ...bundle };
  for (const field of HEAVY_BUNDLE_FIELDS) delete next[field];
  next.root = leanLayer(bundle.root as unknown as Record<string, unknown>);
  // Each browser keeps its own change log ("re-imported from Figma", "previous snapshot before this
  // paste"), and a shared row that carried it would be a conversation between two clients about whose log
  // is right. Current state travels; the log stays local.
  delete next.history;
  if (Array.isArray(bundle.assets)) {
    const assets = bundle.assets.slice(0, 120).map(asset => {
      const nextAsset: Record<string, unknown> = { ...(asset as unknown as Record<string, unknown>) };
      delete nextAsset.dataUrl;
      if (typeof nextAsset.svg === 'string' && nextAsset.svg.length > MAX_SVG_BYTES) {
        nextAsset.svg = (nextAsset.svg as string).slice(0, MAX_SVG_BYTES);
      }
      return nextAsset;
    });
    if (assets.length) next.assets = assets;
    else delete next.assets;
  }
  next.source = 'shared-project';
  return next as unknown as DevReadyBundle;
}

export function buildProjectScreens(screens: DevReadyBundle[]): DevReadyBundle[] {
  return screens.map(buildProjectScreen);
}

/** FNV-1a over the projection. Not a security hash — a "did anything that travels change" check. */
export function projectFingerprint(screens: DevReadyBundle[]): string {
  return hashJson(screens);
}

function hashJson(value: unknown): string {
  const text = JSON.stringify(value);
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${text.length.toString(36)}-${h.toString(36)}`;
}

export interface ProjectionStats {
  /** Exactly what will be sent. */
  projection: DevReadyBundle[];
  fingerprint: string;
  /** Bytes of the projected payload. */
  bytes: number;
  /** Bytes the projection refused to carry — the preview PNG, the snapshots, this browser's own log. */
  keptLocalBytes: number;
}

/**
 * One pass for "what would a save look like", so the UI can say how much stayed behind without re-walking the
 * tree. The server also reports what *it* stripped; a well-behaved client strips first and makes that zero,
 * which is why the number has to be measured here as well — otherwise the panel promises a figure it never
 * has and quietly shows 0.
 */
export function projectionStats(screens: DevReadyBundle[]): ProjectionStats {
  const projection = buildProjectScreens(screens);
  const sent = JSON.stringify(projection);
  const raw = JSON.stringify(screens);
  return {
    projection,
    fingerprint: hashJson(projection),
    bytes: sent.length,
    keptLocalBytes: Math.max(0, raw.length - sent.length)
  };
}

export function loadSharedProjectSettings(): SharedProjectSettings | null {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SharedProjectSettings;
    if (!parsed || typeof parsed.id !== 'string' || !parsed.id) return null;
    return { ...parsed, rev: Number(parsed.rev) || 0, enabled: parsed.enabled !== false };
  } catch {
    return null;
  }
}

export function saveSharedProjectSettings(settings: SharedProjectSettings | null): void {
  try {
    if (!settings) localStorage.removeItem(SETTINGS_KEY);
    else localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // private mode: sharing simply stays per-session
  }
}

/** A stable per-browser id, so presence counts tabs rather than guessing at accounts. */
export function getViewerId(): string {
  try {
    const saved = localStorage.getItem(VIEWER_KEY);
    if (saved) return saved;
    const fresh = `v-${Math.random().toString(36).slice(2, 8)}${Date.now().toString(36).slice(-4)}`;
    localStorage.setItem(VIEWER_KEY, fresh);
    return fresh;
  } catch {
    return 'v-anon';
  }
}

export function joinProjectIdFromUrl(): string | null {
  try {
    const url = new URL(window.location.href);
    const id = url.searchParams.get('p');
    return id && /^[A-Za-z0-9_-]{8,20}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

/** The edit token rides in the URL fragment so it never reaches a server log or a Referer header. */
export function joinProjectTokenFromUrl(): string | null {
  try {
    const hash = new URL(window.location.href).hash.replace(/^#/, '');
    const token = new URLSearchParams(hash).get('k');
    return token && token.length >= 16 ? token : null;
  } catch {
    return null;
  }
}

let capabilitiesCache: ProjectCapabilities | null = null;

export async function fetchProjectCapabilities(force = false): Promise<ProjectCapabilities> {
  if (capabilitiesCache && !force && Date.now() - capabilitiesCache.checkedAt < 5 * 60 * 1000) return capabilitiesCache;
  try {
    const data = await request<{
      storage?: { backend?: string };
      features?: { durableCloudStorage?: boolean };
    }>('/api/health');
    const capabilities: ProjectCapabilities = {
      durable: data.features?.durableCloudStorage === true,
      backend: data.storage?.backend || 'memory',
      checkedAt: Date.now()
    };
    capabilitiesCache = capabilities;
    return capabilities;
  } catch {
    return { durable: false, backend: 'unknown', checkedAt: 0 };
  }
}

export async function loadProject(id: string): Promise<ProjectPayload | null> {
  try {
    const data = await request<ProjectPayload & { requestId?: string }>(`/api/project?id=${encodeURIComponent(id)}`);
    return { ...data, screens: Array.isArray(data.screens) ? data.screens : [] };
  } catch (err) {
    if ((err as { status?: number }).status === 404) return null;
    throw err;
  }
}

export async function loadProjectMeta(id: string): Promise<ProjectMeta | null> {
  try {
    return await request<ProjectMeta & { requestId?: string }>(`/api/project?id=${encodeURIComponent(id)}&meta=1`);
  } catch (err) {
    if ((err as { status?: number }).status === 404) return null;
    throw err;
  }
}

export interface CreateProjectInput {
  name: string;
  screens: DevReadyBundle[];
  author: string;
}

export async function createProject(input: CreateProjectInput): Promise<{ id: string; token: string; rev: number; bytes: number; strippedBytes: number; durable: boolean }> {
  const screens = buildProjectScreens(input.screens);
  const data = await request<{ id: string; token: string; rev: number; bytes: number; strippedBytes: number; durable: boolean }>('/api/project', {
    method: 'POST',
    body: JSON.stringify({ name: input.name, screens, author: input.author })
  });
  return data;
}

export interface PushProjectInput {
  id: string;
  token?: string;
  rev: number;
  name: string;
  screens: DevReadyBundle[];
  author: string;
}

export async function pushProject(input: PushProjectInput): Promise<PushOutcome> {
  try {
    const data = await request<{ rev: number; bytes: number; strippedBytes: number; screens: number; durable: boolean }>('/api/project', {
      method: 'POST',
      body: JSON.stringify({
        id: input.id,
        token: input.token,
        rev: input.rev,
        name: input.name,
        screens: buildProjectScreens(input.screens),
        author: input.author
      })
    });
    return {
      kind: 'saved',
      rev: data.rev,
      bytes: data.bytes,
      strippedBytes: data.strippedBytes,
      screens: data.screens,
      durable: data.durable === true
    };
  } catch (err) {
    const status = (err as { status?: number }).status;
    if (status === 409) {
      const data = (err as { data?: { rev?: number; atomic?: boolean } }).data || {};
      return { kind: 'conflict', serverRev: Number(data.rev) || 0, atomic: data.atomic === true };
    }
    if (status === 403) return { kind: 'forbidden' };
    if (status === 404 || status === 413) {
      const message = err instanceof Error ? err.message : 'The workspace could not be saved';
      return status === 413 ? { kind: 'too-big', message } : { kind: 'gone' };
    }
    return { kind: 'error', message: err instanceof Error ? err.message : 'The workspace could not be saved' };
  }
}

export async function pingProjectPresence(id: string, viewer: { id: string; name: string }): Promise<ProjectViewer[] | null> {
  try {
    const data = await request<{ viewers?: ProjectViewer[] }>('/api/project', {
      method: 'POST',
      body: JSON.stringify({ action: 'ping', id, viewerId: viewer.id, viewerName: viewer.name })
    });
    return Array.isArray(data.viewers) ? data.viewers : [];
  } catch {
    // Presence is the least important thing on the page; never surface it as an error.
    return null;
  }
}

export async function deleteProject(id: string, token: string): Promise<boolean> {
  try {
    await request<{ deleted?: boolean }>(`/api/project?id=${encodeURIComponent(id)}&token=${encodeURIComponent(token)}`, { method: 'DELETE' });
    return true;
  } catch {
    return false;
  }
}

/**
 * Fold a remote workspace into the local one. A screen we already have keeps its local-only extras (the
 * PNG backdrop, the snapshot trees) because the shared copy never carried them — and the fingerprint is
 * computed on the projection, so keeping them cannot schedule a push.
 */
export function mergeRemoteScreens(local: DevReadyBundle[], remote: DevReadyBundle[]): DevReadyBundle[] {
  const byId = new Map(local.map(s => [s.id, s]));
  const merged = remote.map(s => {
    const mine = byId.get(s.id);
    if (!mine) return s;
    return {
      ...s,
      screenshotDataUrl: s.screenshotDataUrl ?? mine.screenshotDataUrl,
      annotations: s.annotations ?? mine.annotations,
      // the log is local-only by design (see buildProjectScreen), so a join never rewrites it
      history: mine.history,
      assets: s.assets?.length ? s.assets : mine.assets
    };
  });
  const remoteIds = new Set(remote.map(s => s.id));
  const onlyLocal = local.filter(s => !remoteIds.has(s.id));
  return [...merged, ...onlyLocal];
}
