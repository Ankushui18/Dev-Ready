/**
 * Which render the canvas should paint as the base layer.
 *
 * A screenshot exported by Figma is the source-rendered visual reference; a reconstructed DOM tree is not an
 * equivalent renderer. In Inspect mode, prefer those pixels whenever present and keep the extracted tree for
 * hit testing, layer selection, measurements, and code generation. If a transfer omitted the screenshot, use the
 * reconstructed tree. Preview mode remains the interactive DOM render, and QA diff remains pixel-based.
 */
import type { DevReadyBundle, InspectLayer } from '../types';
import { usableImageUrl } from './imageFill';

export type BaseRender = 'raster' | 'vector';

/**
 * Diagnostic for the completeness of a reconstructed tree when a vector fallback must be used.
 *
 * A deck needs real text or shapes and at least one exported vector to qualify. Missing image fills count against
 * that completeness: a large hero marker or many missing small images means the reconstructed render is visibly
 * incomplete. A few small image markers are tolerated because they leave the rest of the screen inspectable.
 *
 * This does not override a Figma screenshot in Inspect mode; the screenshot remains the source-rendered visual
 * reference. The layer tree is still the source for hit testing, selection, measurements, and code generation.
 */
const SMALL_MARKER_MAX_SIDE = 96;
const SMALL_MARKERS_TOLERATED = 6;

export function hasCrispVectorTree(root: InspectLayer | undefined, minVectors = 1): boolean {
  if (!root?.children?.length) return false;
  let vectors = 0;
  let painted = 0;
  let missingPhotos = 0;
  let smallMissingPhotos = 0;
  const walk = (layer: InspectLayer) => {
    if (layer.visible === false) return;
    if (layer.svg) vectors++;
    else if (layer.type === 'TEXT' || layer.fills?.length || layer.imageUrl) painted++;
    if (layer.fills?.some(f => f && f.type === 'IMAGE') && !usableImageUrl(layer.imageUrl)) {
      missingPhotos++;
      const side = Math.max(layer.width || 0, layer.height || 0);
      // A marker with no box counts as large on purpose: nothing in the deck says how much content is missing.
      if (side > 0 && side <= SMALL_MARKER_MAX_SIDE) smallMissingPhotos++;
    }
    for (const child of layer.children || []) walk(child);
  };
  walk(root);
  const everyMissingMarkerIsSmall =
    missingPhotos > 0 && smallMissingPhotos === missingPhotos && missingPhotos <= SMALL_MARKERS_TOLERATED;
  return vectors >= minVectors && painted > 0 && (missingPhotos === 0 || everyMissingMarkerIsSmall);
}

export function pickBaseRender(input: {
  viewMode: string;
  hasScreenshot: boolean;
  qaShot?: boolean;
}): BaseRender {
  // A QA diff is a pixel comparison by definition: the Figma render is one of the two sides being compared.
  if (input.viewMode === 'diff' && input.qaShot) return input.hasScreenshot ? 'raster' : 'vector';
  if (input.viewMode !== 'inspect') return 'vector';
  return input.hasScreenshot ? 'raster' : 'vector';
}

export function bundleUsesCrispRender(bundle: DevReadyBundle, viewMode: string, qaShot = false): boolean {
  return (
    pickBaseRender({
      viewMode,
      hasScreenshot: Boolean(bundle.screenshotDataUrl),
      qaShot
    }) === 'vector'
  );
}
