/**
 * W3C Design Tokens (DTCG) + Multi-Platform Token Pack Exporter
 *
 * Generates production-ready design tokens across:
 * - W3C Design Tokens Community Group (DTCG) JSON (.tokens.json)
 * - CSS Custom Properties (multi-mode :root + [data-theme="..."])
 * - Tailwind CSS v4 (@theme)
 * - SCSS Variables + Map
 * - TypeScript typed tokens (as const)
 * - iOS SwiftUI (DesignTokens.swift)
 * - Android XML (colors.xml + dimens.xml) & Jetpack Compose (DesignTokens.kt)
 * - Style Dictionary v4 config (style-dictionary.config.mjs)
 */
import type { DevReadyBundle, TokenEntry } from '../types';
import { makeZip } from './codegen';

export type MultiTokenFormat =
  | 'css'
  | 'tailwind'
  | 'dtcg'
  | 'scss'
  | 'ts'
  | 'swiftui'
  | 'android-xml'
  | 'compose';

export const TOKEN_EXPORT_FORMATS: Array<{ id: MultiTokenFormat; label: string; ext: string }> = [
  { id: 'css', label: 'CSS Variables', ext: 'css' },
  { id: 'tailwind', label: 'Tailwind v4', ext: 'css' },
  { id: 'dtcg', label: 'W3C DTCG JSON', ext: 'tokens.json' },
  { id: 'scss', label: 'SCSS', ext: 'scss' },
  { id: 'ts', label: 'TypeScript', ext: 'ts' },
  { id: 'swiftui', label: 'iOS SwiftUI', ext: 'swift' },
  { id: 'android-xml', label: 'Android XML', ext: 'xml' },
  { id: 'compose', label: 'Jetpack Compose', ext: 'kt' }
];

function cleanSlug(name: string): string {
  return name
    .replace(/^--/, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'token';
}

function toCamel(name: string): string {
  const s = cleanSlug(name).replace(/-([a-z0-9])/g, (_, ch: string) => ch.toUpperCase());
  return /^[0-9]/.test(s) ? `t${s}` : s;
}

function toSnake(name: string): string {
  const s = cleanSlug(name).replace(/-/g, '_');
  return /^[0-9]/.test(s) ? `t_${s}` : s;
}

function toDtcgType(cat: TokenEntry['category']): string {
  if (cat === 'color') return 'color';
  if (cat === 'spacing' || cat === 'radius') return 'dimension';
  if (cat === 'shadow') return 'shadow';
  if (cat === 'typography') return 'fontFamily';
  return 'other';
}

function parseHex6(val: string): string | null {
  const m = val.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i);
  if (!m) return null;
  let hex = m[1];
  if (hex.length === 3) hex = hex.split('').map(c => c + c).join('');
  return hex.toUpperCase();
}

function parsePxNum(val: string): number | null {
  const m = val.trim().match(/^(-?\d+(?:\.\d+)?)\s*(?:px)?$/i);
  if (!m) return null;
  const n = parseFloat(m[1]);
  return Number.isFinite(n) ? n : null;
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function resolveTokenValue(t: TokenEntry, mode?: string): string {
  return (mode && t.modes?.[mode]) || t.value;
}

/** W3C Design Tokens Community Group (DTCG) Format */
export function buildDtcgTokensJson(
  tokens: TokenEntry[],
  modes?: string[],
  activeMode?: string
): string {
  const root: Record<string, unknown> = {
    $description: 'Exported from DevReady Studio in W3C Design Tokens (DTCG) format',
    $extensions: {
      'com.devready': {
        schema: 'w3c-dtcg/2025.10',
        modes: modes && modes.length > 0 ? modes : ['Default'],
        activeMode: activeMode || modes?.[0] || 'Default'
      }
    }
  };

  for (const t of tokens) {
    const groupKey = t.category;
    if (!root[groupKey] || typeof root[groupKey] !== 'object') {
      root[groupKey] = {};
    }
    const group = root[groupKey] as Record<string, unknown>;
    const key = cleanSlug(t.name);
    const val = resolveTokenValue(t, activeMode);

    const node: Record<string, unknown> = {
      $type: toDtcgType(t.category),
      $value: val
    };
    if (t.modes && Object.keys(t.modes).length > 0) {
      node.$extensions = {
        'com.devready': {
          modes: { ...t.modes }
        }
      };
    }
    group[key] = node;
  }

  return JSON.stringify(root, null, 2) + '\n';
}

/** Multi-mode CSS custom properties (:root + [data-theme="..."] overrides) */
export function buildMultiModeCss(
  tokens: TokenEntry[],
  modes?: string[],
  activeMode?: string
): string {
  const blocks: string[] = [];
  const defaultLines = tokens.map(t => `  --${cleanSlug(t.name)}: ${resolveTokenValue(t, activeMode)};`);
  blocks.push(`:root {\n${defaultLines.join('\n')}\n}`);

  if (modes && modes.length > 1) {
    for (const m of modes) {
      const modeLines = tokens
        .filter(t => t.modes && t.modes[m])
        .map(t => `  --${cleanSlug(t.name)}: ${t.modes![m]};`);
      if (modeLines.length > 0) {
        blocks.push(`[data-theme="${m.toLowerCase().replace(/[^a-z0-9_-]/g, '-')}"] {\n${modeLines.join('\n')}\n}`);
      }
    }
  }
  return blocks.join('\n\n') + '\n';
}

/** Tailwind CSS v4 @theme block */
export function buildTailwindV4Theme(tokens: TokenEntry[], activeMode?: string): string {
  const lines = tokens.map(t => {
    const slug = cleanSlug(t.name).replace(/^(color|spacing|radius|font|shadow)-/, '');
    const prefix = t.category === 'typography' ? 'font' : t.category;
    return `  --${prefix}-${slug}: ${resolveTokenValue(t, activeMode)};`;
  });
  return `@import "tailwindcss";\n\n@theme {\n${lines.join('\n')}\n}\n`;
}

/** SCSS variables + Sass map */
export function buildScssTokens(tokens: TokenEntry[], activeMode?: string): string {
  const vars = tokens.map(t => `$${cleanSlug(t.name)}: ${resolveTokenValue(t, activeMode)};`);
  const mapLines = tokens.map(t => `  "${cleanSlug(t.name)}": $${cleanSlug(t.name)},`);
  return `${vars.join('\n')}\n\n$design-tokens: (\n${mapLines.join('\n')}\n);\n`;
}

/** Typed TypeScript tokens module */
export function buildTypeScriptTokens(tokens: TokenEntry[], activeMode?: string): string {
  const byCat: Record<string, Array<{ key: string; val: string }>> = {};
  for (const t of tokens) {
    if (!byCat[t.category]) byCat[t.category] = [];
    byCat[t.category].push({ key: toCamel(t.name), val: resolveTokenValue(t, activeMode) });
  }
  const sections = Object.entries(byCat).map(([cat, list]) => {
    const body = list.map(i => `    ${i.key}: ${JSON.stringify(i.val)},`).join('\n');
    return `  ${cat}: {\n${body}\n  },`;
  });
  return `export const designTokens = {\n${sections.join('\n')}\n} as const;\n\nexport type DesignTokens = typeof designTokens;\n`;
}

/** iOS SwiftUI DesignTokens.swift */
export function buildSwiftUiTokens(tokens: TokenEntry[], activeMode?: string): string {
  const colors: string[] = [];
  const dims: string[] = [];
  const other: string[] = [];

  for (const t of tokens) {
    const name = toCamel(t.name);
    const val = resolveTokenValue(t, activeMode);
    if (t.category === 'color') {
      const hex = parseHex6(val);
      if (hex && hex.length === 6) {
        colors.push(`    static let ${name} = Color(hex: 0x${hex})`);
      } else {
        colors.push(`    static let ${name} = "${val.replace(/"/g, '\\"')}"`);
      }
    } else if (t.category === 'spacing' || t.category === 'radius') {
      const num = parsePxNum(val);
      dims.push(`    static let ${name}: CGFloat = ${num !== null ? num : 0}`);
    } else {
      other.push(`    static let ${name} = "${val.replace(/"/g, '\\"')}"`);
    }
  }

  return `import SwiftUI

enum DesignTokens {
  enum Colors {
${colors.length ? colors.join('\n') : '    // No color tokens'}
  }

  enum Dimensions {
${dims.length ? dims.join('\n') : '    // No spacing/radius tokens'}
  }
${other.length ? `\n  enum Other {\n${other.join('\n')}\n  }\n` : ''}}

extension Color {
  init(hex: UInt, alpha: Double = 1.0) {
    self.init(
      .sRGB,
      red: Double((hex >> 16) & 0xFF) / 255.0,
      green: Double((hex >> 8) & 0xFF) / 255.0,
      blue: Double(hex & 0xFF) / 255.0,
      opacity: alpha
    )
  }
}
`;
}

/** Android XML resources (colors + dimens combined preview or split files for ZIP) */
export function buildAndroidXmlTokens(tokens: TokenEntry[], activeMode?: string): {
  combined: string;
  colorsXml: string;
  dimensXml: string;
} {
  const colorLines: string[] = [];
  const dimenLines: string[] = [];

  for (const t of tokens) {
    const key = toSnake(t.name);
    const val = resolveTokenValue(t, activeMode);
    if (t.category === 'color') {
      const hex = parseHex6(val);
      if (hex) {
        colorLines.push(`  <color name="${key}">#${hex}</color>`);
      }
    } else if (t.category === 'spacing' || t.category === 'radius') {
      const num = parsePxNum(val);
      if (num !== null) {
        dimenLines.push(`  <dimen name="${key}">${num}dp</dimen>`);
      }
    } else {
      dimenLines.push(`  <string name="${key}">${escapeXml(val)}</string>`);
    }
  }

  const colorsXml = `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n${colorLines.join('\n')}\n</resources>\n`;
  const dimensXml = `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n${dimenLines.join('\n')}\n</resources>\n`;
  const combined = `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n${[...colorLines, ...dimenLines].join('\n')}\n</resources>\n`;
  return { combined, colorsXml, dimensXml };
}

/** Android Jetpack Compose DesignTokens.kt */
export function buildComposeTokens(tokens: TokenEntry[], activeMode?: string): string {
  const colorLines: string[] = [];
  const dimenLines: string[] = [];

  for (const t of tokens) {
    const name = toCamel(t.name);
    const val = resolveTokenValue(t, activeMode);
    if (t.category === 'color') {
      const hex = parseHex6(val);
      if (hex) {
        const argb = hex.length === 6 ? `FF${hex}` : hex;
        colorLines.push(`    val ${name} = Color(0x${argb})`);
      }
    } else if (t.category === 'spacing' || t.category === 'radius') {
      const num = parsePxNum(val);
      if (num !== null) {
        dimenLines.push(`    val ${name} = ${num}.dp`);
      }
    }
  }

  return `package com.devready.tokens

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp

object DesignTokens {
  object Colors {
${colorLines.length ? colorLines.join('\n') : '    // No color tokens'}
  }

  object Dimensions {
${dimenLines.length ? dimenLines.join('\n') : '    // No spacing/radius tokens'}
  }
}
`;
}

/** Style Dictionary v4 configuration file */
export function buildStyleDictionaryConfig(): string {
  return `// Style Dictionary v4 config — run with: npx style-dictionary build
export default {
  source: ['tokens.dtcg.json'],
  platforms: {
    css: {
      transformGroup: 'css',
      buildPath: 'build/css/',
      files: [{ destination: 'variables.css', format: 'css/variables' }]
    },
    ios: {
      transformGroup: 'ios-swift',
      buildPath: 'build/ios/',
      files: [{ destination: 'DesignTokens.swift', format: 'ios-swift/enum.swift' }]
    },
    android: {
      transformGroup: 'compose',
      buildPath: 'build/android/',
      files: [{ destination: 'DesignTokens.kt', format: 'compose/object' }]
    }
  }
};
`;
}

/** Render tokens in any supported platform format */
export function exportMultiPlatformTokens(
  tokens: TokenEntry[],
  format: MultiTokenFormat,
  opts?: { modes?: string[]; activeMode?: string }
): string {
  const activeMode = opts?.activeMode;
  switch (format) {
    case 'css':
      return buildMultiModeCss(tokens, opts?.modes, activeMode);
    case 'tailwind':
      return buildTailwindV4Theme(tokens, activeMode);
    case 'dtcg':
      return buildDtcgTokensJson(tokens, opts?.modes, activeMode);
    case 'scss':
      return buildScssTokens(tokens, activeMode);
    case 'ts':
      return buildTypeScriptTokens(tokens, activeMode);
    case 'swiftui':
      return buildSwiftUiTokens(tokens, activeMode);
    case 'android-xml':
      return buildAndroidXmlTokens(tokens, activeMode).combined;
    case 'compose':
      return buildComposeTokens(tokens, activeMode);
  }
}

/** Build a complete multi-platform Design Token Pack (.zip) ready to drop into any repo */
export function buildDesignTokenPackZip(
  bundle: DevReadyBundle,
  activeMode?: string
): { blob: Blob; filename: string; fileCount: number } {
  const slug = cleanSlug(bundle.name);
  const tokens = bundle.tokens || [];
  const modes = bundle.tokenModes;
  const android = buildAndroidXmlTokens(tokens, activeMode);

  const readme = [
    `# ${bundle.name} — Multi-Platform Design Token Pack`,
    '',
    `Exported from **DevReady Studio** (${tokens.length} tokens${modes?.length ? ` · modes: ${modes.join(', ')}` : ''}).`,
    '',
    '## Included Files',
    '- `tokens.dtcg.json` — W3C Design Tokens Community Group (DTCG) format',
    '- `style-dictionary.config.mjs` — Style Dictionary v4 pipeline config',
    '- `web/tokens.css` — Multi-mode CSS Custom Properties (`:root` + `[data-theme]`)',
    '- `web/tailwind.theme.css` — Tailwind CSS v4 `@theme` configuration',
    '- `web/_tokens.scss` — SCSS variables and `$design-tokens` map',
    '- `web/tokens.ts` — Strongly-typed TypeScript constants',
    '- `ios/DesignTokens.swift` — SwiftUI `Color` & `CGFloat` design tokens',
    '- `android/colors.xml` & `android/dimens.xml` — Android XML resources',
    '- `android/DesignTokens.kt` — Jetpack Compose `DesignTokens` object',
    ''
  ].join('\n');

  const files = [
    { name: 'README.md', content: readme },
    { name: 'tokens.dtcg.json', content: buildDtcgTokensJson(tokens, modes, activeMode) },
    { name: 'style-dictionary.config.mjs', content: buildStyleDictionaryConfig() },
    { name: 'web/tokens.css', content: buildMultiModeCss(tokens, modes, activeMode) },
    { name: 'web/tailwind.theme.css', content: buildTailwindV4Theme(tokens, activeMode) },
    { name: 'web/_tokens.scss', content: buildScssTokens(tokens, activeMode) },
    { name: 'web/tokens.ts', content: buildTypeScriptTokens(tokens, activeMode) },
    { name: 'ios/DesignTokens.swift', content: buildSwiftUiTokens(tokens, activeMode) },
    { name: 'android/colors.xml', content: android.colorsXml },
    { name: 'android/dimens.xml', content: android.dimensXml },
    { name: 'android/DesignTokens.kt', content: buildComposeTokens(tokens, activeMode) }
  ];

  const blob = makeZip(files);
  return {
    blob,
    filename: `${slug}-design-tokens.zip`,
    fileCount: files.length
  };
}
