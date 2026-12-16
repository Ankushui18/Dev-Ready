import type { AssetEntry, CodeTarget, DevReadyBundle, InspectLayer, UnitMode } from '../types';
import { buildAiPrompt, buildMcpJson } from './aiContext';
import { buildStandaloneHtml, exportTokens, generateCode, generateCodeFiles, makeZip, MAX_CODEGEN_NODES } from './codegen';
import { countResponsive } from './responsive';
import { svgByteLength, tidySvgMarkup } from './svgTidy';

export type PngScale = 1 | 2 | 3;

export interface ZipFileEntry {
  name: string;
  content: string | Uint8Array;
}

export interface DevStarterPackOptions {
  codeTarget?: CodeTarget;
  unit?: UnitMode;
  /** Fluid output: `width: 100%` + `max-width`, wrapping rows, `clamp()` type (see lib/responsive.ts). */
  responsive?: boolean;
  activeMode?: string;
  includePngs?: boolean;
  /** Legacy single-density alias of `rasterScales`. */
  pngScale?: PngScale;
  /** Densities to encode, in one ZIP. Defaults to `[2]`. */
  rasterScales?: readonly PngScale[];
  /** Containers to encode. Defaults to `['png']`; unsupported ones are reported, never faked. */
  rasterFormats?: readonly RasterFormat[];
  /** Encode budget for this ZIP. Defaults to `MAX_RASTER_JOBS`. */
  maxRasterJobs?: number;
  /** Pre-collected assets (the async builder passes these so both halves see one list). */
  assets?: AssetEntry[];
  /**
   * What actually got rasterised. Passed by `buildDevStarterPackZip` after the encodes run, because a README that
   * promises `assets/png/*@2x.png` in a ZIP built at 3× — or with no canvas at all — is a manifest nobody can trust.
   */
  raster?: RasterReport;
}

/** Sanitize a string into a safe lowercase filename slug */
export function slugifyAssetName(raw: string, fallback = 'asset'): string {
  const clean = raw
    .toLowerCase()
    .replace(/\.(svg|png|jpe?g|webp)$/i, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return clean || fallback;
}

/** Convert an asset/screen name into a valid PascalCase React component identifier */
export function toPascalComponentName(raw: string, fallback = 'IconAsset'): string {
  const cleaned = raw
    .replace(/\.(svg|png|jpe?g|webp|tsx?)$/i, '')
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim();
  if (!cleaned) return fallback;
  const pascal = cleaned
    .split(/\s+/)
    .filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');
  if (!pascal) return fallback;
  return /^[0-9]/.test(pascal) ? `Icon${pascal}` : pascal;
}

/** Strip dangerous markup/event handlers from untrusted SVG before preview or export */
export function sanitizeSvgMarkup(rawSvg: string): string {
  return rawSvg
    .replace(/<\?xml[\s\S]*?\?>/gi, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\sjavascript:/gi, ' ')
    .trim();
}

const SVG_ATTR_MAP: Record<string, string> = {
  'accent-height': 'accentHeight',
  'alignment-baseline': 'alignmentBaseline',
  'arabic-form': 'arabicForm',
  'baseline-shift': 'baselineShift',
  'cap-height': 'capHeight',
  'clip-path': 'clipPath',
  'clip-rule': 'clipRule',
  'color-interpolation': 'colorInterpolation',
  'color-interpolation-filters': 'colorInterpolationFilters',
  'color-profile': 'colorProfile',
  'color-rendering': 'colorRendering',
  'dominant-baseline': 'dominantBaseline',
  'enable-background': 'enableBackground',
  'fill-opacity': 'fillOpacity',
  'fill-rule': 'fillRule',
  'flood-color': 'floodColor',
  'flood-opacity': 'floodOpacity',
  'font-family': 'fontFamily',
  'font-size': 'fontSize',
  'font-size-adjust': 'fontSizeAdjust',
  'font-stretch': 'fontStretch',
  'font-style': 'fontStyle',
  'font-variant': 'fontVariant',
  'font-weight': 'fontWeight',
  'glyph-name': 'glyphName',
  'glyph-orientation-horizontal': 'glyphOrientationHorizontal',
  'glyph-orientation-vertical': 'glyphOrientationVertical',
  'horiz-adv-x': 'horizAdvX',
  'horiz-origin-x': 'horizOriginX',
  'image-rendering': 'imageRendering',
  'letter-spacing': 'letterSpacing',
  'lighting-color': 'lightingColor',
  'marker-end': 'markerEnd',
  'marker-mid': 'markerMid',
  'marker-start': 'markerStart',
  'overline-position': 'overlinePosition',
  'overline-thickness': 'overlineThickness',
  'paint-order': 'paintOrder',
  'panose-1': 'panose1',
  'pointer-events': 'pointerEvents',
  'rendering-intent': 'renderingIntent',
  'shape-rendering': 'shapeRendering',
  'stop-color': 'stopColor',
  'stop-opacity': 'stopOpacity',
  'strikethrough-position': 'strikethroughPosition',
  'strikethrough-thickness': 'strikethroughThickness',
  'stroke-dasharray': 'strokeDasharray',
  'stroke-dashoffset': 'strokeDashoffset',
  'stroke-linecap': 'strokeLinecap',
  'stroke-linejoin': 'strokeLinejoin',
  'stroke-miterlimit': 'strokeMiterlimit',
  'stroke-opacity': 'strokeOpacity',
  'stroke-width': 'strokeWidth',
  'text-anchor': 'textAnchor',
  'text-decoration': 'textDecoration',
  'text-rendering': 'textRendering',
  'underline-position': 'underlinePosition',
  'underline-thickness': 'underlineThickness',
  'unicode-bidi': 'unicodeBidi',
  'unicode-range': 'unicodeRange',
  'units-per-em': 'unitsPerEm',
  'v-alphabetic': 'vAlphabetic',
  'v-hanging': 'vHanging',
  'v-ideographic': 'vIdeographic',
  'v-mathematical': 'vMathematical',
  'vector-effect': 'vectorEffect',
  'vert-adv-y': 'vertAdvY',
  'vert-origin-x': 'vertOriginX',
  'vert-origin-y': 'vertOriginY',
  'word-spacing': 'wordSpacing',
  'writing-mode': 'writingMode',
  'x-height': 'xHeight',
  'xlink:href': 'xlinkHref',
  'xml:space': 'xmlSpace',
  class: 'className'
};

function convertInlineStyleToJsx(styleText: string): string {
  const entries = styleText
    .split(';')
    .map(part => part.trim())
    .filter(Boolean)
    .map(decl => {
      const idx = decl.indexOf(':');
      if (idx === -1) return null;
      const rawKey = decl.slice(0, idx).trim();
      const rawVal = decl.slice(idx + 1).trim();
      if (!rawKey || !rawVal) return null;
      const camelKey = rawKey.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      const safeVal = rawVal.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
      return `${camelKey}: '${safeVal}'`;
    })
    .filter((v): v is string => Boolean(v));
  return entries.length > 0 ? `style={{ ${entries.join(', ')} }}` : '';
}

/**
 * Converts standalone SVG markup into a typed, ready-to-drop React TSX icon component.
 */
export function svgToReactTsx(rawSvg: string, rawName: string): string {
  const componentName = toPascalComponentName(rawName, 'IconAsset');
  let jsx = sanitizeSvgMarkup(rawSvg);

  // Drop xmlns:xlink (deprecated in React JSX)
  jsx = jsx.replace(/\sxmlns:xlink\s*=\s*(?:"[^"]*"|'[^']*')/gi, '');

  // Convert inline style="..." attributes into React style={{ ... }}
  jsx = jsx.replace(/\sstyle\s*=\s*"([^"]*)"/gi, (_, content: string) => {
    const converted = convertInlineStyleToJsx(content);
    return converted ? ` ${converted}` : '';
  });
  jsx = jsx.replace(/\sstyle\s*=\s*'([^']*)'/gi, (_, content: string) => {
    const converted = convertInlineStyleToJsx(content);
    return converted ? ` ${converted}` : '';
  });

  // Convert SVG kebab-case & namespaced attributes to JSX camelCase
  jsx = jsx.replace(/\s([a-zA-Z][a-zA-Z0-9:-]*)\s*=/g, (full, attr: string) => {
    const lower = attr.toLowerCase();
    const mapped = SVG_ATTR_MAP[lower];
    if (mapped) return ` ${mapped}=`;
    return full;
  });

  // Inject {...props} onto the root <svg> element
  if (/<svg\b/i.test(jsx)) {
    jsx = jsx.replace(/<svg\b([^>]*?)(\/?)>/i, (_match, attrs: string, selfClose: string) => {
      const trimmedAttrs = attrs.trim();
      const attrPart = trimmedAttrs ? ` ${trimmedAttrs}` : '';
      return `<svg${attrPart} {...props}${selfClose ? ' /' : ''}>`;
    });
  } else {
    jsx = `<svg viewBox="0 0 24 24" fill="none" {...props}>${jsx}</svg>`;
  }

  // Indent nicely inside JSX return block
  const indented = jsx
    .split('\n')
    .map(line => `    ${line.trimEnd()}`)
    .join('\n');

  return [
    `import type { SVGProps } from 'react';`,
    ``,
    `export function ${componentName}(props: SVGProps<SVGSVGElement>) {`,
    `  return (`,
    indented,
    `  );`,
    `}`,
    ``,
    `export default ${componentName};`
  ].join('\n');
}

/**
 * Collects all exportable assets from `bundle.assets` AND walks `bundle.root`
 * to auto-discover any vector SVGs or raster images embedded on layers.
 */
export function collectScreenAssets(bundle: DevReadyBundle): AssetEntry[] {
  const out: AssetEntry[] = [];
  const seenSvg = new Set<string>();
  const seenDataUrl = new Set<string>();
  const usedSlugs = new Set<string>();

  const uniqueSlug = (raw: string, fallback: string) => {
    const base = slugifyAssetName(raw, fallback);
    if (!usedSlugs.has(base)) {
      usedSlugs.add(base);
      return base;
    }
    let idx = 2;
    while (usedSlugs.has(`${base}-${idx}`)) idx++;
    const next = `${base}-${idx}`;
    usedSlugs.add(next);
    return next;
  };

  for (const a of bundle.assets || []) {
    const svgClean = a.svg ? annotateTidy(a.svg) : undefined;
    if (svgClean) seenSvg.add(svgClean.svg);
    if (a.dataUrl) seenDataUrl.add(a.dataUrl);
    const slug = uniqueSlug(a.name, `asset-${out.length + 1}`);
    out.push({
      ...a,
      name: slug,
      svg: svgClean?.svg,
      sourceFormat: svgClean ? 'svg' : sniffRasterSourceFormat(a.dataUrl),
      bytes: svgClean?.bytes,
      rawBytes: svgClean?.rawBytes
    });
  }

  const walk = (node: InspectLayer) => {
    if (node.visible === false) return;
    if (node.svg) {
      const tidy = annotateTidy(node.svg);
      if (tidy.svg && !seenSvg.has(tidy.svg)) {
        seenSvg.add(tidy.svg);
        out.push({
          id: `layer-svg-${node.id}`,
          name: uniqueSlug(node.name, `icon-${out.length + 1}`),
          format: 'SVG',
          width: Math.max(1, Math.round(node.width || 24)),
          height: Math.max(1, Math.round(node.height || 24)),
          svg: tidy.svg,
          sourceFormat: 'svg',
          bytes: tidy.bytes,
          rawBytes: tidy.rawBytes
        });
      }
    } else if (node.imageUrl && !seenDataUrl.has(node.imageUrl)) {
      seenDataUrl.add(node.imageUrl);
      out.push({
        id: `layer-img-${node.id}`,
        name: uniqueSlug(node.name, `image-${out.length + 1}`),
        format: 'PNG',
        width: Math.max(1, Math.round(node.width || 64)),
        height: Math.max(1, Math.round(node.height || 64)),
        dataUrl: node.imageUrl,
        // Declared PNG, sniffed from the bytes: an uploaded photo is a JPEG and the ZIP has to know that before
        // it decides whether re-encoding it is work or damage.
        sourceFormat: sniffRasterSourceFormat(node.imageUrl)
      });
    }
    if (node.children) {
      for (const child of node.children) walk(child);
    }
  };
  walk(bundle.root);

  return out;
}

/* ------------------------------------------------------------------ *
 * THE SVG TIDY PASS (an SVGO-shaped shave that cannot change a pixel)
 *
 * Every exported icon travels three times inside one starter pack — `assets/x.svg`, the typed component in
 * `assets/icons/X.tsx`, and inline in the generated screen — so its fat is counted three times, and the inline
 * copy is also what `HANDOFF.md` and the AI prompt quote. Figma's own export is already lean; what arrives from
 * *anywhere* (the JSON import path takes `asset.svg` verbatim, and pasted Illustrator/Inkscape files are common)
 * carries editor namespaces, `<metadata>`, `preserveAspectRatio` defaults, `style="isolation:isolate"`, and
 * 10-decimal path data from every rotated or elliptical shape.
 *
 * The one rule that outranks size: **it must not change what renders.** So precision stops at 4 decimals (1/1000
 * of a pixel), ids are only dropped when nothing references them, `<title>` and `<desc>` stay because they are
 * the accessible name, and whitespace between tags is only collapsed when the file has no `xml:space="preserve"`.
 * ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ *
 * RASTER FORMATS, THE EXPORT PLAN AND THE SVG TIDY PASS
 *
 * `rasterizeAssetToPng` grew one format and one scale, and every decision around it (which container, which
 * density, whether the source even has that many pixels, what the README should claim) lived inside an `await
 * Promise.all(...)` where no test could reach it. So the decisions are now a pure function and the browser is
 * only the executor.
 * ------------------------------------------------------------------ */

/** Containers the ZIP can write for a raster asset. */
export type RasterFormat = 'png' | 'webp' | 'jpeg' | 'avif';

/** Everything an incoming `imageUrl` can actually be, including the animated one. */
export type RasterSourceFormat = RasterFormat | 'gif';

export const RASTER_MIME: Record<RasterFormat, string> = {
  png: 'image/png',
  webp: 'image/webp',
  jpeg: 'image/jpeg',
  avif: 'image/avif'
};

/**
 * Written extension per container. `jpeg` ships as `.jpg`, which is what every toolchain already looks for, and
 * `gif` is in here even though nothing can *encode* it: a GIF asset still ships its original bytes, and an
 * extension lookup that returns `undefined` is how a ZIP ends up with a file named `icon@2x.undefined`.
 */
export const RASTER_EXT: Record<RasterFormat | 'gif', string> = { png: 'png', webp: 'webp', jpeg: 'jpg', avif: 'avif', gif: 'gif' };

/** Lossy sources must not be re-encoded into a bigger container for no gain; GIF must not be flattened. */
const LOSSY_SOURCE: Record<RasterSourceFormat, boolean> = { jpeg: true, webp: true, avif: true, png: false, gif: false };

/** Work budget for one ZIP. Counts *encodes*, so a 60-icon screen at 1× is not silently cut in half. */
export const MAX_RASTER_JOBS = 96;
export const DEFAULT_RASTER_SCALES: readonly PngScale[] = [2];
export const DEFAULT_RASTER_FORMATS: readonly RasterFormat[] = ['png'];

/**
 * The container the bytes are in, sniffed from the data URL rather than trusted from `format`.
 *
 * `AssetEntry.format` is what the exporting tool declared. The plugin screenshots are PNG and say PNG; a photo the
 * user uploaded through the Assets panel is re-encoded to `data:image/jpeg` by `photoUpload.ts` and still says
 * PNG, which is how a JPEG silently became three PNGs.
 */
export function sniffRasterSourceFormat(dataUrl?: string): RasterSourceFormat | 'svg' | null {
  const m = /^data:image\/([a-z0-9.+-]+)/i.exec(dataUrl || '');
  if (!m) return null;
  const sub = m[1].toLowerCase();
  if (sub === 'jpeg' || sub === 'jpg') return 'jpeg';
  if (sub === 'png') return 'png';
  if (sub === 'webp') return 'webp';
  if (sub === 'avif') return 'avif';
  if (sub === 'gif') return 'gif';
  if (sub === 'svg+xml') return 'svg';
  return null;
}

/** `@2x`/`@3x`, and deliberately nothing at 1×: an unsuffixed file *is* the 1× asset. */
export function scaleSuffix(scale: PngScale): string {
  return scale === 1 ? '' : `@${scale}x`;
}

export interface RasterPlanInput {
  scales?: readonly PngScale[];
  formats?: readonly RasterFormat[];
  maxJobs?: number;
  /** Known decoded size per asset id — from a previous encode, or `img.naturalWidth` in the browser. */
  intrinsic?: Record<string, { width: number; height: number }>;
  /** Capability probe. Omit it (or run in Node) and nothing is claimed unsupported. */
  canEncode?: (format: RasterFormat) => boolean;
  /** Folder prefix for the written path: `assets/` in a starter pack, `` in an assets-only ZIP. */
  dirPrefix?: string;
}

export interface RasterJob {
  key: string;
  filename: string;
  assetId: string;
  slug: string;
  scale: PngScale;
  /** A `copy` job may name a container this code cannot encode — GIF comes through as what it is. */
  format: RasterFormat | 'gif';
  /** `copy` writes the source bytes unchanged; `encode` rasterises through a canvas. */
  kind: 'encode' | 'copy';
  sourceKind: 'vector' | 'raster';
  width: number;
  height: number;
  /** The target is bigger than the source's own pixels, so it interpolates rather than resolves. */
  upsampleRisk: boolean;
  /** A `copy` job that keeps a lossy source lossy instead of re-encoding it. */
  lossy: boolean;
}

export interface RasterSkip {
  slug: string;
  scale: PngScale;
  format: RasterFormat | 'gif';
  reason: string;
}

export interface RasterPlan {
  jobs: RasterJob[];
  skipped: RasterSkip[];
  unsupported: RasterFormat[];
  /** Requests that are not expressible at all — `gif` as an output container, 4× as a density — with the reason. */
  rejected: string[];
  /** Candidates before the budget trimmed them, so the report can say how many were lost. */
  requested: number;
  maxJobs: number;
}

/**
 * Decides which raster files a ZIP should contain, without touching a canvas.
 *
 * The rules are the point of this function, and each one is a bug it prevents:
 *  - **JPEG never eats alpha.** A vector icon flattened into JPEG arrives on a black box in every viewer that
 *    does not honour `<img>` background, so a raster format with no alpha is refused for vector sources.
 *  - **A lossy source is copied, not re-encoded.** The 1× deliverable for a JPEG photo is the JPEG.
 *  - **A lossy source never becomes PNG.** Same pixels, several times the bytes.
 *  - **GIF survives.** Encoding it flattens an animation to its first frame and nobody notices until QA does.
 *  - **The budget counts encodes, not assets**, so scale and format choices cannot quietly halve the list.
 *  - **Nothing is dropped silently**: every refusal returns with a reason that reaches the README.
 */
export function planRasterJobs(assets: AssetEntry[], input: RasterPlanInput = {}): RasterPlan {
  const rejected = new Set<string>();
  // The type says a caller cannot ask for `gif` to be encoded. A caller holding pasted JSON can, and the old code
  // would then have planned `icon@2x.gif` jobs and handed them to a canvas, which cannot answer that request.
  const askedFor = [...new Set(input.formats && input.formats.length ? input.formats : DEFAULT_RASTER_FORMATS)].filter(f => {
    if (f === 'png' || f === 'webp' || f === 'jpeg' || f === 'avif') return true;
    rejected.add(`${String(f)} is not an encodable container — PNG, WebP, JPEG and AVIF are the only ones`);
    return false;
  });
  const scales = [...new Set(input.scales && input.scales.length ? input.scales : DEFAULT_RASTER_SCALES)]
    .filter(s => {
      if (s === 1 || s === 2 || s === 3) return true;
      rejected.add(`${String(s)}× is not a device density — 1×, 2× and 3× are the ones a screen uses`);
      return false;
    })
    .sort((a, b) => a - b) as PngScale[];
  const maxJobs = input.maxJobs ?? MAX_RASTER_JOBS;
  const dirPrefix = input.dirPrefix ?? 'assets/';
  const intrinsic = input.intrinsic || {};

  const canEncode = input.canEncode;
  const unsupported: RasterFormat[] = canEncode
    ? (askedFor.filter(f => !canEncode(f)) as RasterFormat[])
    : [];
  const formats = askedFor.filter(f => !unsupported.includes(f)) as RasterFormat[];

  const jobs: RasterJob[] = [];
  const skipped: RasterSkip[] = [];
  const seenKey = new Set<string>();
  /** `format|slug|WxH` → the file name already carrying those exact pixels. */
  const emittedSizes = new Map<string, string>();

  for (const asset of assets) {
    const sourceKind: 'vector' | 'raster' = asset.svg ? 'vector' : 'raster';
    if (sourceKind === 'raster' && !asset.dataUrl) continue;
    const slug = slugifyAssetName(asset.name, sourceKind === 'vector' ? 'icon' : 'asset');
    const srcFormat = sourceKind === 'vector' ? 'svg' : sniffRasterSourceFormat(asset.dataUrl);
    const baseW = Math.max(1, Math.round(asset.width || 24));
    const baseH = Math.max(1, Math.round(asset.height || 24));
    const own = intrinsic[asset.id];
    // Clamp only on knowledge. `AssetEntry.width` is the design box, not the pixel count, so treating it as the
    // source's own size would refuse a legitimate @2x of a photo that decodes at 1600px — and invent a rule out
    // of a guess. When nothing decoded yet, the job is planned at full size and marked `upsampleRisk`; the
    // browser-side encoder then clamps against `naturalWidth` and the report says so.
    const srcW = own ? Math.max(1, Math.round(own.width)) : 0;
    const srcH = own ? Math.max(1, Math.round(own.height)) : 0;
    const lossySrc = srcFormat && srcFormat !== 'svg' ? LOSSY_SOURCE[srcFormat as RasterSourceFormat] : false;

    // The original bytes of a raster asset always ship, whatever container was requested. A JPEG photo planned at
    // 402×280 and decoded at 1608×1120 is the only copy of that image the pack can offer at full resolution, and
    // re-encoding it (or not offering it at all) would leave a developer to re-upload what they already handed over.
    let originalCopied = false;
    if (sourceKind === 'raster' && srcFormat && srcFormat !== 'svg') {
      const ext = RASTER_EXT[srcFormat as RasterFormat] || srcFormat;
      const key = `${dirPrefix}${srcFormat}/${slug}.${ext}`;
      if (!seenKey.has(key)) {
        seenKey.add(key);
        emittedSizes.set(`${srcFormat}|${slug}|${srcW || baseW}x${srcH || baseH}`, `${slug}.${ext}`);
        jobs.push({
          key,
          filename: key,
          assetId: asset.id,
          slug,
          scale: 1,
          format: srcFormat as RasterFormat,
          kind: 'copy',
          sourceKind,
          width: srcW || baseW,
          height: srcH || baseH,
          upsampleRisk: false,
          lossy: Boolean(lossySrc)
        });
        originalCopied = true;
      }
    }

    const jobsBefore = jobs.length;
    for (const scale of scales) {
      for (const format of formats) {
        // An animated source is only ever preserved.
        if (srcFormat === 'gif') {
          skipped.push({
            slug,
            scale,
            format,
            reason: format === 'png' && scale === 1
              ? 'GIF source is copied unchanged (its animation cannot survive a canvas)'
              : 'GIF source: encoding would flatten the animation to its first frame'
          });
          continue;
        }

        // No alpha in JPEG — a transparent icon would ship on a black box.
        if (format === 'jpeg' && sourceKind === 'vector') {
          skipped.push({ slug, scale, format, reason: 'JPEG has no alpha: a vector icon would flatten onto black' });
          continue;
        }

        // A lossy photo re-encoded to PNG is the same picture at several times the size.
        if (format === 'png' && lossySrc) {
          skipped.push({ slug, scale, format, reason: `${srcFormat} source re-encoded to PNG inflates it without gaining quality` });
          continue;
        }

        // The source already IS this file at this density, and the original pass above wrote it.
        if (srcFormat === format && scale === 1) {
          if (originalCopied) continue;
          const ext = RASTER_EXT[format];
          const key = `${dirPrefix}${format}/${slug}.${ext}`;
          if (seenKey.has(key)) {
            skipped.push({ slug, scale, format, reason: 'duplicate file name' });
            continue;
          }
          seenKey.add(key);
          emittedSizes.set(`${format}|${slug}|${srcW || baseW}x${srcH || baseH}`, `${slug}.${ext}`);
          jobs.push({
            key,
            filename: key,
            assetId: asset.id,
            slug,
            scale,
            format,
            kind: 'copy',
            sourceKind,
            width: srcW || baseW,
            height: srcH || baseH,
            upsampleRisk: false,
            lossy: Boolean(lossySrc)
          });
          continue;
        }

        let w = Math.round(baseW * scale);
        let h = Math.round(baseH * scale);
        let clamped = false;
        // Never fabricate pixels a raster source does not have: an 800px photo exported at 3× is the same 800px
        // photo in a file three times the size, and nobody can tell without opening it.
        if (sourceKind === 'raster' && srcW && srcH) {
          const ratio = Math.min(srcW / Math.max(1, w), srcH / Math.max(1, h), 1);
          if (ratio < 1) {
            w = Math.max(1, Math.round(w * ratio));
            h = Math.max(1, Math.round(h * ratio));
            clamped = true;
          }
        }
        const sizeKey = `${format}|${slug}|${w}x${h}`;
        if (clamped && emittedSizes.has(sizeKey)) {
          skipped.push({ slug, scale, format, reason: `clamps to the same ${w}×${h} pixels as \`${emittedSizes.get(sizeKey)}\`` });
          continue;
        }
        const clampedKey = `${dirPrefix}${format}/${slug}${scaleSuffix(scale)}.${RASTER_EXT[format]}`;
        if (seenKey.has(clampedKey)) {
          skipped.push({ slug, scale, format, reason: 'duplicate file name' });
          continue;
        }
        seenKey.add(clampedKey);
        emittedSizes.set(sizeKey, `${slug}${scaleSuffix(scale)}.${RASTER_EXT[format]}`);
        jobs.push({
          key: clampedKey,
          filename: clampedKey,
          assetId: asset.id,
          slug,
          scale,
          format,
          kind: 'encode',
          sourceKind,
          width: w,
          height: h,
          upsampleRisk: sourceKind === 'raster' && !own,
          lossy: format === 'jpeg' || format === 'webp' || format === 'avif' || Boolean(lossySrc)
        });
      }
    }
    // A refusal rule must never leave a developer with no file for an asset they can see in the list. If every
    // requested container was refused, ship the source bytes under their true extension instead.
    if (jobs.length === jobsBefore && sourceKind === 'raster' && !originalCopied && srcFormat && srcFormat !== 'svg') {
      const ext = RASTER_EXT[srcFormat as RasterFormat];
      const key = `${dirPrefix}${srcFormat}/${slug}.${ext}`;
      if (!seenKey.has(key)) {
        seenKey.add(key);
        jobs.push({
          key,
          filename: key,
          assetId: asset.id,
          slug,
          scale: 1,
          format: srcFormat as RasterFormat,
          kind: 'copy',
          sourceKind,
          width: srcW || baseW,
          height: srcH || baseH,
          upsampleRisk: false,
          lossy: Boolean(lossySrc)
        });
        skipped.push({ slug, scale: 1, format: srcFormat as RasterFormat, reason: `no requested container was allowed, so the original ${srcFormat.toUpperCase()} bytes are shipped unchanged` });
      }
    }
  }

  const requested = jobs.length;
  const kept = requested > maxJobs ? jobs.slice(0, maxJobs) : jobs;
  for (const dropped of kept.length === requested ? [] : jobs.slice(maxJobs)) {
    skipped.push({
      slug: dropped.slug,
      scale: dropped.scale,
      format: dropped.format,
      reason: `over the ${maxJobs}-encode budget (${requested} requested)`
    });
  }

  return { jobs: kept, skipped, unsupported, rejected: [...rejected], requested, maxJobs };
}

/** Decode a data URL to bytes without a canvas, for the `copy` jobs. */
export function dataUrlBytes(dataUrl?: string): Uint8Array | null {
  const m = /^data:[^;]*;base64,(.*)$/is.exec(dataUrl || '');
  if (!m) return null;
  const b64 = m[1].replace(/\s+/g, '');
  try {
    if (typeof atob === 'function') {
      const bin = atob(b64);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }
    const BufferCtor = (globalThis as unknown as { Buffer?: { from(v: string, enc: string): Uint8Array } }).Buffer;
    return BufferCtor ? BufferCtor.from(b64, 'base64') : null;
  } catch {
    return null;
  }
}

/**
 * Probe what this browser can actually encode, by asking it and reading the answer back.
 *
 * `<canvas>.toBlob/toDataURL` does **not** reject an unknown type: per spec it silently falls back to PNG. So a
 * `toBlob(cb, 'image/avif')` in Chrome hands back PNG bytes and the code writes `icon.avif` — a file that is
 * valid, opens fine, and is not AVIF. The only honest check is on the MIME the browser claims it produced.
 */
export function canEncodeRasterFormat(format: RasterFormat): boolean {
  if (format === 'png') return typeof document !== 'undefined';
  const probe = rasterSupportCache.get(format);
  if (probe !== undefined) return probe;
  let ok = false;
  try {
    if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
      const canvas = document.createElement('canvas');
      canvas.width = 1;
      canvas.height = 1;
      const url = typeof canvas.toDataURL === 'function' ? canvas.toDataURL(RASTER_MIME[format]) : '';
      ok = String(url).startsWith(`data:${RASTER_MIME[format]}`);
    }
  } catch {
    ok = false;
  }
  rasterSupportCache.set(format, ok);
  return ok;
}
const rasterSupportCache = new Map<RasterFormat, boolean>();

/** Same verdict as the probe, for a blob the canvas already handed back (defence in depth). */
export function encodeMatchesType(blob: { type?: string }, format: RasterFormat): boolean {
  return String(blob.type || '').toLowerCase() === RASTER_MIME[format];
}

export interface RasterReportFile {
  filename: string;
  bytes: number;
  width: number;
  height: number;
  scale: PngScale;
  format: RasterFormat | 'gif';
  copied: boolean;
  clamped: boolean;
}

export interface RasterReport {
  files: RasterReportFile[];
  failed: { filename: string; reason: string }[];
  skipped: RasterSkip[];
  scales: PngScale[];
  formats: RasterFormat[];
  unsupported: RasterFormat[];
  /** Requests the planner could not express at all, with the reason. */
  rejected: string[];
  requested: number;
  maxJobs: number;
  bytes: number;
  ran: boolean;
}

export interface RasterDeps {
  encode: (asset: AssetEntry, job: RasterJob) => Promise<{ bytes: Uint8Array; width: number; height: number }>;
  readSource?: (asset: AssetEntry) => Uint8Array | null;
}

/** An empty report is what a sync (Node / `includePngs: false`) build ships, and it says so. */
export function emptyRasterPlan(plan?: RasterPlan): RasterReport {
  return {
    files: [],
    failed: [],
    skipped: plan ? plan.skipped : [],
    scales: [],
    formats: [],
    unsupported: plan ? plan.unsupported : [],
    rejected: plan ? plan.rejected : [],
    requested: 0,
    maxJobs: MAX_RASTER_JOBS,
    bytes: 0,
    ran: false
  };
}

/**
 * Runs a plan through an injector-provided encoder and returns both the ZIP entries and a truthful report.
 *
 * Failures are recorded, never swallowed: the old `catch {}` meant a screen with 30 icons and one broken data URL
 * shipped 29 PNGs and a README that promised 30.
 */
export function executeRasterPlan(
  plan: RasterPlan,
  assets: AssetEntry[],
  deps: RasterDeps,
  scales: PngScale[],
  formats: RasterFormat[]
): Promise<{ files: ZipFileEntry[]; report: RasterReport }> {
  const byId = new Map(assets.map(a => [a.id, a]));
  const readSource = deps.readSource || (asset => dataUrlBytes(asset.dataUrl));
  const report: RasterReport = {
    files: [],
    failed: [],
    skipped: [...plan.skipped],
    scales,
    formats,
    unsupported: plan.unsupported,
    rejected: plan.rejected,
    requested: plan.requested,
    maxJobs: plan.maxJobs,
    bytes: 0,
    ran: true
  };

  return Promise.all(
    plan.jobs.map(async (job): Promise<ZipFileEntry | null> => {
      const asset = byId.get(job.assetId);
      if (!asset) {
        report.failed.push({ filename: job.filename, reason: 'asset vanished before encoding' });
        return null;
      }
      try {
        if (job.kind === 'copy') {
          const bytes = readSource(asset);
          if (!bytes || !bytes.length) {
            report.failed.push({ filename: job.filename, reason: 'no source bytes to copy' });
            return null;
          }
          report.files.push({
            filename: job.filename,
            bytes: bytes.length,
            width: job.width,
            height: job.height,
            scale: job.scale,
            format: job.format,
            copied: true,
            clamped: false
          });
          return { name: job.filename, content: bytes };
        }
        const encoded = await deps.encode(asset, job);
        report.files.push({
          filename: job.filename,
          bytes: encoded.bytes.length,
          width: encoded.width || job.width,
          height: encoded.height || job.height,
          scale: job.scale,
          format: job.format,
          copied: false,
          clamped: encoded.width > 0 && encoded.width !== Math.round(job.width)
        });
        return { name: job.filename, content: encoded.bytes };
      } catch (err) {
        report.failed.push({ filename: job.filename, reason: err instanceof Error ? err.message : String(err) });
        return null;
      }
    })
  ).then(written => {
    report.bytes = report.files.reduce((sum, f) => sum + f.bytes, 0);
    return { files: written.filter(Boolean) as ZipFileEntry[], report };
  });
}

function formatKb(bytes: number): string {
  return bytes >= 1024 ? `${(bytes / 1024).toFixed(bytes >= 1024 * 100 ? 0 : 1)} KB` : `${bytes} B`;
}

/**
 * README bullets describing the rasters that are *in* the ZIP.
 *
 * The pack used to print `assets/png/*@2x.png` unconditionally, so a 1× or 3× download, a WebP download, or a
 * screen whose rasters were skipped for having no browser canvas all shipped a manifest describing files that
 * were not there.
 */
export function describeRasterReport(report?: RasterReport): string[] {
  if (!report || !report.ran) {
    return ['- `assets/*.svg` — Clean standalone SVG icons/vectors (no rasterised PNGs: this ZIP was built without a browser canvas)'];
  }
  if (!report.files.length) {
    return ['- **No rasterised exports were produced**, so this pack carries SVGs and React icon components only' +
      (report.failed.length ? ` (${report.failed.length} encode(s) failed — see below)` : '')];
  }
  const byFormat = new Map<RasterFormat | 'gif', RasterReportFile[]>();
  for (const f of report.files) {
    const list = byFormat.get(f.format) || [];
    list.push(f);
    byFormat.set(f.format, list);
  }
  const lines: string[] = [];
  for (const [format, list] of [...byFormat.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const scales = [...new Set(list.map(f => f.scale))].sort((a, b) => a - b);
    const dirs = [...new Set(list.map(f => f.filename.slice(0, f.filename.lastIndexOf('/') + 1)))];
    const total = formatKb(list.reduce((sum, f) => sum + f.bytes, 0));
    const copied = list.filter(f => f.copied).length;
    // Stated from the files that exist — never from the request. A README promising `assets/png/*@2x.png` in a
    // pack built at 3× (or with no canvas at all) is the exact failure this function replaced.
    lines.push(
      `- \`${dirs.join('` and `')}\` — ${list.length} ${format.toUpperCase()} file${list.length === 1 ? '' : 's'} at ${scales.join('/')}× density, ${total}` +
        (copied ? `, ${copied} copied straight from the source bytes` : '')
    );
  }
  const clamped = report.files.filter(f => f.clamped);
  if (clamped.length) {
    lines.push(
      `- ${clamped.length} raster(s) were **clamped to the source's own pixels** instead of upsampled, so a bigger file would not mean more detail: ${clamped
        .slice(0, 4)
        .map(f => `\`${f.filename.split('/').pop()}\` ${f.width}×${f.height}`)
        .join(', ')}${clamped.length > 4 ? ' …' : ''}`
    );
  }
  if (report.unsupported.length) {
    lines.push(`- ${report.unsupported.map(f => f.toUpperCase()).join(', ')} was requested but **this browser cannot encode it** (canvas falls back to PNG), so nothing was written under that name`);
  }
  if (report.failed.length) {
    lines.push(`- ${report.failed.length} raster(s) failed to encode and are **not** in the ZIP: ${report.failed.slice(0, 3).map(f => `\`${f.filename}\` (${f.reason})`).join(', ')}${report.failed.length > 3 ? ' …' : ''}`);
  }
  if (report.rejected && report.rejected.length) {
    lines.push(`- ${report.rejected.length} request(s) could not be expressed at all: ${report.rejected.join(' · ')}`);
  }
  const dropped = report.skipped.filter(s => s.reason.startsWith('over the'));
  if (dropped.length) {
    lines.push(`- ${dropped.length} more raster(s) were available but cut at the ${report.maxJobs}-encode budget — lower the scale, drop a format, or export in two passes`);
  }
  return lines;
}

/** Re-exported so the ZIP builders, the inspector and generated code all tidy one way (see lib/svgTidy.ts). */
export { tidySvgMarkup, svgByteLength };

/** Sanitize then tidy one SVG, keeping the before/after byte counts for the manifest. */
function annotateTidy(rawSvg: string): { svg: string; bytes: number; rawBytes: number } {
  const clean = sanitizeSvgMarkup(rawSvg);
  const tidied = tidySvgMarkup(clean);
  return { svg: tidied, bytes: svgByteLength(tidied), rawBytes: svgByteLength(clean) };
}

/** Ensures SVG has xmlns and explicit scaled pixel dimensions for crisp canvas rasterization */
export function prepareSvgForRaster(rawSvg: string, width: number, height: number): string {
  const clean = sanitizeSvgMarkup(rawSvg);
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));

  if (!/<svg\b/i.test(clean)) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${clean}</svg>`;
  }

  return clean.replace(/<svg\b([^>]*)>/i, (_match, rawAttrs: string) => {
    let attrs = rawAttrs;
    if (!/\bxmlns\s*=/i.test(attrs)) {
      attrs += ' xmlns="http://www.w3.org/2000/svg"';
    }
    // Preserve viewBox if missing by inferring from existing width/height or target dims
    if (!/\bviewBox\s*=/i.test(attrs)) {
      const mw = attrs.match(/\bwidth\s*=\s*["']?(\d+(?:\.\d+)?)/i);
      const mh = attrs.match(/\bheight\s*=\s*["']?(\d+(?:\.\d+)?)/i);
      const vw = mw ? mw[1] : String(w);
      const vh = mh ? mh[1] : String(h);
      attrs += ` viewBox="0 0 ${vw} ${vh}"`;
    }
    attrs = attrs.replace(/\swidth\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
    attrs = attrs.replace(/\sheight\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
    return `<svg${attrs} width="${w}" height="${h}">`;
  });
}

/** Quality used for the lossy containers; PNG stays uncompressed-by-choice (the master copy). */
export const RASTER_QUALITY: Partial<Record<RasterFormat, number>> = { webp: 0.92, jpeg: 0.86, avif: 0.6 };

/** The longest side a single encode will produce, so a 3× pass on a large board cannot lock the tab. */
export const RASTER_MAX_SIDE = 4096;

/**
 * Decode the real pixel size of raster sources, so the plan can refuse to invent pixels.
 *
 * `AssetEntry.width` is the *layer box* — for a photo that was resampled to fit the deck's byte budget it is the
 * size the design draws it at, not the size its bytes hold. Only a raster needs this: a vector resolves at any
 * density, which is the one place upscaling is free.
 */
export function readIntrinsicSizes(assets: AssetEntry[]): Promise<Record<string, { width: number; height: number }>> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') return Promise.resolve({});
  return Promise.all(
    assets.map(async asset => {
      if (asset.svg || !asset.dataUrl) return null;
      try {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image();
          el.crossOrigin = 'anonymous';
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error('decode failed'));
          el.src = asset.dataUrl as string;
        });
        const width = img.naturalWidth || img.width || 0;
        const height = img.naturalHeight || img.height || 0;
        return width && height ? { id: asset.id, width, height } : null;
      } catch {
        return null;
      }
    })
  ).then(rows => {
    const out: Record<string, { width: number; height: number }> = {};
    for (const row of rows) if (row) out[row.id] = { width: row.width, height: row.height };
    return out;
  });
}

/**
 * Rasterize an asset into any container at 1×/2×/3×, and refuse to lie about the result.
 *
 * `canvas.toBlob` hands back a PNG when it cannot encode the requested type, so the returned blob's MIME is
 * checked against the request: without this, an AVIF export is a PNG named `.avif` and every consumer that trusts
 * the extension is quietly wrong.
 */
export async function rasterizeAsset(
  asset: AssetEntry,
  format: RasterFormat | 'gif',
  scale: PngScale = 2,
  opts: { targetWidth?: number; targetHeight?: number } = {}
): Promise<{ blob: Blob; bytes: Uint8Array; width: number; height: number; clamped: boolean }> {
  if (format === 'gif') {
    throw new Error('GIF can be copied into a pack, never encoded — a canvas flattens its animation');
  }
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    throw new Error(`${format.toUpperCase()} rasterization requires a browser environment`);
  }
  if (format !== 'png' && !canEncodeRasterFormat(format)) {
    throw new Error(`this browser cannot encode ${format} (canvas would fall back to PNG)`);
  }

  const baseW = Math.max(1, Math.round(asset.width || 24));
  const baseH = Math.max(1, Math.round(asset.height || 24));
  let targetW = Math.min(RASTER_MAX_SIDE, Math.max(1, Math.round(opts.targetWidth || baseW * scale)));
  let targetH = Math.min(RASTER_MAX_SIDE, Math.max(1, Math.round(opts.targetHeight || baseH * scale)));
  const requested = { w: targetW, h: targetH };

  let objectUrl: string | null = null;
  let imgSrc: string;
  if (asset.svg) {
    const prepared = prepareSvgForRaster(asset.svg, targetW, targetH);
    const svgBlob = new Blob([prepared], { type: 'image/svg+xml;charset=utf-8' });
    objectUrl = URL.createObjectURL(svgBlob);
    imgSrc = objectUrl;
  } else if (asset.dataUrl) {
    imgSrc = asset.dataUrl;
  } else {
    throw new Error('Asset has no SVG or image data to export');
  }

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.crossOrigin = 'anonymous';
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error(`Failed to load asset "${asset.name}" for ${format.toUpperCase()} export`));
      el.src = imgSrc;
    });

    // A raster source is never stretched past its own pixels. The plan usually knows this already; this is the
    // same rule applied to the number only the decoder can give (naturalWidth), so a hand-built job cannot skip it.
    if (!asset.svg) {
      const nw = img.naturalWidth || 0;
      const nh = img.naturalHeight || 0;
      if (nw > 0 && nh > 0 && (targetW > nw || targetH > nh)) {
        const ratio = Math.min(nw / targetW, nh / targetH, 1);
        targetW = Math.max(1, Math.round(targetW * ratio));
        targetH = Math.max(1, Math.round(targetH * ratio));
      }
    }

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.clearRect(0, 0, targetW, targetH);
    ctx.drawImage(img, 0, 0, targetW, targetH);

    const blob = await new Promise<Blob | null>(resolve =>
      canvas.toBlob(resolve, RASTER_MIME[format], RASTER_QUALITY[format])
    );
    if (!blob) throw new Error(`Failed to encode ${format.toUpperCase()} blob`);
    if (!encodeMatchesType(blob, format)) {
      throw new Error(`canvas returned ${blob.type || 'an untyped blob'} when asked for ${RASTER_MIME[format]}`);
    }
    const bytes = new Uint8Array(await blob.arrayBuffer());
    return {
      blob,
      bytes,
      width: targetW,
      height: targetH,
      clamped: targetW !== requested.w || targetH !== requested.h
    };
  } finally {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Rasterizes an SVG or image AssetEntry to a crisp PNG Blob via HTMLCanvasElement
 * at 1x, 2x, or 3x resolution.
 */
export async function rasterizeAssetToPng(asset: AssetEntry, scale: PngScale = 2): Promise<Blob> {
  return rasterizeAsset(asset, 'png', scale).then(r => r.blob);
}


/** Triggers a browser download for a Blob */
export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

/** Rasterizes an asset to PNG at 1x/2x/3x and downloads it */
export async function downloadAssetPng(asset: AssetEntry, scale: PngScale = 2): Promise<string> {
  const blob = await rasterizeAssetToPng(asset, scale);
  const slug = slugifyAssetName(asset.name, 'asset');
  const filename = scale === 1 ? `${slug}.png` : `${slug}@${scale}x.png`;
  triggerBlobDownload(blob, filename);
  return filename;
}

/** Builds a clean HANDOFF.md combining AI design context, checklist, and asset manifest */
export function buildHandoffMarkdown(
  bundle: DevReadyBundle,
  unit: UnitMode,
  codeTarget: CodeTarget,
  assets: AssetEntry[],
  responsive = false,
  raster?: RasterReport
): string {
  const sections: string[] = [buildAiPrompt(bundle, bundle.root, unit, codeTarget, 'screen', responsive)];
  // Free-form frames are the one thing neither mode can invent layout for — count them honestly.
  const anchoredFrames = countResponsive(bundle.root).anchored;

  const checklist = bundle.checklist || [];
  if (checklist.length > 0) {
    sections.push('');
    sections.push('## Dev Checklist');
    for (const item of checklist) {
      sections.push(`- [${item.done ? 'x' : ' '}] ${item.text}`);
    }
  }

  if (bundle.notes) {
    sections.push('');
    sections.push('## Handoff Notes');
    sections.push(bundle.notes);
  }

  sections.push('');
  sections.push('## Codegen Notes');
  sections.push(
    [
      responsive
        ? `- **Sizing mode: fluid.** Boxes are sized from their parent (\`width: 100%\`, the design width kept as \`max-width\`), heights became \`min-height\`, and type uses \`clamp(min, vw, design size)\` — deliberately with **no media queries**, so one rule set works at every width and there is no breakpoint table to keep in sync.`
        : '- **Sizing mode: fixed artboard px.** Every box carries the size Figma measured. The Code panel has a **Responsive** switch for intrinsic sizing (fluid boxes, wrapping rows, `clamp()` type) with no breakpoint blocks to maintain.',
      `- ${anchoredFrames} frame(s) in this screen have no auto-layout, so they keep their geometry via \`position: absolute\` + \`left/top\` inside a \`position: relative\` root${responsive ? ' — in fluid mode too: their children overlap in two dimensions, and inventing a flow layout there is worse than not trying' : ''}. A free-form frame whose children merely stack *is* reflowed into a flex column in fluid mode, with gap and padding measured from the geometry.`,
      '- Every selector is scoped under the component block (`.revenue-overview__sidebar`), so a generated stylesheet cannot restyle the host app by accident.',
      "- Colours that came from a design variable are emitted as `var(--token, #HEX)`: they follow the host app's theme when it defines the token and still render the design's own value when it does not.",
      `- A selection larger than ${MAX_CODEGEN_NODES} layers is capped and the output says how many were left out — nothing is dropped silently.`,
      '- Every generated rule includes `box-sizing: border-box`, so `padding` never resizes a fixed layer.',
      '- Vector layers are inlined as sanitized `<svg>` markup sized to the layer box (`width="100%" height="100%"`); the standalone `.svg` files in `assets/` stay available for `<img>` usage.',
      "- `preview/index.html` loads the design's webfonts from the URLs in **Fonts** above; component targets (React/Vue/Svelte) only note which `<link>` to add, because an `@import` in a component stylesheet blocks first paint.",
      "- Those URLs are built against Google Fonts' own family/weight catalog, not against the name Figma reported: a style-suffixed name (`Manrope SemiBold`) is resolved to the family that exists, and a weight the family never published (Manrope 900) is snapped to one it did (800). Ask Google for the raw values and it drops the request silently — the page then renders in the fallback face and looks like nobody shipped the font.",
      '- Text levels are semantic: one `<h1>`/`<h2>` per screen, `<h3>` for section titles, `<p>` for prose, `<span>` for labels and numeric values.',
      '- Tailwind output uses arbitrary values (`text-[11px]`, `gap-[9px]`) where the design falls between scale steps, to keep Figma metrics exact; in fluid mode also `text-[clamp(…)]`, `flex-[1_1_…px]` and `px-[clamp(…)]`, which Tailwind v4 compiles (verified in CI-adjacent checks). Replace them with theme steps if your system requires it.',
      '- Mobile targets (SwiftUI / Compose / Flutter / React Native) get the layer tree with numeric sizes; the sizing switch is a web-CSS one and leaves them alone. Inline `<svg>` is not available in React Native, so `react-native-svg` plus the exported asset is referenced instead.'
    ].join('\n')
  );

  if (assets.length > 0) {
    const byAsset = new Map<string, RasterReportFile[]>();
    for (const f of raster?.files || []) {
      const list = byAsset.get(f.filename.split('/').pop()!.replace(/(@\d+x)?\.[a-z]+$/, '')) || [];
      list.push(f);
      byAsset.set(f.filename.split('/').pop()!.replace(/(@\d+x)?\.[a-z]+$/, ''), list);
    }
    sections.push('');
    sections.push('## Exported Assets');
    sections.push('| Asset | Format | Design size | Files in this pack |');
    sections.push('| --- | --- | --- | --- |');
    for (const a of assets) {
      const slug = slugifyAssetName(a.name, 'asset');
      const files: string[] = [];
      if (a.svg) files.push(`\`assets/${slug}.svg\``);
      for (const f of byAsset.get(slug) || []) files.push(`\`${f.filename}\` ${f.width}×${f.height}`);
      if (a.svg) files.push(`\`assets/icons/${toPascalComponentName(slug)}.tsx\``);
      // `format` is what the exporting tool declared; `sourceFormat` is what the bytes are. Saying both is the
      // only way a developer learns that the "PNG" photo they are about to inline was a JPEG all along.
      const declared = a.sourceFormat && a.sourceFormat !== a.format.toLowerCase()
        ? `${a.format} → **${a.sourceFormat.toUpperCase()}**`
        : a.format;
      sections.push(`| ${slug} | ${declared} | ${a.width}×${a.height}px | ${files.length ? files.join(' · ') : '—'} |`);
    }
    if (raster && raster.ran) {
      sections.push('');
      sections.push('### Raster exports');
      for (const line of describeRasterReport(raster)) sections.push(line);
    }
    const mislabelled = assets.filter(a => a.sourceFormat && a.sourceFormat !== a.format.toLowerCase() && a.sourceFormat !== 'svg');
    if (mislabelled.length) {
      sections.push('');
      sections.push(
        `> ${mislabelled.length} asset(s) arrive as ${[...new Set(mislabelled.map(a => a.sourceFormat!.toUpperCase()))].join(', ')} ` +
        'even though the design tool declared PNG. The pack writes them under their real extension: re-encoding ' +
        'a lossy photo into PNG costs size and buys nothing.'
      );
    }
  }

  return sections.join('\n');
}

/**
 * Synchronously builds all text files for the 1-Click Dev Starter Pack `.zip`
 * (tokens.css, tailwind.theme.css, tokens.json, React/TSX component, active target component,
 * /assets/*.svg, /assets/icons/*.tsx + barrel index.ts, HANDOFF.md, mcp-context.json, README.md, preview/inspect.html).
 */
export function buildDevStarterPackFiles(
  bundle: DevReadyBundle,
  options: DevStarterPackOptions = {}
): { files: ZipFileEntry[]; slug: string; assets: AssetEntry[] } {
  const codeTarget: CodeTarget = options.codeTarget || 'react-tailwind-ts';
  const unit: UnitMode = options.unit || 'px';
  const responsive = Boolean(options.responsive);
  const activeMode = options.activeMode || undefined;
  const slug = slugifyAssetName(bundle.name, 'devready-screen');
  const screenCompName = toPascalComponentName(bundle.name, 'DevReadyScreen');
  const assets = options.assets || collectScreenAssets(bundle);
  const raster = options.raster;

  const svgAssets = assets.filter(a => a.svg);
  const svgBytes = svgAssets.reduce((sum, a) => sum + (a.bytes || svgByteLength(a.svg || '')), 0);
  const svgRawBytes = svgAssets.reduce((sum, a) => sum + (a.rawBytes || a.bytes || svgByteLength(a.svg || '')), 0);
  const tidySavedPct = svgRawBytes > 0 && svgRawBytes > svgBytes ? Math.round(((svgRawBytes - svgBytes) / svgRawBytes) * 100) : 0;

  const files: ZipFileEntry[] = [];

  // 1. Design Tokens (CSS custom properties + Tailwind v4 @theme + W3C JSON)
  files.push({
    name: 'tokens/tokens.css',
    content: exportTokens(bundle.tokens, 'css', activeMode)
  });
  files.push({
    name: 'tokens/tailwind.theme.css',
    content: exportTokens(bundle.tokens, 'tailwind', activeMode)
  });
  files.push({
    name: 'tokens/tokens.json',
    content: exportTokens(bundle.tokens, 'json', activeMode)
  });

  // 2. Generated React + Tailwind TypeScript screen component (always included)
  const reactTsxCode = generateCode(bundle.root, 'react-tailwind-ts', unit, { responsive });
  files.push({
    name: `src/${screenCompName}.tsx`,
    content: reactTsxCode
  });

  // If the developer chose a different target (Vue, Svelte, SwiftUI, Flutter, etc.), include it too.
  // Multi-file targets are split for real: React + CSS needs a sibling .css next to the .tsx, and
  // HTML + CSS needs index.html + styles.css, or the downloaded project cannot compile.
  const altFilePaths: string[] = [];
  if (codeTarget !== 'react-tailwind-ts') {
    const isStaticPage = codeTarget === 'html-css';
    // A Next route file already carries its own place in the project (`app/<route>/page.tsx`), so putting it
    // under src/ would describe a layout the framework does not use.
    const isRouteFile = codeTarget === 'next-tailwind-ts';
    // React + CSS embeds `import './<Name>.css'`, so the pair must be named from one identifier or
    // the downloaded project fails to resolve it.
    const altCompName = toPascalComponentName(`${slug}-${codeTarget}`, screenCompName);
    const generated = generateCodeFiles(bundle.root, codeTarget, unit, altCompName, { responsive });
    for (const file of generated) {
      const name = isStaticPage ? `preview/${file.name}` : isRouteFile ? file.name : `src/${file.name}`;
      altFilePaths.push(name);
      files.push({ name, content: file.code });
    }
  }

  // 3. Vector Assets (.svg) + React Icon Components (.tsx) + Barrel index.ts
  const barrelExports: string[] = [];
  const usedCompNames = new Set<string>();
  for (const asset of assets) {
    if (!asset.svg) continue;
    const assetSlug = slugifyAssetName(asset.name, 'icon');
    files.push({
      name: `assets/${assetSlug}.svg`,
      content: asset.svg
    });

    let compName = toPascalComponentName(assetSlug, 'IconAsset');
    if (usedCompNames.has(compName)) {
      let n = 2;
      while (usedCompNames.has(`${compName}${n}`)) n++;
      compName = `${compName}${n}`;
    }
    usedCompNames.add(compName);

    files.push({
      name: `assets/icons/${compName}.tsx`,
      content: svgToReactTsx(asset.svg, compName)
    });
    barrelExports.push(`export { ${compName} } from './${compName}';`);
  }

  if (barrelExports.length > 0) {
    files.push({
      name: 'assets/icons/index.ts',
      content: barrelExports.join('\n') + '\n'
    });
  }

  // 4. Handoff Documentation + AI/MCP Context + Offline Interactive Inspector
  files.push({
    name: 'HANDOFF.md',
    content: buildHandoffMarkdown(bundle, unit, codeTarget, assets, responsive, raster)
  });
  files.push({
    name: 'mcp-context.json',
    content: buildMcpJson(bundle, bundle.root, unit, 'screen')
  });
  files.push({
    name: 'preview/inspect.html',
    content: buildStandaloneHtml(bundle)
  });

  // 5. Quickstart README
  const readmeLines = [
    `# ${bundle.name} — DevReady Starter Pack`,
    '',
    `Generated by **DevReady Web Studio** (${Math.round(bundle.width)}×${Math.round(bundle.height)}px · ${bundle.tokens.length} tokens · ${assets.length} assets).`,
    '',
    '## What’s Included',
    '- `tokens/tokens.css` — CSS Custom Properties ready for any web app',
    '- `tokens/tailwind.theme.css` — Tailwind CSS v4 `@theme` design tokens',
    '- `tokens/tokens.json` — Structured design tokens JSON',
    `- \`src/${screenCompName}.tsx\` — Generated React + Tailwind TypeScript component`,
    ...(altFilePaths.length
      ? [`- ${altFilePaths.map(n => `\`${n}\``).join(' + ')} — Active target export (${codeTarget})`]
      : []),
    ...(assets.some(a => a.svg)
      ? [
          `- \`assets/*.svg\` — ${svgAssets.length} standalone SVG icon${svgAssets.length === 1 ? '' : 's'} (${formatKb(svgBytes)}${tidySavedPct ? `, −${tidySavedPct}% tidied` : ''})`,
          '- `assets/icons/*.tsx` + `index.ts` — Typed React TSX icon components',
          ...describeRasterReport(raster)
        ]
      : assets.length
        ? describeRasterReport(raster)
        : []),
    '- `HANDOFF.md` — Full developer specification, layout tree, checklist & AI prompt',
    '- `mcp-context.json` — Machine-readable design context for Cursor, Claude Code & Codex',
    '- `preview/inspect.html` — Offline interactive spec inspector (open in any browser)',
    '',
    '## Quickstart',
    '1. Copy `tokens/tailwind.theme.css` (or `tokens/tokens.css`) into your project styles.',
    `2. Drop \`src/${screenCompName}.tsx\` and \`assets/icons/\` into your \`src/\` folder.`,
    '3. Feed `HANDOFF.md` or `mcp-context.json` into your AI coding assistant for instant context.'
  ];

  files.unshift({
    name: 'README.md',
    content: readmeLines.join('\n') + '\n'
  });

  return { files, slug, assets };
}

/** Everything the async ZIP builders need to agree on: which densities, which containers, what got refused. */
export interface RasterRequest {
  rasterScales?: readonly PngScale[];
  rasterFormats?: readonly RasterFormat[];
  maxRasterJobs?: number;
  pngScale?: PngScale;
  includePngs?: boolean;
}

export function resolveRasterScales(request: RasterRequest): PngScale[] {
  if (request.rasterScales && request.rasterScales.length) return [...request.rasterScales] as PngScale[];
  return [request.pngScale || 2];
}

/**
 * Measure the raster sources, plan the files, then encode them — the three steps in that order, so the plan the
 * README describes is the plan that ran.
 */
export async function runRasterPlan(
  assets: AssetEntry[],
  request: RasterRequest,
  dirPrefix: string
): Promise<{ files: ZipFileEntry[]; report: RasterReport; plan: RasterPlan }> {
  const scales = resolveRasterScales(request);
  const formats = [...new Set(request.rasterFormats && request.rasterFormats.length ? request.rasterFormats : DEFAULT_RASTER_FORMATS)] as RasterFormat[];
  const canEncode = typeof document === 'undefined' ? undefined : (f: RasterFormat) => canEncodeRasterFormat(f);
  const intrinsic = await readIntrinsicSizes(assets);
  const plan = planRasterJobs(assets, {
    scales,
    formats,
    maxJobs: request.maxRasterJobs ?? MAX_RASTER_JOBS,
    intrinsic,
    canEncode,
    dirPrefix
  });

  const enabled = request.includePngs !== false && typeof document !== 'undefined';
  if (!enabled || !plan.jobs.length) {
    const report = emptyRasterPlan(plan);
    report.scales = scales;
    report.formats = formats;
    report.requested = plan.requested;
    report.ran = enabled && !plan.jobs.length;
    return { files: [], report, plan };
  }

  const executed = await executeRasterPlan(
    plan,
    assets,
    {
      encode: async (asset, job) => {
        // A copy job never reaches an encoder by construction; this keeps the guard explicit rather than implicit.
        if (job.kind === 'copy') throw new Error(`${job.filename} was planned as a copy, not an encode`);
        const r = await rasterizeAsset(asset, job.format, job.scale, { targetWidth: job.width, targetHeight: job.height });
        return { bytes: r.bytes, width: r.width, height: r.height };
      }
    },
    scales,
    formats
  );
  return { ...executed, plan };
}

/**
 * Builds the full 1-Click Dev Starter Pack `.zip` Blob (including optional browser-rasterized PNGs).
 */
export async function buildDevStarterPackZip(
  bundle: DevReadyBundle,
  options: DevStarterPackOptions = {}
): Promise<{ blob: Blob; filename: string; fileCount: number; raster: RasterReport }> {
  const assets = collectScreenAssets(bundle);
  // Rasters first, so the README and HANDOFF.md written below describe the files that are actually in the ZIP.
  const { files: rasterFiles, report } = await runRasterPlan(assets, options, 'assets/');
  const { files, slug } = buildDevStarterPackFiles(bundle, { ...options, assets, raster: report });
  files.push(...rasterFiles);
  files.push({ name: 'assets/MANIFEST.md', content: buildAssetsManifest(bundle, assets, report) });

  return {
    blob: makeZip(files),
    filename: `${slug}-devready-starter.zip`,
    fileCount: files.length,
    raster: report
  };
}

/**
 * A one-page answer to "where is my file": what was written, what was refused and why, and what was clamped to
 * the source's own pixels. Without it a skipped encode is indistinguishable from a bug.
 */
export function buildAssetsManifest(
  bundle: DevReadyBundle,
  assets: AssetEntry[],
  report: RasterReport
): string {
  const svgAssets = assets.filter(a => a.svg);
  const rasterAssets = assets.filter(a => !a.svg);
  const lines: string[] = [
    `# Assets — ${bundle.name}`,
    '',
    '## What this ZIP contains',
    '',
    `- **${svgAssets.length} SVG** vector${svgAssets.length === 1 ? '' : 's'} (tidied: nothing but the markup changed)`,
    `- **${report.files.length} raster file(s)**${report.ran ? ` across ${report.scales.join('/')}× in ${report.formats.join(', ').toUpperCase() || '—'}` : ' — no browser canvas ran, so only SVGs and React components were written'}`,
    `- **${report.bytes ? `${(report.bytes / 1024).toFixed(0)} KB` : '0 KB'}** of raster payload`,
    ''
  ];
  if (report.files.length) {
    lines.push('| File | Source | Size | Pixels |', '| --- | --- | --- | --- |');
    for (const f of report.files) {
      lines.push(
        `| \`${f.filename}\` | ${f.copied ? 'original bytes' : 'rasterised'} | ${formatKb(f.bytes)} | ${f.width}×${f.height}${f.clamped ? ' (clamped to the source)' : ''} |`
      );
    }
    lines.push('');
  }
  const refusals = report.skipped.filter(s => !s.reason.startsWith('no requested container'));
  if (refusals.length) {
    lines.push('## Deliberately not written', '');
    const grouped = new Map<string, string[]>();
    for (const skip of refusals) {
      const list = grouped.get(skip.reason) || [];
      list.push(`${skip.slug}${skip.scale === 1 ? '' : `@${skip.scale}x`}.${RASTER_EXT[skip.format] || skip.format}`);
      grouped.set(skip.reason, list);
    }
    for (const [reason, names] of grouped) {
      lines.push(`- **${reason}** — ${names.slice(0, 8).map(n => `\`${n}\``).join(', ')}${names.length > 8 ? ` +${names.length - 8} more` : ''}`);
    }
    lines.push('');
  }
  if (report.failed.length) {
    lines.push('## Failed', '', ...report.failed.map(f => `- \`${f.filename}\` — ${f.reason}`), '');
  }
  if (report.rejected && report.rejected.length) {
    lines.push('## Requested, not expressible', '', ...report.rejected.map(r => `- ${r}`), '');
  }
  if (report.unsupported.length) {
    lines.push(
      '## Formats this browser cannot encode',
      '',
      `${report.unsupported.map(f => f.toUpperCase()).join(', ')}: \`canvas.toBlob\` answers an unsupported type with **PNG bytes and no error**, so writing the requested extension would produce a mislabelled file. ` +
      'Encode those server-side (or with `cwebp`/`avifenc`) if the target needs them.',
      ''
    );
  }
  if (rasterAssets.length) {
    lines.push(
      '## Source formats',
      '',
      `\`format\` on an asset is what the design tool declared; the extension written here is what the bytes are.`,
      '',
      ...rasterAssets.map(a => {
        const sniffed = a.sourceFormat || 'unknown';
        return `- \`${slugifyAssetName(a.name, 'asset')}\` — declared ${a.format}, bytes are ${sniffed.toUpperCase()}${sniffed !== 'unknown' && sniffed !== a.format.toLowerCase() ? ' (the ZIP will not re-encode a lossy photo into PNG for you)' : ''}`;
      })
    );
  }
  return lines.join('\n') + '\n';
}

/**
 * Builds an assets-only ZIP containing all SVGs, typed React `.tsx` icons + `index.ts`,
 * and rasterized PNGs at the chosen scale (1x/2x/3x).
 */
export async function buildAssetsOnlyZip(
  bundle: DevReadyBundle,
  scale: PngScale = 2,
  formats?: readonly RasterFormat[],
  request: { rasterScales?: readonly PngScale[]; maxRasterJobs?: number } = {}
): Promise<{ blob: Blob; filename: string; fileCount: number; raster: RasterReport }> {
  const slug = slugifyAssetName(bundle.name, 'devready-screen');
  const assets = collectScreenAssets(bundle);
  const files: ZipFileEntry[] = [];
  const barrel: string[] = [];
  const usedCompNames = new Set<string>();

  for (const asset of assets) {
    const assetSlug = slugifyAssetName(asset.name, 'icon');
    if (asset.svg) {
      files.push({ name: `svg/${assetSlug}.svg`, content: asset.svg });
      let compName = toPascalComponentName(assetSlug, 'IconAsset');
      if (usedCompNames.has(compName)) {
        let n = 2;
        while (usedCompNames.has(`${compName}${n}`)) n++;
        compName = `${compName}${n}`;
      }
      usedCompNames.add(compName);
      files.push({
        name: `react/${compName}.tsx`,
        content: svgToReactTsx(asset.svg, compName)
      });
      barrel.push(`export { ${compName} } from './${compName}';`);
    }
  }

  if (barrel.length > 0) {
    files.push({ name: 'react/index.ts', content: barrel.join('\n') + '\n' });
  }

  const scales = request.rasterScales && request.rasterScales.length ? request.rasterScales : [scale];
  const { files: rasterFiles, report } = await runRasterPlan(assets, { rasterScales: scales, rasterFormats: formats, maxRasterJobs: request.maxRasterJobs }, '');
  files.push(...rasterFiles);
  files.push({ name: 'MANIFEST.md', content: buildAssetsManifest(bundle, assets, report) });
  const scaleLabel = scales.length > 1 ? `${scales.join('-')}x` : `${scales[0]}x`;
  const formatLabel = report.formats.length > 1 ? '' : report.formats.length ? `-${report.formats[0]}` : '';

  return {
    blob: makeZip(files),
    filename: `${slug}-assets-${scaleLabel}${formatLabel}.zip`,
    fileCount: files.length,
    raster: report
  };
}

/** Rasterize into any container and download it — the Assets panel's per-asset button. */
export async function downloadAssetRaster(asset: AssetEntry, format: RasterFormat, scale: PngScale = 2): Promise<string> {
  const r = await rasterizeAsset(asset, format, scale);
  const slug = slugifyAssetName(asset.name, 'asset');
  const filename = `${slug}${scaleSuffix(scale)}.${RASTER_EXT[format]}`;
  triggerBlobDownload(r.blob, filename);
  return filename;
}
