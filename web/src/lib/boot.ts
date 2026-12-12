/**
 * Boot decisions, kept out of App.tsx so they can be read (and pinned) without mounting the studio.
 *
 * Two rules live here, and both exist because of a reload:
 *
 * 1. **The first paint must not be a guess.** The workspace lives in IndexedDB, which answers
 *    asynchronously, while `screens` is seeded synchronously — so the built-in sample design used to render
 *    for a frame or two on every reload, and a plain reload of `/` had no URL marker to work from, so it
 *    landed on the dashboard even when you were three screens deep in your own file. `decideBoot` reads a
 *    tiny synchronous localStorage mirror of the last session for the second half, and `veil` covers the
 *    first: while the store is still answering, show a loading card instead of something that isn't yours.
 *
 * 2. **A late read may not overwrite what happened while it was reading.** The boot effect used to do
 *    `setScreens(mergedFromStore)`, which threw away anything that landed in between — and the thing that
 *    lands in between is a ⌘V paste, which the on-screen pill invites you to do at exactly that moment.
 *    `mergeHydration` is the one place that decides who wins, and it is used by every late-arriving writer
 *    (IndexedDB restore, shared-workspace join, cloud link) so they cannot disagree.
 *
 * 3. **The sample deck is a first-run affordance, not a row in your workspace.** `screens` has to be seeded
 *    synchronously (rule 1 explains why), and rule 2's `mergeHydration` keeps whatever the store read never
 *    saw — correct for a paste that landed mid-read, wrong for the seed: the sample survived every reload,
 *    sat at the front of the list, and took the whole sidebar over whenever the restored `screenId` still
 *    pointed at one of its screens. `withoutSampleDeck` and `pickActiveScreen` in `lib/handoff.ts` are the
 *    two places that own that rule: the list the workspace keeps, and the screen the canvas opens.
 */

export type BootView = 'home' | 'editor';

/** What the last session left behind, mirrored in localStorage because that part is readable synchronously. */
export interface BootHint {
  view: BootView;
  screenId: string;
  /** How many screens the workspace held at the time. `0` means there is nothing to go back to. */
  savedCount: number;
}

export interface BootInput {
  pathname: string;
  search: Record<string, string | null>;
  hash: Record<string, string | null>;
  hint: BootHint | null;
}

export interface BootDecision {
  view: BootView;
  /** Screen to open on the first paint; `null` means whatever arrives (handoff, paste, store) decides. */
  screenId: string | null;
  /** Cover the canvas with a loading card until the stored workspace has been read. */
  veil: boolean;
  /** Which rule fired — surfaced in tests and in `?debug=boot` so a report can say what the app saw. */
  why: 'url' | 'session' | 'empty';
}

const URL_MARKERS = ['s', 'p', 'from'];
const HASH_MARKERS = ['b', 'k', 'p'];

/**
 * `?p=` (shared team workspace) and `/inspect` are deliberately in here: a workspace link is a request to
 * open a design, and a reload of it must not dump you on the dashboard while the row loads.
 */
export function hasIncomingWork(input: BootInput): boolean {
  if (input.pathname === '/inspect' || /^\/s\/[A-Za-z0-9_-]{4,32}$/.test(input.pathname)) return true;
  if (input.search.from === 'figma') return true;
  for (const key of URL_MARKERS) if (input.search[key]) return true;
  for (const key of HASH_MARKERS) if (input.hash[key]) return true;
  return false;
}

export function decideBoot(input: BootInput): BootDecision {
  if (hasIncomingWork(input)) {
    // An incoming payload owns the screen choice; guessing one here would flash the wrong design first.
    return { view: 'editor', screenId: null, veil: true, why: 'url' };
  }
  const hint = input.hint;
  // Stored work is what the veil is *for*; a screen to select is only needed when the session was inside a
  // file. A boot that knows it has screens but not which one still hides the sample, then settles on the
  // dashboard's own default — that shape is what an install upgrading into this build produces.
  const usable = !!hint && hint.savedCount > 0 && (hint.view === 'home' || Boolean(hint.screenId));
  if (usable) {
    return {
      view: hint.view === 'editor' ? 'editor' : 'home',
      screenId: hint.view === 'editor' ? hint.screenId : null,
      // Even a dashboard landing needs the veil: the card grid would otherwise show the sample design.
      veil: true,
      why: 'session'
    };
  }
  // Nothing stored and nothing arriving: first run. No veil, because the sample *is* the right thing to show.
  return { view: 'home', screenId: null, veil: false, why: 'empty' };
}

/**
 * The route each view owns. `/` and `/dashboard` are the shelf, `/inspect` the studio; `/s/<id>` is a team
 * board the user *joined*, which is a place rather than a view, so nothing here rewrites it.
 */
export const VIEW_PATHS: Record<BootView, string> = { home: '/', editor: '/inspect' };

/**
 * The pathname the address bar should hold for this view, or `null` when it already does.
 *
 * The address bar used to lag one navigation behind the truth, in both directions: entering a file from the
 * shelf left `/` in the bar (that one survived a reload only because the session mirror was written), while
 * going home from a file left `/inspect` — and `/inspect` is an explicit instruction to open the studio, so
 * the next reload dropped the user back into the file they had just left. Same family as a preference that
 * resets: the app telling you, by its own address bar, that your last navigation did not happen.
 */
export function viewLocationHref(view: BootView, href: string): string | null {
  const url = new URL(href, 'http://localhost');
  if (url.pathname === '/s' || url.pathname.startsWith('/s/')) return null;
  const wanted = VIEW_PATHS[view];
  const current = url.pathname === '/dashboard' ? '/' : url.pathname;
  // Only ever move between the routes this app owns. Anything else (`/api`, a path a proxy added, a route
  // introduced later) is not ours to rewrite — a wrong pathname beats navigating out of a page.
  if (current !== '/' && current !== '/inspect' && current !== '/dashboard') return null;
  if (current === wanted) return null;
  // Search and hash ride along: a handoff payload hydration has not finished consuming is not this function's
  // to discard, and dropping `#k=` would cost someone their edit token.
  return `${wanted}${url.search}${url.hash}`;
}

/** Read a URL into the shape `decideBoot` wants (kept separate so tests need no `window`). */
export function bootInputFromUrl(href: string, hint: BootHint | null): BootInput {
  const url = new URL(href, 'http://localhost');
  const search: Record<string, string | null> = {};
  url.searchParams.forEach((value, key) => {
    search[key] = value;
  });
  const hash: Record<string, string | null> = {};
  new URLSearchParams(url.hash.replace(/^#/, '')).forEach((value, key) => {
    hash[key] = value;
  });
  return { pathname: url.pathname, search, hash, hint };
}

export interface Stampable {
  id: string;
  updatedAt?: string;
}

/** `null` means "no usable timestamp", which is deliberately not the same as "oldest possible". */
function stamp(value?: string): number | null {
  if (!value) return null;
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : null;
}

/**
 * Whether the live copy beats the stored one. Ties go to the caller's `incoming` value — that is what makes
 * an explicit "reload from server" reload — but a stamp either side cannot read means we cannot prove the
 * stored copy is newer, and an unprovable overwrite of something on the user's screen is the worse failure.
 */
function liveWins(live?: string, stored?: string): boolean {
  const mine = stamp(live);
  const theirs = stamp(stored);
  if (mine === null || theirs === null) return true;
  return mine > theirs;
}

/**
 * Fold a workspace that arrived late into the list the user is already looking at.
 *
 * Order comes from `incoming` (that is the persisted order the user knows), but a screen the live list holds
 * and `incoming` does not is *kept* — it arrived after `incoming` was read, so its absence says nothing —
 * and a live screen that is strictly newer than the stored copy wins, so an edit or a paste made during the
 * read cannot be rolled back by it. A tie goes to `incoming`, which is what makes a deliberate
 * "reload from server" actually reload.
 */
export function mergeHydration<T extends Stampable>(live: T[], incoming: T[]): T[] {
  if (!incoming.length) return live;
  if (!live.length) return incoming;
  const liveById = new Map(live.map(item => [item.id, item]));
  const used = new Set<string>();
  const next: T[] = [];
  for (const item of incoming) {
    used.add(item.id);
    const mine = liveById.get(item.id);
    next.push(mine && liveWins(mine.updatedAt, item.updatedAt) ? mine : item);
  }
  // Anything live that the read never saw goes in front: it is the newest thing this browser knows about.
  const fresh = live.filter(item => !used.has(item.id));
  return fresh.length ? [...fresh, ...next] : next;
}
