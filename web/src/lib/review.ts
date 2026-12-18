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
 * A finding can be **answered** — `bundle.reviewAcks`, recorded from the share dialog with a reason. Two rules
 * make that safe rather than a mute button. An ack is keyed on the finding's id *hashed with the values it
 * measured* (`ackKeyFor`, FNV-1a: stable across reloads, machines and pastes, which rules out `Date.now`, a
 * label hash, and object order), so a design that changes under an accepted exception brings the finding back on
 * its own and the artefact says the reason no longer matches. And an answered row is never hidden: it prints as
 * `[ACCEPTED] … decided as intentional: "<reason>"`, because the developer still has to know the 9px was decided.
 * Contrast and tap-target findings get no key at all — accessibility is not a style preference.
 *
 * Like `preflight.ts`, it has to be total: the share dialog calls it on whatever is in the workspace, and a
 * review that throws is a share button that does nothing. A malformed deck gets an empty review, never a crash.
 */
import type { DevReadyBundle, ReviewAck } from '../types';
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
  /**
   * What the finding was measured from, before hashing (`gap 3px, gap 9px`). Kept on the item because a designer
   * being asked "why is this intentional?" deserves to see the number they are answering for.
   */
  stamp?: string;
  /** The identity an ack is recorded against: `id` + a hash of `stamp`. Empty for rows that cannot be ignored. */
  ackKey?: string;
  /** Set when the deck carries an ack for `ackKey`. The row does not disappear — it becomes a stated exception. */
  ack?: ReviewAck;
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
  // G-06: a colour the audit cannot parse is neither a pass nor a failure. The stats used to have no slot for it,
  // which meant the handoff artefact — the thing a developer actually reads — was quieter about unverified text
  // than the panel was.
  contrastUnmeasured: number;
  touchFailures: number;
  conversionScore: number;
}

export interface HandoffReview {
  verdict: string;
  items: ReviewItem[];
  counts: { fix: number; note: number; ok: number; accepted: number };
  stats: ReviewStats;
  /** Nothing left to fix: every remaining finding is either a pass or a stated exception. */
  clean: boolean;
  /**
   * Acks the deck carries that no longer match anything measured — because the value changed, or because the
   * finding was fixed and the note was left behind. Printed as one row, never as a list: it is a prompt to
   * re-read the review, not a finding in itself.
   */
  staleAcks: ReviewAck[];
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
  contrastUnmeasured: 0,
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

/**
 * FNV-1a, in base36. An ack outlives a session, so its identity has to be stable across reloads and machines —
 * which rules out `Math.random`, `Date.now`, object iteration order of a parsed paste, and a JSON string of the
 * whole item (a reworded label would orphan every ack in every saved deck). A hash of the *measured values* is
 * the only thing that is both stable and meaningful.
 */
function fingerprint(parts: string[]): string {
  const text = parts.filter(Boolean).sort().join('|');
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return text ? `${h.toString(36)}:${text.length.toString(36)}` : '';
}

/** The key an ack is stored under. Empty string means "this row cannot be ignored". */
function ackKeyFor(id: string, stamp: string): string {
  const fp = fingerprint(stamp.split(',').map(x => x.trim()));
  return fp ? `${id}:${fp}` : '';
}

/**
 * A designer's answer, normalised. The reason is the payload — an ack with no reason is the same finding
 * silently muted, which is the failure mode this whole feature exists to avoid — so an empty one removes the ack.
 */
export function withReviewAck(acks: ReviewAck[] | undefined, key: string, reason: string): ReviewAck[] {
  const text = (reason || '').replace(/\s+/g, ' ').trim().slice(0, 240);
  const rest = (acks || []).filter(a => a.key !== key);
  return text ? [...rest, { key, reason: text, at: new Date().toISOString() }] : rest;
}

export function withoutReviewAck(acks: ReviewAck[] | undefined, key: string): ReviewAck[] {
  return (acks || []).filter(a => a.key !== key);
}

export function buildHandoffReview(bundle: DevReadyBundle, screens?: DevReadyBundle[]): HandoffReview {
  const items: ReviewItem[] = [];
  const stats: ReviewStats = { ...EMPTY_STATS };

  // Total, by construction: every reader below tolerates a missing field, and the caller is a dialog that must
  // still hand off when one of them does not.
  try {
    const root = bundle?.root;
    if (!root) return finish(items, stats, bundle?.reviewAcks);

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
    stats.contrastUnmeasured = a11y.filter(f => f.category === 'contrast' && f.severity === 'warning').length;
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
        stamp: unnamed.map(c => c.hex).join(', '),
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
        stamp: `${stats.gridBase}px: ${[...byValue.keys()].join(', ')}`,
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
        stamp: guide.typography.map(t => `${t.fontFamily} ${t.fontWeight} ${t.fontSize}/${t.lineHeight}`).join(', '),
        agent: 'Use the named styles where they exist; elsewhere copy the literal size, line height and tracking printed per layer.'
      });
    }

    // 4. Accessibility, as counts. The findings themselves are already in the artefact's A11y section — what is
    //    missing there is whether the screen passes at all, which is what a reviewer wants first.
    if (stats.contrastFailures || stats.touchFailures || stats.contrastUnmeasured) {
      items.push({
        id: 'review-a11y',
        // 'fix' only when a ratio actually fails AA; an unverified colour is a 'note' — the developer may
        // resolve it by re-picking a hex, or by measuring it by hand, and neither is a defect in the file.
        level: stats.contrastFailures ? 'fix' : 'note',
        category: 'a11y',
        label: `${andList([
          stats.contrastFailures ? list(stats.contrastFailures, 'contrast failure', 'contrast failures') : '',
          stats.contrastUnmeasured
            ? `${list(stats.contrastUnmeasured, 'colour')} ${stats.contrastUnmeasured === 1 ? 'has' : 'have'} contrast that cannot be measured`
            : '',
          stats.touchFailures ? list(stats.touchFailures, 'small tap target') : ''
        ])} in this screen`,
        detail: stats.contrastUnmeasured
          ? 'The rows are in the Accessibility section below. Unmeasured means the fill is not a colour DevReady can parse — rewrite it as hex, rgb() or hsl() in the design file, or check it by hand.'
          : 'The rows are in the Accessibility section below.',
        agent: stats.contrastUnmeasured
          ? 'Do not treat an unmeasured colour as a pass. Either resolve it to a literal colour or record the ratio you measured.'
          : 'Fix the contrast ratios before shipping; do not treat the generated colours as final.'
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
        // The layer names, not the count: rename a layer and the exception you accepted for it should not be
        // silently inherited by whatever new layer happens to keep the total at 16.
        stamp: lint.issues
          .filter(i => i.category === 'token')
          .map(i => `${i.layerName}:${i.layerId}`)
          .join(', '),
        agent: 'Those colours are literals in the design too — emit them as literals rather than guessing a variable name.'
      });
    }

    return finish(items, stats, bundle.reviewAcks);
  } catch {
    return finish(items, stats, bundle?.reviewAcks);
  }
}

function finish(items: ReviewItem[], stats: ReviewStats, acks?: ReviewAck[]): HandoffReview {
  // Applying the acks is a *match*, not a filter: an ack only lands on a row whose measured values still hash to
  // the same key. That is what makes the feature safe to keep on a deck for a week — the design moving under an
  // accepted exception brings the finding back on its own.
  const byKey = new Map<string, ReviewAck>();
  for (const a of acks || []) {
    if (a && typeof a.key === 'string' && typeof a.reason === 'string' && a.reason.trim()) byKey.set(a.key, a);
  }
  const matched = new Set<string>();
  const stamped = items.map(item => {
    const key = item.stamp ? ackKeyFor(item.id, item.stamp) : '';
    const ack = key ? byKey.get(key) : undefined;
    if (ack) matched.add(key);
    return { ...item, ackKey: key || undefined, ack };
  });
  const staleAcks = [...byKey.values()].filter(a => !matched.has(a.key));

  // fix, then note, then accepted, then the passes. An accepted row stays visible on purpose: the developer
  // needs to know the 9px was decided, not that it was never found.
  const rank = (i: ReviewItem): number => (i.ack ? 2 : i.level === 'fix' ? 0 : i.level === 'note' ? 1 : 3);
  const ordered = [...stamped].sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id));
  const counts = {
    fix: ordered.filter(i => i.level === 'fix' && !i.ack).length,
    note: ordered.filter(i => i.level === 'note' && !i.ack).length,
    ok: ordered.filter(i => i.level === 'ok' && !i.ack).length,
    accepted: ordered.filter(i => i.ack).length
  };
  let clean = counts.fix === 0 && counts.note === 0;
  // A stale ack whose finding vanished is dead weight; one whose finding is still on the page is a lie in the
  // artefact, and gets said out loud.
  const stillPrinted = new Set(ordered.filter(i => !i.ack).map(i => i.id));
  const staleChanged = staleAcks.filter(a => stillPrinted.has(a.key.split(':')[0]));
  if (staleChanged.length) {
    ordered.unshift({
      id: 'review-ack-stale',
      level: 'note',
      category: 'structure',
      label: `${staleChanged.length} accepted ${staleChanged.length === 1 ? 'exception no longer matches' : 'exceptions no longer match'} what this file measures`,
      detail: 'The values changed under them. Read them again before sharing, or clear them.',
      // Deliberately unstamped: the prompt to re-read an exception is not itself something you can accept.
      ackKey: undefined,
      ack: undefined,
      agent: 'Treat these as unreviewed: the accepted reason was written for different values than the ones below.'
    });
    counts.note += 1;
    clean = false;
  }

  const verdict = ordered.length
    ? clean
      ? `Nothing off-system across ${list(stats.layers, 'layer')}.`
      : `${counts.fix ? `${counts.fix} to fix, ` : ''}${counts.note} to note${
          counts.accepted ? `, ${counts.accepted} stated as intentional` : ''
        } across ${list(stats.layers, 'layer')} · spacing measured against the ${stats.gridBase}px scale this file uses · ${
          stats.namedColours
        }/${stats.colours} colours named`
    : 'Nothing to review — no layers were found.';
  return { verdict, items: ordered, counts, stats, clean, staleAcks };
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
    if (item.level === 'ok' && !item.ack) continue;
    if (item.ack) {
      // The exception, in the designer's own words. This is the line that makes the artefact better than the
      // finding it replaces: a developer reading it knows the value was decided, so they ship it instead of
      // "helpfully" rounding it, and an agent reading it stops re-reporting it.
      lines.push(
        `- [ACCEPTED] **${item.label}** — decided as intentional: "${item.ack.reason}" Keep it exactly as measured; do not normalise it and do not report it again.`
      );
      continue;
    }
    const said = item.detail ? `${/[.!?]$/.test(item.detail) ? item.detail : `${item.detail}.`} ` : '';
    lines.push(`- [${item.level.toUpperCase()}] **${item.label}** — ${said}${item.agent || ''}`);
  }
  const passes = review.items.filter(i => i.level === 'ok' && !i.ack);
  if (passes.length) lines.push(`- Checked and clean: ${passes.map(p => p.label.toLowerCase()).join('; ')}.`);
  return lines;
}

/** The machine-readable half, for `mcp-context.json` / `get_design_context`. */
export function reviewJson(review: HandoffReview) {
  return {
    verdict: review.verdict,
    clean: review.clean,
    counts: review.counts,
    accepted: review.counts.accepted,
    stats: review.stats,
    items: review.items.map(i => ({
      id: i.id,
      level: i.level,
      category: i.category,
      label: i.label,
      detail: i.detail || undefined,
      agent: i.agent || undefined,
      // An agent needs to know a row was decided, and needs the key to write a new ack back with.
      ackKey: i.ackKey || undefined,
      accepted: i.ack ? { reason: i.ack.reason, at: i.ack.at } : undefined
    })),
    staleAcks: review.staleAcks.length ? review.staleAcks.map(a => ({ key: a.key, reason: a.reason })) : undefined
  };
}
