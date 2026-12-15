/**
 * The Zeplin-style project styleguide: every colour, type style, spacing step, radius and SVG asset the
 * workspace actually contains, derived from the decks — not from a service someone has to pay for.
 *
 * It lives here rather than in `ReadyForDevFeed` for one reason: the rule that matters (a handoff carries the
 * vectors on its *layers* and none in its asset list) is data, and data deserves a test instead of a screenshot.
 */
import type { AssetEntry, DevReadyBundle, InspectLayer } from '../types';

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
      if (tok.category === 'color' && /^#[0-9a-f]{3,8}$/i.test(tok.value)) {
        const hex = tok.value.toUpperCase();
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
    walkLayers(sc.root, layer => {
      if (layer.fills) {
        for (const f of layer.fills) {
          if (f.type === 'SOLID' && f.color) {
            const hex = f.color.toUpperCase();
            const cleanTok = f.token ? f.token.replace(/^--/, '') : undefined;
            const cur = colorMap.get(hex) || { tokenName: cleanTok, screenIds: new Set<string>() };
            if (!cur.tokenName && cleanTok) cur.tokenName = cleanTok;
            cur.screenIds.add(sc.id);
            colorMap.set(hex, cur);
          }
        }
      }
      if (layer.typography) {
        const t = layer.typography;
        const k = `${t.fontFamily}|${t.fontWeight}|${t.fontSize}|${t.lineHeight}`;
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
