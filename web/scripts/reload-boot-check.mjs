/**
 * Reload & paste boot check — mounts the real App in jsdom and asks the questions a unit test cannot answer,
 * because each one is about what the *first paint* actually contains:
 *
 *   1. A first run shows the sample design immediately (nothing to load, so no veil either).
 *   2. A reload of a saved session lands back in the editor on the screen the user was in, and the built-in
 *      sample design never paints — that flash is what made the app look like it had forgotten the file.
 *   3. The first reload *after this code lands* is clean too: screens are persisted but the boot hint is not,
 *      and that upgrade boot must veil rather than flash the sample.
 *   4. A ⌘V that lands while IndexedDB is still answering survives the answer. The paste shortcut is
 *      advertised on the very screen that waits for that read, so this is not a theoretical race.
 *
 * Not part of `npm test`: it needs jsdom, which is not a declared dependency of this project (CI installs
 * exactly what the lockfiles name, and a UI package list with a test-only DOM in it is a bad trade for a
 * $0 hobby deployment). The permanent, CI-enforced pins for the same defects live in tests/regression.mjs —
 * `lib/boot.ts` for the decisions and a structural check that the call sites still use them. Run this one
 * by hand after touching the boot path:
 *
 *   npm --prefix web install --no-save jsdom && npm --prefix web run check:reload
 */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(WEB_DIR, '.cache', 'reload-boot');
const require2 = createRequire(path.join(WEB_DIR, 'noop.js'));

let JSDOM;
try {
  ({ JSDOM } = require2('jsdom'));
} catch {
  console.log('jsdom is not installed — skipping the mount-level boot check.');
  console.log('  npm --prefix web install --no-save jsdom && npm --prefix web run check:reload');
  process.exit(0);
}
const esbuild = require2('esbuild');

const DEMO_NAME = 'Revenue Overview — Desktop';

/**
 * The localStorage names come from the source instead of being retyped here. A duplicated key literal is
 * the one fixture bug that makes this whole check meaningless — the seed then lands on a name the app never
 * reads, every scenario looks like a first run, and the assertions about "no flash of the sample" pass
 * because nothing was ever restored to flash over. Deriving them also means a rename fails loudly here.
 */
const storageSource = fs.readFileSync(path.join(WEB_DIR, 'src/lib/storage.ts'), 'utf8');
function storageKey(name) {
  const match = storageSource.match(new RegExp(`const ${name} = '([^']+)'`));
  if (!match) throw new Error(`could not find the ${name} literal in src/lib/storage.ts — did it get renamed?`);
  return match[1];
}
const SAVED_IDS_KEY = storageKey('SAVED_IDS_KEY');
const BOOT_KEY = storageKey('BOOT_KEY');

function storedScreen(name, extra = {}) {
  return {
    version: 1,
    id: 'scr-9',
    name,
    status: 'ready',
    updatedAt: '2026-12-01T10:00:00.000Z',
    source: 'figma-plugin',
    width: 800,
    height: 600,
    backgroundColor: '#ffffff',
    root: { id: 'r', name: 'Frame', type: 'FRAME', x: 0, y: 0, width: 800, height: 600, children: [] },
    tokens: [],
    ...extra
  };
}

const PASTED = storedScreen('Pasted During Read', {
  id: 'scr-paste',
  updatedAt: new Date(Date.now() + 60_000).toISOString()
});

/** Minimal IDB: enough for storage.ts, with a tunable delay so a paste can genuinely land mid-read. */
function makeIdb(rows, readDelayMs) {
  const store = new Map(rows.map(r => [r.id, r]));
  const tx = () => ({
    objectStore: () => ({
      getAll: () => {
        const req = {};
        setTimeout(() => {
          req.result = [...store.values()];
          req.onsuccess?.();
        }, readDelayMs);
        return req;
      },
      put: value => {
        store.set(value.id, value);
        return {};
      },
      delete: id => {
        store.delete(id);
        return {};
      }
    }),
    set oncomplete(fn) {
      setTimeout(fn, 0);
    },
    set onerror(_fn) {}
  });
  return {
    store,
    open: () => {
      const req = {};
      setTimeout(() => {
        req.result = { transaction: tx, objectStoreNames: { contains: () => true }, createObjectStore: () => ({ createIndex() {} }) };
        req.onsuccess?.();
      }, 0);
      return req;
    },
    transaction: tx
  };
}

async function scenario({ name, seed, bootHint, savedIds, readDelayMs = 0, paste = null }) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'https://studio.test/',
    pretendToBeVisual: true
  });
  const w = dom.window;
  const setGlobal = (key, value) => Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });

  for (const key of [
    'window', 'document', 'navigator', 'localStorage', 'Event', 'CustomEvent', 'KeyboardEvent', 'MouseEvent',
    'Node', 'Element', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLAnchorElement', 'SVGElement',
    'DOMParser', 'Image', 'Blob', 'File', 'FileReader', 'FormData', 'URL', 'requestAnimationFrame',
    'cancelAnimationFrame', 'getComputedStyle', 'history', 'location', 'MutationObserver', 'CSS'
  ]) {
    if (w[key] !== undefined) setGlobal(key, w[key]);
  }
  setGlobal('matchMedia', w.matchMedia || (q => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })));
  setGlobal('ResizeObserver', w.ResizeObserver || class { observe() {} unobserve() {} disconnect() {} });
  setGlobal('IntersectionObserver', w.IntersectionObserver || class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } });
  w.Element.prototype.scrollIntoView = w.Element.prototype.scrollIntoView || function () {};
  w.HTMLElement.prototype.animate = w.HTMLElement.prototype.animate || (() => ({ finished: Promise.resolve(), cancel() {} }));
  w.URL.createObjectURL = w.URL.createObjectURL || (() => 'blob:preview');
  w.HTMLCanvasElement.prototype.getContext = () => null;
  Object.defineProperty(w, 'clipboard', { value: { writeText: async () => {}, write: async () => {} }, configurable: true });

  const idb = makeIdb(seed, readDelayMs);
  setGlobal('indexedDB', idb);
  w.indexedDB = idb;

  for (const [key, value] of Object.entries(bootHint || {})) w.localStorage.setItem(key, value);
  if (savedIds) w.localStorage.setItem(SAVED_IDS_KEY, JSON.stringify(savedIds));

  const appPath = path.join(OUT_DIR, 'App.js');
  const mod = await import(`${pathToFileHref(appPath)}?scenario=${encodeURIComponent(name)}`);
  const React = (await import(pathToFileHref(require2.resolve('react')))).default;
  const { createRoot } = await import(pathToFileHref(require2.resolve('react-dom/client')));
  const { flushSync } = await import(pathToFileHref(require2.resolve('react-dom')));

  const root = createRoot(w.document.getElementById('root'));
  // flushSync, because the assertions below are about the *first* frame. Without it React schedules the
  // initial commit and the body is still empty — every assertion would pass without anything being true.
  flushSync(() => root.render(React.createElement(mod.App)));
  const firstPaint = w.document.body.textContent || '';

  if (paste) {
    const event = new w.Event('paste', { bubbles: true, cancelable: true });
    event.clipboardData = { getData: () => paste };
    w.dispatchEvent(event);
  }
  await new Promise(resolve => setTimeout(resolve, 400));
  const settled = w.document.body.textContent || '';
  root.unmount();
  for (const key of ['window', 'document', 'navigator', 'localStorage', 'indexedDB', 'matchMedia', 'ResizeObserver', 'IntersectionObserver']) {
    delete globalThis[key];
  }
  return { firstPaint, settled, idb };
}

function pathToFileHref(p) {
  return 'file://' + p;
}

fs.rmSync(OUT_DIR, { recursive: true, force: true });
await esbuild.build({
  entryPoints: [path.join(WEB_DIR, 'src/App.tsx')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  packages: 'external',
  jsx: 'automatic',
  outfile: path.join(OUT_DIR, 'App.js'),
  define: {
    'process.env.NODE_ENV': '"development"',
    'import.meta.env': JSON.stringify({ MODE: 'test', DEV: true, PROD: false, BASE_URL: '/' })
  },
  plugins: [
    {
      name: 'vite-raw',
      setup(build) {
        build.onResolve({ filter: /\?raw$/ }, args => ({
          path: path.resolve(args.resolveDir, args.path.replace(/\?raw$/, '')),
          namespace: 'raw-text'
        }));
        build.onLoad({ filter: /.*/, namespace: 'raw-text' }, args => ({ contents: fs.readFileSync(args.path, 'utf8'), loader: 'text' }));
        build.onResolve({ filter: /\.css$/ }, () => ({ path: 'virtual.css', namespace: 'empty-css' }));
        build.onLoad({ filter: /.*/, namespace: 'empty-css' }, () => ({ contents: 'export default {}', loader: 'js' }));
      }
    }
  ]
});

const results = [];
const check = async (label, fn) => {
  const t0 = Date.now();
  try {
    await fn();
    results.push(true);
    console.log(`  ✓ ${label} (${Date.now() - t0}ms)`);
  } catch (err) {
    results.push(false);
    console.error(`  ✗ ${label}`);
    console.error(`    ${err instanceof Error ? err.message : String(err)}`);
  }
};

console.log('\nDevReady Web Studio — reload & paste boot check\n');

await check('a first run shows the sample design and does not hide it behind a loader', async () => {
  const { firstPaint } = await scenario({ name: 'first-run', seed: [] });
  assert.ok(!firstPaint.includes('Opening your workspace'), 'a first run has nothing to open, so it must not sit behind a veil');
  assert.ok(firstPaint.includes(DEMO_NAME), 'a first run should show the sample design as the thing to look at');
});

await check('a reload lands back in the editor, on the saved screen, with no flash of the sample', async () => {
  const { firstPaint, settled } = await scenario({
    name: 'restore',
    seed: [storedScreen('My Checkout')],
    savedIds: ['scr-9'],
    bootHint: { [BOOT_KEY]: JSON.stringify({ view: 'editor', screenId: 'scr-9', savedCount: 1 }) }
  });
  assert.ok(
    firstPaint.includes('Opening your workspace'),
    `the first frame must be the loader while the store reads, not the sample dashboard — first paint was: ${firstPaint.slice(0, 200)}`
  );
  assert.ok(!firstPaint.includes(DEMO_NAME), `the sample design painted as the user's project on reload: ${firstPaint.slice(0, 220)}`);
  assert.ok(settled.includes('My Checkout'), 'the saved screen never came back');
  assert.ok(!settled.includes('Opening your workspace'), 'the loader never lifted');
});

await check('an install upgrading into this build still does not flash the sample', async () => {
  // The first reload after this code lands has persisted screens but no boot hint yet, because the mirror
  // is written by the boot it is meant to protect. Without the veil that one boot is exactly what the user
  // reported, so it gets its own scenario rather than being assumed away.
  const { firstPaint, settled } = await scenario({
    name: 'upgrade-boot',
    seed: [storedScreen('My Checkout')],
    savedIds: ['scr-9'],
    readDelayMs: 40
  });
  assert.ok(!firstPaint.includes(DEMO_NAME), `the sample painted on an upgrading install: ${firstPaint.slice(0, 160)}`);
  assert.ok(firstPaint.includes('Opening your workspace'), 'a veiled first frame is the whole point of the mirror being optional');
  assert.ok(settled.includes('My Checkout'), 'and the workspace still arrives');
});

await check('⌘V while the store is still reading survives the read', async () => {
  const { settled } = await scenario({
    name: 'paste-during-read',
    seed: [storedScreen('My Checkout')],
    savedIds: ['scr-9'],
    bootHint: { [BOOT_KEY]: JSON.stringify({ view: 'editor', screenId: 'scr-9', savedCount: 1 }) },
    readDelayMs: 60,
    paste: JSON.stringify([PASTED])
  });
  assert.ok(settled.includes('My Checkout'), 'the stored screen should still be there');
  assert.ok(
    settled.includes('Pasted During Read'),
    'the paste that landed mid-read was overwritten by the read — this is the eaten-paste bug coming back'
  );
});

fs.rmSync(OUT_DIR, { recursive: true, force: true });
const failed = results.filter(ok => !ok).length;
console.log(`\n${results.length - failed}/${results.length} boot checks passed.\n`);
if (failed) process.exitCode = 1;
