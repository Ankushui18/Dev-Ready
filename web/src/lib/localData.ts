/**
 * The one place that is allowed to delete what this app has saved.
 *
 * It exists because the error boundary used to call `indexedDB.deleteDatabase` inline: one click, no question,
 * and the work it destroyed was the user's. The same button also removed `devready:recents` and `devready:pinned`,
 * which have not been the app's key names for a long time — the real ones are `devready-studio-recents-v1` and
 * `devready-studio-pinned-v1`. So it deleted the design database and silently failed to do the two things it
 * claimed to do. Both halves of that are the bug: destructive without consent, and described by a list nobody
 * checked against the source.
 *
 * The rule here: nothing is removed unless the caller passes an explicit confirmation, and a caller can only
 * confirm a scope it named. Credential scopes are separate from design scopes on purpose, because "the UI is
 * stuck" and "sign me out of Figma" are different requests and a recovery button should not have to guess.
 */

export const STUDIO_DB_NAME = 'devready-studio-db';

export type DataScope = 'designs' | 'prefs' | 'shares' | 'sync' | 'credentials';

export interface StorageEntry {
  /** The exact key, or the prefix when `prefix` is set. */
  key: string;
  scopes: DataScope[];
  /** What the user would lose, in their words rather than ours. */
  label: string;
  prefix?: boolean;
}

/**
 * Every key the studio writes. `tests/ui-safety.js` greps the app for localStorage constants and fails the build
 * when one of them is missing here, so this list cannot drift the way the old button's list did.
 */
export const STORAGE_INVENTORY: StorageEntry[] = [
  { key: 'devready-studio-screens-v1', scopes: ['designs'], label: 'designs saved for offline use' },
  { key: 'devready-studio-recents-v1', scopes: ['designs', 'prefs'], label: 'recent files list' },
  { key: 'devready-studio-pinned-v1', scopes: ['designs', 'prefs'], label: 'pinned files list' },
  { key: 'devready-studio-saved-ids', scopes: ['designs'], label: 'which screens were saved' },
  { key: 'devready-studio-saved-ids-v1', scopes: ['designs'], label: 'which screens were saved' },
  { key: 'devready-studio-view-prefs-v1', scopes: ['prefs'], label: 'zoom and panel preferences' },
  { key: 'devready-studio-workspace-used-v1', scopes: ['prefs'], label: 'whether the team workspace was tried' },
  { key: 'devready-studio-theme-v1', scopes: ['prefs'], label: 'theme choice' },
  { key: 'devready-studio-dashboard-view-v1', scopes: ['prefs'], label: 'dashboard view' },
  { key: 'devready-studio-codegen-sizing-v1', scopes: ['prefs'], label: 'code export sizing' },
  { key: 'devready-studio-inspected-layer-v1', scopes: ['prefs'], label: 'last inspected layer' },
  {
    key: 'devready-studio-keyboard-nav-v1',
    scopes: ['prefs'],
    label: 'whether the canvas may take Tab, Enter and the single-key shortcuts'
  },
  { key: 'devready-studio-boot-hint-v1', scopes: ['prefs'], label: 'reload hint' },
  { key: 'devready-shared-project-settings-v1', scopes: ['prefs'], label: 'team workspace settings' },
  { key: 'devready-shared-project-viewer-v1', scopes: ['prefs'], label: 'team workspace viewer id' },
  { key: 'devready-active-share-links', scopes: ['shares'], label: 'links you created (the shares themselves stay on the server)' },
  { key: 'devready-team-author-v1', scopes: ['sync', 'prefs'], label: 'the display name you sign comments with' },
  { key: 'devready-sync-cache:', scopes: ['sync'], label: 'offline copy of team threads', prefix: true },
  { key: 'devready-sync-room-salt-v1', scopes: ['sync'], label: 'private sync room names' },
  { key: 'devready-figma-oauth-v1', scopes: ['credentials'], label: 'Figma sign-in' },
  { key: 'devready-figma-pat-v1', scopes: ['credentials'], label: 'Figma access token' },
  { key: 'devready:figma-pat', scopes: ['credentials'], label: 'Figma access token (older format)' },
  { key: 'devready:figma-token-session-only:v1', scopes: ['credentials'], label: 'session-only token flag' },
  { key: 'devready-live-mcp-endpoints-v1', scopes: ['credentials'], label: 'MCP endpoints and their tokens' },
  { key: 'devready-studio-figma-image-urls-v1', scopes: ['prefs'], label: 'cached Figma image urls' }
];

export function keysForScopes(scopes: DataScope[]): string[] {
  const set = new Set(scopes);
  return STORAGE_INVENTORY.filter((entry) => entry.scopes.some((s) => set.has(s))).map((entry) => (entry.prefix ? `${entry.key}*` : entry.key));
}

/** A sentence for the dialog: what exactly is about to be gone. */
export function describeScopes(scopes: DataScope[], includeDatabase = true): string[] {
  const set = new Set(scopes);
  const lines = STORAGE_INVENTORY.filter((entry) => entry.scopes.some((s) => set.has(s))).map((entry) => entry.label);
  if (includeDatabase && set.has('designs')) lines.unshift('the local design database (every screen you have imported)');
  return Array.from(new Set(lines));
}

/** True when a key belongs to a scope. Prefix entries match everything below them. */
export function keyMatchesScope(key: string, scopes: DataScope[]): boolean {
  const set = new Set(scopes);
  return STORAGE_INVENTORY.some(
    (entry) => entry.scopes.some((s) => set.has(s)) && (entry.prefix ? key.startsWith(entry.key) : key === entry.key)
  );
}

export interface ClearResult {
  ok: boolean;
  reason: 'confirmation_required' | 'empty_scope' | 'cleared';
  clearedKeys: string[];
  databaseDropped: boolean;
}

/**
 * Deletes the keys — and only the keys — of the scopes named, and only when `confirmed` is literally true.
 * Anything else (missing, undefined, a truthy object, the string 'yes') is treated as no consent, because a
 * button that wipes a database should fail towards keeping it.
 */
export function clearLocalStudioData(
  scopes: DataScope[],
  options: {
    confirmed?: unknown;
    store?: Storage | null;
    stores?: (Storage | null | undefined)[];
    database?: IDBDatabase | null;
  } = {}
): ClearResult {
  const list = Array.isArray(scopes) ? scopes.filter((s) => STORAGE_INVENTORY.some((e) => e.scopes.includes(s))) : [];
  if (options.confirmed !== true) {
    return { ok: false, reason: 'confirmation_required', clearedKeys: [], databaseDropped: false };
  }
  if (!list.length) return { ok: false, reason: 'empty_scope', clearedKeys: [], databaseDropped: false };

  // Both web storages, not just the persistent one. `Keep this token for this session only` moves the Figma
  // credential from localStorage into sessionStorage — so a wipe that walked only localStorage could report the
  // credentials gone while the tab stayed signed in, with the refresh token intact. The flag that controls the
  // preference lives in both stores too, and a deletion that misses it leaves the setting behind for the next
  // visitor of the same tab. A caller may still inject exactly one store (the tests and any single-storage
  // embedder), which is why `store` is honoured before the default rather than merged into it.
  const pick = (name: 'localStorage' | 'sessionStorage'): Storage | null => {
    try {
      return typeof globalThis[name] === 'undefined' ? null : globalThis[name];
    } catch {
      return null;
    }
  };
  const targets: Storage[] =
    options.stores !== undefined
      ? options.stores.filter((x): x is Storage => Boolean(x))
      : options.store !== undefined
        ? options.store
          ? [options.store]
          : []
        : [pick('localStorage'), pick('sessionStorage')].filter((x): x is Storage => Boolean(x));
  const cleared = new Set<string>();
  for (const store of targets) {
    // Walk the live store rather than the inventory alone, so a prefix scope also catches the per-room keys that
    // were written under names this file cannot know in advance.
    for (let i = store.length - 1; i >= 0; i -= 1) {
      const key = store.key(i);
      if (!key || !keyMatchesScope(key, list)) continue;
      try {
        store.removeItem(key);
        cleared.add(key);
      } catch {
        // A private-mode write failure is not a reason to pretend the data is gone.
      }
    }
  }

  let dropped = false;
  if (list.includes('designs')) {
    try {
      if (typeof indexedDB !== 'undefined' && indexedDB) {
        indexedDB.deleteDatabase(STUDIO_DB_NAME);
        dropped = true;
      }
    } catch {
      // ignore: a browser that will not delete it is also a browser that will not lose it quietly
    }
  }

  return {
    ok: true,
    reason: 'cleared',
    clearedKeys: [...cleared],
    databaseDropped: dropped
  };
}
