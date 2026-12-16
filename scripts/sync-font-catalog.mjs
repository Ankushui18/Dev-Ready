#!/usr/bin/env node
/**
 * Regenerates `web/src/data/googleFontsCatalog.ts` from the plugin's `GF_DATA`.
 *
 * The plugin and the web app have to agree on which families Google hosts and which weights each
 * family publishes — a css2 request that gets that wrong returns 400 and takes every other family
 * in the same URL down with it. One source of truth, one command, and a regression test that fails
 * if the generated file ever drifts.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN = path.join(ROOT, 'devready-plugin', 'code.js');
const TARGET = path.join(ROOT, 'web', 'src', 'data', 'googleFontsCatalog.ts');

const extract = src => {
  const m = src.match(/const GF_DATA = '([\s\S]*?)';\n/);
  if (!m) throw new Error('GF_DATA not found in devready-plugin/code.js');
  return m[1];
};

export function catalogSource(pluginCode = fs.readFileSync(PLUGIN, 'utf8')) {
  return extract(pluginCode);
}

const data = catalogSource();
const existing = fs.existsSync(TARGET) ? fs.readFileSync(TARGET, 'utf8') : '';
const current = existing.match(/export const GOOGLE_FONTS_CATALOG = '([\s\S]*?)';\n/);

if (current && current[1] === data) {
  console.log(`googleFontsCatalog.ts is in sync (${data.split(';').length} families)`);
} else if (process.argv.includes('--check')) {
  console.error('googleFontsCatalog.ts is STALE — run `npm run sync:fonts`');
  process.exitCode = 1;
} else {
  // Re-emit the file with the same doc header it already had, so comments stay hand-editable.
  const header = current ? existing.slice(0, existing.indexOf("export const GOOGLE_FONTS_CATALOG")) : '';
  const tail = current ? existing.slice(existing.indexOf("export const GOOGLE_FONTS_CATALOG") + "export const GOOGLE_FONTS_CATALOG = '".length) : '';
  void header; void tail;
  const body = existing.includes('googleFontRecords') ? existing.replace(/export const GOOGLE_FONTS_CATALOG = '[\s\S]*?';\n/, `export const GOOGLE_FONTS_CATALOG = '${data}';\n`) : null;
  if (!body) throw new Error('unexpected catalog file shape — regenerate manually');
  fs.writeFileSync(TARGET, body);
  console.log(`updated googleFontsCatalog.ts → ${data.split(';').length} families`);
}
