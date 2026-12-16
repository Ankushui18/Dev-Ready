import type { InspectLayer, TypographySpec } from '../types';
import { googleFontHasWeight, lookupGoogleFont, type GoogleFontRecord } from '../data/googleFontsCatalog';

/**
 * Font resolution for imported designs and for generated code.
 *
 * A design's `fontName.family` is whatever the designer's machine called the face, which is
 * regularly *not* what Google Fonts calls it: Figma reports "Manrope SemiBold" for a static
 * instance, "InterTight-Regular" for a PostScript name, and a licensed family name for anything it
 * hosts nowhere. Checked against the live endpoint (Nov 2026): a request that names a family or a
 * weight Google does not publish for that family comes back **without that face** — `Manrope`
 * asked at `wght@500;900` returns the 500 and drops the 900, `family=Manrope+SemiBold` is left out
 * of the response entirely — and if nothing in the request is valid, css2 answers 400 and the page
 * gets no `@font-face` rules at all. Either way the text falls back to the system font and looks
 * like the import lost the font. So every name goes through here first, against the same catalog the
 * plugin uses, and every weight is checked against what that family actually publishes (Manrope
 * stops at 800).
 */

/** Families every browser already has, so asking anybody to fetch them would be waste. */
const SYSTEM_FONTS = new Set([
  'system-ui',
  'sans-serif',
  'serif',
  'monospace',
  'arial',
  'helvetica',
  'helvetica neue',
  'sf pro',
  'sf pro display',
  'sf pro text',
  'sf mono',
  'segoe ui',
  'times new roman',
  'georgia',
  'verdana',
  'tahoma',
  'courier new',
  'apple-system',
  '-apple-system',
  'blinkmacsystemfont'
]);

/**
 * Exactly what `web/index.html` asks Google for, per family. The app can skip a request only for a
 * weight the studio really loaded — a design that uses Inter 800 has to fetch it, or the canvas
 * shows a faux-bold Inter 700 and the developer reads that as "the font didn't load".
 *
 * The studio's own faces still do not belong in *exported* code: a consumer's app has neither the
 * link nor the font installed, and Inter/JetBrains Mono are not on Windows, macOS or Linux.
 */
const STUDIO_LOADED_WEIGHTS = new Map<string, number[]>([
  ['inter', [400, 500, 600, 700]],
  ['jetbrains mono', [400, 500, 600]]
]);

/** Generic family to fall back on, per Google's category code. */
const GENERIC_BY_CATEGORY: Record<string, string> = {
  s: 'sans-serif',
  d: 'sans-serif',
  r: 'serif',
  m: 'monospace',
  h: 'cursive'
};

/** Trailing style words that Figma folds into the family name of a static instance. */
const STYLE_WEIGHT_WORDS: Record<string, number> = {
  thin: 100,
  hairline: 100,
  extralight: 200,
  ultralight: 200,
  light: 300,
  book: 400,
  regular: 400,
  normal: 400,
  roman: 400,
  medium: 500,
  semibold: 600,
  demibold: 600,
  bold: 700,
  extrabold: 800,
  ultrabold: 800,
  black: 900,
  heavy: 900,
  fat: 900
};

const STYLE_NOISE_WORDS = new Set(['italic', 'oblique', 'upright', 'static', 'true', 'txt', 'std']);

/**
 * Families per `<link>`. Not a published css2 limit — a practical one: it keeps each request small
 * enough to stay in a browser's URL budget, and it bounds the damage when one family in a page is
 * not on Google Fonts at all, since a stylesheet that fails takes the faces sharing it with it.
 */
const FAMILIES_PER_REQUEST = 10;

export interface FontResolution {
  /** The name the design carried, verbatim — kept in the CSS stack so a local copy still wins. */
  raw: string;
  /** Every spelling the file used for this family, in the order they appeared. */
  aliases: string[];
  /** The family as Google Fonts spells it, or `raw` when Google does not host it. */
  family: string;
  /** Weights to request, already validated against the family's published set. */
  weights: number[];
  /** Italic faces of those weights (only when the family really has an italic axis). */
  italics: number[];
  /** False for licensed/absent families: no link is emitted for them, and the UI says so. */
  onGoogle: boolean;
  /** True when `raw` was not the family Google hosts (a style suffix, case, or PostScript name). */
  renamed: boolean;
}

export interface FontPlan {
  /** Families that can be fetched from Google Fonts, in the order the design uses them. */
  loadable: FontResolution[];
  /** Families mentioned by the design that Google Fonts does not host. */
  unavailable: FontResolution[];
  /** Families the design asks for that the browser already has (Arial, SF Pro, …). */
  system: FontResolution[];
}

/** Strips the style suffix off a static instance's family name and reports the weight it implies. */
function splitStyleSuffix(name: string): { family: string; weight: number | null; italic: boolean } {
  let family = String(name || '').trim().replace(/^['"]|['"]$/g, '');
  let weight: number | null = null;
  let italic = false;
  if (!family) return { family: '', weight, italic };

  // PostScript names: "Manrope-SemiBold", "InterTight-Regular", "RobotoFlex-VariableFont".
  if (/^[A-Z][A-Za-z0-9]*-[A-Za-z0-9]+$/.test(family) && !family.includes(' ')) {
    const [base, ...rest] = family.split('-');
    family = base;
    const tail = rest.join('-').toLowerCase().replace(/[^a-z0-9]/g, '');
    for (const [word, w] of Object.entries(STYLE_WEIGHT_WORDS)) {
      if (tail.includes(word)) weight = w;
    }
    if (tail.includes('italic')) italic = true;
  }

  // Space separated suffixes: "Manrope SemiBold", "Inter Tight Medium Italic".
  for (;;) {
    const m = family.match(/^(.*\S)\s+([A-Za-z]+)$/);
    if (!m) break;
    const word = m[2].toLowerCase();
    if (STYLE_WEIGHT_WORDS[word] !== undefined) {
      weight = weight ?? STYLE_WEIGHT_WORDS[word];
      family = m[1];
      continue;
    }
    if (STYLE_NOISE_WORDS.has(word)) {
      if (word === 'italic' || word === 'oblique') italic = true;
      family = m[1];
      continue;
    }
    break;
  }
  return { family, weight, italic };
}

/**
 * The nearest weight the family actually publishes, so a css2 request can never lose a face on us.
 * Figma reports intermediate weights (a variable font's slider at 750); css2's `wght@` tuples are
 * the named instances, so anything off the 100-step ladder has to be normalised first.
 */
function snapWeight(rec: GoogleFontRecord, wantedRaw: number, italic: boolean): number {
  const wanted = Math.min(900, Math.max(100, Math.round(wantedRaw / 100) * 100));
  if (googleFontHasWeight(rec, wanted, italic)) return wanted;
  const published = [100, 200, 300, 400, 500, 600, 700, 800, 900].filter(w =>
    googleFontHasWeight(rec, w, italic)
  );
  // 0 means "this family has no faces on that axis at all" — the caller has to pick another axis
  // rather than send a weight Google would answer nothing for (`Molle` is the one such family).
  if (!published.length) return 0;
  return published.reduce(
    (best, w) => (Math.abs(w - wanted) < Math.abs(best - wanted) ? w : best),
    published[0]
  );
}

function publishedWeights(rec: GoogleFontRecord, wanted: number[], italic: boolean): number[] {
  const list = wanted.filter(w => w > 0);
  const snapped = (list.length ? list : [400]).map(w => snapWeight(rec, w, italic)).filter(w => w > 0);
  return [...new Set(snapped)].sort((a, b) => a - b);
}

/**
 * Resolves one family name (plus optional weight/italic hints from the layer) into what should be
 * fetched and what should be written into `font-family`.
 */
export function resolveFontFamily(raw: string, weight = 400, italic = false): FontResolution {
  const stripped = splitStyleSuffix(raw);
  // The name a design carries wins if Google hosts it as-is: "Archivo Black", "Bungee Hairline" and
  // "Cormorant Upright" are real families whose last word happens to be a style. Only when nothing
  // matches do we read it as a static instance ("Manrope SemiBold") or a PostScript name, whose
  // "InterTight" half still has to be spaced out to find "Inter Tight".
  const rec =
    lookupGoogleFont(raw) ||
    lookupGoogleFont(stripped.family) ||
    lookupGoogleFont(stripped.family.replace(/([a-z0-9])([A-Z])/g, '$1 $2'));
  const family = rec ? rec.family : stripped.family || String(raw || '').trim();
  const base: FontResolution = {
    raw: String(raw || '').trim(),
    family,
    weights: [],
    italics: [],
    onGoogle: Boolean(rec),
    aliases: [String(raw || '').trim()].filter(Boolean),
    renamed: rec ? rec.family.toLowerCase() !== String(raw || '').trim().toLowerCase() : false
  };
  if (!rec) {
    base.weights = [Math.min(900, Math.max(100, Math.round(weight / 100) * 100))];
    if (italic || stripped.italic) base.italics = [...base.weights];
    return base;
  }
  const wantWeight = weight || stripped.weight || 400;
  base.weights = publishedWeights(rec, [wantWeight], false);
  if (italic || stripped.italic) base.italics = publishedWeights(rec, [wantWeight], true);
  return base;
}

/** Whether the family publishes anything on that axis. */
function publishesOnAxis(rec: GoogleFontRecord, italic: boolean): boolean {
  return [100, 200, 300, 400, 500, 600, 700, 800, 900].some(w => googleFontHasWeight(rec, w, italic));
}

/** A family with no italic cuts must not be asked for one — the browser slants the upright face itself. */
function publishesItalics(rec: GoogleFontRecord): boolean {
  return publishesOnAxis(rec, true);
}

function isSystemFamily(key: string): boolean {
  return SYSTEM_FONTS.has(key);
}

/**
 * Walks a layer tree and merges every text style into a font plan: what can be fetched, what
 * Google Fonts does not host, and what the browser already has.
 */
export function planFonts(root: InspectLayer, forExport = false): FontPlan {
  interface Bucket {
    family: string;
    raws: Set<string>;
    weights: Set<number>;
    italics: Set<number>;
    rec: GoogleFontRecord | null;
  }
  const buckets = new Map<string, Bucket>();
  const walk = (node: InspectLayer) => {
    const t = node.typography;
    const raw = t?.fontFamily?.trim();
    if (raw) {
      const res = resolveFontFamily(raw, t?.fontWeight || 400, Boolean(t?.italic));
      const key = res.family.toLowerCase();
      const bucket =
        buckets.get(key) ||
        {
          family: res.family,
          raws: new Set<string>(),
          weights: new Set<number>(),
          italics: new Set<number>(),
          rec: lookupGoogleFont(res.family)
        };
      bucket.raws.add(raw);
      const weight = t?.fontWeight || res.weights[0] || 400;
      if (weight > 0) bucket.weights.add(weight);
      if (t?.italic) bucket.italics.add(weight);
      buckets.set(key, bucket);
    }
    for (const c of node.children || []) walk(c);
  };
  walk(root);

  const plan: FontPlan = { loadable: [], unavailable: [], system: [] };
  for (const bucket of buckets.values()) {
    const raw = [...bucket.raws][0] || bucket.family;
    const rec = bucket.rec;
    if (rec) {
      const alreadyLoaded = forExport ? undefined : STUDIO_LOADED_WEIGHTS.get(rec.family.toLowerCase());
      // `Molle` is the one family on Google Fonts that ships no upright cut at all — asking for its
      // `wght@400` gets nothing back, so a family like that is requested on the italic axis instead.
      const uprightAxis = publishesOnAxis(rec, false);
      const weights = uprightAxis
        ? publishedWeights(rec, [...bucket.weights], false).filter(w => !alreadyLoaded?.includes(w))
        : [];
      // The studio's sheet carries no italic cuts, so an italic ask is never "already loaded".
      const italics = [
        ...new Set([
          ...(!uprightAxis ? publishedWeights(rec, [...bucket.weights], true) : []),
          ...(bucket.italics.size && publishesItalics(rec) ? publishedWeights(rec, [...bucket.italics], true) : [])
        ])
      ].sort((a, b) => a - b);
      // An empty pair here means every weight the design uses is already on screen.
      if (weights.length || italics.length) {
        plan.loadable.push({
          raw,
          aliases: [...bucket.raws],
          family: rec.family,
          weights,
          italics,
          onGoogle: true,
          renamed: rec.family.toLowerCase() !== raw.toLowerCase()
        });
      }
      continue;
    }
    const res: FontResolution = {
      raw,
      aliases: [...bucket.raws],
      family: bucket.family,
      weights: [...new Set([...bucket.weights].map(w => Math.min(900, Math.max(100, Math.round(w / 100) * 100))))].sort((a, b) => a - b),
      italics: [],
      onGoogle: false,
      renamed: bucket.family.toLowerCase() !== raw.toLowerCase()
    };
    (isSystemFamily(raw.toLowerCase()) ? plan.system : plan.unavailable).push(res);
  }
  return plan;
}

/** Same as {@link planFonts}, for callers that only need the loadable families. */
export function collectFontSpecs(root: InspectLayer, forExport = false): Map<string, Set<number>> {
  const map = new Map<string, Set<number>>();
  for (const res of planFonts(root, forExport).loadable) map.set(res.family, new Set(res.weights));
  return map;
}

function hrefFor(families: FontResolution[]): string {
  const parts = families.map(res => {
    const sorted = [...new Set(res.weights)].sort((a, b) => a - b);
    const encoded = encodeURIComponent(res.family).replace(/%20/g, '+');
    if (res.italics.length) {
      const pairs = [
        ...sorted.map(w => `0,${w}`),
        ...[...new Set(res.italics)].sort((a, b) => a - b).map(w => `1,${w}`)
      ];
      return `family=${encoded}:ital,wght@${pairs.join(';')}`;
    }
    return `family=${encoded}:wght@${sorted.join(';') || 400}`;
  });
  return `https://fonts.googleapis.com/css2?${parts.join('&')}&display=swap`;
}

/**
 * The css2 URLs a page needs, chunked so that a request carrying a family Google cannot serve (which
 * returns a 400 and no faces at all) cannot also swallow the hosted families that shared its URL.
 * Empty when there is nothing to fetch.
 */
export function buildGoogleFontsHrefs(
  root: InspectLayer,
  extraFamilies: Array<{ family: string; weights?: number[]; italic?: boolean }> = [],
  forExport = false
): string[] {
  const plan = planFonts(root, forExport);
  const list = [...plan.loadable];
  const byFamily = new Map(list.map(r => [r.family.toLowerCase(), r]));
  for (const extra of extraFamilies) {
    const rec = lookupGoogleFont(extra.family);
    if (!rec) continue;
    const weights = extra.weights?.length ? extra.weights : [400];
    const existing = byFamily.get(rec.family.toLowerCase());
    if (existing) {
      // Union, never skip: a caller that says "this page also needs Inter 400 for its body text"
      // must not lose that weight just because the design only used Inter 600 somewhere.
      existing.weights = publishedWeights(rec, [...existing.weights, ...weights], false);
      if (extra.italic) existing.italics = publishedWeights(rec, [...existing.italics, ...weights], true);
      continue;
    }
    const added: FontResolution = {
      raw: extra.family,
      aliases: [extra.family],
      family: rec.family,
      weights: publishedWeights(rec, weights, false),
      italics: extra.italic ? publishedWeights(rec, weights, true) : [],
      onGoogle: true,
      renamed: false
    };
    byFamily.set(rec.family.toLowerCase(), added);
    list.push(added);
  }
  const hrefs: string[] = [];
  for (let i = 0; i < list.length; i += FAMILIES_PER_REQUEST) {
    hrefs.push(hrefFor(list.slice(i, i + FAMILIES_PER_REQUEST)));
  }
  return hrefs;
}

/** Every family, one request. Kept for callers that only ever expect a single <link>. */
export function buildGoogleFontsHref(
  root: InspectLayer,
  extraFamilies: Array<{ family: string; weights?: number[]; italic?: boolean }> = [],
  forExport = false
): string {
  return buildGoogleFontsHrefs(root, extraFamilies, forExport).join('\n');
}

/** Families mentioned by the design that Google Fonts does not host — the ones nobody can fix by adding a link. */
export function missingFontFamilies(root: InspectLayer): string[] {
  return planFonts(root)
    .unavailable.map(r => r.raw || r.family)
    .filter(Boolean);
}

/**
 * The `font-family` stack for one layer: the family we can load, then the name the design used (a
 * locally installed static instance still matches it), then a generic. Quoting keeps names with
 * spaces and dots valid.
 */
export function fontFamilyStack(t: TypographySpec | undefined): string {
  const raw = String(t?.fontFamily || '').trim();
  if (!raw) return 'system-ui, sans-serif';
  return stackFor(resolveFontFamily(raw, t?.fontWeight || 400, Boolean(t?.italic)));
}

/**
 * The CSS stack for a resolved family: the family a <link> can actually load, then every spelling the
 * design used — a locally installed static instance still matches those — then the generic that fits.
 * The catalog stores the category as one letter (s sans, r serif, d display, m mono, h handwriting)
 * and the generic has to match it, or a serif design falls back to Arial.
 */
export function stackFor(res: FontResolution): string {
  const quoted: string[] = [];
  const push = (name: string) => {
    const cleaned = `'${String(name).trim().replace(/'/g, '')}'`;
    if (cleaned === "''") return;
    if (quoted.some(q => q.toLowerCase() === cleaned.toLowerCase())) return;
    quoted.push(cleaned);
  };
  if (res.onGoogle) push(res.family);
  push(res.raw);
  for (const alias of res.aliases || []) push(alias);
  if (!quoted.length) return 'system-ui, sans-serif';
  quoted.push(GENERIC_BY_CATEGORY[lookupGoogleFont(res.family)?.category || ''] || 'sans-serif');
  return quoted.join(', ');
}

/**
 * What has already been injected, keyed by `family wght@…` rather than by family: a second screen
 * that uses the same face at a new weight must still get its stylesheet, or it renders in the
 * fallback and looks like the font never loaded.
 */
const loadedRequests = new Set<string>();
const failedFamilies = new Set<string>();

/** Families a previous injection failed to load (offline, blocked, unhosted). */
export function failedFontFamilies(): string[] {
  return [...failedFamilies].sort();
}

/** Test hook / re-import hook: forget which families were already injected. */
export function resetFontLoading(): void {
  loadedRequests.clear();
  failedFamilies.clear();
}

/**
 * Injects the deduped Google Fonts <link>s for the faces an imported screen uses, so the canvas
 * shows the designer's typography instead of a fallback. One <link> per request chunk: a network
 * failure on one chunk must not lose the other fonts, so a failed chunk is remembered and reported
 * to the UI rather than swallowed.
 */
export function ensureGoogleFontsLoaded(root: InspectLayer): { requested: string[]; missing: string[] } {
  const plan = planFonts(root);
  const requested: string[] = [];
  if (typeof document !== 'undefined') {
    for (const group of splitIntoChunks(plan.loadable, FAMILIES_PER_REQUEST)) {
      const fresh = group.filter(res => !loadedRequests.has(requestKey(res)));
      if (!fresh.length) continue;
      for (const res of fresh) loadedRequests.add(requestKey(res));
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = hrefFor(fresh);
      link.setAttribute('data-devready-gfonts', '1');
      const names = fresh.map(res => res.family);
      link.addEventListener('error', () => {
        for (const res of fresh) {
          failedFamilies.add(res.family);
          loadedRequests.delete(requestKey(res));
        }
      });
      document.head.appendChild(link);
      requested.push(...names);
    }
  }
  return {
    requested,
    missing: [...new Set([...plan.unavailable.map(r => r.raw || r.family), ...failedFontFamilies()])].filter(Boolean)
  };
}

/** Dedup key for an injected request: the family plus the exact axes it asked for. */
function requestKey(res: FontResolution): string {
  return `${res.family.toLowerCase()}|${[...res.weights].sort((a, b) => a - b).join(',')}|${[...res.italics].sort((a, b) => a - b).join(',')}`;
}

/**
 * Re-exported so the canvas, the handoff doc and the tests can ask "does Google host this face at
 * this weight?" without reaching into `src/data` — the same catalog the Figma plugin reads.
 */
export { googleFontHasWeight, lookupGoogleFont } from '../data/googleFontsCatalog';

function splitIntoChunks<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}
