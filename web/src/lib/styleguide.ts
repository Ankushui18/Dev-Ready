/**
 * The Zeplin-style project styleguide: every colour, type style, spacing step, radius and SVG asset the
 * workspace actually contains, derived from the decks — not from a service someone has to pay for.
 *
 * It lives here rather than in `ReadyForDevFeed` for one reason: the rule that matters (a handoff carries the
 * vectors on its *layers* and none in its asset list) is data, and data deserves a test instead of a screenshot.
 */
import type { AssetEntry, DevReadyBundle, InspectLayer } from '../types';
import { colorsInCss, paletteKey } from './color';

export interface StyleColorEntry {
  hex: string;
  tokenName?: string;
  screensCount: number;
}

export interface StyleTypeEntry {
  key: string;
  fontFamily: string;
  fontWeight: number;
  fontSize: number;
  lineHeight: number;
  /** Tracking is part of the style, and a developer cannot copy what the guide never printed. */
  letterSpacing?: number;
  italic?: boolean;
  textTransform?: string;
  sample: string;
  count: number;
}

export interface StyleAssetEntry extends AssetEntry {
  screenName: string;
}

export function walkLayers(layer: InspectLayer, fn: (l: InspectLayer) => void) {
  fn(layer);
  if (layer.children) {
    for (const c of layer.children) walkLayers(c, fn);
  }
}

/** Figma's node names are the icon's only label once it leaves the file, so they get slugified, not dropped. */
export function assetNameOf(layerName: string): string {
  return (layerName || 'icon').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'icon';
}

export interface Styleguide {
  colors: StyleColorEntry[];
  typography: StyleTypeEntry[];
  spacing: number[];
  radii: number[];
  assets: StyleAssetEntry[];
}

export function buildStyleguide(screens: DevReadyBundle[], query = ''): Styleguide {
  const colorMap = new Map<string, { tokenName?: string; screenIds: Set<string> }>();
  const typeMap = new Map<string, StyleTypeEntry>();
  const spacingSet = new Set<number>();
  const radiusSet = new Set<number>();
  const assets: StyleAssetEntry[] = [];
  const seenAssetKey = new Set<string>();

  const pushAsset = (entry: StyleAssetEntry) => {
    const key = `${entry.name}|${entry.svg || entry.dataUrl || entry.id}`;
    if (seenAssetKey.has(key)) return;
    seenAssetKey.add(key);
    assets.push(entry);
  };

  for (const sc of screens) {
    for (const tok of sc.tokens || []) {
      if (tok.category === 'color') {
        // Not a hex-only test: a token whose value came from a raw payload reads `rgb(13, 153, 255)`, and a
        // guide that prints only `#` values loses the colour nobody can then name.
        const hex = paletteKey(tok.value);
        if (!hex) continue;
        const cur = colorMap.get(hex) || { tokenName: tok.name, screenIds: new Set<string>() };
        if (!cur.tokenName) cur.tokenName = tok.name;
        cur.screenIds.add(sc.id);
        colorMap.set(hex, cur);
      }
      if (tok.category === 'spacing') {
        const n = parseFloat(tok.value);
        if (!Number.isNaN(n) && n > 0) spacingSet.add(Math.round(n));
      }
      if (tok.category === 'radius') {
        const n = parseFloat(tok.value);
        if (!Number.isNaN(n) && n > 0) radiusSet.add(Math.round(n));
      }
    }

    const inlineAssets: StyleAssetEntry[] = [];
    const addColor = (hex: string | null, token?: string) => {
      if (!hex) return;
      const cleanTok = token ? token.replace(/^--/, '') : undefined;
      const cur = colorMap.get(hex) || { tokenName: cleanTok, screenIds: new Set<string>() };
      if (!cur.tokenName && cleanTok) cur.tokenName = cleanTok;
      cur.screenIds.add(sc.id);
      colorMap.set(hex, cur);
    };
    walkLayers(sc.root, layer => {
      // A developer's palette question is "what colours does this product use", and the answer is not only the
      // solid fills: a border colour, a gradient stop and a shadow tint are all values that have to be picked
      // again in code. Reading only `f.color` also lost the fill's own `opacity`, so a 50% blue printed as an
      // opaque one — a swatch that shows the wrong colour is worse than no swatch.
      for (const f of layer.fills || []) {
        if (f.type === 'SOLID' && f.color) addColor(paletteKey(f.color, f.opacity ?? 1), f.token);
        else if (f.gradient) for (const stop of colorsInCss(f.gradient)) addColor(paletteKey(stop), f.token);
      }
      for (const st of layer.strokes || []) addColor(paletteKey(st.color, layer.opacity ?? 1), st.token);
      for (const ef of layer.effects || []) {
        for (const shadow of colorsInCss(ef.color)) addColor(paletteKey(shadow), ef.token);
      }
      if (layer.typography) {
        const t = layer.typography;
        // Two styles that differ only by tracking are two styles; the row has to carry the value codegen and a
        // human both need, and the key has to keep them apart.
        const k = `${t.fontFamily}|${t.fontWeight}|${t.fontSize}|${t.lineHeight}|${t.letterSpacing ?? 0}|${t.italic ? 'i' : ''}|${t.textTransform || 'NONE'}`;
        const prev = typeMap.get(k);
        if (prev) {
          prev.count++;
        } else {
          typeMap.set(k, {
            key: k,
            fontFamily: t.fontFamily,
            fontWeight: t.fontWeight,
            fontSize: t.fontSize,
            lineHeight: t.lineHeight,
            letterSpacing: t.letterSpacing,
            italic: t.italic,
            textTransform: t.textTransform,
            sample: (layer.text || 'The quick brown fox').slice(0, 48),
            count: 1
          });
        }
      }
      if (layer.autoLayout) {
        if (layer.autoLayout.gap > 0) spacingSet.add(Math.round(layer.autoLayout.gap));
        if (layer.autoLayout.paddingTop > 0) spacingSet.add(Math.round(layer.autoLayout.paddingTop));
        if (layer.autoLayout.paddingLeft > 0) spacingSet.add(Math.round(layer.autoLayout.paddingLeft));
      }
      if (typeof layer.radius === 'number' && layer.radius > 0 && layer.radius <= 64) {
        radiusSet.add(Math.round(layer.radius));
      }
      // The vector half of a handoff rides on the layer. `leanScreen` empties `assets` for exactly that reason:
      // markup belongs once per icon, and a tree that already holds it should not pay for a second copy. So the
      // asset list is rebuilt from the tree here, and a shared code shows the same styleguide the sender saw.
      if (layer.svg) {
        inlineAssets.push({
          id: layer.id || assetNameOf(layer.name),
          name: assetNameOf(layer.name),
          format: 'SVG',
          width: Math.round(layer.width || 0),
          height: Math.round(layer.height || 0),
          svg: layer.svg,
          screenName: sc.name
        });
      }
    });

    for (const a of sc.assets || []) pushAsset({ ...a, screenName: sc.name });
    for (const a of inlineAssets) pushAsset(a);
  }

  const q = query.trim().toLowerCase();
  const colors: StyleColorEntry[] = Array.from(colorMap.entries())
    .map(([hex, v]) => ({ hex, tokenName: v.tokenName, screensCount: v.screenIds.size }))
    .filter(c => !q || c.hex.toLowerCase().includes(q) || (c.tokenName || '').toLowerCase().includes(q))
    .sort((a, b) => b.screensCount - a.screensCount || (b.tokenName ? 1 : 0) - (a.tokenName ? 1 : 0));

  const typography = Array.from(typeMap.values())
    .filter(
      t =>
        !q ||
        t.fontFamily.toLowerCase().includes(q) ||
        t.sample.toLowerCase().includes(q) ||
        String(t.fontSize).includes(q)
    )
    .sort((a, b) => b.fontSize - a.fontSize || b.fontWeight - a.fontWeight);

  const spacing = Array.from(spacingSet).sort((a, b) => a - b).slice(0, 14);
  const radii = Array.from(radiusSet).sort((a, b) => a - b).slice(0, 12);
  const filteredAssets = assets.filter(a => !q || a.name.toLowerCase().includes(q) || a.screenName.toLowerCase().includes(q));

  return { colors, typography, spacing, radii, assets: filteredAssets };
}
