/* DevReady Web Bridge — Standalone Figma -> Web Studio Exporter
   Completely separate from devready-plugin/ so the main plugin stays untouched.
   Extracts full vector tree, Figma Local Variables & Modes, bound token refs,
   Component names, native Figma Annotations, SVG icons, and smart-scaled PNG screenshot. */
'use strict';

figma.showUI(__html__, { width: 356, height: 520, themeColors: true });

/*
 * Figma reads a plugin's main-thread file as TEXT before it runs it, and rejects it outright when a certain
 * six-letter module keyword sits next to a parenthesis or a comment marker — even inside a comment, and even
 * inside a string. The failure is silent and total: the plugin never starts. So do not add that word here in
 * prose; write "pulling tokens over REST", "module loader", or break the word up. tests/run.js (the
 * "figma sandbox" checks) scans every manifest's main script for those adjacencies and names the line.
 */
var DEFAULT_STUDIO_URL = 'https://devready-studio.vercel.app';
var MAX_NODES = 600;
var MAX_PNG_BYTES = 2200000; // 2.2 MB ceiling so transfers stay fast & reliable
// Photos travel as bytes now, and the Plugin API hands them over WITHOUT a REST request
// (figma.getImageByHash → getBytesAsync). Figma bills `/v1/files`, `/files/:key/nodes` and `/v1/images` as
// Tier 1, and a free plan or a View seat gets 6–20 of those per MONTH — which is why pulling tokens
// over REST dead-ends for most users. Two caps keep a copy honest: unique images per deck, and a byte limit per
// image, because a 4K background is the designer's file, not the developer's clipboard.
var MAX_PHOTOS_PER_DECK = 12;
var MAX_PHOTO_BYTES = 600000;
// Icons are the reason the canvas can draw the design instead of a photograph of it: `hasCrispVectorTree` needs
// at least one `layer.svg` before it will paint the DOM tree, and every icon past the cap arrives as a bare box.
// 32 vectors per deck and a 96px cut-off were both being hit by real files, which is how a 600-layer design
// ended up rendered as one blurry PNG.
var MAX_ICON_BOX = 256;
var MAX_ASSETS = 96;
var MAX_SVG_BYTES = 80000;

function round(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function rgbToHex(c) {
  if (!c) return '#000000';
  var toHex = function (v) {
    return Math.max(0, Math.min(255, Math.round(v * 255)))
      .toString(16)
      .padStart(2, '0');
  };
  return ('#' + toHex(c.r) + toHex(c.g) + toHex(c.b)).toUpperCase();
}

function bytesToUtf8(bytes) {
  if (!bytes || !bytes.length) return '';
  if (typeof TextDecoder !== 'undefined') {
    try {
      return new TextDecoder('utf-8').decode(bytes);
    } catch (_) {}
  }
  var out = '';
  var chunk = 8192;
  for (var i = 0; i < bytes.length; i += chunk) {
    var end = Math.min(i + chunk, bytes.length);
    var part = '';
    for (var j = i; j < end; j++) {
      part += String.fromCharCode(bytes[j]);
    }
    out += part;
  }
  return out;
}

/**
 * The variable bound to a single Figma property, named.
 *
 * `boundVariables` is keyed by the property the designer bound, so `fills` arrives as an array (one entry per
 * paint) while `itemSpacing`, `paddingLeft`, `cornerRadius` and `fontSize` arrive as one `{ type, id }`. Figma
 * binds a *unified* corner radius as `cornerRadius` and an edited one as four separate keys, so both shapes are
 * asked about. Returns `--name`, or null when the value is a literal — which is the answer a developer needs,
 * because `gap: var(--space-md, 16px)` is only honest if the file really named it.
 */
function boundToken(node, keys, varMap) {
  if (!node || !node.boundVariables || !varMap) return null;
  var names = [];
  for (var i = 0; i < keys.length; i++) {
    var bv = node.boundVariables[keys[i]];
    if (!bv) {
      names.push(null);
      continue;
    }
    var id = Array.isArray(bv) ? (bv[0] && bv[0].id) : bv.id;
    var hit = id ? varMap.get(id) : null;
    names.push(hit ? '--' + hit.tokenName : null);
  }
  var first = names[0];
  if (!first) return null;
  // More than one key means "only name it when the whole group agrees" — four corners bound to four different
  // variables are not one radius token, and printing the first one would be a lie.
  for (var j = 1; j < names.length; j++) if (names[j] !== first) return null;
  return first;
}

function slugToken(name) {
  return String(name || 'token')
    .trim()
    .toLowerCase()
    .replace(/[\/\s]+/g, '-')
    .replace(/[^a-z0-9-_]/g, '');
}

function extractFills(node, varMap) {
  if (!Array.isArray(node.fills)) return undefined;
  var boundFills =
    node.boundVariables && Array.isArray(node.boundVariables.fills)
      ? node.boundVariables.fills
      : [];
  var out = [];
  for (var i = 0; i < node.fills.length; i++) {
    var f = node.fills[i];
    if (!f || f.visible === false) continue;
    var bv = boundFills[i] && boundFills[i].id ? varMap.get(boundFills[i].id) : null;
    if (f.type === 'SOLID' && f.color) {
      var entry = {
        type: 'SOLID',
        color: rgbToHex(f.color),
        opacity: f.opacity !== undefined ? round(f.opacity) : 1
      };
      if (bv) entry.token = '--' + bv.tokenName;
      out.push(entry);
    } else if (
      f.type === 'GRADIENT_LINEAR' &&
      Array.isArray(f.gradientStops) &&
      f.gradientStops.length >= 2
    ) {
      var stops = f.gradientStops
        .map(function (s) {
          return rgbToHex(s.color) + ' ' + Math.round(s.position * 100) + '%';
        })
        .join(', ');
      out.push({
        type: 'LINEAR_GRADIENT',
        color: rgbToHex(f.gradientStops[0].color),
        gradient: 'linear-gradient(135deg, ' + stops + ')'
      })    } else if (f.type === 'IMAGE') {
      // The fill is always marked; the pixels ride along only into the deck. Since 2.4.5 `collectPhotoBytes()`
      // reads them out of the file with the Plugin API (no REST request, no quota) and `ui.html` attaches them as
      // `layer.imageUrl` — but `leanScreen()` strips them again before anything reaches a clipboard, a link or the
      // cloud body, because ~11–20 kB of base64 per photo is exactly the failure the lean transfer exists to
      // prevent. The marker is the part that must never be dropped: without this entry a pasted deck cannot tell
      // "a photo belongs here" from "this box is empty", so it paints a gap and generates a bare <div>.
      var img = { type: 'IMAGE', scaleMode: f.scaleMode || 'FILL' };
      // ~40 characters, and it is the difference between "a photo belongs here" and "go export it": the UI
      // matches this hash to the bytes it read out of the file, so one photo used six times is carried
      // once, and a layer whose photo arrived is never asked of Figma again.
      if (f.imageHash) img.imageHash = f.imageHash;
      if (bv) img.token = '--' + bv.tokenName;
      out.push(img);
    }
  }
  return out.length ? out : undefined;
}

function extractStrokes(node, varMap) {
  if (!Array.isArray(node.strokes) || !node.strokes.length) return undefined;
  var boundStrokes =
    node.boundVariables && Array.isArray(node.boundVariables.strokes)
      ? node.boundVariables.strokes
      : [];
  var out = [];
  var hasSides =
    typeof node.strokeTopWeight === 'number' &&
    typeof node.strokeRightWeight === 'number' &&
    typeof node.strokeBottomWeight === 'number' &&
    typeof node.strokeLeftWeight === 'number';
  // A one-sided border (Figma's "four lines" toggle) leaves the uniform weight at 0 while one edge still has a
  // rule, so the width of record is the widest side — and the four weights travel with it, because
  // `border: 1px solid` on a header rule outlines the whole box.
  var w = typeof node.strokeWeight === 'number' ? round(node.strokeWeight) : 1;
  if (hasSides) {
    w = Math.max(w, round(node.strokeTopWeight), round(node.strokeRightWeight), round(node.strokeBottomWeight), round(node.strokeLeftWeight));
  }
  if (!(w > 0)) return undefined;
  for (var i = 0; i < node.strokes.length; i++) {
    var s = node.strokes[i];
    if (!s || s.visible === false || s.type !== 'SOLID' || !s.color) continue;
    var bv = boundStrokes[i] && boundStrokes[i].id ? varMap.get(boundStrokes[i].id) : null;
    var entry = { color: rgbToHex(s.color), width: w, align: node.strokeAlign || 'INSIDE' };
    if (hasSides) {
      entry.top = round(node.strokeTopWeight);
      entry.right = round(node.strokeRightWeight);
      entry.bottom = round(node.strokeBottomWeight);
      entry.left = round(node.strokeLeftWeight);
    }
    if (bv) entry.token = '--' + bv.tokenName;
    // A dashed border is a decision, not a decoration: `strokeBorderStyle()` turns this array into
    // `border-dashed` / `border-style: dashed` in four targets, and the REST importer has mapped
    // `strokeDashes` since the beginning. The plugin reads `dashPattern` off the NODE (Figma applies one
    // pattern per node, not per paint), so until now a pasted deck printed every dashed rule as solid.
    if (entry.dash === undefined && Array.isArray(node.dashPattern) && node.dashPattern.some(function (v) { return v > 0; })) {
      entry.dash = node.dashPattern.map(function (v) { return round(v); });
    }
    out.push(entry);
  }
  return out.length ? out : undefined;
}

function extractEffects(node) {
  if (!Array.isArray(node.effects) || !node.effects.length) return undefined;
  var out = [];
  for (var i = 0; i < node.effects.length; i++) {
    var e = node.effects[i];
    if (!e || e.visible === false) continue;
    if (e.type === 'DROP_SHADOW' || e.type === 'INNER_SHADOW') {
      var c = e.color
        ? 'rgba(' +
          Math.round(e.color.r * 255) +
          ',' +
          Math.round(e.color.g * 255) +
          ',' +
          Math.round(e.color.b * 255) +
          ',' +
          round(e.color.a) +
          ')'
        : 'rgba(0,0,0,0.16)';
      out.push({
        type: e.type,
        x: e.offset ? round(e.offset.x) : 0,
        y: e.offset ? round(e.offset.y) : 0,
        blur: round(e.radius || 0),
        spread: round(e.spread || 0),
        color: c
      });
    }
  }
  return out.length ? out : undefined;
}

function extractRadiusToken(node, varMap) {
  var unified = boundToken(node, ['cornerRadius'], varMap);
  if (unified) return unified;
  return boundToken(node, ['topLeftRadius', 'topRightRadius', 'bottomRightRadius', 'bottomLeftRadius'], varMap);
}

function extractRadius(node) {
  if (typeof node.cornerRadius === 'number' && node.cornerRadius > 0) return round(node.cornerRadius);
  if (typeof node.topLeftRadius === 'number') {
    var arr = [
      round(node.topLeftRadius),
      round(node.topRightRadius || 0),
      round(node.bottomRightRadius || 0),
      round(node.bottomLeftRadius || 0)
    ];
    if (arr.some(function (v) { return v > 0; })) return arr;
  }
  return undefined;
}

/**
 * A rotated node's `absoluteBoundingBox` is the box around the *turn*, not the shape: a 100×20 rule at 45°
 * reports roughly 85×85. Send that as the layer's width and height and the receiver — which rotates around the
 * centre, exactly the way CSS and `livePreview` do — draws an 85×85 square, then turns it, and lands a shape
 * larger than the design and off it. The node's own width/height are unaffected by rotation and the bounding
 * box's centre is where the turn happens, so size from the node and position from the centre is the pair that
 * survives the round trip. `figmaApi.ts` mirrors this function; both are pinned by the same test.
 */
function rotationAwareBox(box, node) {
  if (!box || !node) return box;
  var deg = Math.abs(node.rotation || 0);
  var w = node.width || 0;
  var h = node.height || 0;
  if (deg <= 0.1 || !(w > 0) || !(h > 0)) return box;
  return { x: box.x + (box.width - w) / 2, y: box.y + (box.height - h) / 2, width: w, height: h };
}

function extractAutoLayout(node, varMap) {
  if (!node.layoutMode || node.layoutMode === 'NONE') return undefined;
  var alignMap = { MIN: 'START', CENTER: 'CENTER', MAX: 'END', SPACE_BETWEEN: 'SPACE_BETWEEN' };
  return {
    direction: node.layoutMode === 'HORIZONTAL' ? 'HORIZONTAL' : 'VERTICAL',
    gap: round(node.itemSpacing || 0),
    paddingTop: round(node.paddingTop || 0),
    paddingRight: round(node.paddingRight || 0),
    paddingBottom: round(node.paddingBottom || 0),
    paddingLeft: round(node.paddingLeft || 0),
    alignItems: alignMap[node.counterAxisAlignItems] || 'START',
    justifyContent: alignMap[node.primaryAxisAlignItems] || 'START',
    // A wrapping stack used to arrive as if it were a single line: `wrap` is in DevReady's own AutoLayoutSpec,
    // the REST importer reads it and codegen emits `flex-wrap` from it, but the plugin — the path almost every
    // deck takes — never asked Figma for `layoutWrap`. So a pasted gallery lost its wrap and the generated CSS
    // overflowed. `counterAxisSpacing` is the gap *between rows*, a second number Figma added later.
    wrap: node.layoutWrap === 'WRAP' ? true : undefined,
    rowGap: node.counterAxisSpacing > 0 ? round(node.counterAxisSpacing) : undefined,
    // Spacing is the half of the token story that was demo-only: `gapToken` and `paddingToken` are read by the
    // agent prompt and `radiusToken` by the CSS emitter, and nothing in any import path ever set them.
    gapToken: boundToken(node, ['itemSpacing'], varMap) || undefined,
    paddingToken: boundToken(node, ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft'], varMap) || undefined
  };
}

function parseFontWeight(styleName) {
  var s = String(styleName || 'Regular').toLowerCase();
  if (s.indexOf('black') !== -1 || s.indexOf('heavy') !== -1) return 900;
  if (s.indexOf('extra bold') !== -1 || s.indexOf('extrabold') !== -1 || s.indexOf('ultrabold') !== -1) return 800;
  if (s.indexOf('bold') !== -1) return 700;
  if (s.indexOf('semi') !== -1 || s.indexOf('demi') !== -1) return 600;
  if (s.indexOf('medium') !== -1) return 500;
  if (s.indexOf('light') !== -1 && s.indexOf('extra') === -1) return 300;
  if (s.indexOf('thin') !== -1 || s.indexOf('hairline') !== -1) return 200;
  return 400;
}

function extractTypography(node, varMap) {
  if (node.type !== 'TEXT') return undefined;
  var chars = typeof node.characters === 'string' ? node.characters : '';
  var sampleIdx = 0;
  if (chars.length > 0) {
    var letterMatch = chars.search(/[A-Za-z]/);
    if (letterMatch >= 0) sampleIdx = letterMatch;
  }

  var safeRange = function (fnName) {
    try {
      if (chars.length > 0 && typeof node[fnName] === 'function') {
        return node[fnName](sampleIdx, Math.min(chars.length, sampleIdx + 1));
      }
    } catch (_) {}
    return undefined;
  };

  var rawFontSize = typeof node.fontSize === 'number' ? node.fontSize : safeRange('getRangeFontSize');
  var fontSize = typeof rawFontSize === 'number' ? round(rawFontSize) : 14;

  var rawFontName =
    node.fontName && typeof node.fontName === 'object' ? node.fontName : safeRange('getRangeFontName');
  var fontName =
    rawFontName && typeof rawFontName === 'object'
      ? rawFontName
      : { family: 'Inter', style: 'Regular' };

  var rawWeight =
    typeof node.fontWeight === 'number' && node.fontWeight >= 100
      ? node.fontWeight
      : safeRange('getRangeFontWeight');
  var weight =
    typeof rawWeight === 'number' && rawWeight >= 100
      ? rawWeight
      : parseFontWeight(fontName.style);

  var rawLineHeight =
    node.lineHeight && typeof node.lineHeight === 'object'
      ? node.lineHeight
      : safeRange('getRangeLineHeight');
  var lineHeight = Math.round(fontSize * 1.4);
  if (rawLineHeight && typeof rawLineHeight === 'object') {
    if (rawLineHeight.unit === 'PIXELS') {
      lineHeight = round(rawLineHeight.value);
    } else if (rawLineHeight.unit === 'PERCENT') {
      lineHeight = round((fontSize * rawLineHeight.value) / 100);
    }
  }

  var rawLetterSpacing =
    node.letterSpacing && typeof node.letterSpacing === 'object'
      ? node.letterSpacing
      : safeRange('getRangeLetterSpacing');
  var letterSpacing;
  if (rawLetterSpacing && typeof rawLetterSpacing === 'object') {
    if (rawLetterSpacing.unit === 'PIXELS' && rawLetterSpacing.value !== 0) {
      letterSpacing = round(rawLetterSpacing.value);
    } else if (rawLetterSpacing.unit === 'PERCENT' && rawLetterSpacing.value !== 0) {
      letterSpacing = round((fontSize * rawLetterSpacing.value) / 100);
    }
  }

  var rawTextCase = typeof node.textCase === 'string' ? node.textCase : safeRange('getRangeTextCase');
  var textTransform;
  if (rawTextCase === 'UPPER' || rawTextCase === 'SMALL_CAPS' || rawTextCase === 'SMALL_CAPS_FORCED') {
    textTransform = 'UPPERCASE';
  } else if (rawTextCase === 'LOWER') {
    textTransform = 'LOWERCASE';
  } else if (rawTextCase === 'TITLE') {
    textTransform = 'CAPITALIZE';
  }
  // A struck price and an underlined link are the two typographic facts a listing screen cannot lose, and both
  // live in `textDecoration`, which nothing used to read. Read per run like the rest, so mixed text is honest.
  var rawDecoration =
    typeof node.textDecoration === 'string' ? node.textDecoration : safeRange('getRangeTextDecoration');
  var decoration;
  if (rawDecoration === 'UNDERLINE') decoration = ['UNDERLINE'];
  else if (rawDecoration === 'STRIKETHROUGH' || rawDecoration === 'LINE_THROUGH') decoration = ['LINE_THROUGH'];

  // `fontName.style` is the only place the slant lives: Figma reports a static instance as
  // "Manrope SemiBold Italic" in family+style, and dropping "Italic" here means the web has no way
  // to ask Google for the italic face and renders an upright one.
  var fontStyle = String(fontName.style || '');
  return {
    fontFamily: fontName.family || 'Inter',
    fontWeight: weight,
    italic: /italic|oblique/i.test(fontStyle) || undefined,
    fontSize: fontSize,
    lineHeight: lineHeight,
    letterSpacing: letterSpacing,
    textTransform: textTransform,
    decoration: decoration,
    textAlign:
      node.textAlignHorizontal === 'CENTER'
        ? 'CENTER'
        : node.textAlignHorizontal === 'RIGHT'
          ? 'RIGHT'
          : 'LEFT',
    // The size is what a text-style variable is bound to in `boundVariables`; naming the style is what lets
    // codegen and the agent prompt say `type/heading-sm` instead of a bare 24.
    token: boundToken(node, ['fontSize'], varMap) || undefined
  };
}

function mapType(t) {
  if (
    t === 'FRAME' ||
    t === 'COMPONENT' ||
    t === 'INSTANCE' ||
    t === 'GROUP' ||
    t === 'TEXT' ||
    t === 'RECTANGLE' ||
    t === 'ELLIPSE' ||
    t === 'VECTOR'
  ) {
    return t;
  }
  if (t === 'BOOLEAN_OPERATION' || t === 'STAR' || t === 'POLYGON' || t === 'LINE') return 'VECTOR';
  return 'FRAME';
}

/* Resolve Figma Local Variables & Modes safely (works on Free + Paid Figma plans) */
async function extractLocalVariables() {
  var varMap = new Map();
  var tokens = [];
  var modeSet = new Set();

  if (!figma.variables || typeof figma.variables.getLocalVariablesAsync !== 'function') {
    return { varMap: varMap, tokens: tokens, variableModes: [] };
  }

  try {
    var results = await Promise.all([
      figma.variables.getLocalVariableCollectionsAsync(),
      figma.variables.getLocalVariablesAsync()
    ]);
    var collections = results[0] || [];
    var variables = results[1] || [];

    var colById = new Map();
    for (var ci = 0; ci < collections.length; ci++) colById.set(collections[ci].id, collections[ci]);

    var rawById = new Map();
    for (var vi = 0; vi < variables.length; vi++) rawById.set(variables[vi].id, variables[vi]);

    var resolveValue = function (v, modeId, depth) {
      if (!v || depth > 4 || !v.valuesByMode) return null;
      var keys = Object.keys(v.valuesByMode);
      var val = v.valuesByMode[modeId] !== undefined ? v.valuesByMode[modeId] : v.valuesByMode[keys[0]];
      if (val && typeof val === 'object' && val.type === 'VARIABLE_ALIAS' && val.id) {
        var target = rawById.get(val.id);
        return target ? resolveValue(target, modeId, depth + 1) : null;
      }
      return val;
    };

    var formatVal = function (resolvedType, val) {
      if (val === null || val === undefined) return null;
      if (resolvedType === 'COLOR' && typeof val === 'object' && 'r' in val) {
        return rgbToHex(val);
      }
      if (resolvedType === 'FLOAT' && typeof val === 'number') {
        return round(val) + 'px';
      }
      if (resolvedType === 'STRING') return String(val);
      return null;
    };

    for (var i = 0; i < variables.length; i++) {
      var v = variables[i];
      if (v.resolvedType !== 'COLOR' && v.resolvedType !== 'FLOAT' && v.resolvedType !== 'STRING') continue;
      var col = colById.get(v.variableCollectionId);
      var modes = col && Array.isArray(col.modes) && col.modes.length ? col.modes : [];
      var defaultModeId = col ? col.defaultModeId : modes[0] && modes[0].modeId;

      var primaryFormatted = formatVal(v.resolvedType, resolveValue(v, defaultModeId, 0));
      if (!primaryFormatted) continue;

      var tokenName = slugToken(v.name);
      var lower = tokenName.toLowerCase();
      var category =
        v.resolvedType === 'COLOR'
          ? 'color'
          : lower.indexOf('radius') !== -1 || lower.indexOf('corner') !== -1
            ? 'radius'
            : v.resolvedType === 'FLOAT'
              ? 'spacing'
              : 'typography';

      var modesObj = {};
      if (modes.length > 1) {
        for (var mi = 0; mi < modes.length; mi++) {
          var m = modes[mi];
          var mv = formatVal(v.resolvedType, resolveValue(v, m.modeId, 0));
          if (mv) {
            modesObj[m.name] = mv;
            modeSet.add(m.name);
          }
        }
      }

      var tokenEntry = {
        name: '--' + tokenName,
        category: category,
        value: primaryFormatted,
        modes: Object.keys(modesObj).length > 1 ? modesObj : undefined
      };
      varMap.set(v.id, { tokenName: tokenName, tokenEntry: tokenEntry });
      tokens.push(tokenEntry);
    }
  } catch (_) {
    // Graceful fallback on older runtimes
  }

  return {
    varMap: varMap,
    tokens: tokens.slice(0, 80),
    variableModes: Array.from(modeSet).slice(0, 6)
  };
}

function isPureIconContainer(node, box) {
  if (!node || !Array.isArray(node.children) || !node.children.length) return false;
  if (box.width > 72 || box.height > 72 || box.width <= 0 || box.height <= 0) return false;
  if (
    node.type !== 'FRAME' &&
    node.type !== 'GROUP' &&
    node.type !== 'INSTANCE' &&
    node.type !== 'COMPONENT'
  ) {
    return false;
  }
  // If container itself has a visible fill or stroke (e.g. circular button wrapper), keep it as a container and export its inner icon instead
  if (
    Array.isArray(node.fills) &&
    node.fills.some(function (f) { return f && f.visible !== false && f.opacity !== 0; })
  ) {
    return false;
  }
  if (
    Array.isArray(node.strokes) &&
    node.strokes.some(function (s) { return s && s.visible !== false && s.opacity !== 0; })
  ) {
    return false;
  }
  var hasVector = false;
  var stack = node.children.slice();
  var guard = 0;
  while (stack.length && guard < 60) {
    guard++;
    var cur = stack.pop();
    if (!cur || cur.visible === false) continue;
    if (cur.type === 'TEXT') return false;
    if (
      cur.type === 'VECTOR' ||
      cur.type === 'LINE' ||
      cur.type === 'BOOLEAN_OPERATION' ||
      cur.type === 'STAR' ||
      cur.type === 'POLYGON'
    ) {
      hasVector = true;
    }
    if (Array.isArray(cur.children)) {
      for (var i = 0; i < cur.children.length; i++) stack.push(cur.children[i]);
    }
  }
  return hasVector;
}

async function extractLayerTree(node, rootOrigin, state, varMap, skipSvgExport) {
  var nodeCap = (state && state.maxNodes) || MAX_NODES;
  if (!node || node.visible === false || state.count >= nodeCap) return null;
  state.count++;

  var mappedType = mapType(node.type);
  var rawBox = node.absoluteBoundingBox || {
    x: rootOrigin.x,
    y: rootOrigin.y,
    width: node.width || 0,
    height: node.height || 0
  };
  var iconContainerPre = !skipSvgExport && isPureIconContainer(node, rawBox);
  // Layout uses Figma's actual node bounds, not absoluteRenderBounds: the latter includes stroke/effect bleed and
  // is only a paint extent. Using it as the frame box moved icons away from their siblings and then the SVG's
  // intrinsic dimensions expanded them a second time. Exported vectors may visibly overflow this layout box.
  var box = rotationAwareBox(rawBox, node);

  var fills = extractFills(node, varMap);
  if (fills) {
    for (var fi = 0; fi < fills.length; fi++) {
      if (fills[fi].type === 'SOLID' && fills[fi].color) state.colors.add(fills[fi].color);
    }
  }

  // Always use async API under documentAccess: "dynamic-page"
  var componentName;
  if (node.type === 'COMPONENT') {
    componentName = node.name;
  } else if (node.type === 'INSTANCE') {
    try {
      if (typeof node.getMainComponentAsync === 'function') {
        var mainComp = await node.getMainComponentAsync();
        if (mainComp && mainComp.name) {
          componentName =
            mainComp.parent && mainComp.parent.type === 'COMPONENT_SET'
              ? mainComp.parent.name
              : mainComp.name;
        }
      }
    } catch (_) {}
  }

  if (Array.isArray(node.annotations) && node.annotations.length) {
    for (var ai = 0; ai < node.annotations.length; ai++) {
      var ann = node.annotations[ai];
      var label = String((ann && (ann.label || ann.labelMarkdown)) || '').trim();
      if (!label) continue;
      state.annotations.push({
        id: 'fig-ann-' + node.id + '-' + state.annotations.length,
        layerId: node.id,
        category: 'dev',
        text: label,
        createdAt: new Date().toISOString()
      });
    }
  }

  var svg;
  var iconContainer = iconContainerPre;
  if (
    !skipSvgExport &&
    (iconContainer || mappedType === 'VECTOR') &&
    box.width <= MAX_ICON_BOX &&
    box.height <= MAX_ICON_BOX &&
    state.assets.length < MAX_ASSETS
  ) {
    try {
      var bytes = await node.exportAsync({ format: 'SVG' });
      if (bytes && bytes.length <= MAX_SVG_BYTES) {
        svg = bytesToUtf8(bytes);
        state.assets.push({
          id: node.id,
          name: (node.name || 'icon').toLowerCase().replace(/[^a-z0-9]+/g, '-'),
          format: 'SVG',
          width: round(box.width),
          height: round(box.height),
          svg: svg
        });
      }
    } catch (_) {}
  }

  var out = {
    id: node.id,
    name: node.name || node.type,
    type: mappedType,
    componentName: componentName,
    x: round(box.x - rootOrigin.x),
    y: round(box.y - rootOrigin.y),
    width: Math.max(1, round(box.width)),
    height: Math.max(1, round(box.height)),
    opacity: typeof node.opacity === 'number' && node.opacity < 0.99 ? round(node.opacity) : undefined,
    // Figma gives x/y/width/height as the bounding box and keeps the turn separately, which is exactly the pair
    // the receiver already knows how to draw: `layerToCssMap`, the Tailwind emitter, React Native, the HTML
    // string path and ArtboardVectorView all apply `rotate(layer.rotation)`, and the REST importer has mapped
    // `node.rotation` since the beginning. The plugin never did — so the same file inspected by API looked
    // rotated and pasted from Figma looked straight, and four codegen targets emitted nothing to rotate.
    rotation: Math.abs(node.rotation || 0) > 0.1 ? round(node.rotation) : undefined,
    // The size above is the shape, not the shadow it casts when turned — see rotationAwareBox().
    radius: extractRadius(node),
    radiusToken: extractRadiusToken(node, varMap) || undefined,
    clipsContent: Boolean(node.clipsContent),
    fills: fills,
    strokes: extractStrokes(node, varMap),
    effects: extractEffects(node),
    autoLayout: extractAutoLayout(node, varMap),
    typography: extractTypography(node, varMap),
    text: node.type === 'TEXT' ? String(node.characters || '') : undefined,
    svg: svg
  };

  if (Array.isArray(node.children) && node.children.length && mappedType !== 'VECTOR') {
    var kids = [];
    for (var ki = 0; ki < node.children.length; ki++) {
      var child = await extractLayerTree(
        node.children[ki],
        rootOrigin,
        state,
        varMap,
        Boolean(skipSvgExport || (iconContainer && svg))
      );
      if (child) kids.push(child);
    }
    if (kids.length) out.children = kids;
  }

  return out;
}

// The sandbox hands the bytes to the UI frame as base64, never as a typed array. `figma.ui.postMessage`
// serializes its message, and `JSON.stringify(new Uint8Array([137, 80]))` is `{"0":137,"1":80}` — measured 8.9
// characters per byte, so a 900 kB photo becomes 8 MB of text on a channel that quietly drops or stalls on
// that, and on the receiving end `new Uint8Array({0:137,1:80})` returns an EMPTY array without throwing. Both
// failures look identical to the user: the picture simply never arrives. base64 costs 1.33 characters a byte
// and says exactly what it is.
var B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
// Figma's sandbox does expose `figma.base64Encode` (the PNG preview uses it), so prefer the host and keep the
// table above as the floor for any host that does not.
function encodeBytes(bytes) {
  if (typeof figma !== 'undefined' && typeof figma.base64Encode === 'function') return figma.base64Encode(bytes);
  return bytesToBase64(bytes);
}
function bytesToBase64(bytes) {
  var out = '';
  var i = 0;
  var len = bytes.length;
  for (; i + 2 < len; i += 3) {
    var n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out +=
      B64_CHARS.charAt((n >> 18) & 63) + B64_CHARS.charAt((n >> 12) & 63) + B64_CHARS.charAt((n >> 6) & 63) + B64_CHARS.charAt(n & 63);
  }
  if (len - i === 1) {
    var one = bytes[i] << 16;
    out += B64_CHARS.charAt((one >> 18) & 63) + B64_CHARS.charAt((one >> 12) & 63) + '==';
  } else if (len - i === 2) {
    var two = (bytes[i] << 16) | (bytes[i + 1] << 8);
    out += B64_CHARS.charAt((two >> 18) & 63) + B64_CHARS.charAt((two >> 12) & 63) + B64_CHARS.charAt((two >> 6) & 63) + '=';
  }
  return out;
}

/**
 * Read the image fills' bytes straight out of the file. No HTTP, no token, no rate limit: the Plugin API loads
 * images separately from the document, which makes this the only door that still works for a file whose Tier-1
 * allowance is gone. Anything unreadable is skipped — a photo we cannot carry stays a marker, and a marker is
 * still a fact the app can show.
 */
async function collectPhotoBytes(root, budget) {
  var hashes = [];
  (function walk(layer) {
    var fills = (layer && layer.fills) || [];
    for (var i = 0; i < fills.length; i++) {
      var f = fills[i];
      if (f && f.type === 'IMAGE' && f.imageHash && hashes.indexOf(f.imageHash) === -1) hashes.push(f.imageHash);
    }
    var kids = (layer && layer.children) || [];
    for (var j = 0; j < kids.length; j++) walk(kids[j]);
  })(root);
  var out = [];
  var capped = hashes.length > budget;
  for (var k = 0; k < hashes.length && out.length < budget; k++) {
    try {
      var image = figma.getImageByHash(hashes[k]);
      if (!image || typeof image.getBytesAsync !== 'function') continue;
      var bytes = await image.getBytesAsync();
      if (bytes && bytes.length && bytes.length <= MAX_PHOTO_BYTES) {
        out.push({ hash: hashes[k], base64: encodeBytes(bytes), size: bytes.length });
      }
    } catch (e) {
      // skipped on purpose: an image Figma will not hand over must not cost the whole copy
    }
  }
  return { photos: out, capped: capped, count: hashes.length };
}

// The PNG backdrop is the one render that IS pixels, so it has to be captured as if someone will zoom: a
// 402px artboard at scale 2 is 804px wide, and 300% zoom on a 2x display asks for ~2400. The old rule picked a
// single scale and jumped straight to 1 when it overflowed, which is exactly the soft copy that gets blamed on
// the importer. Descending ladder, first rung that fits the byte ceiling.
async function exportSmartScreenshot(node, box) {
  var maxSide = Math.max(box.width || 0, box.height || 0);
  var ladder = maxSide > 2200 ? [1.5, 1] : maxSide > 1200 ? [2, 1.5, 1] : [3, 2, 1];
  for (var i = 0; i < ladder.length; i++) {
    try {
      var pngBytes = await node.exportAsync({
        format: 'PNG',
        constraint: { type: 'SCALE', value: ladder[i] }
      });
      if (pngBytes && pngBytes.length && pngBytes.length <= MAX_PNG_BYTES) {
        return 'data:image/png;base64,' + figma.base64Encode(pngBytes);
      }
    } catch (_) {}
  }
  return undefined;
}

function isExportableArtboard(node) {
  if (!node || node.visible === false) return false;
  var t = node.type;
  if (
    t !== 'FRAME' &&
    t !== 'COMPONENT' &&
    t !== 'COMPONENT_SET' &&
    t !== 'INSTANCE' &&
    t !== 'SECTION'
  ) {
    return false;
  }
  var w = typeof node.width === 'number' ? node.width : 0;
  var h = typeof node.height === 'number' ? node.height : 0;
  return w >= 32 && h >= 32;
}

function expandSectionOrKeep(node) {
  if (!node || node.visible === false) return [];
  if (node.type === 'SECTION' && Array.isArray(node.children)) {
    var inner = [];
    for (var i = 0; i < node.children.length; i++) {
      if (isExportableArtboard(node.children[i]) && node.children[i].type !== 'SECTION') {
        inner.push(node.children[i]);
      }
    }
    if (inner.length > 0) return inner;
  }
  return [node];
}

function sortNodesReadingOrder(nodes) {
  return nodes.slice().sort(function (a, b) {
    var ay = typeof a.y === 'number' ? a.y : 0;
    var by = typeof b.y === 'number' ? b.y : 0;
    var ax = typeof a.x === 'number' ? a.x : 0;
    var bx = typeof b.x === 'number' ? b.x : 0;
    if (Math.abs(ay - by) > 120) return ay - by;
    return ax - bx;
  });
}

function collectPageArtboards() {
  var page = figma.currentPage;
  if (!page || !Array.isArray(page.children)) return [];
  var list = [];
  for (var i = 0; i < page.children.length; i++) {
    var ch = page.children[i];
    if (!isExportableArtboard(ch)) continue;
    var expanded = expandSectionOrKeep(ch);
    for (var j = 0; j < expanded.length; j++) {
      list.push(expanded[j]);
    }
  }
  return sortNodesReadingOrder(list).slice(0, 12);
}

function resolveExtractionTargets(scope) {
  var pageArtboards = collectPageArtboards();
  if (scope === 'page') {
    return { mode: 'page', targets: pageArtboards, pageArtboards: pageArtboards };
  }
  var rawSel =
    figma.currentPage && Array.isArray(figma.currentPage.selection)
      ? figma.currentPage.selection.filter(function (n) { return n && n.visible !== false; })
      : [];
  if (rawSel.length === 0) {
    if (pageArtboards.length > 0) {
      return { mode: 'page', targets: pageArtboards, pageArtboards: pageArtboards };
    }
    return { mode: 'empty', targets: [], pageArtboards: [] };
  }
  var expanded = [];
  for (var i = 0; i < rawSel.length; i++) {
    var items = expandSectionOrKeep(rawSel[i]);
    for (var j = 0; j < items.length; j++) {
      expanded.push(items[j]);
    }
  }
  var deduped = [];
  var seen = new Set();
  for (var k = 0; k < expanded.length; k++) {
    if (!seen.has(expanded[k].id)) {
      seen.add(expanded[k].id);
      deduped.push(expanded[k]);
    }
  }
  var ordered = deduped.length > 1 ? sortNodesReadingOrder(deduped).slice(0, 12) : deduped;
  return {
    mode: ordered.length > 1 ? 'multi' : 'single',
    targets: ordered,
    pageArtboards: pageArtboards
  };
}

function summarizeNode(n) {
  return {
    id: n.id,
    name: n.name || n.type,
    type: n.type,
    width: round(n.width || 0),
    height: round(n.height || 0)
  };
}

function sendSelectionInfo() {
  try {
    var resolved = resolveExtractionTargets('selection');
    var first = resolved.targets[0] || null;
    figma.ui.postMessage({
      type: 'selection',
      mode: resolved.mode,
      node: first ? summarizeNode(first) : null,
      nodes: resolved.targets.map(summarizeNode),
      pageName: (figma.currentPage && figma.currentPage.name) || 'Page 1',
      pageArtboardCount: resolved.pageArtboards.length
    });
  } catch (_) {
    figma.ui.postMessage({ type: 'selection', mode: 'empty', node: null, nodes: [], pageArtboardCount: 0 });
  }
}

figma.on('selectionchange', sendSelectionInfo);
try {
  figma.on('currentpagechange', sendSelectionInfo);
} catch (_) {}

figma.ui.onmessage = async function (msg) {
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'ready') {
    var savedUrl = '';
    try {
      savedUrl = (await figma.clientStorage.getAsync('devready-web-url')) || '';
    } catch (_) {}
    // Migrate old localhost default automatically to live Vercel URL
    if (!savedUrl || savedUrl === 'http://localhost:5173' || savedUrl === 'http://localhost:5173/') {
      savedUrl = DEFAULT_STUDIO_URL;
    }
    figma.ui.postMessage({ type: 'config', webUrl: savedUrl });
    sendSelectionInfo();
    return;
  }

  if (msg.type === 'save-url' && typeof msg.webUrl === 'string') {
    try {
      await figma.clientStorage.setAsync('devready-web-url', msg.webUrl.trim());
    } catch (_) {}
    return;
  }

  if (msg.type === 'open-url' && typeof msg.url === 'string') {
    try {
      figma.openExternal(msg.url);
    } catch (_) {}
    return;
  }

  if (msg.type === 'extract') {
    var resolved = resolveExtractionTargets(msg.scope === 'page' ? 'page' : 'selection');
    var targets = resolved.targets;
    if (!targets.length) {
      figma.ui.postMessage({ type: 'error', message: 'Select a frame or add an artboard on this Figma page first.' });
      return;
    }
    try {
      var vars = await extractLocalVariables();
      var fileKeySafe = '';
      try {
        // Some API revisions expose the key as a string, some as a promise. String() on a promise yields
        // "[object Promise]", which would poison the id slug below and every link built from it, so a
        // thenable is treated as "unknown" rather than coerced — and it is why the key is optional here.
        var fileKeyRaw = figma.fileKey;
        if (typeof fileKeyRaw === 'string') fileKeySafe = fileKeyRaw.replace(/[^A-Za-z0-9]/g, '').slice(0, 64);
      } catch (_) {}
      var fileSlug = slugToken(fileKeySafe || (figma.root && figma.root.name) || 'file').slice(0, 24);
      var fileName = (figma.root && figma.root.name) || 'Figma File';
      var pageName = (figma.currentPage && figma.currentPage.name) || 'Page 1';
      var nowIso = new Date().toISOString();
      var perArtboardCap = targets.length === 1 ? MAX_NODES : targets.length <= 4 ? 420 : 280;
      // The cloud handoff is the primary Figma-to-Studio path. Capture its source-rendered frame so the
      // receiver can use it as the visual reference; ui.html applies the compressed-payload budget and keeps
      // the layer tree for hit testing and inspection. Portable hashes still omit raster pixels.
      var captureScreenshots = msg.includeScreenshot !== false && targets.length <= 2;

      var bundles = [];
      var totalLayers = 0;

      for (var ti = 0; ti < targets.length; ti++) {
        var sel = targets[ti];
        var rootBox = sel.absoluteBoundingBox || {
          x: 0,
          y: 0,
          width: sel.width || 375,
          height: sel.height || 667
        };
        var state = { count: 0, maxNodes: perArtboardCap, colors: new Set(), assets: [], annotations: [] };
        var root = await extractLayerTree(sel, { x: rootBox.x, y: rootBox.y }, state, vars.varMap);
        if (!root) continue;
        totalLayers += state.count;

        var screenshotDataUrl;
        if (captureScreenshots) {
          screenshotDataUrl = await exportSmartScreenshot(sel, rootBox);
        }

        var bgColor = (root.fills && root.fills[0] && root.fills[0].color) || '#FFFFFF';

        var existingHex = new Set(
          vars.tokens
            .filter(function (t) { return t.category === 'color'; })
            .map(function (t) { return String(t.value).toUpperCase(); })
        );
        var fallbackColors = Array.from(state.colors)
          .filter(function (hex) { return !existingHex.has(hex.toUpperCase()); })
          .slice(0, vars.tokens.length ? 12 : 24)
          .map(function (hex, idx) {
            return {
              name: '--color-' + (idx + 1),
              category: 'color',
              value: hex
            };
          });

        var photoRun = await collectPhotoBytes(root, MAX_PHOTOS_PER_DECK);
        var photoBytes = photoRun.photos;
        var capped = state.count >= perArtboardCap;
        var tokens = vars.tokens.concat(fallbackColors);
        var nodeSlug = String(sel.id || 'node').replace(/[^a-zA-Z0-9]/g, '-');
        // The key is case-sensitive in Figma. `slugToken()` is for readable labels and lowercases it, which
        // made distinct files with names/keys differing only by case collide in DevReady's upsert store.
        var stableId = 'figma-' + (fileKeySafe || fileSlug) + '-' + nodeSlug;

        bundles.push({
          version: 1,
          id: stableId,
          name: sel.name || 'Figma Frame',
          fileName: fileName,
          pageName: pageName,
          // The address of the pixels, not the pixels: ~22 characters so the clipboard stays lean, and enough
          // for the web app to fetch each photo from Figma when a Figma credential is connected.
          fileKey: fileKeySafe || undefined,
          status: 'ready',
          updatedAt: nowIso,
          source: 'figma-plugin',
          pluginVersion: '2.4.11',
          canvasX: round(rootBox.x),
          canvasY: round(rootBox.y),
          width: Math.max(1, round(rootBox.width)),
          height: Math.max(1, round(rootBox.height)),
          backgroundColor: bgColor,
          screenshotDataUrl: screenshotDataUrl,
          // Bytes for the layers that carry an imageHash. Consumed — and removed — by the UI before anything
          // is stringified, because a Uint8Array must never reach JSON.
          photos: photoBytes.length ? photoBytes : undefined,
          notes: [
            capped ? 'Frame capped at ' + perArtboardCap + ' layers by the plugin — deeper groups were skipped.' : '',
            photoRun.capped
              ? 'Only the first ' + MAX_PHOTOS_PER_DECK + ' of ' + photoRun.count + ' image fills travel with one copy; the rest stay markers.'
              : ''
          ]
            .filter(Boolean)
            .join(' ') || undefined,
          root: root,
          tokens: tokens,
          tokenModes: vars.variableModes.length > 1 ? vars.variableModes : undefined,
          annotations: state.annotations.length ? state.annotations : undefined,
          assets: state.assets
        });
      }

      if (!bundles.length) {
        figma.ui.postMessage({ type: 'error', message: 'Selected layers are hidden or empty.' });
        return;
      }

      figma.ui.postMessage({
        type: 'extracted',
        mode: msg.mode,
        bundle: bundles[0],
        bundles: bundles,
        layerCount: totalLayers
      });
    } catch (e) {
      figma.ui.postMessage({
        type: 'error',
        message: e && e.message ? e.message : 'Extraction failed'
      });
    }
  }
};
