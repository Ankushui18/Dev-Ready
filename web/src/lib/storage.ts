import type { DevReadyBundle } from '../types';
import type { BootHint, BootView } from './boot';

const DB_NAME = 'devready-studio-db';
const DB_VERSION = 1;
const STORE_NAME = 'screens';
const FALLBACK_KEY = 'devready-studio-screens-v1';
const RECENTS_KEY = 'devready-studio-recents-v1';
const PINNED_KEY = 'devready-studio-pinned-v1';
const CODEGEN_KEY = 'devready-studio-codegen-sizing-v1';

/**
 * Synchronous mirrors of the two things the first paint needs before IndexedDB has answered: which ids are
 * actually persisted, and which view/screen the last session was looking at. IndexedDB stays the source of
 * truth — `loadSavedScreens` refreshes the id mirror on every read, so a browser that cleared its storage
 * (or a private window) corrects the mirror on the next boot instead of promising a screen it cannot open.
 */
const SAVED_IDS_KEY = 'devready-studio-saved-ids-v1';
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

function rememberSavedId(id: string): void {
  if (!id) return;
  const ids = loadSavedIds();
  if (ids.includes(id)) return;
  writeJson(SAVED_IDS_KEY, [...ids, id]);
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
        rememberSavedId(bundle.id);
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
      rememberSavedId(bundle.id);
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
