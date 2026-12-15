import type { DevReadyBundle, InspectLayer } from '../types';
import { contrastRatio } from './a11y';
import { flattenLayers } from './measure';
import { paletteKey } from './color';

export type LintCategory = 'a11y' | 'token' | 'grid';

export interface LintIssue {
  id: string;
  layerId: string;
  layerName: string;
  category: LintCategory;
  severity: 'error' | 'warn';
  message: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /**
   * The flagged layer's own turn, carried so the ring the canvas draws around the finding sits on the pixels the
   * finding is about. An issue box without it frames a rotated layer's empty corners.
   */
  rotation?: number;
}

export interface DesignLintReport {
  issues: LintIssue[];
  counts: { all: number; a11y: number; token: number; grid: number };
  /**
   * The spacing step the deck was measured against (`detectGridBase`). It is part of the report because the
   * number is meaningless without it: "3 off-grid values" from a panel is a complaint, "3 of 41 spacing values
   * sit off this file's 8px scale" is a finding, and the pre-handoff review (`lib/review.ts`) prints the second.
   */
  gridBase: number;
}

function resolveBgHex(layer: InspectLayer, parentBg: string): string {
  const f = layer.fills?.find(x => x.type === 'SOLID' && x.color && (x.opacity === undefined || x.opacity > 0.6));
  return f?.color || parentBg;
}

function isOnGrid(val: number, step: number): boolean {
  return Math.round(val) % step === 0;
}

/**
 * The spacing scale the file was actually built on, instead of a hardcoded 4.
 *
 * A hardcoded step is wrong twice over: an 8pt file gets told its 16px padding is off-grid the moment one 2px
 * hairline shows up, and a 2pt file passes everything because every even number is "on the 4px grid". So the
 * step is inferred from the spacing the design uses — 8 if 70% of values sit on it, then 4, then 2 — and the
 * message quotes the number back, because "off *your* 8px grid" is actionable and "off 4px" is not.
 */
function detectGridBase(layers: InspectLayer[]): number {
  const values: number[] = [];
  for (const l of layers) {
    const al = l.autoLayout;
    if (!al) continue;
    for (const v of [al.gap, al.paddingTop, al.paddingRight, al.paddingBottom, al.paddingLeft]) {
      if (typeof v === 'number' && v > 0) values.push(Math.round(v));
    }
  }
  if (!values.length) return 4;
  for (const base of [8, 4, 2]) {
    const onScale = values.filter(v => v % base === 0).length;
    if (onScale / values.length >= 0.7) return base;
  }
  return 4;
}

/**
 * Fast, pure Canvas Design Lint analyzer:
 * 1. WCAG AA contrast failures on TEXT layers
 * 2. Hardcoded (unbound) solid colors on fills/strokes
 * 3. Off-4px-grid auto-layout gap/padding or frame dimensions
 */
export function runDesignLint(bundle: DevReadyBundle): DesignLintReport {
  const issues: LintIssue[] = [];
  // Both sides of this comparison are text, and the same colour reaches the app as `#0d99ff`, `#0D99FF`,
  // `rgb(13, 153, 255)` and `rgb(13 153 255)`. Comparing strings called every pasted fill "hardcoded" —
  // including the ones that *are* the token — and a panel that cries wolf is a panel nobody reads.
  const tokenHexes = new Set(
    bundle.tokens
      .filter(t => t.category === 'color')
      .map(t => paletteKey(t.value))
      .filter((k): k is string => !!k)
  );
  const colourIsNamed = (raw: unknown, opacity = 1) => {
    const key = paletteKey(raw, opacity);
    return !!key && tokenHexes.has(key);
  };

  // Build effective background map top-down
  const bgMap = new Map<string, string>();
  const walkBg = (node: InspectLayer, inheritedBg: string) => {
    const bg = node.type === 'TEXT' ? inheritedBg : resolveBgHex(node, inheritedBg);
    bgMap.set(node.id, bg);
    if (node.children) {
      for (const c of node.children) walkBg(c, bg);
    }
  };
  walkBg(bundle.root, bundle.backgroundColor || '#FFFFFF');

  const MAX_SCAN = 1200;
  const MAX_ISSUES = 120;
  const layers = flattenLayers(bundle.root);
  const gridBase = detectGridBase(layers);
  let scanned = 0;
  for (const l of layers) {
    if (scanned >= MAX_SCAN || issues.length >= MAX_ISSUES) break;
    if (l.visible === false || l.id === bundle.root.id) continue;
    scanned++;

    // 1. Contrast check on TEXT layers
    if (l.type === 'TEXT' && l.text && l.text.trim().length > 0) {
      const fg = l.fills?.find(f => f.type === 'SOLID' && f.color)?.color;
      const bg = bgMap.get(l.id) || bundle.backgroundColor || '#FFFFFF';
      if (fg && bg) {
        const ratio = contrastRatio(fg, bg);
        const fontSize = l.typography?.fontSize || 14;
        const fontWeight = l.typography?.fontWeight || 400;
        const isLarge = fontSize >= 18.66 || (fontSize >= 14 && fontWeight >= 700);
        const minRatio = isLarge ? 3.0 : 4.5;
        if (ratio !== null && ratio > 0 && ratio < minRatio) {
          issues.push({
            id: `lint-a11y-${l.id}`,
            layerId: l.id,
            layerName: l.name,
            rotation: l.rotation || 0,
      category: 'a11y',
            severity: 'error',
            message: `Low contrast ${ratio.toFixed(2)}:1 (needs ${minRatio}:1 AA)`,
            x: l.x,
            y: l.y,
            width: l.width,
            height: l.height
          });
        }
      }
    }

    // 2. Hardcoded (unbound) color check — a border colour is as unbound as a fill colour is
    const unboundFill = l.fills?.find(
      f => f.type === 'SOLID' && f.color && !f.token && !colourIsNamed(f.color, f.opacity ?? 1)
    );
    const unboundStroke = unboundFill?.color
      ? undefined
      : l.strokes?.find(st => st.color && !st.token && !colourIsNamed(st.color, l.opacity ?? 1));
    const unbound = unboundFill?.color || unboundStroke?.color;
    if (unbound) {
      issues.push({
        id: `lint-tok-${l.id}`,
        layerId: l.id,
        layerName: l.name,
            rotation: l.rotation || 0,
      category: 'token',
        severity: 'warn',
        message: `Hardcoded ${unboundFill?.color ? 'fill' : 'border'} ${unbound} (no design token)`,
        x: l.x,
        y: l.y,
        width: l.width,
        height: l.height
      });
    }

    // 3. Off-grid spacing check (auto-layout gap/padding)
    if (l.autoLayout) {
      const al = l.autoLayout;
      const badParts: string[] = [];
      if (al.gap > 0 && !isOnGrid(al.gap, gridBase)) badParts.push(`gap ${al.gap}px`);
      // Every side, not the first one: an input with 15/14/15/14 padding is one mistake reported twice, and
      // fixing only the padding the panel named leaves the other one in the CSS.
      for (const side of ['top', 'right', 'bottom', 'left'] as const) {
        const v = al[`padding${side[0].toUpperCase()}${side.slice(1)}` as 'paddingTop'];
        if (v > 0 && !isOnGrid(v, gridBase)) badParts.push(`padding-${side} ${v}px`);
      }
      if (badParts.length > 0) {
        issues.push({
          id: `lint-grid-${l.id}`,
          layerId: l.id,
          layerName: l.name,
            rotation: l.rotation || 0,
      category: 'grid',
          severity: 'warn',
          message: `Off ${gridBase}px grid (${badParts.join(', ')})`,
          x: l.x,
          y: l.y,
          width: l.width,
          height: l.height
        });
      }
    }
  }

  let a11y = 0;
  let token = 0;
  let grid = 0;
  for (const i of issues) {
    if (i.category === 'a11y') a11y++;
    else if (i.category === 'token') token++;
    else grid++;
  }

  return {
    issues,
    counts: { all: issues.length, a11y, token, grid },
    gridBase
  };
}
