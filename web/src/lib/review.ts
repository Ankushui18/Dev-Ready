/**
 * The pre-handoff review: does this design follow its own system, and what will that cost the developer?
 *
 * Zeplin sells this as "AI Design Review" — a paid, screen-capped scan for off-styleguide colours, off-grid
 * spacing and text styles that are not in the guide. Every one of those questions is arithmetic over a layer
 * tree, and DevReady already holds the tree, so it belongs here: pure, offline, no model, no meter.
 *
 * What this module deliberately is **not**:
 *   * a second contrast or touch-target engine — `a11y.ts` owns those and this file only counts their results;
 *   * a second conversion check — `preflight.ts` owns "will the generated code need editing", and its rows are
 *     already in the artefacts. Overlapping them would print the same warning twice in one file, which is how a
 *     report stops being read.
 * So the review answers the one question neither of them asks: how much of this design is *named*, and which
 * values are outside the scale the file itself uses.
 *
 * Like `preflight.ts`, it has to be total: the share dialog calls it on whatever is in the workspace, and a
 * review that throws is a share button that does nothing. A malformed deck gets an empty review, never a crash.
 */
import type { DevReadyBundle } from '../types';
import { runA11yAudit } from './a11y';
import { runDesignLint } from './lint';
import { runPreflight } from './preflight';
import { buildStyleguide } from './styleguide';

export type ReviewLevel = 'fix' | 'note' | 'ok';
export type ReviewCategory = 'colour' | 'spacing' | 'type' | 'a11y' | 'structure';

export interface ReviewItem {
  id: string;
  level: ReviewLevel;
  category: ReviewCategory;
  /** The row a person reads. A number and a noun, never an adjective. */
  label: string;
  /** The measured facts behind it, capped: the full lists live in the panels. */
  detail: string;
  /** What the receiving agent should do with it — an agent cannot edit the Figma file, so this is not `detail`. */
  agent?: string;
}

export interface ReviewStats {
  layers: number;
  /** Palette entries the styleguide found, and how many of them carry a token name. */
  colours: number;
  namedColours: number;
  /** Distinct text styles, and how many of the file's tokens are typography tokens. */
  typeStyles: number;
  typeTokens: number;
  /** The spacing step `lint.ts` measured the deck against. */
  gridBase: number;
  offGridValues: number;
  unboundColourLayers: number;
  contrastFailures: number;
  touchFailures: number;
  conversionScore: number;
}

export interface HandoffReview {
  verdict: string;
  items: ReviewItem[];
  counts: { fix: number; note: number; ok: number };
  stats: ReviewStats;
  /** Nothing to report: the artefact prints one line instead of a section. */
  clean: boolean;
}

const EMPTY_STATS: ReviewStats = {
  layers: 0,
  colours: 0,
  namedColours: 0,
  typeStyles: 0,
  typeTokens: 0,
  gridBase: 4,
  offGridValues: 0,
  unboundColourLayers: 0,
  contrastFailures: 0,
  touchFailures: 0,
  conversionScore: 100
};

/**
 * `list(3, 'value')` → "3 values", "1 value". Same reasoning as `preflight.ts`'s `count()`.
 *
 * Labels still have to survive it: a row that reads "7 palette colours has no token name" is a row someone
 * notices, and the fix is not a smarter verb table but a phrasing whose verb does not depend on the count —
 * "7 of 14 palette colours are unnamed" is correct for every number, so that is the shape used below.
 */
function list(n: number, singular: string, plural = `${singular}s`): string {
  return `${n} ${n === 1 ? singular : plural}`;
}

/** Joining measured facts with commas, in groups of two: "6 contrast failures and 4 small tap targets". */
function andList(parts: string[]): string {
  const kept = parts.filter(Boolean);
  return kept.length > 1 ? `${kept.slice(0, -1).join(', ')} and ${kept[kept.length - 1]}` : kept[0] || '';
}

/** How many hexes are worth naming before the line stops being readable. */
const HEX_PREVIEW = 4;

export function buildHandoffReview(bundle: DevReadyBundle, screens?: DevReadyBundle[]): HandoffReview {
  const items: ReviewItem[] = [];
  const stats: ReviewStats = { ...EMPTY_STATS };

  // Total, by construction: every reader below tolerates a missing field, and the caller is a dialog that must
  // still hand off when one of them does not.
  try {
    const root = bundle?.root;
    if (!root) return finish(items, stats);

    const counted = (node: { children?: unknown[] }, acc: { n: number }): void => {
      acc.n++;
      if (Array.isArray(node.children)) for (const child of node.children) counted(child as never, acc);
    };
    const layerCount = { n: 0 };
    counted(root as never, layerCount);
    stats.layers = layerCount.n;

    const lint = runDesignLint(bundle);
    const guide = buildStyleguide(screens?.length ? screens : [bundle]);
    const a11y = runA11yAudit(root, bundle.backgroundColor || '#FFFFFF');
    const preflight = runPreflight(root, lint);

    stats.gridBase = lint.gridBase;
    stats.offGridValues = lint.counts.grid;
    stats.unboundColourLayers = lint.counts.token;
    stats.contrastFailures = a11y.filter(f => f.category === 'contrast' && f.severity === 'error').length;
    stats.touchFailures = a11y.filter(f => f.category === 'touch-target' && f.severity !== 'pass').length;
    stats.conversionScore = preflight.score;
    stats.colours = guide.colors.length;
    stats.namedColours = guide.colors.filter(c => c.tokenName).length;
    stats.typeStyles = guide.typography.length;
    stats.typeTokens = (bundle.tokens || []).filter(t => t.category === 'typography').length;

    // 1. Colour binding. A palette is only a system if the values have names: an unnamed colour is one the
    //    developer hard-codes, and then re-picks by hand in every dark mode.
    const unnamed = guide.colors.filter(c => !c.tokenName);
    if (guide.colors.length && stats.namedColours === guide.colors.length) {
      items.push({
        id: 'review-colour-bound',
        level: 'ok',
        category: 'colour',
        label: `All ${guide.colors.length} palette colours are named tokens`,
        detail: '',
        agent: 'Every colour in the palette is themeable by name; prefer the token over the literal hex.'
      });
    } else if (unnamed.length) {
      const preview = unnamed.slice(0, HEX_PREVIEW).map(c => c.hex).join(', ');
      items.push({
        id: 'review-colour-unbound',
        level: stats.namedColours === 0 && guide.colors.length > 2 ? 'note' : 'fix',
        category: 'colour',
        label: `${unnamed.length} of ${guide.colors.length} palette colours are unnamed`,
        detail: `${preview}${unnamed.length > HEX_PREVIEW ? ` and ${unnamed.length - HEX_PREVIEW} more` : ''} are painted without a token.`,
        agent: 'Treat those hexes as literals — do not invent token names for them, and do not assume the file has a theme.'
      });
    }

    // 2. The spacing scale, stated with the step it was measured against. "Off-grid" without the number is an
    //    accusation; with it, it is a fact the designer can check against their own file.
    if (stats.offGridValues) {
      // Distinct values, not distinct layers: four nav items sharing one `gap 9px` is one mistake, and a report
      // that lists it four times teaches nobody to fix it once. So the grouping is by the value, with the layers
      // named behind it — which is also the order a designer fixes them in.
      const offenders = lint.issues.filter(i => i.category === 'grid');
      const byValue = new Map<string, string[]>();
      for (const issue of offenders) {
        const values = issue.message.replace(/^Off \d+px grid \(/, '').replace(/\)$/, '') || issue.message;
        byValue.set(values, (byValue.get(values) || []).concat(issue.layerName || 'unnamed layer'));
      }
      const worst = [...byValue.entries()]
        .slice(0, 3)
        .map(([values, names]) => `${values} on ${names.length > 1 ? `${names.length} layers` : names[0]}${
          names.length > 1 ? ` (${names.slice(0, 3).join(', ')}${names.length > 3 ? ', …' : ''})` : ''
        }`)
        .join('; ');
      items.push({
        id: 'review-spacing',
        level: 'note',
        category: 'spacing',
        label: `${stats.offGridValues} spacing ${stats.offGridValues === 1 ? 'value is' : 'values are'} off the ${stats.gridBase}px scale this file uses`,
        detail: worst,
        agent: 'The step was inferred from the deck, not from a rule book: keep the values as measured, and mention the odd ones rather than rounding them to a scale the file does not use.'
      });
    } else if (stats.layers > 0) {
      items.push({
        id: 'review-spacing-clean',
        level: 'ok',
        category: 'spacing',
        label: `Spacing holds to the ${stats.gridBase}px scale this file uses`,
        detail: ''
      });
    }

    // 3. Text styles that are not in the guide — the difference between `type/heading-sm` and `24px/32 Inter`.
    if (stats.typeTokens && stats.typeStyles > stats.typeTokens) {
      items.push({
        id: 'review-type',
        level: 'note',
        category: 'type',
        label: `${stats.typeStyles - stats.typeTokens} of ${stats.typeStyles} painted text styles are not in the guide`,
        detail: `${stats.typeStyles} distinct styles are painted; the file names ${stats.typeTokens}.`,
        agent: 'Use the named styles where they exist; elsewhere copy the literal size, line height and tracking printed per layer.'
      });
    }

    // 4. Accessibility, as counts. The findings themselves are already in the artefact's A11y section — what is
    //    missing there is whether the screen passes at all, which is what a reviewer wants first.
    if (stats.contrastFailures || stats.touchFailures) {
      items.push({
        id: 'review-a11y',
        level: 'fix',
        category: 'a11y',
        label: `${andList([
          stats.contrastFailures ? list(stats.contrastFailures, 'contrast failure', 'contrast failures') : '',
          stats.touchFailures ? list(stats.touchFailures, 'small tap target') : ''
        ])} in this screen`,
        detail: 'The rows are in the Accessibility section below.',
        agent: 'Fix the contrast ratios before shipping; do not treat the generated colours as final.'
      });
    }

    // 5. Unbound fills that the lint counts but the palette cannot show (a fill whose colour is not in the guide
    //    because the guide is workspace-wide). Reported only when it is not already covered by item 1.
    if (stats.unboundColourLayers > unnamed.length && stats.unboundColourLayers > 0) {
      items.push({
        id: 'review-unbound-layers',
        level: 'note',
        category: 'colour',
        label: `${stats.unboundColourLayers} layers are painted in a colour no token names`,
        detail: 'Per-layer rows are in the Design Lint panel.',
        agent: 'Those colours are literals in the design too — emit them as literals rather than guessing a variable name.'
      });
    }

    return finish(items, stats);
  } catch {
    return finish(items, stats);
  }
}

function finish(items: ReviewItem[], stats: ReviewStats): HandoffReview {
  const rank: Record<ReviewLevel, number> = { fix: 0, note: 1, ok: 2 };
  const ordered = [...items].sort((a, b) => rank[a.level] - rank[b.level] || a.id.localeCompare(b.id));
  const counts = {
    fix: ordered.filter(i => i.level === 'fix').length,
    note: ordered.filter(i => i.level === 'note').length,
    ok: ordered.filter(i => i.level === 'ok').length
  };
  const clean = counts.fix === 0 && counts.note === 0;
  const verdict = ordered.length
    ? clean
      ? `Nothing off-system across ${list(stats.layers, 'layer')}.`
      : `${counts.fix ? `${counts.fix} to fix, ` : ''}${counts.note} to note across ${list(
          stats.layers,
          'layer'
        )} · spacing measured against the ${stats.gridBase}px scale this file uses · ${stats.namedColours}/${
          stats.colours
        } colours named`
    : 'Nothing to review — no layers were found.';
  return { verdict, items: ordered, counts, stats, clean };
}

/**
 * The artefact block. Kept to counts and the off-system values themselves, because the a11y rows and the
 * conversion rows are already printed by `buildAiPrompt` — repeating them here is how a spec becomes noise.
 */
export function reviewMarkdown(review: HandoffReview): string[] {
  // A bundle with no tree has no conversion score either: printing "(100/100 conversion, 0 layers)" would be the
  // one case where this block invents a number instead of admitting it measured nothing.
  const lines = [
    review.stats.layers
      ? `## Design-system review (${review.stats.conversionScore}/100 conversion, ${review.stats.layers} layers)`
      : '## Design-system review (nothing to review)'
  ];
  if (!review.items.length) {
    lines.push('- Nothing was reviewed: the bundle carried no layer tree.');
    return lines;
  }
  if (review.clean) {
    lines.push(`- ${review.verdict}`);
    for (const item of review.items) if (item.level === 'ok') lines.push(`- **${item.label}**`);
    return lines;
  }
  for (const item of review.items) {
    if (item.level === 'ok') continue;
    const said = item.detail ? `${/[.!?]$/.test(item.detail) ? item.detail : `${item.detail}.`} ` : '';
    lines.push(`- [${item.level.toUpperCase()}] **${item.label}** — ${said}${item.agent || ''}`);
  }
  const passes = review.items.filter(i => i.level === 'ok');
  if (passes.length) lines.push(`- Checked and clean: ${passes.map(p => p.label.toLowerCase()).join('; ')}.`);
  return lines;
}

/** The machine-readable half, for `mcp-context.json` / `get_design_context`. */
export function reviewJson(review: HandoffReview) {
  return {
    verdict: review.verdict,
    clean: review.clean,
    counts: review.counts,
    stats: review.stats,
    items: review.items.map(i => ({ id: i.id, level: i.level, category: i.category, label: i.label, detail: i.detail || undefined, agent: i.agent || undefined }))
  };
}
