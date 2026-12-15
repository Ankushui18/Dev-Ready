/**
 * Share-gate mount check — renders the real `ShareModal` in jsdom and asks the question a source grep cannot:
 * does the pre-handoff review actually appear in the dialog, with the deck's real numbers, and does "Copy
 * review" put the same text on the clipboard that `HANDOFF.md` will carry?
 *
 * This matters because the gate calls four pure analysers over the bundle inside a component that opens on a
 * button press. A React error there is not a broken panel — it is a share dialog that never opens, which looks
 * exactly like the Share button being dead. `useMemo` after an early return, an undefined stat field, a missing
 * list key: all of them fail here and nowhere else.
 *
 * Not part of `npm test`: it needs jsdom, which is deliberately not a declared dependency (CI installs exactly
 * what the lockfiles name — the same reasoning as `reload-boot-check.mjs`). The CI-enforced pins for the
 * review's numbers and its journey into the artefacts live in `tests/regression.mjs`, suite "The pre-handoff
 * review answers the styleguide questions". Run this one by hand after touching `ShareModal.tsx` or `lib/review.ts`:
 *
 *   npm --prefix web install --no-save jsdom && npm --prefix web run check:share
 */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(WEB_DIR, '.cache', 'share-gate');
const require2 = createRequire(path.join(WEB_DIR, 'noop.js'));
const href = p => pathToFileURL(p).href;

let JSDOM;
try {
  ({ JSDOM } = require2('jsdom'));
} catch {
  console.log('jsdom is not installed — skipping the share-gate mount check.');
  console.log('  npm --prefix web install --no-save jsdom && npm --prefix web run check:share');
  process.exit(0);
}
const esbuild = require2('esbuild');

fs.rmSync(OUT_DIR, { recursive: true, force: true });
fs.mkdirSync(OUT_DIR, { recursive: true });

// The same transform the app's bundler runs, so the component under test is the one that ships. outdir rather
// than outfile, because three entries cannot share one; esbuild keeps their tree under OUT_DIR (components/,
// lib/, data/), which is what the import paths below assume.
esbuild.buildSync({
  entryPoints: [
    path.join(WEB_DIR, 'src/components/ShareModal.tsx'),
    path.join(WEB_DIR, 'src/lib/review.ts'),
    path.join(WEB_DIR, 'src/data/demoScreens.ts')
  ],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  // react/react-dom stay external so the modal resolves the *same* copy react-dom/client is rendering with.
  // Bundling a second React in here is the classic "Invalid hook call" in a mount harness.
  packages: 'external',
  jsx: 'automatic',
  outdir: OUT_DIR,
  loader: { '.css': 'empty' },
  define: { 'import.meta.env.VITE_SUPABASE_URL': '""', 'import.meta.env.VITE_SUPABASE_ANON_KEY': '""' },
  logLevel: 'error'
});

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'https://devready.test/',
  pretendToBeVisual: true
});
const { window: w } = dom;
const setGlobal = (key, value) => Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
for (const key of [
  'window', 'document', 'navigator', 'localStorage', 'Event', 'CustomEvent', 'KeyboardEvent', 'MouseEvent',
  'Node', 'Element', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLAnchorElement', 'SVGElement',
  'DOMParser', 'Blob', 'File', 'URL', 'requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle',
  'history', 'location', 'MutationObserver', 'CSS'
]) {
  if (w[key] !== undefined) setGlobal(key, w[key]);
}
setGlobal('IS_REACT_ACT_ENVIRONMENT', true); // without this React refuses act() and warns on every render
setGlobal('matchMedia', w.matchMedia || (q => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })));
setGlobal('ResizeObserver', w.ResizeObserver || class { observe() {} unobserve() {} disconnect() {} });
w.Element.prototype.scrollIntoView ||= function () {};
w.HTMLElement.prototype.animate ||= () => ({ finished: Promise.resolve(), cancel() {} });
w.URL.createObjectURL = () => 'blob:devready';
w.URL.revokeObjectURL = () => {};
w.HTMLCanvasElement.prototype.getContext = () => null;

// The dialog offers "Copy review", so the clipboard is recorded rather than stubbed away: the assertion below
// is about the text a developer pastes into a ticket, not about whether a handler fired.
let copied = null;
const clipboard = {
  writeText: async text => {
    copied = text;
  }
};
Object.defineProperty(w, 'clipboard', { value: clipboard, configurable: true });
Object.defineProperty(w.navigator, 'clipboard', { value: clipboard, configurable: true });

// react, react-dom and `act` come from the app's own install, resolved through createRequire, so `act` is the
// same module instance the component imported — otherwise React says the environment flag was set elsewhere.
const reactMod = await import(href(require2.resolve('react')));
const React = reactMod.default;
const { act } = reactMod;
const { createRoot } = await import(href(require2.resolve('react-dom/client')));
const shareMod = await import(href(path.join(OUT_DIR, 'components/ShareModal.js')));
const reviewMod = await import(href(path.join(OUT_DIR, 'lib/review.js')));
const demoMod = await import(href(path.join(OUT_DIR, 'data/demoScreens.js')));
const ShareModal = shareMod.ShareModal || shareMod.default;
const { buildHandoffReview, reviewMarkdown } = reviewMod;
const DEMO_SCREENS = demoMod.DEMO_SCREENS;

const results = [];
async function check(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  ✓ ${name} (${Date.now() - t0}ms)`);
  } catch (err) {
    results.push({ name, ok: false });
    console.error(`  ✗ ${name}`);
    console.error(`    ${err instanceof Error ? err.stack || err.message : String(err)}`);
  }
}

assert.ok(Array.isArray(DEMO_SCREENS) && DEMO_SCREENS.length, 'the demo deck must be reachable in the test bundle');
assert.ok(typeof ShareModal === 'function', 'and so must the modal itself');

const bundle = DEMO_SCREENS[0];
const expected = buildHandoffReview(bundle);
const notified = [];

function render(over) {
  const el = w.document.createElement('div');
  w.document.body.appendChild(el);
  const root = createRoot(el);
  act(() => {
    root.render(
      React.createElement(ShareModal, {
        bundle: over || bundle,
        onClose: () => {},
        onNotify: msg => notified.push(msg),
        onOpenTeamWorkspace: () => {}
      })
    );
  });
  return { el, root };
}

const { el } = render();
const gate = el.querySelector('.rg-gate');

await check('the gate is in the dialog, above the link controls', async () => {
  assert.ok(gate, 'ShareModal must render .rg-gate — a review nobody sees is not a gate');
  assert.ok((gate.textContent || '').includes(expected.verdict), 'the verdict line is the module\'s own sentence, not a paraphrase');
  assert.equal(
    gate.getAttribute('data-rg-state'),
    expected.counts.fix ? 'fix' : expected.counts.note ? 'note' : 'clean',
    'the state drives colour, so it has to follow the counts rather than the row list'
  );
});

await check('every row printed is a row the artefact will carry', async () => {
  const rows = [...el.querySelectorAll('.rg-row')].map(li => (li.textContent || '').trim());
  const fromModule = expected.items
    .filter(i => i.level !== 'ok')
    .slice(0, 4)
    .map(i => `${i.level}${i.label}`.replace(/\s+/g, ' ').trim());
  assert.equal(rows.length, Math.min(4, expected.items.filter(i => i.level !== 'ok').length), 'the gate shows at most four rows');
  for (const [printed, owned] of rows.map((r, n) => [r, fromModule[n]])) {
    assert.ok(
      printed.replace(/\s+/g, ' ').startsWith(owned.slice(0, Math.min(owned.length, 24))),
      `the dialog printed "${printed}" while the module said "${owned}"`
    );
  }
});

await check('Copy review puts the HANDOFF block on the clipboard', async () => {
  const button = [...el.querySelectorAll('button')].find(b => (b.textContent || '').trim() === 'Copy review');
  assert.ok(button, 'the dialog has to offer the review as text, not only as a picture of one');
  await act(async () => {
    button.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  });
  assert.ok(copied, 'the click reached the clipboard');
  assert.ok(copied.includes('## Design-system review'), 'copied text is the artefact block, so a ticket gets the ZIP\'s words');
  for (const line of reviewMarkdown(expected).filter(l => l.startsWith('- ['))) {
    assert.ok(copied.includes(line), `the copied text is missing "${line}"`);
  }
  assert.ok(notified.some(m => /Review copied/.test(m)), 'and the user is told it worked');
});

await check('the dialog opens for a deck with nothing in it', async () => {
  const { el: empty, root } = render({
    ...bundle,
    root: { id: 'x', name: 'Empty', type: 'FRAME', x: 0, y: 0, width: 1, height: 1, children: [] },
    tokens: []
  });
  const g = empty.querySelector('.rg-gate');
  assert.ok(g, 'an empty deck still shows the gate');
  assert.ok((g.textContent || '').length > 0, 'with a verdict instead of a crash');
  assert.equal(g.getAttribute('data-rg-state'), 'clean', 'nothing to fix is not an error state');
  assert.equal(empty.querySelectorAll('.rg-row').length, 0, 'and it does not invent rows');
  act(() => root.unmount()); // an unwrapped unmount is the state update React warns about
});

const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} share-gate checks passed.`);
fs.rmSync(OUT_DIR, { recursive: true, force: true });
process.exit(failed.length ? 1 : 0);
