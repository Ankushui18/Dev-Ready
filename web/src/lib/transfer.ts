import type { AssetEntry, DevReadyBundle, InspectLayer } from '../types';

const CLIPBOARD_PREFIX = 'DEVREADY1:';

const MAX_TREE_DEPTH = 40;
const MAX_LAYER_NODES = 5000;
const SAFE_SCREENSHOT_RE = /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/i;
const SAFE_HTTP_URL_RE = /^https?:\/\//i;
const UNSAFE_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const SAFE_SVG_TAGS = new Set([
  'svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon',
  'defs', 'lineargradient', 'radialgradient', 'stop', 'clippath', 'mask', 'pattern',
  'title', 'desc', 'symbol', 'use', 'text', 'tspan', 'filter',
  'fegaussianblur', 'feoffset', 'feblend', 'fecolormatrix', 'fecomposite', 'feflood', 'fedropshadow'
]);

const SAFE_SVG_ATTRS = new Set([
  'viewbox', 'width', 'height', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry',
  'd', 'points', 'fill', 'fill-opacity', 'fill-rule', 'clip-rule', 'stroke', 'stroke-width',
  'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray', 'stroke-dashoffset', 'stroke-opacity',
  'stroke-miterlimit', 'opacity', 'transform', 'id', 'class', 'xmlns', 'preserveaspectratio',
  'offset', 'stop-color', 'stop-opacity', 'gradientunits', 'gradienttransform', 'spreadmethod',
  'clip-path', 'mask', 'filter', 'color-interpolation-filters', 'flood-color', 'flood-opacity',
  'stddeviation', 'dx', 'dy', 'in', 'in2', 'mode', 'operator', 'result', 'type', 'values',
  'font-family', 'font-size', 'font-weight', 'text-anchor', 'dominant-baseline', 'letter-spacing',
  'href', 'xlink:href', 'vector-effect', 'shape-rendering'
]);

const SAFE_LOCAL_REF_RE = /^#[A-Za-z0-9_-]+$/;
const UNSAFE_URL_VAL_RE = /url\(\s*["']?(?!#)/i;
const UNSAFE_SCHEME_RE = /(?:javascript|vbscript|data):/i;

/** An ack is a sentence, not a document; 200 of them is already a review nobody read. */
const MAX_REVIEW_ACKS = 200;

function sanitizeSvgRegexFallback(svg: string): string {
  return svg
    .replace(/<(script|foreignObject|iframe|object|embed|style|set|animate|animateTransform|animateMotion|handler|a|image)[\s\S]*?<\/\1>/gi, '')
    .replace(/<(script|foreignObject|iframe|object|embed|meta|link|base|set|animate|animateTransform|animateMotion|a|image)\b[^>]*\/?>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|xlink:href|src)\s*=\s*(?:"[^"]*(?:javascript:|vbscript:|data:|&#|%6a|https?:\/\/)[^"]*"|'[^']*(?:javascript:|vbscript:|data:|&#|%6a|https?:\/\/)[^']*'|[^\s>]*(?:javascript:|vbscript:|data:|https?:\/\/)[^\s>]*)/gi, '');
}

/**
 * Defense-in-depth SVG sanitizer:
 * Uses browser DOMParser + strict tag/attribute allowlist (preventing regex parser-quirk bypasses,
 * script/foreignObject/SMIL/event handlers, and external SSRF/tracking refs), with regex fallback in SSR/Node.
 */
export function sanitizeSvg(svg?: string): string | undefined {
  if (!svg || typeof svg !== 'string') return svg;
  const preCleaned = sanitizeSvgRegexFallback(svg).trim();
  if (!preCleaned) return '';

  if (typeof DOMParser === 'undefined' || typeof XMLSerializer === 'undefined') {
    return preCleaned;
  }

  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(preCleaned, 'image/svg+xml');
    const root = doc.documentElement;
    if (!root || root.tagName.toLowerCase() !== 'svg' || doc.querySelector('parsererror')) {
      return '';
    }

    const walk = (el: Element) => {
      const children = Array.from(el.children);
      for (const child of children) {
        const tag = child.localName.toLowerCase();
        if (!SAFE_SVG_TAGS.has(tag)) {
          child.remove();
          continue;
        }
        walk(child);
      }

      for (const attr of Array.from(el.attributes)) {
        const name = attr.name.toLowerCase();
        const val = attr.value.trim();

        if (name.startsWith('on') || !SAFE_SVG_ATTRS.has(name)) {
          el.removeAttribute(attr.name);
          continue;
        }
        if (name === 'href' || name === 'xlink:href') {
          if (!SAFE_LOCAL_REF_RE.test(val)) {
            el.removeAttribute(attr.name);
          }
          continue;
        }
        if (UNSAFE_SCHEME_RE.test(val) || UNSAFE_URL_VAL_RE.test(val)) {
          el.removeAttribute(attr.name);
        }
      }
    };

    walk(root);
    return new XMLSerializer().serializeToString(root);
  } catch {
    return '';
  }
}

/**
 * Repeated icon markup dominates a handoff payload: a 600-layer list that uses 14 icons 360 times
 * carries 720 copies of those strings. `packSvgTable` keeps one copy of each distinct SVG and points
 * the layers at it, `expandSvgTable` puts them back on import. It is only a wire-format step — a
 * validated bundle looks exactly like it always did — so codegen, the assets tab and the preview are
 * untouched, while the share code and the portable `#b=` link shrink by ~24% on icon-heavy screens.
 */
function packSvgTable(bundle: DevReadyBundle): DevReadyBundle {
  const table: string[] = [];
  const index = new Map<string, number>();
  const ref = (svg: string) => {
    const hit = index.get(svg);
    if (hit !== undefined) return hit;
    index.set(svg, table.length);
    table.push(svg);
    return table.length - 1;
  };

  // Is it worth it? An index costs about 12 bytes a node, and pulling repeated markup out of the tree
  // and into one array also breaks the adjacency gzip was exploiting for free. So pack only when every
  // table entry is pulled in by at least two users AND the bytes saved beat the indices by 3x; a screen
  // of 120 one-off icons then keeps its inline markup (measured: packing that case costs ~26%).
  const uses = new Map<string, number>();
  const queue: Array<Record<string, unknown>> = [bundle.root as unknown as Record<string, unknown>];
  let counted = 0;
  let savedBytes = 0;
  while (queue.length && counted++ < 40000) {
    const node = queue.pop()!;
    if (typeof node.svg === 'string' && node.svg) {
      const hit = uses.get(node.svg);
      if (hit === undefined) {
        uses.set(node.svg, 1);
        savedBytes -= node.svg.length;
      } else {
        uses.set(node.svg, hit + 1);
        savedBytes += node.svg.length;
      }
    }
    if (Array.isArray(node.children)) {
      for (const kid of node.children as Array<Record<string, unknown>>) {
        if (kid && typeof kid === 'object') queue.push(kid);
      }
    }
  }
  for (const a of (Array.isArray(bundle.assets) ? bundle.assets : []) as unknown as Array<Record<string, unknown>>) {
    if (typeof a.svg === 'string' && a.svg) {
      const hit = uses.get(a.svg);
      if (hit === undefined) uses.set(a.svg, 1);
      else {
        uses.set(a.svg, hit + 1);
        savedBytes += a.svg.length;
      }
    }
  }
  let totalUses = 0;
  for (const n of uses.values()) totalUses += n;
  if (!uses.size || totalUses < uses.size * 2 || savedBytes < 36 * totalUses) return bundle;

  // Copy on the way through: the caller keeps its own tree, and a bundle in memory must not lose the
  // markup the code panel and the canvas render from.
  const source = bundle.root as unknown as Record<string, unknown>;
  const root = { ...source };
  const stack: Array<Record<string, unknown>> = [root];
  let guard = 0;
  while (stack.length && guard++ < 20000) {
    const node = stack.pop()!;
    if (typeof node.svg === 'string' && node.svg) {
      node.svgRef = ref(node.svg);
      delete node.svg;
    }
    const kids = Array.isArray(node.children) ? (node.children as Array<Record<string, unknown>>) : undefined;
    if (kids) {
      node.children = kids.map(k => (k && typeof k === 'object' ? { ...k } : k));
      for (const kid of node.children as Array<Record<string, unknown>>) if (kid && typeof kid === 'object') stack.push(kid);
    }
  }
  const assets = Array.isArray(bundle.assets) ? (bundle.assets as unknown as Array<Record<string, unknown>>) : [];
  const packedAssets = assets.map(a => (typeof a.svg === 'string' && a.svg ? { ...a, svgRef: ref(a.svg), svg: undefined } : a));
  const packed = { ...bundle, root: root as unknown as DevReadyBundle['root'], assets: packedAssets as unknown as DevReadyBundle['assets'] };
  return table.length ? { ...packed, svgTable: table } : packed;
}

/**
 * The inverse, run before any other validation so the SVG sanitizer still sees the markup on every
 * layer. Copies instead of mutating: a caller may still be holding the parsed JSON.
 */
function expandSvgTable(obj: Record<string, unknown>): Record<string, unknown> {
  const table = obj.svgTable;
  if (!Array.isArray(table) || !table.length) return obj;
  const lookup = (i: unknown) => (typeof i === 'number' && i >= 0 && i < table.length ? String(table[i]) : undefined);
  const out: Record<string, unknown> = { ...obj };
  delete out.svgTable;
  const stack: Array<Record<string, unknown>> = [];
  if (obj.root && typeof obj.root === 'object') {
    const root = { ...(obj.root as Record<string, unknown>) };
    out.root = root;
    stack.push(root);
  }
  let guard = 0;
  while (stack.length && guard++ < 20000) {
    const node = stack.pop()!;
    const kids = Array.isArray(node.children) ? (node.children as unknown[]) : undefined;
    if (kids) {
      const next = kids.map(k => (k && typeof k === 'object' ? { ...(k as Record<string, unknown>) } : k));
      node.children = next;
      for (const kid of next) if (kid && typeof kid === 'object') stack.push(kid as Record<string, unknown>);
    }
    if (node.svgRef !== undefined) {
      const svg = lookup(node.svgRef);
      delete node.svgRef;
      if (typeof node.svg !== 'string' && svg) node.svg = svg;
    }
  }
  if (Array.isArray(obj.assets)) {
    out.assets = (obj.assets as Array<Record<string, unknown>>).map(a => {
      if (!a || typeof a !== 'object' || a.svgRef === undefined) return a;
      const clone = { ...a };
      const svg = lookup(clone.svgRef);
      delete clone.svgRef;
      if (typeof clone.svg !== 'string' && svg) clone.svg = svg;
      return clone;
    });
  }
  return out;
}

/**
 * Figma's node API writes a colour as `{ r, g, b, a }` with 0–1 channels. The bridge plugin and the REST
 * importer convert to hex, but a hand-written or third-party bundle carries the object shape through
 * untouched — and every consumer reads colours as CSS strings, so one such object was enough to take the
 * whole workspace down (`color.toLowerCase is not a function`). Normalising at the boundary keeps the
 * colour instead of losing it, and fixes it once for all 11 targets instead of per call site.
 */
export function normalizeColorField(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return undefined;
  const c = value as Record<string, unknown>;
  if (typeof c.r !== 'number' || typeof c.g !== 'number' || typeof c.b !== 'number') return undefined;
  if (!Number.isFinite(c.r) || !Number.isFinite(c.g) || !Number.isFinite(c.b)) return undefined;
  const byte = (v: number) => Math.max(0, Math.min(255, Math.round(v >= 0 && v <= 1 ? v * 255 : Math.round(v))));
  const hex = (v: number) => byte(v).toString(16).padStart(2, '0');
  const alpha = typeof c.a === 'number' && Number.isFinite(c.a) && c.a < 1 ? hex(c.a) : '';
  return `#${hex(c.r)}${hex(c.g)}${hex(c.b)}${alpha}`.toUpperCase();
}

const COLOR_KEYS = ['color', 'backgroundColor', 'primaryColor', 'secondaryColor'];
const COLOR_LIST_KEYS = ['fills', 'strokes', 'gradientStops', 'effects'];

/** In-place, on a node this function already copied: strings pass through, channel objects become hex,
 *  anything else that claims to be a colour is dropped rather than shipped to a `.toLowerCase()`. */
function normalizeLayerColors(node: Record<string, unknown>): void {
  for (const key of COLOR_KEYS) {
    if (!(key in node) || node[key] === undefined) continue;
    const css = normalizeColorField(node[key]);
    if (css) node[key] = css;
    else delete node[key];
  }
  for (const key of COLOR_LIST_KEYS) {
    const list = node[key];
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (item && typeof item === 'object') normalizeLayerColors(item as Record<string, unknown>);
    }
  }
}

const TOKEN_CATEGORIES = ['color', 'spacing', 'radius', 'typography', 'shadow'] as const;

/**
 * A token list arrives written four different ways (plugin, REST, Tokens Studio export, by hand) and the
 * UI reads every entry as strings. So validate it here: an entry with no usable name or value is dropped,
 * a colour object under `value` becomes hex, and `category` can only be one the consumers switch on.
 */
function sanitizeTokens(raw: unknown): DevReadyBundle['tokens'] {
  if (!Array.isArray(raw)) return [];
  const out: DevReadyBundle['tokens'] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const src = entry as Record<string, unknown>;
    const name = typeof src.name === 'string' && src.name.trim() ? src.name : undefined;
    const color = normalizeColorField(src.value);
    const value = color ?? (typeof src.value === 'number' || typeof src.value === 'boolean' ? String(src.value) : undefined);
    if (!name || value === undefined) continue;
    const modes: Record<string, string> = {};
    if (src.modes && typeof src.modes === 'object') {
      for (const [mode, modeValue] of Object.entries(src.modes as Record<string, unknown>)) {
        const css = normalizeColorField(modeValue);
        if (css) modes[mode] = css;
        else if (typeof modeValue === 'number') modes[mode] = String(modeValue);
      }
    }
    out.push({
      name,
      value,
      category: (TOKEN_CATEGORIES as readonly string[]).includes(String(src.category))
        ? (src.category as (typeof TOKEN_CATEGORIES)[number])
        : 'color',
      ...(Object.keys(modes).length ? { modes } : {})
    });
  }
  return out;
}

function sanitizeLayerTree(layer: InspectLayer, depth = 0, counter = { n: 0 }): InspectLayer {
  counter.n++;
  const { children: rawChildren, svg: rawSvg, ...rest } = layer;
  const nextSvg = rawSvg ? sanitizeSvg(rawSvg) : undefined;
  const safeX = Number.isFinite(layer.x) ? layer.x : 0;
  const safeY = Number.isFinite(layer.y) ? layer.y : 0;
  const safeW = Number.isFinite(layer.width) && layer.width >= 0 ? layer.width : 0;
  const safeH = Number.isFinite(layer.height) && layer.height >= 0 ? layer.height : 0;
  let nextChildren: InspectLayer[] | undefined;
  if (Array.isArray(rawChildren) && depth < MAX_TREE_DEPTH && counter.n < MAX_LAYER_NODES) {
    nextChildren = [];
    for (const child of rawChildren) {
      if (counter.n >= MAX_LAYER_NODES) break;
      if (child && typeof child === 'object') {
        nextChildren.push(sanitizeLayerTree(child, depth + 1, counter));
      }
    }
  }
  const out = {
    ...rest,
    x: safeX,
    y: safeY,
    width: safeW,
    height: safeH,
    ...(nextSvg !== undefined ? { svg: nextSvg } : {}),
    ...(nextChildren !== undefined ? { children: nextChildren } : {})
  };
  normalizeLayerColors(out as unknown as Record<string, unknown>);
  return out;
}

function sanitizeCodeConnect(raw: unknown): DevReadyBundle['codeConnect'] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: NonNullable<DevReadyBundle['codeConnect']> = Object.create(null);
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (UNSAFE_PROTO_KEYS.has(k) || !v || typeof v !== 'object') continue;
    out[k] = v as NonNullable<DevReadyBundle['codeConnect']>[string];
  }
  return Object.keys(out).length > 0 ? { ...out } : undefined;
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(str: string): Uint8Array {
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function gzipCompress(input: Uint8Array): Promise<Uint8Array> {
  if (typeof CompressionStream === 'undefined') return input;
  const cs = new CompressionStream('gzip');
  // Must attach reader BEFORE writing to avoid backpressure deadlock on payloads > 64 KB
  const readPromise = new Response(cs.readable).arrayBuffer();
  const writer = cs.writable.getWriter();
  await writer.write(input as unknown as BufferSource);
  await writer.close();
  return new Uint8Array(await readPromise);
}

async function gzipDecompress(input: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') return input;
  // Detect gzip magic bytes 1f 8b
  if (input.length < 2 || input[0] !== 0x1f || input[1] !== 0x8b) return input;
  const ds = new DecompressionStream('gzip');
  const readPromise = new Response(ds.readable).arrayBuffer();
  const writer = ds.writable.getWriter();
  await writer.write(input as unknown as BufferSource);
  await writer.close();
  return new Uint8Array(await readPromise);
}

export function validateBundle(raw: unknown): DevReadyBundle {
  if (!raw || typeof raw !== 'object') throw new Error('Invalid bundle format');
  const obj = expandSvgTable(raw as Record<string, unknown>);
  if (obj.version !== 1 || !obj.root || typeof obj.root !== 'object') {
    throw new Error('Unsupported DevReady bundle version (expected v1)');
  }
  const root = obj.root as Record<string, unknown>;
  if (typeof root.id !== 'string' || typeof root.width !== 'number' || typeof root.height !== 'number') {
    throw new Error('Bundle root layer is missing geometry');
  }
  return {
    version: 1,
    id: typeof obj.id === 'string' ? obj.id : `bundle-${Date.now()}`,
    name: typeof obj.name === 'string' ? obj.name : 'Imported Frame',
    fileName: typeof obj.fileName === 'string' ? obj.fileName : undefined,
    // Figma's file keys are alphanumeric; anything else is a paste that was edited in a text editor.
    fileKey: typeof obj.fileKey === 'string' && /^[A-Za-z0-9]{10,64}$/.test(obj.fileKey) ? obj.fileKey : undefined,
    pageName: typeof obj.pageName === 'string' ? obj.pageName : undefined,
    figmaUrl: typeof obj.figmaUrl === 'string' && SAFE_HTTP_URL_RE.test(obj.figmaUrl.trim()) ? obj.figmaUrl.trim() : undefined,
    status: obj.status === 'in-progress' || obj.status === 'done' ? obj.status : 'ready',
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : new Date().toISOString(),
    source:
      obj.source === 'figma-plugin' ||
      obj.source === 'figma-api' ||
      obj.source === 'cloud-link' ||
      obj.source === 'shared-project' ||
      obj.source === 'demo'
        ? obj.source
        : 'file',
    pluginVersion: typeof obj.pluginVersion === 'string' ? obj.pluginVersion : undefined,
    canvasX: typeof obj.canvasX === 'number' && Number.isFinite(obj.canvasX) ? obj.canvasX : undefined,
    canvasY: typeof obj.canvasY === 'number' && Number.isFinite(obj.canvasY) ? obj.canvasY : undefined,
    width: typeof obj.width === 'number' && Number.isFinite(obj.width) && obj.width > 0 ? obj.width : root.width,
    height: typeof obj.height === 'number' && Number.isFinite(obj.height) && obj.height > 0 ? obj.height : root.height,
    backgroundColor: normalizeColorField(obj.backgroundColor) || '#FFFFFF',
    screenshotDataUrl:
      typeof obj.screenshotDataUrl === 'string' && SAFE_SCREENSHOT_RE.test(obj.screenshotDataUrl)
        ? obj.screenshotDataUrl
        : undefined,
    root: sanitizeLayerTree(obj.root as DevReadyBundle['root']),
    tokens: sanitizeTokens(obj.tokens),
    tokenModes: Array.isArray(obj.tokenModes) ? (obj.tokenModes as string[]) : undefined,
    assets: Array.isArray(obj.assets)
      ? (obj.assets as AssetEntry[]).map(a => (a.svg ? { ...a, svg: sanitizeSvg(a.svg) } : a))
      : [],
    notes: typeof obj.notes === 'string' ? obj.notes : undefined,
    checklist: Array.isArray(obj.checklist) ? (obj.checklist as DevReadyBundle['checklist']) : undefined,
    // Accepted review findings travel, because the artefact is what carries them: a link opened on a stranger's
    // laptop has to print "accepted as intentional: <reason>" and not the complaint that was already answered.
    // Sanitised like every other string that arrives from a paste — the reason lands in a markdown file.
    reviewAcks: sanitizeReviewAcks(obj.reviewAcks),
    annotations: Array.isArray(obj.annotations) ? (obj.annotations as DevReadyBundle['annotations']) : undefined,
    devResources: Array.isArray(obj.devResources)
      ? (obj.devResources as DevReadyBundle['devResources'])!.filter(
          r => r && typeof r.url === 'string' && SAFE_HTTP_URL_RE.test(r.url.trim())
        )
      : undefined,
    codeConnect: sanitizeCodeConnect(obj.codeConnect),
    history: Array.isArray(obj.history) ? (obj.history as DevReadyBundle['history']) : undefined,
    measurements: Array.isArray(obj.measurements)
      ? (obj.measurements as DevReadyBundle['measurements'])
      : undefined
  };
}

/**
 * `reviewAcks` were the field this function had no opinion about, which is how a paste gets to decide what the
 * app writes into `HANDOFF.md`: an ack list of 40,000 entries, or a reason string holding markup, or a key that
 * is not a review key. Same caps on both ends of the wire — see `withReviewAck` in `lib/review.ts`, which
 * produces what this accepts.
 */
function sanitizeReviewAcks(raw: unknown): DevReadyBundle['reviewAcks'] {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: NonNullable<DevReadyBundle['reviewAcks']> = [];
  for (const item of raw.slice(0, MAX_REVIEW_ACKS)) {
    if (!item || typeof item !== 'object') continue;
    const a = item as Record<string, unknown>;
    const key = typeof a.key === 'string' ? a.key.slice(0, 160) : '';
    // A key is `review-<name>:<hash>`: shape-checked rather than matched against a list, so a review row can be
    // renamed here without orphaning every ack ever pasted.
    if (!/^review-[a-z0-9-]+:[a-z0-9]+:[a-z0-9]+$/i.test(key) || seen.has(key)) continue;
    const reason = typeof a.reason === 'string' ? a.reason.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 240) : '';
    if (!reason) continue;
    seen.add(key);
    out.push({ key, reason, at: typeof a.at === 'string' ? a.at.slice(0, 40) : undefined });
  }
  return out.length ? out : undefined;
}

/** Validate either a single DevReadyBundle or a multi-artboard devready-pack payload */
export function validateBundles(raw: unknown): DevReadyBundle[] {
  if (Array.isArray(raw)) {
    if (raw.length === 0) throw new Error('Bundle array is empty');
    return raw.slice(0, 24).map(item => validateBundle(item));
  }
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    if (obj.kind === 'devready-pack' && Array.isArray(obj.screens)) {
      if (obj.screens.length === 0) throw new Error('Artboard pack is empty');
      return obj.screens.slice(0, 24).map(item => validateBundle(item));
    }
  }
  return [validateBundle(raw)];
}

/**
 * A copy of the bundle shaped for transfer rather than for the local store. Two fields are dropped:
 *
 * - `history[].rootSnapshot` — a whole extra copy of the layer tree per snapshot, so three of them
 *   triple the payload. Nothing in the studio ever reads it back (the Diff tab works from the live
 *   tree and the QA shot), so on the wire it is pure weight;
 * - `screenshotDataUrl` — a base64 PNG. Raster has already been compressed once, so gzip cannot
 *   shrink it again: the plugin's 2.2 MB ceiling becomes ~3.9 million characters of code, which no
 *   one can paste into Slack, and it is also what pushes the 4 MB cloud-handoff cap.
 *
 * `.devready.json` keeps both — a file has no length limit — and so does the local store.
 */
export function leanShareBundle(bundle: DevReadyBundle, opts: { dropScreenshot?: boolean } = {}): DevReadyBundle {
  const dropScreenshot = Boolean(opts.dropScreenshot);
  const history = bundle.history?.slice(0, 6).map(({ rootSnapshot: _snapshot, ...meta }) => meta);
  const lean: DevReadyBundle = {
    ...bundle,
    history: history?.length ? history : undefined,
    root: dropLocalPhotos(bundle.root)
  };
  if (dropScreenshot) delete lean.screenshotDataUrl;
  return packSvgTable(lean);
}

/**
 * A photo the user uploaded is bytes living inside a layer, and ~350 kB of base64 in a chat-window paste is the
 * exact failure this function exists to prevent. So a transfer keeps the *fact* — the `{type:'IMAGE'}` fill stays,
 * so the other side still knows a photo belongs there — and drops the payload. Figma's own `https://` image urls
 * ride along, because a url costs ~120 characters. A deck *file* (`.devready.json`, the project ZIP) keeps every
 * byte: a file may be a megabyte, a code may not.
 */
export function dropLocalPhotos(layer: InspectLayer): InspectLayer {
  let next = layer;
  if (typeof layer.imageUrl === 'string' && /^data:image\//i.test(layer.imageUrl)) {
    next = { ...layer };
    delete next.imageUrl;
  }
  if (layer.children?.length) {
    const children = layer.children.map(dropLocalPhotos);
    if (children.some((child, i) => child !== (layer.children as InspectLayer[])[i])) next = { ...next, children };
  }
  return next;
}

/** Encode bundle into compact clipboard / hash string: DEVREADY1:<gzip-b64url> */
export async function encodeClipboardBundle(bundle: DevReadyBundle): Promise<string> {
  // The code is meant to be pasted into a chat window, so it carries the inspectable screen —
  // layers, tokens, vectors, code — and never the PNG backdrop or the diff snapshots.
  const raw = new TextEncoder().encode(JSON.stringify(leanShareBundle(bundle, { dropScreenshot: true })));
  const compressed = await gzipCompress(raw);
  return CLIPBOARD_PREFIX + toBase64Url(compressed);
}

/**
 * Whether ⌘V on this page should try to read the clipboard at all.
 *
 * This used to be a `startsWith('DEVREADY1:') || startsWith('{')` check written inline in App, which was
 * stricter than the decoder underneath it — so pasting a DevReady *share link* (which `decodeClipboardOrJsonMany`
 * happily fetches) or an exported array of screens did absolutely nothing, with no message, because the text
 * never reached the code that could explain the failure. One predicate, shared by the paste handler and the
 * decoder, so the two cannot drift apart again.
 */
export function isPasteable(text: string | null | undefined): boolean {
  const trimmed = (text || '').trim();
  if (!trimmed) return false;
  if (trimmed.startsWith(CLIPBOARD_PREFIX) || trimmed.startsWith('{') || trimmed.startsWith('[')) return true;
  return /^https?:\/\/\S+$/i.test(trimmed) && isDevReadyLink(trimmed);
}

/**
 * A URL is only worth reading when something in it says it is ours — a `?s=`/`?p=` id, a `/s/<id>` path, or a
 * fragment carrying a key or a portable bundle — plus the Figma links this app can import. Without that test,
 * every ordinary link you happen to copy while the page has focus would answer with an error toast.
 */
export function isDevReadyLink(text: string): boolean {
  const trimmed = (text || '').trim();
  if (!/^https?:\/\//i.test(trimmed)) return false;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase();
  if (/(^|\.)figma\.com$/.test(host)) return true;
  if (url.searchParams.get('s') || url.searchParams.get('p')) return true;
  if (/^\/s\/[A-Za-z0-9_-]{4,32}$/.test(url.pathname)) return true;
  const hash = new URLSearchParams(url.hash.replace(/^#/, ''));
  return Boolean(hash.get('b') || hash.get('k'));
}

/**
 * The shared-workspace id inside a pasted link, if it has one. A URL is a join request, not a bundle, so
 * the paste handler needs this to route it somewhere that can answer it instead of failing to decode it.
 */
export function workspaceJoinIdFromLink(text: string): string | null {
  const trimmed = (text || '').trim();
  if (!/^https?:\/\/\S+$/i.test(trimmed)) return null;
  try {
    return new URL(trimmed).searchParams.get('p');
  } catch {
    return null;
  }
}

/** Decode DEVREADY1:<gzip-b64url>, a pasted DevReady share URL, or plain JSON (one screen or many). */
export async function decodeClipboardOrJsonMany(text: string): Promise<DevReadyBundle[]> {
  const trimmed = text.trim();
  if (!trimmed) throw new Error('Clipboard is empty');

  // Handle pasted DevReady share URLs (?s=<id>#k=<key> or #b=<bundle>)
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsedUrl = new URL(trimmed);
      const shareId = parsedUrl.searchParams.get('s');
      const hashStr = parsedUrl.hash.replace(/^#/, '');
      const hashParams = new URLSearchParams(hashStr);
      if (shareId) {
        return await loadCloudShareLinks(shareId, hashParams.get('k') || undefined);
      }
      const bParam = hashParams.get('b');
      if (bParam) {
        return await decodeHashBundles(bParam);
      }
    } catch (e) {
      if (e instanceof Error && !/Invalid URL/i.test(e.message)) {
        throw e;
      }
    }
    throw new Error('Paste a DevReady share link, Bridge clipboard copy, or .devready.json.');
  }

  if (trimmed.startsWith(CLIPBOARD_PREFIX)) {
    const payload = trimmed.slice(CLIPBOARD_PREFIX.length);
    const bytes = fromBase64Url(payload);
    const plain = await gzipDecompress(bytes);
    const json = JSON.parse(new TextDecoder().decode(plain));
    return validateBundles(json);
  }
  const json = JSON.parse(trimmed);
  return validateBundles(json);
}

/** Decode DEVREADY1:<gzip-b64url>, a pasted DevReady share URL, OR plain JSON (first screen) */
export async function decodeClipboardOrJson(text: string): Promise<DevReadyBundle> {
  const list = await decodeClipboardOrJsonMany(text);
  return list[0];
}

/**
 * How long a URL a chat client will carry on your behalf. The self-contained `#b=` link holds the whole
 * design, so on a real screen it runs to several thousand characters. That is fine pasted into a browser
 * address bar and quietly fatal in Slack or WhatsApp: Slack caps a message at 40,000 characters, its link
 * preview gives up long before that, and nearly every client soft-wraps a long URL so that the link people
 * click is a *truncated* one. So the portable link is offered only while it is still plausible to send, and
 * past that the app tells you to send the file instead of handing you a monster — a file has no length
 * limit, and it is the same bytes.
 */
export const CHAT_SAFE_URL_CHARS = 8_000;
/** Was 56,000, which is a link nobody can share. Past this the app refuses to build a URL at all. */
export const PORTABLE_URL_MAX_CHARS = 24_000;

/** What to tell someone about the link they are about to paste into a chat window. Kept out of the modal so
 *  the wording is a unit-tested rule rather than three ternaries in JSX. */
export function shareLinkAdvice(
  url: string,
  meta: { durable: boolean; backend: string; strippedScreenshot?: boolean }
): { chars: number; kB: number; tooLongForChat: boolean; note: string } {
  const chars = (url || '').length;
  const tooLongForChat = !meta.durable && chars > CHAT_SAFE_URL_CHARS;
  const size = chars.toLocaleString('en-US');
  let note: string;
  if (meta.durable) {
    note =
      'Short link — the design itself stays in the store until they open it, so nothing here depends on a long URL surviving a chat window.';
  } else if (tooLongForChat) {
    note = `Self-contained, and ${size} characters long. Slack truncates a message at 40,000 characters and most clients break a URL this size into an unclickable piece — paste it into a browser address bar, or send the .devready.json file, which carries the same thing with no length limit.`;
  } else {
    note = `Self-contained: the screen travels inside the URL (${size} characters), so it never expires and needs no storage.${
      meta.strippedScreenshot ? ' The 2× PNG backdrop stayed on your device — Interactive HTML below carries it.' : ''
    } Pasting it into a browser address bar always works; a chat window is the risky one.`;
  }
  return { chars, kB: Math.max(1, Math.round(chars / 1024)), tooLongForChat, note };
}

/** Encode a portable self-contained URL #b=<b64url> bundle (works forever without server storage) */
export async function encodeHashBundle(
  bundle: DevReadyBundle
): Promise<{ hash: string; strippedScreenshot: boolean }> {
  // Snapshots never travel: a URL has to stay short enough for Slack's link preview to survive it.
  const shareable = leanShareBundle(bundle, { dropScreenshot: false });
  const raw = new TextEncoder().encode(JSON.stringify(shareable));
  let compressed = await gzipCompress(raw);
  let hash = toBase64Url(compressed);
  let strippedScreenshot = false;

  // Keep portable URLs compact & browser/Slack-safe by omitting heavy raster PNGs if needed
  // (ArtboardVectorView still renders the full interactive vector screen faithfully!)
  if (hash.length > 28000 && shareable.screenshotDataUrl) {
    const lightBundle: DevReadyBundle = { ...shareable, screenshotDataUrl: undefined };
    compressed = await gzipCompress(new TextEncoder().encode(JSON.stringify(lightBundle)));
    hash = toBase64Url(compressed);
    strippedScreenshot = true;
  }

  if (hash.length > 96000) {
    throw new Error(
      'This screen is too large for a URL link (>96 KB compressed). Use "Download .devready.json" in Share to send it cleanly.'
    );
  }

  return { hash, strippedScreenshot };
}

/** Decode direct URL #b=<b64url> lightweight transfer (1 or many artboards) */
export async function decodeHashBundles(hashParam: string): Promise<DevReadyBundle[]> {
  const bytes = fromBase64Url(hashParam);
  const plain = await gzipDecompress(bytes);
  const json = JSON.parse(new TextDecoder().decode(plain));
  return validateBundles(json);
}

/** Decode direct URL #b=<b64url> lightweight transfer */
export async function decodeHashBundle(hashParam: string): Promise<DevReadyBundle> {
  const list = await decodeHashBundles(hashParam);
  return list[0];
}

/**
 * End-to-End Encrypted 1-Click Share Upload via /api/handoff.
 * - Compresses with gzip
 * - Encrypts with fresh 256-bit AES-GCM key in the browser
 * - Uploads opaque ciphertext to Vercel /api/handoff
 * - Returns shareable URL with the decryption key ONLY in the URL #k=... fragment
 */
export interface SavedShareLink {
  id: string;
  screenId: string;
  screenName: string;
  url: string;
  revokeToken?: string;
  createdAt: string;
  expiresAt?: string;
}

const SHARE_LINKS_KEY = 'devready-active-share-links';

export function getSavedShareLinks(screenId?: string): SavedShareLink[] {
  try {
    const raw = localStorage.getItem(SHARE_LINKS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as SavedShareLink[];
    const now = Date.now();
    const alive = parsed.filter(l => !l.expiresAt || new Date(l.expiresAt).getTime() > now);
    if (alive.length !== parsed.length) {
      localStorage.setItem(SHARE_LINKS_KEY, JSON.stringify(alive));
    }
    return screenId ? alive.filter(l => l.screenId === screenId) : alive;
  } catch {
    return [];
  }
}

export function saveShareLinkRecord(link: SavedShareLink): void {
  try {
    const prev = getSavedShareLinks();
    const next = [link, ...prev.filter(l => l.id !== link.id)].slice(0, 24);
    localStorage.setItem(SHARE_LINKS_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota issues
  }
}

export function removeSavedShareLink(id: string): void {
  try {
    const prev = getSavedShareLinks();
    localStorage.setItem(SHARE_LINKS_KEY, JSON.stringify(prev.filter(l => l.id !== id)));
  } catch {
    // ignore
  }
}

export interface ShareLinkPermissions {
  access?: 'view' | 'comment';
  ttlDays?: 1 | 7 | 30;
  maxViews?: number | null;
}

export interface ShareLinkAuditSummary {
  id: string;
  name: string;
  permissions: { access: string; maxViews: number | null; ttlDays?: number };
  viewCount: number;
  lastAccessedAt: string | null;
  createdAt: string;
  expiresAt: string;
  auditLog: Array<{ event: string; at: string; requestId: string; ipHash: string }>;
  backend: string;
}

export async function createEncryptedShareLink(
  bundle: DevReadyBundle,
  permissions?: ShareLinkPermissions
): Promise<{
  url: string;
  id: string;
  revokeToken?: string;
  expiresAt?: string;
  backend: string;
  /** The row outlives this request (Upstash Redis or Supabase/Postgres), so the short link is real. */
  durable: boolean;
  ttlDays: number;
  encrypted: boolean;
  strippedScreenshot?: boolean;
}> {
  const canEncrypt = typeof crypto !== 'undefined' && Boolean(crypto.subtle);
  // The handoff store caps one payload at 4 MB of base64 ciphertext, and a PNG backdrop alone can
  // eat most of it, so the upload is attempted lean first and without the raster if that is still too
  // big — a link that 413s shares nothing at all.
  const CLOUD_GZIP_BUDGET = 2_900_000;
  let droppedRaster = false;
  let compressed = await gzipCompress(new TextEncoder().encode(JSON.stringify(leanShareBundle(bundle, { dropScreenshot: false }))));
  if (compressed.length > CLOUD_GZIP_BUDGET && bundle.screenshotDataUrl) {
    droppedRaster = true;
    compressed = await gzipCompress(new TextEncoder().encode(JSON.stringify(leanShareBundle(bundle, { dropScreenshot: true }))));
  }
  let envelope: Record<string, unknown>;
  let keyFragment = '';

  const permPayload = permissions
    ? {
        access: permissions.access || 'comment',
        ttlDays: permissions.ttlDays || 7,
        maxViews: permissions.maxViews ?? null
      }
    : undefined;

  if (canEncrypt) {
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ctBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, compressed as unknown as BufferSource);
    const rawKey = new Uint8Array(await crypto.subtle.exportKey('raw', key));
    keyFragment = `#k=${toBase64Url(rawKey)}`;
    envelope = {
      v: 1,
      enc: true,
      name: bundle.name,
      iv: toBase64Url(iv),
      ct: toBase64Url(new Uint8Array(ctBuf)),
      ...(permPayload ? { permissions: permPayload } : {})
    };
  } else {
    envelope = {
      v: 1,
      enc: false,
      name: bundle.name,
      data: toBase64Url(compressed),
      ...(permPayload ? { permissions: permPayload } : {})
    };
  }

  let cloudData: {
    id: string;
    revokeToken?: string;
    expiresAt?: string;
    backend: string;
    durable?: boolean;
    ttlDays: number;
  } | null = null;

  try {
    const res = await fetch('/api/handoff', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(envelope)
    });
    if (res.ok) {
      cloudData = (await res.json()) as {
        id: string;
        revokeToken?: string;
        expiresAt?: string;
        backend: string;
        durable?: boolean;
        ttlDays: number;
      };
    }
  } catch {
    cloudData = null;
  }

  // If the store survives this request — Upstash Redis or Supabase/Postgres — return the short 7-day
  // revocable E2E cloud link. `durable` is what the API now reports; the backend name is checked too so a
  // link created against an older deployment keeps working.
  if (cloudData && (cloudData.durable === true || cloudData.backend === 'upstash' || cloudData.backend === 'supabase')) {
    const url = `${window.location.origin}/?s=${encodeURIComponent(cloudData.id)}${keyFragment}`;
    saveShareLinkRecord({
      id: cloudData.id,
      screenId: bundle.id,
      screenName: bundle.name,
      url,
      revokeToken: cloudData.revokeToken,
      createdAt: new Date().toISOString(),
      expiresAt: cloudData.expiresAt
    });
    return {
      url,
      id: cloudData.id,
      revokeToken: cloudData.revokeToken,
      expiresAt: cloudData.expiresAt,
      backend: cloudData.backend,
      durable: cloudData.durable === true || cloudData.backend === 'upstash' || cloudData.backend === 'supabase',
      ttlDays: cloudData.ttlDays || 7,
      encrypted: canEncrypt,
      strippedScreenshot: droppedRaster
    };
  }

  // Without a durable store (no Supabase/Upstash configured, so e.g. every cold start on Hobby), the only
  // link available is the self-contained #b= one: it never 404s and never expires, but the payload *is* the
  // URL. PORTABLE_URL_MAX_CHARS is what keeps that from turning into a link that cannot be shared at all —
  // the honest failure is "send the file", not "here is 40 kB of URL, good luck".
  const { hash, strippedScreenshot } = await encodeHashBundle(bundle);
  if (hash.length <= PORTABLE_URL_MAX_CHARS) {
    const url = `${window.location.origin}/#b=${hash}`;
    return {
      url,
      id: 'portable',
      backend: 'hash',
      durable: false,
      ttlDays: 0,
      encrypted: false,
      strippedScreenshot
    };
  }

  // Fallback for ultra-massive vector bundles (>56 kB compressed): the row exists, so the short link is
  // still worth offering even though it only survives as long as that serverless instance does.
  if (cloudData) {
    const url = `${window.location.origin}/?s=${encodeURIComponent(cloudData.id)}${keyFragment}`;
    saveShareLinkRecord({
      id: cloudData.id,
      screenId: bundle.id,
      screenName: bundle.name,
      url,
      revokeToken: cloudData.revokeToken,
      createdAt: new Date().toISOString(),
      expiresAt: cloudData.expiresAt
    });
    return {
      url,
      id: cloudData.id,
      revokeToken: cloudData.revokeToken,
      expiresAt: cloudData.expiresAt,
      backend: cloudData.backend,
      durable: false,
      ttlDays: cloudData.ttlDays || 7,
      encrypted: canEncrypt
    };
  }

  throw new Error(
    `This screen would need a ${(hash.length / 1024).toFixed(0)} kB URL, which no chat client will deliver intact. ` +
      'Send the .devready.json file or Interactive HTML below instead — same bytes, no length limit.'
  );
}

/** Fetch owner-only access audit summary for an active cloud share link */
export async function fetchShareLinkAudit(id: string, revokeToken: string): Promise<ShareLinkAuditSummary> {
  const res = await fetch(
    `/api/handoff?id=${encodeURIComponent(id)}&audit=1&token=${encodeURIComponent(revokeToken)}`,
    { cache: 'no-store' }
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error((err as { error?: string }).error || `Audit fetch failed (${res.status})`);
  }
  return (await res.json()) as ShareLinkAuditSummary;
}

/** Revoke a previously created cloud handoff link immediately */
export async function revokeCloudShareLink(id: string, revokeToken: string): Promise<void> {
  const res = await fetch(
    `/api/handoff?id=${encodeURIComponent(id)}&token=${encodeURIComponent(revokeToken)}`,
    { method: 'DELETE' }
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error((err as { error?: string }).error || `Revoke failed (${res.status})`);
  }
  removeSavedShareLink(id);
}

/** Load and decrypt a cloud handoff link (?s=<id> + optional #k=<key>) supporting 1 or many artboards */
export async function loadCloudShareLinks(id: string, keyB64?: string): Promise<DevReadyBundle[]> {
  const res = await fetch(`/api/handoff?id=${encodeURIComponent(id)}`);
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error((err as { error?: string }).error || 'Handoff link expired or not found');
  }
  const record = (await res.json()) as {
    v: number;
    enc: boolean;
    iv?: string;
    ct?: string;
    data?: string;
  };

  let compressed: Uint8Array;
  if (record.enc) {
    if (!keyB64) throw new Error('Missing decryption key in URL fragment (#k=...)');
    if (!record.iv || !record.ct) throw new Error('Encrypted payload is incomplete');
    const rawKey = fromBase64Url(keyB64);
    const key = await crypto.subtle.importKey('raw', rawKey as unknown as BufferSource, 'AES-GCM', false, ['decrypt']);
    const ptBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromBase64Url(record.iv) as unknown as BufferSource },
      key,
      fromBase64Url(record.ct) as unknown as BufferSource
    );
    compressed = new Uint8Array(ptBuf);
  } else {
    if (!record.data) throw new Error('Payload data missing');
    compressed = fromBase64Url(record.data);
  }

  const plain = await gzipDecompress(compressed);
  const parsed = JSON.parse(new TextDecoder().decode(plain));
  return validateBundles(parsed).map(b => ({
    ...b,
    source: b.source === 'figma-plugin' ? 'figma-plugin' : 'cloud-link'
  }));
}

/** Load and decrypt a cloud handoff link (?s=<id> + optional #k=<key>) */
export async function loadCloudShareLink(id: string, keyB64?: string): Promise<DevReadyBundle> {
  const list = await loadCloudShareLinks(id, keyB64);
  return list[0];
}
