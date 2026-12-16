/**
 * How Figma should rasterise a layer — one rule, used by both paths that ask for pixels.
 *
 * Figma's images endpoint renders a node at `scale × the node's own size`, and the studio shows it at its CSS
 * size on a screen that has two physical pixels per CSS pixel (and a designer who zooms to 200% to read a
 * shadow). A `scale=1` PNG of a 48px icon is therefore *half* the resolution the display can address, which is
 * exactly what "the imported file looks pixelated but the design is the same" means: the geometry was never
 * wrong, the raster was ordered too small.
 *
 * The budget is what stops this from being "always ask for 4x":
 *
 * - **≤ 320px → PNG at 2x.** Icons, avatars, badges and logo marks. Lossless, because JPEG ringing around a
 *   hard-edged glyph is visible at any scale, and 2x of a small node costs kilobytes.
 * - **≤ 1600px → JPEG at 2x.** Cards, list rows, a phone frame's hero. Still sharper than the screen can use at
 *   1x, and a photo survives the compression.
 * - **> 1600px → JPEG at 1x.** Past a phone's width, 2x is a multi-megabyte download for a bitmap nobody crops,
 *   and a photo at 1x is already above the resolution it will be painted at.
 */
export type ImageFormat = 'png' | 'jpg';

export interface ImageRequest {
  format: ImageFormat;
  scale: 1 | 2;
}

export interface ImageNode {
  id: string;
  width: number;
  height: number;
}

export interface ImageBucket extends ImageRequest {
  ids: string[];
}

export function imageRequestFor(width: number, height: number): ImageRequest {
  const maxDim = Math.max(Math.abs(width) || 0, Math.abs(height) || 0);
  if (maxDim <= 320) return { format: 'png', scale: 2 };
  if (maxDim <= 1600) return { format: 'jpg', scale: 2 };
  return { format: 'jpg', scale: 1 };
}

/**
 * Group nodes into requests. `/v1/images` answers one `format`+`scale` per call, so a deck of icons and hero
 * photos cannot share a single request — and one oversized `ids=` list is a single 400 away from no images at
 * all, which is why each bucket is chunked as well.
 */
export function bucketImageNodes(nodes: ImageNode[], chunkSize = 12): ImageBucket[] {
  const groups = new Map<string, ImageBucket>();
  for (const node of nodes) {
    if (!node.id) continue;
    const { format, scale } = imageRequestFor(node.width, node.height);
    const key = `${format}@${scale}`;
    const bucket = groups.get(key) || { format, scale, ids: [] };
    bucket.ids.push(node.id);
    groups.set(key, bucket);
  }
  const out: ImageBucket[] = [];
  for (const bucket of groups.values()) {
    for (let i = 0; i < bucket.ids.length; i += chunkSize) {
      out.push({ format: bucket.format, scale: bucket.scale, ids: bucket.ids.slice(i, i + chunkSize) });
    }
  }
  return out;
}
