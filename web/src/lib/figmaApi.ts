import type {
  AutoLayoutSpec,
  DevReadyBundle,
  EffectSpec,
  FillSpec,
  InspectLayer,
  LayerType,
  StrokeSpec,
  TokenEntry,
  TypographySpec
} from '../types';
import { dropLocalPhotos, sanitizeSvg, validateBundle } from './transfer';
import { buildFigmaAuthHeader } from './figmaAuth';
import { usableImageUrl } from './imageFill';
import { bucketImageNodes, type ImageNode } from './imageResolution';

export interface ParsedFigmaUrl {
  fileKey: string;
  nodeId?: string;
  canonicalUrl: string;
}

export interface FigmaFrameCandidate {
  id: string;
  name: string;
  pageName: string;
  type: string;
  width: number;
  height: number;
}

interface FigmaRGBA {
  r: number;
  g: number;
  b: number;
  a?: number;
}

interface FigmaPaint {
  type?: string;
  visible?: boolean;
  opacity?: number;
  color?: FigmaRGBA;
  gradientStops?: Array<{ position: number; color: FigmaRGBA }>;
  gradientHandlePositions?: Array<{ x: number; y: number }>;
  /** Only meaningful on an `IMAGE` paint, and the reason the canvas can size a photo correctly. */
  scaleMode?: 'FILL' | 'FIT' | 'TILE' | 'STRETCH' | 'CROP';
}

interface FigmaEffect {
  type?: string;
  visible?: boolean;
  radius?: number;
  spread?: number;
  color?: FigmaRGBA;
  offset?: { x: number; y: number };
}

interface FigmaNode {
  id: string;
  name: string;
  type: string;
  visible?: boolean;
  opacity?: number;
  clipsContent?: boolean;
  rotation?: number;
  cornerRadius?: number;
  rectangleCornerRadii?: [number, number, number, number];
  absoluteBoundingBox?: { x: number; y: number; width: number; height: number };
  /** Figma's 2×3 matrix: the column lengths are the UNROTATED width and height (REST has no plain w/h). */
  absoluteTransform?: [[number, number, number], [number, number, number]];
  fills?: FigmaPaint[];
  strokes?: FigmaPaint[];
  strokeWeight?: number;
  strokeAlign?: 'INSIDE' | 'CENTER' | 'OUTSIDE';
  strokeTopWeight?: number;
  strokeRightWeight?: number;
  strokeBottomWeight?: number;
  strokeLeftWeight?: number;
  strokeDashes?: number[];
  effects?: FigmaEffect[];
  layoutMode?: 'HORIZONTAL' | 'VERTICAL' | 'NONE';
  itemSpacing?: number;
  paddingTop?: number;
  paddingRight?: number;
  paddingBottom?: number;
  paddingLeft?: number;
  primaryAxisAlignItems?: 'MIN' | 'CENTER' | 'MAX' | 'SPACE_BETWEEN';
  counterAxisAlignItems?: 'MIN' | 'CENTER' | 'MAX' | 'BASELINE';
  layoutWrap?: 'WRAP' | 'NO_WRAP';
  counterAxisSpacing?: number;
  characters?: string;
  style?: {
    fontFamily?: string;
    /** Figma's PostScript name — the only family spelling some files expose. */
    fontPostScriptName?: string;
    /** The REST style object spells the slant out; `fontStyle` is what older payloads carry. */
    italic?: boolean;
    fontStyle?: string;
    fontWeight?: number;
    fontSize?: number;
    lineHeightPx?: number;
    letterSpacing?: number;
    textAlignHorizontal?: 'LEFT' | 'CENTER' | 'RIGHT' | 'JUSTIFIED';
    textCase?: 'UPPER' | 'LOWER' | 'TITLE' | 'SMALL_CAPS' | 'SMALL_CAPS_FORCED' | 'ORIGINAL';
    textDecoration?: 'NONE' | 'UNDERLINE' | 'STRIKETHROUGH';
  };
  backgroundColor?: FigmaRGBA;
  children?: FigmaNode[];
}

const FIGMA_KEY_RE = /^[A-Za-z0-9_-]{8,64}$/;
const MAX_API_NODES = 2500;
const MAX_API_DEPTH = 28;
const MAX_SCREENSHOT_BYTES = 2.5 * 1024 * 1024;

export function parseFigmaUrl(raw: string): ParsedFigmaUrl | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (host !== 'figma.com' && host !== 'www.figma.com') return null;

  const segments = url.pathname.split('/').filter(Boolean);
  // Matches /design/<key>/..., /file/<key>/..., /proto/<key>/..., /board/<key>/...
  const kindIdx = segments.findIndex(s => s === 'design' || s === 'file' || s === 'proto' || s === 'board');
  if (kindIdx < 0 || !segments[kindIdx + 1]) return null;

  let fileKey = segments[kindIdx + 1];
  // Handle /design/<key>/branch/<branchKey>/...
  if (segments[kindIdx + 2] === 'branch' && segments[kindIdx + 3]) {
    fileKey = segments[kindIdx + 3];
  }
  if (!FIGMA_KEY_RE.test(fileKey)) return null;

  const rawNode = url.searchParams.get('node-id');
  let nodeId: string | undefined;
  if (rawNode) {
    const decoded = decodeURIComponent(rawNode).trim();
    if (/^[0-9]+[-:][0-9]+$/.test(decoded)) {
      nodeId = decoded.replace('-', ':');
    }
  }

  return {
    fileKey,
    nodeId,
    canonicalUrl: nodeId
      ? `https://www.figma.com/design/${fileKey}?node-id=${encodeURIComponent(nodeId.replace(':', '-'))}`
      : `https://www.figma.com/design/${fileKey}`
  };
}

function rgbaToHex(c?: FigmaRGBA): string {
  if (!c) return '#000000';
  const toHex = (n: number) =>
    Math.max(0, Math.min(255, Math.round((Number.isFinite(n) ? n : 0) * 255)))
      .toString(16)
      .padStart(2, '0')
      .toUpperCase();
  return `#${toHex(c.r)}${toHex(c.g)}${toHex(c.b)}`;
}

function rgbaToCss(c?: FigmaRGBA): string {
  if (!c) return 'rgba(0, 0, 0, 0.25)';
  const r = Math.max(0, Math.min(255, Math.round((c.r || 0) * 255)));
  const g = Math.max(0, Math.min(255, Math.round((c.g || 0) * 255)));
  const b = Math.max(0, Math.min(255, Math.round((c.b || 0) * 255)));
  const a = typeof c.a === 'number' ? Math.round(c.a * 100) / 100 : 1;
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

function mapLayerType(figmaType: string): LayerType {
  switch (figmaType) {
    case 'COMPONENT':
    case 'COMPONENT_SET':
      return 'COMPONENT';
    case 'INSTANCE':
      return 'INSTANCE';
    case 'GROUP':
    case 'BOOLEAN_OPERATION':
      return 'GROUP';
    case 'TEXT':
      return 'TEXT';
    case 'RECTANGLE':
      return 'RECTANGLE';
    case 'ELLIPSE':
      return 'ELLIPSE';
    case 'VECTOR':
    case 'LINE':
    case 'STAR':
    case 'REGULAR_POLYGON':
      return 'VECTOR';
    default:
      return 'FRAME';
  }
}

function convertFills(fills?: FigmaPaint[]): FillSpec[] | undefined {
  if (!Array.isArray(fills) || fills.length === 0) return undefined;
  const out: FillSpec[] = [];
  for (const f of fills) {
    if (f.visible === false) continue;
    if (f.type === 'SOLID' && f.color) {
      const op = (typeof f.opacity === 'number' ? f.opacity : 1) * (typeof f.color.a === 'number' ? f.color.a : 1);
      out.push({
        type: 'SOLID',
        color: rgbaToHex(f.color),
        opacity: op < 0.995 ? Math.round(op * 100) / 100 : undefined
      });
    } else if (f.type === 'GRADIENT_LINEAR' && Array.isArray(f.gradientStops) && f.gradientStops.length >= 2) {
      const h = f.gradientHandlePositions;
      let angle = 180;
      if (h && h.length >= 2) {
        const dx = h[1].x - h[0].x;
        const dy = h[1].y - h[0].y;
        angle = Math.round(((Math.atan2(dy, dx) * 180) / Math.PI + 90 + 360) % 360);
      }
      const stops = f.gradientStops
        .map(s => `${rgbaToCss(s.color)} ${Math.round(s.position * 100)}%`)
        .join(', ');
      out.push({
        type: 'LINEAR_GRADIENT',
        color: rgbaToHex(f.gradientStops[0].color),
        gradient: `linear-gradient(${angle}deg, ${stops})`
      });
    } else if (f.type === 'IMAGE') {
      // `color` is the grey Figma itself shows for an unloaded image, kept because the inspector reads a fill's
      // colour. The scale mode is the part that was being guessed: `FIT` is not `cover`, and `cover` is what
      // every generated stylesheet said for every photo, which is how a contained image came out cropped.
      out.push({ type: 'IMAGE', color: '#2C2C2C', scaleMode: f.scaleMode || 'FILL' });
    }
  }
  return out.length > 0 ? out : undefined;
}

function convertStrokes(node: FigmaNode): StrokeSpec[] | undefined {
  if (!Array.isArray(node.strokes) || node.strokes.length === 0) return undefined;
  // Figma's individual weights can leave `strokeWeight` at 0 while one edge still has a rule, so the bail
  // condition is "nothing on any side", not "`strokeWeight` is falsy".
  const sides: number[] = [node.strokeTopWeight, node.strokeRightWeight, node.strokeBottomWeight, node.strokeLeftWeight].map(
    v => (typeof v === 'number' && v > 0 ? v : 0)
  );
  const hasSides = [node.strokeTopWeight, node.strokeRightWeight, node.strokeBottomWeight, node.strokeLeftWeight].every(
    v => typeof v === 'number'
  );
  const maxSide = sides.reduce((a, b) => Math.max(a, b), 0);
  const weight = Math.max(typeof node.strokeWeight === 'number' ? node.strokeWeight : 0, maxSide);
  if (!(weight > 0)) return undefined;
  const out: StrokeSpec[] = [];
  for (const s of node.strokes) {
    if (s.visible === false || s.type !== 'SOLID' || !s.color) continue;
    out.push({
      color: rgbaToHex(s.color),
      width: Math.round(weight * 100) / 100,
      align: node.strokeAlign || 'INSIDE',
      ...(hasSides
        ? {
            top: Math.round(sides[0] * 100) / 100,
            right: Math.round(sides[1] * 100) / 100,
            bottom: Math.round(sides[2] * 100) / 100,
            left: Math.round(sides[3] * 100) / 100
          }
        : {}),
      dash: Array.isArray(node.strokeDashes) && node.strokeDashes.length > 0 ? node.strokeDashes : undefined
    });
  }
  return out.length > 0 ? out : undefined;
}

function convertEffects(effects?: FigmaEffect[]): EffectSpec[] | undefined {
  if (!Array.isArray(effects) || effects.length === 0) return undefined;
  const out: EffectSpec[] = [];
  for (const ef of effects) {
    if (ef.visible === false) continue;
    if (
      ef.type === 'DROP_SHADOW' ||
      ef.type === 'INNER_SHADOW' ||
      ef.type === 'LAYER_BLUR' ||
      ef.type === 'BACKGROUND_BLUR'
    ) {
      out.push({
        type: ef.type,
        x: ef.offset ? Math.round(ef.offset.x) : undefined,
        y: ef.offset ? Math.round(ef.offset.y) : undefined,
        blur: Math.round(ef.radius || 0),
        spread: typeof ef.spread === 'number' ? Math.round(ef.spread) : undefined,
        color: ef.color ? rgbaToCss(ef.color) : undefined
      });
    }
  }
  return out.length > 0 ? out : undefined;
}

/** Exported because the plugin and this importer have to agree on the same two fields, and that agreement is a test, not a hope. */
export function convertAutoLayout(node: FigmaNode): AutoLayoutSpec | undefined {
  if (node.layoutMode !== 'HORIZONTAL' && node.layoutMode !== 'VERTICAL') return undefined;
  const alignMap: Record<string, AutoLayoutSpec['alignItems']> = {
    MIN: 'START',
    CENTER: 'CENTER',
    MAX: 'END',
    BASELINE: 'CENTER'
  };
  const justifyMap: Record<string, AutoLayoutSpec['justifyContent']> = {
    MIN: 'START',
    CENTER: 'CENTER',
    MAX: 'END',
    SPACE_BETWEEN: 'SPACE_BETWEEN'
  };
  return {
    direction: node.layoutMode,
    gap: Math.round(node.itemSpacing || 0),
    paddingTop: Math.round(node.paddingTop || 0),
    paddingRight: Math.round(node.paddingRight || 0),
    paddingBottom: Math.round(node.paddingBottom || 0),
    paddingLeft: Math.round(node.paddingLeft || 0),
    alignItems: node.counterAxisAlignItems ? alignMap[node.counterAxisAlignItems] : 'START',
    justifyContent: node.primaryAxisAlignItems ? justifyMap[node.primaryAxisAlignItems] : 'START',
    wrap: node.layoutWrap === 'WRAP' ? true : undefined,
    rowGap: Number(node.counterAxisSpacing) > 0 ? Math.round(Number(node.counterAxisSpacing)) : undefined
  };
}

/** `InterTight-Regular` → `InterTight`: the family half of a PostScript name, if there is one. */
function postScriptFamily(postScriptName: unknown): string | undefined {
  const raw = typeof postScriptName === 'string' ? postScriptName.trim() : '';
  if (!raw) return undefined;
  const family = raw.replace(/[-_][A-Za-z0-9]+$/, '');
  return family && family !== raw ? family : undefined;
}

function convertTypography(node: FigmaNode): TypographySpec | undefined {
  if (node.type !== 'TEXT' || !node.style) return undefined;
  const st = node.style;
  const fontSize = Math.round((st.fontSize || 14) * 100) / 100;
  const textTransform =
    st.textCase === 'UPPER' || st.textCase === 'SMALL_CAPS' || st.textCase === 'SMALL_CAPS_FORCED'
      ? 'UPPERCASE'
      : st.textCase === 'LOWER'
        ? 'LOWERCASE'
        : st.textCase === 'TITLE'
          ? 'CAPITALIZE'
          : undefined;
  const textAlign =
    st.textAlignHorizontal === 'CENTER'
      ? 'CENTER'
      : st.textAlignHorizontal === 'RIGHT'
        ? 'RIGHT'
        : 'LEFT';
  return {
    // `fontFamily` is what the style object gives; a file whose REST payload names only a
    // PostScript name must not be reported as "Inter" — that lie then decides which face to fetch.
    fontFamily: st.fontFamily || postScriptFamily(st.fontPostScriptName) || 'Inter',
    fontWeight: st.fontWeight || 400,
    italic: st.italic === true || /italic|oblique/i.test(String(st.fontStyle || '')) || undefined,
    fontSize,
    lineHeight: Math.round((st.lineHeightPx || fontSize * 1.4) * 100) / 100,
    letterSpacing:
      typeof st.letterSpacing === 'number' && Math.abs(st.letterSpacing) > 0.001
        ? Math.round(st.letterSpacing * 100) / 100
        : undefined,
    textAlign,
    textTransform,
    ...(st.textDecoration === 'UNDERLINE'
      ? { decoration: ['UNDERLINE'] as const }
      : st.textDecoration === 'STRIKETHROUGH'
        ? { decoration: ['LINE_THROUGH'] as const }
        : {})
  };
}

/**
 * The rotated-box correction that `figma-bridge-plugin/code.js` implements from the same reasoning, and the
 * reason it looks like algebra: `absoluteBoundingBox` is the box around the *turn*, so a 100×20 rule rotated
 * 30° arrives as 97×67, and the receiver — which rotates about the centre, exactly as CSS and `livePreview` do
 * — draws a 97×67 block, turns it, and lands something bigger than the design and off it. REST carries no plain
 * width/height (the matrix columns are unit vectors, not the size), so the true dimensions come out of the two
 * equations a rotated rectangle obeys: W = w·|cosθ| + h·|sinθ|, H = w·|sinθ| + h·|cosθ|.
 *
 * That system has one hole. Its determinant is cos²θ − sin²θ, which is zero at exactly 45° — where a 100×20
 * plate and a 20×100 plate have the identical bounding box. So near 45° this function declines to guess and
 * returns the box untouched, which is today's behaviour for a design that cannot be recovered from REST alone.
 * The plugin path never has this problem, because the Plugin API reports the node's own unrotated size.
 */
export function rotationAwareBox(
  box: { x: number; y: number; width: number; height: number },
  node: FigmaNode
): { x: number; y: number; width: number; height: number } {
  const deg = Math.abs(node.rotation || 0);
  if (deg <= 0.1 || !box) return box;
  const rad = (deg * Math.PI) / 180;
  const c = Math.abs(Math.cos(rad));
  const sn = Math.abs(Math.sin(rad));
  const det = c * c - sn * sn;
  if (Math.abs(det) < 0.02) return box; // at 45° + k·90° the shape is not recoverable from its shadow
  const w = (box.width * c - box.height * sn) / det;
  const h = (box.height * c - box.width * sn) / det;
  if (!(w > 0) || !(h > 0)) return box;
  // The self-check is the equations themselves: a candidate size that does not reproduce the bounding box it
  // came from is arithmetic noise from a bad matrix, not a rotation. (A rotated bar CAN be wider than its box —
  // a 100×20 rule at 60° measures 67 across — so "never larger than the box" would have been a wrong guard.)
  if (Math.abs(w * c + h * sn - box.width) > 1 || Math.abs(w * sn + h * c - box.height) > 1) return box;
  return {
    x: Math.round(box.x + (box.width - w) / 2),
    y: Math.round(box.y + (box.height - h) / 2),
    width: Math.round(w),
    height: Math.round(h)
  };
}

function convertNodeTree(
  node: FigmaNode,
  originX: number,
  originY: number,
  depth: number,
  counter: { count: number },
  colorSet: Map<string, number>,
  radiusSet: Set<number>,
  typeSet: Map<string, TypographySpec>
): InspectLayer | null {
  if (node.visible === false || counter.count >= MAX_API_NODES) return null;
  counter.count += 1;

  const box = rotationAwareBox(node.absoluteBoundingBox || { x: originX, y: originY, width: 100, height: 40 }, node);
  const fills = convertFills(node.fills);
  const strokes = convertStrokes(node);
  const effects = convertEffects(node.effects);
  const autoLayout = convertAutoLayout(node);
  const typography = convertTypography(node);

  // Collect tokens
  if (fills) {
    for (const f of fills) {
      if (f.type === 'SOLID' && f.color) {
        colorSet.set(f.color, (colorSet.get(f.color) || 0) + 1);
      }
    }
  }
  if (typeof node.cornerRadius === 'number' && node.cornerRadius > 0) {
    radiusSet.add(Math.round(node.cornerRadius));
  }
  if (typography) {
    const key = `${typography.fontFamily}-${typography.fontWeight}-${typography.fontSize}`;
    if (!typeSet.has(key)) typeSet.set(key, typography);
  }

  let radius: number | [number, number, number, number] | undefined;
  if (Array.isArray(node.rectangleCornerRadii) && node.rectangleCornerRadii.length === 4) {
    const [r0, r1, r2, r3] = node.rectangleCornerRadii.map(v => Math.round(v));
    if (r0 === r1 && r1 === r2 && r2 === r3) {
      radius = r0 > 0 ? r0 : undefined;
    } else {
      radius = [r0, r1, r2, r3];
    }
  } else if (typeof node.cornerRadius === 'number' && node.cornerRadius > 0) {
    radius = Math.round(node.cornerRadius);
  }

  const children: InspectLayer[] = [];
  if (depth < MAX_API_DEPTH && Array.isArray(node.children)) {
    for (const child of node.children) {
      if (counter.count >= MAX_API_NODES) break;
      const converted = convertNodeTree(child, originX, originY, depth + 1, counter, colorSet, radiusSet, typeSet);
      if (converted) children.push(converted);
    }
  }

  const mappedType =
    fills?.some(f => f.type === 'IMAGE') && children.length === 0 ? 'IMAGE' : mapLayerType(node.type);

  return {
    id: node.id,
    name: node.name || mappedType,
    type: mappedType,
    x: Math.round((box.x - originX) * 100) / 100,
    y: Math.round((box.y - originY) * 100) / 100,
    width: Math.max(1, Math.round(box.width * 100) / 100),
    height: Math.max(1, Math.round(box.height * 100) / 100),
    opacity: typeof node.opacity === 'number' && node.opacity < 0.995 ? Math.round(node.opacity * 100) / 100 : undefined,
    rotation: typeof node.rotation === 'number' && Math.abs(node.rotation) > 0.1 ? Math.round(node.rotation) : undefined,
    radius,
    clipsContent: node.clipsContent ? true : undefined,
    visible: true,
    componentName: mappedType === 'COMPONENT' || mappedType === 'INSTANCE' ? node.name : undefined,
    fills,
    strokes,
    effects,
    autoLayout,
    typography,
    text: node.type === 'TEXT' ? node.characters || '' : undefined,
    children: children.length > 0 ? children : undefined
  };
}

function buildExtractedTokens(
  colorSet: Map<string, number>,
  radiusSet: Set<number>,
  typeSet: Map<string, TypographySpec>
): TokenEntry[] {
  const tokens: TokenEntry[] = [];
  const topColors = [...colorSet.entries()].sort((a, b) => b[1] - a[1]).slice(0, 14);
  topColors.forEach(([hex], i) => {
    tokens.push({
      name: `--color-palette-${i + 1}`,
      category: 'color',
      value: hex
    });
  });

  [...radiusSet]
    .sort((a, b) => a - b)
    .slice(0, 6)
    .forEach(r => {
      tokens.push({
        name: `--radius-${r}`,
        category: 'radius',
        value: `${r}px`
      });
    });

  [...typeSet.values()].slice(0, 8).forEach((t, i) => {
    tokens.push({
      name: `--type-style-${i + 1}`,
      category: 'typography',
      value: `${t.fontFamily} ${t.fontWeight} ${t.fontSize}px/${t.lineHeight}px`
    });
  });

  return tokens;
}

/**
 * Figma's rate limit is a fact about the user's plan, and this file used to fight it.
 *
 * https://developers.figma.com/docs/rest-api/rate-limits/ (limits in force since 2025-11-17) puts
 * `GET /v1/files/:key`, `GET /v1/files/:key/nodes` and `GET /v1/images/:key` in **Tier 1**: 10 requests/minute for
 * a Full seat on a Professional plan, and **up to ~20 per *month*** for a View/Collab seat or a file that lives in a
 * Starter plan. A six-screen token import used to cost a node tree, a vector batch, a photo batch and up to three
 * screenshot attempts per screen — 30+ Tier-1 reads in a few seconds, i.e. a month of allowance spent in one paste,
 * followed by `catch { continue; }` on every one of them.
 *
 * So a 429 is now treated as what it says it is:
 * - `Retry-After` (seconds) is read from the response. A *short* wait is a burst, so it is waited out inside the
 *   same import — a photo must not be lost to a two-second bucket.
 * - A *long* wait means the allowance itself is gone. Every remaining call is answered locally, because sending a
 *   request that is guaranteed to be refused also pushes the rest of the queue further down the leaky bucket.
 * - The plan tier and the wait are said out loud, so "the design looks different" is never the only clue.
 */
export interface FigmaQuota {
  retryAfterSec: number;
  planTier: string | null;
  limitType: string | null;
}

/** Under this, Figma means "you burst". Above it, it means "you are out of allowance" — and waiting that out
 *  inside an import is a frozen browser tab, which is worse than an honest failure. */
const MAX_AUTO_WAIT_SEC = 20;
let quotaHold: { until: number; quota: FigmaQuota } | null = null;

export class FigmaQuotaError extends Error {
  readonly quota: FigmaQuota;
  constructor(quota: FigmaQuota, note?: string) {
    super(`${formatFigmaQuota(quota)}${note ? ` ${note}` : ''}`);
    this.name = 'FigmaQuotaError';
    this.quota = quota;
  }
}

export function isFigmaQuotaError(err: unknown): err is FigmaQuotaError {
  return err instanceof Error && err.name === 'FigmaQuotaError';
}

/** Parse the 429 signals Figma documents. Missing/garbage headers fall back to a minute, never to "0 seconds" —
 *  a retry storm against a 6-per-minute allowance is how one 429 becomes thirty. */
export function readFigmaQuota(status: number, headers?: { get(name: string): string | null } | null): FigmaQuota | null {
  if (status !== 429) return null;
  const read = (name: string): string | null => {
    try {
      return headers?.get(name) ?? null;
    } catch {
      return null; // a stubbed response with no Headers object must not take the import down
    }
  };
  const raw = Number(read('retry-after'));
  return {
    retryAfterSec: Number.isFinite(raw) && raw > 0 ? Math.round(raw) : 60,
    planTier: read('x-figma-plan-tier'),
    limitType: read('x-figma-rate-limit-type')
  };
}

function formatWait(sec: number): string {
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) return `${Math.round(sec / 60)} min`;
  if (sec < 172800) return `${Math.round(sec / 3600)} h`;
  return `${Math.round(sec / 86400)} days`;
}

export function formatFigmaQuota(quota: FigmaQuota): string {
  const tier = quota.planTier ? ` on a ${quota.planTier} plan` : '';
  if (quota.retryAfterSec <= 3600) {
    return `Figma rate limit reached (429)${tier}: try again in ~${formatWait(quota.retryAfterSec)}`;
  }
  const seat =
    quota.limitType === 'low'
      ? ' — a View/Collab seat has the smallest Figma allowance'
      : '';
  return `Figma rate limit reached (429)${tier}: Figma will not answer before ~${formatWait(
    quota.retryAfterSec
  )}${seat}. That is its monthly file/image allowance (roughly 20 reads on a free plan or a View seat), so re-importing now only spends more of it — photos already fetched stay cached and come back without new requests`;
}

/** The quota the browser is currently locked out of, or `null` when Figma may be asked again. */
export function figmaQuotaHold(): FigmaQuota | null {
  if (!quotaHold) return null;
  if (quotaHold.until <= Date.now()) {
    quotaHold = null;
    return null;
  }
  return quotaHold.quota;
}

/** An explicit "Try again" is the user asking once more after waiting; a bucket loop is not. */
export function releaseFigmaQuotaHold(): void {
  quotaHold = null;
}

function holdQuota(quota: FigmaQuota, capSec?: number): void {
  const wait = Math.min(quota.retryAfterSec, capSec ?? Number.POSITIVE_INFINITY);
  quotaHold = { until: Date.now() + wait * 1000, quota };
}

/**
 * The one thing worth remembering about a Figma render is the URL it returned. Tier-1 allowance is measured in
 * dozens per month, the same deck is re-imported and re-saved, and both `fetchFigmaBundle` and
 * `hydrateImageFills` ask for the same ids. Figma's image links live for days, so a resolved URL is worth more
 * than a retry. Only https URLs of image-filled layers are kept: no pixels, no token, no layer names.
 */
const IMAGE_URL_CACHE_KEY = 'devready-studio-figma-image-urls-v1';
const IMAGE_URL_TTL_MS = 6 * 24 * 60 * 60 * 1000;
const IMAGE_URL_MAX_PER_FILE = 400;
type ImageUrlCache = Record<string, Record<string, { u: string; t: number }>>;
let imageUrlCache: ImageUrlCache | null = null;

function browserStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null; // private mode throws on access, and a lost cache must never fail an import
  }
}

function loadImageUrlCache(): ImageUrlCache {
  if (imageUrlCache) return imageUrlCache;
  const store = browserStorage();
  if (!store) {
    imageUrlCache = {};
    return imageUrlCache;
  }
  const now = Date.now();
  const fresh: ImageUrlCache = {};
  try {
    const parsed = JSON.parse(String(store.getItem(IMAGE_URL_CACHE_KEY) || '{}')) as ImageUrlCache;
    for (const [key, nodes] of Object.entries(parsed || {})) {
      const kept = Object.entries(nodes || {}).filter(
        ([, v]) => v && typeof v.u === 'string' && v.u.startsWith('https://') && now - v.t < IMAGE_URL_TTL_MS
      );
      if (kept.length) fresh[key] = Object.fromEntries(kept);
    }
  } catch {
    // a corrupt cache is just a cold cache
  }
  imageUrlCache = fresh;
  return imageUrlCache;
}

function saveImageUrlCache(cache: ImageUrlCache): void {
  const store = browserStorage();
  if (!store) return;
  try {
    store.setItem(IMAGE_URL_CACHE_KEY, JSON.stringify(cache));
  } catch {
    try {
      store.removeItem(IMAGE_URL_CACHE_KEY);
    } catch {
      // ignored on purpose: the cache is an optimisation, the import is the product
    }
  }
}

export function rememberImageUrls(fileKey: string, urls: Record<string, string>): void {
  if (!fileKey || !Object.keys(urls).length) return;
  const cache = loadImageUrlCache();
  const bucket = cache[fileKey] || (cache[fileKey] = {});
  const t = Date.now();
  for (const [id, url] of Object.entries(urls)) {
    if (typeof url === 'string' && url.startsWith('https://')) bucket[id] = { u: url, t };
  }
  const ids = Object.keys(bucket);
  if (ids.length > IMAGE_URL_MAX_PER_FILE) {
    for (const id of ids.sort((a, b) => bucket[a].t - bucket[b].t).slice(0, ids.length - IMAGE_URL_MAX_PER_FILE)) {
      delete bucket[id];
    }
  }
  saveImageUrlCache(cache);
}

/** Cached URLs for the layers of *this* tree that still have no pixels. A cache hit costs zero Tier-1 requests,
 *  which is the only way "Try again" can ever be free. */
export function recallImageUrls(fileKey: string, root: InspectLayer): Record<string, string> {
  const bucket = fileKey ? loadImageUrlCache()[fileKey] : undefined;
  if (!bucket) return {};
  const now = Date.now();
  const out: Record<string, string> = {};
  const walk = (layer: InspectLayer): void => {
    if (layer.fills?.some(f => f && f.type === 'IMAGE') && !usableImageUrl(layer.imageUrl)) {
      const hit = bucket[layer.id];
      if (hit && hit.u.startsWith('https://') && now - hit.t < IMAGE_URL_TTL_MS) out[layer.id] = hit.u;
    }
    for (const child of layer.children || []) walk(child);
  };
  walk(root);
  return out;
}

/** Test seam only: a suite that shares module state cannot tell a cache hit from a fix. */
export function resetFigmaImageCache(): void {
  imageUrlCache = {};
  saveImageUrlCache({});
}

function applyImageUrls(layer: InspectLayer, urls: Record<string, string>): number {
  let touched = 0;
  const url = urls[layer.id];
  if (url && layer.fills?.some(f => f && f.type === 'IMAGE') && !usableImageUrl(layer.imageUrl)) {
    layer.imageUrl = url;
    touched++;
  }
  for (const child of layer.children || []) touched += applyImageUrls(child, urls);
  return touched;
}

const FIGMA_FETCH_TIMEOUT_MS = 30000;

async function fetchWithTimeout(url: string, init?: RequestInit, timeoutMs = FIGMA_FETCH_TIMEOUT_MS): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (e) {
    if (e instanceof Error && e.name === 'AbortError') {
      // Keep the abort as the cause: "it timed out" is the user-facing sentence, and the
      // underlying error is what a developer needs when the timeout is not the whole story.
      throw new Error('Figma request timed out (30s). For very large files, select a specific frame URL.', { cause: e });
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

async function sendFigma(path: string, token: string, authType?: 'oauth' | 'pat'): Promise<Response> {
  return fetchWithTimeout(`https://api.figma.com/v1${path}`, {
    headers: buildFigmaAuthHeader(token, authType)
  });
}

async function figmaFetch(path: string, token: string, authType?: 'oauth' | 'pat'): Promise<Response> {
  const held = figmaQuotaHold();
  if (held) {
    throw new FigmaQuotaError(
      held,
      'DevReady stopped asking instead of spending the rest of that allowance on requests it already knows will fail.'
    );
  }
  let res = await sendFigma(path, token, authType);
  if (res.status === 429) {
    const quota = readFigmaQuota(429, res.headers) || { retryAfterSec: 60, planTier: null, limitType: null };
    if (quota.retryAfterSec <= MAX_AUTO_WAIT_SEC) {
      // A burst, not a lockout: wait it out inside the same import, so a short bucket does not cost a photo.
      await new Promise(resolve => setTimeout(resolve, quota.retryAfterSec * 1000 + 250));
      res = await sendFigma(path, token, authType);
      if (res.status === 429) {
        const second = readFigmaQuota(429, res.headers) || quota;
        holdQuota(second, 600); // twice in a row is not a burst; pause, but never for longer than ten minutes
        throw new FigmaQuotaError(second);
      }
      return res;
    }
    holdQuota(quota);
    throw new FigmaQuotaError(quota);
  }
  if (!res.ok) {
    if (res.status === 403) {
      throw new Error('Figma rejected the credential (403). Reconnect Figma or check your access token permissions.');
    }
    if (res.status === 404) {
      throw new Error('Figma file or frame not found (404). Verify the URL and node-id.');
    }
    throw new Error(`Figma API error (${res.status}).`);
  }
  return res;
}

async function fetchScreenshotDataUrl(
  fileKey: string,
  nodeId: string,
  token: string,
  width: number,
  height: number,
  authType?: 'oauth' | 'pat'
): Promise<string | undefined> {
  const maxDim = Math.max(width, height);
  const attempts: Array<{ scale: number; format: 'png' | 'jpg' }> =
    maxDim > 4500
      ? [
          { scale: 1, format: 'jpg' },
          { scale: 0.5, format: 'jpg' }
        ]
      : maxDim > 2200
        ? [
            { scale: 1, format: 'png' },
            { scale: 1, format: 'jpg' },
            { scale: 0.5, format: 'jpg' }
          ]
        : [
            { scale: 2, format: 'png' },
            { scale: 1, format: 'png' },
            { scale: 1, format: 'jpg' }
          ];

  for (const { scale, format } of attempts) {
    try {
      const imgRes = await figmaFetch(
        `/images/${encodeURIComponent(fileKey)}?ids=${encodeURIComponent(nodeId)}&scale=${scale}&format=${format}`,
        token,
        authType
      );
      const data = (await imgRes.json()) as { images?: Record<string, string | null> };
      const imageUrl = data.images?.[nodeId];
      if (!imageUrl || !imageUrl.startsWith('https://')) continue;

      const binRes = await fetchWithTimeout(imageUrl, undefined, 25000);
      if (!binRes.ok) continue;
      const blob = await binRes.blob();
      if (blob.size > MAX_SCREENSHOT_BYTES) continue;

      const dataUrl = await new Promise<string | undefined>(resolve => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : undefined);
        reader.onerror = () => resolve(undefined);
        reader.readAsDataURL(blob);
      });
      if (dataUrl) return dataUrl;
    } catch (err) {
      // A 429 is not a bad render: the next attempt of the ladder is the same refused request at a different
      // scale, and each one pushes the unlock further away. Stop, and let the deck fall back to its layers.
      if (isFigmaQuotaError(err)) break;
      continue;
    }
  }
  return undefined;
}

export async function listFigmaFrames(
  fileKey: string,
  token: string,
  authType?: 'oauth' | 'pat'
): Promise<{ fileName: string; frames: FigmaFrameCandidate[] }> {
  const res = await figmaFetch(`/files/${encodeURIComponent(fileKey)}?depth=2`, token, authType);
  const data = (await res.json()) as { name?: string; document?: { children?: FigmaNode[] } };
  const fileName = data.name || 'Figma File';
  const frames: FigmaFrameCandidate[] = [];

  for (const page of data.document?.children || []) {
    const pageName = page.name || 'Page 1';
    for (const child of page.children || []) {
      if (child.visible === false) continue;
      if (
        child.type === 'FRAME' ||
        child.type === 'COMPONENT' ||
        child.type === 'COMPONENT_SET' ||
        child.type === 'SECTION'
      ) {
        const box = child.absoluteBoundingBox;
        frames.push({
          id: child.id,
          name: child.name || 'Frame',
          pageName,
          type: child.type,
          width: Math.round(box?.width || 0),
          height: Math.round(box?.height || 0)
        });
      }
    }
  }
  return { fileName, frames };
}

/**
 * A photo is the one thing a handoff code cannot carry: the bitmap lives in Figma's asset store, and pasting
 * ~15 kB of base64 per photo into the clipboard code is exactly the failure the lean transfer exists to avoid.
 * The REST import can do better, because Figma will hand back a *URL* — one batched render call for every
 * image-filled layer in the screen. URLs are temporary and public, so they are good for the preview, the
 * Assets tab and a first pass at the code, and the layer name stays the thing a developer exports by.
 */
/*
 * Vector geometry: the other half of "the design looks the same".
 *
 * `grep -n svg web/src/lib/figmaApi.ts` used to return nothing at all — the plugin carries exported SVGs for
 * icon layers, the personal-access-token import carried none, so the same file looked different depending on
 * which door it came through, and every icon in a REST import was a bare box (or whatever the screenshot
 * happened to be scaled to). Figma will render any node as SVG, so the fix is the same shape as the raster
 * path: ask for the nodes that are vectors, sanitize what comes back, and let the layer carry it like a
 * plugin-copied deck does.
 */
const VECTOR_LAYER_TYPES = new Set(['VECTOR', 'BOOLEAN_OPERATION', 'STAR', 'LINE', 'POLYGON']);
// One call, not four: the images endpoint is rate-limited, and the vector pass turning a working import into
// a 429 (which this file then swallows) is how "na SVG aayi, na PNG" happened.
const MAX_VECTOR_NODES = 24;
/** A single icon path blob past this is a full illustration; the deck is better off with its budget elsewhere. */
const MAX_SVG_CHARS = 120_000;

function collectVectorNodes(layer: InspectLayer, nodes: ImageNode[] = []): ImageNode[] {
  if (nodes.length >= MAX_VECTOR_NODES) return nodes;
  if (VECTOR_LAYER_TYPES.has(layer.type) && !layer.svg && !layer.imageUrl) {
    nodes.push({ id: layer.id, width: layer.width, height: layer.height });
  }
  for (const child of layer.children || []) collectVectorNodes(child, nodes);
  return nodes;
}

async function fetchVectorSvg(
  fileKey: string,
  nodes: ImageNode[],
  token: string,
  authType: 'oauth' | 'pat'
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  if (!nodes.length) return out;
  const urls: Record<string, string> = {};
  for (const bucket of bucketImageNodes(nodes).slice(0, 1)) {
    try {
      const res = await figmaFetch(
        `/images/${encodeURIComponent(fileKey)}?ids=${encodeURIComponent(bucket.ids.join(','))}&format=svg&svg_outline_text=true`,
        token,
        authType
      );
      if (!res.ok) continue;
      const data = (await res.json()) as { images?: Record<string, string | null> };
      for (const [id, url] of Object.entries(data.images || {})) {
        if (typeof url === 'string' && url.startsWith('https://')) urls[id] = url;
      }
    } catch (err) {
      if (isFigmaQuotaError(err)) break; // one refused batch is enough; the icons are not worth the quota
      continue;
    }
  }
  for (const [id, url] of Object.entries(urls)) {
    try {
      const text = await (await fetchWithTimeout(url, undefined, 20000)).text();
      // Sanitised before it can ever reach the DOM: Figma's SVG carries ids, clip paths and, on files built by
      // someone who pasted a script into a layer name, worse.
      const safe = sanitizeSvg(text);
      if (safe && safe.length <= MAX_SVG_CHARS) out[id] = safe;
    } catch {
      continue; // a cross-origin refusal costs this icon its geometry, not the import
    }
  }
  return out;
}

const MAX_FILL_IMAGE_NODES = 24;
/** A deck gets two image calls per pass — see `hydrateImageFills` for why that is the whole budget. */
const MAX_HYDRATE_NODES = 48;

function collectImageFillNodes(layer: InspectLayer, nodes: ImageNode[] = []): ImageNode[] {
  if (nodes.length >= MAX_FILL_IMAGE_NODES) return nodes;
  // The box travels with the id, because the raster Figma should render depends on how big the layer is — a
  // 48px avatar and a 2400px hero cannot be asked for the same way.
  if (layer.fills?.some(f => f.type === 'IMAGE')) {
    nodes.push({ id: layer.id, width: layer.width, height: layer.height });
  }
  for (const child of layer.children || []) collectImageFillNodes(child, nodes);
  return nodes;
}

async function fetchFillImageUrls(
  fileKey: string,
  nodes: ImageNode[],
  token: string,
  authType: 'oauth' | 'pat'
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  if (nodes.length === 0) return out;
  // 24 ids per request: the buckets above already split icons from photos, and a deck of 24 nodes should cost
  // one call, not three — the images endpoint is Tier-1 rate-limited.
  for (const bucket of bucketImageNodes(nodes, MAX_FILL_IMAGE_NODES)) {
    try {
      const res = await figmaFetch(
        `/images/${encodeURIComponent(fileKey)}?ids=${encodeURIComponent(bucket.ids.join(','))}&format=${bucket.format}&scale=${bucket.scale}&use_absolute_bounds=true`,
        token,
        authType
      );
      if (!res.ok) continue;
      const data = (await res.json()) as { images?: Record<string, string | null> };
      for (const [id, url] of Object.entries(data.images || {})) {
        if (typeof url === 'string' && url.startsWith('https://')) out[id] = url;
      }
    } catch (err) {
      // A photo is still never worth failing an import over — but a rate limit is worth stopping for, because
      // the next bucket would be refused too and each refusal moves the unlock further away.
      if (isFigmaQuotaError(err)) break;
      continue;
    }
  }
  rememberImageUrls(fileKey, out);
  return out;
}

export async function fetchFigmaBundle(opts: {
  fileKey: string;
  nodeId: string;
  fileName?: string;
  pageName?: string;
  canonicalUrl?: string;
  token: string;
  authType?: 'oauth' | 'pat';
  onStage?: (msg: string) => void;
}): Promise<DevReadyBundle> {
  const { fileKey, nodeId, token, authType, onStage } = opts;

  onStage?.('Fetching frame layers from Figma…');
  const nodeRes = await figmaFetch(
    `/files/${encodeURIComponent(fileKey)}/nodes?ids=${encodeURIComponent(nodeId)}`,
    token,
    authType
  );
  const payload = (await nodeRes.json()) as {
    name?: string;
    nodes?: Record<string, { document?: FigmaNode }>;
  };

  const entry = payload.nodes?.[nodeId];
  const doc = entry?.document;
  if (!doc) {
    throw new Error(`Node "${nodeId}" was not found in this Figma file.`);
  }

  const rootBox = doc.absoluteBoundingBox || { x: 0, y: 0, width: 1200, height: 800 };
  const colorSet = new Map<string, number>();
  const radiusSet = new Set<number>();
  const typeSet = new Map<string, TypographySpec>();
  const counter = { count: 0 };

  const root = convertNodeTree(doc, rootBox.x, rootBox.y, 0, counter, colorSet, radiusSet, typeSet);
  if (!root) {
    throw new Error('Selected Figma frame is hidden or empty.');
  }


  const imageFillIds = collectImageFillNodes(root);
  if (imageFillIds.length > 0) {
    onStage?.(`Resolving ${imageFillIds.length} photo fill${imageFillIds.length === 1 ? '' : 's'}…`);
  const vectorNodes = collectVectorNodes(root);
  if (vectorNodes.length) {
    onStage?.(`Fetching ${vectorNodes.length} vector icon${vectorNodes.length === 1 ? '' : 's'}…`);
    const svgs = await fetchVectorSvg(fileKey, vectorNodes, token, authType || 'pat');
    const place = (layer: InspectLayer): void => {
      if (svgs[layer.id]) layer.svg = svgs[layer.id];
      for (const child of layer.children || []) place(child);
    };
    place(root);
  }

    const fillUrls = await fetchFillImageUrls(fileKey, imageFillIds, token, authType || 'pat');
    applyImageUrls(root, fillUrls);
  }

  onStage?.('Rendering high-res preview…');
  const screenshotDataUrl = await fetchScreenshotDataUrl(
    fileKey,
    nodeId,
    token,
    Math.max(1, Math.round(rootBox.width)),
    Math.max(1, Math.round(rootBox.height)),
    authType
  );

  const bgFill = root.fills?.find(f => f.type === 'SOLID' && f.color)?.color;
  const bg = bgFill || (doc.backgroundColor ? rgbaToHex(doc.backgroundColor) : '#FFFFFF');
  const now = new Date().toISOString();
  const truncatedNote =
    counter.count >= MAX_API_NODES
      ? `Large Figma frame optimized to ${MAX_API_NODES.toLocaleString()} layers for 60fps inspection.`
      : undefined;

  const rawBundle: DevReadyBundle = {
    version: 1,
    id: `figma-${fileKey}-${nodeId.replace(/[^A-Za-z0-9]/g, '_')}`,
    name: doc.name || 'Figma Frame',
    fileName: opts.fileName || payload.name || 'Figma File',
    pageName: opts.pageName || 'Figma Import',
    figmaUrl: opts.canonicalUrl || `https://www.figma.com/design/${fileKey}?node-id=${encodeURIComponent(nodeId.replace(':', '-'))}`,
    status: 'ready',
    updatedAt: now,
    source: 'figma-api',
    notes: truncatedNote,
    width: Math.max(1, Math.round(rootBox.width)),
    height: Math.max(1, Math.round(rootBox.height)),
    backgroundColor: bg,
    screenshotDataUrl,
    root,
    tokens: buildExtractedTokens(colorSet, radiusSet, typeSet),
    history: [
      {
        id: `h-import-${Date.now()}`,
        summary: `Imported "${doc.name || 'Frame'}" via Figma URL`,
        status: 'ready',
        timestamp: now,
        rootSnapshot: dropLocalPhotos(root)
      }
    ]
  };

  return validateBundle(rawBundle);
}

/**
 * Layers that were told to hold a photo and still do not have one — the exact set the plugin's lean handoff
 * marks with `{type:'IMAGE'}` and no pixels. `usableImageUrl` is the same gate the canvas applies, so a layer
 * whose URL is already there (too long, unsafe, expired shape) is not "missing" twice over.
 */
export function imageNodesNeedingUrl(root: InspectLayer): ImageNode[] {
  const nodes: ImageNode[] = [];
  const walk = (layer: InspectLayer) => {
    if (layer.fills?.some(f => f && f.type === 'IMAGE') && !usableImageUrl(layer.imageUrl)) {
      nodes.push({ id: layer.id, width: layer.width, height: layer.height });
    }
    for (const child of layer.children || []) walk(child);
  };
  walk(root);
  return nodes;
}

export function imageLayersNeedingUrl(root: InspectLayer): string[] {
  return imageNodesNeedingUrl(root).map(node => node.id);
}

/** The key the photos live under: the bridge's `fileKey`, or one derived from a pasted Figma link — which is how
 *  a deck copied before the key was carried can still be completed. */
export function bundleImageKey(bundle: Pick<DevReadyBundle, 'fileKey' | 'figmaUrl'>): string | null {
  if (bundle.fileKey) return bundle.fileKey;
  if (!bundle.figmaUrl) return null;
  return parseFigmaUrl(bundle.figmaUrl)?.fileKey || null;
}

/**
 * Fetch the photos a lean handoff left behind.
 *
 * Copy-for-Web carries an image fill as a *marker* and never its bytes, because ~15 kB of base64 per photo is
 * exactly what made handoff codes unpasteable. The marker plus the file key is enough to resolve them here, in
 * the user's browser, against Figma's own images endpoint with the credential their file-link import already
 * uses. Nothing is uploaded and nothing is hosted by us: URLs come back from Figma into the local deck, which is
 * then saved to IndexedDB like any other edit — so an offline reload keeps showing them until the URL expires.
 *
 * Chunked, because one oversized `ids=` list turns into a single 400 that would cost every photo in the deck;
 * `onSettled` exists so a 30-photo board paints as they arrive instead of all at the end.
 */
export async function hydrateImageFills(
  root: InspectLayer,
  opts: { fileKey: string; token: string; authType?: 'oauth' | 'pat' },
  onSettled?: (count: number) => void,
  onError?: (reason: string) => void
): Promise<number> {
  if (!opts.fileKey || !opts.token) return 0;
  // Paid for already is free now: URLs Figma returned for this file earlier (this session, this browser) are
  // painted before anything is asked. Without this, every re-save and every "Try again" buys the same photos a
  // second time, and on a Starter plan there is no second time.
  let touched = applyImageUrls(root, recallImageUrls(opts.fileKey, root));
  if (touched) onSettled?.(touched);
  const nodes = imageNodesNeedingUrl(root);
  if (!nodes.length) return touched;
  // Two Tier-1 calls per deck is the budget: 48 photo layers is a screen, and a 100-marker board should cost
  // the rest of the allowance to the deck the user is actually looking at. "Try again" takes the next batch.
  const budget = nodes.slice(0, MAX_HYDRATE_NODES);
  if (budget.length < nodes.length) {
    onError?.(
      `DevReady asks for ${MAX_HYDRATE_NODES} photos at a time to protect your Figma allowance — ${nodes.length - budget.length} still to fetch, press Try again for the next batch`
    );
  }
  for (const bucket of bucketImageNodes(budget, MAX_FILL_IMAGE_NODES)) {
    let urls: Record<string, string>;
    try {
      const res = await figmaFetch(
        `/images/${encodeURIComponent(opts.fileKey)}?ids=${encodeURIComponent(bucket.ids.join(','))}&format=${bucket.format}&scale=${bucket.scale}`,
        opts.token,
        opts.authType
      );
      const data = (await res.json()) as { images?: Record<string, string | null> };
      urls = Object.fromEntries(
        Object.entries(data.images || {}).filter(
          ([, url]) => typeof url === 'string' && (url as string).startsWith('https://')
        ) as [string, string][]
      );
    } catch (err) {
      // A photo is never worth failing a handoff over. But "never worth failing" is not "never worth
      // mentioning": the reason goes to the caller, so a silent 403 cannot look like a design with no photos.
      onError?.(err instanceof Error ? err.message : 'Figma did not answer');
      if (isFigmaQuotaError(err)) break; // every later bucket would be refused as well
      continue;
    }
    rememberImageUrls(opts.fileKey, urls);
    touched += applyImageUrls(root, urls);
    onSettled?.(touched);
  }
  return touched;
}
