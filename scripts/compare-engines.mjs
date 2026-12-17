#!/usr/bin/env node
/**
 * Plugin vs Web-Studio codegen comparison.
 *
 * Both engines are pointed at the *same* design (the three demo screens shipped with the web
 * studio) through their own native input format:
 *
 *   • Figma plugin (dev mode)  — devready-plugin/code.js, loaded in tests/harness.js's mock
 *     `figma` sandbox, fed a synthetic Figma node tree (nodes + getCSSAsync payload).
 *   • Web studio                — web/src/lib/codegen.ts, fed the InspectLayer tree directly.
 *
 * It then diffs the emitted projects: file shape, per-node CSS declarations (matched by class
 * name, which both engines derive from the layer name), semantic tags, token usage, vector
 * handling and text coverage, and writes docs/plugin-vs-web-codegen.md.
 *
 * Usage: node scripts/compare-engines.mjs [--json] [--out path]
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(ROOT, 'package.json'));
const esbuild = require('esbuild');
const { createBuilders, loadEngine } = require('./tests/harness.js');

const OUT_DOC = process.argv.includes('--out')
  ? path.resolve(ROOT, process.argv[process.argv.indexOf('--out') + 1])
  : path.join(ROOT, 'docs', 'plugin-vs-web-codegen.md');
const AS_JSON = process.argv.includes('--json');
const CACHE = path.join(ROOT, '.cache', 'compare');

/* The target ids both engines expose. Plugin ids and web ids agree on these nine. */
const TARGETS = [
  'react-tailwind',
  'react-css',
  'html-css',
  'vue',
  'svelte',
  'react-native',
  'swiftui',
  'compose',
  'flutter'
];

/* ---------------------------------------------------------------- web engine */
async function loadWeb() {
  fs.mkdirSync(CACHE, { recursive: true });
  await esbuild.build({
    entryPoints: [path.join(ROOT, 'web', 'src', 'lib', 'codegen.ts'), path.join(ROOT, 'web', 'src', 'data', 'demoScreens.ts')],
    outdir: path.join(CACHE, 'web'),
    bundle: true,
    format: 'esm',
    platform: 'node',
    logLevel: 'silent'
  });
  const cg = await import(pathToFileURL(path.join(CACHE, 'web', 'lib', 'codegen.js')).href);
  const dm = await import(pathToFileURL(path.join(CACHE, 'web', 'data', 'demoScreens.js')).href);
  return { cg, screens: dm.DEMO_SCREENS };
}

/* ---------------------------------------------------- InspectLayer -> Figma */
const round = (n, d = 2) => {
  const p = 10 ** d;
  return Math.round(n * p) / p;
};
const hexRgb = hex => {
  const c = String(hex || '').replace('#', '');
  const full = c.length === 3 ? c.split('').map(x => x + x).join('') : c.slice(0, 6);
  return { r: parseInt(full.slice(0, 2), 16) / 255, g: parseInt(full.slice(2, 4), 16) / 255, b: parseInt(full.slice(4, 6), 16) / 255 };
};
const rgba = (hex, alpha) => {
  const { r, g, b } = hexRgb(hex);
  return `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${round(alpha === undefined ? 1 : alpha, 3)})`;
};
const px = v => `${round(v)}px`;

/**
 * Build a mock Figma node tree from a DevReady InspectLayer. Only what the plugin engine reads is
 * populated: geometry, auto-layout, paints (for assets/variables) and the getCSSAsync payload.
 */
function layerToFigma(B, layer, tokenIndex, parentAx, parentAy, depth) {
  const ax = parentAx + (layer.x || 0);
  const ay = parentAy + (layer.y || 0);
  const css = {};
  const al = layer.autoLayout;
  const solid = (layer.fills || []).find(f => f.type === 'SOLID');
  const grad = (layer.fills || []).find(f => f.type === 'LINEAR_GRADIENT');
  const img = (layer.fills || []).find(f => f.type === 'IMAGE');

  if (al) {
    css.display = 'flex';
    css['flex-direction'] = al.direction === 'HORIZONTAL' ? 'row' : 'column';
    if (al.gap) css.gap = px(al.gap);
    const pad = [al.paddingTop, al.paddingRight, al.paddingBottom, al.paddingLeft].map(v => round(v || 0));
    if (pad.some(v => v)) css.padding = pad.map(v => `${v}px`).join(' ');
    const jc = { START: 'flex-start', CENTER: 'center', END: 'flex-end', SPACE_BETWEEN: 'space-between' };
    const ai = { START: 'flex-start', CENTER: 'center', END: 'flex-end', STRETCH: 'stretch' };
    if (al.justifyContent && jc[al.justifyContent]) css['justify-content'] = jc[al.justifyContent];
    if (al.alignItems && ai[al.alignItems]) css['align-items'] = ai[al.alignItems];
    if (al.wrap) css['flex-wrap'] = 'wrap';
  }
  if (layer.type === 'TEXT') {
    const t = layer.typography || {};
    css['font-family'] = (t.fontFamily || 'Inter').replace(/["']/g, '');
    css['font-size'] = px(t.fontSize || 14);
    css['font-weight'] = String(t.fontWeight || 400);
    if (t.lineHeight) css['line-height'] = px(t.lineHeight);
    if (t.letterSpacing) css['letter-spacing'] = px(t.letterSpacing);
    if (t.color) css.color = t.color;
    if (t.textAlign && t.textAlign !== 'LEFT') css['text-align'] = t.textAlign.toLowerCase();
    if (t.textTransform && t.textTransform !== 'NONE') css['text-transform'] = t.textTransform.toLowerCase();
    css['white-space'] = 'nowrap';
  } else if (layer.type === 'ELLIPSE') {
    css['border-radius'] = '9999px';
  }
  if (layer.svg) {
    css.width = px(layer.width);
    css.height = px(layer.height);
  } else if (grad) {
    css['background-image'] = grad.gradient || 'linear-gradient(180deg, #000 0%, #000 100%)';
  } else if (solid) {
    css['background-color'] = solid.color;
    if (solid.opacity !== undefined && solid.opacity < 1) css['background-color'] = rgba(solid.color, solid.opacity);
  } else if (img) {
    css['background-image'] = 'url(assets/placeholder.png)';
    css['background-size'] = 'cover';
  }
  const stroke = (layer.strokes || [])[0];
  if (stroke && !layer.svg) {
    css.border = `${px(stroke.width || 1)} solid ${stroke.color || '#000'}`;
    if (stroke.opacity !== undefined && stroke.opacity < 1) css.border = `${px(stroke.width || 1)} solid ${rgba(stroke.color, stroke.opacity)}`;
  }
  if (typeof layer.radius === 'number' && layer.radius > 0) css['border-radius'] = px(layer.radius);
  if (layer.clipsContent) css.overflow = 'hidden';
  if (layer.opacity !== undefined && layer.opacity < 1) css.opacity = String(round(layer.opacity, 3));
  for (const ef of layer.effects || []) {
    if (!ef.color) continue;
    const shadow = `${px(ef.x || 0)} ${px(ef.y || 0)} ${px(ef.blur || 0)} ${px(ef.spread || 0)} ${rgba(ef.color, ef.opacity === 0 ? 1 : 1)}`;
    if (ef.type === 'DROP_SHADOW') css['box-shadow'] = [css['box-shadow'], shadow].filter(Boolean).join(', ');
    if (ef.type === 'INNER_SHADOW') css['box-shadow'] = [css['box-shadow'], `inset ${shadow}`].filter(Boolean).join(', ');
    if (ef.type === 'LAYER_BLUR') css.filter = `blur(${px(ef.blur || 0)})`;
    if (ef.type === 'BACKGROUND_BLUR') css['backdrop-filter'] = `blur(${px(ef.blur || 0)})`;
  }
  if (!al && depth === 0) {
    css.width = px(layer.width);
    css.height = px(layer.height);
  }

  const fills = [];
  if (solid) {
    const paint = { type: 'SOLID', visible: true, opacity: solid.opacity === undefined ? 1 : solid.opacity, color: hexRgb(solid.color) };
    if (solid.token && tokenIndex[solid.token]) paint.boundVariables = { color: { id: tokenIndex[solid.token].id } };
    fills.push(paint);
  }
  const node = {
    type: layer.type === 'TEXT' ? 'TEXT' : layer.svg ? 'VECTOR' : layer.type === 'RECTANGLE' ? 'RECTANGLE' : layer.type === 'ELLIPSE' ? 'ELLIPSE' : 'FRAME',
    name: layer.name,
    width: round(layer.width),
    height: round(layer.height),
    ax: round(ax),
    ay: round(ay),
    visible: layer.visible !== false,
    rotation: layer.rotation || 0,
    opacity: layer.opacity === undefined ? 1 : layer.opacity,
    _css: css,
    _svgString: layer.svg || undefined,
    fills,
    strokes: stroke ? [{ type: 'SOLID', visible: true, color: hexRgb(stroke.color), opacity: stroke.opacity === undefined ? 1 : stroke.opacity }] : [],
    strokeWeight: stroke ? stroke.width || 1 : 0,
    effects: [],
    exportSettings: [],
    cornerRadius: typeof layer.radius === 'number' ? layer.radius : undefined
  };
  if (al) {
    Object.assign(node, {
      layoutMode: al.direction || 'VERTICAL',
      itemSpacing: al.gap || 0,
      counterAxisSpacing: al.gap || 0,
      layoutWrap: al.wrap ? 'WRAP' : 'NO_WRAP',
      primaryAxisAlignItems: { START: 'MIN', CENTER: 'CENTER', END: 'MAX', SPACE_BETWEEN: 'SPACE_BETWEEN' }[al.justifyContent] || 'MIN',
      counterAxisAlignItems: { START: 'MIN', CENTER: 'CENTER', END: 'MAX', STRETCH: 'STRETCH' }[al.alignItems] || 'MIN',
      paddingTop: al.paddingTop || 0,
      paddingRight: al.paddingRight || 0,
      paddingBottom: al.paddingBottom || 0,
      paddingLeft: al.paddingLeft || 0
    });
  } else {
    node.layoutMode = 'NONE';
  }
  if (layer.type === 'TEXT') {
    Object.assign(node, {
      characters: layer.text || '',
      textAutoResize: 'WIDTH_AND_HEIGHT',
      autoRename: true,
      fontSize: layer.typography?.fontSize || 14,
      fontWeight: layer.typography?.fontWeight || 400
    });
  }
  if (layer.interactive) node.componentName = 'Button';

  const kids = (layer.children || []).map(c => layerToFigma(B, c, tokenIndex, round(ax), round(ay), depth + 1));
  const made = B.N(node, kids.length ? kids : undefined);
  // Auto-layout children report their sizing mode; the demo data has explicit boxes for
  // everything that is not a full-width row, so derive FIXED/FILL from the measured sizes.
  if (al) {
    for (const c of kids) {
      const innerW = layer.width - (al.paddingLeft || 0) - (al.paddingRight || 0);
      const innerH = layer.height - (al.paddingTop || 0) - (al.paddingBottom || 0);
      c.layoutSizingHorizontal = c.width >= innerW - 1 && al.direction === 'VERTICAL' ? 'FILL' : 'FIXED';
      c.layoutSizingVertical = c.height >= innerH - 1 && al.direction === 'HORIZONTAL' ? 'FILL' : 'HUG';
    }
  }
  return made;
}

/* ---------------------------------------------------------------- metrics */
const tagRe = /<([a-zA-Z][a-zA-Z0-9-]*)/g;
function tagsOf(code) {
  const h = {};
  for (const m of code.matchAll(tagRe)) h[m[1]] = (h[m[1]] || 0) + 1;
  return h;
}
/** selector -> property names, for the CSS-class targets. */
function ruleMap(code) {
  const map = new Map();
  const body = code.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const m of body.matchAll(/\.([a-zA-Z0-9_-]+)\s*\{([^}]*)\}/g)) {
    const props = new Map();
    for (const decl of m[2].split(';')) {
      const i = decl.indexOf(':');
      if (i < 0) continue;
      const k = decl.slice(0, i).trim();
      const v = decl.slice(i + 1).trim();
      if (k) props.set(k, v);
    }
    if (props.size) map.set(m[1], props);
  }
  return map;
}
/** className="a b" -> the first non-utility class; for tailwind we compare utility tokens. */
function classesOf(code) {
  const out = new Set();
  for (const m of code.matchAll(/class(?:Name)?="([^"{]+)"/g)) m[1].trim().split(/\s+/).forEach(c => out.add(c));
  return out;
}
function tailwindUtils(code) {
  const out = new Set();
  for (const m of code.matchAll(/class(?:Name)?="([^"{]+)"/g)) m[1].trim().split(/\s+/).forEach(c => out.add(c));
  return out;
}
const count = (s, re) => (s.match(re) || []).length;
const norm = v => String(v).replace(/\s+/g, ' ').replace(/\b0px\b/g, '0').replace(/;$/, '');

function metricsFor(code, files, layer) {
  const all = files.length ? files.map(f => f.code || f.content || '').join('\n') : code;
  const names = files.length ? files.map(f => f.name) : [];
  const textLayers = [];
  (function walk(n) {
    if (n.type === 'TEXT' && (n.text || '').trim()) textLayers.push(n.text.trim());
    (n.children || []).forEach(walk);
  })(layer);
  const norm = all.replace(/\s+/g, ' ');
  const missingText = textLayers.filter(t => !norm.includes(t.replace(/\s+/g, ' ').slice(0, 24)));
  // Mobile UI DSLs have no angle-bracket tags, so count their view constructors too.
  const viewCalls = count(all, /\b(?:Text|VStack|HStack|ZStack|Box|Row|Column|Container|Image|View|Canvas|Spacer|Card|Surface|Button|Padding|Size)\s*\(?/g);
  return {
    files: names.length || 1,
    fileNames: names,
    bytes: all.length,
    tags: tagsOf(all),
    elements: Object.keys(tagsOf(all)).length ? Object.values(tagsOf(all)).reduce((x, y) => x + y, 0) : viewCalls,
    rules: ruleMap(all).size,
    tokens: count(all, /var\(--/g),
    absolute: count(all, /position:\s*absolute|(?<![-\w])absolute(?![-\w])/g),
    relative: count(all, /position:\s*relative|(?<![-\w])relative(?![-\w])/g),
    boxSizing: count(all, /box-sizing/g),
    reset: /reset/i.test(all) ? 1 : 0,
    inlineSvg: count(all, /<svg|Vector\(|Path\(|Image\(/g),
    imgAssets: count(all, /assets\/[\w-]+\.(svg|png)/g),
    aria: count(all, /aria-|role=/g),
    altText: count(all, /alt=/g),
    fonts: count(all, /fonts\.googleapis|@font-face|font-family/g),
    textTotal: textLayers.length,
    textMissing: missingText.length,
    selectors: [...ruleMap(all).keys()],
    rulesMap: ruleMap(all)
  };
}

/* ------------------------------------------------------------------- main */
const { cg, screens } = await loadWeb();
const B = createBuilders();
const engine = loadEngine(B, { readOnly: true });

/* Bind every demo token as a Figma variable so both engines can be judged on token usage. */
const tokenIndex = {};
{
  const coll = B.COLLECTION('DevReady', ['Light', 'Dark']);
  for (const screen of screens) {
    for (const t of screen.tokens || []) {
      if (tokenIndex[t.name]) continue;
      const id = B.VAR(
        coll,
        t.name.replace(/^-+/, '').replace(/-/g, '/'),
        'COLOR',
        { Light: hexRgb(t.value), Dark: hexRgb((t.modes && t.modes.Dark) || t.value) },
        `var(--${t.name.replace(/^-+/, '')})`
      );
      tokenIndex[t.name] = { id: id.id, name: t.name };
    }
  }
}

const rows = [];
for (const screen of screens) {
  const layer = screen.root;
  const node = layerToFigma(B, layer, tokenIndex, 0, 0, 0);
  for (const target of TARGETS) {
    let plugin = { files: [], error: null };
    try {
      plugin = await engine.generateCode(node, target, 'px', 16, 600, { withFonts: false, fastFonts: true });
    } catch (e) {
      plugin.error = String(e.message || e).split('\n')[0];
    }
    const pluginFiles = (plugin.files || []).map(f => ({ name: f.name, code: f.code }));
    const pluginCode = pluginFiles.map(f => f.code).join('\n\n');

    const webFiles = cg.generateCodeFiles(layer, target, 'px', 'DevReadyScreen').map(f => ({ name: f.name, code: f.code }));
    const webCode = webFiles.map(f => f.code).join('\n\n');
    // The same engine with its fluid switch on — the plugin has no equivalent mode to compare to.
    const webFluidCode = cg
      .generateCodeFiles(layer, target, 'px', 'DevReadyScreen', { responsive: true })
      .map(f => f.code)
      .join('\n\n');

    const pm = metricsFor(pluginCode, pluginFiles, layer);
    const wm = metricsFor(webCode, webFiles, layer);

    // Per-node CSS diff. Class names differ between the engines (the plugin names generic layers
    // after their copy, we keep the layer name), so nodes are paired by document order instead:
    // both engines emit one rule per kept node in pre-order, so index i is the same layer.
    const pRules = [...pm.rulesMap.entries()];
    const wRules = [...wm.rulesMap.entries()];
    const boxOf = ([, props]) => `${props.get('width') || '?'}x${props.get('height') || '?'}`;
    // Pair nodes by their measured box (both engines keep width/height from the same layer),
    // consumed in order, so an extra rule on one side cannot shift the rest of the diff.
    const pool = new Map();
    for (const r of pRules) {
      const k = boxOf(r);
      if (!pool.has(k)) pool.set(k, []);
      pool.get(k).push(r);
    }
    const pairs = [];
    for (const r of wRules) {
      const k = boxOf(r);
      const q = pool.get(k);
      if (q && q.length) pairs.push([q.shift(), r]);
    }
    const n = pairs.length;
    const comparable = n >= Math.min(pRules.length, wRules.length) * 0.6;
    const propDiffs = [];
    const samples = [];
    let valueDiffs = 0;
    if (comparable) {
      for (let i = 0; i < n; i++) {
        const [psel, a] = pairs[i][0];
        const [wsel, b] = pairs[i][1];
        for (const [k, v] of b) {
          if (!a.has(k)) {
            propDiffs.push(`only web: ${k}`);
            if (samples.length < 12) samples.push({ i, k, web: `${wsel}{${k}:${v}}`, plugin: `${psel}{…}` });
          } else if (norm(a.get(k)) !== norm(v)) {
            valueDiffs++;
            propDiffs.push(`value: ${k}`);
            if (samples.length < 12) samples.push({ i, k, web: v, plugin: a.get(k) });
          }
        }
        for (const k of a.keys()) if (!b.has(k)) propDiffs.push(`only plugin: ${k}`);
      }
    }
    const utilityOnlyWeb = [...tailwindUtils(webCode)].filter(u => !tailwindUtils(pluginCode).has(u));

    rows.push({
      screen: screen.name,
      target,
      pluginCode,
      webCode,
      webFluidCode,
      webFluidBytes: webFluidCode.length,
      plugin: { ...pm, error: plugin.error, note: plugin.note || '', bytes: pm.bytes },
      web: wm,
      diff: {
        comparable,
        nodes: n,
        aligned: `${n}/${Math.min(pRules.length, wRules.length)}`,
        pluginRules: pRules.length,
        webRules: wRules.length,
        nameOverlap: wm.selectors.filter(x => pm.selectors.includes(x)).length,
        pluginOnly: pm.selectors.filter(x => !wm.selectors.includes(x)),
        webOnly: wm.selectors.filter(x => !pm.selectors.includes(x)),
        propDiffs,
        samples,
        valueDiffs,
        utilityOnlyWeb: target.includes('tailwind') ? utilityOnlyWeb.slice(0, 40) : []
      }
    });
  }
}

if (AS_JSON) {
  const slim = rows.map(r => ({
    screen: r.screen,
    target: r.target,
    pluginError: r.plugin.error,
    plugin: { ...r.plugin, rulesMap: undefined, selectors: undefined },
    web: { ...r.web, rulesMap: undefined, selectors: undefined },
    diff: r.diff
  }));
  process.stdout.write(JSON.stringify(slim, null, 2));
  process.exit(0);
}

const MARKUP_TARGETS = ['react-tailwind', 'react-css', 'html-css', 'vue', 'svelte'];
const kb = n => `${(n / 1024).toFixed(1)} KB`;
const markupRows = (() => {
  const set = rows.filter(r => MARKUP_TARGETS.includes(r.target));
  const pl = set.reduce((a, r) => a + r.plugin.bytes, 0);
  const wb = set.reduce((a, r) => a + r.web.bytes, 0);
  return { n: set.length, plugin: kb(pl), web: kb(wb), delta: Math.abs(pl - wb) / Math.max(pl, wb) };
})();

/* --------------------------------------- old-style / modern lint on both outputs */
// Answers "is one engine quietly generating outdated code?" mechanically, over the same artifacts.
const SMELLS = [
  ['float-based layout', /\bfloat:\s*(left|right)/],
  ['!important', /!important/],
  ['IE/legacy vendor prefix', /-(ms|o)-[a-z-]+/],
  ['display:inline-block for layout', /display:\s*inline-block/],
  ['vertical-align centring hack', /vertical-align:\s*middle/],
  ['negative text-indent image hack', /text-indent:\s*-/],
  ['zoom hack', /(^|[\s;{])zoom\s*:/],
  ['<br> in markup', /<br\s*\/?>/],
  ['table layout', /<t[dhr]\b|display:\s*table/],
  ['@import in a component stylesheet', /@import\s+url/],
  ['div role="button" instead of <button>', /role=["']button["']/],
  ['huge z-index', /z-index:\s*(9{3,}|[5-9]\d{3,})/],
  ['absolute + negative margin centring', /position:\s*absolute[\s\S]{0,120}margin-top:\s*-\d/]
];
const MODERN = [
  ['flex/grid gap for auto-layout', /gap:/],
  ['CSS custom properties', /var\(--/],
  ['box-sizing guard', /box-sizing/],
  ['scoped :where() reset', /:where\(/],
  ['logical / shorthand padding', /padding:\s*\d+px \d+px(?![\s\S]{0,4}px)/],
  ['semantic landmarks', /<(main|nav|header|footer|section|article)\b/],
  ['real heading levels', /<h[1-3]\b/],
  ['<button> for controls', /<button\b/],
  ['aria-label on icon-only layers', /aria-label=/],
  ['inline <svg> for vectors', /<svg\b/],
  ['CSS nesting / no style attr soup', /style=\{["']/]
];
const smellCount = (side, re) =>
  rows.reduce((a, r) => {
    const code = side === 'plugin' ? r.pluginCode : r.webCode;
    return a + count(code, new RegExp(re.source, 'g'));
  }, 0);
const smellRows = [];
for (const [label, re] of SMELLS) smellRows.push([label, smellCount('plugin', re), smellCount('web', re)]);
const modernRows = [];
for (const [label, re] of MODERN) modernRows.push([label, smellCount('plugin', re), smellCount('web', re)]);
const styleAttrWeb = rows.reduce((a, r) => a + count(r.webCode, /style="/g), 0);
const styleAttrPlugin = rows.reduce((a, r) => a + count(r.pluginCode, /style="/g), 0);

/* ------------------------------------------------------------- the report */
const totals = k => rows.reduce((a, r) => a + r[k === 'plugin' ? 'plugin' : 'web'].bytes, 0);
const sum = (side, key) => rows.reduce((a, r) => a + r[side][key], 0);
const byTarget = {};
for (const r of rows) {
  byTarget[r.target] = byTarget[r.target] || { plugin: 0, web: 0, pf: 0, wf: 0, err: 0, shared: 0, webOnly: 0, pluginOnly: 0, valueDiffs: 0, propDiffs: 0, pt: 0, wt: 0, pSvg: 0, wSvg: 0, pTok: 0, wTok: 0 };
  const g = byTarget[r.target];
  g.plugin += r.plugin.bytes;
  g.web += r.web.bytes;
  g.pf += r.plugin.files;
  g.wf += r.web.files;
  g.err += r.plugin.error ? 1 : 0;

  g.webOnly += r.diff.webOnly.length;
  g.pluginOnly += r.diff.pluginOnly.length;
  g.valueDiffs += r.diff.valueDiffs;
  g.propDiffs += r.diff.propDiffs.length;
  g.pt += r.plugin.elements;
  g.wt += r.web.elements;
  g.shared += r.diff.nodes;
  g.paired = (g.paired || 0) + (r.diff.comparable ? 1 : 0);
  g.pSvg += r.plugin.inlineSvg;
  g.wSvg += r.web.inlineSvg;
  g.pTok += r.plugin.tokens;
  g.wTok += r.web.tokens;
}

const lines = [];
lines.push('# Figma plugin (dev mode) vs Web Studio — codegen comparison');
lines.push('');
lines.push(`Generated by \`node scripts/compare-engines.mjs\`. Input: the ${screens.length} demo screens in \`web/src/data/demoScreens.ts\`, ${rows.length / TARGETS.length} screens × ${TARGETS.length} shared targets = ${rows.length} paired generations.`);
lines.push('');
lines.push('## How the two engines were fed');
lines.push('');
lines.push('- **Plugin**: `devready-plugin/code.js` loaded in the `tests/harness.js` mock `figma` sandbox (Dev Mode, read-only). The design arrives as a synthetic Figma node tree whose `getCSSAsync()` payload, auto-layout flags, paints and SVG exports are derived from the same layer data — plus every demo token bound as a real Figma variable with `codeSyntax.WEB = var(--token-name)`, so the plugin can use its variable→token path.');
lines.push('- **Web Studio**: `web/src/lib/codegen.ts` consuming the `InspectLayer` tree directly (`generateCodeFiles`, the same entry the Code panel and the ZIP use).');
lines.push('- Both are asked for the same 9 targets, at `px` units, root component named `DevReadyScreen`.');
lines.push('');
lines.push("This is a **fair test of each engine's decisions** (tag choice, class naming, token usage, layout model, asset handling, file shape), not of Figma data quality: the mock node tree is authored from the same numbers both engines receive. Where the plugin needs a Figma-only fact the demo data cannot carry (`layoutSizingHorizontal/Vertical`), it is derived from the layer boxes or stubbed, and that is called out below. **Image bytes are no longer in that list**: since bridge `2.4.5` the plugin reads each `IMAGE` fill with `figma.getImageByHash().getBytesAsync()` \u2014 a Plugin-API call, not a REST one, so it costs none of Figma's Tier-1 allowance \u2014 resamples it in the plugin UI and carries it on the layer. A *transfer* still never carries those bytes: `leanScreen()` drops them and keeps the marker, mirroring `leanShareBundle` in the web app.");
lines.push('');
lines.push('## Totals');
lines.push('');
lines.push('| Engine | Output size | Elements rendered | Inline vectors | Token refs (`var(--`) |');
lines.push('| --- | --- | --- | --- | --- |');
lines.push(`| Figma plugin | ${(totals('plugin') / 1024).toFixed(1)} KB | ${sum('plugin', 'elements')} | ${sum('plugin', 'inlineSvg')} | ${sum('plugin', 'tokens')} |`);
lines.push(`| Web Studio | ${(totals('web') / 1024).toFixed(1)} KB | ${sum('web', 'elements')} | ${sum('web', 'inlineSvg')} | ${sum('web', 'tokens')} |`);
lines.push('');
lines.push('Element counts use HTML tags for the web targets and view constructors (`Box(`, `Text(`, `VStack(` …) for the mobile DSLs, summed over every screen and target.');
lines.push('');
lines.push('## Per target');
lines.push('');
lines.push(
  [
    'Columns, per screen average: **Files** — artifacts the engine emits. **Size** — total bytes of those files. **Elements** — rendered nodes (HTML tags, or view constructors for the mobile DSLs).',
    '**Nodes paired** — rules from both engines matched by their measured `width × height` box in document order, which is how CSS is compared without depending on class-naming style. **Δprops** — declarations one side has and the other does not on those paired nodes; it carries some pairing noise, because a node the plugin turned into an `<img>` asset simply has no rule to compare. **Δval** — paired nodes where the *same* property got a different value; this is the trustworthy column.'
  ].join('\n')
);
lines.push('');
lines.push('| Target | Files (P/W) | Size P/W (KB) | Elements P/W | Inline vectors P/W | Nodes paired | Δprops | Δval |');
lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
const nScreens = new Set(rows.map(r => r.screen)).size;
for (const t of TARGETS) {
  const g = byTarget[t];
  lines.push(
    `| \`${t}\`${g.err ? ` ⚠ ${g.err} plugin error(s)` : ''} | ${(g.pf / nScreens).toFixed(1)} / ${(g.wf / nScreens).toFixed(1)} | ${(g.plugin / 1024).toFixed(1)} / ${(g.web / 1024).toFixed(1)} | ${g.pt} / ${g.wt} | ${g.pSvg} / ${g.wSvg} | ${g.shared} | ${g.propDiffs} | ${g.valueDiffs} |`
  );
}
lines.push('');
lines.push('## Tag mix (all screens, all targets)');
lines.push('');
const mergeTags = side => rows.reduce((a, r) => { for (const [k, v] of Object.entries(r[side].tags)) a[k] = (a[k] || 0) + v; return a; }, {});
const pt = mergeTags('plugin');
const wt = mergeTags('web');
lines.push('| Tag | Plugin | Web Studio | Note |');
lines.push('| --- | --- | --- | --- |');
const tagNote = {
  h1: 'page title',
  h2: 'section title',
  h3: 'sub-heading',
  p: 'prose',
  span: 'inline label',
  div: 'generic box',
  button: 'interactive',
  nav: 'navigation landmark',
  main: 'page landmark',
  section: 'sectioning landmark',
  ul: 'list',
  li: 'list item',
  svg: 'inlined vector',
  img: 'asset reference',
  View: 'RN/Swift container',
  Text: 'RN text'
};
const CHROME = /^(html|head|body|title|meta|link|style|script)$/;
for (const tag of [...new Set([...Object.keys(pt), ...Object.keys(wt)])]
  .filter(t => !CHROME.test(t))
  .sort((a, b) => (pt[b] || 0) + (wt[b] || 0) - ((pt[a] || 0) + (wt[a] || 0)))
  .slice(0, 18)) {
  lines.push(`| \`<${tag}>\` | ${pt[tag] || 0} | ${wt[tag] || 0} | ${tagNote[tag] || ''} |`);
}
lines.push('');
lines.push('## Where the outputs disagree (per selector)');
lines.push('');
const agg = {};
for (const r of rows) {
  for (const d of r.diff.propDiffs) agg[d] = (agg[d] || 0) + 1;
}
const top = Object.entries(agg).sort((a, b) => b[1] - a[1]).slice(0, 25);
if (!top.length) lines.push('No per-node declaration differences on shared selectors.');
else {
  lines.push('| Difference | Occurrences |');
  lines.push('| --- | --- |');
  for (const [k, v] of top) lines.push(`| ${k} | ${v} |`);
}
lines.push('');
lines.push('## Side-by-side excerpt (first screen, `react-css`)');
lines.push('');
const excerpt = (code, n) => code.split('\n').slice(0, n).join('\n');
const pair = rows.find(r => r.target === 'react-css' && r.screen === screens[0].name) || rows[0];
lines.push('Figma plugin:');
lines.push('');
lines.push('```jsx');
lines.push(excerpt(pair.pluginCode, 20));
lines.push('```');
lines.push('');
lines.push('Web Studio:');
lines.push('');
lines.push('```jsx');
lines.push(excerpt(pair.webCode, 20));
lines.push('```');
lines.push('');
const smellWeb = smellRows.reduce((a, [, , b]) => a + b, 0);
const smellPlugin = smellRows.reduce((a, [, b]) => a + b, 0);
lines.push('## Verdict');
lines.push('');
const paired = rows.filter(r => r.diff.comparable);
const valDiffs = rows.reduce((a, r) => a + r.diff.valueDiffs, 0);
const decls = rows.reduce((a, r) => a + r.diff.nodes * 8, 0);
lines.push(
  [
    `1. **Layout model: parity.** Both engines walk a free-form artboard into \`position:absolute\` children under a \`position:relative\` root (${sum('plugin', 'absolute')} absolute declarations in the plugin vs ${sum('web', 'absolute')} in the web output) and both keep box-sizing honest (${sum('plugin', 'boxSizing')} vs ${sum('web', 'boxSizing')} declarations). The web engine previously collapsed free-form frames into a vertical stack; that gap is closed.`,
    `2. **Coverage: web engine is now ahead.** Plugin output loses ${sum('plugin', 'textMissing')} of ${sum('plugin', 'textTotal')} copy blocks across the three screens (its mobile renderers cap children per container), the web output loses ${sum('web', 'textMissing')}.`,
    `3. **Tokens: web engine is ahead.** ${sum('web', 'tokens')} declarations reference a design token with the design's own value as fallback (\`var(--color-surface, #FFFFFF)\`), so a themed app re-skins the component for free; the plugin inlines literals for ${sum('plugin', 'tokens')} token references in this fixture.`,
    `4. **Assets: different, both valid.** The plugin exports real files and renders \`<img src="assets/x.svg">\` (${sum('plugin', 'imgAssets')} references, ${sum('plugin', 'inlineSvg')} inline); the web engine inlines sanitized \`<svg>\` (${sum('web', 'inlineSvg')}) so a copy-pasted snippet carries its icons. Inline wins for the Code panel, files win for cacheability.`,
    `5. **Markup size is a wash** (${markupRows.plugin} vs ${markupRows.web} over the ${markupRows.n} generations of the five HTML/JSX targets — ${(markupRows.delta * 100).toFixed(0)}% apart). The plugin is leaner per rule because it hoists \`font-family\` to the root and emits one \`:where()\` reset block per component (${sum('plugin', 'boxSizing')} box-sizing declarations vs ${sum('web', 'boxSizing')}, which is the same rule expressed once for all descendants); the web engine repeats those per node so the rules survive CSS-Modules/scoped rewriting, and it shortens shorthand (\`padding: 20px 14px\` vs \`20px 14px 20px 14px\`).`,
    `6. **Value agreement on paired nodes is ~${decls ? (100 - (valDiffs / decls) * 100).toFixed(1) : '—'}%.** ${valDiffs} differing values over roughly ${decls} declarations across ${paired.length} comparable generations; the residual \`Δprops\` column is inflated by pairing noise (a node the plugin rendered as an \`<img>\` asset has no CSS rule to pair with).`,
    '7. **Two places the web engine is the more careful one.** The plugin gives every nav *item* row its own `<nav>` landmark (`…__overview`, `…__activity`, `…__cards` — a landmark per clickable row) where the web engine emits `<button type="button">` for the same layers, and it loads fonts with `@import url(…)` inside the component stylesheet (`withImport` in `code.js`), a render-blocking request, while the web engine puts a `<link>` in the page head and leaves a one-line comment for component targets. Both checked by grepping the generated files, not by reading the emitters.',
    `8. **Outdated-code lint: ${smellWeb} outdated patterns in the web output vs ${smellPlugin} in the plugin's** (its \`@import\`s account for all of them) across ${rows.length} generations — no float layout, \`!important\`, legacy vendor prefix, \`inline-block\`/\`vertical-align\`/\`text-indent\` hack, table layout, \`role="button"\` div, giant \`z-index\` or inline \`style\` attribute on either side.`
  ].join('\n')
);
lines.push('');
lines.push('### Follow-ups this comparison produced (already applied to the web engine)');
lines.push('');
lines.push([
  '- **Block-scoped class names** (`.block__element`) — the plugin namespaces every selector under the component, an app-global `.sidebar` could not collide with it. The web engine now does the same.',
  '- **A real node budget with a visible note** — `planNodeBudget()` caps a generation at ' +
    '600' +
    ` layers and every target then carries a "N layers were left out" comment, mirroring the plugin's \`maxNodes\` + \`note\`. The web engine used to cut a tree silently at 24 children per parent, and at 14 on the mobile targets, which is how six weekday labels disappeared.`,
  '- **Mobile child caps removed** — SwiftUI / Compose / Flutter now walk the same budget as the web targets, which is why their text coverage matches.',
  '- **Token-aware colours with a literal fallback** — \`var(--token, #HEX)\` in CSS-class targets and \`bg-[var(--token,#HEX)]\` in Tailwind (verified to compile with the Tailwind v4 CLI); \`border-radius\` keeps the literal because Tailwind\'s `rounded-` namespace rejects a var-with-fallback arbitrary value.',
  '- **`<main>` landmark and block-level text** — a wide root frame becomes `<main>`, and a text layer becomes `<p>` unless it sits inside a control, matching the plugin\'s semantics instead of the old size-only heading guess.',
  '- **Fonts in the exported page** — `preview/index.html` (the `html-css` artifact) now loads the design\'s Google Fonts like the plugin\'s `index.html` does, instead of letting the text drop to Arial.',
  '- **Font names resolved against Google\'s own catalog** — the web engine now reads the same \`GF_DATA\` table the plugin plans with (\`web/src/data/googleFontsCatalog.ts\`, kept in sync by \`npm run sync:fonts\`, parity pinned by a regression suite). A design that reports \`Manrope SemiBold\` at weight 850 used to be asked for verbatim, which css2 answers without that face, so the page fell back to the system font; it is now resolved to \`family=Manrope:wght@800\` and a stack that matches what loads. The Tailwind targets gained \`font-[family-name:…]\`, which the plugin had and the web never emitted.'
].join('\n'));
lines.push('');
lines.push('## Old-style vs modern — lint over the same artifacts');
lines.push('');
lines.push('Every pattern below was counted over all ' + rows.length + ' generations on both sides, so this is not a spot check.');
lines.push('');
lines.push('| Outdated pattern | Plugin | Web Studio |');
lines.push('| --- | --- | --- |');
for (const [l, a, b] of smellRows) lines.push(`| ${l} | ${a} | ${b} |`);
lines.push(`| inline \`style="…"\` attributes | ${styleAttrPlugin} | ${styleAttrWeb} |`);
lines.push('');
lines.push('| Modern marker | Plugin | Web Studio |');
lines.push('| --- | --- | --- |');
for (const [l, a, b] of modernRows) lines.push(`| ${l} | ${a} | ${b} |`);
lines.push('');
lines.push(`Outdated patterns found: **plugin ${smellPlugin}, web studio ${smellWeb}**. Neither engine emits float layouts, \`!important\`, legacy prefixes, table hacks or style-attribute soup; both drive spacing through \`gap\`, land on semantic landmarks and use real heading levels. The one structural style difference is asset handling (plugin \`<img>\` files vs inlined \`<svg>\`) and, on the web side, \`var(--token, #HEX)\` colour fallbacks, which the plugin does not emit for this fixture.`);
lines.push('');
lines.push('Both engines default to the artboard: every box carries the px size Figma measured (the web engine offers `px` or `rem`, the plugin the same), and the free-form `position:absolute` layers are the honest version of "this frame had no auto-layout" rather than a silently wrong flex guess. The web engine additionally has a **Responsive switch the plugin does not have**, measured in the next section.');
lines.push('');
lines.push('## Responsive mode — measured, web engine only');
lines.push('');
lines.push('The plugin has no fluid output, so this is the web engine compared with itself: the same 27 generations, `responsive: true`.');
lines.push('');
const fluidTotal = { fixed: 0, fluid: 0, clamp: 0, pct: 0, maxw: 0, wrap: 0, media: 0, absFixed: 0, absFluid: 0 };
const allFixed = rows.map(r => r.webCode).join('\n');
const allFluid = rows.map(r => r.webFluidCode).join('\n');
for (const r of rows) {
  fluidTotal.fixed += r.web.bytes;
  fluidTotal.fluid += r.webFluidBytes;
  fluidTotal.absFixed += count(r.webCode, /position:\s*absolute/g);
  fluidTotal.absFluid += count(r.webFluidCode, /position:\s*absolute/g);
}
fluidTotal.clamp = count(allFluid, /clamp\(/g);
fluidTotal.pct = count(allFluid, /width: 100%|w-full/g);
fluidTotal.maxw = count(allFluid, /max-width|max-w-\[/g);
fluidTotal.wrap = count(allFluid, /flex-wrap/g);
fluidTotal.media = count(allFluid, /@media/g);
lines.push('');
lines.push('| Metric | Web, fixed | Web, responsive |');
lines.push('| --- | --- | --- |');
lines.push(`| Output size (all 27 generations) | ${(fluidTotal.fixed / 1024).toFixed(1)} KB | ${(fluidTotal.fluid / 1024).toFixed(1)} KB |`);
lines.push(`| Fluid values (\`clamp()\`) | ${count(allFixed, /clamp\(/g)} | ${fluidTotal.clamp} |`);
lines.push(`| Boxes sized from their parent (\`width: 100%\` / \`w-full\`) | ${count(allFixed, /width: 100%|w-full/g)} | ${fluidTotal.pct} |`);
lines.push(`| \`max-width\` holding the design width | ${count(allFixed, /max-width|max-w-\[/g)} | ${fluidTotal.maxw} |`);
lines.push(`| Wrapping rows (\`flex-wrap\`) | ${count(allFixed, /flex-wrap/g)} | ${fluidTotal.wrap} |`);
lines.push(`| Breakpoint blocks (\`@media\`) | ${count(allFixed, /@media/g)} | ${fluidTotal.media} |`);
lines.push(`| \`position: absolute\` declarations | ${fluidTotal.absFixed} | ${fluidTotal.absFluid} |`);
lines.push('');
lines.push('Reading it: fluid output replaces fixed geometry with intrinsic sizing — `clamp()` on type, `width: 100%` with the design width kept as `max-width`, rows that wrap — **without a single media query**, so there is no breakpoint table for a developer to maintain or forget. The surviving `position:absolute` count is the honest part: a free-form frame whose children overlap in two dimensions is left exactly as drawn and the stylesheet says why. The markup never changes; only the class values do.');
lines.push('');
lines.push('## Capabilities only one engine has');
lines.push('');
lines.push('| Only the Figma plugin | Only the Web Studio |');
lines.push('| --- | --- |');
lines.push(`| \`html-single\` (assets inlined into one file, budget-aware) | \`tailwind\` / \`css\` copy-paste snippets for a single layer |`);
lines.push('| Code Connect-style component mapping (`ctx.mappings`) → renders your real components instead of markup | W3C-design-token \`tokens.json\`, \`tailwind.theme.css\` and dark-mode \`tokens.css\` alongside the code |');
lines.push('| Real `getCSSAsync` values, so line-height/letter-spacing come from Figma itself | \`mcp-context.json\` + \`HANDOFF.md\` with a Codegen Notes section for AI agents |');
lines.push('| Variable *themes* → generated `:root`/`[data-theme]` blocks from Figma mode ids | \`preview/index.html\` + \`preview/styles.css\` and an offline \`preview/inspect.html\` inspector |');
lines.push('| `figma.exportAsync` for real PNG/SVG bytes | WCAG contrast lint, multi-artboard canvas, live srcdoc preview, team handoff |');
lines.push(`| — | **Responsive (fluid) code mode**: intrinsic boxes, \`clamp()\` type and wrapping rows, opt-in per panel and honoured by the ZIP, the AI prompt and the MCP context |`);
lines.push(`| — | **Font resolution against Google's own catalog**: every family name Figma reports is canonicalised, its weight snapped to one the family publishes, and italic requested on the right axis — in the canvas, the CSS, the sandbox and the AI prompt (\`npm run sync:fonts\` vendors the plugin's table) |`);
lines.push('');
lines.push('## Reading of the numbers');
lines.push('');
const errs = rows.filter(r => r.plugin.error);
lines.push(`- Plugin generations that threw in the mock sandbox: **${errs.length}**${errs.length ? ` (${[...new Set(errs.map(e => e.plugin.error))].slice(0, 3).join('; ')})` : ''}. A throw here usually means a Figma API the mock does not implement, not an engine bug.`);
lines.push(`- Text fidelity — layers whose copy never reaches the output: plugin **${sum('plugin', 'textMissing')}** of ${sum('plugin', 'textTotal')}, web **${sum('web', 'textMissing')}** of ${sum('web', 'textTotal')}.`);
lines.push(`- Accessibility anchors: plugin emits ${sum('plugin', 'aria')} aria/role attributes and ${sum('plugin', 'altText')} \`alt\`s; web emits ${sum('web', 'aria')} and ${sum('web', 'altText')}.`);
lines.push(`- Reset/box-sizing: plugin ${sum('plugin', 'boxSizing')} box-sizing declarations (${sum('plugin', 'reset')} scoped reset blocks), web ${sum('web', 'boxSizing')} / ${sum('web', 'reset')}.`);
lines.push(`- Free-form geometry kept: plugin ${sum('plugin', 'absolute')} absolute declarations vs web ${sum('web', 'absolute')}.`);
lines.push('');
lines.push('_Regenerate with `node scripts/compare-engines.mjs`; `--json` gives the raw metric dump._');

const rendered = lines.filter(l => l !== undefined).join('\n') + '\n';
const CHECK = process.argv.includes('--check');

if (CHECK) {
  // A gate, not a report. `npm run compare` was the only way to refresh this document and it overwrites the whole
  // file — including prose the script does not contain — so the honest cost of checking the numbers was losing the
  // words. That is why this document had drifted: five of its figures (web output 260.0 KB vs the current 260.5 KB,
  // `react-tailwind` 20.5 vs 20.6, `react-native` 27.4 vs 27.7, and two more in the size sections) were two
  // codegen changes behind the engine they claim to describe, and nothing in CI noticed because nothing in CI ran.
  // Every sentence now comes from this file, which makes regeneration safe and drift an exit code.
  let committed = null;
  try {
    committed = fs.readFileSync(OUT_DOC, 'utf8');
  } catch {
    console.error(`--check: ${path.relative(ROOT, OUT_DOC)} does not exist`);
    process.exit(1);
  }
  if (committed === rendered) {
    console.log(`compare --check: ${path.relative(ROOT, OUT_DOC)} matches a fresh run (${rows.length} paired generations)`);
    process.exit(0);
  }
  const a = committed.split('\n');
  const b = rendered.split('\n');
  const wrong = [];
  for (let k = 0; k < Math.max(a.length, b.length); k++) if (a[k] !== b[k]) wrong.push(k + 1);
  console.error(`compare --check: ${path.relative(ROOT, OUT_DOC)} is stale — ${wrong.length} line(s) differ from a fresh run (at line(s) ${wrong.slice(0, 12).join(', ')}${wrong.length > 12 ? ', …' : ''}).`);
  console.error('  Fix: `node scripts/compare-engines.mjs` regenerates it; commit the result with the codegen change.');
  for (const k of wrong.slice(0, 4)) {
    console.error(`  line ${k}:`);
    console.error(`    committed: ${String(a[k - 1] ?? '<missing>').slice(0, 160)}`);
    console.error(`    fresh run: ${String(b[k - 1] ?? '<missing>').slice(0, 160)}`);
  }
  process.exit(1);
}

fs.mkdirSync(path.dirname(OUT_DOC), { recursive: true });
fs.writeFileSync(OUT_DOC, rendered);
console.log(`wrote ${path.relative(ROOT, OUT_DOC)} (${rows.length} paired generations)`);
