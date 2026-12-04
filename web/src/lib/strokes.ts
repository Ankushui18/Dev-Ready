/**
 * One rule for how a Figma stroke becomes a CSS box, shared by the canvas and every code target.
 *
 * Figma's stroke section has two facts a `border: 1px solid …` shorthand cannot carry, and both were being
 * dropped on the way out:
 *
 * - **Individual stroke weights.** The "four lines" toggle lets a frame have a 1px rule under its header and
 *   nothing else — `strokeBottomWeight: 1` with the other three at 0. Only `strokeWeight` was read, so every
 *   one-sided border arrived as a box outlined on all four sides.
 * - **Stroke alignment.** INSIDE, OUTSIDE and CENTER are three different boxes in Figma. `align` was carried in
 *   the bundle and then ignored by every renderer, so an outside stroke was painted inside the frame's bounds —
 *   the layer looks 2px narrower than the design, and the developer cannot tell why.
 *
 * OUTSIDE maps to `outline`, which is the only CSS property drawn beyond the border box without changing
 * layout: a border added to a fixed-size box would eat into the content, which is exactly the disagreement
 * this file exists to end. CENTER stays a border — CSS has no half-in-half-out box, and approximating it with
 * an offset outline would move ink the design did not move.
 */
import type { StrokeSpec } from '../types';

export type StrokeSideWidths = [number, number, number, number];

/**
 * The four weights in CSS order (top right bottom left), or `null` when the stroke is uniform.
 *
 * Uniform includes the common case of a bundle written before these fields existed: no per-side numbers means
 * no information, and guessing 0 for three sides would delete every border in every older design.
 */
export function strokeSideWidths(stroke?: StrokeSpec): StrokeSideWidths | null {
  if (!stroke) return null;
  const sides = [stroke.top, stroke.right, stroke.bottom, stroke.left];
  if (sides.some(v => typeof v !== 'number')) return null;
  const widths = sides as number[] as StrokeSideWidths;
  const uniform = stroke.width ?? Math.max(...widths);
  return widths.every(v => v === uniform) ? null : widths;
}

/** What the box's border width is when there is nothing per-side to say. */
export function strokeWidth(stroke?: StrokeSpec): number {
  const w = stroke?.width;
  return typeof w === 'number' && w > 0 ? w : 1;
}

/** `true` when Figma draws this stroke outside the layer's bounds. */
export function strokeIsOutside(stroke?: StrokeSpec): boolean {
  return stroke?.align === 'OUTSIDE';
}

/** `solid` or `dashed` — Figma's dash pattern is not carried, so a dashed stroke is announced as dashed. */
export function strokeBorderStyle(stroke?: StrokeSpec): 'dashed' | 'solid' {
  return stroke?.dash ? 'dashed' : 'solid';
}
