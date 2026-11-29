import type { InspectLayer } from '../types';

const SYSTEM_OR_LOADED_FONTS = new Set([
  'inter',
  'jetbrains mono',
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
  'roboto', // loaded on demand only if not system, actually load Roboto too!
  'times new roman',
  'georgia',
  'verdana',
  'tahoma',
  'courier new',
  'apple-system',
  '-apple-system',
  'blinkmacsystemfont'
]);

// Keep Roboto loadable from Google Fonts on non-Android desktops
SYSTEM_OR_LOADED_FONTS.delete('roboto');

const loadedFamilies = new Set<string>();

/**
 * The studio loads these faces for its own UI, so the app never needs to fetch them — but a
 * consumer's app does not have them either, and they are not installed on Windows/macOS/Linux.
 * Anything generated *for the outside world* must therefore still ship a <link> for them.
 */
const STUDIO_ONLY_FONTS = new Set(['inter', 'jetbrains mono']);

function isExternal(key: string, forExport: boolean): boolean {
  if (!key || !/^[a-z0-9\s-]+$/.test(key)) return false;
  if (!SYSTEM_OR_LOADED_FONTS.has(key)) return true;
  return forExport && STUDIO_ONLY_FONTS.has(key);
}

/** Collect unique external font families & weights used inside a layer tree. */
export function collectFontSpecs(root: InspectLayer, forExport = false): Map<string, Set<number>> {
  const map = new Map<string, Set<number>>();
  const walk = (node: InspectLayer) => {
    const raw = node.typography?.fontFamily?.trim();
    if (raw) {
      const key = raw.toLowerCase();
      if (isExternal(key, forExport)) {
        let weights = map.get(raw);
        if (!weights) {
          weights = new Set<number>();
          map.set(raw, weights);
        }
        const w = Math.min(900, Math.max(100, Math.round((node.typography?.fontWeight || 400) / 100) * 100));
        weights.add(w);
      }
    }
    if (node.children) {
      for (const c of node.children) walk(c);
    }
  };
  walk(root);
  return map;
}

function fontHref(families: Array<{ family: string; weights: number[] }>): string {
  const parts = families
    .slice(0, 10)
    .map(({ family, weights }) => {
      const sorted = [...new Set(weights.length ? weights : [400])].sort((a, b) => a - b);
      const encoded = encodeURIComponent(family).replace(/%20/g, '+');
      return `family=${encoded}:wght@${sorted.join(';')}`;
    });
  if (parts.length === 0) return '';
  return `https://fonts.googleapis.com/css2?${parts.join('&')}&display=swap`;
}

/**
 * Builds the deduped Google Fonts css2 URL for a layer tree without touching the DOM.
 * Needed by sandboxed iframes / exported HTML files, which live in their own document
 * and therefore cannot inherit the <link> this app injects into its own <head>.
 */
export function buildGoogleFontsHref(
  root: InspectLayer,
  extraFamilies: Array<{ family: string; weights?: number[] }> = [],
  forExport = false
): string {
  const specs = collectFontSpecs(root, forExport);
  const families: Array<{ family: string; weights: number[] }> = [];
  const seen = new Set<string>();
  for (const [family, weights] of specs.entries()) {
    seen.add(family.toLowerCase());
    families.push({ family, weights: [...weights] });
  }
  for (const extra of extraFamilies) {
    if (seen.has(extra.family.toLowerCase())) continue;
    seen.add(extra.family.toLowerCase());
    families.push({ family: extra.family, weights: extra.weights || [400, 500, 600, 700] });
  }
  return fontHref(families);
}

/**
 * Dynamically injects a single deduped Google Fonts <link> for fonts used in
 * imported Figma screens so vector previews render with real typography.
 */
export function ensureGoogleFontsLoaded(root: InspectLayer): string[] {
  if (typeof document === 'undefined') return [];
  const specs = collectFontSpecs(root);
  const fresh: Array<{ family: string; weights: number[] }> = [];

  for (const [family, weights] of specs.entries()) {
    const norm = family.toLowerCase();
    if (loadedFamilies.has(norm)) continue;
    loadedFamilies.add(norm);
    fresh.push({ family, weights: [...weights] });
  }

  if (fresh.length === 0) return [];

  const href = fontHref(fresh);
  if (!href) return [];

  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  link.setAttribute('data-devready-gfonts', '1');
  document.head.appendChild(link);
  return [...specs.keys()];
}
