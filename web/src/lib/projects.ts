/**
 * What a row on the dashboard *is*.
 *
 * A Figma handoff is one act with one intent: select six artboards in `HOSPAY`, copy for web, and six screens
 * arrive. Before this module the workspace counted the rows and called them six files — the selection, which
 * was one thing in Figma, became six unrelated cards, and "open the file you just sent me" had no answer.
 *
 * The grouping is not new (the editor already scopes its sidebar to screens sharing a `fileName`, and the
 * multi-artboard canvas lays those siblings out by their Figma coordinates). What was missing is the same
 * identity on the shelf, which is what this computes: a *project* per Figma file, with its screens inside,
 * and a standalone row for everything that genuinely arrived alone.
 *
 * A file with one screen is deliberately not a project: a section header around a single card would be a row
 * of chrome standing where a row of work used to be, and nothing about the count would change.
 */

export interface ProjectMember {
  id: string;
  name?: string;
  fileName?: string;
  pageName?: string;
  source?: string;
  updatedAt?: string;
  status?: string;
}

export interface DesignProject<T extends ProjectMember> {
  /** The Figma file name, or `frame:<id>` for a screen that came alone. Stable enough to key a list on. */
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

/** A screen's project key: its file, or itself. The sample deck is never a project — it is three unrelated cards. */
function keyOf(s: ProjectMember): string {
  if (s.source === 'demo') return `frame:${s.id}`;
  const file = fileNameOf(s);
  return file ? `file:${file}` : `frame:${s.id}`;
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
    const key = keyOf(s);
    const list = members.get(key);
    if (list) list.push(s);
    else members.set(key, [s]);
  }

  const out: DesignProject<T>[] = [];
  const emitted = new Set<string>();
  for (const s of screens) {
    const key = keyOf(s);
    if (emitted.has(key)) continue;
    const group = members.get(key) || [s];
    emitted.add(key);
    const file = fileNameOf(s);
    out.push({
      key,
      title: group.length > 1 && file ? file : s.name || file || 'Untitled',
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
