/**
 * Landing decisions for a Figma → web handoff.
 *
 * Two things used to go wrong here, both invisible to the user: a `?from=figma` link opened the app on
 * the built-in sample project (so a handoff looked like it had failed), and a paste that did not decode
 * was swallowed by an empty `catch`, which left the "press ⌘V" pill on screen forever. These two helpers
 * hold the rules; `App.tsx` only applies them, so they can be tested without a browser.
 */

export interface HandoffScreen {
  id: string;
  source?: string;
  name?: string;
  updatedAt?: string;
}

export type HandoffLanding =
  /** The workspace holds nothing of the user's own: show the waiting state, not the sample design. */
  | { kind: 'waiting' }
  /** Open the user's most recently opened screen instead. */
  | { kind: 'screen'; id: string };

const isDemo = (s: HandoffScreen) => s.source === 'demo';

/**
 * Which screen a handoff entry should land on. `recents` is the id → last-opened timestamp map the app
 * keeps; screens never opened fall back to their `updatedAt` so a just-imported screen still wins.
 */
export function decideHandoffLanding(
  screens: HandoffScreen[],
  recents: Record<string, number>
): HandoffLanding {
  const real = screens.filter(s => s && !isDemo(s));
  if (!real.length) return { kind: 'waiting' };
  const stampOf = (s: HandoffScreen) =>
    recents[s.id] || (s.updatedAt ? Date.parse(s.updatedAt) || 0 : 0);
  const best = [...real].sort((a, b) => stampOf(b) - stampOf(a))[0];
  return { kind: 'screen', id: best.id };
}

/**
 * What to tell the user when the text on the clipboard could not be turned into a project. The size is
 * reported because the usual cause is a long code that a chat app or clipboard shortened in transit —
 * and "it looks truncated" is a different instruction from "you pasted the wrong thing".
 */
export function pasteFailureNote(text: string): string {
  const trimmed = (text || '').trim();
  if (!trimmed) return 'Nothing on the clipboard yet — run "Copy for Web" in Figma first.';
  if (trimmed.startsWith('DEVREADY1:')) {
    const kb = Math.round(trimmed.length / 1024);
    return `That DevReady code is incomplete (${kb} kB read) — copy for Web again in Figma, then paste on this page.`;
  }
  // A URL is the most likely paste after Share → Copy link, so say which half is missing rather than
  // implying the clipboard held nothing useful at all.
  if (/^https?:\/\//i.test(trimmed)) {
    let link: URL | null = null;
    try {
      link = new URL(trimmed);
    } catch {
      link = null;
    }
    if (link && (link.searchParams.get('s') || /^\/s\//.test(link.pathname) || link.hash.includes('b='))) {
      return 'That share link could not be opened — the key after # is required, and links expire after 7 days.';
    }
    if (link && /figma\.com/i.test(link.host)) {
      return 'That is a Figma design link — use Import from Figma (⌘⇧I) and paste it there, or run the Bridge plugin and press ⌘V.';
    }
    return "That link is not a DevReady share link — it needs the ?s=…#k=… part that Share copies.";
  }
  if (trimmed.startsWith('[')) {
    return 'That JSON array could not be read as DevReady screens — export the .devready.json again, or paste one screen at a time.';
  }
  return "Clipboard doesn't hold a DevReady code — copy for Web in Figma, or import a .devready.json file.";
}

/**
 * Whether a transfer has already landed. The pill/waiting card is keyed off this rather than off the
 * clipboard read, so a successful import from ANY path (paste, link, file drop, relay) retires it.
 */
export function hasUserWork(screens: HandoffScreen[]): boolean {
  return screens.some(s => s && !isDemo(s));
}
