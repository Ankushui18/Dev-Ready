import type { CodeTarget, DevReadyBundle, InspectLayer, UnitMode } from '../types';
import { runA11yAudit } from './a11y';
import { CODE_TARGETS, generateCode } from './codegen';
import { formatRadius, formatUnit } from './measure';
import { buildGoogleFontsHrefs, missingFontFamilies, planFonts, resolveFontFamily, stackFor } from './googleFonts';
import { runDesignLint } from './lint';
import { runPreflight } from './preflight';
import { buildHandoffReview, reviewJson, reviewMarkdown } from './review';

export type AiExportScope = 'layer' | 'screen';

function renderTreeOutline(node: InspectLayer, depth = 0, maxDepth = 4): string[] {
  if (node.visible === false || depth > maxDepth) return [];
  const indent = '  '.repeat(depth);
  const comp = node.componentName ? ` [Component: ${node.componentName}]` : '';
  const text = node.text ? ` — "${node.text.slice(0, 60)}"` : '';
  const al = node.autoLayout
    ? ` (flex-${node.autoLayout.direction === 'HORIZONTAL' ? 'row' : 'col'} gap:${node.autoLayout.gap}px)`
    : '';
  const lines = [
    `${indent}- ${node.name} (${node.type}, ${Math.round(node.width)}×${Math.round(node.height)})${comp}${al}${text}`
  ];
  if (node.children) {
    for (const child of node.children) {
      lines.push(...renderTreeOutline(child, depth + 1, maxDepth));
    }
  }
  return lines;
}

function collectUsedTokenNames(node: InspectLayer, out = new Set<string>()): Set<string> {
  if (node.radiusToken) out.add(node.radiusToken.replace(/^--/, ''));
  if (node.autoLayout?.gapToken) out.add(node.autoLayout.gapToken.replace(/^--/, ''));
  if (node.autoLayout?.paddingToken) out.add(node.autoLayout.paddingToken.replace(/^--/, ''));
  if (node.typography?.token) out.add(node.typography.token.replace(/^--/, ''));
  node.fills?.forEach(f => f.token && out.add(f.token.replace(/^--/, '')));
  node.strokes?.forEach(s => s.token && out.add(s.token.replace(/^--/, '')));
  node.effects?.forEach(e => e.token && out.add(e.token.replace(/^--/, '')));
  node.children?.forEach(c => collectUsedTokenNames(c, out));
  return out;
}

/**
 * Generates a structured Markdown design-context prompt tailored for
 * AI coding agents (Cursor, Claude Code, Codex, Windsurf) — zero paid MCP required.
 */
export function buildAiPrompt(
  bundle: DevReadyBundle,
  layer: InspectLayer,
  unit: UnitMode,
  codeTarget: CodeTarget,
  scope: AiExportScope = 'layer',
  responsive = false
): string {
  const targetNode = scope === 'screen' ? bundle.root : layer;
  const targetMeta = CODE_TARGETS.find(t => t.id === codeTarget);
  const langLabel = targetMeta?.label || codeTarget;
  const fence = targetMeta?.ext || 'tsx';

  const usedTokens = collectUsedTokenNames(targetNode);
  const relevantTokens =
    scope === 'screen'
      ? bundle.tokens
      : bundle.tokens.filter(t => usedTokens.has(t.name) || usedTokens.has(`--${t.name}`));

  const a11yAll = runA11yAudit(bundle.root, bundle.backgroundColor).filter(f => f.severity !== 'pass');
  const a11yFiltered =
    scope === 'screen'
      ? a11yAll
      : a11yAll.filter(f => f.layerId === targetNode.id);

  const lines: string[] = [];
  lines.push(`# Figma Design Context — ${targetNode.name}`);
  lines.push('');
  lines.push(
    `Implement this UI faithfully using **${langLabel}** while preserving exact spacing, typography, tokens, and accessibility requirements.`
  );
  lines.push('');
  lines.push('## Metadata');
  lines.push(`- **File:** ${bundle.fileName || 'DevReady Studio'} / ${bundle.pageName || 'Page 1'}`);
  lines.push(`- **Screen:** ${bundle.name} (${Math.round(bundle.width)}×${Math.round(bundle.height)}, status: \`${bundle.status}\`)`);
  lines.push(
    `- **Target Node:** \`${targetNode.name}\` (\`${targetNode.type}\`${targetNode.componentName ? `, Component: \`${targetNode.componentName}\`` : ''})`
  );
  lines.push(
    `- **Frame Geometry:** \`x: ${formatUnit(targetNode.x, unit)}\`, \`y: ${formatUnit(targetNode.y, unit)}\`, \`w: ${formatUnit(targetNode.width, unit)}\`, \`h: ${formatUnit(targetNode.height, unit)}\``
  );
  if (targetNode.radius !== undefined) {
    lines.push(`- **Border Radius:** \`${formatRadius(targetNode.radius, unit)}\`${targetNode.radiusToken ? ` (\`${targetNode.radiusToken}\`)` : ''}`);
  }
  if (targetNode.opacity !== undefined && targetNode.opacity < 1) {
    lines.push(`- **Opacity:** \`${Math.round(targetNode.opacity * 100)}%\``);
  }

  if (targetNode.autoLayout) {
    const al = targetNode.autoLayout;
    lines.push('');
    lines.push('## Auto Layout');
    lines.push(`- **Direction:** \`${al.direction}\`${al.wrap ? ' (wrap)' : ''}`);
    lines.push(`- **Gap:** \`${formatUnit(al.gap, unit)}\`${al.gapToken ? ` (\`${al.gapToken}\`)` : ''}`);
    lines.push(
      `- **Padding:** \`${formatUnit(al.paddingTop, unit)} ${formatUnit(al.paddingRight, unit)} ${formatUnit(al.paddingBottom, unit)} ${formatUnit(al.paddingLeft, unit)}\``
    );
    if (al.alignItems || al.justifyContent) {
      lines.push(`- **Alignment:** \`align-items: ${al.alignItems || 'START'}\`, \`justify-content: ${al.justifyContent || 'START'}\``);
    }
  }

  // Typography without a loadable face is the single most common way an AI reproduction "ignores
  // the font", so name the families, the weights and the exact <link> to add.
  const fontHrefs = buildGoogleFontsHrefs(bundle.root, [], true);
  const missingFonts = missingFontFamilies(bundle.root);
  if (fontHrefs.length || missingFonts.length) {
    lines.push('');
    lines.push('## Fonts');
    for (const href of fontHrefs) {
      lines.push(`- **Load with:** \`<link href="${href}" rel="stylesheet">\``);
    }
    // The plan, not a per-node guess: one family may appear at three weights and under two spellings.
    for (const face of planFonts(bundle.root, true).loadable) {
      lines.push(
        `- **\`${face.family}\`:** weights ${face.weights.join(', ')}${
          face.italics.length ? ` + italic at ${face.italics.join(', ')}` : ''
        } — write \`font-family: ${stackFor(face)};\``
      );
    }
    if (missingFonts.length) {
      lines.push(
        `- **Not on Google Fonts:** ${missingFonts.join(', ')} — licensed faces. Keep the name in the stack and self-host them; do **not** substitute a similar hosted family.`
      );
    }
  }

  if (targetNode.typography) {
    const t = targetNode.typography;
    const resolved = resolveFontFamily(t.fontFamily, t.fontWeight, Boolean(t.italic));
    const loadedWeight = resolved.weights[0] || t.fontWeight;
    lines.push('');
    lines.push('## Typography');
    lines.push(
      `- **Font:** \`${resolved.onGoogle ? resolved.family : t.fontFamily}\` ${loadedWeight}${
        resolved.renamed ? ` (Figma called this \`${t.fontFamily}\`; that is not a family Google Fonts hosts)` : ''
      }${t.italic ? ' · italic' : ''} · ${formatUnit(t.fontSize, unit)} / ${formatUnit(t.lineHeight, unit)}`
    );
    if (t.letterSpacing) lines.push(`- **Letter Spacing:** \`${t.letterSpacing}px\``);
    if (t.textAlign) lines.push(`- **Align:** \`${t.textAlign}\``);
    if (targetNode.text) lines.push(`- **Text:** "${targetNode.text}"`);
  }

  if ((targetNode.fills && targetNode.fills.length) || (targetNode.strokes && targetNode.strokes.length) || (targetNode.effects && targetNode.effects.length)) {
    lines.push('');
    lines.push('## Visual Styles');
    targetNode.fills?.forEach(f => {
      lines.push(`- **Fill:** \`${f.color || f.gradient || f.type}\`${f.token ? ` (token: \`${f.token}\`)` : ''}${f.opacity !== undefined && f.opacity < 1 ? ` @ ${Math.round(f.opacity * 100)}%` : ''}`);
    });
    targetNode.strokes?.forEach(s => {
      lines.push(`- **Stroke:** \`${s.width}px solid ${s.color}\`${s.token ? ` (token: \`${s.token}\`)` : ''}`);
    });
    targetNode.effects?.forEach(e => {
      lines.push(`- **Effect (${e.type}):** \`${e.x || 0}px ${e.y || 0}px ${e.blur}px ${e.spread || 0}px ${e.color || ''}\``);
    });
  }

  if (relevantTokens.length > 0) {
    lines.push('');
    lines.push('## Design Tokens');
    for (const tok of relevantTokens.slice(0, 24)) {
      const modeStr = tok.modes
        ? ` (${Object.entries(tok.modes)
            .map(([m, v]) => `${m}: ${v}`)
            .join(', ')})`
        : '';
      lines.push(`- \`--${tok.name}\`: \`${tok.value}\`${modeStr}`);
    }
  }

  if (targetNode.children && targetNode.children.length > 0) {
    lines.push('');
    lines.push('## Layer Structure');
    lines.push(...renderTreeOutline(targetNode, 0, scope === 'screen' ? 5 : 4));
  }

  if (a11yFiltered.length > 0) {
    lines.push('');
    lines.push('## Accessibility Checks');
    for (const issue of a11yFiltered.slice(0, 8)) {
      lines.push(`- [${issue.severity.toUpperCase()}] **${issue.title}** (${issue.layerName}): ${issue.detail}`);
    }
  }

  // Does the design follow its own system? Answered here, before the conversion check, because it is the one
  // question neither the a11y rows nor the conversion rows ask: how much of this file is *named*, and which
  // values sit off the scale the file itself uses. Same function the share dialog shows, so the panel and the
  // artefact cannot disagree — and it travels with the code, which is the point: a review a designer never
  // opens is still a review the developer receives.
  const review = buildHandoffReview(bundle);
  lines.push('');
  for (const line of reviewMarkdown(review)) lines.push(line);
  if (scope === 'layer') {
    lines.push('_The review is for the whole screen; only the selected layer is written out below._');
  }

  // The pack is a faithful copy of the design, and a design can be authored in ways that *look* like intent to
  // a model: coordinates that read as margins, a layer name that reads as copy, a tree that stops mid-screen.
  // This is the Inspector's own conversion check, addressed to the agent instead of the designer: what not to
  // trust, and what to ask for rather than invent. Same function, so the pack and the panel cannot disagree.
  const preflight = runPreflight(targetNode, runDesignLint(bundle));
  const blockers = preflight.findings.filter(f => f.level !== 'pass');
  lines.push('');
  lines.push(`## Conversion check (${preflight.score}/100, from the layer data)`);
  if (scope === 'layer') {
    lines.push('_Structure is scored on the selected layer; contrast, colour binding and spacing are screen-wide._');
  }
  if (!blockers.length) {
    lines.push(`- Nothing flagged across ${preflight.layers} layers — every value below is committed, so follow it exactly.`);
  } else {
    // No cap and no "…and N more": a pre-flight report has at most eight rows by construction, and a section
    // that truncates its own warnings is how an agent ends up trusting the half it was shown.
    for (const f of blockers) {
      lines.push(`- **${f.label}** — ${f.detail}${f.agent ? ` ${f.agent}` : ''}`);
    }
  }

  const anns = (bundle.annotations || []).filter(
    a => scope === 'screen' || a.layerId === targetNode.id
  );
  if (anns.length > 0) {
    lines.push('');
    lines.push('## Designer Annotations');
    for (const ann of anns) {
      lines.push(`- [${ann.category.toUpperCase()}] (\`${ann.layerId}\`): ${ann.text}`);
    }
  }

  const resources = (bundle.devResources || []).filter(
    r => scope === 'screen' || !r.layerId || r.layerId === targetNode.id
  );
  if (resources.length > 0) {
    lines.push('');
    lines.push('## Linked Dev Resources');
    for (const res of resources) {
      lines.push(`- [${res.kind}] **${res.label}**: ${res.url}`);
    }
  }

  const ccMap = bundle.codeConnect || {};
  const connected = targetNode.componentName ? ccMap[targetNode.componentName] : undefined;
  if (connected) {
    lines.push('');
    lines.push('## Code Connect (Use Existing Production Component)');
    lines.push(`- **Design System Component:** \`${connected.componentName}\``);
    lines.push(`- **Import:** \`${connected.importPath}\``);
    if (connected.docsUrl) lines.push(`- **Docs / Source:** ${connected.docsUrl}`);
    lines.push('```tsx');
    lines.push(`${connected.importPath}\n\n${connected.snippet}`);
    lines.push('```');
  }

  lines.push('');
  lines.push(`## Reference Starter (${langLabel})`);
  // The prompt is only useful if it matches what the panel showed: an agent handed fixed-px output
  // will faithfully reproduce fixed-px output on a page the developer asked to be fluid.
  if (responsive) {
    lines.push(
      'Sizing mode: **fluid**. Containers that span a parent use `width: 100%` with the design width as `max-width`, rows wrap, heights are `min-height`, and type uses `clamp(min, vw, design size)`. Keep that behaviour — do not reintroduce fixed px widths on containers.'
    );
    lines.push('');
  }
  lines.push(`\`\`\`${fence}`);
  lines.push(generateCode(targetNode, codeTarget, unit, { responsive }));
  lines.push('```');

  return lines.join('\n');
}

/**
 * Generates a structured machine-readable MCP-style JSON context object
 * ready for AI coding tools & IDE agents.
 */
export function buildMcpJson(
  bundle: DevReadyBundle,
  layer: InspectLayer,
  unit: UnitMode,
  scope: AiExportScope = 'layer',
  responsive = false
): string {
  const targetNode = scope === 'screen' ? bundle.root : layer;
  const usedTokens = collectUsedTokenNames(targetNode);
  const tokens =
    scope === 'screen'
      ? bundle.tokens
      : bundle.tokens.filter(t => usedTokens.has(t.name) || usedTokens.has(`--${t.name}`));
  const a11y = runA11yAudit(bundle.root, bundle.backgroundColor).filter(
    f => f.severity !== 'pass' && (scope === 'screen' || f.layerId === targetNode.id)
  );
  const preflightForJson = runPreflight(targetNode, runDesignLint(bundle));
  // The same pure review the prompt and the share dialog print — recomputed rather than passed in, because an
  // agent reading JSON and a human reading the panel must never be shown two different numbers.
  const reviewForJson = buildHandoffReview(bundle);

  const payload = {
    schema: 'devready.mcp.design-context/v1',
    scope,
    unit,
    // 'fluid' = the reference code sizes boxes from their parent and type from clamp(); 'fixed' =
    // artboard px. Consumers generating code themselves need to know which one they are matching.
    sizing: responsive ? ('fluid' as const) : ('fixed' as const),
    source: {
      fileName: bundle.fileName || 'DevReady Studio',
      pageName: bundle.pageName || 'Page 1',
      screenId: bundle.id,
      screenName: bundle.name,
      status: bundle.status,
      viewport: { width: bundle.width, height: bundle.height },
      backgroundColor: bundle.backgroundColor
    },
    node: targetNode,
    tokens,
    tokenModes: bundle.tokenModes || [],
    annotations: (bundle.annotations || []).filter(
      a => scope === 'screen' || a.layerId === targetNode.id
    ),
    devResources: (bundle.devResources || []).filter(
      r => scope === 'screen' || !r.layerId || r.layerId === targetNode.id
    ),
    codeConnect:
      scope === 'screen'
        ? bundle.codeConnect || {}
        : targetNode.componentName && bundle.codeConnect?.[targetNode.componentName]
          ? { [targetNode.componentName]: bundle.codeConnect[targetNode.componentName] }
          : {},
    accessibility: a11y,
    // Additive like `preflight`: the design-system answer, so an agent can tell a literal from a token without
    // being told the whole palette twice.
    review: reviewJson(reviewForJson),
    // Additive, and the reason the schema stays at v1: an agent that only reads the tree gets told which of it
    // to distrust. Omitted by the server when a caller asks for one layer, because the score is for this subtree.
    preflight: {
      score: preflightForJson.score,
      verdict: preflightForJson.verdict,
      layers: preflightForJson.layers,
      counts: preflightForJson.counts,
      findings: preflightForJson.findings
        .filter(f => f.level !== 'pass')
        .map(f => ({ id: f.id, level: f.level, label: f.label, detail: f.detail, agent: f.agent || undefined }))
    }
  };

  return JSON.stringify(payload, null, 2);
}

