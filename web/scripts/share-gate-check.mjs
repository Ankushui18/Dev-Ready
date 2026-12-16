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
// Anchor the resolution on web/ so `jsdom` and `esbuild` come from web/node_modules rather than
// whatever the caller happened to install at the repository root. The path does not have to name an
// existing file — createRequire only derives the lookup directories from it — but pointing it at
// package.json means a reader never stops to wonder whether a file is missing from the checkout.
const require2 = createRequire(path.join(WEB_DIR, 'package.json'));
const href = p => pathToFileURL(p).href;

let JSDOM;
try {
  ({ JSDOM } = require2('jsdom'));
} catch (err) {
  // Same rule as reload-boot-check.mjs: skipping must not be indistinguishable from passing — and the reason has
  // to be printed, not guessed. Discarding the error made a present-but-unloadable jsdom read as "not installed".
  console.error(`[check:share] loading jsdom failed (${(err && err.code) || 'no code'}): `
    + String((err && err.message) || err).split('\n')[0]);
  console.error('[check:share] the step would have passed by doing nothing, had skipping been allowed.');
  console.error('  Fix: npm --prefix web install   (or DEVREADY_ALLOW_SKIP=1 if devDependencies are stripped on purpose)');
  process.exit(Number(process.env.DEVREADY_ALLOW_SKIP) === 1 ? 0 : 1);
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

function render(over, onReviewAcksChange) {
  const el = w.document.createElement('div');
  w.document.body.appendChild(el);
  const root = createRoot(el);
  act(() => {
    root.render(
      React.createElement(ShareModal, {
        bundle: over || bundle,
        onClose: () => {},
        onNotify: msg => notified.push(msg),
        onOpenTeamWorkspace: () => {},
        ...(onReviewAcksChange ? { onReviewAcksChange } : {})
      })
    );
  });
  return { el, root };
}

/** The read-only mount: a shared view that can display the review but has nowhere to write an answer. */
function renderWithoutAckCallback() {
  return render();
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

await check('a finding the designer can answer shows the affordance, a11y never does', async () => {
  // The base mount above has no save callback, and a control that cannot write is not rendered — so this check
  // mounts its own, deliberately.
  const { el: writable, root: answerRoot } = render(undefined, () => {});
  const rows = [...writable.querySelectorAll('.rg-row')];
  assert.ok(rows.length, 'the gate listed rows to answer');
  const answerable = rows.filter(r => r.textContent.includes('intentional?'));
  assert.ok(answerable.length >= 1, 'at least one row offers an answer');
  for (const row of rows) {
    if (row.textContent.includes('contrast failure') || row.textContent.includes('tap target')) {
      assert.ok(!row.textContent.includes('intentional?'), 'a WCAG failure is not one click away from silence');
    }
  }
  assert.ok(rows.length > writable.querySelectorAll('.rg-ack-open').length, 'so at least one row never offers an answer');
  act(() => answerRoot.unmount());
});

await check('typing a reason records it, and undo takes it back', async () => {
  const saved = [];
  const { el: editable, root } = render(undefined, acks => saved.push(acks));
  const opener = [...editable.querySelectorAll('.rg-ack-open')][0];
  assert.ok(opener, 'the row opened a form');
  await act(async () => {
    opener.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  });
  const input = editable.querySelector('.rg-ack-input');
  assert.ok(input, 'the reason is typed in the dialog, not into a browser prompt');
  // React tracks the value through the node's own setter; assigning `input.value` alone would not be seen.
  const setValue = Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value').set;
  await act(async () => {
    setValue.call(input, 'Brand hairline grid, measured off the logo');
    input.dispatchEvent(new w.Event('input', { bubbles: true }));
  });
  const save = [...editable.querySelectorAll('button')].find(b => (b.textContent || '').trim() === 'Save');
  await act(async () => {
    save.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  });
  assert.ok(saved.length === 1, 'the dialog asked the app to save once');
  const acks = saved[0];
  assert.equal(acks.length, 1, 'one ack recorded');
  assert.equal(acks[0].reason, 'Brand hairline grid, measured off the logo', 'the designer\'s words, verbatim');
  assert.ok(/^review-[a-z0-9-]+:[a-z0-9]+:[a-z0-9]+$/.test(acks[0].key), `the key is the finding plus its values: ${acks[0].key}`);

  // Re-render with that ack on the bundle: the row must come back as a stated exception.
  const { el: second, root: root2 } = render({ ...bundle, reviewAcks: acks }, next => saved.push(next));
  const ackRow = second.querySelector('.rg-row.rg-ack');
  assert.ok(ackRow, 'the answered finding renders as accepted');
  assert.ok((ackRow.textContent || '').includes('Brand hairline grid'), 'and prints the reason next to it');
  const undo = [...second.querySelectorAll('.rg-ack-undo')][0];
  assert.ok(undo, 'an exception can be withdrawn');
  await act(async () => {
    undo.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  });
  assert.equal(saved[saved.length - 1].length, 0, 'withdrawing it sends the empty list, not a mute');
  act(() => {
    root.unmount();
    root2.unmount();
  });
});

await check('a dialog with no save path shows findings but no controls', async () => {
  const { el: readOnly, root } = renderWithoutAckCallback();
  assert.ok(readOnly.querySelector('.rg-gate'), 'the verdict still renders');
  assert.equal(readOnly.querySelectorAll('.rg-ack-open').length, 0, 'and it does not offer a button that cannot write');
  act(() => root.unmount());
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
