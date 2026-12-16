import type { DevReadyBundle, InspectLayer, UnitMode } from '../types';
import { sanitizeSvg } from './transfer';
import { imageFillOf, imageSizing, usableImageUrl } from './imageFill';
import { strokeBorderStyle, strokeIsOutside, strokeSideWidths, strokeWidth } from './strokes';
import { decorationValue } from './typography';
import { fontFamilyStack } from './googleFonts';
import { tidySvgMarkup } from './svgTidy';

export type PreviewInteractiveState = 'default' | 'hover' | 'focus' | 'active' | 'disabled';
export type PreviewStageSurface = 'dark' | 'light' | 'checker';

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Reads the intrinsic width/height declared on an `<svg>` root tag.
 * Figma's absoluteBoundingBox excludes stroke overhang (and collapses 1D lines to height=0 -> 1px)
 * while exportAsync({ format: 'SVG' }) emits the exact rendered pixel size including strokes, so
 * callers need the intrinsic size to avoid shrinking icons/arrows by ~50%.
 */
export function parseSvgIntrinsicSize(svg: string): { w: number; h: number } | null {
  const tagMatch = svg.match(/<svg\b[^>]*>/i);
  if (!tagMatch) return null;
  const tag = tagMatch[0];
  const wMatch = tag.match(/\bwidth\s*=\s*["']\s*([0-9]+(?:\.[0-9]+)?)(?:px)?\s*["']/i);
  const hMatch = tag.match(/\bheight\s*=\s*["']\s*([0-9]+(?:\.[0-9]+)?)(?:px)?\s*["']/i);
  if (wMatch && hMatch) {
    const w = parseFloat(wMatch[1]);
    const h = parseFloat(hMatch[1]);
    if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) return { w, h };
  }
  return null;
}

/** How far an exported SVG may overflow its layer box before we stop treating it as stroke overhang. */
const SVG_OVERHANG_TOLERANCE = 16;

/**
 * Resolves the box the inner `<svg>` should actually paint into: the layer box, expanded to the
 * SVG's intrinsic size when the delta is only Figma's stroke-overhang padding.
 */
export function resolveSvgRenderBox(
  cleanSvg: string,
  boxW: number,
  boxH: number
): { w: number; h: number; expanded: boolean } {
  const intrinsic = parseSvgIntrinsicSize(cleanSvg);
  if (
    intrinsic &&
    (intrinsic.w > boxW || intrinsic.h > boxH) &&
    intrinsic.w - boxW <= SVG_OVERHANG_TOLERANCE &&
    intrinsic.h - boxH <= SVG_OVERHANG_TOLERANCE
  ) {
    const w = Math.max(boxW, intrinsic.w);
    const h = Math.max(boxH, intrinsic.h);
    return { w, h, expanded: w > boxW + 0.05 || h > boxH + 0.05 };
  }
  return { w: boxW, h: boxH, expanded: false };
}

/** Relative luminance (0 = black, 1 = white) of a hex / rgb(a) / named colour, or null if opaque-unknown. */
function parseColorLuma(color?: string): number | null {
  if (!color || typeof color !== 'string') return null;
  const c = color.trim().toLowerCase();
  if (c === 'transparent' || c.startsWith('transparent')) return null;
  if (c === 'white') return 1;
  if (c === 'black') return 0;
  const rgb = c.match(/^rgba?\(([^)]+)\)$/);
  if (rgb) {
    const parts = rgb[1].split(/[,/\s]+/).filter(Boolean).map(n => parseFloat(n));
    if (parts.length < 3 || parts.slice(0, 3).some(n => !Number.isFinite(n))) return null;
    if (parts.length >= 4 && parts[3] === 0) return null;
    return (0.2126 * parts[0] + 0.7152 * parts[1] + 0.0722 * parts[2]) / 255;
  }
  let hex = c.replace('#', '');
  if (hex.length === 3 || hex.length === 4) hex = hex.slice(0, 3).split('').map(ch => ch + ch).join('');
  if (hex.length === 8) hex = hex.slice(0, 6);
  if (hex.length !== 6 || /[^0-9a-f]/.test(hex)) return null;
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

/**
 * Picks the stage colour that keeps an isolated layer legible. Icon-only / dark-ink layers have no
 * painted background of their own, so the previous hard-coded dark stage rendered them invisible
 * until the developer spotted the contrast toggle.
 */
export function suggestPreviewSurface(layer?: InspectLayer | null): PreviewStageSurface {
  if (!layer) return 'dark';

  const ownFill = layer.fills?.[0];
  const hasOwnSurface =
    Boolean(layer.imageUrl) ||
    ownFill?.type === 'LINEAR_GRADIENT' ||
    (ownFill?.type === 'IMAGE' || (ownFill?.type === 'SOLID' && (ownFill.opacity ?? 1) >= 0.8));
  if (hasOwnSurface) return 'dark';

  const inks: number[] = [];
  const push = (color?: string) => {
    const luma = parseColorLuma(color);
    if (luma !== null) inks.push(luma);
  };

  const walk = (node: InspectLayer, depth: number) => {
    if (node.visible === false || depth > 3 || inks.length > 40) return;
    const solid = node.fills?.find(f => f.type === 'SOLID' && f.color && (f.opacity ?? 1) > 0.3);
    if (solid?.color) push(solid.color);
    const stroke = node.strokes?.[0];
    if (stroke?.color) push(stroke.color);
    if (node.svg) {
      push(node.svg.match(/\bstroke\s*=\s*["'](#[0-9a-fA-F]{3,8})["']/i)?.[1]);
      push(node.svg.match(/\bfill\s*=\s*["'](#[0-9a-fA-F]{3,8})["']/i)?.[1]);
    }
    node.children?.slice(0, 24).forEach(c => walk(c, depth + 1));
  };
  walk(layer, 0);

  if (inks.length === 0) return 'dark';
  const avg = inks.reduce((a, b) => a + b, 0) / inks.length;
  return avg < 0.55 ? 'light' : 'dark';
}

function slugClass(name: string, used: Set<string>): string {
  let base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 28) || 'layer';
  // CSS class selectors cannot start with an unescaped digit (e.g. "38 14" -> ".38-14" is invalid CSS!)
  if (/^[0-9]/.test(base)) {
    base = `l-${base}`;
  }
  let candidate = base;
  let i = 2;
  while (used.has(candidate)) {
    candidate = `${base}-${i++}`;
  }
  used.add(candidate);
  return candidate;
}

function fmtSize(px: number, unit: UnitMode): string {
  const rounded = Math.round(px * 100) / 100;
  if (rounded === 0) return '0';
  if (unit === 'rem') {
    const rem = Math.round((rounded / 16) * 1000) / 1000;
    return `${rem}rem`;
  }
  return `${rounded}px`;
}

function hexWithOpacity(hex: string, opacity?: number): string {
  if (opacity === undefined || opacity >= 0.99) return hex;
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean.split('').map(c => c + c).join('') : clean;
  if (full.length !== 6) return hex;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return hex;
  return `rgba(${r}, ${g}, ${b}, ${Math.round(opacity * 100) / 100})`;
}

function mapAlign(v?: string): string | null {
  if (v === 'START') return 'flex-start';
  if (v === 'CENTER') return 'center';
  if (v === 'END') return 'flex-end';
  if (v === 'STRETCH') return 'stretch';
  if (v === 'SPACE_BETWEEN') return 'space-between';
  return null;
}

function buildTokenVarsCss(bundle: DevReadyBundle, activeMode?: string): string {
  if (!bundle.tokens || bundle.tokens.length === 0) return '';
  const lines: string[] = [];
  for (const t of bundle.tokens.slice(0, 120)) {
    const key = t.name.startsWith('--') ? t.name : `--${t.name.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
    const val = (activeMode && t.modes?.[activeMode]) || t.value;
    if (val) lines.push(`  ${key}: ${val};`);
  }
  if (lines.length === 0) return '';
  return `:root {\n${lines.join('\n')}\n}\n\n`;
}

/**
 * Generates clean, human-editable HTML + CSS for a selected Figma layer subtree
 * so developers can preview, tweak, and copy real rendered code side-by-side.
 */
export function buildLiveLayerHtmlCss(
  rootLayer: InspectLayer,
  bundle: DevReadyBundle,
  unit: UnitMode,
  activeMode?: string
): { html: string; css: string } {
  const usedClasses = new Set<string>();
  const cssRules: string[] = [];
  let nodeCount = 0;
  const MAX_PREVIEW_NODES = 350;

  const resolveFill = (layer: InspectLayer): string | null => {
    const f = layer.fills?.[0];
    if (!f) return null;
    if (f.type === 'LINEAR_GRADIENT' && f.gradient) return f.gradient;
    if (f.type === 'SOLID') {
      if (f.token && (!f.opacity || f.opacity >= 0.99)) {
        const tokenVar = f.token.startsWith('--') ? f.token : `--${f.token}`;
        return f.color ? `var(${tokenVar}, ${f.color})` : `var(${tokenVar})`;
      }
      if (f.color) return hexWithOpacity(f.color, f.opacity);
    }
    return null;
  };

  const renderNode = (
    node: InspectLayer,
    parent: InspectLayer | null,
    depth: number
  ): string => {
    if (node.visible === false || nodeCount >= MAX_PREVIEW_NODES) return '';
    nodeCount++;

    const indent = '  '.repeat(depth);
    const cls = slugClass(node.name, usedClasses);
    const decls: string[] = [];
    const parentUsesFlex = Boolean(parent?.autoLayout);

    // Positioning & box geometry
    if (!parent) {
      decls.push('position: relative;');
      decls.push(`width: ${fmtSize(node.width, unit)};`);
      decls.push(`min-height: ${fmtSize(node.height, unit)};`);
    } else if (parentUsesFlex) {
      decls.push('position: relative;');
      decls.push('flex-shrink: 0;');
      decls.push(`width: ${fmtSize(node.width, unit)};`);
      if (node.type !== 'TEXT') {
        decls.push(`height: ${fmtSize(node.height, unit)};`);
      } else {
        decls.push(`min-height: ${fmtSize(node.height, unit)};`);
      }
    } else {
      const relX = node.x - parent.x;
      const relY = node.y - parent.y;
      decls.push('position: absolute;');
      decls.push(`left: ${fmtSize(relX, unit)};`);
      decls.push(`top: ${fmtSize(relY, unit)};`);
      decls.push(`width: ${fmtSize(node.width, unit)};`);
      if (node.type !== 'TEXT') {
        decls.push(`height: ${fmtSize(node.height, unit)};`);
      } else {
        decls.push(`min-height: ${fmtSize(node.height, unit)};`);
      }
    }

    // Auto-layout
    if (node.autoLayout) {
      const al = node.autoLayout;
      decls.push('display: flex;');
      decls.push(`flex-direction: ${al.direction === 'VERTICAL' ? 'column' : 'row'};`);
      if (al.gap > 0) decls.push(`gap: ${fmtSize(al.gap, unit)};`);
      if (al.paddingTop || al.paddingRight || al.paddingBottom || al.paddingLeft) {
        const pt = fmtSize(al.paddingTop, unit);
        const pr = fmtSize(al.paddingRight, unit);
        const pb = fmtSize(al.paddingBottom, unit);
        const pl = fmtSize(al.paddingLeft, unit);
        decls.push(
          pt === pr && pr === pb && pb === pl
            ? `padding: ${pt};`
            : pt === pb && pr === pl
              ? `padding: ${pt} ${pr};`
              : `padding: ${pt} ${pr} ${pb} ${pl};`
        );
      }
      const ai = mapAlign(al.alignItems);
      if (ai) decls.push(`align-items: ${ai};`);
      const jc = mapAlign(al.justifyContent);
      if (jc) decls.push(`justify-content: ${jc};`);
      if (al.wrap) decls.push('flex-wrap: wrap;');
    }

    // Fills & Text Color
    const fill = resolveFill(node);
    if (node.type === 'TEXT') {
      if (fill && !fill.startsWith('linear-gradient')) {
        decls.push(`color: ${fill};`);
      } else {
        // A TEXT node whose only fill is a gradient/image (or that has no fill at all) still has
        // to paint legible ink — inheriting the page colour made dark text vanish on dark stages.
        decls.push('color: #111827;');
      }
    } else if (fill && !node.svg) {
      decls.push(fill.startsWith('linear-gradient') ? `background: ${fill};` : `background-color: ${fill};`);
    } else if (!parent && !node.svg && bundle.backgroundColor && bundle.backgroundColor !== 'transparent') {
      decls.push(`background-color: ${bundle.backgroundColor};`);
    }
    // Figma's stroke section had no representation here at all: the preview iframe showed a bordered card as a
    // borderless one, so the code a developer copied out did not match what they had just been looking at.
    if (node.type !== 'TEXT' && !node.svg && node.strokes?.[0]) {
      const stroke = node.strokes[0];
      const color = stroke.token
        ? `var(${stroke.token.startsWith('--') ? stroke.token : '--' + stroke.token}, ${stroke.color})`
        : stroke.color;
      const sides = strokeSideWidths(stroke);
      if (strokeIsOutside(stroke)) {
        decls.push(`outline: ${fmtSize(strokeWidth(stroke), unit)} ${strokeBorderStyle(stroke)} ${color};`);
      } else if (sides) {
        decls.push(`border-style: ${strokeBorderStyle(stroke)};`);
        decls.push(`border-color: ${color};`);
        decls.push(`border-width: ${sides.map(w => fmtSize(w, unit)).join(' ')};`);
      } else {
        decls.push(`border: ${fmtSize(strokeWidth(stroke), unit)} ${strokeBorderStyle(stroke)} ${color};`);
      }
    }
    // An image fill is an extra declaration, not an alternative one: Figma paints a photo *over* the box's
    // own colour, and CSS layers work the same way. The scale mode decides `cover` vs `contain`, so a
    // contained photo is not silently re-cropped on the way out of the tool.
    if (node.type !== 'TEXT' && !node.svg) {
      const imageFill = imageFillOf(node);
      const imageUrl = usableImageUrl(node.imageUrl);
      if (imageFill && imageUrl) {
        const sizing = imageSizing(imageFill.scaleMode);
        decls.push(`background-image: url("${imageUrl}");`);
        decls.push(`background-size: ${sizing.size};`);
        decls.push(`background-repeat: ${sizing.repeat};`);
        decls.push('background-position: center;');
      } else if (imageFill) {
        // No pixels came with the marker. A comment is the only honest thing to put in code someone will
        // ship: the hatch belongs on the canvas, never in a stylesheet.
        decls.push(`/* "${node.name.replace(/\*\//g, '')}" is an image fill — export it from Figma and point this at the file. */`);
      }
    }

    // Typography
    if (node.typography) {
      const t = node.typography;
      // Canonical family first (see lib/googleFonts): "Manrope SemiBold" is not a family Google
      // serves, and a preview that asks for it shows Inter while the design shows Manrope.
      decls.push(`font-family: ${fontFamilyStack(t)};`);
      decls.push(`font-size: ${fmtSize(t.fontSize, unit)};`);
      decls.push(`font-weight: ${t.fontWeight};`);
      if (t.italic) decls.push('font-style: italic;');
      if (t.lineHeight) decls.push(`line-height: ${fmtSize(t.lineHeight, unit)};`);
      if (t.letterSpacing) decls.push(`letter-spacing: ${fmtSize(t.letterSpacing, unit)};`);
      if (t.textAlign && t.textAlign !== 'LEFT') decls.push(`text-align: ${t.textAlign.toLowerCase()};`);
      const deco = decorationValue(t.decoration);
      if (deco) decls.push(`text-decoration: ${deco};`);
      if (t.textTransform && t.textTransform !== 'NONE') decls.push(`text-transform: ${t.textTransform.toLowerCase()};`);
      const textStr = node.text || '';
      const isSingleLine = !textStr.includes('\n') && node.height <= (t.lineHeight || t.fontSize * 1.4) * 1.65;
      if (isSingleLine) {
        decls.push('display: flex;');
        decls.push('align-items: center;');
        decls.push('white-space: nowrap;');
        if (t.textAlign === 'CENTER') decls.push('justify-content: center;');
        else if (t.textAlign === 'RIGHT') decls.push('justify-content: flex-end;');
      } else {
        decls.push('display: block;');
        decls.push('white-space: pre-wrap;');
      }
    } else if (node.type === 'TEXT') {
      decls.push('display: block;');
    }

    // Border / Stroke (never draw CSS box borders around exported vector SVGs)
    const stroke = node.strokes?.[0];
    if (!node.svg && stroke && stroke.width > 0) {
      const strokeColor = stroke.token ? `var(${stroke.token.startsWith('--') ? stroke.token : `--${stroke.token}`}, ${stroke.color})` : stroke.color;
      decls.push(`border: ${fmtSize(stroke.width, unit)} ${stroke.dash?.length ? 'dashed' : 'solid'} ${strokeColor};`);
    }

    // Radius
    if (node.type === 'ELLIPSE') {
      decls.push('border-radius: 9999px;');
    } else if (typeof node.radius === 'number' && node.radius > 0) {
      decls.push(`border-radius: ${fmtSize(node.radius, unit)};`);
    } else if (Array.isArray(node.radius) && node.radius.some(v => v > 0)) {
      decls.push(`border-radius: ${node.radius.map(v => fmtSize(v, unit)).join(' ')};`);
    }

    // Effects
    if (!node.svg && node.effects?.length) {
      const shadows = node.effects
        .filter(e => e.type === 'DROP_SHADOW' || e.type === 'INNER_SHADOW')
        .map(
          e =>
            `${e.type === 'INNER_SHADOW' ? 'inset ' : ''}${e.x || 0}px ${e.y || 0}px ${e.blur}px ${e.spread || 0}px ${e.color || 'rgba(0,0,0,0.2)'}`
        );
      if (shadows.length) decls.push(`box-shadow: ${shadows.join(', ')};`);
    }
    // LAYER_BLUR is a real paint effect (frosted cards, scrim backdrops) — BACKGROUND_BLUR is not.
    if (node.effects?.length) {
      const layerBlur = node.effects.find(e => e.type === 'LAYER_BLUR');
      if (layerBlur && layerBlur.blur > 0) {
        decls.push(`filter: blur(${Math.round(layerBlur.blur * 100) / 100}px);`);
      }
      const bgBlur = node.effects.find(e => e.type === 'BACKGROUND_BLUR');
      if (bgBlur && bgBlur.blur > 0) {
        decls.push(`backdrop-filter: blur(${Math.round(bgBlur.blur * 100) / 100}px);`);
      }
    }

    if (typeof node.opacity === 'number' && node.opacity < 0.99) {
      decls.push(`opacity: ${Math.round(node.opacity * 100) / 100};`);
    }
    if (node.rotation) {
      decls.push(`transform: rotate(${Math.round(node.rotation * 10) / 10}deg);`);
    }
    if (node.clipsContent && !node.svg) {
      decls.push('overflow: hidden;');
    }
    if (node.svg) {
      // Auto-layout already emitted `display: flex` — only force the inline variant when free,
      // otherwise the duplicate declaration silently wins and drops the axis the dev just tuned.
      if (!node.autoLayout) decls.push('display: inline-flex;');
      decls.push('align-items: center;');
      decls.push('justify-content: center;');
      decls.push('overflow: visible;');
    }

    cssRules.push(`.${cls} {\n${decls.map(d => `  ${d}`).join('\n')}\n}`);

    // Semantic element selection
    if (node.type === 'TEXT') {
      const tag = (node.typography?.fontSize || 14) >= 20 ? 'h3' : 'span';
      return `${indent}<${tag} class="${cls}">${escapeHtml(node.text || node.name)}</${tag}>`;
    }
    if (node.svg) {
      // Tidied exactly as the asset files and the portable page tidy it, so the preview is showing a developer the
      // markup they are about to receive rather than the designer's original bytes.
      const cleanSvg = tidySvgMarkup(sanitizeSvg(node.svg) || '');
      const box = resolveSvgRenderBox(cleanSvg, node.width, node.height);
      if (box.expanded) {
        cssRules.push(`.${cls} > svg {\n  width: ${fmtSize(box.w, unit)};\n  height: ${fmtSize(box.h, unit)};\n  flex-shrink: 0;\n}`);
      } else if (cleanSvg) {
        // Figma scales a vector to fill its layer bounds. Without this, an exported 16×16 glyph
        // inside a 48×48 icon button renders tiny and off-centre next to its label.
        cssRules.push(`.${cls} > svg {\n  width: 100%;\n  height: 100%;\n  flex-shrink: 0;\n}`);
      }
      return `${indent}<span class="${cls}">${cleanSvg}</span>`;
    }

    const isBtn = node.interactive || /button|btn|cta/i.test(node.name);
    const tag = isBtn ? 'button' : 'div';
    const extraAttr = isBtn ? ' type="button"' : '';
    const childrenHtml = (node.children || [])
      .map(c => renderNode(c, node, depth + 1))
      .filter(Boolean)
      .join('\n');

    if (!childrenHtml) {
      return `${indent}<${tag} class="${cls}"${extraAttr}></${tag}>`;
    }
    return `${indent}<${tag} class="${cls}"${extraAttr}>\n${childrenHtml}\n${indent}</${tag}>`;
  };

  const html = renderNode(rootLayer, null, 0);
  const tokensCss = buildTokenVarsCss(bundle, activeMode);
  const css = `${tokensCss}${cssRules.join('\n\n')}`;
  return { html, css };
}

/**
 * Strips any script / event-handler / active tags before injecting user-edited HTML into srcDoc
 * (defense-in-depth alongside <iframe sandbox=""> which already disables all JS execution).
 */
export function sanitizePreviewHtml(rawHtml: string): string {
  return rawHtml
    .replace(/<(script|iframe|object|embed|meta|base|link|form)[\s\S]*?<\/\1>/gi, '')
    .replace(/<(script|iframe|object|embed|meta|base|link)\b[^>]*\/?>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(?:href|src)\s*=\s*(?:"[^"]*(?:javascript:|vbscript:)[^"]*"|'[^']*(?:javascript:|vbscript:)[^']*')/gi, '');
}

export function sanitizePreviewCss(rawCss: string): string {
  return rawCss
    .replace(/<\/?style\b[^>]*>/gi, '')
    .replace(/<\/?script[\s\S]*?(?:<\/script>|$)/gi, '')
    .replace(/@import\b[^;]*;?/gi, '')
    .replace(/expression\s*\(/gi, '')
    .replace(/javascript\s*:/gi, '');
}

/**
 * Builds a complete isolated srcDoc HTML document for <iframe sandbox="">
 * (zero scripts, zero same-origin privileges, razor-sharp centering & state simulation).
 */
export function buildSandboxedPreviewDoc(opts: {
  html: string;
  css: string;
  state: PreviewInteractiveState;
  surface: PreviewStageSurface;
  scale: number;
  width?: number;
  height?: number;
  /**
   * Optional Google Fonts css2 URL. A `srcdoc` iframe is a fresh opaque-origin document, so it can
   * never see the <link> the studio injects into its own <head> — without this every non-system
   * family (Poppins, DM Sans, …) silently fell back to Arial only in the Live pane.
   */
  fontsHref?: string | string[];
}): string {
  const safeHtml = sanitizePreviewHtml(opts.html);
  const safeCss = sanitizePreviewCss(opts.css);
  const safeScale = Number.isFinite(opts.scale) && opts.scale > 0 ? opts.scale : 1;
  const hasExplicitBox =
    typeof opts.width === 'number' &&
    opts.width > 0 &&
    typeof opts.height === 'number' &&
    opts.height > 0;
  const scaledW = hasExplicitBox ? Math.ceil((opts.width as number) * safeScale) : undefined;
  const scaledH = hasExplicitBox ? Math.ceil((opts.height as number) * safeScale) : undefined;

  const stageBg =
    opts.surface === 'light'
      ? '#f3f4f6'
      : opts.surface === 'checker'
        ? 'repeating-conic-gradient(#26262a 0% 25%, #1d1d20 0% 50%) 0 0 / 16px 16px'
        : '#18181b';

  const stateCss =
    opts.state === 'hover'
      ? '.preview-root > * { filter: brightness(1.08); transform: translateY(-1px); }'
      : opts.state === 'focus'
        ? '.preview-root > * { outline: 2px solid #0d99ff; outline-offset: 2px; }'
        : opts.state === 'active'
          ? '.preview-root > * { filter: brightness(0.94); transform: scale(0.985); }'
          : opts.state === 'disabled'
            ? '.preview-root > * { opacity: 0.45; filter: grayscale(0.35); pointer-events: none; }'
            : '';

  const frameSizeStyle = hasExplicitBox
    ? ` style="width: ${scaledW}px; height: ${scaledH}px;"`
    : '';
  const rootSizeCss = hasExplicitBox
    ? `width: ${opts.width}px;\n    height: ${opts.height}px;\n    transform: scale(${safeScale});\n    transform-origin: top left;`
    : `transform: scale(${safeScale});\n    transform-origin: top left;`;

  // Only well-formed Google Fonts css2 URLs through — the srcDoc is still an attribute string.
  // An array is the chunked form: one family Google cannot serve must not cost the frame the rest.
  const fontHrefs = (Array.isArray(opts.fontsHref) ? opts.fontsHref : [opts.fontsHref]).filter(
    (href): href is string =>
      typeof href === 'string' &&
      /^https:\/\/fonts\.googleapis\.com\/css2\?[\w%&;:.,=+*@-]*$/.test(href)
  );
  const fontsLink = fontHrefs.length
    ? `<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />\n${fontHrefs
        .map(href => `<link rel="stylesheet" href="${href}" />`)
        .join('\n')}\n`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
${fontsLink}<style>
  *, *::before, *::after { box-sizing: border-box; }
  h1, h2, h3, h4, h5, h6, p { margin: 0; }
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    background: ${stageBg};
    font-family: Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
    overflow: hidden;
    -webkit-font-smoothing: antialiased;
  }
  /* UA defaults (1px 6px padding, centred text, 4px border) must go or the live pane drifts
     a few px away from the Figma geometry for every interactive layer. */
  button {
    font: inherit;
    color: inherit;
    cursor: pointer;
    background: none;
    border: none;
    padding: 0;
    margin: 0;
    text-align: inherit;
  }
  .preview-scroller {
    width: 100%;
    height: 100%;
    overflow: auto;
    display: flex;
    padding: 36px 24px 32px;
  }
  .preview-frame {
    margin: auto;
    flex-shrink: 0;
    position: relative;
  }
  .preview-root svg { display: block; overflow: visible; }
  .preview-root {
    ${rootSizeCss}
    transition: transform 0.14s ease, filter 0.14s ease, opacity 0.14s ease;
  }
  ${stateCss}
  ${safeCss}
</style>
</head>
<body>
  <div class="preview-scroller">
    <div class="preview-frame"${frameSizeStyle}>
      <div class="preview-root">${safeHtml}</div>
    </div>
  </div>
</body>
</html>`;
}
