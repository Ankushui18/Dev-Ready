import type { InspectLayer, UnitMode } from '../types';

export interface RedlineSegment {
  id: string;
  orientation: 'horizontal' | 'vertical';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  distance: number;
  labelX: number;
  labelY: number;
  /** Optional dashed guide line extending from the target box to the measurement */
  guide?: { x1: number; y1: number; x2: number; y2: number };
}

export interface PaddingOverlay {
  side: 'top' | 'right' | 'bottom' | 'left';
  x: number;
  y: number;
  width: number;
  height: number;
  value: number;
}

export interface GapOverlay {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  value: number;
}

export interface ArtboardLocalRect {
  x: number;
  y: number;
  width: number;
  height: number;
  /**
   * The layer's own rotation, in degrees. Since `rotationAwareBox` put the *true* size back on a rotated layer,
   * an overlay drawn as an axis-aligned rect at (x, y, width, height) is a box the design never painted: a
   * 240×60 plate turned 15° has a ring floating off three of its corners. Callers that paint into SVG or CSS
   * rotate by this value about the centre — which is also where the label chip already sits, because a rotation
   * about the centre does not move the centre.
   */
  rotation: number;
}

/**
 * Rebases a layer rect onto its artboard origin. InspectLayer x/y are stored in absolute canvas
 * space (a frame imported from a multi-artboard page rarely starts at 0,0), so overlays painted
 * inside an artboard-sized box — diff rings, hit targets, annotation chips — must subtract the
 * root's own x/y or everything slides by exactly the artboard offset.
 */
export function toArtboardLocalRect(layer: InspectLayer, root?: InspectLayer | null): ArtboardLocalRect {
  const ox = Number(root?.x) || 0;
  const oy = Number(root?.y) || 0;
  return {
    x: (Number(layer.x) || 0) - ox,
    y: (Number(layer.y) || 0) - oy,
    width: Number(layer.width) || 0,
    height: Number(layer.height) || 0,
    rotation: Number(layer.rotation) || 0
  };
}

/** A box in absolute canvas space. */
export interface Bounds {
  left: number;
  right: number;
  top: number;
  bottom: number;
  cx: number;
  cy: number;
  width: number;
  height: number;
}

/**
 * The box a rotated layer actually paints, as an axis-aligned rectangle.
 *
 * `x/y/width/height` on an `InspectLayer` are the layer's own size (see `rotationAwareBox` in the bridge and the
 * REST importer), so for a turned layer they describe the *inset* rectangle, not the pixels on screen. Redlines
 * have to be measured against what is visible: Figma measures a rotated shape by its bounds, and a distance to a
 * 240×60 plate turned 15° is worthless if it is computed from a box that is 44px shorter than the thing it is
 * measuring. Rotation about the centre keeps the centre, which is why only the half-extents change here.
 *
 * The half-extent form (`w/2·|cos| + h/2·|sin|`) is used rather than transforming four corners because it is
 * exact for a rectangle and does not need the corner arithmetic to be right in three call sites.
 */
export function visualBounds(layer: InspectLayer): Bounds {
  const w = Number(layer.width) || 0;
  const h = Number(layer.height) || 0;
  const x = Number(layer.x) || 0;
  const y = Number(layer.y) || 0;
  const cx = x + w / 2;
  const cy = y + h / 2;
  const deg = Number(layer.rotation) || 0;
  if (!deg) {
    return { left: x, right: x + w, top: y, bottom: y + h, cx, cy, width: w, height: h };
  }
  const rad = (deg * Math.PI) / 180;
  // JS trig on exact right angles returns 1.2e-16, not 0, which would make a layer turned 180° measure a
  // different box from the same layer unturned — and print a redline that differs in the last decimal from the
  // one above it. Snap the near-axis cases before they reach the arithmetic.
  const snap = (v: number) => (v < 1e-9 ? 0 : Math.abs(v - 1) < 1e-9 ? 1 : v);
  const c = snap(Math.abs(Math.cos(rad)));
  const si = snap(Math.abs(Math.sin(rad)));
  const hw = (w * c + h * si) / 2;
  const hh = (w * si + h * c) / 2;
  return { left: cx - hw, right: cx + hw, top: cy - hh, bottom: cy + hh, cx, cy, width: hw * 2, height: hh * 2 };
}

/**
 * The SVG `transform` that puts an overlay on a turned layer, or `undefined` when there is nothing to turn.
 *
 * Every selection ring, hover box, padding band and gap band in the canvas is drawn as an axis-aligned rect from
 * `x/y/width/height` — which since `rotationAwareBox` is the layer's *own* box, not the box it paints. Drawing an
 * unturned ring over a 15° plate frames the wrong pixels, which reads as a bug in the tool rather than in the
 * geometry. The label pills deliberately stay straight: a rotated number is a number nobody reads.
 */
export function svgTurn(layer: { x?: number; y?: number; width?: number; height?: number; rotation?: number }): string | undefined {
  const deg = Number(layer.rotation) || 0;
  if (Math.abs(deg) <= 0.01) return undefined;
  const cx = (Number(layer.x) || 0) + (Number(layer.width) || 0) / 2;
  const cy = (Number(layer.y) || 0) + (Number(layer.height) || 0) / 2;
  return `rotate(${Math.round(deg * 100) / 100} ${cx} ${cy})`;
}

/**
 * Is an artboard coordinate on the painted rectangle of a layer?
 *
 * The inverse rotation, not the bounds: a 400×8 rule turned 30° has a bounding box of ~353×208, and hit-testing
 * against that would let a click 90px above the rule select it. So the point is rotated back into the layer's own
 * frame about its centre and compared against the true box. Nested turns are deliberately not composed — a child
 * of a rotated frame carries unrotated absolute coordinates, so composing here would double-count them.
 */
export function pointHitsLayer(layer: InspectLayer, ax: number, ay: number): boolean {
  const w = Number(layer.width) || 0;
  const h = Number(layer.height) || 0;
  if (!(w > 0 && h > 0)) return false;
  const deg = Number(layer.rotation) || 0;
  const x = Number(layer.x) || 0;
  const y = Number(layer.y) || 0;
  if (!deg) return ax >= x && ax <= x + w && ay >= y && ay <= y + h;
  const cx = x + w / 2;
  const cy = y + h / 2;
  const rad = (-deg * Math.PI) / 180;
  const dx = ax - cx;
  const dy = ay - cy;
  const lx = cx + dx * Math.cos(rad) - dy * Math.sin(rad);
  const ly = cy + dx * Math.sin(rad) + dy * Math.cos(rad);
  return lx >= x && lx <= x + w && ly >= y && ly <= y + h;
}

export function formatUnit(px: number, unit: UnitMode, baseFont = 16): string {
  // Every codegen target and every redline label runs its numbers through here, and they arrive from
  // `layer.width`, percentage maths and `?? 0` fallbacks. A missing length used to print `NaNpx` into the CSS
  // somebody pastes into their app; a zero is the honest answer to "how wide is the thing nobody measured".
  if (typeof px !== 'number' || !Number.isFinite(px)) return unit === 'rem' ? '0rem' : '0px';
  const rounded = Math.round(px * 100) / 100;
  if (unit === 'rem') {
    // A caller that passes 0 as the root font size is not asking for `Infinityrem`.
    const base = Number.isFinite(baseFont) && baseFont > 0 ? baseFont : 16;
    const rem = Math.round((rounded / base) * 1000) / 1000;
    return `${rem}rem`;
  }
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)}px`;
}

export function formatRadius(radius: number | [number, number, number, number] | undefined, unit: UnitMode): string {
  if (radius === undefined) return '0';
  if (typeof radius === 'number') return formatUnit(radius, unit);
  const [tl, tr, br, bl] = radius;
  if (tl === tr && tr === br && br === bl) return formatUnit(tl, unit);
  return `${formatUnit(tl, unit)} ${formatUnit(tr, unit)} ${formatUnit(br, unit)} ${formatUnit(bl, unit)}`;
}

/**
 * Computes Inspect redline distance guides between two layers.
 * Handles:
 *  - Child inside Parent (measures all 4 inset distances to container edges)
 *  - Parent containing Child (measures child insets to parent)
 *  - Separate Siblings / Disjoint Layers (measures horizontal & vertical gaps + alignment guides)
 *  - Overlapping Layers (measures edge-to-edge offsets)
 */
export function computeMeasurements(
  selected: InspectLayer,
  target: InspectLayer
): RedlineSegment[] {
  if (selected.id === target.id) return [];

  // Measured against what the layers paint, not what the wire calls their size. For an unrotated pair
  // `visualBounds` returns the box unchanged, so every existing redline is bit-identical; for a turned layer the
  // numbers now describe the thing on screen. This is the tail of row 32: the size was fixed at import, and the
  // measurement was still reading the pre-fix rectangle.
  const a = visualBounds(selected);
  const b = visualBounds(target);

  const aInsideB = a.left >= b.left - 0.5 && a.right <= b.right + 0.5 && a.top >= b.top - 0.5 && a.bottom <= b.bottom + 0.5;
  const bInsideA = b.left >= a.left - 0.5 && b.right <= a.right + 0.5 && b.top >= a.top - 0.5 && b.bottom <= a.bottom + 0.5;

  const lines: RedlineSegment[] = [];

  if (aInsideB || bInsideA) {
    const inner = aInsideB ? a : b;
    const outer = aInsideB ? b : a;

    const topDist = inner.top - outer.top;
    const bottomDist = outer.bottom - inner.bottom;
    const leftDist = inner.left - outer.left;
    const rightDist = outer.right - inner.right;

    if (topDist > 0.5) {
      lines.push({
        id: 'inset-top',
        orientation: 'vertical',
        x1: inner.cx,
        y1: outer.top,
        x2: inner.cx,
        y2: inner.top,
        distance: topDist,
        labelX: inner.cx,
        labelY: outer.top + topDist / 2
      });
    }
    if (bottomDist > 0.5) {
      lines.push({
        id: 'inset-bottom',
        orientation: 'vertical',
        x1: inner.cx,
        y1: inner.bottom,
        x2: inner.cx,
        y2: outer.bottom,
        distance: bottomDist,
        labelX: inner.cx,
        labelY: inner.bottom + bottomDist / 2
      });
    }
    if (leftDist > 0.5) {
      lines.push({
        id: 'inset-left',
        orientation: 'horizontal',
        x1: outer.left,
        y1: inner.cy,
        x2: inner.left,
        y2: inner.cy,
        distance: leftDist,
        labelX: outer.left + leftDist / 2,
        labelY: inner.cy
      });
    }
    if (rightDist > 0.5) {
      lines.push({
        id: 'inset-right',
        orientation: 'horizontal',
        x1: inner.right,
        y1: inner.cy,
        x2: outer.right,
        y2: inner.cy,
        distance: rightDist,
        labelX: inner.right + rightDist / 2,
        labelY: inner.cy
      });
    }
    return lines;
  }

  // Horizontal distance between disjoint boxes
  if (a.right < b.left) {
    const dist = b.left - a.right;
    const overlapTop = Math.max(a.top, b.top);
    const overlapBottom = Math.min(a.bottom, b.bottom);
    const y = overlapTop < overlapBottom ? (overlapTop + overlapBottom) / 2 : a.cy;
    lines.push({
      id: 'gap-right',
      orientation: 'horizontal',
      x1: a.right,
      y1: y,
      x2: b.left,
      y2: y,
      distance: dist,
      labelX: a.right + dist / 2,
      labelY: y,
      guide: overlapTop >= overlapBottom
        ? { x1: b.left, y1: y, x2: b.left, y2: b.top > y ? b.top : b.bottom }
        : undefined
    });
  } else if (b.right < a.left) {
    const dist = a.left - b.right;
    const overlapTop = Math.max(a.top, b.top);
    const overlapBottom = Math.min(a.bottom, b.bottom);
    const y = overlapTop < overlapBottom ? (overlapTop + overlapBottom) / 2 : a.cy;
    lines.push({
      id: 'gap-left',
      orientation: 'horizontal',
      x1: b.right,
      y1: y,
      x2: a.left,
      y2: y,
      distance: dist,
      labelX: b.right + dist / 2,
      labelY: y,
      guide: overlapTop >= overlapBottom
        ? { x1: b.right, y1: y, x2: b.right, y2: b.top > y ? b.top : b.bottom }
        : undefined
    });
  } else {
    // Horizontally overlapping: show left-edge offset if non-zero
    const leftDiff = Math.abs(a.left - b.left);
    if (leftDiff > 0.5) {
      const y = a.top < b.top ? a.bottom : a.top;
      lines.push({
        id: 'offset-x',
        orientation: 'horizontal',
        x1: Math.min(a.left, b.left),
        y1: y,
        x2: Math.max(a.left, b.left),
        y2: y,
        distance: leftDiff,
        labelX: (a.left + b.left) / 2,
        labelY: y
      });
    }
  }

  // Vertical distance between disjoint boxes
  if (a.bottom < b.top) {
    const dist = b.top - a.bottom;
    const overlapLeft = Math.max(a.left, b.left);
    const overlapRight = Math.min(a.right, b.right);
    const x = overlapLeft < overlapRight ? (overlapLeft + overlapRight) / 2 : a.cx;
    lines.push({
      id: 'gap-bottom',
      orientation: 'vertical',
      x1: x,
      y1: a.bottom,
      x2: x,
      y2: b.top,
      distance: dist,
      labelX: x,
      labelY: a.bottom + dist / 2,
      guide: overlapLeft >= overlapRight
        ? { x1: x, y1: b.top, x2: b.left > x ? b.left : b.right, y2: b.top }
        : undefined
    });
  } else if (b.bottom < a.top) {
    const dist = a.top - b.bottom;
    const overlapLeft = Math.max(a.left, b.left);
    const overlapRight = Math.min(a.right, b.right);
    const x = overlapLeft < overlapRight ? (overlapLeft + overlapRight) / 2 : a.cx;
    lines.push({
      id: 'gap-top',
      orientation: 'vertical',
      x1: x,
      y1: b.bottom,
      x2: x,
      y2: a.top,
      distance: dist,
      labelX: x,
      labelY: b.bottom + dist / 2,
      guide: overlapLeft >= overlapRight
        ? { x1: x, y1: b.bottom, x2: b.left > x ? b.left : b.right, y2: b.bottom }
        : undefined
    });
  } else {
    // Vertically overlapping: show top-edge offset if non-zero
    const topDiff = Math.abs(a.top - b.top);
    if (topDiff > 0.5) {
      const x = a.left < b.left ? a.right : a.left;
      lines.push({
        id: 'offset-y',
        orientation: 'vertical',
        x1: x,
        y1: Math.min(a.top, b.top),
        x2: x,
        y2: Math.max(a.top, b.top),
        distance: topDiff,
        labelX: x,
        labelY: (a.top + b.top) / 2
      });
    }
  }

  return lines;
}

export function computePaddingOverlays(layer: InspectLayer): PaddingOverlay[] {
  const al = layer.autoLayout;
  if (!al) return [];
  const list: PaddingOverlay[] = [];
  if (al.paddingTop > 0) {
    list.push({ side: 'top', x: layer.x, y: layer.y, width: layer.width, height: al.paddingTop, value: al.paddingTop });
  }
  if (al.paddingBottom > 0) {
    list.push({
      side: 'bottom',
      x: layer.x,
      y: layer.y + layer.height - al.paddingBottom,
      width: layer.width,
      height: al.paddingBottom,
      value: al.paddingBottom
    });
  }
  if (al.paddingLeft > 0) {
    list.push({
      side: 'left',
      x: layer.x,
      y: layer.y + al.paddingTop,
      width: al.paddingLeft,
      height: Math.max(0, layer.height - al.paddingTop - al.paddingBottom),
      value: al.paddingLeft
    });
  }
  if (al.paddingRight > 0) {
    list.push({
      side: 'right',
      x: layer.x + layer.width - al.paddingRight,
      y: layer.y + al.paddingTop,
      width: al.paddingRight,
      height: Math.max(0, layer.height - al.paddingTop - al.paddingBottom),
      value: al.paddingRight
    });
  }
  return list;
}

/** Computes Inspect Auto Layout gap bands between consecutive visible children */
export function computeGapOverlays(layer: InspectLayer): GapOverlay[] {
  const al = layer.autoLayout;
  if (!al || !al.gap || al.gap <= 0 || !layer.children || layer.children.length < 2) return [];
  const visible = layer.children.filter(c => c.visible !== false);
  if (visible.length < 2) return [];

  // A wrapped stack is not one line. Figma lays its children into rows (or columns) and puts a space between
  // those bands too, and the old code sorted every child by the main axis and measured consecutive pairs — so on
  // a 2x2 grid it drew one gap out of four, spanned both rows with the band, and never reported the row spacing
  // at all. `flex-wrap` in the generated code does not say what that spacing is either, so this overlay was the
  // only place a developer could have read it.
  if (al.wrap) {
    const horizontal = al.direction === 'HORIZONTAL';
    const main = (l: InspectLayer) => (horizontal ? l.x : l.y) || 0;
    const cross = (l: InspectLayer) => (horizontal ? l.y : l.x) || 0;
    const mainSize = (l: InspectLayer) => Math.max(0, (horizontal ? l.width : l.height) || 0);
    const crossSize = (l: InspectLayer) => Math.max(0, (horizontal ? l.height : l.width) || 0);
    // Cluster by overlapping cross-axis bands rather than by an equal offset: Figma centres the items inside a
    // row, and then the children of one row no longer share a coordinate.
    const bands: InspectLayer[][] = [];
    let bandEnd = -Infinity;
    for (const c of [...visible].sort((a, b) => cross(a) - cross(b))) {
      const last = bands[bands.length - 1];
      if (last && cross(c) <= bandEnd) last.push(c);
      else bands.push([c]);
      bandEnd = Math.max(bands[bands.length - 1] === last ? bandEnd : -Infinity, cross(c) + crossSize(c));
    }
    const wrapped: GapOverlay[] = [];
    const round1 = (v: number) => Math.round(v * 10) / 10;
    bands.forEach((band, bi) => {
      const inBand = [...band].sort((a, b) => main(a) - main(b));
      for (let i = 0; i < inBand.length - 1; i++) {
        const cur = inBand[i];
        const next = inBand[i + 1];
        const start = main(cur) + mainSize(cur);
        const dist = main(next) - start;
        if (dist <= 0.5) continue;
        const lo = Math.min(cross(cur), cross(next));
        const hi = Math.max(cross(cur) + crossSize(cur), cross(next) + crossSize(next));
        wrapped.push(
          horizontal
            ? { id: `gap-h-${bi}-${i}`, x: start, y: lo, width: dist, height: Math.max(8, hi - lo), value: round1(dist) }
            : { id: `gap-v-${bi}-${i}`, x: lo, y: start, width: Math.max(8, hi - lo), height: dist, value: round1(dist) }
        );
      }
      const below = bands[bi + 1];
      if (!below) return;
      const bandFinish = (g: InspectLayer[]) => Math.max(...g.map(c => cross(c) + crossSize(c)));
      const dist = Math.min(...below.map(cross)) - bandFinish(band);
      if (dist <= 0.5) return;
      const all = [...band, ...below];
      const spanLo = Math.min(...all.map(main));
      const spanHi = Math.max(...all.map(c => main(c) + mainSize(c)));
      wrapped.push(
        horizontal
          ? { id: `gap-row-${bi}`, x: spanLo, y: bandFinish(band), width: Math.max(8, spanHi - spanLo), height: dist, value: round1(dist) }
          : { id: `gap-col-${bi}`, x: bandFinish(band), y: spanLo, width: dist, height: Math.max(8, spanHi - spanLo), value: round1(dist) }
      );
    });
    return wrapped;
  }

  const sorted = [...visible].sort((a, b) =>
    al.direction === 'HORIZONTAL' ? a.x - b.x : a.y - b.y
  );

  const gaps: GapOverlay[] = [];
  for (let i = 0; i < sorted.length - 1; i++) {
    const cur = sorted[i];
    const next = sorted[i + 1];
    if (al.direction === 'HORIZONTAL') {
      const startX = cur.x + cur.width;
      const dist = next.x - startX;
      if (dist > 0.5) {
        const top = Math.min(cur.y, next.y);
        const bottom = Math.max(cur.y + cur.height, next.y + next.height);
        gaps.push({
          id: `gap-h-${i}`,
          x: startX,
          y: top,
          width: dist,
          height: Math.max(8, bottom - top),
          value: Math.round(dist * 10) / 10
        });
      }
    } else {
      const startY = cur.y + cur.height;
      const dist = next.y - startY;
      if (dist > 0.5) {
        const left = Math.min(cur.x, next.x);
        const right = Math.max(cur.x + cur.width, next.x + next.width);
        gaps.push({
          id: `gap-v-${i}`,
          x: left,
          y: startY,
          width: Math.max(8, right - left),
          height: dist,
          value: Math.round(dist * 10) / 10
        });
      }
    }
  }
  return gaps;
}

/** Returns ancestor chain [root, ..., selected] for Figma canvas breadcrumb trail */
export function getLayerBreadcrumbs(root: InspectLayer, id: string): InspectLayer[] {
  const path: InspectLayer[] = [];
  function dfs(node: InspectLayer): boolean {
    path.push(node);
    if (node.id === id) return true;
    if (node.children) {
      for (const child of node.children) {
        if (dfs(child)) return true;
      }
    }
    path.pop();
    return false;
  }
  dfs(root);
  return path.length ? path : [root];
}

export function flattenLayers(root: InspectLayer): InspectLayer[] {
  const out: InspectLayer[] = [];
  function walk(node: InspectLayer) {
    if (node.visible === false) return;
    out.push(node);
    if (node.children) {
      for (const child of node.children) walk(child);
    }
  }
  walk(root);
  return out;
}

export function findLayerById(root: InspectLayer, id: string): InspectLayer | null {
  if (root.id === id) return root;
  if (!root.children) return null;
  for (const child of root.children) {
    const hit = findLayerById(child, id);
    if (hit) return hit;
  }
  return null;
}

export function findParentMap(root: InspectLayer): Map<string, InspectLayer> {
  const map = new Map<string, InspectLayer>();
  function walk(node: InspectLayer) {
    if (!node.children) return;
    for (const c of node.children) {
      map.set(c.id, node);
      walk(c);
    }
  }
  walk(root);
  return map;
}

/** Hit-test full layer stack [root, ..., leaf] at artboard coordinates (ax, ay) */
export function hitTestLayerStack(root: InspectLayer, ax: number, ay: number): InspectLayer[] {
  if (root.visible === false) return [];
  // A layer with no area contains exactly one point (ax === root.x) and used to win the hit test there, so
  // clicking an icon that Figma reports as 0×0 selected nothing painted — and painted things are the only
  // thing a developer can click in the design.
  // Rotated layers are hit against their own rectangle (the point is turned back into the layer's frame), so a
  // 400×8 rule turned 30° is clickable along the rule and not across the ~208px tall box drawn around it.
  const inside = pointHitsLayer(root, ax, ay);
  if (!inside && root.clipsContent) return [];

  if (root.children) {
    for (let i = root.children.length - 1; i >= 0; i--) {
      const childStack = hitTestLayerStack(root.children[i], ax, ay);
      if (childStack.length > 0) {
        return [root, ...childStack];
      }
    }
  }
  return inside ? [root] : [];
}

/** Hit-test deepest visible layer at artboard coordinates (ax, ay) */
export function hitTestLayer(root: InspectLayer, ax: number, ay: number): InspectLayer | null {
  const stack = hitTestLayerStack(root, ax, ay);
  return stack.length > 0 ? stack[stack.length - 1] : null;
}

/**
 * Inspect smart hit-testing:
 * - If `deep` is true (holding ⌘/Ctrl or double-click), returns deepest leaf layer.
 * - Otherwise, stops at the top-most component/instance unless the user is already
 *   inspecting a layer inside that component (drilled in).
 */
export function hitTestLayerSmart(
  root: InspectLayer,
  ax: number,
  ay: number,
  opts: { deep: boolean; currentSelectedId?: string }
): InspectLayer | null {
  const stack = hitTestLayerStack(root, ax, ay);
  if (stack.length === 0) return null;
  if (opts.deep || stack.length <= 2) return stack[stack.length - 1];

  // Check if a component/instance exists below root
  const compIdx = stack.findIndex(
    (n, idx) => idx > 0 && Boolean(n.componentName || n.type === 'COMPONENT' || n.type === 'INSTANCE')
  );
  if (compIdx === -1) return stack[stack.length - 1];

  const compNode = stack[compIdx];
  // If user already selected a descendant of this component, allow selecting nested children freely
  if (opts.currentSelectedId && opts.currentSelectedId !== compNode.id) {
    if (findLayerById(compNode, opts.currentSelectedId)) {
      return stack[stack.length - 1];
    }
  }
  return compNode;
}
