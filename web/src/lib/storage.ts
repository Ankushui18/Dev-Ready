import type { CanvasViewMode, DevReadyBundle, UnitMode } from '../types';
import type { BootHint, BootView } from './boot';

const DB_NAME = 'devready-studio-db';
const DB_VERSION = 1;
const STORE_NAME = 'screens';
const FALLBACK_KEY = 'devready-studio-screens-v1';
const RECENTS_KEY = 'devready-studio-recents-v1';
const PINNED_KEY = 'devready-studio-pinned-v1';
const CODEGEN_KEY = 'devready-studio-codegen-sizing-v1';
/**
 * The unit of the dashboard: one row per Figma file, or one row per screen. A six-artboard copy is one act in
 * Figma, so the shelf groups by file — and a preference that resets on every reload is a preference the user
 * stops believing in, which is why this is stored next to the panel's sizing mode instead of living in a
 * `useState` that the next paint throws away.
 */
const DASHBOARD_VIEW_KEY = 'devready-studio-dashboard-view-v1';
/** Three `setTheme` call sites in `App.tsx`, so the write lives next to the value instead of beside each one. */
const THEME_KEY = 'devready-studio-theme-v1';

/**
 * Synchronous mirrors of the two things the first paint needs before IndexedDB has answered: which ids are
 * actually persisted, and which view/screen the last session was looking at. IndexedDB stays the source of
 * truth — `loadSavedScreens` refreshes the id mirror on every read, so a browser that cleared its storage
 * (or a private window) corrects the mirror on the next boot instead of promising a screen it cannot open.
 */
const SAVED_IDS_KEY = 'devready-studio-saved-ids-v1';
/**
 * That this browser has held a screen of the user's own at some point. It is written by a save and by a
 * delete, never by a read: the saved-ids mirror goes back to `[]` when the workspace is emptied, and
 * "empty because you deleted everything" has to stay distinguishable from "empty because nobody has been
 * here yet" — otherwise the built-in sample deck walks back onto a shelf the owner just cleared.
 */
const WORKSPACE_USED_KEY = 'devready-studio-workspace-used-v1';
const BOOT_KEY = 'devready-studio-boot-hint-v1';

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // private mode / quota: the mirror is an optimisation, the store still decides
  }
}

export function loadSavedIds(): string[] {
  const ids = readJson<unknown>(SAVED_IDS_KEY, []);
  return Array.isArray(ids) ? ids.filter(id => typeof id === 'string') : [];
}

function rememberSavedId(id: string, source?: string): void {
  if (!id) return;
  // Marking happens before the de-duplication return: re-saving the screen that is already listed is still
  // proof the workspace was used, and the mark is what the next first paint reads.
  if (source !== 'demo') markWorkspaceUsed();
  const ids = loadSavedIds();
  if (ids.includes(id)) return;
  writeJson(SAVED_IDS_KEY, [...ids, id]);
}

/** A screen of the user's own was stored here — see WORKSPACE_USED_KEY for why this outlives a delete-all. */
export function markWorkspaceUsed(): void {
  writeJson(WORKSPACE_USED_KEY, true);
}

/**
 * Whether this browser has ever held work of its own. Synchronous and cheap on purpose: `App.tsx` reads it
 * while deciding what to put in `useState`, before IndexedDB has answered, because a sample deck that paints
 * for one frame on an emptied workspace is the same bug wearing a shorter dress.
 */
export function hasWorkspaceHistory(): boolean {
  return readJson<unknown>(WORKSPACE_USED_KEY, null) === true;
}

function forgetSavedId(id: string): void {
  const ids = loadSavedIds();
  if (!ids.includes(id)) return;
  writeJson(SAVED_IDS_KEY, ids.filter(existing => existing !== id));
}

export function loadBootHint(): BootHint | null {
  const ids = loadSavedIds();
  const hint = readJson<BootHint | null>(BOOT_KEY, null);
  if (!hint || typeof hint.screenId !== 'string' || (hint.view !== 'home' && hint.view !== 'editor')) {
    // Work is persisted but there is no usable hint — an install upgrading into this build, or a browser
    // that kept its IndexedDB and lost the mirror. The sample still must not flash while the store is being
    // read, so veil the dashboard for this one boot; `saveBootHint` records the real view right after.
    return ids.length ? { view: 'home', screenId: '', savedCount: ids.length } : null;
  }
  // Trust the id mirror over the number written into the hint: they diverge after a delete elsewhere,
  // and the mirror is what decideBoot needs to be true about.
  return { view: hint.view, screenId: hint.screenId, savedCount: ids.length };
}

export function saveBootHint(view: BootView, screenId: string): void {
  const ids = loadSavedIds();
  if (!ids.length) {
    // Nothing persisted, so there is nothing to go back to: let a first run show the sample design
    // instead of a veil that resolves into an empty editor.
    try {
      localStorage.removeItem(BOOT_KEY);
    } catch {
      /* ignore */
    }
    return;
  }
  writeJson(BOOT_KEY, { view, screenId, savedCount: ids.length } satisfies BootHint);
}

/** The Code panel's sizing mode, kept next to the other panel preferences. */
export function loadCodegenResponsive(): boolean {
  try {
    return localStorage.getItem(CODEGEN_KEY) === 'responsive';
  } catch {
    return false;
  }
}

export function saveCodegenResponsive(responsive: boolean): void {
  try {
    localStorage.setItem(CODEGEN_KEY, responsive ? 'responsive' : 'fixed');
  } catch {
    // ignore quota / private-mode error
  }
}

/**
 * How the shelf is arranged. Three controls sit in that toolbar, and all three used to be component state —
 * so every reload quietly answered "grid, recently opened, one row per screen" no matter what you had chosen.
 * One record, read once on mount and patched on click, because a preference that resets is a preference the
 * user stops believing in.
 */
export interface DashboardPrefs {
  /** `'file'` folds the screens of one Figma file into a single row; `'screen'` lists every screen. */
  grouping: 'file' | 'screen';
  layout: 'grid' | 'list';
  sort: 'recent' | 'modified' | 'name' | 'layers';
}

const DASHBOARD_DEFAULTS: DashboardPrefs = { grouping: 'file', layout: 'grid', sort: 'recent' };

export function loadDashboardPrefs(): DashboardPrefs {
  const raw = readJson<Partial<DashboardPrefs> | null>(DASHBOARD_VIEW_KEY, null);
  // Each field is checked against its own union rather than trusted: this key is user-visible in storage, and a
  // stale or hand-edited value must degrade to a default instead of into a shelf that filters out every screen.
  const oneOf = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
    typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
  return {
    grouping: oneOf(raw?.grouping, ['file', 'screen'] as const, DASHBOARD_DEFAULTS.grouping),
    layout: oneOf(raw?.layout, ['grid', 'list'] as const, DASHBOARD_DEFAULTS.layout),
    sort: oneOf(raw?.sort, ['recent', 'modified', 'name', 'layers'] as const, DASHBOARD_DEFAULTS.sort)
  };
}

export function saveDashboardPrefs(patch: Partial<DashboardPrefs>): void {
  writeJson(DASHBOARD_VIEW_KEY, { ...loadDashboardPrefs(), ...patch });
}

/**
 * How the studio itself is arranged. Every field used to be a bare `useState`, so a reload answered "px,
 * inspect view, page layout, no rulers, panels 240/292 wide" no matter what the inspector had set up — while
 * the Code panel's sibling preference (sizing mode) *was* stored. Same record, same reason as the shelf's.
 */
export interface StudioViewPrefs {
  unit: UnitMode;
  viewMode: CanvasViewMode;
  canvasLayout: 'page' | 'focus';
  showRulers: boolean;
  showOutlines: boolean;
  showPadding: boolean;
  showAnnotations: boolean;
  leftWidth: number;
  rightWidth: number;
}

const VIEW_DEFAULTS: StudioViewPrefs = {
  unit: 'px',
  viewMode: 'inspect',
  canvasLayout: 'page',
  showRulers: false,
  showOutlines: false,
  showPadding: false,
  showAnnotations: true,
  leftWidth: 240,
  rightWidth: 292
};

const VIEW_PREFS_KEY = 'devready-studio-view-prefs-v1';

/** Widths come back from JSON as `number`, which includes `NaN`-adjacent junk; clamp instead of trusting. */
function clampWidth(value: unknown, fallback: number): number {
  const n = typeof value === 'number' ? Math.round(value) : NaN;
  return Number.isFinite(n) && n >= 160 && n <= 720 ? n : fallback;
}

export function loadViewPrefs(): StudioViewPrefs {
  const raw = readJson<Partial<StudioViewPrefs> | null>(VIEW_PREFS_KEY, null);
  const oneOf = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
    typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
  const flag = (value: unknown, fallback: boolean) => (typeof value === 'boolean' ? value : fallback);
  return {
    unit: oneOf<UnitMode>(raw?.unit, ['px', 'rem'], VIEW_DEFAULTS.unit),
    viewMode: oneOf<CanvasViewMode>(raw?.viewMode, ['inspect', 'preview', 'diff'], VIEW_DEFAULTS.viewMode),
    canvasLayout: oneOf(raw?.canvasLayout, ['page', 'focus'] as const, VIEW_DEFAULTS.canvasLayout),
    showRulers: flag(raw?.showRulers, VIEW_DEFAULTS.showRulers),
    showOutlines: flag(raw?.showOutlines, VIEW_DEFAULTS.showOutlines),
    showPadding: flag(raw?.showPadding, VIEW_DEFAULTS.showPadding),
    showAnnotations: flag(raw?.showAnnotations, VIEW_DEFAULTS.showAnnotations),
    leftWidth: clampWidth(raw?.leftWidth, VIEW_DEFAULTS.leftWidth),
    rightWidth: clampWidth(raw?.rightWidth, VIEW_DEFAULTS.rightWidth)
  };
}

export function saveViewPrefs(patch: Partial<StudioViewPrefs>): void {
  writeJson(VIEW_PREFS_KEY, { ...loadViewPrefs(), ...patch });
}

/** Which layer was last inspected inside each screen — see `loadInspectedLayer`. */
const INSPECTED_KEY = 'devready-studio-inspected-layer-v1';

/**
 * The layer the inspector was pointed at, remembered per screen.
 *
 * Per screen and not one global id, because a selection is only meaningful inside the design it was made in: a
 * single stored id would resolve to a layer of the wrong file, and the canvas would highlight something the
 * user never picked. `handleSelectScreen` already restores a per-screen selection for the *session*; this is
 * what survives the reload, which it never did — the seed was a constant from the sample deck, so every
 * reload dropped the inspector back to the frame root.
 */
export function loadInspectedLayer(screenId: string): string | null {
  if (!screenId) return null;
  const map = readJson<Record<string, string>>(INSPECTED_KEY, {});
  const value = map[screenId];
  return typeof value === 'string' && value ? value : null;
}

export function saveInspectedLayer(screenId: string, layerId: string): void {
  if (!screenId || !layerId) return;
  const map = { ...readJson<Record<string, string>>(INSPECTED_KEY, {}) };
  delete map[screenId];
  map[screenId] = layerId;
  // Bounded: a month of imports would otherwise leave a dead id for every layer ever clicked. Oldest first out,
  // which is the order the object keys already keep because each write re-inserts the screen.
  const ids = Object.keys(map);
  for (const id of ids.slice(0, Math.max(0, ids.length - 60))) delete map[id];
  writeJson(INSPECTED_KEY, map);
}

/** The shell's light/dark choice. Read synchronously so the first paint is already the right theme. */
export function loadTheme(): 'dark' | 'light' {
  return readJson<unknown>(THEME_KEY, null) === 'light' ? 'light' : 'dark';
}

export function saveTheme(theme: 'dark' | 'light'): void {
  writeJson(THEME_KEY, theme);
}

export function loadRecentsMap(): Record<string, number> {
  try {
    const raw = localStorage.getItem(RECENTS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, number>) : {};
  } catch {
    return {};
  }
}

export function touchRecentScreen(id: string): Record<string, number> {
  const next = { ...loadRecentsMap(), [id]: Date.now() };
  try {
    localStorage.setItem(RECENTS_KEY, JSON.stringify(next));
  } catch {
    // ignore quota error
  }
  return next;
}

export function loadPinnedIds(): string[] {
  try {
    const raw = localStorage.getItem(PINNED_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function togglePinScreen(id: string): string[] {
  const current = loadPinnedIds();
  const next = current.includes(id) ? current.filter(x => x !== id) : [id, ...current];
  try {
    localStorage.setItem(PINNED_KEY, JSON.stringify(next));
  } catch {
    // ignore quota error
  }
  return next;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open IndexedDB'));
  });
}

export async function loadSavedScreens(): Promise<DevReadyBundle[]> {
  let list: DevReadyBundle[] = [];
  try {
    const db = await openDb();
    list = await new Promise<DevReadyBundle[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => resolve((req.result as DevReadyBundle[]) || []);
      req.onerror = () => reject(req.error);
    });
  } catch {
    try {
      const raw = localStorage.getItem(FALLBACK_KEY);
      list = raw ? (JSON.parse(raw) as DevReadyBundle[]) : [];
    } catch {
      list = [];
    }
  }
  // Authoritative refresh of the synchronous mirror — see SAVED_IDS_KEY.
  writeJson(SAVED_IDS_KEY, list.map(screen => screen?.id).filter(Boolean));
  return list;
}

export async function saveScreen(bundle: DevReadyBundle): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(bundle);
      tx.oncomplete = () => {
        rememberSavedId(bundle.id, bundle.source);
        resolve();
      };
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    try {
      const list = await loadSavedScreens();
      const idx = list.findIndex(s => s.id === bundle.id);
      if (idx >= 0) list[idx] = bundle;
      else list.unshift(bundle);
      localStorage.setItem(FALLBACK_KEY, JSON.stringify(list));
      rememberSavedId(bundle.id, bundle.source);
    } catch {
      // ignore quota error
    }
  }
}

export async function deleteScreen(id: string): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => {
        forgetSavedId(id);
        resolve();
      };
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    try {
      const list = (await loadSavedScreens()).filter(s => s.id !== id);
      localStorage.setItem(FALLBACK_KEY, JSON.stringify(list));
      forgetSavedId(id);
    } catch {
      // ignore
    }
  }
}
