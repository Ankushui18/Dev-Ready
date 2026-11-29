import type { DevReadyBundle, InspectLayer, UnitMode } from '../types';
import { sanitizeSvg } from './transfer';

export type PreviewInteractiveState = 'default' | 'hover' | 'focus' | 'active' | 'disabled';
export type PreviewStageSurface = 'dark' | 'light' | 'checker';

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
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

  const parseSvgIntrinsicSize = (svg: string): { w: number; h: number } | null => {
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
  };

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
      }
    } else if (fill && !node.svg) {
      decls.push(fill.startsWith('linear-gradient') ? `background: ${fill};` : `background-color: ${fill};`);
    } else if (!parent && !node.svg && bundle.backgroundColor && bundle.backgroundColor !== 'transparent') {
      decls.push(`background-color: ${bundle.backgroundColor};`);
    }

    // Typography
    if (node.typography) {
      const t = node.typography;
      decls.push(`font-family: '${t.fontFamily.replace(/'/g, '')}', Inter, system-ui, sans-serif;`);
      decls.push(`font-size: ${fmtSize(t.fontSize, unit)};`);
      decls.push(`font-weight: ${t.fontWeight};`);
      if (t.lineHeight) decls.push(`line-height: ${fmtSize(t.lineHeight, unit)};`);
      if (t.letterSpacing) decls.push(`letter-spacing: ${fmtSize(t.letterSpacing, unit)};`);
      if (t.textAlign && t.textAlign !== 'LEFT') decls.push(`text-align: ${t.textAlign.toLowerCase()};`);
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
      const blur = node.effects.find(e => e.type === 'BACKGROUND_BLUR');
      if (blur) decls.push(`backdrop-filter: blur(${blur.blur}px);`);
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
      decls.push('display: inline-flex;');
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
      const cleanSvg = sanitizeSvg(node.svg) || '';
      const intrinsic = parseSvgIntrinsicSize(cleanSvg);
      if (
        intrinsic &&
        (intrinsic.w > node.width || intrinsic.h > node.height) &&
        intrinsic.w - node.width <= 16 &&
        intrinsic.h - node.height <= 16
      ) {
        const rw = Math.max(node.width, intrinsic.w);
        const rh = Math.max(node.height, intrinsic.h);
        cssRules.push(`.${cls} > svg {\n  width: ${fmtSize(rw, unit)};\n  height: ${fmtSize(rh, unit)};\n  flex-shrink: 0;\n}`);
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

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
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
  button { font: inherit; color: inherit; cursor: pointer; background: none; border: none; }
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
