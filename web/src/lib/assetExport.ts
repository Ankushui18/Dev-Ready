import type { AssetEntry, CodeTarget, DevReadyBundle, InspectLayer, UnitMode } from '../types';
import { buildAiPrompt, buildMcpJson } from './aiContext';
import { buildStandaloneHtml, exportTokens, generateCode, generateCodeFiles, makeZip, MAX_CODEGEN_NODES } from './codegen';
import { countResponsive } from './responsive';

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
  pngScale?: PngScale;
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
    const svgClean = a.svg ? sanitizeSvgMarkup(a.svg) : undefined;
    if (svgClean) seenSvg.add(svgClean);
    if (a.dataUrl) seenDataUrl.add(a.dataUrl);
    const slug = uniqueSlug(a.name, `asset-${out.length + 1}`);
    out.push({
      ...a,
      name: slug,
      svg: svgClean
    });
  }

  const walk = (node: InspectLayer) => {
    if (node.visible === false) return;
    if (node.svg) {
      const svgClean = sanitizeSvgMarkup(node.svg);
      if (svgClean && !seenSvg.has(svgClean)) {
        seenSvg.add(svgClean);
        out.push({
          id: `layer-svg-${node.id}`,
          name: uniqueSlug(node.name, `icon-${out.length + 1}`),
          format: 'SVG',
          width: Math.max(1, Math.round(node.width || 24)),
          height: Math.max(1, Math.round(node.height || 24)),
          svg: svgClean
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
        dataUrl: node.imageUrl
      });
    }
    if (node.children) {
      for (const child of node.children) walk(child);
    }
  };
  walk(bundle.root);

  return out;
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

/**
 * Rasterizes an SVG or image AssetEntry to a crisp PNG Blob via HTMLCanvasElement
 * at 1x, 2x, or 3x resolution.
 */
export async function rasterizeAssetToPng(asset: AssetEntry, scale: PngScale = 2): Promise<Blob> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    throw new Error('PNG rasterization requires a browser environment');
  }

  const baseW = Math.max(1, Math.round(asset.width || 24));
  const baseH = Math.max(1, Math.round(asset.height || 24));
  const targetW = Math.min(4096, Math.max(1, Math.round(baseW * scale)));
  const targetH = Math.min(4096, Math.max(1, Math.round(baseH * scale)));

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
      el.onerror = () => reject(new Error(`Failed to load asset "${asset.name}" for PNG export`));
      el.src = imgSrc;
    });

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.clearRect(0, 0, targetW, targetH);
    ctx.drawImage(img, 0, 0, targetW, targetH);

    const pngBlob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!pngBlob) throw new Error('Failed to encode PNG blob');
    return pngBlob;
  } finally {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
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
  responsive = false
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
    sections.push('');
    sections.push('## Exported Assets');
    sections.push('| Asset | Format | Size | SVG File | React Component |');
    sections.push('| --- | --- | --- | --- | --- |');
    for (const a of assets) {
      const slug = slugifyAssetName(a.name, 'asset');
      const comp = a.svg ? `\`assets/icons/${toPascalComponentName(slug)}.tsx\`` : '—';
      const svgCol = a.svg ? `\`assets/${slug}.svg\`` : '—';
      sections.push(`| ${slug} | ${a.format} | ${a.width}×${a.height}px | ${svgCol} | ${comp} |`);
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
  const assets = collectScreenAssets(bundle);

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
    content: buildHandoffMarkdown(bundle, unit, codeTarget, assets, responsive)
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
          '- `assets/*.svg` — Clean standalone SVG icons/vectors',
          '- `assets/icons/*.tsx` + `index.ts` — Typed React TSX icon components',
          '- `assets/png/*@2x.png` — Retina 2× PNG exports (when generated in browser)'
        ]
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

/**
 * Builds the full 1-Click Dev Starter Pack `.zip` Blob (including optional browser-rasterized PNGs).
 */
export async function buildDevStarterPackZip(
  bundle: DevReadyBundle,
  options: DevStarterPackOptions = {}
): Promise<{ blob: Blob; filename: string; fileCount: number }> {
  const { files, slug, assets } = buildDevStarterPackFiles(bundle, options);
  const includePngs = options.includePngs !== false && typeof document !== 'undefined';
  const pngScale: PngScale = options.pngScale || 2;

  if (includePngs && assets.length > 0) {
    // Cap PNG rasterization to 30 assets so very large files remain snappy
    const targets = assets.slice(0, 30);
    await Promise.all(
      targets.map(async asset => {
        try {
          const pngBlob = await rasterizeAssetToPng(asset, pngScale);
          const bytes = new Uint8Array(await pngBlob.arrayBuffer());
          const assetSlug = slugifyAssetName(asset.name, 'asset');
          const suffix = pngScale === 1 ? '' : `@${pngScale}x`;
          files.push({
            name: `assets/png/${assetSlug}${suffix}.png`,
            content: bytes
          });
        } catch {
          // Skip individual raster errors without failing the Starter Pack ZIP
        }
      })
    );
  }

  return {
    blob: makeZip(files),
    filename: `${slug}-devready-starter.zip`,
    fileCount: files.length
  };
}

/**
 * Builds an assets-only ZIP containing all SVGs, typed React `.tsx` icons + `index.ts`,
 * and rasterized PNGs at the chosen scale (1x/2x/3x).
 */
export async function buildAssetsOnlyZip(
  bundle: DevReadyBundle,
  scale: PngScale = 2
): Promise<{ blob: Blob; filename: string; fileCount: number }> {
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

  if (typeof document !== 'undefined' && assets.length > 0) {
    await Promise.all(
      assets.slice(0, 40).map(async asset => {
        try {
          const pngBlob = await rasterizeAssetToPng(asset, scale);
          const bytes = new Uint8Array(await pngBlob.arrayBuffer());
          const assetSlug = slugifyAssetName(asset.name, 'asset');
          const suffix = scale === 1 ? '' : `@${scale}x`;
          files.push({ name: `png/${assetSlug}${suffix}.png`, content: bytes });
        } catch {
          // Non-fatal
        }
      })
    );
  }

  return {
    blob: makeZip(files),
    filename: `${slug}-assets-${scale}x.zip`,
    fileCount: files.length
  };
}
