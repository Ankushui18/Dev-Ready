import type { InspectLayer } from '../types';

export interface A11yFinding {
  id: string;
  layerId: string;
  layerName: string;
  category: 'contrast' | 'touch-target' | 'text-size';
  severity: 'error' | 'warning' | 'pass';
  title: string;
  detail: string;
  fg?: string;
  bg?: string;
  ratio?: number;
}

import { parseCssColor } from './color';

/**
 * A colour as three sRGB channels plus alpha, or null.
 *
 * This used to be a local `parseHex` that stripped a leading `#` and then took `clean.length >= 6` as licence to
 * slice. `rgba(0, 0, 0, 0.5)` has length 18, so it was sliced into `parseInt('rg', 16)` — **NaN** — and NaN is a
 * number, so every caller's "could not parse" branch (`if (ratio !== null)`) was skipped: a text layer in any
 * CSS colour that was not a hex got the verdict `WCAG AAA Pass (NaN:1)`, the highest grade the panel prints. The
 * same was true of `hsl(...)`, of 4- and 8-digit hex, and of any string at least 6 characters long. That is
 * audit G-06, and the README's own promise — "unmeasurable contrast … is flagged" — was the claim it broke.
 *
 * Parsing now defers to `color.ts`, the one place the product knows the whole CSS colour grammar, and the alpha
 * channel is carried through rather than dropped: `rgba(#fff, 0.2)` on white is white, not black.
 */
function parseColor(input: unknown): [number, number, number, number] | null {
  const c = parseCssColor(input);
  if (!c) return null;
  const [r, g, b] = [c.r, c.g, c.b];
  if (![r, g, b].every(v => Number.isFinite(v))) return null;
  return [r, g, b, Math.min(1, Math.max(0, c.a))];
}

function relLuminance([r, g, b]: [number, number, number, number] | number[]): number {
  const toLin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
}

export function contrastRatio(fgHex: string | null, bgHex: string | null): number | null {
  const fg = parseColor(fgHex);
  const bg = parseColor(bgHex);
  if (!fg || !bg) return null;
  // An alpha-bearing foreground is composited onto the background first. WCAG measures the colour a person
  // actually sees; treating `rgba(255,255,255,.15)` as white on white reports a 21:1 triumph over text that is
  // effectively invisible.
  const visible: [number, number, number] =
    fg[3] >= 1
      ? [fg[0], fg[1], fg[2]]
      : [
          Math.round(fg[0] * fg[3] + bg[0] * (1 - fg[3])),
          Math.round(fg[1] * fg[3] + bg[1] * (1 - fg[3])),
          Math.round(fg[2] * fg[3] + bg[2] * (1 - fg[3]))
        ];
  const l1 = relLuminance(visible);
  const l2 = relLuminance([bg[0], bg[1], bg[2]]);
  if (!Number.isFinite(l1) || !Number.isFinite(l2)) return null;
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  const ratio = Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
  return Number.isFinite(ratio) ? ratio : null;
}

function blendHex(fgHex: string | null, alpha: number, bgHex: string | null): string | null {
  const fg = parseColor(fgHex);
  const bg = parseColor(bgHex);
  // Returning the un-blended input was how an unparseable colour survived to be measured as if it were a
  // number: `rgba(…)` blended into `#NaNNaNNaN`, which the old parser then happily sliced. Null means "I do not
  // know this colour", and the caller has to say so rather than guess.
  if (!fg || !bg) return null;
  const a = Number.isFinite(alpha) ? Math.min(1, Math.max(0, alpha)) : 1;
  const r = Math.round(fg[0] * a + bg[0] * (1 - a));
  const g = Math.round(fg[1] * a + bg[1] * (1 - a));
  const b = Math.round(fg[2] * alpha + bg[2] * (1 - alpha));
  return '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('');
}

export function runA11yAudit(root: InspectLayer, artboardBg = '#FFFFFF'): A11yFinding[] {
  const findings: A11yFinding[] = [];

  // null means "this colour could not be read", which is a different state from '#000000' and must not be
  // flattened into one. Findings keep the undefined that the interface expects.
  const opt = (v: string | null): string | undefined => v ?? undefined;

  function walk(node: InspectLayer, inheritedBg: string | null) {
    if (node.visible === false) return;

    let currentBg: string | null = inheritedBg;
    if (node.type !== 'TEXT' && node.fills && node.fills.length > 0) {
      const solid = node.fills.find(f => f.type === 'SOLID' && f.color);
      if (solid && solid.color) {
        const op = (solid.opacity ?? 1) * (node.opacity ?? 1);
        currentBg = op >= 0.99 ? solid.color : blendHex(solid.color, op, inheritedBg);
        // A background the engine cannot read makes every text layer on top of it unmeasurable, not perfect.
      }
    }

    // 1. Contrast + font-size check on TEXT layers
    if (node.type === 'TEXT' && node.typography) {
      const fgFill = node.fills?.find(f => f.type === 'SOLID' && f.color);
      if (fgFill?.color) {
        const fgOp = (fgFill.opacity ?? 1) * (node.opacity ?? 1);
        const effFg = fgOp >= 0.99 ? fgFill.color : blendHex(fgFill.color, fgOp, currentBg ?? '');
        const ratio = contrastRatio(effFg, currentBg);
        if (ratio === null) {
          // The branch the old parser made unreachable. A colour DevReady cannot read is not a colour that
          // passes: it is a colour nobody has checked, and the panel has to say that in those words.
          findings.push({
            id: `contrast-unknown-${node.id}`,
            layerId: node.id,
            layerName: node.name,
            category: 'contrast',
            severity: 'warning',
            title: 'Contrast not measurable',
            detail: `Text colour ${fgFill.color || '(none)'} on ${currentBg || '(unknown)'} could not be parsed as a CSS colour, so its contrast ratio is unknown rather than passing.`,
            fg: effFg ?? fgFill.color,
            bg: currentBg ?? undefined
          });
        } else {
          // G-07. WCAG defines "large text" as 24px, or 18.66px at weight 700+ — 18pt/14pt at the usual 96dpi,
          // not 18px/14px. Reading the point sizes as pixel sizes handed the looser 3:1 bar to every layer
          // between 18 and 23.99px, which is most of the body copy in a typical design file.
          const isLarge = node.typography.fontSize >= 24 || (node.typography.fontSize >= 18.66 && node.typography.fontWeight >= 700);
          const minAA = isLarge ? 3.0 : 4.5;
          const minAAA = isLarge ? 4.5 : 7.0;
          if (ratio < minAA) {
            findings.push({
              id: `contrast-${node.id}`,
              layerId: node.id,
              layerName: node.name,
              category: 'contrast',
              severity: 'error',
              title: `Low text contrast (${ratio}:1)`,
              detail: `Requires ≥ ${minAA}:1 for WCAG AA (${isLarge ? 'large' : 'normal'} text).`,
              fg: opt(effFg),
              bg: opt(currentBg),
              ratio
            });
          } else if (ratio < minAAA) {
            findings.push({
              id: `contrast-ok-${node.id}`,
              layerId: node.id,
              layerName: node.name,
              category: 'contrast',
              severity: 'pass',
              title: `WCAG AA Pass (${ratio}:1)`,
              detail: `Meets AA (${minAA}:1). Raise to 7:1 for AAA.`,
              fg: opt(effFg),
              bg: opt(currentBg),
              ratio
            });
          } else {
            findings.push({
              id: `contrast-aaa-${node.id}`,
              layerId: node.id,
              layerName: node.name,
              category: 'contrast',
              severity: 'pass',
              title: `WCAG AAA Pass (${ratio}:1)`,
              detail: `Excellent legibility against ${(currentBg || '').toUpperCase()}.`,
              fg: opt(effFg),
              bg: opt(currentBg),
              ratio
            });
          }
        }
      }

      if (node.typography.fontSize < 12) {
        findings.push({
          id: `text-size-${node.id}`,
          layerId: node.id,
          layerName: node.name,
          category: 'text-size',
          severity: 'warning',
          title: `Small font size (${node.typography.fontSize}px)`,
          detail: 'Text smaller than 12px can be difficult to read on mobile & standard displays.'
        });
      }
    }

    // 2. Touch target size check on interactive elements (buttons, inputs, controls)
    // The name is the only signal a pasted deck carries, and an instance is named `Instance 42` — the thing it
    // is an instance OF is the useful name, and Figma puts it in `componentName`. Without it every button that
    // came from a component library passes the 44px rule silently, which is the exact population that has
    // shipped a 24px tap target.
    const INTERACTIVE_HINT = /\b(btn|button|cta|input|toggle|switch|tab|close|icon-btn|iconbutton|link|chip|field|checkbox|radio|select|dropdown|search|fab|menu)\b/i;
    const looksInteractive =
      node.interactive || INTERACTIVE_HINT.test(node.name) || INTERACTIVE_HINT.test(node.componentName || '');
    if (looksInteractive && node.id !== root.id) {
      const small = `${Math.round(node.width)}×${Math.round(node.height)}px`;
      if (node.width < 24 || node.height < 24) {
        // G-07 again: 44×44 is Apple's HIG figure and WCAG's *AAA* success criterion (2.5.5). The AA bar a
        // design review is actually held to is 2.5.8 — 24×24 — and calling a 30px button a WCAG miss was
        // wrong in a way that made the report easy to dismiss. Below 24 is a real failure, so it is an error.
        findings.push({
          id: `touch-${node.id}`,
          layerId: node.id,
          layerName: node.name,
          category: 'touch-target',
          severity: 'error',
          title: `Touch target below WCAG AA (${small})`,
          detail: 'WCAG 2.2 SC 2.5.8 requires at least 24×24px. This target is smaller than that.'
        });
      } else if (node.width < 44 || node.height < 44) {
        findings.push({
          id: `touch-aaa-${node.id}`,
          layerId: node.id,
          layerName: node.name,
          category: 'touch-target',
          severity: 'warning',
          title: `Touch target under 44px (${small})`,
          detail: 'Meets WCAG 2.2 AA (24×24). 44×44 is WCAG AAA (2.5.5) and the Apple HIG minimum for touch.'
        });
      }
    }

    if (node.children) {
      for (const c of node.children) walk(c, currentBg);
    }
  }

  walk(root, artboardBg);
  // Sort: errors first, then warnings, then passes
  const order = { error: 0, warning: 1, pass: 2 };
  findings.sort((a, b) => order[a.severity] - order[b.severity]);
  return findings;
}
