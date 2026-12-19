import type { ScreenStatus, TeamComment } from '../types';

export interface TeamSyncState {
  room: string;
  status: ScreenStatus | null;
  updatedAt: string | null;
  updatedBy: string | null;
  comments: TeamComment[];
  /** Which store answered: two durable ones, one per-instance, one offline-only. */
  backend: 'upstash' | 'supabase' | 'memory' | 'local';
  syncNotice?: string;
}

/**
 * Keeps an older room read from overwriting a status the user has just changed locally. A read is only allowed
 * to apply its status if no local status write began or finished since that read started, and no write is still
 * in flight. Counts rather than a boolean keep overlapping status updates safe.
 */
export function createStatusSyncGuard() {
  const revisions = new Map<string, number>();
  const pendingWrites = new Map<string, number>();
  const revisionFor = (room: string) => revisions.get(room) || 0;
  const bump = (room: string) => revisions.set(room, revisionFor(room) + 1);

  return {
    beginRead(room: string): number {
      return revisionFor(room);
    },
    canApplyRead(room: string, revision: number): boolean {
      return revisionFor(room) === revision && (pendingWrites.get(room) || 0) === 0;
    },
    beginWrite(room: string): void {
      pendingWrites.set(room, (pendingWrites.get(room) || 0) + 1);
      bump(room);
    },
    finishWrite(room: string): void {
      const pending = pendingWrites.get(room) || 0;
      if (pending <= 1) pendingWrites.delete(room);
      else pendingWrites.set(room, pending - 1);
      bump(room);
    }
  };
}

/** Anything the server says is not durable is treated as memory: the UI only cares about that split. */
function normalizeSyncBackend(backend: unknown): TeamSyncState['backend'] {
  return backend === 'upstash' || backend === 'supabase' ? backend : 'memory';
}

const AUTHOR_STORAGE_KEY = 'devready-team-author-v1';
const LOCAL_COMMENTS_PREFIX = 'devready-sync-cache:';

export function getSavedAuthorName(): string {
  try {
    return localStorage.getItem(AUTHOR_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

export function saveAuthorName(name: string): void {
  try {
    const clean = name.trim().slice(0, 48);
    if (clean) localStorage.setItem(AUTHOR_STORAGE_KEY, clean);
    else localStorage.removeItem(AUTHOR_STORAGE_KEY);
  } catch {
    // ignore
  }
}

const ROOM_SALT_KEY = 'devready-sync-room-salt-v1';

/**
 * `/api/sync` has no accounts, so the room id is the only thing that says "this thread is yours" — a room derived
 * purely from a typed screen name ("scr-design-1") was enumerable, and the same string ships in exported code and
 * ZIPs. Local screens therefore carry a per-device random tail: stable across reloads, long enough that guessing
 * somebody else's room is not a thing you can do with a word list. Shared links need none, because their handoff
 * code is already 12–16 random characters.
 */
function roomSalt(screenId: string): string {
  let map: Record<string, string>;
  try {
    map = JSON.parse(localStorage.getItem(ROOM_SALT_KEY) || '{}') as Record<string, string>;
  } catch {
    map = {};
  }
  if (!map[screenId]) {
    const bytes = new Uint8Array(9);
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
    }
    map[screenId] = Array.from(bytes)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    try {
      localStorage.setItem(ROOM_SALT_KEY, JSON.stringify(map));
    } catch {
      // A private-mode browser just means a fresh room per session: still unguessable, just not durable.
    }
  }
  return map[screenId];
}

/** Stable sync room key for a screen or shared ?s= link */
export function makeSyncRoomId(screenId: string, shareId?: string | null): string {
  if (shareId && /^[A-Za-z0-9_-]{4,32}$/.test(shareId)) {
    return `share-${shareId}`;
  }
  const clean = screenId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40);
  return `scr-${clean || 'screen'}-${roomSalt(screenId)}`;
}

function readLocalCache(room: string): TeamSyncState {
  try {
    const raw = localStorage.getItem(LOCAL_COMMENTS_PREFIX + room);
    if (raw) {
      const parsed = JSON.parse(raw) as TeamSyncState;
      return { ...parsed, room, backend: 'local' };
    }
  } catch {
    // ignore
  }
  return {
    room,
    status: null,
    updatedAt: null,
    updatedBy: null,
    comments: [],
    backend: 'local'
  };
}

function writeLocalCache(state: TeamSyncState): void {
  try {
    localStorage.setItem(LOCAL_COMMENTS_PREFIX + state.room, JSON.stringify(state));
  } catch {
    // ignore
  }
}

export async function fetchTeamSync(room: string): Promise<TeamSyncState> {
  try {
    const res = await fetch(`/api/sync?room=${encodeURIComponent(room)}`, {
      cache: 'no-store'
    });
    if (res.status === 429) {
      const retry = res.headers.get('Retry-After') || '10';
      return {
        ...readLocalCache(room),
        syncNotice: `Rate-limited — retrying automatically in ~${retry}s`
      };
    }
    if (!res.ok) throw new Error(`Sync read failed (${res.status})`);
    const data = (await res.json()) as TeamSyncState;
    const normalized: TeamSyncState = {
      room,
      status: data.status || null,
      updatedAt: data.updatedAt || null,
      updatedBy: data.updatedBy || null,
      comments: Array.isArray(data.comments) ? data.comments : [],
      backend: normalizeSyncBackend(data.backend)
    };
    writeLocalCache(normalized);
    return normalized;
  } catch {
    return {
      ...readLocalCache(room),
      syncNotice: 'Offline mode — showing locally cached comments'
    };
  }
}

async function postTeamSyncAction(
  room: string,
  payload: Record<string, unknown>,
  fallbackMutate: (prev: TeamSyncState) => TeamSyncState
): Promise<TeamSyncState> {
  try {
    const res = await fetch(`/api/sync?room=${encodeURIComponent(room)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (res.status === 429) {
      const retry = res.headers.get('Retry-After') || '10';
      const prev = readLocalCache(room);
      return {
        ...prev,
        syncNotice: `Too many updates — wait ${retry}s before posting again`
      };
    }
    if (!res.ok) throw new Error(`Sync write failed (${res.status})`);
    const data = (await res.json()) as TeamSyncState;
    const normalized: TeamSyncState = {
      room,
      status: data.status || null,
      updatedAt: data.updatedAt || null,
      updatedBy: data.updatedBy || null,
      comments: Array.isArray(data.comments) ? data.comments : [],
      backend: normalizeSyncBackend(data.backend)
    };
    writeLocalCache(normalized);
    return normalized;
  } catch {
    const prev = readLocalCache(room);
    const next = {
      ...fallbackMutate(prev),
      syncNotice: 'Saved locally — will sync when connection resumes'
    };
    writeLocalCache(next);
    return next;
  }
}

export async function syncScreenStatus(
  room: string,
  status: ScreenStatus,
  author: string
): Promise<TeamSyncState> {
  const who = author.trim() || 'Teammate';
  return postTeamSyncAction(
    room,
    { action: 'status', status, author: who },
    prev => ({
      ...prev,
      status,
      updatedAt: new Date().toISOString(),
      updatedBy: who,
      backend: 'local'
    })
  );
}

export async function addTeamComment(
  room: string,
  opts: { author: string; text: string; layerId?: string; layerName?: string }
): Promise<TeamSyncState> {
  const who = opts.author.trim() || 'Teammate';
  const text = opts.text.trim();
  return postTeamSyncAction(
    room,
    {
      action: 'comment',
      author: who,
      text,
      layerId: opts.layerId,
      layerName: opts.layerName
    },
    prev => ({
      ...prev,
      updatedAt: new Date().toISOString(),
      updatedBy: who,
      comments: [
        {
          id: `cmt-${Date.now()}`,
          author: who,
          text,
          layerId: opts.layerId,
          layerName: opts.layerName,
          resolved: false,
          createdAt: new Date().toISOString()
        },
        ...prev.comments
      ],
      backend: 'local'
    })
  );
}

export async function toggleResolveTeamComment(
  room: string,
  commentId: string,
  author: string
): Promise<TeamSyncState> {
  const who = author.trim() || 'Teammate';
  return postTeamSyncAction(
    room,
    { action: 'resolve', commentId, author: who },
    prev => ({
      ...prev,
      updatedAt: new Date().toISOString(),
      updatedBy: who,
      comments: prev.comments.map(c => (c.id === commentId ? { ...c, resolved: !c.resolved } : c)),
      backend: 'local'
    })
  );
}

export async function deleteTeamComment(
  room: string,
  commentId: string,
  author: string
): Promise<TeamSyncState> {
  const who = author.trim() || 'Teammate';
  return postTeamSyncAction(
    room,
    { action: 'delete', commentId, author: who },
    prev => ({
      ...prev,
      updatedAt: new Date().toISOString(),
      updatedBy: who,
      comments: prev.comments.filter(c => c.id !== commentId),
      backend: 'local'
    })
  );
}
