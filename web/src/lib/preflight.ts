import type { InspectLayer } from '../types';
import type { DesignLintReport } from './lint';
import { hasAbsoluteChildren, hasInlineSvgFor, hasSemanticName, planNodeBudget } from './codegen';

/**
 * Pre-flight: what the generated code will not be able to know.
 *
 * `lint.ts` answers "is this design correct" — contrast, unbound colour, off-grid spacing. That is not the
 * question a developer asks before pressing Copy. Theirs is whether the output will need reviewing at all, and
 * the honest predictor of that is how the source was authored: whether a stack commits to Auto Layout instead
 * of coordinates, whether every text layer reached the bundle, whether names carry meaning, whether the tree
 * fits inside one generation pass. A converter that guesses with a model can absorb a messy file; a
 * deterministic emitter cannot, so we tell the designer that *before* the code is requested instead of letting
 * the developer discover it after.
 *
 * Every finding is computed from the same fields and helpers the generator reads, so a check can only go stale
 * together with codegen — and none of it is a guess about what the layer data means.
 */

export type PreflightLevel = 'pass' | 'note' | 'fix';

export interface PreflightFinding {
  id: string;
  level: PreflightLevel;
  /** The panel's row title. */
  label: string;
  /** What was measured, in the units it was measured in. Never an adjective. */
  detail: string;
  /** The action that moves this finding to `pass`. Empty when there is nothing to do. */
  how: string;
  /** Points this finding cost the score, so the number can be argued with. */
  penalty: number;
}

export interface PreflightReport {
  score: number;
  verdict: string;
  /** Actionable first, passes last. */
  findings: PreflightFinding[];
  counts: { fix: number; note: number; pass: number };
  layers: number;
}

const PENALTY_FIX = 18;
const LEVEL_RANK: Record<PreflightLevel, number> = { fix: 0, note: 1, pass: 2 };

function walkDown(layer: InspectLayer, visit: (node: InspectLayer) => void): void {
  visit(layer);
  for (const child of layer.children || []) walkDown(child, visit);
}

/**
 * `root` is the subtree the Copy button will generate — the selected layer, or the screen when nothing is
 * selected. `lint` is deliberately the screen-wide report: contrast needs the background a text layer is
 * actually painted on, which only the full walk from the artboard can hand down, and the numbers have to agree
 * with the markers the canvas overlay draws over the same layers.
 */
export function runPreflight(root: InspectLayer, lint: DesignLintReport): PreflightReport {
  const findings: PreflightFinding[] = [];

  let containers = 0;
  let positioned = 0;
  let named = 0;
  let textNodes = 0;
  let textMissing = 0;
  let svgNodes = 0;
  let svgStubs = 0;

  walkDown(root, node => {
    if (node.visible === false) return;
    if (hasSemanticName(node)) named++;
    if (node.type === 'TEXT') {
      textNodes++;
      // Codegen prints `layer.text || layer.name`: a text layer that never reached the bundle does not vanish,
      // it ships its own Figma layer name to real users.
      if (!(node.text || '').trim()) textMissing++;
      return;
    }
    if (node.svg) {
      svgNodes++;
      if (!hasInlineSvgFor(node)) svgStubs++;
    }
    const kids = (node.children || []).filter(k => k.visible !== false);
    if (kids.length > 1) {
      containers++;
      if (hasAbsoluteChildren(node)) positioned++;
    }
  });

  if (!containers) {
    findings.push({
      id: 'auto-layout',
      level: 'note',
      label: 'Nothing to stack',
      detail: 'No layer here has more than one child, so there is no layout for code to inherit.',
      how: 'Select the frame around this instead, to check its layout.',
      penalty: 0
    });
  } else if (!positioned) {
    findings.push({
      id: 'auto-layout',
      level: 'pass',
      label: 'Layout is committed',
      detail: `All ${containers} stacks use Auto Layout, so they flex instead of holding coordinates.`,
      how: '',
      penalty: 0
    });
  } else {
    const heavy = positioned / containers >= 0.4;
    findings.push({
      id: 'auto-layout',
      level: heavy ? 'fix' : 'note',
      label: heavy ? 'Positions, not constraints' : 'Some stacks are positioned',
      detail: `${positioned} of ${containers} stacks place their children by x/y rather than Auto Layout.`,
      how: 'Auto-Layout those frames (Shift + A) — each one turns absolute boxes into a flex row or column.',
      penalty: heavy ? PENALTY_FIX : Math.min(12, positioned)
    });
  }

  if (!textNodes) {
    findings.push({
      id: 'text',
      level: 'pass',
      label: 'No text to lose',
      detail: 'This layer carries no text.',
      how: '',
      penalty: 0
    });
  } else if (!textMissing) {
    findings.push({
      id: 'text',
      level: 'pass',
      label: 'All text came through',
      detail: `${textNodes} text ${textNodes === 1 ? 'layer' : 'layers'} carry their string.`,
      how: '',
      penalty: 0
    });
  } else {
    findings.push({
      id: 'text',
      level: 'fix',
      label: 'Layer names will print as copy',
      detail: `${textMissing} of ${textNodes} text ${textNodes === 1 ? 'layer' : 'layers'} reached the bundle without its string.`,
      how: 'Re-copy the frame. Masked text and unsupported fills are what usually drop.',
      // Weighted by share, not by count: one lost string in twenty is a chore, every string lost is the screen
      // shipping its own layer names, and both would be "6 points" under a flat per-node penalty.
      penalty: Math.min(PENALTY_FIX, Math.max(6, Math.round((PENALTY_FIX * textMissing) / textNodes)))
    });
  }

  // One generation pass is capped on purpose, so the cap is a fact about the output rather than a surprise.
  const budget = planNodeBudget(root);
  if (budget.dropped > 0) {
    findings.push({
      id: 'budget',
      level: 'fix',
      label: 'More than one pass generates',
      detail: `${budget.dropped} of ${budget.total} layers sit past the codegen limit, so the code covers ${budget.keep}.`,
      how: 'Copy the sections one at a time — each keeps its structure instead of the tail being cut off.',
      penalty: PENALTY_FIX
    });
  }

  if (svgNodes && svgStubs) {
    findings.push({
      id: 'icons',
      level: 'note',
      label: 'Icons arrive as a placeholder',
      detail: `${svgStubs} of ${svgNodes} vector ${svgNodes === 1 ? 'layer' : 'layers'} cannot be inlined, so the code names the artwork instead of drawing it.`,
      how: 'Paste the markup from the Assets tab over each stub, or export the icon set with the project ZIP.',
      penalty: Math.min(12, 2 * Math.ceil(svgStubs / 3))
    });
  } else if (svgNodes) {
    findings.push({
      id: 'icons',
      level: 'pass',
      label: 'Icons come with the code',
      detail: `All ${svgNodes} vector ${svgNodes === 1 ? 'layer' : 'layers'} inline into the component.`,
      how: '',
      penalty: 0
    });
  }

  if (named) {
    findings.push({
      id: 'names',
      level: 'pass',
      label: 'Names carry meaning',
      detail: `${named} ${named === 1 ? 'layer' : 'layers'} use a word the generator acts on (Button, Nav, Footer) or a component name.`,
      how: '',
      penalty: 0
    });
  } else {
    findings.push({
      id: 'names',
      level: 'note',
      label: 'Names say nothing',
      detail: 'No layer name matches a pattern codegen reads, so tags and aria labels come from geometry alone.',
      how: 'Rename the load-bearing layers (Button, Nav, Card/Plan) — the generator uses them verbatim.',
      penalty: 6
    });
  }

  const { token, a11y, grid } = lint.counts;
  findings.push({
    id: 'tokens',
    level: token > 12 ? 'fix' : token ? 'note' : 'pass',
    label: token ? 'Colours are not bound' : 'Colours are bound',
    detail: token
      ? `${token} scanned fill${token === 1 ? '' : 's'} hold a literal hex rather than a variable.`
      : 'Every scanned fill resolves to a design variable.',
    how: token ? 'Bind those fills to variables, and the code emits tokens your theme already owns.' : '',
    penalty: token > 12 ? PENALTY_FIX : Math.min(6, token)
  });

  findings.push({
    id: 'contrast',
    level: a11y ? 'fix' : 'pass',
    label: a11y ? 'Text fails contrast' : 'Contrast holds',
    detail: a11y
      ? `${a11y} text ${a11y === 1 ? 'pair sits' : 'pairs sit'} below WCAG AA, and the code ships them that way.`
      : 'No scanned text pair falls below the AA floor.',
    how: a11y ? 'Fix the pair in Figma. Codegen copies colour; it does not judge it.' : '',
    penalty: a11y ? PENALTY_FIX : 0
  });

  findings.push({
    id: 'grid',
    level: grid ? 'note' : 'pass',
    label: grid ? 'Spacing off the grid' : 'Spacing is on the grid',
    detail: grid
      ? `${grid} scanned gap${grid === 1 ? '' : 's'} or padding${grid === 1 ? '' : 's'} fall off the 4 px scale.`
      : 'Every scanned gap and padding lands on the spacing scale.',
    how: grid ? 'Round them in Figma, or accept the odd 13 px in the stylesheet.' : '',
    penalty: grid ? Math.min(6, Math.ceil(grid / 4)) : 0
  });

  findings.sort((a, b) => LEVEL_RANK[a.level] - LEVEL_RANK[b.level] || b.penalty - a.penalty);
  const counts = {
    fix: findings.filter(f => f.level === 'fix').length,
    note: findings.filter(f => f.level === 'note').length,
    pass: findings.filter(f => f.level === 'pass').length
  };
  const score = Math.max(0, 100 - findings.reduce((sum, f) => sum + f.penalty, 0));

  return {
    score,
    verdict:
      counts.fix > 0
        ? 'Expect to edit this code, not just review it.'
        : counts.note > 0
          ? 'Close — clear the notes and this exports clean.'
          : 'Nothing here needs a human before the code does.',
    findings,
    counts,
    layers: budget.total
  };
}
