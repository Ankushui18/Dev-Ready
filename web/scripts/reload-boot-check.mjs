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
 *   5. Once the store has a screen of the user's own, the sample deck is nowhere in the workspace — not on
 *      the canvas, not in the sidebar, not as a rail row — while a first run still gets all three.
 *   6. A `?from=figma` tab opens the design that is on the clipboard, and says nothing at all when the
 *      browser will not show it one.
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
// Anchor the resolution on web/ so `jsdom` and `esbuild` come from web/node_modules rather than
// whatever the caller happened to install at the repository root. The path does not have to name an
// existing file — createRequire only derives the lookup directories from it — but pointing it at
// package.json means a reader never stops to wonder whether a file is missing from the checkout.
const require2 = createRequire(path.join(WEB_DIR, 'package.json'));

let JSDOM;
try {
  ({ JSDOM } = require2('jsdom'));
} catch (err) {
  // A gate step that exits 0 because it could not run is not a gate: this one printed "skipping" and stayed green
  // for as long as jsdom was installed with --no-save, which meant 13 mount-level checks were silently absent from
  // any run on a fresh clone. jsdom is a declared devDependency now, so its absence means the install is broken —
  // say so loudly, and keep an explicit opt-out for anyone who strips devDependencies on purpose.
  // Name the failure instead of assuming it. "jsdom is not installed" was this branch's own red herring: CI
  // printed exactly that while the package was present, because the catch discarded the error — a module that
  // loads and then throws looked identical to one that is missing.
  console.error(`[check:reload] loading jsdom failed (${(err && err.code) || 'no code'}): `
    + String((err && err.message) || err).split('\n')[0]);
  console.error('[check:reload] the step would have passed by doing nothing, had skipping been allowed.');
  console.error('  Fix: npm --prefix web install   (jsdom is a declared devDependency of web/)');
  console.error('  Deliberately stripped devDependencies? Set DEVREADY_ALLOW_SKIP=1 to skip with a red-free exit.');
  process.exit(Number(process.env.DEVREADY_ALLOW_SKIP) === 1 ? 0 : 1);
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
const WORKSPACE_USED_KEY = storageKey('WORKSPACE_USED_KEY');
const RECENTS_KEY = storageKey('RECENTS_KEY');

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

/**
 * Boot the app in its own jsdom window and hand back what a user can actually do: paste, click, reload.
 *
 * `reload()` matters more than it looks. The first-paint decision is memoised at module scope in App.tsx —
 * on purpose, because two `useState` initialisers that disagree about it is how a reload ends up on the
 * dashboard with the editor's canvas mounted — so mounting the *same* module instance twice is not a reload,
 * it is a second render. Importing the bundle again under a fresh query string gives a fresh module while the
 * window keeps its localStorage and IndexedDB, which is precisely what pressing ⌘R does.
 */
async function openWorkspace({ url = 'https://studio.test/', seed = [], readDelayMs = 0, bootHint = null, savedIds = null, relayNeverAcks = false, clipboardText = null, recents = null, workspaceUsed = false }) {
  const dom = new JSDOM(`<!doctype html><html><body><div id="root"></div></body></html>`, {
    url,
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
  // `tryRelayToExistingTab` posts to a BroadcastChannel and waits 320 ms for another tab to ack. Without the
  // class at all it short-circuits synchronously, and the window the bug needs — an await that outlives a
  // re-render — never opens. This stub is the browser's behaviour, not a fake: nobody is listening.
  if (relayNeverAcks) {
    setGlobal('BroadcastChannel', class {
      constructor() {}
      postMessage() {}
      close() {}
      addEventListener() {}
      removeEventListener() {}
    });
  }
  setGlobal('ResizeObserver', w.ResizeObserver || class { observe() {} unobserve() {} disconnect() {} });  setGlobal('IntersectionObserver', w.IntersectionObserver || class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } });
  w.Element.prototype.scrollIntoView = w.Element.prototype.scrollIntoView || function () {};
  w.HTMLElement.prototype.animate = w.HTMLElement.prototype.animate || (() => ({ finished: Promise.resolve(), cancel() {} }));
  w.URL.createObjectURL = w.URL.createObjectURL || (() => 'blob:preview');
  w.HTMLCanvasElement.prototype.getContext = () => null;
  // `readText` exists only when a scenario put something on the clipboard, so every other check still runs
  // against a browser the app cannot read — which is the path the pill exists for. An `Error` here is the
  // user (or Firefox) refusing the permission, not a fixture mistake. It goes on `navigator` as well, because
  // that is the object the app reads (`window.clipboard` is not a thing any browser has).
  const clipboard = {
    writeText: async () => {},
    write: async () => {},
    ...(clipboardText === null
      ? {}
      : { readText: clipboardText instanceof Error ? async () => { throw clipboardText; } : async () => clipboardText })
  };
  Object.defineProperty(w, 'clipboard', { value: clipboard, configurable: true });
  Object.defineProperty(w.navigator, 'clipboard', { value: clipboard, configurable: true });

  const idb = makeIdb(seed, readDelayMs);
  setGlobal('indexedDB', idb);
  w.indexedDB = idb;

  for (const [key, value] of Object.entries(bootHint || {})) w.localStorage.setItem(key, value);
  if (savedIds) w.localStorage.setItem(SAVED_IDS_KEY, JSON.stringify(savedIds));
  if (recents) w.localStorage.setItem(RECENTS_KEY, JSON.stringify(recents));
  if (workspaceUsed) w.localStorage.setItem(WORKSPACE_USED_KEY, 'true');

  const React = (await import(pathToFileHref(require2.resolve('react')))).default;
  const { createRoot } = await import(pathToFileHref(require2.resolve('react-dom/client')));
  const { flushSync } = await import(pathToFileHref(require2.resolve('react-dom')));
  const appPath = path.join(OUT_DIR, 'App.js');

  const text = () => w.document.body.textContent || '';
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  let root = null;

  /** Mount (or re-mount) the app and return what the very first frame contains. */
  async function mount() {
    const container = w.document.getElementById('root');
    // Unmount before re-mounting: React keeps a root bound to the node, so wiping innerHTML and calling
    // createRoot again on it warns (and the second root would fight the first over the same DOM).
    if (root) {
      flushSync(() => root.unmount());
      root = null;
    }
    container.innerHTML = '';
    // A fresh query is a fresh module, so App's module-scope boot cache is cold again — a real reload.
    const mod = await import(`${pathToFileHref(appPath)}?v=${IMPORT_SEQ++}`);
    root = createRoot(container);
    // flushSync, because every assertion here is about the *first* frame. Without it React defers the
    // initial commit, body.textContent is '', and "the sample never painted" passes while proving nothing.
    flushSync(() => root.render(React.createElement(mod.App)));
    return text();
  }

  function paste(payload) {
    const event = new w.Event('paste', { bubbles: true, cancelable: true });
    event.clipboardData = { getData: () => payload };
    w.dispatchEvent(event);
  }

  /** Icon buttons carry a `title` and no text, which is how a card's Remove is reached. */
  async function clickTitle(title) {
    const target = [...w.document.querySelectorAll('[title]')].find(el => el.getAttribute('title') === title);
    if (!target) throw new Error(`nothing titled "${title}" in the DOM — text was: ${text().slice(0, 200)}`);
    target.click();
    await sleep(60);
    return text();
  }

  async function click(label) {
    const target = [...w.document.querySelectorAll('button, a, [role="button"]')].find(
      el => (el.textContent || '').includes(label)
    );
    if (!target) throw new Error(`nothing clickable containing "${label}" — first paint was: ${text().slice(0, 200)}`);
    target.click();
    await sleep(60);
    return text();
  }

  async function settle(ms = 400) {
    await sleep(ms);
    return text();
  }

  function close() {
    try {
      root?.unmount();
    } catch {
      /* already gone */
    }
    // Closing the window kills its timers. Deleting the globals instead was the bug: the app keeps a toast
    // timer (and the boot effect keeps a few of its own), and a setState that fires after the check is over
    // finds `window` gone and throws through react-dom's event-priority lookup — a crash that outruns the
    // assertion report and makes a passing run look like a failing one.
    try {
      dom.close();
    } catch {
      /* jsdom already shut down */
    }
  }

  return { w, idb, mount, reload: mount, paste, click, clickTitle, settle, close, text, storage: { get: k => w.localStorage.getItem(k) } };
}

async function scenario({ name, seed, bootHint, savedIds, readDelayMs = 0, paste = null, recents = null, workspaceUsed = false }) {
  const ws = await openWorkspace({ seed, bootHint, savedIds, readDelayMs, recents, workspaceUsed });
  const firstPaint = await ws.mount();
  if (paste) ws.paste(paste);
  const settled = await ws.settle();
  const idb = ws.idb;
  ws.close();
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

/**
 * Process-wide, on purpose. `?v=N` is what makes an import a fresh module instance, and App's first-paint
 * decision is memoised at module scope — a counter that restarts per workspace would hand the next check the
 * previous check's cached decision, which reads as "the veil never appears" and is a fixture bug, not a
 * product one.
 */
let IMPORT_SEQ = 0;
/**
 * A second bundle for `transfer.ts`, because a scenario below has to *encode* a real portable link rather than
 * hand-write one: `#b=` is lean-projected, gzipped and base64url'd, and reimplementing that in a fixture would
 * test the fixture instead of the app.
 */
for (const [entry, outName] of [
  ['src/lib/transfer.ts', 'transfer.js'],
  // The sample deck too, because a scenario needs its *id*: typing the literal here is how a rename turns
  // the check into a fixture that seeds a screen the app never had.
  ['src/data/demoScreens.ts', 'demoScreens.js']
]) {
  await esbuild.build({
    entryPoints: [path.join(WEB_DIR, entry)],
    bundle: true,
    format: 'esm',
    platform: 'node',
    packages: 'external',
    outfile: path.join(OUT_DIR, outName),
    define: {
      'process.env.NODE_ENV': '"development"',
      'import.meta.env': JSON.stringify({ MODE: 'test', DEV: true, PROD: false, BASE_URL: '/' })
    }
  });
}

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

await check('a ⌘V transfer lands, retires the Figma pill, and is where the next reload lands', async () => {
  // This is the flow the user reported, end to end: open from Figma, paste, press ⌘R. Nothing here is
  // seeded — the boot mirror has to be written by the app itself, which is the half the earlier scenarios
  // assumed and therefore never proved.
  const ws = await openWorkspace({ url: 'https://studio.test/?from=figma' });
  const first = await ws.mount();
  assert.ok(!first.includes(DEMO_NAME), `the handoff entry painted the sample project first: ${first.slice(0, 160)}`);
  const waiting = await ws.settle();
  assert.ok(
    waiting.includes('Waiting for your Figma handoff'),
    `the handoff entry never offered the paste at all — got: ${waiting.slice(0, 160)}`
  );
  // Deliberately NOT asserting that the sample's name is absent from the DOM here. The demo screen stays
  // mounted behind this stage, and `.handoff-waiting` is an opaque fixed overlay (inset:0, background:
  // var(--bg-canvas) in styles.css), so the user sees the card, not the sample. jsdom does no layout, so
  // "covered" is not assertable in this file — the first-paint/veil assertions above are where paint order
  // is proven. What this check owns is that the stage exists at all, which it previously did not.

  ws.paste(JSON.stringify([storedScreen('Imported From Figma', { id: 'scr-fig', source: 'figma-plugin' })]));
  const landed = await ws.settle();
  assert.ok(landed.includes('Imported From Figma'), 'the paste did not land');
  assert.ok(
    !landed.includes('Waiting for your Figma handoff') && !landed.includes('Ready from Figma'),
    'the prompt is still on screen after a transfer that worked — this is the stuck "Ready from Figma / Paste" button'
  );

  const hint = JSON.parse(ws.storage.get(BOOT_KEY) || 'null');
  assert.ok(hint, 'a transfer must write the boot mirror, or the next reload has nothing to go back to');
  assert.equal(hint.view, 'editor', `the mirror says ${JSON.stringify(hint)} — the session was in a file`);
  assert.equal(hint.screenId, 'scr-fig', 'and it has to name the screen that was on screen');
  assert.ok(JSON.parse(ws.storage.get(SAVED_IDS_KEY) || '[]').includes('scr-fig'), 'the pasted screen must be persisted, not just live state');

  const reloaded = await ws.reload();
  assert.ok(!reloaded.includes(DEMO_NAME), `the reload flashed the sample again: ${reloaded.slice(0, 160)}`);
  const reloadedSettled = await ws.settle();
  assert.ok(reloadedSettled.includes('Imported From Figma'), 'a reload from inside the file must come back to the file');
  ws.close();
});

await check('deleting every screen leaves the workspace empty, and the sample does not return', async () => {
  // The report, end to end: every recent file deleted, and the built-in sample walked back in. Two halves,
  // both real — an empty `screens` handed the editor and the dashboard chip the placeholder deck, and the
  // next reload re-seeded it because a store with no rows is indistinguishable from a browser nobody used.
  const ws = await openWorkspace({ url: 'https://studio.test/?from=figma' });
  await ws.mount();
  await ws.settle();
  ws.paste(JSON.stringify([storedScreen('My Dashboard', { id: 'scr-del', source: 'figma-plugin' })]));
  const landed = await ws.settle();
  assert.ok(landed.includes('My Dashboard'), 'the paste did not land, so there was nothing here to delete');
  assert.equal(ws.storage.get(WORKSPACE_USED_KEY), 'true', 'storing a screen of your own is what marks the workspace used');

  await ws.clickTitle('Back to Recents / Projects'); // the dashboard is where a card and its Remove live
  await ws.clickTitle('Remove project'); // the card asks for a confirm before it deletes, like the real flow
  const afterRemove = await ws.clickTitle('Confirm delete');
  // The card is gone (the undo toast still names what was removed, so the count is the honest signal) …
  assert.ok(/Recents0/.test(afterRemove.replace(/\s+/g, '')), `the workspace still lists the screen after a confirmed delete: ${afterRemove.slice(0, 200)}`);
  assert.ok(
    !afterRemove.includes(DEMO_NAME),
    `the placeholder deck appeared where the deleted screen was: ${afterRemove.slice(0, 220)}`
  );
  // The "return to" chip lives in an attribute, so textContent cannot see it — and it is the one control that
  // could walk a user straight back into the sample project from an empty workspace.
  const chip = ws.w.document.querySelector('[title^="Return to"]');
  assert.ok(
    !chip || !chip.getAttribute('title').includes(DEMO_NAME),
    `the dashboard chip offers a screen that no longer exists: ${chip && chip.getAttribute('title')}`
  );

  const reloaded = await ws.reload();
  assert.ok(!reloaded.includes(DEMO_NAME), `the reload seeded a workspace its owner emptied: ${reloaded.slice(0, 220)}`);
  const settledEmpty = await ws.settle();
  assert.ok(!settledEmpty.includes(DEMO_NAME), 'the sample showed up once the store read finished');
  assert.ok(
    settledEmpty.includes('Your workspace is empty'),
    `an emptied workspace is not a first run, so it must not be told to clear filters: ${settledEmpty.slice(0, 220)}`
  );
  assert.ok(
    settledEmpty.includes('Import via Figma URL'),
    `an emptied workspace has to offer the way back in, not a blank wall: ${settledEmpty.slice(0, 220)}`
  );
  assert.ok(
    !settledEmpty.includes('Explore sample files'),
    'the door to the sample deck is closed when there is no deck — the button would open an empty section'
  );
  assert.deepEqual(JSON.parse(ws.storage.get(SAVED_IDS_KEY) || '[]'), [], 'the delete never reached the persisted mirror');
  assert.equal(ws.storage.get(WORKSPACE_USED_KEY), 'true', 'and the fact that this browser was used survives the delete');
  ws.close();
});

await check('a workspace emptied on an earlier build does not get the deck back either', async () => {
  // The upgrade case, and the one this reader is actually in: they deleted their files before the mark
  // existed, so the store is empty and no mark says why. The recents mirror is what tells those apart — it
  // names a screen of theirs, and nothing prunes it.
  const { firstPaint, settled } = await scenario({
    name: 'emptied-before-this-build',
    seed: [],
    savedIds: [],
    recents: { 'scr-old': Date.now() - 60000 }
  });
  assert.ok(!firstPaint.includes(DEMO_NAME), `the first paint held the sample for an upgraded, emptied workspace: ${firstPaint.slice(0, 200)}`);
  assert.ok(!settled.includes(DEMO_NAME), `the deck walked in after the store read: ${settled.slice(0, 200)}`);
  assert.ok(settled.includes('Your workspace is empty'), 'and the empty state, not a filter hint, is what they should read');
});

await check('a first-time visitor still gets the sample deck on their second visit', async () => {
  // The other half of the same rule, so the fix cannot become "nobody ever sees the sample": reading an empty
  // store marks nothing, and an untouched browser is still a first run.
  const second = await scenario({ name: 'still-a-first-run', seed: [], savedIds: [] });
  assert.ok(second.settled.includes(DEMO_NAME), `a returning visitor with no screens of their own lost the sample: ${second.settled.slice(0, 200)}`);
});

await check('a portable link opens on its own — the decrypt overlay cannot outlive the load', async () => {
  // What "link dusre system pe decrypt me stuck ho jaati hai" actually was: the run that decoded the link was
  // unmounted by its own success, and the one line that released the full-screen overlay sat behind an
  // `if (alive)` guard. Nothing else ever came back for it, because the sibling run took the `#b=` path,
  // cleaned the URL, and rendered `null` on top of a design that had already been saved.
  const { encodeHashBundle } = await import(pathToFileHref(path.join(OUT_DIR, 'transfer.js')));
  const linked = storedScreen('Linked Design', { id: 'scr-link', source: 'figma-plugin' });
  const { hash } = await encodeHashBundle(linked);
  assert.ok(hash.length > 200, 'the fixture has to be a real portable payload or this proves nothing');

  const ws = await openWorkspace({ url: `https://studio.test/#b=${hash}`, readDelayMs: 150, relayNeverAcks: true });
  const first = await ws.mount();
  assert.ok(first.includes('Decrypting shared design'), 'the link should say what it is doing while it reads, not show a dashboard first');
  // One extra settle: the relay timeout (320 ms) is what the aborted run used to lose the race against.
  const settled = await ws.settle(1400);
  assert.ok(settled.includes('Linked Design'), `the design never arrived — the recipient stayed on the loader: ${settled.slice(0, 200)}`);
  assert.ok(!settled.includes('Decrypting shared design'), 'and the overlay has to be gone even if the boot effect was re-run mid-flight');
  ws.close();
});

await check('opening a file from the dashboard is remembered across a reload', async () => {
  // Same guarantee through the other door: click a card, then press ⌘R. If the mirror is only written by the
  // paste path, a user who just *looked* at a design still gets dumped on the dashboard.
  const ws = await openWorkspace({ seed: [storedScreen('My Checkout', { id: 'scr-shop' })], savedIds: ['scr-shop'] });
  await ws.mount();
  const settled = await ws.settle();
  assert.ok(settled.includes('My Checkout'), 'the stored screen should be listed on the dashboard');
  const clicked = await ws.click('My Checkout');
  assert.ok(
    /My Checkout/.test(clicked) && !clicked.includes('Recents'),
    'clicking a card should leave the dashboard — the click handler is what this test is actually about'
  );
  const hint = JSON.parse(ws.storage.get(BOOT_KEY) || 'null');
  assert.ok(hint && hint.view === 'editor' && hint.screenId === 'scr-shop', `the view change was never mirrored (${JSON.stringify(hint)})`);
  const reloaded = await ws.reload();
  assert.ok(!reloaded.includes(DEMO_NAME), `reload from inside a file showed the sample design: ${reloaded.slice(0, 160)}`);
  assert.ok(reloaded.includes('Opening your workspace'), 'and it should veil while the store is read, not paint the dashboard');
  ws.close();
});

await check('going back to the dashboard survives a reload — the address bar has to follow', async () => {
  // The report: open a file, press Back to Recents, reload, and the file was open again. Cause was not the
  // session mirror (that said `home` correctly) — entering a file rewrote the URL to `/inspect`, going home
  // did not rewrite it back, and a bare `/inspect` is an explicit request to open the studio.
  const ws = await openWorkspace({ seed: [storedScreen('My Checkout', { id: 'scr-shop' })], savedIds: ['scr-shop'] });
  await ws.mount();
  await ws.settle();
  await ws.click('My Checkout');
  assert.equal(ws.w.location.pathname, '/inspect', 'opening a file should put the studio route in the address bar');
  await ws.clickTitle('Back to Recents / Projects');
  assert.equal(ws.w.location.pathname, '/', 'and leaving it should take the route away again');
  const hint = JSON.parse(ws.storage.get(BOOT_KEY) || 'null');
  assert.equal(hint?.view, 'home', 'the mirror agrees with the bar about where the user is');
  const reloaded = await ws.reload();
  assert.ok(!reloaded.includes('Layers'), `a reload after going home re-opened the editor: ${reloaded.slice(0, 160)}`);
  ws.close();
});

await check('once a screen of your own is here, the sample deck is not part of the workspace', async () => {
  const { DEMO_SCREENS } = await import(pathToFileHref(path.join(OUT_DIR, 'demoScreens.js')));
  const demoId = DEMO_SCREENS[0].id;
  // Two leaks, one symptom. `screens` starts as the sample deck so a first run has something to look at, and
  // the store read that follows is folded *into* it — which kept three sample rows in front of the user's own
  // work on every reload. And when the session mirror still named a sample screen, that id became the active
  // one, the sidebar filtered itself to the active project, and the files you imported vanished from the
  // list. Both are seeded here: a real workspace, and an id pointing at the deck.
  const ws = await openWorkspace({
    seed: [storedScreen('My Home', { id: 'scr-a' }), storedScreen('My Onboarding', { id: 'scr-b' })],
    savedIds: ['scr-a', 'scr-b'],
    bootHint: { [BOOT_KEY]: JSON.stringify({ view: 'editor', screenId: demoId, savedCount: 2 }) },
    readDelayMs: 30
  });
  await ws.mount();
  const settled = await ws.settle();
  assert.ok(settled.includes('My Home') && settled.includes('My Onboarding'), `your own screens must be listed: ${settled.slice(0, 200)}`);
  assert.ok(!settled.includes(DEMO_NAME), `the sample deck is shown as part of this workspace: ${settled.slice(0, 220)}`);
  assert.ok(!settled.includes('Sample design file'), 'the sample banner is a first-run affordance, not a status line on someone else’s file');
  const hint = JSON.parse(ws.storage.get(BOOT_KEY) || 'null');
  assert.ok(hint && hint.screenId !== demoId, `the mirror still names a screen the workspace no longer holds (${JSON.stringify(hint)})`);
  ws.close();

  // The dashboard is the half that the editor's own scoping hides: `editorScreens` filters the sidebar to the
  // active project, so a sample row that survives the store read is invisible there and plainly visible here.
  const dash = await openWorkspace({
    url: 'https://studio.test/',
    seed: [storedScreen('My Home', { id: 'scr-a' }), storedScreen('My Onboarding', { id: 'scr-b' })],
    savedIds: ['scr-a', 'scr-b'],
    bootHint: { [BOOT_KEY]: JSON.stringify({ view: 'home', screenId: demoId, savedCount: 2 }) },
    readDelayMs: 30
  });
  await dash.mount();
  const home = await dash.settle();
  assert.ok(home.includes('My Home'), `the dashboard lost the user's own screens: ${home.slice(0, 200)}`);
  assert.ok(!home.includes(DEMO_NAME), `the sample deck is on the dashboard next to their work: ${home.slice(0, 220)}`);
  assert.ok(
    !home.includes('Sample files'),
    'the rail still offers the deck the store read was supposed to have left behind — the seed survived the hydration merge'
  );
  dash.close();

  // The other half of the rule: with nothing of your own the deck IS the workspace, and offering it is the
  // point — a suppression rule that takes that away is a second bug with better manners.
  const fresh = await openWorkspace({ url: 'https://studio.test/?from=figma' });
  await fresh.mount();
  const waiting = await fresh.settle();
  assert.ok(waiting.includes('Waiting for your Figma handoff'), 'a handoff with no workspace of its own must ask, not fill in');
  assert.ok(
    waiting.includes('Use the sample design'),
    'and it has to keep offering the sample, because that is the one door to it from here'
  );
  fresh.close();
});

await check('a handoff opens the design that is on the clipboard, without being asked to', async () => {
  const { encodeClipboardBundle } = await import(pathToFileHref(path.join(OUT_DIR, 'transfer.js')));
  const copied = storedScreen('Copied In Figma', { id: 'scr-clip' });
  const code = await encodeClipboardBundle(copied);
  assert.ok(code.startsWith('DEVREADY1:'), 'the fixture has to be the real clipboard format the plugin writes');

  const ws = await openWorkspace({ url: 'https://studio.test/?from=figma', clipboardText: code });
  await ws.mount();
  const settled = await ws.settle();
  assert.ok(
    settled.includes('Copied In Figma'),
    `"Copy for Web" can only leave a code on the clipboard, so the tab it opened used to paint the screen you had last looked at, and stay there: ${settled.slice(0, 220)}`
  );
  assert.ok(
    !settled.includes('Waiting for your Figma handoff') && !settled.includes('Ready from Figma'),
    'the prompt outlived a transfer that landed by itself'
  );
  assert.ok(!ws.w.location.search.includes('from=figma'), 'a consumed code has to leave the address bar, or every reload asks for the clipboard again');
  ws.close();

  // And the three ways the read does not work, each of which must fall back to exactly the old flow rather
  // than to a message nobody can act on.
  for (const [label, clip] of [
    ['refused by the browser', new Error('Document is not focused.')],
    ['holding a Figma link', 'https://www.figma.com/design/abc123/Sparked?node-id=1-2'],
    ['holding nothing readable', 'notes from standup']
  ]) {
    const denied = await openWorkspace({ url: 'https://studio.test/?from=figma', clipboardText: clip });
    await denied.mount();
    const after = await denied.settle();
    assert.ok(after.includes('Waiting for your Figma handoff'), `${label}: the waiting stage is the fallback, and it went missing`);
    assert.ok(!/clipboard/i.test(after), `${label}: a clipboard this app may not read is a normal Tuesday, not a message`);
    denied.close();
  }
});

fs.rmSync(OUT_DIR, { recursive: true, force: true });
const failed = results.filter(ok => !ok).length;
console.log(`\n${results.length - failed}/${results.length} boot checks passed.\n`);
// Exit deliberately. Each scenario leaves a jsdom window behind, and whatever a mounted app had pending
// (a presence beat, a toast timer, a service-worker probe) keeps the event loop alive for minutes after the
// verdict is printed — long enough that this looks like a hanging test suite instead of a passing one.
process.exit(failed ? 1 : 0);
