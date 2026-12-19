/**
 * What a row on the dashboard *is*.
 *
 * A Figma handoff is one act with one intent: select six artboards in `HOSPAY`, copy for web, and six screens
 * arrive. Before this module the workspace counted the rows and called them six files — the selection, which
 * was one thing in Figma, became six unrelated cards, and "open the file you just sent me" had no answer.
 *
 * The grouping is not new (the editor already scopes its sidebar to screens from the same Figma file, and the
 * multi-artboard canvas lays those siblings out by their Figma coordinates). What was missing is the same
 * stable identity on the shelf, which is what this computes: a *project* per Figma file, with its screens inside,
 * and a standalone row for everything that genuinely arrived alone.
 *
 * A file with one screen is deliberately not a project: a section header around a single card would be a row
 * of chrome standing where a row of work used to be, and nothing about the count would change.
 */

export interface ProjectMember {
  id: string;
  name?: string;
  fileName?: string;
  /** Stable Figma identity; display names are not unique across files. */
  fileKey?: string;
  figmaUrl?: string;
  pageName?: string;
  source?: string;
  updatedAt?: string;
  status?: string;
}

export interface DesignProject<T extends ProjectMember> {
  /** `figma:<fileKey>`, legacy `file:<fileName>`, or `frame:<id>` for a screen that came alone. */
  key: string;
  /** The title the row shows. */
  title: string;
  /** Members in the order the caller passed them, so the active sort keeps working inside a project. */
  screens: T[];
  /** The screen to open first: the one this browser looked at most recently, ties to the newest edit. */
  primaryId: string;
  /** How many members a developer has already marked ready — the project is not done until they all are. */
  readyCount: number;
  /** Newest `updatedAt` among the members, for the "Edited …" stamp on a row that has no single date. */
  updatedAt: string;
}

const fileNameOf = (s: ProjectMember): string => (s.fileName || '').trim();

function figmaFileKeyOf(s: ProjectMember): string {
  const explicit = (s.fileKey || '').trim();
  if (explicit) return explicit;
  if (!s.figmaUrl) return '';
  try {
    const url = new URL(s.figmaUrl);
    if (url.hostname.toLowerCase() !== 'figma.com' && url.hostname.toLowerCase() !== 'www.figma.com') return '';
    const segments = url.pathname.split('/').filter(Boolean);
    const kind = segments.findIndex(part => ['design', 'file', 'proto', 'board'].includes(part));
    if (kind < 0 || !segments[kind + 1]) return '';
    return segments[kind + 2] === 'branch' && segments[kind + 3] ? segments[kind + 3] : segments[kind + 1];
  } catch {
    return '';
  }
}

/** A screen's project key: its file, or itself. The sample deck is never a project — it is three unrelated cards. */
export function projectKeyOf(s: ProjectMember): string {
  if (s.source === 'demo') return `frame:${s.id}`;
  // File names are labels, not identifiers. Two customers can each have a file called "Home"; grouping by
  // name made one project card open a mixture of their screens. Prefer Figma's stable key whenever we have it.
  const fileKey = figmaFileKeyOf(s);
  if (fileKey) return `figma:${fileKey}`;
  const file = fileNameOf(s);
  return file ? `file:${file}` : `frame:${s.id}`;
}

/** The same imported artboard is an update only when its stable file key and node/page identity agree. */
export function sameImportedScreen(
  a: ProjectMember & { id: string; root?: { id: string } },
  b: ProjectMember & { id: string; root?: { id: string } }
): boolean {
  if (a.source === 'demo' || b.source === 'demo') return a.source === b.source && a.id === b.id;
  const aKey = figmaFileKeyOf(a);
  const bKey = figmaFileKeyOf(b);
  // If either row has a file key, both must have the same one; a stale keyless copy must not absorb a new file.
  if (aKey || bKey) {
    if (!aKey || aKey !== bKey) return false;
    return a.id === b.id || Boolean(a.pageName === b.pageName && a.root?.id && a.root.id === b.root?.id);
  }
  // Keyless legacy files have no safe name-based identity. Their deterministic bundle id is the only signal.
  return a.id === b.id;
}

/**
 * Group a list of screens into projects, preserving the order it was given.
 *
 * The caller has already sorted (by recents, by name, by layers), and that order is what the shelf shows — so
 * a project takes the position of its first member and keeps its members in the same order inside. Re-sorting
 * here would make the dashboard's sort control silently stop working for anyone with more than one file.
 */
export function groupIntoProjects<T extends ProjectMember>(
  screens: readonly T[],
  recents: Record<string, number> = {}
): DesignProject<T>[] {
  const members = new Map<string, T[]>();
  for (const s of screens) {
    const key = projectKeyOf(s);
    const list = members.get(key);
    if (list) list.push(s);
    else members.set(key, [s]);
  }

  const keyedFilesByName = new Map<string, Set<string>>();
  for (const group of members.values()) {
    const file = fileNameOf(group[0]);
    const fileKey = figmaFileKeyOf(group[0]);
    if (!file || !fileKey) continue;
    const keys = keyedFilesByName.get(file) || new Set<string>();
    keys.add(fileKey);
    keyedFilesByName.set(file, keys);
  }

  const out: DesignProject<T>[] = [];
  const emitted = new Set<string>();
  for (const s of screens) {
    const key = projectKeyOf(s);
    if (emitted.has(key)) continue;
    const group = members.get(key) || [s];
    emitted.add(key);
    const file = fileNameOf(s);
    const fileKey = figmaFileKeyOf(s);
    const duplicateFileSuffix =
      file && fileKey && (keyedFilesByName.get(file)?.size || 0) > 1 ? ` · ${fileKey.slice(0, 6)}` : '';
    out.push({
      key,
      title: group.length > 1 && file ? `${file}${duplicateFileSuffix}` : s.name || file || 'Untitled',
      screens: group,
      primaryId: pickPrimary(group, recents).id,
      readyCount: group.filter(g => g.status === 'ready').length,
      updatedAt: newestStamp(group)
    });
  }
  return out;
}

/**
 * The screen to open when a project is clicked. The same comparison the handoff landing uses: a file the user
 * has been reading all week wins over one re-imported a minute ago, and a screen never opened falls back to
 * when it was last edited, so a just-pasted project still opens on its own newest frame.
 */
function pickPrimary<T extends ProjectMember>(group: T[], recents: Record<string, number>): T {
  const stampOf = (s: T) => {
    const opened = typeof recents[s.id] === 'number' ? recents[s.id] : 0;
    const stamped = s.updatedAt ? Date.parse(s.updatedAt) || 0 : 0;
    return Math.max(opened, stamped);
  };
  let best = group[0];
  let bestStamp = stampOf(best);
  for (const s of group) {
    const stamp = stampOf(s);
    if (stamp > bestStamp) {
      best = s;
      bestStamp = stamp;
    }
  }
  return best;
}

function newestStamp<T extends ProjectMember>(group: T[]): string {
  let best = '';
  let bestTime = -1;
  for (const s of group) {
    const time = s.updatedAt ? Date.parse(s.updatedAt) || 0 : 0;
    if (time > bestTime) {
      best = s.updatedAt || '';
      bestTime = time;
    }
  }
  return best;
}

/** Whether this list holds a file with more than one screen — the only case the project rows change anything. */
export function hasMultiScreenProject<T extends ProjectMember>(projects: readonly DesignProject<T>[]): boolean {
  return projects.some(p => p.screens.length > 1);
}
