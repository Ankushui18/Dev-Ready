/**
 * One colour parser for every code target.
 *
 * `FillSpec.color` is documented as a hex string and both importers (the bridge plugin and the REST
 * client) do produce hex — but the studio also accepts a bundle pasted as JSON, uploaded as a file or
 * decoded from a share link, and a hand-edited or third-party payload says `rgba(13 153 255 / 50%)`
 * or `hsl(210deg 100% 50%)` as often as not. That is where the assumptions show:
 *
 * - a Tailwind arbitrary value cannot contain a space, so `bg-[rgba(0, 0, 0, 0.5)]` splits into four
 *   classes in the `class` attribute and Tailwind generates **no rule at all** — the colour is simply
 *   missing while the same design in the CSS target renders it;
 * - the Compose/Flutter emitters did `0xFF` + `color.replace('#','')`, which produced
 *   `Color(0xFFrgba(0, 0, 0, 0.5))` — not a wrong colour, a Kotlin syntax error;
 * - alpha on a fill was applied only when the string was exactly `#rrggbb`, so a 3-digit, 8-digit or
 *   functional colour lost its opacity in every target.
 *
 * So colours are parsed once, here. `canonicalColor` never guesses: a string it cannot read comes
 * back `null` and each caller decides whether that means "emit the original text, escaped" (CSS,
 * which browsers understand anyway) or "emit nothing" (a compiled language, where a made-up literal
 * is worse than a missing one).
 */

export interface RgbaColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** The handful of CSS keywords a design file actually carries, plus the SVG colour names. */
const NAMED: Record<string, string> = {
  transparent: '#00000000',
  currentcolor: '',
  black: '#000000',
  white: '#ffffff',
  red: '#ff0000',
  lime: '#00ff00',
  green: '#008000',
  blue: '#0000ff',
  yellow: '#ffff00',
  cyan: '#00ffff',
  aqua: '#00ffff',
  magenta: '#ff00ff',
  fuchsia: '#ff00ff',
  gray: '#808080',
  grey: '#808080',
  silver: '#c0c0c0',
  maroon: '#800000',
  navy: '#000080',
  teal: '#008080',
  olive: '#808080',
  purple: '#800080',
  orange: '#ffa500',
  rebeccapurple: '#663399'
};

const clamp255 = (n: number) => Math.min(255, Math.max(0, Math.round(n)));
const clamp1 = (n: number) => Math.min(1, Math.max(0, n));
const hex2 = (n: number) => clamp255(n).toString(16).padStart(2, '0');

function parseAlpha(raw: string): number | null {
  const t = raw.trim();
  if (!t) return 1;
  if (t.endsWith('%')) {
    const p = Number(t.slice(0, -1));
    return Number.isFinite(p) ? clamp1(p / 100) : null;
  }
  const n = Number(t);
  return Number.isFinite(n) ? clamp1(n) : null;
}

function parseChannel(raw: string): number | null {
  const t = raw.trim();
  if (t.endsWith('%')) {
    const p = Number(t.slice(0, -1));
    return Number.isFinite(p) ? (p / 100) * 255 : null;
  }
  const n = Number(t.replace(/deg$/, ''));
  return Number.isFinite(n) ? n : null;
}

/** `hsl(210 100% 50%)` / `hsla(210, 100%, 50%, .5)` → rgb channels. Hue may be a deg/turn/rad angle. */
function hslToRgb(h: number, sPct: number, lPct: number): [number, number, number] {
  const hue = ((h % 360) + 360) % 360;
  const s = clamp1(sPct);
  const l = clamp1(lPct);
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = l - c / 2;
  const seg = Math.floor(hue / 60);
  const rgb = [[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x]][seg % 6];
  return [(rgb[0] + m) * 255, (rgb[1] + m) * 255, (rgb[2] + m) * 255];
}

/** Accepts hex (3/4/6/8), `rgb()`/`rgba()`, `hsl()`/`hsla()`, and the common keywords. Otherwise null. */
export function parseCssColor(input: unknown): RgbaColor | null {
  const raw = String(input ?? '').trim();
  if (!raw) return null;

  if (raw.startsWith('#')) {
    const body = raw.slice(1);
    if (/^[0-9a-fA-F]{3}$/.test(body)) {
      return { r: parseInt(body[0] + body[0], 16), g: parseInt(body[1] + body[1], 16), b: parseInt(body[2] + body[2], 16), a: 1 };
    }
    if (/^[0-9a-fA-F]{4}$/.test(body)) {
      return { r: parseInt(body[0] + body[0], 16), g: parseInt(body[1] + body[1], 16), b: parseInt(body[2] + body[2], 16), a: parseInt(body[3] + body[3], 16) / 255 };
    }
    if (/^[0-9a-fA-F]{6}$/.test(body)) {
      return { r: parseInt(body.slice(0, 2), 16), g: parseInt(body.slice(2, 4), 16), b: parseInt(body.slice(4, 6), 16), a: 1 };
    }
    if (/^[0-9a-fA-F]{8}$/.test(body)) {
      return { r: parseInt(body.slice(0, 2), 16), g: parseInt(body.slice(2, 4), 16), b: parseInt(body.slice(4, 6), 16), a: parseInt(body.slice(6, 8), 16) / 255 };
    }
    return null;
  }

  const lower = raw.toLowerCase();
  if (NAMED[lower] !== undefined) {
    const named = NAMED[lower];
    if (!named) return null; // `currentColor` is not a colour a generator can bake in
    return parseCssColor(named);
  }

  const fn = lower.match(/^(rgba?|hsla?)\(([^()]*)\)$/);
  if (!fn) return null;
  const kind = fn[1];
  const body = fn[2];
  // Modern syntax separates channels with whitespace and alpha with `/`; legacy uses commas.
  const slashAt = body.indexOf('/');
  const alphaRaw = slashAt >= 0 ? body.slice(slashAt + 1) : '';
  const mainRaw = slashAt >= 0 ? body.slice(0, slashAt) : body;
  const parts = mainRaw.split(/[,\s]+/).filter(Boolean);
  if (parts.length < 3) return null;

  let a = alphaRaw ? parseAlpha(alphaRaw) : 1;
  if (a === null) return null;
  if (parts.length >= 4 && !alphaRaw) {
    a = parseAlpha(parts[3]);
    if (a === null) return null;
  }

  if (kind.startsWith('hsl')) {
    const h = Number(String(parts[0]).replace(/deg$/, ''));
    const s = Number(String(parts[1]).replace(/%$/, '')) / 100;
    const l = Number(String(parts[2]).replace(/%$/, '')) / 100;
    if (![h, s, l].every(Number.isFinite)) return null;
    const [r, g, b] = hslToRgb(h, s, l);
    return { r, g, b, a };
  }

  const r = parseChannel(parts[0]);
  const g = parseChannel(parts[1]);
  const b = parseChannel(parts[2]);
  if (r === null || g === null || b === null) return null;
  // `rgb()` channels are 0-255 (or percentages); hue-style numbers would mean a broken string.
  if (r > 255 || g > 255 || b > 255) return null;
  return { r: clamp255(r), g: clamp255(g), b: clamp255(b), a };
}

export interface CanonicalColor extends RgbaColor {
  /** `#rrggbb`, or `#rrggbbaa` when the colour is translucent. */
  hex: string;
  /** `#RRGGBBAA`, uppercase — what React Native and a CSS declaration both accept. */
  hex8Upper: string;
  /** `AARRGGBB` — the literal `Color(0x…)` in Compose and Flutter expects. */
  argbUpper: string;
  /** `rgba(r, g, b, a)` with the alpha rounded to two places. */
  rgba: string;
  /** A string safe to drop into a Tailwind arbitrary value: no spaces, no quotes. */
  tw: string;
}

/**
 * The canonical form of a colour for generated code, or null when the input is not a colour this
 * generator can read. Opaque colours keep the spelling they arrived with (`#0D99FF` stays
 * `#0D99FF`), so files that were already fine come out byte-identical.
 */
export function canonicalColor(input: unknown): CanonicalColor | null {
  const parsed = parseCssColor(input);
  if (!parsed) return null;
  const { r, g, b } = parsed;
  const a = clamp1(parsed.a);
  const raw = String(input ?? '').trim();
  const opaqueHex = `#${hex2(r)}${hex2(g)}${hex2(b)}`;
  const keep = a === 1 && /^#[0-9a-fA-F]{3,8}$/.test(raw) ? raw : opaqueHex;
  const hex = a === 1 ? keep : a === 0 ? '#00000000' : `${opaqueHex}${hex2(a * 255)}`;
  const alphaRounded = Math.round(a * 100) / 100;
  return {
    r,
    g,
    b,
    a,
    hex,
    hex8Upper: `${opaqueHex}${hex2(a * 255)}`.toUpperCase(),
    argbUpper: `${hex2(a * 255)}${hex2(r)}${hex2(g)}${hex2(b)}`.toUpperCase(),
    rgba: `rgba(${clamp255(r)}, ${clamp255(g)}, ${clamp255(b)}, ${alphaRounded})`,
    tw: a === 1 ? hex : `rgba(${clamp255(r)},${clamp255(g)},${clamp255(b)},${alphaRounded})`
  };
}

/** 0-100 for a Tailwind `/NN` opacity modifier, or 100 when the colour is opaque. */
export function colorAlphaPercent(c: CanonicalColor, extraOpacity = 1): number {
  return Math.round(clamp1(c.a * extraOpacity) * 100);
}

/**
 * Anything that has to go inside a Tailwind arbitrary value: a space would end the class in the
 * `class` attribute, so they become underscores, which Tailwind turns back into spaces.
 */
export function twArbitrary(value: string): string {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/["']/g, '')
    .replace(/\s+/g, '_');
}
