/**
 * Which render the canvas should paint as the base layer.
 *
 * Inspect mode used to show `bundle.screenshotDataUrl` — a PNG Figma rendered once, at the resolution the
 * import asked for — even when the app was holding the real layer tree. On a 2x display, at the default zoom,
 * that is a soft or blocky copy of a design the app could draw exactly: the user sees "the design got
 * pixelated", while the geometry sitting in memory is correct. Figma's own Dev Mode shows the rendered design,
 * not its pixels; the pixels are the thing you *ask* for.
 *
 * So the rule is: paint the vector tree whenever the deck can actually support it, and fall back to the raster
 * when it cannot (a deck with no icons, an older import, a QA diff where the whole point is comparing pixels).
 */
import type { DevReadyBundle, InspectLayer } from '../types';
import { usableImageUrl } from './imageFill';

export type BaseRender = 'raster' | 'vector';

/**
 * Whether this tree is worth drawing instead of the PNG.
 *
 * A deck needs *both* real text or shapes and at least one exported vector before the DOM render is a faithful
 * stand-in: a token import before SVGs were fetched has icon layers as bare boxes, and swapping a blurry
 * screenshot for a design missing every icon would trade one wrong for another.
 */
export function hasCrispVectorTree(root: InspectLayer | undefined, minVectors = 1): boolean {
  if (!root?.children?.length) return false;
  let vectors = 0;
  let painted = 0;
  let unresolvedPhotos = 0;
  const walk = (layer: InspectLayer) => {
    if (layer.visible === false) return;
    if (layer.svg) vectors++;
    else if (layer.type === 'TEXT' || layer.fills?.length || layer.imageUrl) painted++;
    // The regression this line exists to stop: an `IMAGE` marker without pixels paints the light striped
    // placeholder, and a hero that was a dark photo becomes pale grey with white text on it. That is worse than
    // the soft screenshot it replaced, so one unresolved marker is enough to send the canvas back to the
    // raster — the tree only wins when it can actually draw what the design shows.
    if (layer.fills?.some(f => f && f.type === 'IMAGE') && !usableImageUrl(layer.imageUrl)) unresolvedPhotos++;
    for (const child of layer.children || []) walk(child);
  };
  walk(root);
  return vectors >= minVectors && painted > 0 && unresolvedPhotos === 0;
}

export function pickBaseRender(input: {
  viewMode: string;
  hasScreenshot: boolean;
  crispTree: boolean;
  qaShot?: boolean;
}): BaseRender {
  // A QA diff is a pixel comparison by definition: the Figma render is one of the two sides being compared.
  if (input.viewMode === 'diff' && input.qaShot) return input.hasScreenshot ? 'raster' : 'vector';
  if (input.viewMode !== 'inspect') return 'vector';
  return input.crispTree || !input.hasScreenshot ? 'vector' : 'raster';
}

export function bundleUsesCrispRender(bundle: DevReadyBundle, viewMode: string, qaShot = false): boolean {
  return (
    pickBaseRender({
      viewMode,
      hasScreenshot: Boolean(bundle.screenshotDataUrl),
      crispTree: hasCrispVectorTree(bundle.root),
      qaShot
    }) === 'vector'
  );
}
