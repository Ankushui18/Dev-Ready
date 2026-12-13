import React, { useEffect, useMemo } from 'react';
import type { DevReadyBundle, InspectLayer } from '../types';
import { ensureGoogleFontsLoaded, fontFamilyStack } from '../lib/googleFonts';
import { AlertTriangle } from 'lucide-react';
import { sanitizeSvg } from '../lib/transfer';
import { MISSING_IMAGE_FILL, MISSING_IMAGE_NOTE, imageFillOf, imageSizing, usableImageUrl } from '../lib/imageFill';
import { strokeBorderStyle, strokeIsOutside, strokeSideWidths, strokeWidth } from '../lib/strokes';
import { decorationValue } from '../lib/typography';

interface ArtboardVectorViewProps {
  bundle: DevReadyBundle;
  scale: number;
  activeMode?: string;
}

function withOpacity(hex: string, opacity?: number): string {
  if (opacity === undefined || opacity >= 0.99) return hex;
  let clean = hex.replace('#', '');
  if (clean.length === 3) {
    clean = clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2];
  }
  if (clean.length === 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${Math.round(opacity * 100) / 100})`;
  }
  return hex;
}

function scaledRadius(radius: number | [number, number, number, number] | undefined, scale: number): string | undefined {
  if (radius === undefined) return undefined;
  if (typeof radius === 'number') {
    if (radius >= 900) return '9999px';
    return `${radius * scale}px`;
  }
  return radius.map(r => (r >= 900 ? '9999px' : `${r * scale}px`)).join(' ');
}

function parseSvgIntrinsicSize(svg: string): { w: number; h: number } | null {
  const tagMatch = svg.match(/<svg\b[^>]*>/i);
  if (!tagMatch) return null;
  const tag = tagMatch[0];
  const wMatch = tag.match(/\bwidth\s*=\s*["']\s*([0-9]+(?:\.[0-9]+)?)(?:px)?\s*["']/i);
  const hMatch = tag.match(/\bheight\s*=\s*["']\s*([0-9]+(?:\.[0-9]+)?)(?:px)?\s*["']/i);
  if (wMatch && hMatch) {
    const w = parseFloat(wMatch[1]);
    const h = parseFloat(hMatch[1]);
    if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
      return { w, h };
    }
  }
  return null;
}

const MAX_RENDER_NODES = 1800;

/**
 * Native DOM vector renderer scaled directly at `scale` (zoom).
 * Memoized + node-capped so huge Figma frames stay 60fps even while hovering/panning.
 */
const ArtboardVectorViewInner: React.FC<ArtboardVectorViewProps> = ({ bundle, scale, activeMode }) => {
  // For miniature thumbnails (< 0.55), render at native 1:1 resolution and CSS-scale down
  // so browser minimum font-size clamping never breaks typography or proportions.
  const isMini = scale < 0.55;
  const s = isMini ? 1 : scale;

  // The face a design names is often not the family Google serves ("Manrope SemiBold" is the static
  // instance of `Manrope`), so asking for the raw name here is what made Manrope files render in
  // Inter. The stack resolves both spellings; the link itself comes from ensureGoogleFontsLoaded.
  // Nothing here is measured from the rendered font — boxes and line counts come from Figma's own
  // numbers and the browser re-lays text out on its own when a swapped face lands — so the only
  // thing worth holding in state is the list of faces nobody can fetch.
  const [missingFonts, setMissingFonts] = React.useState<string[]>([]);
  useEffect(() => {
    const { missing } = ensureGoogleFontsLoaded(bundle.root);
    setMissingFonts(prev => (prev.length === missing.length && prev.every((f, i) => f === missing[i]) ? prev : missing));
  }, [bundle.id, bundle.root]);

  const { tokenByName, tokenByDefaultVal } = useMemo(() => {
    const byName = new Map<string, string>();
    const byVal = new Map<string, string>();
    if (activeMode && bundle.tokens.length > 0) {
      for (const t of bundle.tokens) {
        const modeVal = t.modes?.[activeMode];
        if (!modeVal) continue;
        const clean = t.name.replace(/^--/, '');
        byName.set(clean, modeVal);
        byName.set(`--${clean}`, modeVal);
        if (t.category === 'color') {
          byVal.set(t.value.toLowerCase(), modeVal);
        }
      }
    }
    return { tokenByName: byName, tokenByDefaultVal: byVal };
  }, [bundle.tokens, activeMode]);

  const resolveColor = (color?: string, token?: string): string | undefined => {
    if (token && tokenByName.has(token)) return tokenByName.get(token);
    if (color && tokenByDefaultVal.has(color.toLowerCase())) {
      return tokenByDefaultVal.get(color.toLowerCase());
    }
    return color;
  };

  const renderedTree = useMemo(() => {
    const budget = { count: 0 };

    const resolveFill = (node: InspectLayer): string | undefined => {
      const f = node.fills?.[0];
      if (!f) return undefined;
      if (f.type === 'LINEAR_GRADIENT' && f.gradient) return f.gradient;
      const resolved = resolveColor(f.color, f.token);
      if (f.type === 'SOLID' && resolved) {
        return withOpacity(resolved, f.opacity);
      }
      return undefined;
    };

    const resolveShadow = (node: InspectLayer): string | undefined => {
      const shadows = (node.effects || []).filter(e => e.type === 'DROP_SHADOW' || e.type === 'INNER_SHADOW');
      if (!shadows.length) return undefined;
      return shadows
        .map(
          sh =>
            `${sh.type === 'INNER_SHADOW' ? 'inset ' : ''}${(sh.x || 0) * s}px ${(sh.y || 0) * s}px ${sh.blur * s}px ${(sh.spread || 0) * s}px ${sh.color || 'rgba(0,0,0,0.18)'}`
        )
        .join(', ');
    };

    const renderNode = (node: InspectLayer, parentX: number, parentY: number): React.ReactNode => {
      if (node.visible === false || budget.count >= MAX_RENDER_NODES) return null;
      budget.count++;
      const fill = resolveFill(node);
      const stroke = node.strokes?.[0];
      const strokeColor = stroke ? resolveColor(stroke.color, stroke.token) || stroke.color : undefined;

      const hasSvg = Boolean(node.svg);
      const radiusVal =
        node.type === 'ELLIPSE' && node.radius === undefined
          ? '50%'
          : scaledRadius(node.radius, s);

      const style: React.CSSProperties = {
        position: 'absolute',
        left: (node.x - parentX) * s,
        top: (node.y - parentY) * s,
        width: node.width * s,
        height: node.height * s,
        boxSizing: 'border-box',
        borderRadius: radiusVal,
        opacity: node.opacity,
        boxShadow: hasSvg ? undefined : resolveShadow(node),
        overflow: hasSvg ? 'visible' : node.clipsContent ? 'hidden' : undefined
      };

      // Never draw CSS box borders around exported vector SVGs — the SVG geometry already contains its exact strokes
      if (!hasSvg && stroke && strokeColor) {
        const borderStyle = strokeBorderStyle(stroke);
        const sides = strokeSideWidths(stroke);
        if (strokeIsOutside(stroke)) {
          // Outside the box, like Figma draws it — a CSS border would sit inside and shrink the content.
          style.outline = `${Math.max(1, strokeWidth(stroke) * s)}px ${borderStyle} ${strokeColor}`;
          style.outlineOffset = '0px';
        } else if (sides) {
          style.borderStyle = borderStyle;
          style.borderColor = strokeColor;
          style.borderWidth = sides.map(w => `${Math.max(0, w * s)}px`).join(' ');
        } else {
          style.border = `${Math.max(1, strokeWidth(stroke) * s)}px ${borderStyle} ${strokeColor}`;
        }
      }

      if (node.rotation && Math.abs(node.rotation) > 0.01) {
        style.transform = `rotate(${node.rotation}deg)`;
        style.transformOrigin = 'center center';
      }

      const layerBlur = (node.effects || []).find(e => e.type === 'LAYER_BLUR');
      if (layerBlur && layerBlur.blur > 0) {
        style.filter = `blur(${layerBlur.blur * s}px)`;
      }
      const bgBlur = (node.effects || []).find(e => e.type === 'BACKGROUND_BLUR');
      if (bgBlur && bgBlur.blur > 0) {
        const blurPx = `blur(${bgBlur.blur * s}px)`;
        style.backdropFilter = blurPx;
        style.WebkitBackdropFilter = blurPx;
      }

      if (node.type === 'TEXT') {
        style.color = fill || '#111827';
        style.whiteSpace = 'pre-wrap';
        style.wordBreak = 'break-word';
        if (node.typography) {
          const t = node.typography;
          style.fontFamily = fontFamilyStack(t);
          style.fontSize = t.fontSize * s;
          style.fontWeight = t.fontWeight;
          if (t.italic) style.fontStyle = 'italic';
          style.lineHeight = `${t.lineHeight * s}px`;
          if (t.letterSpacing) {
            style.letterSpacing = `${t.letterSpacing * s}px`;
          }
          const deco = decorationValue(t.decoration);
          if (deco) style.textDecoration = deco;
          if (t.textTransform === 'UPPERCASE') style.textTransform = 'uppercase';
          else if (t.textTransform === 'LOWERCASE') style.textTransform = 'lowercase';
          else if (t.textTransform === 'CAPITALIZE') style.textTransform = 'capitalize';

          const textStr = node.text || '';
          const isSingleLine = !textStr.includes('\n') && node.height <= t.lineHeight * 1.65;
          if (isSingleLine) {
            style.display = 'flex';
            style.alignItems = 'center';
            style.whiteSpace = 'nowrap';
            style.wordBreak = 'normal';
            style.overflow = 'visible';
            if (t.textAlign === 'CENTER') {
              style.justifyContent = 'center';
              style.textAlign = 'center';
            } else if (t.textAlign === 'RIGHT') {
              style.justifyContent = 'flex-end';
              style.textAlign = 'right';
            }
          } else {
            if (t.textAlign === 'CENTER') style.textAlign = 'center';
            else if (t.textAlign === 'RIGHT') style.textAlign = 'right';
          }
        }
        return (
          <div key={node.id} style={style}>
            {node.text || ''}
          </div>
        );
      }

      if (hasSvg && node.svg) {
        const cleanSvg = sanitizeSvg(node.svg) || '';
        const intrinsic = parseSvgIntrinsicSize(cleanSvg);
        // Figma's absoluteBoundingBox excludes stroke overhang (and collapses 1D lines to height=0 -> 1px),
        // while exportAsync({ format: 'SVG' }) emits the exact rendered pixel width/height including strokes.
        // Without expanding the inner SVG slot to its intrinsic size, CSS width:100%/height:100% + preserveAspectRatio="meet"
        // shrinks horizontal arrows/lines by ~50% and thins strokes on vector icons.
        let svgRenderW = node.width;
        let svgRenderH = node.height;
        if (
          intrinsic &&
          (intrinsic.w > node.width || intrinsic.h > node.height) &&
          intrinsic.w - node.width <= 16 &&
          intrinsic.h - node.height <= 16
        ) {
          svgRenderW = Math.max(node.width, intrinsic.w);
          svgRenderH = Math.max(node.height, intrinsic.h);
        }
        const needsExpandedSlot = svgRenderW > node.width + 0.05 || svgRenderH > node.height + 0.05;
        return (
          <div
            key={node.id}
            className="vector-svg-host"
            style={{ ...style, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          >
            <span
              className="vector-svg-inner"
              style={
                needsExpandedSlot
                  ? { width: svgRenderW * s, height: svgRenderH * s, flexShrink: 0, display: 'block' }
                  : { width: '100%', height: '100%', display: 'block' }
              }
              dangerouslySetInnerHTML={{ __html: cleanSvg }}
            />
          </div>
        );
      }

      if (fill) {
        if (fill.startsWith('linear-gradient')) {
          style.background = fill;
        } else {
          style.backgroundColor = fill;
        }
      }

      // An `IMAGE` fill paints from `layer.imageUrl`, and nothing else. Both halves of that sentence have
      // been the bug: the canvas used to read `fills` only, so a screen imported from the Figma API — where
      // the URLs are real — showed grey voids where every photo should be, while the Code tab and the
      // Preview iframe happily emitted `background-image` for the same layer. Same geometry, same radius,
      // same clip: the image belongs to the box, so it goes on the box.
      const imageFill = imageFillOf(node);
      const imageUrl = usableImageUrl(node.imageUrl);
      if (imageUrl) {
        const sizing = imageSizing(imageFill?.scaleMode);
        style.backgroundImage = `url("${imageUrl}")`;
        style.backgroundSize = sizing.size;
        style.backgroundRepeat = sizing.repeat;
        style.backgroundPosition = 'center';
      } else if (imageFill) {
        style.backgroundImage = MISSING_IMAGE_FILL;
      }

      return (
        <div
          key={node.id}
          style={style}
          title={imageUrl || !imageFill ? undefined : MISSING_IMAGE_NOTE}
        >
          {node.children?.map(child => renderNode(child, node.x, node.y))}
        </div>
      );
    };

    return renderNode(bundle.root, bundle.root.x, bundle.root.y);
  }, [bundle.root, s, tokenByName, tokenByDefaultVal]);

  const rootBg =
    bundle.backgroundColor === 'transparent'
      ? 'transparent'
      : resolveColor(bundle.backgroundColor, bundle.root.fills?.[0]?.token) || bundle.backgroundColor;

  if (isMini) {
    return (
      <div
        style={{
          position: 'relative',
          width: bundle.width * scale,
          height: bundle.height * scale,
          overflow: 'hidden'
        }}
      >
        <div
          className="artboard-vector-root"
          style={{
            width: bundle.width,
            height: bundle.height,
            backgroundColor: rootBg,
            transform: `scale(${scale})`,
            transformOrigin: 'top left'
          }}
        >
          {renderedTree}
        </div>
      </div>
    );
  }

  return (
    <div
      className="artboard-vector-root"
      style={{
        width: bundle.width * scale,
        height: bundle.height * scale,
        backgroundColor: rootBg
      }}
    >
      {renderedTree}
      {/* A licensed face Google Fonts does not host cannot be fetched by anybody — say so on the
          artboard instead of letting the designer conclude the import dropped their font. Hidden on
          thumbnails, where there is no room and no decision to make. */}
      {!isMini && missingFonts.length > 0 && (
        <div
          className="font-missing-note"
          title="Google Fonts does not host these families, so neither the studio nor any generated code can load them. Self-host the woff2 files, or swap to a hosted family."
        >
          <AlertTriangle size={12} />
          <span>
            {missingFonts.slice(0, 3).join(', ')}
            {missingFonts.length > 3 ? ` +${missingFonts.length - 3} more` : ''} not on Google Fonts
          </span>
        </div>
      )}
    </div>
  );
};

export const ArtboardVectorView = React.memo(ArtboardVectorViewInner);
