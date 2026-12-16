/**
 * The SVG tidy pass, shared by the asset exporter and the code generators.
 *
 * It lives here rather than in `assetExport.ts` because `assetExport.ts` already imports `codegen.ts`, and the
 * inline `<svg>` a generated component emits needs the exact same reduction — the alternative was a circular
 * import between two modules that both run at export time.
 */

/** Namespace prefixes that only ever describe the authoring tool, never the rendering. */
const EDITOR_PREFIXES = ['inkscape', 'sodipodi', 'illustrator', 'photoshop', 'sketch', 'figma', 'xsvg', 'nominal', 'adobergbenterprise', 'graph', 'i', 'adobe', 'dc', 'cc', 'rdf'];

/** Attribute declarations the SVG spec already defaults to — writing them out changes nothing but bytes. */
const ROOT_NOISE_ATTRS = [
  'preserveAspectRatio="xMidYMid meet"',
  'version="1.1"',
  'enable-background new 0 0 0 0',
  'overflow="visible"',
  'style="isolation:isolate"',
  'style="mix-blend-mode:normal"',
  'style="mix-blend-mode:passthrough"'
];

/** `style` declarations that are the initial value, in any order, with any spacing. */
const STYLE_NOISE = /(^|;)\s*(isolation\s*:\s*isolate|mix-blend-mode\s*:\s*(normal|passthrough)|opacity\s*:\s*1|fill-opacity\s*:\s*1|stroke-opacity\s*:\s*1)\s*(?=;|$)/gi;

function roundSvgNumbers(value: string): string {
  return value.replace(/-?\d*\.\d{4,}/g, num => {
    const rounded = Number(num).toFixed(4);
    return rounded.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  });
}

/** UTF-8 byte length, for a manifest that states a size instead of a character count. */
export function svgByteLength(svg: string): number {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(svg).length;
  return svg.length;
}

/**
 * Remove markup an authoring tool left behind, and nothing else.
 *
 * Idempotent by construction: every rule is a removal whose condition is still true after the pass, so running it
 * twice is a no-op — which matters because `collectScreenAssets` dedupes on the tidied string.
 */
export function tidySvgMarkup(rawSvg: string): string {
  let out = (rawSvg || '').trim();
  if (!out) return out;

  // A `<style>` block is CSS, and every rule below matches attribute syntax (`name="value"`), which cannot occur
  // inside a style body — so a CSS length like `1.50px` and a `#id` selector both come through byte-exact. The
  // suite pins that, rather than trusting a placeholder that no pass needed.

  // Editor-only elements and their attributes.
  out = out.replace(/<(?:metadata|sodipodi:namedview|ns:template)[\s\S]*?(?:<\/(?:metadata|sodipodi:namedview|ns:template)>|>)/gi, '');
  // NOTE the group: `(?:a|b|c)` — joining prefixes without it makes each one a top-level alternation, so the
  // trailing `(?::|-)` only ever guards the last entry and a bare letter like `i` deletes itself everywhere in the
  // file (`width` becomes `wdth`). Every attribute in the document corrupts, silently, only when the SVG has one
  // of those prefixes in its list. Pinned by a regression test.
  out = out.replace(new RegExp(`\\s+(?:${EDITOR_PREFIXES.join('|')})(?::|-)[a-zA-Z][\\w-]*\\s*=\\s*(?:"[^"]*"|'[^']*'|[^\\s>]+)`, 'gi'), '');

  // xmlns declarations for prefixes the document never uses (xml/xmlns themselves are reserved and stay).
  out = out.replace(/\s+xmlns:([a-zA-Z][\w-]*)\s*=\s*(?:"[^"]*"|'[^']*')/g, (match, prefix: string) => {
    const pre = String(prefix).toLowerCase();
    if (pre === 'xml') return match;
    const used = new RegExp(`(<|\\s)${prefix}:\\s*[a-zA-Z_-]+\\s*=|<${prefix}:|${prefix}:\\s*[a-zA-Z_-]+\\s*:\\s*[^;}]*[;}\\s]`, 'i');
    return used.test(out) ? match : '';
  });

  // Root-level defaults, written by every exporter and honoured by none of them.
  for (const noise of ROOT_NOISE_ATTRS) {
    const [attrName, ...rest] = noise.split(/[="]/).filter(Boolean);
    const value = rest.join('=').replace(/[=]/g, ' ');
    const pattern = new RegExp(
      `\\s+${attrName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*=\\s*(?:"${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"|'${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}')`,
      'i'
    );
    out = out.replace(pattern, '');
  }

  // `style="…"` reduced to its real declarations; empty then means the attribute goes.
  out = out.replace(/\s+style\s*=\s*(?:"([^"]*)"|'([^']*)')/gi, (_match, dq?: string, sq?: string) => {
    const body = String(dq ?? sq ?? '');
    const kept = body.replace(STYLE_NOISE, '$1').replace(/^(;|,)+/, '').replace(/;+/g, ';').trim().replace(/;$/, '');
    if (kept && kept !== ';') return ` style="${kept.trim().replace(/^;+/, '')}"`;
    return '';
  });

  // Numeric tightening, outside the protected style blocks.
  out = out.replace(/\s([a-zA-Z:-]+)\s*=\s*"([^"]*)"/g, (match, name: string, value: string) => {
    if (/^(href|xlink:href|src|style|class|id|font-family|xml:space|preserveAspectRatio|version|clip-path|mask|filter|fill|stroke|mask-type|systemLanguage|format|xmlns[:a-zA-Z-]*)$/i.test(name)) {
      // `fill`/`stroke` can be `url(#id)` (no decimals) or a colour; a data URI never holds a long decimal.
      if (!/\d*\.\d{4,}/.test(value)) return match;
      if (/^url\(/i.test(value.trim()) || /^#/.test(value.trim())) return match;
    }
    const rounded = roundSvgNumbers(value);
    return rounded === value ? match : ` ${name}="${rounded}"`;
  });

  // Ids nothing points at. A referenced one must stay, and the scan is deliberately broader than it needs to be:
  // over-retaining an id costs a few bytes, under-retaining one deletes a gradient mask and the icon ships black.
  // The catch-all `#name` sweep already covers CSS selectors and quoted hrefs; the two specific scans above it exist
  // for the identifiers it cannot see — an id that starts with a digit (`url(#0paint)`), which is legal in SVG.
  const referenced = new Set<string>();
  for (const m of (rawSvg || '').matchAll(/url\(\s*#([^)\s]+)\s*\)/gi)) referenced.add(m[1]);
  for (const m of (rawSvg || '').matchAll(/\s(?:xlink:)?href\s*=\s*["']#([^"']+)["']/gi)) referenced.add(m[1]);
  for (const m of (rawSvg || '').matchAll(/#([A-Za-z_][\w-]*)/g)) referenced.add(m[1]);
  out = out.replace(/\s+id\s*=\s*"([^"]+)"/g, (match, id: string) => (referenced.has(id) ? match : ''));

  // Between-tag whitespace is not text content — unless the file asked for its spacing to be preserved.
  if (!/xml:space\s*=\s*["']preserve["']/i.test(out)) {
    out = out.replace(/>\s+</g, '><').replace(/>\s+([^<\s][^<]*?)\s+</g, (_m, text: string) => `>${text}<`);
  }

  return out.trim();
}
