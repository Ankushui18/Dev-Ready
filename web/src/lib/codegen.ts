import type { AutoLayoutSpec, CodeTarget, DevReadyBundle, InspectLayer, TokenEntry, UnitMode } from '../types';
import { formatRadius, formatUnit } from './measure';
import { sanitizeSvg } from './transfer';
import { tidySvgMarkup } from './svgTidy';
import { imageFillOf, imageSizing, tailwindSizing, usableImageUrl } from './imageFill';
import { strokeBorderStyle, strokeIsOutside, strokeSideWidths, strokeWidth } from './strokes';
import { decorationUtilities, decorationValue } from './typography';
import { resolveSvgRenderBox } from './livePreview';
import { buildGoogleFontsHrefs, fontFamilyStack, missingFontFamilies } from './googleFonts';
import { canonicalColor, twArbitrary } from './color';
import {
  countResponsive,
  derivedAutoLayout,
  fillsParentWidth,
  fluidBox,
  fluidFontSize,
  fluidLineHeight,
  fluidPaddingX,
  isWrapRow,
  responsiveNote,
  fluidTypeClasses,
  FIXED_BOX_PX
} from './responsive';

/**
 * Two families, because they answer different questions. `TAILWIND_TARGETS` is "may I write a utility class
 * here" — it decides how a design token is spelled, so the snippet targets belong. `JSX_TAILWIND_TARGETS` is
 * "may I put a comment above a component and expect it to survive" — the two bare-snippet targets carry no
 * component to attach one to, so they stay out. A new React-ish target joins both lists, and `generateCode`
 * has to handle every id in `CODE_TARGETS` or it returns undefined: the switch below has no default.
 */
const TAILWIND_TARGETS = new Set<CodeTarget>(['tailwind', 'react-tailwind', 'react-tailwind-ts', 'next-tailwind-ts']);
const JSX_TAILWIND_TARGETS = new Set<CodeTarget>(['react-tailwind', 'react-tailwind-ts', 'next-tailwind-ts']);

export function isTailwindTarget(target: CodeTarget): boolean {
  return TAILWIND_TARGETS.has(target);
}

export const CODE_TARGETS: Array<{ id: CodeTarget; label: string; ext: string; group: string }> = [
  { id: 'react-tailwind-ts', label: 'React + TS + Tailwind', ext: 'tsx', group: 'Web' },
  { id: 'react-tailwind', label: 'React + Tailwind', ext: 'jsx', group: 'Web' },
  { id: 'next-tailwind-ts', label: 'Next.js (App Router)', ext: 'tsx', group: 'Web' },
  { id: 'react-css', label: 'React + CSS', ext: 'tsx', group: 'Web' },
  { id: 'html-css', label: 'HTML + CSS', ext: 'html', group: 'Web' },
  { id: 'vue', label: 'Vue 3 SFC', ext: 'vue', group: 'Web' },
  { id: 'svelte', label: 'Svelte', ext: 'svelte', group: 'Web' },
  { id: 'tailwind', label: 'Tailwind Classes', ext: 'txt', group: 'Snippets' },
  { id: 'css', label: 'CSS Properties', ext: 'css', group: 'Snippets' },
  { id: 'react-native', label: 'React Native', ext: 'tsx', group: 'Mobile' },
  { id: 'swiftui', label: 'SwiftUI', ext: 'swift', group: 'Mobile' },
  { id: 'compose', label: 'Jetpack Compose', ext: 'kt', group: 'Mobile' },
  { id: 'flutter', label: 'Flutter (Dart)', ext: 'dart', group: 'Mobile' }
];

function toPascal(name: string): string {
  const cleaned = name
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .map(w => w.charAt(0).toUpperCase() + w.slice(1))
    .join('');
  return cleaned && /^[A-Z]/.test(cleaned) ? cleaned : 'Component' + cleaned;
}

function toKebab(name: string): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'layer';
  // A CSS class selector cannot start with an unescaped digit — a Figma layer literally
  // named "38 14" would otherwise emit `.38-14 { … }`, which browsers discard as invalid CSS.
  return /^[0-9]/.test(base) ? `l-${base}` : base;
}

/** Hard ceiling on how many layers one generation may walk, mirroring the plugin's `maxNodes`. */
export const MAX_CODEGEN_NODES = 600;

/**
 * One shared node budget for every walk below. Without it a huge selection would be cut off
 * silently (the old per-parent `slice(0, 24)`) and markup, CSS and class names would disagree
 * about which nodes exist. `keep` is pre-order, so the emitter drops the deepest leftovers first.
 */
export function planNodeBudget(root: InspectLayer, max = MAX_CODEGEN_NODES): { keep: Set<string>; total: number; dropped: number } {
  const keep = new Set<string>();
  let total = 0;
  const walk = (layer: InspectLayer, path: string) => {
    total++;
    if (keep.size < max) keep.add(path);
    layer.children?.forEach((c, i) => walk(c, `${path}/${i}`));
  };
  walk(root, '0');
  return { keep, total, dropped: total - keep.size };
}

/** The comment every target carries when the budget actually cut layers, so gaps are never silent. */
function truncationNote(dropped: number, total: number): string {
  if (dropped <= 0) return '';
  return `/* Note: this selection has ${total} layers; ${dropped} were left out to stay under the ${MAX_CODEGEN_NODES}-layer limit. Select a smaller frame for complete code. */\n`;
}

/** Children of `layer` that survived the shared budget, in canvas order. */
function keptChildren(layer: InspectLayer, path: string, keep?: Set<string>): InspectLayer[] {
  const kids = layer.children || [];
  if (!keep) return kids;
  return kids.filter((_, i) => keep.has(`${path}/${i}`));
}

/**
 * Walks the subtree once (same pre-order + child cap as every emitter below) and assigns each
 * node a collision-free class name. Sharing one pass guarantees the markup and the stylesheet
 * always agree — duplicated sibling names used to produce `.container-2` rules with no element.
 */
function assignClassNames(root: InspectLayer, keep?: Set<string>): Map<string, string> {
  const classes = new Map<string, string>();
  const seen = new Set<string>();
  // BEM-style block prefix: a generated screen is dropped into an app that may already own a
  // global `.sidebar` or `.card`, and an unscoped rule would style both.
  const block = toKebab(root.componentName || root.name);
  const walk = (layer: InspectLayer, path: string, isRoot: boolean) => {
    const base = toKebab(layer.name);
    const prefixed = isRoot || !base ? base : `${block}__${base}`;
    let cls = prefixed;
    let n = 2;
    while (seen.has(cls)) cls = `${prefixed}-${n++}`;
    seen.add(cls);
    classes.set(path, cls);
    keptChildren(layer, path, keep).forEach((c, i) => walk(c, `${path}/${i}`, false));
  };
  walk(root, '0', true);
  return classes;
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Svelte and Vue compile templates as expression languages: a bare `{` inside markup text becomes a
 * mustache and the whole file fails to build. Design copy legitimately contains braces (e.g.
 * "{ }" placeholders, JSON snippets), so HTML-family emitters escape them as character references.
 */
function escapeMarkupText(str: string, templateSafe: boolean): string {
  const base = escapeHtml(str);
  return templateSafe ? base.replace(/\{/g, '&#123;').replace(/\}/g, '&#125;') : base;
}

const MAX_INLINE_SVG_CHARS = 20000;

const JSX_SVG_ATTRS: Record<string, string> = {
  'stroke-width': 'strokeWidth',
  'stroke-linecap': 'strokeLinecap',
  'stroke-linejoin': 'strokeLinejoin',
  'stroke-dasharray': 'strokeDasharray',
  'stroke-dashoffset': 'strokeDashoffset',
  'stroke-miterlimit': 'strokeMiterlimit',
  'stroke-opacity': 'strokeOpacity',
  'fill-opacity': 'fillOpacity',
  'fill-rule': 'fillRule',
  'clip-rule': 'clipRule',
  'clip-path': 'clipPath',
  'color-interpolation-filters': 'colorInterpolationFilters',
  'flood-color': 'floodColor',
  'flood-opacity': 'floodOpacity',
  'stop-color': 'stopColor',
  'stop-opacity': 'stopOpacity',
  'font-family': 'fontFamily',
  'font-size': 'fontSize',
  'font-weight': 'fontWeight',
  'letter-spacing': 'letterSpacing',
  'text-anchor': 'textAnchor',
  'dominant-baseline': 'dominantBaseline',
  'paint-order': 'paintOrder',
  'shape-rendering': 'shapeRendering',
  'vector-effect': 'vectorEffect',
  'preserveaspectratio': 'preserveAspectRatio',
  'viewbox': 'viewBox',
  class: 'className'
};

/**
 * Turns a layer's exported SVG into inline markup for the copied component. Figma hands the icon
 * over as a vector layer, so emitting an empty <div> with a comment throws the artwork away —
 * the component renders as a blank box. Sizing is normalised to 100% so the CSS box drives it.
 */
function inlineSvgMarkup(svg: string | undefined, jsx: boolean): string | null {
  // Tidied first, and the size gate measured after: the same markup an icon file gets is the markup a component
  // inlines, so a generated screen does not carry 10-decimal path data that the exported SVG already dropped.
  const clean = svg ? tidySvgMarkup(sanitizeSvg(svg) || '') : '';
  if (!clean || clean.length > MAX_INLINE_SVG_CHARS) return null;
  const tagMatch = clean.match(/<svg\b[^>]*>/i);
  if (!tagMatch) return null;
  const attrs = tagMatch[0]
    .replace(/^<svg\s*/i, ' ')
    .replace(/\/?>\s*$/, ' ')
    // Figma's own ids/classes/styles and fixed pixel sizes must not leak into a reusable
    // component: the CSS box plus viewBox/preserveAspectRatio drive the painted size.
    .replace(/\s(id|class|style|width|height|xmlns(?::[a-z]+)?)\s*=\s*("[^"]*"|'[^']*')/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const opening = `<svg${attrs ? ` ${attrs}` : ''} width="100%" height="100%" focusable="false">`;
  let body = clean.replace(/<svg\b[^>]*>/i, opening);
  if (jsx) {
    body = body.replace(/\s([a-zA-Z][a-zA-Z0-9:._-]*)\s*=/g, (full, attr: string) => {
      const mapped = JSX_SVG_ATTRS[attr.toLowerCase()];
      return mapped ? ` ${mapped}=` : full;
    });
  }
  return body;
}

/** A freeform frame anchors its absolutely-positioned children — same rule Figma Dev Mode follows. */
export function hasAbsoluteChildren(layer: InspectLayer): boolean {
  return !layer.autoLayout && (layer.children || []).some(c => c.visible !== false);
}

/** border-box only matters when the box paints padding or a border on top of its fixed size. */
function needsBorderBox(layer: InspectLayer, al: AutoLayoutSpec | null | undefined = layer.autoLayout): boolean {
  return Boolean(
    (al && (al.paddingTop || al.paddingRight || al.paddingBottom || al.paddingLeft)) ||
      layer.strokes?.[0] ||
      layer.imageUrl
  );
}

/**
 * Inlineable image/pattern fill (kept small so the code panel never drowns in base64). Which URL is usable is
 * `lib/imageFill.ts`'s answer — the same one the canvas gives, so a layer cannot paint in the design view and
 * ship an empty box in the code, or the other way round.
 */
function imageLayerUrl(layer: InspectLayer, limit = 40000): string | null {
  return usableImageUrl(layer.imageUrl, limit);
}

/**
 * Scoped UA reset for a copied component — Figma has no default margins and every box is
 * border-box, so without this a pasted component arrives with 8px heading gaps and oversized
 * padded containers. `:where()` keeps it at zero specificity so the developer can still override.
 */
export function scopedComponentReset(rootClass: string): string {
  const s = `.${rootClass}`;
  return [
    '/* Scoped reset — Figma has no default UA margins and paints border-box */',
    `${s}, ${s} > * { box-sizing: border-box; }`,
    `${s} :where(h1, h2, h3, h4, h5, h6, p, ul, ol, li, figure) { margin: 0; padding: 0; }`,
    `${s} :where(img, svg) { display: block; }`
  ].join('\n');
}

/**
 * Wraps a literal value in its design-token reference when the layer carries one, keeping the
 * design's own colour as the fallback: `var(--color-surface, #FFFFFF)`. A consumer that defines
 * the token (their theme, our `tokens/tokens.css`) re-skins the component; one that does not still
 * renders the exact artwork. Plain literals would throw the theme away for good.
 */
function withToken(value: string, token?: string): string {
  if (!token) return value;
  const name = token.startsWith('--') ? token : `--${token}`;
  return `var(${name}, ${value})`;
}

function primaryFillCss(layer: InspectLayer, useTokens = false): string | null {
  const f = layer.fills?.[0];
  if (!f) return null;
  if (f.type === 'LINEAR_GRADIENT' && f.gradient) return f.gradient;
  if (f.type === 'SOLID' && f.color) {
    const c = canonicalColor(f.color);
    if (c && f.opacity !== undefined && f.opacity < 0.99) {
      // The layer's opacity and the colour's own alpha multiply. Before this, only a 6-digit hex could
      // carry a fill opacity — `#FFF`, `#0D99FF80` and `rgba(…)` quietly arrived opaque.
      const a = Math.round(Math.min(1, c.a * f.opacity) * 100) / 100;
      return withToken(`rgba(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)}, ${a})`, useTokens ? f.token : undefined);
    }
    // Something we cannot read is passed through: browsers accept far more colour syntax than we do.
    return withToken(c ? c.hex : f.color, useTokens ? f.token : undefined);
  }
  return null;
}

/**
 * One shadow per effect, in `box-shadow` order, with the colour rendered by the caller — CSS keeps the
 * author's own `rgba(…)` because it reads better in a stylesheet, while Tailwind needs the hex form
 * (`#0d99ff66`) since a space would end the class. Both come from here so the two targets cannot drift.
 */
function shadowParts(layer: InspectLayer, colorOf: (raw: string) => string): string[] {
  return (layer.effects || [])
    .filter(e => e.type === 'DROP_SHADOW' || e.type === 'INNER_SHADOW')
    .map(s =>
      [
        s.type === 'INNER_SHADOW' ? 'inset' : '',
        `${s.x || 0}px`,
        `${s.y || 0}px`,
        `${s.blur || 0}px`,
        `${s.spread || 0}px`,
        colorOf(s.color || 'rgba(0, 0, 0, 0.18)')
      ]
        .filter(Boolean)
        .join(' ')
    );
}

function shadowCss(layer: InspectLayer): string | null {
  const parts = shadowParts(layer, raw => raw);
  return parts.length ? parts.join(', ') : null;
}

/**
 * `shadow-md` was the whole story for every drop shadow, so a lifted card and a 1px hairline came out
 * identical and inner shadows were not mentioned at all. The utility carries the real geometry instead
 * — the same values the CSS target writes, with the spaces Tailwind asks for.
 */
function twShadowClasses(layer: InspectLayer): string[] {
  const parts = shadowParts(layer, raw => canonicalColor(raw)?.hex || twArbitrary(raw));
  if (!parts.length) return [];
  return [`shadow-[${parts.map(p => p.replace(/\s+/g, '_')).join(',')}]`];
}

/**
 * Padding for a box. A container that goes edge to edge also loses its horizontal air first on a
 * phone, so in fluid mode its inline padding gets a `clamp()` floor while the vertical rhythm — a
 * design decision that survives any width — stays exactly as drawn.
 */
function pushPadding(
  props: Array<[string, string]>,
  pad: [number, number, number, number],
  unit: UnitMode,
  fluid: boolean,
  token?: string
): void {
  const [pt, pr, pb, pl] = pad.map(v => v || 0) as [number, number, number, number];
  if (!pt && !pr && !pb && !pl) return;
  if (fluid && (pr > 16 || pl > 16)) {
    if (pt) props.push(['padding-top', formatUnit(pt, unit)]);
    if (pb) props.push(['padding-bottom', formatUnit(pb, unit)]);
    if (pl === pr) props.push(['padding-inline', fluidPaddingX(pl, unit)]);
    else {
      if (pl) props.push(['padding-left', fluidPaddingX(pl, unit)]);
      if (pr) props.push(['padding-right', fluidPaddingX(pr, unit)]);
    }
    return;
  }
  // One token for four sides only means something when the four sides are one value; a 16/24/16/24 box bound to
  // a single variable still gets the literal, because the variable is not the whole answer.
  if (pt === pr && pr === pb && pb === pl) props.push(['padding', withToken(formatUnit(pt, unit), token)]);
  else if (pt === pb && pl === pr) props.push(['padding', `${formatUnit(pt, unit)} ${formatUnit(pr, unit)}`]);
  else props.push(['padding', `${formatUnit(pt, unit)} ${formatUnit(pr, unit)} ${formatUnit(pb, unit)} ${formatUnit(pl, unit)}`]);
}

export function layerToCssMap(
  layer: InspectLayer,
  unit: UnitMode,
  opts?: {
    parent?: InspectLayer | null;
    skipBoxSizing?: boolean;
    uaReset?: boolean;
    tag?: string;
    /** Fluid output: intrinsic sizes instead of the artboard's fixed px (see lib/responsive.ts). */
    responsive?: boolean;
    isRoot?: boolean;
  }
): Array<[string, string]> {
  const parent = opts?.parent ?? null;
  const responsive = Boolean(opts?.responsive);
  const isRoot = Boolean(opts?.isRoot);
  const props: Array<[string, string]> = [];
  const tag = opts?.tag ?? semanticTag(layer);
  // Component-scoped styles must fix the UA defaults themselves: a pasted <h2>/<p> arrives with
  // browser margins and a <button> with padding, a grey gradient and a border Figma never had.
  // The multi-node HTML target skips these because it ships one scoped reset instead.
  if (opts?.uaReset === false) {
    /* reset handled by the scoped stylesheet */
  } else if (tag === 'button') {
    props.push(
      ['margin', '0'],
      ['padding', '0'],
      ['border', '0'],
      ['background', 'none'],
      ['font', 'inherit'],
      ['cursor', 'pointer']
    );
  } else if (layer.type === 'TEXT' && /^h[1-6]$|^p$/.test(tag)) {
    props.push(['margin', '0']);
  }
  const al = derivedAutoLayout(layer, responsive);
  const parentAl = parent ? derivedAutoLayout(parent, responsive) : null;
  const edgeToEdge = isRoot || fillsParentWidth(layer, parent);
  if (needsBorderBox(layer, al) && !opts?.skipBoxSizing) props.push(['box-sizing', 'border-box']);
  if (al) {
    props.push(['display', 'flex']);
    props.push(['flex-direction', al.direction === 'HORIZONTAL' ? 'row' : 'column']);
    if (al.alignItems && al.alignItems !== 'STRETCH') {
      const map = { START: 'flex-start', CENTER: 'center', END: 'flex-end', STRETCH: 'stretch' };
      props.push(['align-items', map[al.alignItems]]);
    }
    if (al.justifyContent && al.justifyContent !== 'START') {
      const map = { START: 'flex-start', CENTER: 'center', END: 'flex-end', SPACE_BETWEEN: 'space-between' };
      props.push(['justify-content', map[al.justifyContent]]);
    }
    if (al.gap > 0) props.push(['gap', withToken(formatUnit(al.gap, unit), al.gapToken)]);
    // Figma lets a wrapped stack hold a different space between rows than between columns. Printing one number
    // for both is what `gap` does, so the rows come out tight — this only fires when the file really said two.
    if (al.wrap && al.rowGap && al.rowGap !== al.gap) props.push(['row-gap', formatUnit(al.rowGap, unit)]);
    // `wrap` is the designer's own instruction and always ships; fluid mode adds the rows that a
    // narrow screen has to wrap even though nobody ticked the box.
    if (al.wrap || (responsive && isWrapRow(layer))) props.push(['flex-wrap', 'wrap']);
    pushPadding(props, [al.paddingTop, al.paddingRight, al.paddingBottom, al.paddingLeft], unit, responsive && edgeToEdge, al.paddingToken);
  }

  if (responsive) {
    props.push(...fluidBox(layer, parent, unit, isRoot).props);
  } else {
    props.push(['width', formatUnit(layer.width, unit)]);
    if (layer.type !== 'TEXT') props.push(['height', formatUnit(layer.height, unit)]);
  }

  // Freeform frames keep their Figma geometry: a child of a frame without auto-layout has to be
  // positioned absolutely or the whole exported page collapses into a vertical stack. Responsive
  // output is the exception it earns — a frame whose children merely stack gets a real flow layout.
  if (parent && !parentAl) {
    props.push(['position', 'absolute']);
    const dx = Math.round((layer.x - parent.x) * 100) / 100;
    const dy = Math.round((layer.y - parent.y) * 100) / 100;
    if (dx !== 0) props.push(['left', formatUnit(dx, unit)]);
    if (dy !== 0) props.push(['top', formatUnit(dy, unit)]);
  } else {
    // A box that can be given room must not be told to refuse to shrink; only art and controls
    // (icons, chips, buttons) keep `flex-shrink: 0`, and only when it is not growing anyway.
    const grows = responsive && parentAl?.direction === 'HORIZONTAL' && layer.width > FIXED_BOX_PX;
    if (parentAl && !grows) props.push(['flex-shrink', '0']);
    if (hasAbsoluteChildren(layer) && !al) props.push(['position', 'relative']);
  }

  const fill = primaryFillCss(layer, true);
  if (fill) {
    if (layer.type === 'TEXT') props.push(['color', fill]);
    else if (fill.startsWith('linear-gradient')) props.push(['background', fill]);
    else props.push(['background-color', fill]);
  }
  const layerImageUrl = imageLayerUrl(layer);
  if (layerImageUrl && layer.type !== 'TEXT') {
    props.push(['background-image', `url("${layerImageUrl}")`]);
    // `cover` used to be the answer for every image, which silently turned a Figma `FIT` into a crop.
    const sizing = imageSizing(imageFillOf(layer)?.scaleMode);
    props.push(['background-size', sizing.size]);
    if (sizing.repeat !== 'no-repeat') props.push(['background-repeat', sizing.repeat]);
    props.push(['background-position', 'center']);
  }

  if (layer.strokes?.[0] && !layer.svg) {
    // A vector layer's strokes live inside its exported SVG — painting a CSS box border around it
    // draws a rectangle hugging the icon (the Design pane never shows that).
    const s = layer.strokes[0];
    const style = strokeBorderStyle(s);
    const color = withToken(s.color, s.token);
    const sides = strokeSideWidths(s);
    if (strokeIsOutside(s)) {
      // Figma draws it beyond the box; a CSS border would eat into the content of a fixed-size frame.
      props.push(['outline', `${formatUnit(strokeWidth(s), unit)} ${style} ${color}`]);
      props.push(['outline-offset', '0px']);
    } else if (sides) {
      props.push(['border-style', style]);
      props.push(['border-color', color]);
      props.push(['border-width', sides.map(w => formatUnit(w, unit)).join(' ')]);
    } else {
      props.push(['border', `${formatUnit(strokeWidth(s), unit)} ${style} ${color}`]);
    }
  }

  if (layer.type === 'ELLIPSE' && layer.radius === undefined) {
    props.push(['border-radius', '50%']);
  } else if (layer.radius !== undefined && layer.radius !== 0) {
    props.push(['border-radius', withToken(formatRadius(layer.radius, unit), layer.radiusToken)]);
  }

  if (layer.opacity !== undefined && layer.opacity < 0.99) {
    props.push(['opacity', String(Math.round(layer.opacity * 100) / 100)]);
  }

  const sh = shadowCss(layer);
  if (sh) props.push(['box-shadow', sh]);

  // Effects the Design pane paints must survive into the copied code, or the two never match.
  const layerBlur = (layer.effects || []).find(e => e.type === 'LAYER_BLUR');
  if (layerBlur && layerBlur.blur > 0) props.push(['filter', `blur(${formatUnit(layerBlur.blur, unit)})`]);
  const bgBlur = (layer.effects || []).find(e => e.type === 'BACKGROUND_BLUR');
  if (bgBlur && bgBlur.blur > 0) props.push(['backdrop-filter', `blur(${formatUnit(bgBlur.blur, unit)})`]);
  if (layer.rotation && Math.abs(layer.rotation) > 0.01) {
    props.push(['transform', `rotate(${Math.round(layer.rotation * 10) / 10}deg)`]);
  }

  if (layer.typography) {
    const t = layer.typography;
    const ratio = responsive ? fluidLineHeight(t.lineHeight, t.fontSize) : null;
    // The stack resolves what Figma called the face into what can actually be fetched: a design
    // that says "Manrope SemiBold" must still match the `Manrope` family the <link> loads.
    props.push(['font-family', fontFamilyStack(t)]);
    // The design size is the ceiling of a clamp(), and line-height a unitless ratio: px leading
    // would hold the text box open while the type shrinks, which is the classic "responsive" bug.
    props.push(['font-size', responsive ? fluidFontSize(t.fontSize, unit) : formatUnit(t.fontSize, unit)]);
    props.push(['font-weight', String(t.fontWeight)]);
    if (t.italic) props.push(['font-style', 'italic']);
    props.push(['line-height', ratio || formatUnit(t.lineHeight, unit)]);
    if (t.letterSpacing) props.push(['letter-spacing', formatUnit(t.letterSpacing, unit)]);
    const decoration = decorationValue(t.decoration);
    if (decoration) props.push(['text-decoration', decoration]);
    if (t.textTransform && t.textTransform !== 'NONE') {
      props.push(['text-transform', t.textTransform.toLowerCase()]);
    }
    if (t.textAlign && t.textAlign !== 'LEFT') props.push(['text-align', t.textAlign.toLowerCase()]);
  }

  // Figma stores manual line breaks as real "\n" characters. HTML collapses them into a single
  // space, so a multi-paragraph block would export as one long run-on line without this.
  if (layer.type === 'TEXT' && (layer.text || '').includes('\n')) {
    props.push(['white-space', 'pre-wrap']);
  }
  // A TEXT node with only an image/pattern fill still needs a readable ink colour.
  if (layer.type === 'TEXT' && !primaryFillCss(layer)) {
    props.push(['color', '#111827']);
  }

  if (layer.clipsContent) props.push(['overflow', 'hidden']);
  return props;
}

function pxToTwSpacing(px: number): string {
  const map: Record<number, string> = {
    0: '0', 1: 'px', 2: '0.5', 4: '1', 6: '1.5', 8: '2', 10: '2.5', 12: '3',
    14: '3.5', 16: '4', 20: '5', 24: '6', 28: '7', 32: '8', 36: '9',
    40: '10', 44: '11', 48: '12', 56: '14', 64: '16', 80: '20', 96: '24'
  };
  return map[Math.round(px)] ?? `[${Math.round(px)}px]`;
}

/** `--color-surface` / `color-surface` both normalise to the CSS custom property name. */
function normToken(token: string): string {
  return token.startsWith('--') ? token : `--${token}`;
}

/**
 * A utility that reads the app's design token and falls back to the design's own value, so a
 * generated class is theme-aware in a tokenised project and still exact in an empty one.
 * `text-`/`border-` need the explicit `color:` hint or Tailwind cannot tell them from a size/width.
 */
function twVarUtility(token: string, fallback: string, prefix: 'bg' | 'text' | 'border'): string {
  // A space ends a class attribute, so a functional fallback (`var(--x,rgba(0, 0, 0, .5))`) has to be
  // canonicalised or escaped before it can live inside an arbitrary value.
  const v = `var(${normToken(token)},${canonicalColor(fallback)?.tw || twArbitrary(fallback)})`;
  return prefix === 'bg' ? `bg-[${v}]` : `${prefix}-[color:${v}]`;
}


const alphaByte = (a: number) => Math.round(Math.max(0, Math.min(1, a)) * 255).toString(16).padStart(2, '0');

/**
 * The colour utility for one fill. An opaque colour is written the way the design spelled it; anything
 * else is canonicalised, because a Tailwind arbitrary value cannot contain a space —
 * `bg-[rgba(0, 0, 0, 0.5)]` splits into four classes inside the `class` attribute and generates no rule
 * at all, so the colour vanishes from the Tailwind output while the CSS target still paints it. A colour
 * that keeps its own alpha writes it as `#rrggbbaa` rather than as a `/NN` modifier on top of an
 * 8-digit hex, which would multiply the two. `white`/`black` stay as the named utilities, and something
 * the parser cannot read keeps its text with underscores for spaces — the escape `layerToTailwind`
 * already applies to gradient values, and Tailwind turns them back into spaces.
 */
function twColorToken(color: string, prefix: 'bg' | 'text' | 'border', opacity?: number): string {
  const norm = String(color ?? '').trim().toUpperCase();
  const c = canonicalColor(color);
  const layerAlpha = opacity === undefined ? 1 : Math.max(0, Math.min(1, opacity));
  const a = c ? Math.round(Math.min(1, c.a * layerAlpha) * 100) / 100 : layerAlpha;
  const op = a < 0.99 ? `/${Math.round(a * 100)}` : '';
  if (norm === '#FFFFFF' || norm === '#FFF') return `${prefix}-white${op}`;
  if (norm === '#000000' || norm === '#000') return `${prefix}-black${op}`;
  if (c) {
    // `#rrggbbaa` for a translucent colour (no modifier, or the alpha is counted twice), plain hex
    // plus `/NN` when only the layer is faded — the modifier is what a tokenised project expects.
    if (op) return c.hex.length === 9 ? `${prefix}-[${c.hex.slice(0, 7)}${alphaByte(a)}]` : `${prefix}-[${c.hex}]${op}`;
    return `${prefix}-[${c.hex}]`;
  }
  return `${prefix}-[${twArbitrary(String(color ?? '').trim())}]${op}`;
}

function twFontSize(px: number): string {
  const map: Record<number, string> = {
    12: 'text-xs', 14: 'text-sm', 16: 'text-base', 18: 'text-lg',
    20: 'text-xl', 24: 'text-2xl', 30: 'text-3xl', 36: 'text-4xl', 48: 'text-5xl'
  };
  return map[Math.round(px)] ?? `text-[${Math.round(px)}px]`;
}

function twLineHeight(px: number): string {
  const map: Record<number, string> = {
    12: 'leading-3', 16: 'leading-4', 20: 'leading-5', 24: 'leading-6',
    28: 'leading-7', 32: 'leading-8', 36: 'leading-9', 40: 'leading-10'
  };
  return map[Math.round(px)] ?? `leading-[${Math.round(px)}px]`;
}

function twRadius(r: number): string {
  if (r >= 999) return 'rounded-full';
  const map: Record<number, string> = {
    2: 'rounded-sm', 4: 'rounded', 6: 'rounded-md', 8: 'rounded-lg',
    12: 'rounded-xl', 16: 'rounded-2xl', 24: 'rounded-3xl'
  };
  return map[Math.round(r)] ?? `rounded-[${Math.round(r)}px]`;
}

/**
 * Tailwind mirror of {@link layerToCssMap}. `responsive` swaps the arbitrary fixed sizes for
 * intrinsic utilities (`w-full`, `max-w-[…]`, `flex-[1_1_240px]`, `text-[clamp(…)]`) so the class
 * list and the stylesheet describe the same fluid box.
 */
export function layerToTailwind(
  layer: InspectLayer,
  opts?: { parent?: InspectLayer | null; responsive?: boolean; isRoot?: boolean }
): string {
  const parent = opts?.parent ?? null;
  const responsive = Boolean(opts?.responsive);
  const isRoot = Boolean(opts?.isRoot);
  const cls: string[] = [];
  const al = derivedAutoLayout(layer, responsive);
  const parentAl = parent ? derivedAutoLayout(parent, responsive) : null;
  if (al) {
    cls.push('flex', al.direction === 'HORIZONTAL' ? 'flex-row' : 'flex-col');
    if (al.wrap || (responsive && isWrapRow(layer))) cls.push('flex-wrap');
    if (al.alignItems === 'CENTER') cls.push('items-center');
    else if (al.alignItems === 'END') cls.push('items-end');
    else if (al.alignItems === 'START') cls.push('items-start');
    else if (al.alignItems === 'STRETCH') cls.push('items-stretch');

    if (al.justifyContent === 'CENTER') cls.push('justify-center');
    else if (al.justifyContent === 'SPACE_BETWEEN') cls.push('justify-between');
    else if (al.justifyContent === 'END') cls.push('justify-end');

    if (al.gap > 0) cls.push(`gap-${pxToTwSpacing(al.gap)}`);
    if (al.wrap && al.rowGap && al.rowGap !== al.gap) cls.push(`gap-y-[${al.rowGap}px]`);
    const { paddingTop: pt, paddingRight: pr, paddingBottom: pb, paddingLeft: pl } = al;
    if (responsive && (pr > 16 || pl > 16) && (isRoot || fillsParentWidth(layer, parent))) {
      if (pt > 0) cls.push(`pt-${pxToTwSpacing(pt)}`);
      if (pb > 0) cls.push(`pb-${pxToTwSpacing(pb)}`);
      cls.push(`px-[${fluidPaddingX(pl === pr ? pl : Math.max(pl, pr), 'px').replace(/\s+/g, '')}]`);
    } else if (pt === pr && pr === pb && pb === pl && pt > 0) cls.push(`p-${pxToTwSpacing(pt)}`);
    else {
      if (pt === pb && pt > 0) cls.push(`py-${pxToTwSpacing(pt)}`);
      else {
        if (pt > 0) cls.push(`pt-${pxToTwSpacing(pt)}`);
        if (pb > 0) cls.push(`pb-${pxToTwSpacing(pb)}`);
      }
      if (pl === pr && pl > 0) cls.push(`px-${pxToTwSpacing(pl)}`);
      else {
        if (pl > 0) cls.push(`pl-${pxToTwSpacing(pl)}`);
        if (pr > 0) cls.push(`pr-${pxToTwSpacing(pr)}`);
      }
    }
  }

  // Only emit explicit width/height when meaningful (skip fixed height on auto-growing text)
  if (responsive) {
    cls.push(...fluidBox(layer, parent, 'px', isRoot).classes);
  } else if (layer.type !== 'TEXT') {
    cls.push(`w-[${Math.round(layer.width)}px]`, `h-[${Math.round(layer.height)}px]`);
  } else {
    // Fixed text width decides where the label wraps/centres — dropping it changes the layout.
    cls.push(`w-[${Math.round(layer.width)}px]`);
  }

  // Freeform frames keep their Figma geometry, exactly like the CSS target does.
  if (parent && !parentAl) {
    cls.push(
      'absolute',
      `left-[${Math.round(layer.x - parent.x)}px]`,
      `top-[${Math.round(layer.y - parent.y)}px]`
    );
  } else {
    const grows = responsive && parentAl?.direction === 'HORIZONTAL' && layer.width > FIXED_BOX_PX;
    if (parentAl && !grows) cls.push('shrink-0');
    if (hasAbsoluteChildren(layer) && !al) cls.push('relative');
  }

  const layerImageUrl = imageLayerUrl(layer, 300);
  if (layerImageUrl && layer.type !== 'TEXT' && /^https:\/\//i.test(layerImageUrl)) {
    cls.push(`bg-[url('${layerImageUrl}')]`, ...tailwindSizing(imageFillOf(layer)?.scaleMode), 'bg-center');
  }

  const fill = layer.fills?.[0];
  if (fill?.type === 'SOLID' && fill.color) {
    const themed =
      fill.token && (fill.opacity === undefined || fill.opacity >= 0.99)
        ? twVarUtility(fill.token, fill.color, layer.type === 'TEXT' ? 'text' : 'bg')
        : null;
    cls.push(themed || twColorToken(fill.color, layer.type === 'TEXT' ? 'text' : 'bg', fill.opacity));
  } else if (fill?.type === 'LINEAR_GRADIENT' && fill.gradient) {
    cls.push(`bg-[${fill.gradient.replace(/\s+/g, '_')}]`);
  }

  if (layer.strokes?.[0] && !layer.svg) {
    // Vector layers export their strokes inside the SVG itself — a CSS border would paint a box around the icon.
    const s = layer.strokes[0];
    const color = s.token ? twVarUtility(s.token, s.color, 'border') : twColorToken(s.color, 'border');
    const sides = strokeSideWidths(s);
    if (strokeIsOutside(s)) {
      cls.push(s.width === 1 ? 'outline' : `outline-[${strokeWidth(s)}px]`, 'outline-solid', color.replace('border-', 'outline-'));
    } else if (sides) {
      // Tailwind has per-side widths but no per-side colour, and that is fine: a 0px side shows no ink.
      cls.push('border-0', color);
      if (sides[0]) cls.push(sides[0] === 1 ? 'border-t' : `border-t-[${sides[0]}px]`);
      if (sides[1]) cls.push(sides[1] === 1 ? 'border-r' : `border-r-[${sides[1]}px]`);
      if (sides[2]) cls.push(sides[2] === 1 ? 'border-b' : `border-b-[${sides[2]}px]`);
      if (sides[3]) cls.push(sides[3] === 1 ? 'border-l' : `border-l-[${sides[3]}px]`);
    } else {
      cls.push(s.width === 1 ? 'border' : `border-[${strokeWidth(s)}px]`);
      cls.push(color);
    }
    if (s.dash) cls.push(strokeIsOutside(s) ? 'outline-dashed' : 'border-dashed');
  }

  if (layer.type === 'ELLIPSE' && layer.radius === undefined) {
    cls.push('rounded-full');
  } else if (typeof layer.radius === 'number' && layer.radius > 0) {
    // No `rounded-[var(--token,12px)]`: Tailwind's rounded namespace rejects a var-with-fallback
    // arbitrary value (verified against the v4 CLI), so the literal radius is what compiles.
    cls.push(twRadius(layer.radius));
  } else if (Array.isArray(layer.radius) && layer.radius.some(v => v > 0)) {
    const [tl, tr, br, bl] = layer.radius;
    if (tl === tr && br === 0 && bl === 0) cls.push(twRadius(tl).replace('rounded', 'rounded-t'));
    else if (bl === br && tl === 0 && tr === 0) cls.push(twRadius(bl).replace('rounded', 'rounded-b'));
    else cls.push(`rounded-[${layer.radius.map(v => `${Math.round(v)}px`).join('_')}]`);
  }

  if (layer.opacity !== undefined && layer.opacity < 0.99) {
    const pct = Math.round(layer.opacity * 100);
    const stdOp = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80, 85, 90, 95];
    cls.push(stdOp.includes(pct) ? `opacity-${pct}` : `opacity-[${Math.round(layer.opacity * 100) / 100}]`);
  }

  if (layer.typography) {
    const t = layer.typography;
    // Tailwind output used to carry no family at all, so a Poppins design pasted into a Tailwind app
    // rendered in the app's default face. First name of the stack, quoted (an unquoted `GT America`
    // is invalid CSS) with spaces as underscores, which is how Tailwind spells them back.
    const fam = fontFamilyStack(t).split(',')[0].trim().replace(/\s+/g, '_');
    if (fam) cls.push(`font-[family-name:${fam}]`);
    if (t.italic) cls.push('italic');
    cls.push(
      ...(responsive
        ? fluidTypeClasses(t.fontSize, t.lineHeight, 'px')
        : [twFontSize(t.fontSize), twLineHeight(t.lineHeight)])
    );
    const wMap: Record<number, string> = {
      100: 'font-thin', 200: 'font-extralight', 300: 'font-light',
      400: 'font-normal', 500: 'font-medium', 600: 'font-semibold',
      700: 'font-bold', 800: 'font-extrabold', 900: 'font-black'
    };
    cls.push(wMap[t.fontWeight] || `font-[${t.fontWeight}]`);
    if (t.letterSpacing) cls.push(`tracking-[${t.letterSpacing}px]`);
    if (t.textAlign === 'CENTER') cls.push('text-center');
    else if (t.textAlign === 'RIGHT') cls.push('text-right');
    cls.push(...decorationUtilities(t.decoration));
    if (t.textTransform === 'UPPERCASE') cls.push('uppercase');
    else if (t.textTransform === 'LOWERCASE') cls.push('lowercase');
    else if (t.textTransform === 'CAPITALIZE') cls.push('capitalize');
  }

  cls.push(...twShadowClasses(layer));
  const twBgBlur = layer.effects?.find(e => e.type === 'BACKGROUND_BLUR');
  if (twBgBlur && twBgBlur.blur > 0) cls.push(`backdrop-blur-[${Math.round(twBgBlur.blur)}px]`);
  const twLayerBlur = layer.effects?.find(e => e.type === 'LAYER_BLUR');
  if (twLayerBlur && twLayerBlur.blur > 0) cls.push(`blur-[${Math.round(twLayerBlur.blur)}px]`);
  if (layer.rotation && Math.abs(layer.rotation) > 0.01) cls.push(`rotate-[${Math.round(layer.rotation * 10) / 10}deg]`);
  // Figma stores manual line breaks as "\n" — Tailwind's default wrapping would collapse them away.
  if (layer.type === 'TEXT' && (layer.text || '').includes('\n')) cls.push('whitespace-pre-wrap');
  if (layer.clipsContent) cls.push('overflow-hidden');

  return cls.join(' ');
}

const TAG_BY_NAME: Array<[RegExp, string]> = [
  [/\b(button|btn|cta)\b/i, 'button'],
  [/\b(header|topbar|appbar)\b/i, 'header'],
  [/\b(nav|navbar|sidebar|tabbar)\b/i, 'nav'],
  [/\b(footer)\b/i, 'footer']
];

/** True when the layer tells the generator what it is: a component name, or a word from `TAG_BY_NAME`. */
export function hasSemanticName(layer: InspectLayer): boolean {
  if (layer.componentName) return true;
  return TAG_BY_NAME.some(([re]) => re.test(layer.name));
}

function semanticTag(layer: InspectLayer): string {
  const n = layer.name.toLowerCase();
  if (layer.type === 'TEXT') {
    const fs = layer.typography?.fontSize || 14;
    if (fs >= 28) return 'h1';
    if (fs >= 20) return 'h2';
    if (fs >= 17) return 'h3';
    if ((layer.text || '').length > 55) return 'p';
    return 'span';
  }
  if (layer.interactive) return 'button';
  for (const [re, tag] of TAG_BY_NAME) if (re.test(n)) return tag;
  return 'div';
}

const NUMERIC_TEXT_RE = /^[+\-−€$£¥₹]?\s?[\d.,\s]+\s?(%|x|k|m|bn)?$/i;

/**
 * Assigns one semantic HTML tag per node the way a hand-written component would: a single page
 * title, `h3` for section headings, `p` for prose, and inline `span`s everywhere else. Promoting
 * every ≥20px text to a heading (the old rule) produced screens with four `<h2>`s and turned KPI
 * numbers into headings, which reads as garbage to a screen reader and to a search crawler.
 */
function assignSemanticTags(root: InspectLayer, rootWidth: number, keep?: Set<string>): Map<string, string> {
  const tags = new Map<string, string>();
  let usedTitle = false;

  const walk = (layer: InspectLayer, path: string, parent: InspectLayer | null) => {
    if (layer.type !== 'TEXT') {
      const tag = semanticTag(layer);
      // A wide top-level frame is the document's main region, like the plugin's root <main>.
      tags.set(path, path === '0' && tag === 'div' && rootWidth >= 900 ? 'main' : tag);
    } else {
      const text = (layer.text || '').trim();
      const words = text.split(/\s+/).filter(Boolean);
      const size = layer.typography?.fontSize || 14;
      // A label inside a <button> or <a> has to stay inline or it breaks the control's layout.
      const hostTag = parent ? semanticTag(parent) : 'div';
      const inlineHost = hostTag === 'button' || hostTag === 'a';
      // The lead text of a block = first direct TEXT child that is also the largest non-numeric one.
      const siblings = (parent?.children || []).filter(
        c => c.type === 'TEXT' && !NUMERIC_TEXT_RE.test((c.text || '').trim())
      );
      const maxSize = siblings.reduce((m, c) => Math.max(m, c.typography?.fontSize || 14), 0);
      const isLead = siblings[0]?.id === layer.id && size === maxSize && size >= 18;

      // A text layer is a block on the canvas, so it gets a block element; only runs inside a
      // control stay inline (and a numeric readout is a value, not copy).
      let tag = 'p';
      if (inlineHost || NUMERIC_TEXT_RE.test(text)) tag = 'span';
      else if (isLead && words.length <= 10 && !usedTitle) {
        usedTitle = true;
        tag = rootWidth >= 900 ? 'h1' : 'h2';
      } else if (size >= 20) tag = 'h3';
      tags.set(path, tag);
    }
    keptChildren(layer, path, keep).forEach((c, i) => walk(c, `${path}/${i}`, layer));
  };

  walk(root, '0', null);
  return tags;
}

interface TreeOpts {
  /** 'jsx' emits React/JSX (self-closing tags allowed); 'html' emits markup a browser/HTML parser must accept. */
  mode: 'jsx' | 'html';
  useTw: boolean;
  unit: UnitMode;
  classes?: Map<string, string>;
  /** One semantic tag per node path, see assignSemanticTags(). */
  tags?: Map<string, string>;
  /** Nodes that survived planNodeBudget(); everything else is dropped from markup and CSS alike. */
  keep?: Set<string>;
  /** Fluid output (see lib/responsive.ts) — only the class list changes, never the markup. */
  responsive?: boolean;
  /** Skip per-rule box-sizing because the stylesheet carries a scoped reset instead. */
  skipBoxSizing?: boolean;
}

function renderTree(
  layer: InspectLayer,
  opts: TreeOpts,
  depth = 0,
  path = '0',
  parent: InspectLayer | null = null
): string {
  const indent = '  '.repeat(depth);
  const html = opts.mode === 'html';
  const tag = opts.tags?.get(path) ?? semanticTag(layer);
  const typeAttr = tag === 'button' ? ' type="button"' : '';
  const clsAttrName = html ? 'class' : 'className';
  const attr = opts.useTw
    ? `${clsAttrName}="${layerToTailwind(layer, { parent, responsive: opts.responsive, isRoot: path === '0' })}"`
    : `${clsAttrName}="${classForNode(opts.classes, path, layer.name)}"`;

  if (layer.type === 'TEXT') {
    return `${indent}<${tag} ${attr}>${escapeMarkupText(layer.text || layer.name, html)}</${tag}>`;
  }

  if (layer.svg) {
    const inline = inlineSvgMarkup(layer.svg, !html);
    const label = `aria-label="${escapeMarkupText(layer.name, html)}"`;
    if (!inline) {
      const note = `SVG icon: ${layer.name} (${Math.round(layer.width)}×${Math.round(layer.height)}) — copy the artwork from the Assets tab`;
      const stub = html ? `<!-- ${note} -->` : `{/* ${note} */}`;
      return `${indent}<${tag} ${attr} role="img" ${label}>\n${indent}  ${stub}\n${indent}</${tag}>`;
    }
    return `${indent}<${tag} ${attr} role="img" ${label}>\n${indent}  ${inline}\n${indent}</${tag}>`;
  }

  const kids = keptChildren(layer, path, opts.keep);
  if (kids.length === 0) {
    // `<div />` is only valid in JSX: HTML5 has no self-closing syntax for non-void elements, so a
    // pasted component would keep the element open and swallow every sibling after it.
    if (html) return `${indent}<${tag}${typeAttr} ${attr}></${tag}>`;
    return `${indent}<${tag}${typeAttr} ${attr} />`;
  }
  const inner = kids
    .map((c, i) => renderTree(c, opts, depth + 1, `${path}/${i}`, layer))
    .join('\n');
  return `${indent}<${tag}${typeAttr} ${attr}>\n${inner}\n${indent}</${tag}>`;
}

/**
 * A generated page has to load the typefaces the design uses, or every `<p>` silently drops to the
 * browser default — the Arial-fallback bug the Live Preview already fixed. Component targets get a
 * comment instead, because an `@import` inside a component stylesheet is a render-blocking request.
 */
/**
 * One <link> per request chunk. `buildGoogleFontsHrefs` splits because css2 drops every family it
 * has no face for — and 400s the whole request if nothing in it is valid — so a page that asks for
 * one licensed family alongside ten hosted ones must not put them on one URL.
 */
function fontLinksFor(layer: InspectLayer): string {
  const hrefs = buildGoogleFontsHrefs(layer, [], true);
  const missing = missingFontFamilies(layer);
  if (!hrefs.length && !missing.length) return '';
  const head =
    `  <link rel="preconnect" href="https://fonts.googleapis.com" />\n` +
    `  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />\n`;
  const links = hrefs.map(href => `  <link href="${href}" rel="stylesheet" />\n`).join('');
  const warn = missing.length
    ? `  <!-- Not on Google Fonts, so nothing is fetched for them — self-host these or the text renders in the fallback face: ${missing.join(', ')} -->\n`
    : '';
  return head + links + warn;
}

/** The font instructions as bare lines, so each target can wrap them in its own comment syntax. */
function fontNoteLines(layer: InspectLayer): string[] {
  const hrefs = buildGoogleFontsHrefs(layer, [], true);
  const missing = missingFontFamilies(layer);
  if (!hrefs.length && !missing.length) return [];
  const parts: string[] = [];
  if (hrefs.length) {
    parts.push(
      `Fonts used below: add ${hrefs.length === 1 ? 'a' : `${hrefs.length}`} <link> tag${
        hrefs.length === 1 ? '' : 's'
      } to your app's root document`
    );
    for (const href of hrefs) parts.push(`  ${href}`);
    parts.push('or @import them in your stylesheet, or self-host the faces — without them the text falls back to the system font.');
  }
  if (missing.length) {
    parts.push(
      `${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not on Google Fonts, so self-host ${
        missing.length === 1 ? 'that face' : 'those faces'
      } rather than substituting one.`
    );
  }
  return parts;
}

function fontNoteFor(layer: InspectLayer): string {
  const lines = fontNoteLines(layer);
  if (!lines.length) return '';
  return `/* ${lines.join('\n')} */\n`;
}

/** Tailwind targets have no stylesheet of their own, so the note rides above the component. */
function fontNoteJs(layer: InspectLayer): string {
  const lines = fontNoteLines(layer);
  if (!lines.length) return '';
  return `${lines.map(l => `// ${l}`).join('\n')}\n`;
}

/**
 * Whether a layer's artwork reaches the component or comes out as a stub comment telling the developer to copy
 * it from the Assets tab. Asked with `jsx = true`, which is what the React and Next targets render with; the
 * HTML path differs only in attribute casing, so the stub decision is the same. Pre-flight reports this instead
 * of letting the developer find a box of comments in the pasted file.
 */
export function hasInlineSvgFor(layer: InspectLayer): boolean {
  return Boolean(inlineSvgMarkup(layer.svg, true));
}

/** Resolves the class name assigned to a node by the shared assignClassNames() pass. */
function classForNode(classes: Map<string, string> | undefined, path: string, name: string): string {
  return classes?.get(path) ?? toKebab(name);
}

function collectCssRules(
  layer: InspectLayer,
  opts: {
    unit: UnitMode;
    classes: Map<string, string>;
    tags?: Map<string, string>;
    keep?: Set<string>;
    skipBoxSizing?: boolean;
    uaReset?: boolean;
    responsive?: boolean;
  },
  out: string[],
  path = '0',
  parent: InspectLayer | null = null
) {
  const cls = classForNode(opts.classes, path, layer.name);

  const props = layerToCssMap(layer, opts.unit, {
    parent,
    skipBoxSizing: opts.skipBoxSizing,
    uaReset: opts.uaReset,
    tag: opts.tags?.get(path),
    responsive: opts.responsive,
    isRoot: path === '0'
  })
    .map(([k, v]) => `  ${k}: ${v};`)
    .join('\n');
  out.push(`.${cls} {\n${props}\n}`);
  keptChildren(layer, path, opts.keep).forEach((c, i) => collectCssRules(c, opts, out, `${path}/${i}`, layer));
}

/** Builds the markup + stylesheet pair for every CSS-class code target in one shared pass. */
function renderMarkupWithCss(
  layer: InspectLayer,
  unit: UnitMode,
  indentDepth: number,
  mode: 'jsx' | 'html',
  scopedReset = false,
  keep?: Set<string>,
  responsive = false
): { markup: string; css: string; rootClass: string } {
  const classes = assignClassNames(layer, keep);
  const tags = assignSemanticTags(layer, layer.width, keep);
  const rootClass = classes.get('0') ?? toKebab(layer.name);
  // Only a plain HTML document gets the global reset: component SFCs scope their styles, so
  // `.root *` selectors never match and Vue/Svelte report them as dead CSS. Those targets fix UA
  // defaults node by node instead.
  const cssRules: string[] = [];
  collectCssRules(
    layer,
    { unit, classes, tags, keep, skipBoxSizing: scopedReset, uaReset: !scopedReset, responsive },
    cssRules
  );
  // Fluid output says in the file what it reflowed and what it deliberately could not.
  const fluidNote = responsive ? `${responsiveNote(countResponsive(layer, keep))}\n` : '';
  return {
    markup: renderTree(layer, { mode, useTw: false, unit, classes, tags, keep, responsive }, indentDepth, '0', null),
    // A standalone page loads its fonts; a component cannot, so its stylesheet says what to add.
    // The note belongs in both branches: html-css takes the scoped reset, and that is the target
    // people copy straight out of the Code panel — without the link list their text silently drops
    // to the system font once it leaves this page.
    css: [fontNoteFor(layer).trim(), scopedReset ? scopedComponentReset(rootClass) : '', `${fluidNote}${cssRules.join('\n\n')}`]
      .filter(Boolean)
      .join('\n\n'),
    rootClass
  };
}

/** JSX (React) tree for the Tailwind / React+CSS targets. */
function jsxTree(
  layer: InspectLayer,
  unit: UnitMode,
  useTw: boolean,
  depth: number,
  keep?: Set<string>,
  responsive = false
): string {
  return renderTree(
    layer,
    { mode: 'jsx', useTw, unit, tags: assignSemanticTags(layer, layer.width, keep), keep, responsive },
    depth
  );
}

function reactCssComponent(compName: string, markup: string): string {
  return `import './${compName}.css';\n\nexport function ${compName}() {\n  return (\n${markup}\n  );\n}`;
}

export interface GeneratedCodeFile {
  name: string;
  code: string;
}

/**
 * The same code as generateCode(), but split into the files a project actually needs.
 * The Code panel can show one readable blob; a downloaded component cannot — a .tsx file with a
 * stylesheet appended to it is a syntax error the moment it is compiled.
 */
/** Options shared by both code entry points. `responsive` is the fluid-output switch. */
export interface CodegenOptions {
  /** Intrinsic sizes, `clamp()` type, wrapping rows — see `web/src/lib/responsive.ts`. */
  responsive?: boolean;
}

export function generateCodeFiles(
  layer: InspectLayer,
  target: CodeTarget,
  unit: UnitMode,
  componentName?: string,
  opts?: CodegenOptions
): GeneratedCodeFile[] {
  const compName = componentName || toPascal(layer.componentName || layer.name);
  const responsive = Boolean(opts?.responsive);
  const budget = planNodeBudget(layer);
  const note = truncationNote(budget.dropped, budget.total);
  if (target === 'next-tailwind-ts') {
    // The path is the target: an App Router page is not a component you name after your own file.
    return [
      {
        name: `app/${routeSlug(String(layer.componentName || layer.name || 'design'))}/page.tsx`,
        code: generateCode(layer, target, unit, opts)
      }
    ];
  }
  if (target === 'react-css') {
    const { markup, css } = renderMarkupWithCss(layer, unit, 2, 'jsx', false, budget.keep, responsive);
    return [
      { name: `${compName}.tsx`, code: `${note}${reactCssComponent(compName, markup)}\n` },
      { name: `${compName}.css`, code: `${css}\n` }
    ];
  }
  if (target === 'react-native') {
    return [{ name: `${compName}.tsx`, code: `${note}${buildReactNative(layer, compName, budget.keep)}` }];
  }
  if (target === 'html-css') {
    const { markup, css } = renderMarkupWithCss(layer, unit, 0, 'html', true, budget.keep, responsive);
    return [
      {
        name: 'index.html',
        // The truncation note goes inside <body>: a comment before <!DOCTYPE> would push older
        // engines into quirks mode and change the very measurements the page is meant to prove.
        code: `<!DOCTYPE html>\n<html lang="en">\n<head>\n  <meta charset="UTF-8" />\n  <meta name="viewport" content="width=device-width, initial-scale=1.0" />\n  <title>${escapeHtml(layer.name)}</title>\n${fontLinksFor(layer)}  <link rel="stylesheet" href="styles.css" />\n</head>\n<body>\n${note ? `<!-- ${note.replace(/\/\* Note: | \*\/[\n]?/g, '').trim()} -->\n` : ''}${markup}\n</body>\n</html>\n`
      },
      { name: 'styles.css', code: `${css}\n` }
    ];
  }
  // generateCode already prefixes the truncation note for these targets.
  return [
    {
      name: `${compName}.${CODE_TARGETS.find(t => t.id === target)?.ext || 'txt'}`,
      code: generateCode(layer, target, unit, opts)
    }
  ];
}

function rnCamel(name: string): string {
  const kebab = toKebab(name);
  const camel = kebab.replace(/-([a-z0-9])/g, (_m, ch: string) => ch.toUpperCase());
  return /^[A-Za-z_$]/.test(camel) ? camel : `s${camel}`;
}

/** Numbers only — React Native has no px units, no padding shorthand and no inline SVG. */
function layerToReactNativeStyle(layer: InspectLayer, parent: InspectLayer | null): Array<[string, string]> {
  const p: Array<[string, string]> = [];
  const num = (v: number) => String(Math.round(v * 100) / 100);
  const al = layer.autoLayout;
  if (al) {
    p.push(['flexDirection', al.direction === 'HORIZONTAL' ? "'row'" : "'column'"]);
    if (al.gap) p.push(['gap', num(al.gap)]);
    if (al.wrap && al.rowGap && al.rowGap !== al.gap) p.push(['rowGap', num(al.rowGap)]);
    if (al.paddingTop || al.paddingBottom) p.push(['paddingVertical', num(al.paddingTop || al.paddingBottom)]);
    if (al.paddingLeft || al.paddingRight) p.push(['paddingHorizontal', num(al.paddingLeft || al.paddingRight)]);
    const ai: Record<string, string> = { START: "'flex-start'", CENTER: "'center'", END: "'flex-end'", STRETCH: "'stretch'" };
    if (al.alignItems && al.alignItems !== 'STRETCH') p.push(['alignItems', ai[al.alignItems]]);
    const jc: Record<string, string> = { START: "'flex-start'", CENTER: "'center'", END: "'flex-end'", SPACE_BETWEEN: "'space-between'" };
    if (al.justifyContent && al.justifyContent !== 'START') p.push(['justifyContent', jc[al.justifyContent]]);
    if (al.wrap) p.push(['flexWrap', "'wrap'"]);
  }
  p.push(['width', num(layer.width)], ['height', num(layer.height)]);
  if (parent && !parent.autoLayout) {
    p.push(['position', "'absolute'"]);
    const dx = Math.round((layer.x - parent.x) * 100) / 100;
    const dy = Math.round((layer.y - parent.y) * 100) / 100;
    if (dx) p.push(['left', num(dx)]);
    if (dy) p.push(['top', num(dy)]);
  } else {
    if (parent) p.push(['flexShrink', '0']);
    if (hasAbsoluteChildren(layer)) p.push(['position', "'relative'"]);
  }
  const fill = primaryFillCss(layer);
  if (fill && !fill.startsWith('linear-gradient')) {
    p.push([layer.type === 'TEXT' ? 'color' : 'backgroundColor', `'${fill}'`]);
  }
  const stroke = layer.strokes?.[0];
  if (!layer.svg && stroke) {
    const sides = strokeSideWidths(stroke);
    if (strokeIsOutside(stroke)) {
      p.push(['outlineStyle', `'${strokeBorderStyle(stroke)}'`]);
      p.push(['outlineWidth', num(strokeWidth(stroke))]);
      if (stroke.color) p.push(['outlineColor', `'${canonicalColor(stroke.color)?.hex || stroke.color}'`]);
    } else {
      p.push(['borderStyle', `'${strokeBorderStyle(stroke)}'`]);
      if (sides) {
        p.push(['borderTopWidth', num(sides[0])]);
        p.push(['borderRightWidth', num(sides[1])]);
        p.push(['borderBottomWidth', num(sides[2])]);
        p.push(['borderLeftWidth', num(sides[3])]);
      } else {
        p.push(['borderWidth', num(strokeWidth(stroke))]);
      }
      if (stroke.color) p.push(['borderColor', `'${canonicalColor(stroke.color)?.hex || stroke.color}'`]);
    }
  }
  if (layer.type === 'ELLIPSE' && layer.radius === undefined) {
    p.push(['borderRadius', num(Math.min(layer.width, layer.height) / 2)]);
  } else if (typeof layer.radius === 'number' && layer.radius > 0) {
    p.push(['borderRadius', num(layer.radius)]);
  }
  if (layer.clipsContent) p.push(['overflow', "'hidden'"]);
  if (layer.opacity !== undefined && layer.opacity < 0.99) p.push(['opacity', num(layer.opacity)]);
  if (layer.rotation && Math.abs(layer.rotation) > 0.01) {
    p.push(['transform', `[{ rotate: '${Math.round(layer.rotation * 10) / 10}deg' }]`]);
  }
  const t = layer.typography;
  if (t) {
    p.push(['fontSize', num(t.fontSize)], ['fontWeight', `'${t.fontWeight}'`]);
    if (t.lineHeight) p.push(['lineHeight', num(t.lineHeight)]);
    if (t.letterSpacing) p.push(['letterSpacing', num(t.letterSpacing)]);
    if (t.textAlign && t.textAlign !== 'LEFT') p.push(['textAlign', `'${t.textAlign.toLowerCase()}'`]);
    const rnDeco = decorationValue(t.decoration);
    if (rnDeco) p.push(['textDecorationLine', `'${rnDeco}'`]);
    if (t.textTransform && t.textTransform !== 'NONE') p.push(['textTransform', `'${t.textTransform.toLowerCase()}'`]);
  }
  return p;
}

/** One StyleSheet key per node, assigned by the same shared walk the JSX uses. */
function assignReactNativeKeys(root: InspectLayer, keep?: Set<string>): Map<string, string> {
  const keys = new Map<string, string>();
  const seen = new Set<string>();
  const walk = (layer: InspectLayer, path: string) => {
    const base = rnCamel(layer.componentName || layer.name);
    let key = base;
    let n = 2;
    while (seen.has(key)) key = `${base}${n++}`;
    seen.add(key);
    keys.set(path, key);
    keptChildren(layer, path, keep).forEach((c, i) => walk(c, `${path}/${i}`));
  };
  walk(root, '0');
  return keys;
}

function renderReactNativeTree(
  layer: InspectLayer,
  keys: Map<string, string>,
  depth: number,
  path = '0',
  opts: { keep?: Set<string> } = {}
): string {
  const indent = '  '.repeat(depth);
  const styleAttr = ` style={styles.${keys.get(path)}}`;
  if (layer.type === 'TEXT') {
    return `${indent}<Text${styleAttr}>${escapeHtml(layer.text || layer.name)}</Text>`;
  }
  if (layer.svg) {
    return `${indent}<View${styleAttr}>{/* SVG icon: ${layer.name} — export it from the Assets tab to assets/icons/, then render it with react-native-svg */}</View>`;
  }
  const kids = keptChildren(layer, path, opts.keep);
  if (kids.length === 0) return `${indent}<View${styleAttr} />`;
  const inner = kids
    .map((c, i) => renderReactNativeTree(c, keys, depth + 1, `${path}/${i}`, opts))
    .join('\n');
  return `${indent}<View${styleAttr}>\n${inner}\n${indent}</View>`;
}

function collectReactNativeStyles(
  layer: InspectLayer,
  unitless: Map<string, string>,
  out: string[],
  path = '0',
  parent: InspectLayer | null = null,
  opts: { keep?: Set<string> } = {}
) {
  const props = layerToReactNativeStyle(layer, parent)
    .map(([k, v]) => `  ${k}: ${v},`)
    .join('\n');
  out.push(`  ${unitless.get(path)}: {\n${props}\n  },`);
  keptChildren(layer, path, opts.keep).forEach((c, i) => collectReactNativeStyles(c, unitless, out, `${path}/${i}`, layer));
}

function buildReactNative(layer: InspectLayer, compName: string, keep?: Set<string>): string {
  const keys = assignReactNativeKeys(layer, keep);
  const styleDefs: string[] = [];
  collectReactNativeStyles(layer, keys, styleDefs, '0', null, { keep });
  // The tree must walk the same budget the keys and the styles do: without `keep` here, a selection
  // over MAX_CODEGEN_NODES emitted an element for every dropped layer, each one pointing at
  // `styles.undefined` — a file that compiles, renders ~900 unstyled bare Views, and still carries a
  // note claiming those layers were left out.
  return `import { View, Text, StyleSheet } from 'react-native';\n\nexport function ${compName}() {\n  return (\n${renderReactNativeTree(layer, keys, 2, '0', { keep })}\n  );\n}\n\nconst styles = StyleSheet.create({\n${styleDefs.join('\n')}\n});\n`;
}

/**
 * A Kotlin/Dart colour literal is `0xAARRGGBB` and has no way to say "I could not read that", so an
 * unreadable colour returns null and the caller leaves the modifier off. Splicing the raw string in
 * (the old `0xFF` + `color.replace('#','')`) produced `Color(0xFFrgba(0, 0, 0, 0.5))` — not a wrong
 * colour but a syntax error, which is worse: the generated file stops compiling.
 */
function nativeArgb(color: string | undefined): string | null {
  return canonicalColor(color ?? '')?.argbUpper ?? null;
}

function hexToSwiftColor(hex: string): string {
  const c = canonicalColor(hex);
  if (!c) return 'Color.primary';
  const parts = [`red: ${(c.r / 255).toFixed(3)}`, `green: ${(c.g / 255).toFixed(3)}`, `blue: ${(c.b / 255).toFixed(3)}`];
  // SwiftUI builds the colour from channels, so alpha has to be carried by hand — a translucent
  // hex used to paint fully opaque.
  if (c.a < 0.999) parts.push(`opacity: ${Math.round(c.a * 100) / 100}`);
  return `Color(${parts.join(', ')})`;
}

function renderSwiftUI(layer: InspectLayer, depth: number, keep?: Set<string>, path = '0'): string {
  const ind = '  '.repeat(depth);
  if (layer.type === 'TEXT') {
    const t = layer.typography;
    const fill = layer.fills?.[0]?.color;
    const lines = [`${ind}Text("${(layer.text || layer.name).replace(/"/g, '\\"')}")`];
    if (t) lines.push(`${ind}  .font(.system(size: ${t.fontSize}, weight: .${t.fontWeight >= 700 ? 'bold' : t.fontWeight >= 600 ? 'semibold' : t.fontWeight >= 500 ? 'medium' : 'regular'}))`);
    if (fill) lines.push(`${ind}  .foregroundStyle(${hexToSwiftColor(fill)})`);
    return lines.join('\n');
  }
  const stack = layer.autoLayout?.direction === 'HORIZONTAL' ? 'HStack' : 'VStack';
  const gap = layer.autoLayout?.gap ?? 0;
  const kids = keptChildren(layer, path, keep)
    .map((c, i) => renderSwiftUI(c, depth + 1, keep, `${path}/${i}`))
    .join('\n');
  const mods: string[] = [];
  if (layer.autoLayout?.paddingTop) mods.push(`${ind}.padding(.horizontal, ${layer.autoLayout.paddingLeft}).padding(.vertical, ${layer.autoLayout.paddingTop})`);
  if (layer.fills?.[0]?.color) mods.push(`${ind}.background(${hexToSwiftColor(layer.fills[0].color)})`);
  if (typeof layer.radius === 'number' && layer.radius > 0) mods.push(`${ind}.clipShape(RoundedRectangle(cornerRadius: ${layer.radius}))`);
  if (!kids) {
    return [`${ind}RoundedRectangle(cornerRadius: ${typeof layer.radius === 'number' ? layer.radius : 0})`, `${ind}  .frame(width: ${Math.round(layer.width)}, height: ${Math.round(layer.height)})`, ...mods].join('\n');
  }
  return [`${ind}${stack}(spacing: ${gap}) {`, kids, `${ind}}`, ...mods].join('\n');
}

function renderCompose(layer: InspectLayer, depth: number, keep?: Set<string>, path = '0'): string {
  const ind = '  '.repeat(depth);
  if (layer.type === 'TEXT') {
    const t = layer.typography;
    const argb = nativeArgb(layer.fills?.[0]?.color) || 'FF111827';
    return `${ind}Text(text = "${(layer.text || layer.name).replace(/"/g, '\\"')}", fontSize = ${t?.fontSize || 14}.sp, color = Color(0x${argb}))`;
  }
  const comp = layer.autoLayout?.direction === 'HORIZONTAL' ? 'Row' : 'Column';
  const mods: string[] = [`Modifier.size(width = ${Math.round(layer.width)}.dp, height = ${Math.round(layer.height)}.dp)`];
  const composeArgb = nativeArgb(layer.fills?.[0]?.color);
  if (composeArgb) {
    const shape = typeof layer.radius === 'number' && layer.radius > 0 ? `, RoundedCornerShape(${layer.radius}.dp)` : '';
    mods.push(`.background(Color(0x${composeArgb})${shape})`);
  }
  if (layer.autoLayout?.paddingTop) mods.push(`.padding(horizontal = ${layer.autoLayout.paddingLeft}.dp, vertical = ${layer.autoLayout.paddingTop}.dp)`);
  const kids = keptChildren(layer, path, keep)
    .map((c, i) => renderCompose(c, depth + 1, keep, `${path}/${i}`))
    .join('\n');
  if (!kids) return `${ind}Box(modifier = ${mods.join('')})`;
  return `${ind}${comp}(\n${ind}  modifier = ${mods.join('')},\n${ind}  ${comp === 'Row' ? 'horizontalArrangement' : 'verticalArrangement'} = Arrangement.spacedBy(${layer.autoLayout?.gap || 0}.dp)\n${ind}) {\n${kids}\n${ind}}`;
}

function renderFlutter(layer: InspectLayer, depth: number, keep?: Set<string>, path = '0'): string {
  const ind = '  '.repeat(depth);
  if (layer.type === 'TEXT') {
    const t = layer.typography;
    const argb = nativeArgb(layer.fills?.[0]?.color) || 'FF111827';
    return `${ind}Text('${(layer.text || layer.name).replace(/'/g, "\\'")}', style: TextStyle(fontSize: ${t?.fontSize || 14}, fontWeight: FontWeight.w${t?.fontWeight || 400}, color: Color(0x${argb}))),`;
  }
  const flutterArgb = nativeArgb(layer.fills?.[0]?.color);
  const kids = keptChildren(layer, path, keep)
    .map((c, i) => renderFlutter(c, depth + 2, keep, `${path}/${i}`))
    .join('\n');
  const childBlock = kids
    ? `${ind}  child: ${layer.autoLayout?.direction === 'HORIZONTAL' ? 'Row' : 'Column'}(\n${ind}    children: [\n${kids}\n${ind}    ],\n${ind}  ),`
    : '';
  return [
    `${ind}Container(`,
    `${ind}  width: ${Math.round(layer.width)},`,
    `${ind}  height: ${Math.round(layer.height)},`,
    flutterArgb ? `${ind}  decoration: BoxDecoration(color: Color(0x${flutterArgb}), borderRadius: BorderRadius.circular(${typeof layer.radius === 'number' ? layer.radius : 0})),` : '',
    childBlock,
    `${ind}),`
  ].filter(Boolean).join('\n');
}

export function generateCode(
  layer: InspectLayer,
  target: CodeTarget,
  unit: UnitMode,
  opts?: CodegenOptions
): string {
  const compName = toPascal(layer.componentName || layer.name);
  const responsive = Boolean(opts?.responsive);
  const budget = planNodeBudget(layer);
  const keep = budget.keep;
  const note = truncationNote(budget.dropped, budget.total);
  // Tailwind targets have no stylesheet to carry the note, so the comment goes above the component.
  const fluidNote = responsive && JSX_TAILWIND_TARGETS.has(target) ? `${responsiveNote(countResponsive(layer, keep))}\n` : '';

  switch (target) {
    case 'css':
      return `.${toKebab(layer.name)} {\n${layerToCssMap(layer, unit, { responsive, isRoot: true }).map(([k, v]) => `  ${k}: ${v};`).join('\n')}\n}`;

    case 'tailwind':
      return responsive ? layerToTailwind(layer, { responsive, isRoot: true }) : layerToTailwind(layer);

    case 'react-tailwind-ts':
      return `${note}${fluidNote}${fontNoteJs(layer)}export interface ${compName}Props {\n  className?: string;\n}\n\nexport function ${compName}({ className = '' }: ${compName}Props) {\n  return (\n${jsxTree(layer, unit, true, 2, keep, responsive)}\n  );\n}\n`;

    case 'react-tailwind':
      return `${note}${fluidNote}${fontNoteJs(layer)}export function ${compName}() {\n  return (\n${jsxTree(layer, unit, true, 2, keep, responsive)}\n  );\n}\n`;

    case 'next-tailwind-ts': {
      // An App Router route file differs from a component in two ways the target above cannot assume: it needs
      // a *default* export, and `metadata` belongs to the route rather than the markup. Nothing here is
      // interactive — no state, handlers or effects are generated — so this stays a Server Component and must
      // not grow a "use client" directive. The header comment is the one instruction a designer-to-code paste
      // always needs: paste it into app/<route>/page.tsx, and delete `metadata` if it becomes a component.
      const rawTitle = String(layer.componentName || layer.name || compName).replace(/[\r\n]+/g, ' ').trim();
      const title = rawTitle.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      return `${note}${fluidNote}${fontNoteJs(layer)}/** ${compName} — generated by DevReady from "${title}".
 * Route file: drop it in app/${routeSlug(rawTitle)}/page.tsx. Reusing it as a component? Delete \`metadata\`. */

export const metadata = {
  title: "${title}",
};

export default function ${compName}() {
  return (
${jsxTree(layer, unit, true, 2, keep, responsive)}
  );
}
`;
    }

    case 'react-css': {
      const { markup, css } = renderMarkupWithCss(layer, unit, 2, 'jsx', false, keep, responsive);
      return `${note}${reactCssComponent(compName, markup)}\n\n/* ${compName}.css */\n${css}\n`;
    }

    case 'html-css': {
      const { markup, css } = renderMarkupWithCss(layer, unit, 1, 'html', true, keep, responsive);
      return `${note}<!-- ${layer.name} -->\n${markup}\n\n<style>\n${css}\n</style>\n`;
    }

    case 'vue': {
      const { markup, css } = renderMarkupWithCss(layer, unit, 1, 'html', false, keep, responsive);
      return `${note}<!-- ${compName} -->\n<template>\n${markup}\n</template>\n\n<style scoped>\n${css}\n</style>\n`;
    }

    case 'svelte': {
      const { markup, css } = renderMarkupWithCss(layer, unit, 0, 'html', false, keep, responsive);
      return `${note}<!-- ${compName} -->\n${markup}\n\n<style>\n${css}\n</style>\n`;
    }

    case 'react-native':
      return `${note}${buildReactNative(layer, compName, keep)}`;

    case 'swiftui':
      return `${note}import SwiftUI\n\nstruct ${compName}View: View {\n  var body: some View {\n${renderSwiftUI(layer, 2, keep)}\n  }\n}\n`;

    case 'compose':
      return `import androidx.compose.foundation.background\nimport androidx.compose.foundation.layout.*\nimport androidx.compose.foundation.shape.RoundedCornerShape\nimport androidx.compose.material3.Text\nimport androidx.compose.runtime.Composable\nimport androidx.compose.ui.Modifier\nimport androidx.compose.ui.graphics.Color\nimport androidx.compose.ui.unit.dp\nimport androidx.compose.ui.unit.sp\n\n@Composable\nfun ${compName}() {\n${renderCompose(layer, 1, keep)}\n}\n`;

    case 'flutter':
      return `import 'package:flutter/material.dart';\n\nclass ${compName}Widget extends StatelessWidget {\n  const ${compName}Widget({super.key});\n\n  @override\n  Widget build(BuildContext context) {\n    return ${renderFlutter(layer, 2, keep).trim().replace(/,$/, '')};\n  }\n}\n`;
  }
}

export function exportTokens(
  tokens: TokenEntry[],
  format: 'css' | 'tailwind' | 'json' | 'scss',
  activeMode?: string
): string {
  const resolveVal = (t: TokenEntry) => (activeMode && t.modes?.[activeMode]) || t.value;

  if (format === 'css') {
    const lines = tokens.map(t => `  --${t.name.replace(/^--/, '')}: ${resolveVal(t)};`);
    return `:root${activeMode ? `[data-theme="${activeMode.toLowerCase()}"]` : ''} {\n${lines.join('\n')}\n}\n`;
  }
  if (format === 'tailwind') {
    const lines = tokens.map(t => `  --${t.category}-${t.name.replace(/^--/, '').replace(/^(color|spacing|radius|font|shadow)-/, '')}: ${resolveVal(t)};`);
    return `@theme {\n${lines.join('\n')}\n}\n`;
  }
  if (format === 'scss') {
    return tokens.map(t => `$${t.name.replace(/^--/, '')}: ${resolveVal(t)};`).join('\n') + '\n';
  }
  const obj: Record<string, Record<string, { $value: string; $type: string }>> = {};
  for (const t of tokens) {
    if (!obj[t.category]) obj[t.category] = {};
    obj[t.category][t.name.replace(/^--/, '')] = { $value: resolveVal(t), $type: t.category };
  }
  return JSON.stringify(obj, null, 2);
}

/** A Figma layer name is not a URL: keep only what a filesystem and a router both accept, and never an empty segment. */
function routeSlug(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'design'
  );
}

function toCamelCase(name: string): string {
  return name
    .replace(/^--/, '')
    .replace(/[-_\s]+([a-zA-Z0-9])/g, (_, ch: string) => ch.toUpperCase());
}

/** Formats a design token / variable into exact code syntax for the active framework target */
export function formatVariableSyntax(
  tokenName: string,
  target: CodeTarget,
  prop: 'bg' | 'text' | 'border' | 'raw' = 'raw'
): string {
  const clean = tokenName.replace(/^--/, '');
  const camel = toCamelCase(clean);
  if (target === 'swiftui') return `Color("${camel}")`;
  if (target === 'compose') return `AppTheme.tokens.${camel}`;
  if (target === 'flutter') return `AppTokens.${camel}`;
  if (target === 'react-native') return `tokens.${camel}`;
  if (isTailwindTarget(target)) {
    const short = clean.replace(/^color-/, '');
    if (prop === 'bg') return `bg-${short}`;
    if (prop === 'text') return `text-${short}`;
    if (prop === 'border') return `border-${short}`;
    return `var(--${clean})`;
  }
  return `var(--${clean})`;
}

/** Generates faithful absolute-positioned HTML preview for Preview & Compare modes with live Variable Mode resolution */
export function buildPreviewHtml(bundle: DevReadyBundle, activeMode?: string): string {
  const tokenByName = new Map<string, string>();
  const tokenByDefaultVal = new Map<string, string>();
  if (activeMode && bundle.tokens.length > 0) {
    for (const t of bundle.tokens) {
      const modeVal = t.modes?.[activeMode];
      if (!modeVal) continue;
      const clean = t.name.replace(/^--/, '');
      tokenByName.set(clean, modeVal);
      tokenByName.set(`--${clean}`, modeVal);
      if (t.category === 'color' && typeof t.value === 'string') {
        tokenByDefaultVal.set(t.value.toLowerCase(), modeVal);
      }
    }
  }

  const resolveColor = (color?: string, token?: string): string | undefined => {
    if (token && tokenByName.has(token)) return tokenByName.get(token);
    if (typeof color === 'string' && color && tokenByDefaultVal.has(color.toLowerCase())) {
      return tokenByDefaultVal.get(color.toLowerCase());
    }
    return color;
  };

  function resolveFillCss(node: InspectLayer): string | null {
    const f = node.fills?.[0];
    if (!f) return null;
    if (f.type === 'LINEAR_GRADIENT' && f.gradient) return f.gradient;
    const resolved = resolveColor(f.color, f.token);
    if (f.type === 'SOLID' && resolved) {
      if (f.opacity !== undefined && f.opacity < 0.99) {
        const hex = resolved.replace('#', '');
        if (hex.length === 6) {
          const r = parseInt(hex.slice(0, 2), 16);
          const g = parseInt(hex.slice(2, 4), 16);
          const b = parseInt(hex.slice(4, 6), 16);
          return `rgba(${r}, ${g}, ${b}, ${Math.round(f.opacity * 100) / 100})`;
        }
      }
      return resolved;
    }
    return null;
  }

  const safeCssVal = (v: string | undefined, fallback = ''): string => {
    if (!v || typeof v !== 'string') return fallback;
    return v.replace(/[<>"';{}\\]/g, '').trim() || fallback;
  };

  const rootBg = safeCssVal(
    resolveColor(bundle.backgroundColor, bundle.root.fills?.[0]?.token) || bundle.backgroundColor,
    '#FFFFFF'
  );

  // `true` because the preview is a standalone document: the studio's own <link> is not in it, so
  // every face the design uses — Inter included, which is not installed on Windows or Linux — has
  // to be asked for here or the page renders in its fallback while the canvas looks right.
  const fontsHref = buildGoogleFontsHrefs(bundle.root, [{ family: 'Inter', weights: [400, 500, 600, 700] }], true).join('\n');

  function renderAbs(node: InspectLayer, parentX: number, parentY: number): string {
    if (node.visible === false) return '';
    const left = node.x - parentX;
    const top = node.y - parentY;
    const styles: string[] = [
      'position:absolute',
      `left:${left}px`,
      `top:${top}px`,
      `width:${node.width}px`,
      `height:${node.height}px`,
      'box-sizing:border-box'
    ];

    const fill = resolveFillCss(node);
    if (node.type === 'TEXT') {
      styles.push(`color:${safeCssVal(fill || '#111827', '#111827')}`);
      if (node.typography) {
        const t = node.typography;
        styles.push(
          `font-family:${fontFamilyStack(t)}`,
          `font-size:${Number(t.fontSize) || 14}px`,
          `font-weight:${Number(t.fontWeight) || 400}`,
          `line-height:${Number(t.lineHeight) || 20}px`
        );
        if (t.letterSpacing) styles.push(`letter-spacing:${Number(t.letterSpacing) || 0}px`);
        const inlineDeco = decorationValue(t.decoration);
        if (inlineDeco) styles.push(`text-decoration:${inlineDeco}`);
        if (t.textTransform && t.textTransform !== 'NONE') {
          styles.push(`text-transform:${t.textTransform.toLowerCase()}`);
        }
        // Only single-line labels get the flex vertical-centring trick — applying it to a wrapped
        // paragraph collapses every line onto one row and breaks the export's whole layout.
        const textStr = node.text || '';
        const lineH = Number(t.lineHeight) || (Number(t.fontSize) || 14) * 1.4;
        const isSingleLine = !textStr.includes('\n') && node.height <= lineH * 1.65;
        if (isSingleLine) {
          styles.push('display:flex', 'align-items:center', 'white-space:nowrap');
        } else {
          styles.push('white-space:pre-wrap', 'word-break:break-word');
        }
        if (t.textAlign === 'CENTER') styles.push('justify-content:center;text-align:center');
        if (t.textAlign === 'RIGHT') styles.push('justify-content:flex-end;text-align:right');
      }
    } else if (fill && !node.svg) {
      const safeFill = safeCssVal(fill);
      if (safeFill) {
        styles.push(safeFill.startsWith('linear-gradient') ? `background:${safeFill}` : `background-color:${safeFill}`);
      }
    }

    // Never paint a CSS box border around an exported vector — the SVG already carries its strokes.
    if (!node.svg && node.strokes?.[0]) {
      const strokeColor = safeCssVal(
        resolveColor(node.strokes[0].color, node.strokes[0].token) || node.strokes[0].color,
        'transparent'
      );
      styles.push(`border:${Number(node.strokes[0].width) || 1}px ${node.strokes[0].dash ? 'dashed' : 'solid'} ${strokeColor}`);
    }
    if (node.radius !== undefined) {
      styles.push(`border-radius:${formatRadius(node.radius, 'px')}`);
    }
    if (node.type === 'ELLIPSE') styles.push('border-radius:9999px');
    if (node.opacity !== undefined) styles.push(`opacity:${Number(node.opacity)}`);
    const sh = shadowCss(node);
    if (sh && !node.svg) styles.push(`box-shadow:${safeCssVal(sh)}`);
    const layerBlur = (node.effects || []).find(e => e.type === 'LAYER_BLUR');
    if (layerBlur && layerBlur.blur > 0) styles.push(`filter:blur(${Number(layerBlur.blur) || 0}px)`);
    const bgBlur = (node.effects || []).find(e => e.type === 'BACKGROUND_BLUR');
    if (bgBlur && bgBlur.blur > 0) styles.push(`backdrop-filter:blur(${Number(bgBlur.blur) || 0}px)`);
    if (node.rotation && Math.abs(node.rotation) > 0.01) {
      styles.push(`transform:rotate(${Number(node.rotation)}deg)`);
    }
    if (node.clipsContent && !node.svg) styles.push('overflow:hidden');

    const styleAttr = escapeHtml(styles.join(';'));
    if (node.type === 'TEXT') {
      return `<div style="${styleAttr}">${escapeHtml(node.text || '')}</div>`;
    }
    if (node.svg) {
      // Untrusted Figma payloads go through the same sanitiser the canvas uses before hitting srcdoc, and the same
      // tidy pass the exported `.svg` file goes through: `resolveSvgRenderBox` reads width/height, which tidy keeps.
      const cleanSvg = tidySvgMarkup(sanitizeSvg(node.svg) || '');
      if (!cleanSvg) return '';
      const box = resolveSvgRenderBox(cleanSvg, node.width, node.height);
      const inner = box.expanded
        ? `width:${box.w}px;height:${box.h}px`
        : 'width:100%;height:100%';
      return `<div style="${styleAttr};display:flex;align-items:center;justify-content:center;overflow:visible"><span style="display:block;flex-shrink:0;${inner}">${cleanSvg}</span></div>`;
    }
    const kids = (node.children || []).map(c => renderAbs(c, node.x, node.y)).join('');
    return `<div style="${styleAttr}">${kids}</div>`;
  }

  const previewMissing = missingFontFamilies(bundle.root);
  const fontLinks =
    (fontsHref
      ? `<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>${fontsHref
          .split('\n')
          .map(href => `<link href="${href}" rel="stylesheet">`)
          .join('')}`
      : `<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">`) +
    (previewMissing.length
      ? `<!-- ${previewMissing.join(', ')} ${previewMissing.length === 1 ? 'is' : 'are'} not on Google Fonts: this preview shows the fallback face for them. -->`
      : '');

  return `<!doctype html><html><head><meta charset="utf-8">${fontLinks}<style>*{box-sizing:border-box;margin:0;padding:0}button{font:inherit;color:inherit;background:none;border:none;padding:0;margin:0;text-align:inherit}body{width:${Number(bundle.width) || 0}px;height:${Number(bundle.height) || 0}px;overflow:hidden;background:${rootBg};font-family:Inter,system-ui,sans-serif;-webkit-font-smoothing:antialiased}</style></head><body>${renderAbs(bundle.root, bundle.root.x, bundle.root.y)}</body></html>`;
}

/** Minimal zero-dependency ZIP archive creator (STORE method + CRC32) */
export function makeZip(files: Array<{ name: string; content: string | Uint8Array }>): Blob {
  const enc = new TextEncoder();
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[i] = c >>> 0;
  }
  const crc32 = (bytes: Uint8Array) => {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };

  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;

  for (const f of files) {
    const nameBytes = enc.encode(f.name);
    const data = typeof f.content === 'string' ? enc.encode(f.content) : f.content;
    const crc = crc32(data);

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);

    parts.push(local, data);
    central.push(cd);
    offset += local.length + data.length;
  }

  const cdSize = central.reduce((s, a) => s + a.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);

  return new Blob([...parts, ...central, eocd] as BlobPart[], { type: 'application/zip' });
}

/** Builds a self-contained portable HTML file that works completely offline */
/** A copy of the bundle with every layer's SVG tidied, for embedding into the portable page. */
function tidyBundleSvg(b: DevReadyBundle): DevReadyBundle {
  const walk = (n: InspectLayer): InspectLayer => {
    const next: InspectLayer = n.svg ? { ...n, svg: tidySvgMarkup(n.svg) } : n;
    return next.children && next.children.length ? { ...next, children: next.children.map(walk) } : next;
  };
  return {
    ...b,
    root: walk(b.root),
    assets: (b.assets || []).map(a => (a.svg ? { ...a, svg: tidySvgMarkup(a.svg) } : a))
  };
}

export function buildStandaloneHtml(bundle: DevReadyBundle): string {
  const safeScriptJson = (val: unknown) =>
    JSON.stringify(val)
      .replace(/</g, '\\u003c')
      .replace(/>/g, '\\u003e')
      .replace(/&/g, '\\u0026')
      .replace(/\u2028/g, '\\u2028')
      .replace(/\u2029/g, '\\u2029');
  // The portable page renders client-side from this embedded bundle, so the tidy has to happen before the embed —
  // otherwise the file carries the designer's original markup inside a `<script>` and the savings never land.
  const safeJson = safeScriptJson(tidyBundleSvg(bundle));
  const cssTokens = exportTokens(bundle.tokens, 'css');
  const preview = buildPreviewHtml(bundle);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(bundle.name)} — DevReady Portable Inspect</title>
<style>
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:Inter,system-ui,sans-serif;background:#111214;color:#f3f4f6;height:100vh;display:grid;grid-template-rows:44px 1fr;overflow:hidden}
  header{display:flex;align-items:center;justify-content:space-between;padding:0 16px;background:#18191c;border-bottom:1px solid rgba(255,255,255,.08);font-size:13px}
  main{display:grid;grid-template-columns:1fr 340px;height:100%;overflow:hidden}
  /* Auto margins (not centred grid alignment) so an artboard taller than the viewport still scrolls —
     a centred grid item overflows on both sides and its top edge becomes unreachable. */
  .stage{position:relative;overflow:auto;display:grid;padding:40px;background-image:radial-gradient(rgba(255,255,255,.08) 1px,transparent 1px);background-size:20px 20px}
  .board{position:relative;margin:auto;box-shadow:0 24px 80px rgba(0,0,0,.55);border-radius:4px;overflow:hidden;flex-shrink:0}
  .board iframe{display:block;border:0;pointer-events:none}
  .hit{position:absolute;cursor:pointer;border:1px solid transparent}
  .hit:hover{border-color:#f43f5e;background:rgba(244,63,94,.08)}
  .hit.sel{border:2px solid #0d99ff;background:rgba(13,153,255,.09)}
  aside{background:#18191c;border-left:1px solid rgba(255,255,255,.08);padding:16px;overflow:auto;font-size:12px}
  pre{background:#111214;border:1px solid rgba(255,255,255,.08);border-radius:8px;padding:12px;overflow:auto;font-family:ui-monospace,monospace;font-size:11px;line-height:1.5;color:#e5e7eb;margin-top:8px}
  .meta{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:12px 0}
  .kv{background:#202226;padding:8px 10px;border-radius:6px}
  .kv span{display:block;color:#9ca3af;font-size:10px;margin-bottom:2px}
  .kv b{font-family:ui-monospace,monospace;font-size:12px}
  h3{font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:#9ca3af;margin-top:16px}
</style>
</head>
<body>
  <header>
    <div><strong>DevReady Portable</strong> · ${escapeHtml(bundle.name)} (${bundle.width}×${bundle.height})</div>
    <div style="color:#10b981">Offline Inspect · Zero Server</div>
  </header>
  <main>
    <div class="stage">
      <div class="board" id="board" style="width:${bundle.width}px;height:${bundle.height}px">
        <iframe id="prev" width="${bundle.width}" height="${bundle.height}" sandbox=""></iframe>
      </div>
    </div>
    <aside id="inspector"></aside>
  </main>
<script>
const BUNDLE = ${safeJson};
const TOKENS_CSS = ${safeScriptJson(cssTokens)};
document.getElementById('prev').srcdoc = ${safeScriptJson(preview)};
const board = document.getElementById('board');
const insp = document.getElementById('inspector');
let sel = BUNDLE.root;
function esc(s){ return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
function flat(n, out=[]) { out.push(n); (n.children||[]).forEach(c=>flat(c,out)); return out; }
const layers = flat(BUNDLE.root);
// Layer rects are stored in absolute canvas space; the .board overlay starts at the artboard origin,
// so every hit box has to be rebased or the whole inspection grid slides off the screen.
const ORIGIN_X = BUNDLE.root.x || 0;
const ORIGIN_Y = BUNDLE.root.y || 0;
function renderHits(){
  board.querySelectorAll('.hit').forEach(e=>e.remove());
  layers.forEach(l => {
    const d = document.createElement('div');
    d.className = 'hit' + (sel && sel.id === l.id ? ' sel' : '');
    d.style.left = (l.x - ORIGIN_X) + 'px'; d.style.top = (l.y - ORIGIN_Y) + 'px'; d.style.width = l.width + 'px'; d.style.height = l.height + 'px';
    // A rotated layer paints rotated about its centre (the .board art above), so its hit box has to turn with it:
    // an axis-aligned box over a 30° rule would highlight the wrong pixels and swallow clicks 90px away.
    if (l.rotation && Math.abs(l.rotation) > 0.01) d.style.transform = 'rotate(' + (Math.round(l.rotation * 10) / 10) + 'deg)';
    d.title = l.name + ' (' + Math.round(l.width) + '×' + Math.round(l.height) + ')' + (l.rotation ? ' · ' + (Math.round(l.rotation * 10) / 10) + '°' : '');
    d.onclick = (e) => { e.stopPropagation(); sel = l; renderHits(); renderInsp(); };
    board.appendChild(d);
  });
}
function renderInsp(){
  const l = sel;
  const css = ['width: '+Math.round(l.width)+'px;', 'height: '+Math.round(l.height)+'px;'];
  if(l.fills && l.fills[0] && l.fills[0].color) css.push((l.type==='TEXT'?'color: ':'background: ')+l.fills[0].color+';');
  if(l.radius) css.push('border-radius: '+l.radius+'px;');
  if(l.rotation && Math.abs(l.rotation) > 0.01) css.push('transform: rotate('+(Math.round(l.rotation*10)/10)+'deg); transform-origin: center;');
  if(l.typography) css.push('font: '+l.typography.fontWeight+' '+l.typography.fontSize+'px/'+l.typography.lineHeight+'px "'+l.typography.fontFamily+'";');
  insp.innerHTML = '<div style="font-size:15px;font-weight:600">'+esc(l.name)+'</div><div style="color:#9ca3af;margin-top:2px">'+esc(l.type)+'</div>'
    + '<div class="meta"><div class="kv"><span>Width × Height</span><b>'+Math.round(l.width)+' × '+Math.round(l.height)+'px</b></div><div class="kv"><span>Position</span><b>X '+Math.round(l.x)+' · Y '+Math.round(l.y)+'</b></div></div>'
    + (l.text ? '<h3>Text Content</h3><pre>'+esc(l.text)+'</pre>' : '')
    + (l.rotation && Math.abs(l.rotation) > 0.01 ? '<div class=\"meta\"><div class=\"kv\"><span>Rotation</span><b>'+(Math.round(l.rotation*10)/10)+'°</b></div></div>' : '')
    + '<h3>CSS</h3><pre>'+esc(css.join('\\n'))+'</pre>'
    + '<h3>Design Tokens</h3><pre>'+esc(TOKENS_CSS)+'</pre>';
}
renderHits(); renderInsp();
</script>
</body>
</html>`;
}
