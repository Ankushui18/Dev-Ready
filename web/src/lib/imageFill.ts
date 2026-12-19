/**
 * One rule for how a photo paints, shared by the canvas and by every code target.
 *
 * It exists because the two used to be separate facts. The canvas read `layer.fills` and nothing else, so a
 * screen imported over the Figma API — the one path that can resolve a photo to a URL — showed grey
 * voids where every face should be while the Code tab happily emitted `background-image`. And `background-size`
 * was hardcoded to `cover`, so a `FIT` image came out cropped. One image, one sizing rule, three consumers:
 * the DOM canvas, the CSS targets and the Tailwind class list cannot disagree once they ask the same function.
 *
 * The fourth row of the table matters as much as the first three: a transfer that carries an image *fill* but
 * no pixels. Portable share codes and cloud links stay lean and ship only the marker; the direct Figma plugin
 * clipboard handoff can carry its capped, resized local images. When a marker arrives without either a URL or
 * those pixels, the honest answer is a marked box that says a photo belongs here — never a silent gap.
 */
import type { FillSpec, InspectLayer } from '../types';

/** Anything a `url()` can carry without becoming someone else's markup. */
const SAFE_IMAGE_URL = /^(https?:\/\/|data:image\/)/i;
const URL_BREAKOUT = /["'()\\]/;

/**
 * The URL to paint, or `null`. `null` never means "no image was asked for" — check `imageFillOf` for that —
 * it means this one cannot be used: not a scheme a style sheet may load, quotes or parens that would end the
 * `url()`, or a data URL so large that inlining it would bury the code next to it.
 */
export function usableImageUrl(url: string | undefined, limit = 400_000): string | null {
  if (!url || typeof url !== 'string') return null;
  if (!SAFE_IMAGE_URL.test(url)) return null;
  if (URL_BREAKOUT.test(url)) return null;
  if (url.length > limit) return null;
  return url;
}

/** The `IMAGE` fill entry, if the layer asked for one. Position in the stack is Figma's, so look, don't index. */
export function imageFillOf(layer: Pick<InspectLayer, 'fills'>): FillSpec | undefined {
  if (!Array.isArray(layer.fills)) return undefined;
  return layer.fills.find(f => f && f.type === 'IMAGE');
}

export interface ImageSizing {
  /** The CSS `background-size` value. */
  size: string;
  /** The CSS `background-repeat` value. */
  repeat: string;
}

/**
 * Figma's five image scale modes, in the two CSS properties that express them. Unknown or missing means
 * `FILL`, which is Figma's own default and what every bundle written before `scaleMode` was carried implies.
 */
export function imageSizing(scaleMode?: string): ImageSizing {
  if (scaleMode === 'FIT') return { size: 'contain', repeat: 'no-repeat' };
  if (scaleMode === 'STRETCH') return { size: '100% 100%', repeat: 'no-repeat' };
  if (scaleMode === 'TILE') return { size: 'auto', repeat: 'repeat' };
  return { size: 'cover', repeat: 'no-repeat' };
}

/** A Tailwind arbitrary value is `_`-joined, and `repeat` is a utility of its own. */
export function tailwindSizing(scaleMode?: string): string[] {
  const { size, repeat } = imageSizing(scaleMode);
  const cls: string[] = [];
  if (size === 'cover') cls.push('bg-cover');
  else if (size === 'contain') cls.push('bg-contain');
  else if (size === 'auto') cls.push('bg-auto');
  else cls.push(`bg-[length:${size.replace(' ', '_')}]`);
  if (repeat === 'repeat') cls.push('bg-repeat');
  return cls;
}

/**
 * What a layer's image looks like when there are no pixels to show. A hatch, not a hole: the box keeps its
 * radius, its clip and its place in the tree, and says on hover what is missing.
 */
export const MISSING_IMAGE_FILL = 'repeating-linear-gradient(135deg, rgba(140,148,158,.26) 0 4px, rgba(140,148,158,0) 4px 9px)';
export const MISSING_IMAGE_NOTE = 'Image fill — the photo stayed in Figma';
