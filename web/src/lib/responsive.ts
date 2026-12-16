import type { AutoLayoutSpec, InspectLayer, UnitMode } from '../types';
import { formatUnit } from './measure';

/**
 * Fluid ("responsive") code generation.
 *
 * The default codegen reproduces the artboard exactly: every box carries the px size Figma
 * measured. That is the right answer for a pixel-accurate snippet and the wrong answer for a
 * page that has to survive a 390px phone. This module turns the same layer tree into *intrinsic*
 * CSS — the modern approach where a component adapts because its values are ranges, not because
 * it carries three breakpoint blocks:
 *
 *   • boxes that span their parent become `width: 100%` (+ the design width as `max-width`)
 *   • row containers get `flex-wrap` and their children `flex: 1 1 <design width>px`
 *   • containers sized by their content drop `height` for `min-height` (nothing clips when the
 *     text wraps to two lines on a phone)
 *   • type becomes `clamp(min, <design size @ 1440>, design size)` and `line-height` a unitless
 *     ratio, so leading scales with the font instead of pinning it
 *   • a freeform frame whose children already sit one under another is reflowed into a real flex
 *     column, gap and padding derived from the geometry — and one whose children *overlap* keeps
 *     its absolute px positions instead of inventing a layout that was never designed.
 *
 * Everything here is a pure function of the layer tree: no breakpoints invented, no size guessed.
 */

/** Boxes at or below this are icons, chips, avatars and dots — reflowing them only breaks the art. */
export const FIXED_BOX_PX = 96;

/** The viewport the artboard was drawn at; a `clamp()` hits its design value exactly here. */
export const DESIGN_VIEWPORT = 1440;

/** How loose a container has to be before its Figma height is meaningful enough to keep. */
const SLACK_PX = 8;

export type FreeformPlan =
  | { mode: 'flow'; gap: number; padding: [number, number, number, number]; stretch: boolean }
  | { mode: 'absolute'; reason: string };

function visibleKids(layer: InspectLayer): InspectLayer[] {
  return (layer.children || []).filter(k => k.visible !== false);
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Decides what a frame *without* auto-layout can honestly become. Children that merely stack in a
 * single column carry enough information to reflow (the gap and padding are measurable); children
 * that overlap or sit side by side in two dimensions do not, and guessing there is how design-to-
 * code tools produce a page that looks nothing like the design.
 */
export function planFreeform(layer: InspectLayer): FreeformPlan {
  const kids = visibleKids(layer);
  const abs: FreeformPlan = {
    mode: 'absolute',
    reason: 'its children are positioned in two dimensions, so there is no single flow direction to derive'
  };
  if (layer.autoLayout || kids.length < 2) return abs;

  // Only stack when tree order already matches visual order: a flex column re-orders the page, and
  // markup order is reading order for a screen reader.
  const byY = [...kids].sort((a, b) => a.y - b.y || a.x - b.x);
  if (byY.some((k, i) => k !== kids[i])) {
    return { mode: 'absolute', reason: 'its children are not in top-to-bottom order, so reflowing would change reading order' };
  }

  for (let i = 0; i < kids.length - 1; i++) {
    const cur = kids[i];
    const next = kids[i + 1];
    if (next.y < cur.y + cur.height - 1) return abs; // vertical overlap = an overlay, not a stack
  }

  const left = Math.min(...kids.map(k => k.x));
  const right = Math.max(...kids.map(k => k.x + k.width));
  const span = Math.max(1, right - left);
  // A child that is neither left-aligned with the column nor full-width is a second column.
  for (const k of kids) {
    const full = k.width >= span - 1;
    const aligned = Math.abs(k.x - left) <= 1;
    if (!full && !aligned) return abs;
  }

  const gaps = kids.slice(1).map((k, i) => k.y - (kids[i].y + kids[i].height));
  const gap = Math.max(0, Math.round(Math.min(...gaps)));
  const last = kids[kids.length - 1];
  const padding: [number, number, number, number] = [
    Math.max(0, Math.round(kids[0].y - layer.y)),
    Math.max(0, Math.round(layer.x + layer.width - right)),
    Math.max(0, Math.round(layer.y + layer.height - (last.y + last.height))),
    Math.max(0, Math.round(left - layer.x))
  ];
  return { mode: 'flow', gap, padding, stretch: kids.every(k => k.width >= span - 1) };
}

/** The flow plan for a *parent* frame, or null when the parent lays out with auto-layout already. */
export function freeformFlowOf(parent: InspectLayer | null | undefined): Extract<FreeformPlan, { mode: 'flow' }> | null {
  if (!parent || parent.autoLayout) return null;
  const plan = planFreeform(parent);
  return plan.mode === 'flow' ? plan : null;
}

/** True when a frame's children sit in a horizontal row that can wrap onto the next line. */
export function isWrapRow(layer: InspectLayer): boolean {
  const al = layer.autoLayout;
  return Boolean(al && al.direction === 'HORIZONTAL' && visibleKids(layer).length > 1);
}

/** Does the layer span its parent's content width? Then its width is 100%, never a px number. */
export function fillsParentWidth(layer: InspectLayer, parent: InspectLayer | null | undefined): boolean {
  if (!parent) return true;
  const al = parent.autoLayout;
  if (!al) return false;
  const inner = parent.width - (al.paddingLeft || 0) - (al.paddingRight || 0);
  return layer.width >= inner - 2;
}

/** How tall the container's own content makes it, so leftover height can become `min-height`. */
function contentHeight(layer: InspectLayer, gap = 0, padV = 0, horizontal = false): number {
  const kids = visibleKids(layer);
  if (!kids.length) return 0;
  const spacing = gap * (kids.length - 1);
  const stack = kids.reduce((a, k) => a + k.height, 0);
  const tallest = Math.max(...kids.map(k => k.height));
  // A row is as tall as its tallest child; a column is as tall as everything stacked.
  return (horizontal ? tallest : stack) + spacing + padV;
}

/**
 * `clamp()` for a font size: the design size is the ceiling (never smaller than the floor), the
 * middle term is what that size works out to as a share of the viewport. `rem`/`px` mode is kept,
 * the `vw` term is what makes it fluid.
 */
export function fluidFontSize(px: number, unit: UnitMode, viewport = DESIGN_VIEWPORT): string {
  if (!(px > 0)) return formatUnit(px, unit);
  const floor = Math.round(px * (px >= 24 ? 0.78 : 0.88));
  if (floor >= px) return formatUnit(px, unit);
  const pref = round((px / viewport) * 100);
  return `clamp(${formatUnit(floor, unit)}, ${pref}vw, ${formatUnit(px, unit)})`;
}

/** Unitless line-height, so the leading scales with the clamped font-size instead of pinning it. */
export function fluidLineHeight(lineHeight: number, fontSize: number): string | null {
  if (!(fontSize > 0) || !(lineHeight > 0)) return null;
  return String(round(lineHeight / fontSize));
}

/** Horizontal padding tightens on a narrow screen; anything already tight is left alone. */
export function fluidPaddingX(px: number, unit: UnitMode, viewport = DESIGN_VIEWPORT): string {
  if (!(px > 16)) return formatUnit(px, unit);
  const floor = Math.min(px, 16);
  return `clamp(${formatUnit(floor, unit)}, ${round((px / viewport) * 100)}vw, ${formatUnit(px, unit)})`;
}

export interface FluidBox {
  props: Array<[string, string]>;
  /** Tailwind utilities carrying the same intent, for the Tailwind targets. */
  classes: string[];
}

/**
 * The fluid replacement for `width`/`height` on one node. `isRoot` gets the centred max-width that
 * keeps a page-sized frame from stretching to a 3440px monitor.
 */
export function fluidBox(
  layer: InspectLayer,
  parent: InspectLayer | null | undefined,
  unit: UnitMode,
  isRoot: boolean
): FluidBox {
  const props: Array<[string, string]> = [];
  const classes: string[] = [];
  const push = (k: string, v: string, tw: string) => {
    props.push([k, v]);
    classes.push(tw);
  };
  const px = (n: number) => formatUnit(Math.round(n), unit);

  if (layer.type === 'TEXT') {
    // A fixed text width is where the design chose to break the line; as a max it keeps that look
    // on a wide screen and lets the copy wrap instead of overflowing on a narrow one.
    push('max-width', px(layer.width), `max-w-[${Math.round(layer.width)}px]`);
    push('overflow-wrap', 'break-word', '[overflow-wrap:break-word]');
    return { props, classes };
  }

  const al = layer.autoLayout;
  const flow = freeformFlowOf(parent);
  const inRow = parent?.autoLayout?.direction === 'HORIZONTAL';
  const kids = visibleKids(layer);

  // A freeform frame that kept its absolutely-positioned children is their containing block: making
  // it fluid while they stay in px would just move the overlap around, so the box keeps both
  // dimensions and the stylesheet says why.
  if (!derivedAutoLayout(layer, true) && kids.length) {
    push('width', px(layer.width), `w-[${Math.round(layer.width)}px]`);
    push('height', px(layer.height), `h-[${Math.round(layer.height)}px]`);
    return { props, classes };
  }

  if (isRoot) {
    push('width', '100%', 'w-full');
    push('max-width', px(layer.width), `max-w-[${Math.round(layer.width)}px]`);
    push('margin-inline', 'auto', 'mx-auto');
  } else if (inRow && layer.width > FIXED_BOX_PX) {
    // Share the row when there is room, take a full line when there is not.
    push('flex', `1 1 ${px(layer.width)}`, `flex-[1_1_${Math.round(layer.width)}px]`);
    push('max-width', px(layer.width), `max-w-[${Math.round(layer.width)}px]`);
  } else if (fillsParentWidth(layer, parent) || (flow && flow.stretch)) {
    push('width', '100%', 'w-full');
  } else if (layer.width > FIXED_BOX_PX) {
    push('width', '100%', 'w-full');
    push('max-width', px(layer.width), `max-w-[${Math.round(layer.width)}px]`);
  } else {
    push('width', px(layer.width), `w-[${Math.round(layer.width)}px]`);
  }

  // Height: keep it only where the design needed the space (a pinned footer row, a hero) or where
  // a painted box has no children to size it.
  const painted = Boolean(layer.fills?.length || layer.strokes?.length || layer.imageUrl || layer.svg);
  const ownHeight = (gap: number, padV: number, horizontal = false) =>
    layer.height - contentHeight(layer, gap, padV, horizontal) > SLACK_PX;
  if (al) {
    const padV = (al.paddingTop || 0) + (al.paddingBottom || 0);
    if (ownHeight(al.gap || 0, padV, al.direction === 'HORIZONTAL')) push('min-height', px(layer.height), `min-h-[${Math.round(layer.height)}px]`);
    else if (!kids.length && painted) push('height', px(layer.height), `h-[${Math.round(layer.height)}px]`);
  } else if (flow) {
    const padV = flow.padding[0] + flow.padding[2];
    if (ownHeight(flow.gap, padV)) push('min-height', px(layer.height), `min-h-[${Math.round(layer.height)}px]`);
    else if (!kids.length && painted) push('height', px(layer.height), `h-[${Math.round(layer.height)}px]`);
  } else {
    // Freeform + absolutely-positioned children: the box is their containing block, so it keeps
    // both dimensions or every child lands on top of the next one.
    push('height', px(layer.height), `h-[${Math.round(layer.height)}px]`);
  }

  return { props, classes };
}

/**
 * The auto-layout a frame *would* have had. Responsive code needs one layout description per
 * container; a freeform frame whose children stack has that information in its geometry, so it is
 * measured out here and fed to the same emitters instead of branching a second copy of them.
 */
export function derivedAutoLayout(layer: InspectLayer, responsive: boolean): AutoLayoutSpec | null {
  if (layer.autoLayout) return layer.autoLayout;
  if (!responsive) return null;
  const plan = planFreeform(layer);
  if (plan.mode !== 'flow') return null;
  const [paddingTop, paddingRight, paddingBottom, paddingLeft] = plan.padding;
  return {
    direction: 'VERTICAL',
    gap: plan.gap,
    paddingTop,
    paddingRight,
    paddingBottom,
    paddingLeft,
    alignItems: plan.stretch ? 'STRETCH' : 'START',
    justifyContent: 'START'
  };
}

export interface ResponsiveCounts {
  /** Freeform frames reflowed into a flex column from their geometry. */
  stacked: number;
  /** Freeform frames that had to keep absolute px positions. */
  anchored: number;
  /** Containers that dropped a fixed height for content-driven sizing. */
  fluid: number;
}

/** Walks the tree once so the generated file can state exactly what it did and did not reflow. */
export function countResponsive(root: InspectLayer, keep?: Set<string>): ResponsiveCounts {
  const counts: ResponsiveCounts = { stacked: 0, anchored: 0, fluid: 0 };
  const walk = (layer: InspectLayer, path: string) => {
    const kids = (layer.children || []).filter(k => k.visible !== false);
    if (layer.autoLayout) counts.fluid++;
    else if (kids.length > 1) {
      const plan = planFreeform(layer);
      if (plan.mode === 'flow') counts.stacked++;
      else counts.anchored++;
    }
    kids.forEach((c, i) => {
      const cp = `${path}/${i}`;
      if (!keep || keep.has(cp)) walk(c, cp);
    });
  };
  walk(root, '0');
  return counts;
}

/** The comment the generated stylesheet carries, so the trade-off is written into the code. */
export function responsiveNote(counts: ResponsiveCounts): string {
  const parts = [
    'Responsive output: boxes that span a parent use width:100% with the design width as max-width,',
    'rows wrap, heights become min-height and type uses clamp() — no media-query breakpoints, one',
    'set of rules works at every width.'
  ];
  if (counts.stacked) {
    parts.push(`${counts.stacked} freeform frame(s) were reflowed into a flex column with their gap and padding measured from the geometry.`);
  }
  if (counts.anchored) {
    parts.push(`${counts.anchored} freeform frame(s) keep absolute px positions: their children overlap in two dimensions, so no flow layout can be derived without guessing — give those frames auto-layout in Figma and regenerate to make them fluid.`);
  }
  return `/* ${parts.join(' ')} */`;
}

/** Tailwind's arbitrary-value form of the same fluid values (no spaces, commas are fine). */
export function fluidTypeClasses(fontSize: number, lineHeight: number, unit: UnitMode): string[] {
  const out = [`text-[${fluidFontSize(fontSize, unit).replace(/\s+/g, '')}]`];
  const ratio = fluidLineHeight(lineHeight, fontSize);
  if (ratio) out.push(`leading-[${ratio}]`);
  return out;
}
