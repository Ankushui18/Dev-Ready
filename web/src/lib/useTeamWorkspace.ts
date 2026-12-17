/**
 * useTeamWorkspace — the orchestration behind the Team workspace panel.
 *
 * It owns four things that interact: a debounced push, a presence ping, a revision poll, and the conflict
 * hold that stops pushing when someone else got there first. Split across App.tsx those timers would be
 * impossible to reason about; here they are one file with one invariant:
 *
 *   baseRevRef is the revision the local screens were last confirmed against. A push always carries it, and
 *   the store accepts a write only if it still matches — so two people never silently overwrite each other.
 *   We adopt the server's copy quietly only when this browser has nothing unsent; otherwise the person is
 *   asked. Nothing here ever auto-retries a rejected write, because "silently rebase onto theirs" is how a
 *   collaboration feature starts eating changes.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DevReadyBundle } from '../types';
import { getSavedAuthorName, saveAuthorName } from './teamSync';
import { mergeHydration } from './boot';
import {
  buildProjectScreens,
  createProject,
  deleteProject,
  fetchProjectCapabilities,
  getViewerId,
  joinProjectIdFromUrl,
  joinProjectTokenFromUrl,
  loadProject,
  loadProjectMeta,
  loadSharedProjectSettings,
  mergeRemoteScreens,
  pingProjectPresence,
  projectionStats,
  projectFingerprint,
  pushProject,
  saveSharedProjectSettings,
  type ProjectViewer,
  type SharedProjectSettings
} from './sharedProject';

/** Long enough that typing a redline note does not hit the store per keystroke, short enough to feel live. */
const PUSH_DEBOUNCE_MS = 2500;
/** Presence TTL on the server is a 5-minute alive window; 20s keeps the chip honest with one tiny POST. */
const BEAT_INTERVAL_MS = 20000;

export interface TeamWorkspaceState {
  enabled: boolean;
  id: string;
  name: string;
  /** Revision the server last confirmed for this device. */
  rev: number;
  durable: boolean;
  backend: string;
  degraded: boolean;
  /** We hold an edit token, so saves are possible from here. */
  editable: boolean;
  saving: boolean;
  dirty: boolean;
  conflict: boolean;
  conflictServerRev: number;
  /** False when the store could not arbitrate atomically — the panel says so, because it changes what to do. */
  atomic: boolean;
  viewers: ProjectViewer[];
  lastSeen: number;
  lastSyncedAt: number;
  bytes: number;
  strippedBytes: number;
  screens: number;
  /** Whose save this copy came from last — the only provenance a link-only workspace has. */
  updatedBy: string;
  error: string | null;
  /**
   * True while a link- or settings-driven join is still in flight. The app keeps its loading veil up for as
   * long as this is set, because a `?p=` reload that paints the built-in sample first has the same defect the
   * IndexedDB restore had — and it is worse here, since the user explicitly asked to open this workspace.
   */
  attaching: boolean;
}

export interface TeamWorkspaceApi {
  state: TeamWorkspaceState;
  settings: SharedProjectSettings | null;
  author: string;
  create: () => Promise<void>;
  pushNow: () => Promise<void>;
  pullNow: () => Promise<void>;
  /** Open a workspace from a pasted link — the same path the ?p= boot uses. */
  join: (link: string) => Promise<void>;
  resolve: (choice: 'theirs' | 'mine') => Promise<void>;
  unlink: () => void;
  remove: () => Promise<void>;
  setAuthor: (name: string) => void;
}

interface Options {
  screens: DevReadyBundle[];
  setScreens: React.Dispatch<React.SetStateAction<DevReadyBundle[]>>;
  notify: (msg: string) => void;
  workspaceName?: string;
  /** Called when a `?p=` link resolved to nothing (expired or deleted), so the app can say so properly. */
  onJoinFailed?: () => void;
}

export function useTeamWorkspace({ screens, setScreens, notify, workspaceName, onJoinFailed }: Options): TeamWorkspaceApi {
  // A ref, because the boot effect must run once and a callback prop recreated every render is not a
  // dependency it can take.
  const onJoinFailedRef = useRef(onJoinFailed);
  onJoinFailedRef.current = onJoinFailed;
  const [settings, setSettings] = useState<SharedProjectSettings | null>(() => loadSharedProjectSettings());
  const [author, setAuthorState] = useState(() => getSavedAuthorName() || 'Teammate');
  const [state, setState] = useState<TeamWorkspaceState>({
    enabled: false,
    id: '',
    name: '',
    rev: 0,
    durable: false,
    backend: 'unknown',
    degraded: false,
    editable: false,
    saving: false,
    dirty: false,
    conflict: false,
    conflictServerRev: 0,
    atomic: true,
    viewers: [],
    lastSeen: 0,
    lastSyncedAt: 0,
    bytes: 0,
    strippedBytes: 0,
    screens: 0,
    updatedBy: '',
    error: null,
    // Set synchronously when there is a workspace to join, so the very first frame is already honest.
    attaching: Boolean(joinProjectIdFromUrl() || loadSharedProjectSettings()?.id)
  });

  const screensRef = useRef(screens);
  screensRef.current = screens;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const authorRef = useRef(author);
  authorRef.current = author;

  const baseRevRef = useRef(settings?.rev || 0);
  const baseFpRef = useRef(settings?.fingerprint || '');
  const inFlightFpRef = useRef('');
  const conflictRef = useRef(false);
  const applyingRemoteRef = useRef(false);
  /** The beat reads the current fingerprint without re-subscribing on every keystroke. */
  const localFpRef = useRef('');

  /** localStorage is the only place the id/token pair lives; keep the ref in step so timers see it at once. */
  const persist = useCallback((next: SharedProjectSettings | null) => {
    settingsRef.current = next;
    setSettings(next);
    saveSharedProjectSettings(next);
  }, []);

  const fingerprintOf = useCallback((list: DevReadyBundle[]) => projectFingerprint(buildProjectScreens(list)), []);

  const dropLinkParams = useCallback(() => {
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete('p');
      if (/^#k=/.test(url.hash)) url.hash = '';
      window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
    } catch {
      /* a sandboxed iframe may refuse replaceState; the workspace is already loaded, so say nothing */
    }
  }, []);

  /** Put a server copy into local state and re-anchor the fingerprint on *that* value. */
  const applyRemote = useCallback(
    (
      incoming: DevReadyBundle[],
      rev: number,
      meta: { updatedAt?: string | null; updatedBy?: string; announce?: string }
    ) => {
      // mergeHydration rather than a replace, so a transfer that landed while this read was in flight
      // survives it — the read only knows what the row held when it started.
      const merged = mergeHydration(screensRef.current, mergeRemoteScreens(screensRef.current, incoming));
      applyingRemoteRef.current = true;
      setScreens(merged);
      screensRef.current = merged;
      baseFpRef.current = fingerprintOf(merged);
      baseRevRef.current = rev;
      conflictRef.current = false;
      const next = settingsRef.current;
      if (next) persist({ ...next, rev, fingerprint: baseFpRef.current });
      setState(prev => ({
        ...prev,
        rev,
        conflict: false,
        conflictServerRev: 0,
        dirty: false,
        screens: merged.length,
        updatedBy: meta.updatedBy || prev.updatedBy,
        lastSyncedAt: meta.updatedAt ? Date.parse(meta.updatedAt) || Date.now() : Date.now(),
        error: null
      }));
      // Adopting someone else's save silently would move the canvas under the cursor without explanation.
      if (meta.announce) notify(meta.announce);
      window.setTimeout(() => {
        applyingRemoteRef.current = false;
      }, 0);
    },
    [fingerprintOf, persist, setScreens]
  );

  /**
   * Read a workspace into local state. Used by the ?p= boot path *and* by pasting a link, because a URL
   * that went through Slack or a ticket often arrives mangled enough that auto-detection will not fire.
   */
  const attach = useCallback(
    async (rawId: string, rawToken: string, opts?: { announce?: string }) => {
      const id = (rawId || '').trim().replace(/[^A-Za-z0-9_-]/g, '');
      if (!/^[A-Za-z0-9_-]{8,20}$/.test(id)) {
        setState(prev => ({ ...prev, error: 'That does not look like a workspace link — it should contain ?p=<id>.' }));
        return false;
      }
      const before = settingsRef.current;
      const sameWorkspace = before?.id === id;
      persist({
        id,
        token: rawToken || (sameWorkspace ? before?.token || '' : ''),
        rev: sameWorkspace ? before?.rev || 0 : 0,
        name: sameWorkspace ? before?.name || '' : '',
        enabled: true,
        fingerprint: sameWorkspace ? before?.fingerprint || '' : ''
      });
      const heldToken = rawToken || (sameWorkspace ? before?.token || '' : '');
      setState(s => ({ ...s, enabled: true, id, editable: !!heldToken, error: null }));
      let payload;
      try {
        payload = await loadProject(id);
      } catch (err) {
        setState(s => ({ ...s, error: err instanceof Error ? err.message : 'Could not reach the workspace.' }));
        return false;
      }
      if (!payload) {
        persist(null);
        setState(s => ({ ...s, enabled: false, id: '', error: null }));
        notify('That shared workspace has expired or been deleted.');
        return false;
      }
      baseRevRef.current = payload.rev;
      conflictRef.current = false;
      applyRemote(payload.screens || [], payload.rev, { updatedAt: payload.updatedAt, updatedBy: payload.updatedBy });
      const live = settingsRef.current;
      if (live) persist({ ...live, name: payload.name || live.name, rev: payload.rev, fingerprint: baseFpRef.current });
      const here = (payload.viewers || []).length;
      setState(s => ({
        ...s,
        enabled: true,
        id,
        name: payload.name || '',
        rev: payload.rev,
        screens: (payload.screens || []).length,
        viewers: payload.viewers || [],
        backend: payload.backend || s.backend,
        degraded: payload.degraded === true,
        lastSeen: payload.viewers.reduce((max, v) => Math.max(max, v.lastSeenAt || 0), 0),
        lastSyncedAt: payload.updatedAt ? Date.parse(payload.updatedAt) || Date.now() : s.lastSyncedAt
      }));
      notify(
        opts?.announce ||
          `Opened the shared workspace · ${payload.screens.length} screens${here > 1 ? ` · ${here} people here` : ''}`
      );
      return true;
    },
    [applyRemote, notify, persist]
  );

  const settleAttach = useCallback(() => setState(prev => (prev.attaching ? { ...prev, attaching: false } : prev)), []);

  const push = useCallback(
    async (opts?: { force?: boolean; ontoRev?: number }) => {
      const cfg = settingsRef.current;
      if (!cfg?.id || !cfg.token) return;
      if (conflictRef.current && !opts?.force) return;
      const stats = projectionStats(screensRef.current);
      const projection = stats.projection;
      const fp = stats.fingerprint;
      if (fp === baseFpRef.current && !opts?.force) {
        setState(prev => (prev.dirty ? { ...prev, dirty: false } : prev));
        return;
      }
      if (inFlightFpRef.current === fp) return;
      inFlightFpRef.current = fp;
      setState(prev => ({ ...prev, saving: true, error: null }));
      const outcome = await pushProject({
        id: cfg.id,
        token: cfg.token,
        rev: opts?.ontoRev ?? baseRevRef.current,
        name: workspaceName || cfg.name || projection[0]?.name || 'Shared workspace',
        screens: screensRef.current,
        author: authorRef.current
      });
      inFlightFpRef.current = '';
      // What stayed behind = what this browser refused to send + whatever the server still had to trim.
      const keptBytes = stats.keptLocalBytes + (outcome.kind === 'saved' ? outcome.strippedBytes || 0 : 0);

      if (outcome.kind === 'saved') {
        baseRevRef.current = outcome.rev;
        baseFpRef.current = fp;
        conflictRef.current = false;
        const live = settingsRef.current;
        if (live) persist({ ...live, rev: outcome.rev, fingerprint: fp, lastSyncedAt: Date.now() });
        setState(prev => ({
          ...prev,
          saving: false,
          dirty: false,
          conflict: false,
          conflictServerRev: 0,
          rev: outcome.rev,
          bytes: outcome.bytes || prev.bytes,
          strippedBytes: keptBytes,
          screens: outcome.screens || projection.length,
          lastSyncedAt: Date.now()
        }));
        return;
      }
      setState(prev => ({ ...prev, saving: false }));
      if (outcome.kind === 'conflict') {
        conflictRef.current = true;
        setState(prev => ({ ...prev, conflict: true, conflictServerRev: outcome.serverRev, rev: outcome.serverRev, atomic: outcome.atomic }));
        notify('Someone saved this workspace first — pick which version this browser follows.');
        return;
      }
      if (outcome.kind === 'forbidden') {
        const live = settingsRef.current;
        if (live) persist({ ...live, token: '' });
        setState(prev => ({ ...prev, editable: false, error: 'This device no longer holds the edit link — the workspace is read-only here.' }));
        return;
      }
      if (outcome.kind === 'gone') {
        const live = settingsRef.current;
        if (live) persist({ ...live, id: '', token: '' });
        setState(prev => ({ ...prev, enabled: false, conflict: false, error: null }));
        notify('That shared workspace has expired or been deleted.');
        return;
      }
      setState(prev => ({
        ...prev,
        error:
          outcome.kind === 'too-big'
            ? 'Too much to share at once — 3 MB after previews are stripped. Remove a screen and save again.'
            : outcome.message
      }));
    },
    [notify, persist, workspaceName]
  );

  /* ── bootstrap: join from a link, or re-attach to the workspace saved here ─── */
  const bootedRef = useRef(false);
  useEffect(() => {
    if (bootedRef.current) return;
    bootedRef.current = true;
    let cancelled = false;
    (async () => {
      try {
        const caps = await fetchProjectCapabilities();
        if (cancelled) return;
        setState(prev => ({ ...prev, durable: caps.durable, backend: caps.backend }));

        const joinId = joinProjectIdFromUrl();
        const joinToken = joinProjectTokenFromUrl();
        let cfg = settingsRef.current;
        if (joinId && (joinId !== cfg?.id || (joinToken && joinToken !== cfg?.token))) {
          // Same id, new fragment: the creator re-sent an edit link, so upgrade read-only to editable.
          cfg = {
            id: joinId,
            token: joinToken || (joinId === cfg?.id ? cfg?.token || '' : ''),
            rev: joinId === cfg?.id ? cfg?.rev || 0 : 0,
            name: joinId === cfg?.id ? cfg?.name || '' : '',
            enabled: true,
            fingerprint: joinId === cfg?.id ? cfg?.fingerprint || '' : ''
          };
          persist(cfg);
        }
        const id = cfg?.id;
        if (!id) return;
        setState(prev => ({ ...prev, enabled: cfg?.enabled !== false, id, editable: !!cfg?.token, name: cfg?.name || '' }));

        const ok = await attach(id, cfg?.token || '', {
          announce: joinId ? `Joined the shared workspace · ${id}` : undefined
        });
        if (ok && joinId) dropLinkParams();
        // A link that resolves to nothing must not leave the app sitting on a design that is not yours.
        if (!ok && joinId) onJoinFailedRef.current?.();
      } finally {
        // One place lifts the veil, including on a throw: an app stranded on "Opening your workspace…"
        // is worse than the one-frame flash the veil exists to hide. `settleAttach` is a no-op once
        // settled, so neither early return nor a failure path can leave it up.
        settleAttach();
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ── autosave ─────────────────────────────────────────────────────────────── */
  const localFp = useMemo(() => fingerprintOf(screens), [screens, fingerprintOf]);
  localFpRef.current = localFp;
  useEffect(() => {
    if (!state.enabled || !settings?.token) return;
    const dirty = localFp !== baseFpRef.current;
    setState(prev => (prev.dirty === dirty ? prev : { ...prev, dirty }));
    if (!dirty || conflictRef.current || applyingRemoteRef.current) return;
    const t = setTimeout(() => void push(), PUSH_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [localFp, push, settings?.token, state.enabled]);

  /* ── the beat: presence for the chip, meta for everyone else's saves ───────── */
  useEffect(() => {
    if (!state.enabled) return;
    let alive = true;
    const beat = async () => {
      const cfg = settingsRef.current;
      if (!cfg?.id) return;
      const viewerId = getViewerId();
      const viewers = await pingProjectPresence(cfg.id, { id: viewerId, name: authorRef.current });
      if (!alive) return;
      if (viewers) {
        setState(prev => ({
          ...prev,
          viewers,
          lastSeen: viewers.reduce((max, v) => (v.id === viewerId ? max : Math.max(max, v.lastSeenAt || 0)), prev.lastSeen)
        }));
      }
      let meta;
      try {
        meta = await loadProjectMeta(cfg.id);
      } catch {
        return; // transient; the next beat retries. A read-only presence ping should never look like an outage.
      }
      if (!alive || !meta) {
        if (alive && !meta) {
          persist(null);
          setState(prev => ({ ...prev, enabled: false, id: '', error: null }));
          notify('This shared workspace was deleted or expired.');
        }
        return;
      }
      setState(prev => ({ ...prev, backend: meta.backend || prev.backend, degraded: meta.degraded === true, screens: meta.screens, name: meta.name || prev.name }));
      if (meta.rev === baseRevRef.current) return;
      const mineUns = localFpRef.current !== baseFpRef.current;
      if (mineUns && cfg.token) {
        // We have unsent edits and the row moved: stop, ask. Do not push into it.
        if (!conflictRef.current) {
          conflictRef.current = true;
          setState(prev => ({ ...prev, conflict: true, conflictServerRev: meta.rev, rev: meta.rev }));
          notify('Someone saved while you were editing — choose whose version to follow.');
        }
        return;
      }
      try {
        const full = await loadProject(cfg.id);
        if (!alive || !full) return;
        applyRemote(full.screens || [], full.rev, {
          updatedAt: full.updatedAt,
          updatedBy: full.updatedBy,
          announce: `Rev ${full.rev}${full.updatedBy ? ` from ${full.updatedBy}` : ''} applied`
        });
      } catch {
        /* next beat tries again */
      }
    };
    void beat();
    const timer = setInterval(() => void beat(), BEAT_INTERVAL_MS);
    // Hiding the tab is the last safe moment to flush — after this the browser may freeze us mid-edit.
    const onVisible = () => {
      if (document.visibilityState === 'visible') void beat();
      else if (localFpRef.current !== baseFpRef.current && settingsRef.current?.token) void push({ force: true });
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [state.enabled, applyRemote, notify, persist, push]);

  /* ── actions ──────────────────────────────────────────────────────────────── */
  const create = useCallback(async () => {
    const stats = projectionStats(screensRef.current);
    const projection = stats.projection;
    if (!projection.length) {
      setState(prev => ({ ...prev, error: 'Import a screen first — there is nothing to share yet.' }));
      return;
    }
    setState(prev => ({ ...prev, saving: true, error: null }));
    try {
      const created = await createProject({
        name: workspaceName || projection[0]?.name || 'Shared workspace',
        screens: screensRef.current,
        author: authorRef.current
      });
      const fp = stats.fingerprint;
      baseRevRef.current = created.rev;
      baseFpRef.current = fp;
      conflictRef.current = false;
      persist({
        id: created.id,
        token: created.token,
        rev: created.rev,
        name: workspaceName || projection[0]?.name || 'Shared workspace',
        enabled: true,
        fingerprint: fp,
        lastSyncedAt: Date.now()
      });
      setState(prev => ({
        ...prev,
        saving: false,
        enabled: true,
        id: created.id,
        editable: true,
        durable: created.durable || prev.durable,
        rev: created.rev,
        conflict: false,
        conflictServerRev: 0,
        dirty: false,
        bytes: created.bytes || 0,
        strippedBytes: stats.keptLocalBytes + (created.strippedBytes || 0),
        screens: projection.length,
        lastSyncedAt: Date.now()
      }));
      notify(created.durable ? 'Workspace shared — the link works from any device.' : 'Workspace shared on this instance only — no durable store is configured.');
    } catch (err) {
      setState(prev => ({ ...prev, saving: false, error: err instanceof Error ? err.message : 'Could not create the shared workspace.' }));
    }
  }, [notify, persist, workspaceName]);

  const pullNow = useCallback(async () => {
    const cfg = settingsRef.current;
    if (!cfg?.id) return;
    setState(prev => ({ ...prev, saving: true }));
    try {
      const payload = await loadProject(cfg.id);
      setState(prev => ({ ...prev, saving: false }));
      if (!payload) {
        persist(null);
        setState(prev => ({ ...prev, enabled: false, id: '' }));
        notify('That shared workspace no longer exists.');
        return;
      }
      applyRemote(payload.screens || [], payload.rev, { updatedAt: payload.updatedAt, updatedBy: payload.updatedBy });
      notify(`Reloaded rev ${payload.rev}`);
    } catch (err) {
      setState(prev => ({ ...prev, saving: false, error: err instanceof Error ? err.message : 'Could not reach the workspace.' }));
    }
  }, [applyRemote, notify, persist]);

  const resolve = useCallback(
    async (choice: 'theirs' | 'mine') => {
      conflictRef.current = false;
      setState(prev => ({ ...prev, conflict: false, conflictServerRev: 0 }));
      if (choice === 'theirs') {
        await pullNow();
        return;
      }
      // "Keep mine" still has to go through the revision check: re-read where the server is, re-anchor on
      // that, and push. If we lose the race again by microseconds, the conflict card comes back — which is
      // the correct answer, not a bug.
      const cfg = settingsRef.current;
      try {
        const meta = cfg?.id ? await loadProjectMeta(cfg.id) : null;
        if (meta) {
          baseRevRef.current = meta.rev;
          const live = settingsRef.current;
          if (live) persist({ ...live, rev: meta.rev });
        }
      } catch {
        /* push against what we have; the server will refuse if it is stale */
      }
      baseFpRef.current = '';
      await push({ force: true });
    },
    [notify, persist, pullNow, push]
  );

  const unlink = useCallback(() => {
    conflictRef.current = false;
    persist(null);
    setState(prev => ({ ...prev, enabled: false, id: '', editable: false, conflict: false, viewers: [], error: null }));
    notify('Stopped sharing on this device — your local copy is untouched.');
  }, [notify, persist]);

  const remove = useCallback(async () => {
    const cfg = settingsRef.current;
    if (!cfg?.id) {
      unlink();
      return;
    }
    const deleted = cfg.token ? await deleteProject(cfg.id, cfg.token) : false;
    unlink();
    notify(deleted ? 'Shared workspace deleted for everyone.' : 'Unlinked this device. The creator still has to delete it.');
  }, [notify, unlink]);

  const setAuthor = useCallback(
    (name: string) => {
      const clean = name.trim().slice(0, 48) || 'Teammate';
      authorRef.current = clean;
      setAuthorState(clean);
      saveAuthorName(clean);
    },
    []
  );

  const join = useCallback(
    async (link: string) => {
      // Accept the whole pasted URL rather than demanding the id: people copy from a browser bar or a chat
      // message, and the edit token sits in the fragment — the one part a link renderer likes to strip.
      // `token` keeps its empty initializer because the catch path leaves it unset; `id` does not,
      // so an empty string here was a value no code path could ever read.
      let id: string;
      let token = '';
      try {
        const url = new URL(link.trim(), window.location.origin);
        id = url.searchParams.get('p') || '';
        token = new URLSearchParams(url.hash.replace(/^#/, '')).get('k') || '';
      } catch {
        id = link.trim();
      }
      if (!id) {
        setState(prev => ({ ...prev, error: "Paste a teammate's workspace link — it contains ?p=…" }));
        return;
      }
      await attach(id, token);
    },
    [attach]
  );

  return {
    state,
    settings,
    author,
    join,
    create,
    pushNow: () => push({ force: true }),
    pullNow,
    resolve,
    unlink,
    remove,
    setAuthor
  };
}
