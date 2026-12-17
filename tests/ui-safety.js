/**
 * Destructive-action and stated-claim checks on the browser side of the product.
 *
 * The API suite covers what the server keeps. This one covers the two ways a static app can break trust: deleting
 * something the user did not ask to delete, and printing a security claim the code does not support. Both came out
 * of the same external audit (A-08, S-06) and both were real:
 *
 *   - the error boundary called `indexedDB.deleteDatabase` on the first click of "Reset local cache", with no
 *     confirmation — while removing `devready:recents`, a key name the app stopped using long ago, so it destroyed
 *     the design database and silently failed at the two things the button advertised;
 *   - the trust panel said "Zero-Knowledge" and the command palette said "AES-256 E2E" about a design the server
 *     stores the bookkeeping for, in plaintext, and that a client without WebCrypto may upload unencrypted.
 *
 * The deletion rule is tested by running the module, not by reading it: `localData.ts` is bundled with esbuild and
 * called against a stub `localStorage`, because a comment saying "asks first" is worth nothing.
 */
'use strict';

const path = require('path');
const fs = require('fs');
const Module = require('module');

const WEB = path.join(__dirname, '..', 'web');
const SRC = path.join(WEB, 'src');
const read = rel => fs.readFileSync(path.join(SRC, rel), 'utf8');

let bundled = null;
async function loadLocalData() {
  if (bundled) return bundled;
  const esbuild = require('esbuild');
  const out = await esbuild.build({
    entryPoints: [path.join(SRC, 'lib', 'localData.ts')],
    bundle: true,
    format: 'cjs',
    platform: 'neutral',
    write: false
  });
  const mod = new Module('localData');
  mod._compile(out.outputFiles[0].text, path.join(SRC, 'lib', 'localData.cjs'));
  bundled = mod.exports;
  return bundled;
}

/** A localStorage stand-in that records every removal, so "it did not touch anything" is an observable fact. */
function fakeStore(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    get length() { return map.size; },
    key: (i) => Array.from(map.keys())[i] ?? null,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => { map.delete(k); },
    removed: []
  };
}

function instrumentedStore(initial) {
  const store = fakeStore(initial);
  const remove = store.removeItem;
  store.removeItem = (k) => { store.removed.push(k); remove(k); };
  return store;
}

const FULL_STATE = {
  'devready-studio-screens-v1': '[]',
  'devready-studio-recents-v1': '["a"]',
  'devready-studio-pinned-v1': '["b"]',
  'devready-studio-theme-v1': 'dark',
  'devready-active-share-links': '{}',
  'devready-team-author-v1': 'Priya',
  'devready-sync-cache:share-3f1a9c2b7d4e6f80': '{}',
  'devready-sync-room-salt-v1': '{}',
  'devready-figma-pat-v1': 'figd_secret',
  'devready-figma-oauth-v1': '{}',
  'somebody-elses-key': 'do not touch'
};

module.exports = async function uiSafetyTests(record) {
  console.log('\nlocal data & stated claims — consent before deletion, honesty in copy');
  const ld = await loadLocalData();

  /* ---------------- 1. nothing is deleted without an explicit confirmation ---------------- */
  {
    const errs = [];
    if (typeof ld.clearLocalStudioData !== 'function') errs.push('clearLocalStudioData is not exported');
    else {
      for (const notConsent of [undefined, false, 'yes', 1, { ok: true }, 'true']) {
        const store = instrumentedStore(FULL_STATE);
        let threw = null;
        let res = null;
        try {
          res = ld.clearLocalStudioData(['designs', 'prefs', 'sync', 'credentials'], { confirmed: notConsent, store });
        } catch (e) { threw = e; }
        if (threw) errs.push(`a non-true confirmation threw instead of refusing: ${threw.message}`);
        if (store.removed.length) errs.push(`confirmed=${JSON.stringify(notConsent)} removed ${store.removed.length} keys`);
        if (res && res.ok) errs.push(`confirmed=${JSON.stringify(notConsent)} reported success without consent`);
        if (res && res.reason !== 'confirmation_required') errs.push('the refusal has to be nameable by the caller');
      }

      // A real confirmation, and only the named scopes.
      const store = instrumentedStore(FULL_STATE);
      const res = ld.clearLocalStudioData(['designs'], { confirmed: true, store });
      if (!res.ok) errs.push('an explicit confirmation should have been honoured');
      if (store.map.has('devready-studio-screens-v1')) errs.push('the design fallback survived a confirmed designs clear');
      if (store.map.has('devready-studio-recents-v1')) errs.push('recents is design data and was left behind');
      if (!store.map.has('devready-figma-pat-v1')) errs.push('clearing designs signed the user out of Figma');
      if (!store.map.has('devready-studio-theme-v1')) errs.push('clearing designs removed an unrelated preference');
      if (!store.map.has('somebody-elses-key')) errs.push('it deleted a key the inventory does not describe');
      if (res.reason !== 'cleared' || !res.clearedKeys.includes('devready-studio-screens-v1')) {
        errs.push('the result has to say what it actually deleted');
      }

      // Prefix entries are how per-room caches are represented, and a scope that names one must catch them all.
      const syncStore = instrumentedStore(FULL_STATE);
      ld.clearLocalStudioData(['sync'], { confirmed: true, store: syncStore });
      if (syncStore.map.has('devready-sync-cache:share-3f1a9c2b7d4e6f80')) errs.push('a per-room cache survived a sync clear');
      if (syncStore.map.has('devready-team-author-v1')) errs.push('the author name is sync data too');
      if (!syncStore.map.has('devready-studio-screens-v1')) errs.push('a sync clear must not reach design data');

      // An empty or nonsense scope deletes nothing rather than defaulting to everything.
      const empty = instrumentedStore(FULL_STATE);
      const emptyRes = ld.clearLocalStudioData([], { confirmed: true, store: empty });
      if (emptyRes.ok || empty.removed.length) errs.push('an empty scope was treated as "everything"');
      const junk = instrumentedStore(FULL_STATE);
      const junkRes = ld.clearLocalStudioData(['everything'], { confirmed: true, store: junk });
      if (junkRes.ok || junk.removed.length) errs.push('an unknown scope name must not widen the blast radius');
    }
    record('local data', 'nothing is deleted unless the caller passes an explicit confirmation, and only the scopes it names', errs);
  }

  /* ---------------- 6. the wipe reaches sessionStorage, where a session-only credential lives ---------------- */
  {
    const errs = [];
    // S-10 moved the OAuth record into sessionStorage when the session-only preference is on. That made an existing
    // gap in the deletion path load-bearing rather than cosmetic: `clearLocalStudioData` walked `localStorage`
    // alone, so "Remove Figma sign-in" could report the credentials gone while the tab stayed signed in with a
    // refresh token — the writer honoured the preference and the deleter did not. The credential wipe had already
    // been missing a session-only *PAT* the same way; nobody had noticed because the flag and the token were
    // written to different stores than the code that removes them read.
    const persistent = instrumentedStore({ ...FULL_STATE });
    const ephemeral = instrumentedStore({
      'devready-figma-oauth-v1': JSON.stringify({ token: 'figu_secret', refreshToken: 'figr_secret', authType: 'oauth' }),
      'devready:figma-token-session-only:v1': '1',
      'devready-studio-theme-v1': 'dark'
    });
    const res = ld.clearLocalStudioData(['credentials'], { confirmed: true, stores: [persistent, ephemeral] });
    if (ephemeral.map.has('devready-figma-oauth-v1')) {
      errs.push('a credentials wipe left the OAuth record (and its refresh token) in sessionStorage');
    }
    if (ephemeral.map.has('devready:figma-token-session-only:v1')) {
      errs.push('the session-only flag survived the wipe it controls');
    }
    if (!persistent.map.has('devready-studio-screens-v1')) errs.push('a credentials wipe deleted design data it was not asked to touch');
    if (!persistent.map.has('somebody-elses-key')) errs.push('a credentials wipe removed a key the inventory does not describe');
    if (persistent.map.has('devready-figma-oauth-v1')) errs.push('the persistent copy of the credential was not removed');
    if (!res.ok) errs.push(`the wipe reported failure: ${res.reason}`);
    if (ephemeral.map.has('devready-studio-theme-v1') === false) errs.push('a credentials wipe deleted a preference it was not asked to touch');
    // Both stores can hold the same key name; the report lists keys, not deletions.
    const dup = instrumentedStore({ 'devready-figma-pat-v1': 'a' });
    const dup2 = instrumentedStore({ 'devready-figma-pat-v1': 'b' });
    const dupRes = ld.clearLocalStudioData(['credentials'], { confirmed: true, stores: [dup, dup2] });
    if (dupRes.clearedKeys.filter(k => k === 'devready-figma-pat-v1').length !== 1) {
      errs.push(`clearedKeys must name each key once, got ${JSON.stringify(dupRes.clearedKeys)}`);
    }
    // And the default, no-argument path — the one ErrorBoundary uses — must see both web storages.
    const dfltLs = instrumentedStore({ 'devready-figma-pat-v1': 'x' });
    const dfltSs = instrumentedStore({ 'devready-figma-oauth-v1': 'y' });
    const prevLs = globalThis.localStorage;
    const prevSs = globalThis.sessionStorage;
    try {
      globalThis.localStorage = dfltLs;
      globalThis.sessionStorage = dfltSs;
      ld.clearLocalStudioData(['credentials'], { confirmed: true });
      if (dfltSs.map.has('devready-figma-oauth-v1')) errs.push('the default wipe still looks only at localStorage');
      if (dfltLs.map.has('devready-figma-pat-v1')) errs.push('the default wipe stopped clearing localStorage');
    } finally {
      if (prevLs === undefined) delete globalThis.localStorage; else globalThis.localStorage = prevLs;
      if (prevSs === undefined) delete globalThis.sessionStorage; else globalThis.sessionStorage = prevSs;
    }
    record('local data', 'the credential wipe covers sessionStorage as well as localStorage, because session-only writes there', errs);
  }
  /* ---------------- 2. the database drop is behind the same gate ---------------- */
  {
    const errs = [];
    const calls = [];
    globalThis.indexedDB = { deleteDatabase: (n) => calls.push(n) };
    try {
      ld.clearLocalStudioData(['designs'], { store: instrumentedStore(FULL_STATE) });
      if (calls.length) errs.push('the IndexedDB drop happened without a confirmation');
      ld.clearLocalStudioData(['prefs'], { confirmed: true, store: instrumentedStore(FULL_STATE) });
      if (calls.length) errs.push('clearing preferences dropped the design database');
      ld.clearLocalStudioData(['designs'], { confirmed: true, store: instrumentedStore(FULL_STATE) });
      if (calls.length !== 1 || calls[0] !== 'devready-studio-db') errs.push(`a confirmed designs clear must drop exactly the studio db (${calls.join(',') || 'nothing'})`);
    } finally {
      delete globalThis.indexedDB;
    }
    if (ld.STUDIO_DB_NAME !== 'devready-studio-db') errs.push('the db name must match lib/storage.ts, or the delete hits nothing');
    record('local data', 'the design database is dropped only by a confirmed design scope', errs);
  }

  /* ---------------- 3. the inventory cannot drift from the keys the app writes ---------------- */
  {
    const errs = [];
    const keys = new Set();
    const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).forEach(e => {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) return walk(p);
      if (!/\.(ts|tsx)$/.test(e.name)) return;
      const src = fs.readFileSync(p, 'utf8');
      for (const m of src.matchAll(/const\s+[A-Z0-9_]*(?:KEY|KEYS)\s*=\s*'(devready[^']+)'/g)) keys.add(m[1]);
      for (const m of src.matchAll(/(?:localStorage|sessionStorage)\.(?:getItem|setItem|removeItem)\(\s*'(devready[^']+)'/g)) keys.add(m[1]);
    });
    walk(SRC);
    const covered = k => ld.STORAGE_INVENTORY.some(e => (e.prefix ? k.startsWith(e.key) : k === e.key));
    for (const k of keys) if (!covered(k)) errs.push(`${k} is written by the app but described nowhere in localData.ts`);
    if (keys.size < 15) errs.push(`the key scan found ${keys.size} keys — the grep pattern has drifted, not the inventory`);
    // And the reverse: an inventory entry for a key nothing writes is a claim about a file that does not exist.
    for (const e of ld.STORAGE_INVENTORY) {
      if (e.prefix) continue;
      if (!keys.has(e.key) && !fs.readdirSync(SRC, { recursive: true }).some(() => false)) {
        // keys are discovered from constants; a UI file may still build one dynamically, so this is a warning-level
        // assertion only for the two names that used to be wrong in the button.
        if (e.key === 'devready:recents' || e.key === 'devready:pinned') errs.push(`${e.key} is a key the app stopped using`);
      }
    }
    record('local data', 'every devready key the app writes is described in the inventory', errs);
  }

  /* ---------------- 4. one door, and it asks ---------------- */
  {
    const errs = [];
    const offenders = [];
    const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).forEach(e => {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) return walk(p);
      if (!/\.(ts|tsx)$/.test(e.name)) return;
      if (p.endsWith(path.join('lib', 'localData.ts'))) return;
      const src = fs.readFileSync(p, 'utf8');
      if (/deleteDatabase\s*\(/.test(src)) offenders.push(path.relative(WEB, p));
    });
    walk(SRC);
    if (offenders.length) errs.push(`deleteDatabase called outside localData.ts: ${offenders.join(', ')}`);

    const eb = read('components/ErrorBoundary.tsx');
    if (!/clearLocalStudioData\(/.test(eb)) errs.push('the boundary no longer routes deletion through the gate');
    if (!/confirming/.test(eb)) errs.push('the destructive button needs a confirm step');
    if (!/onClick=\{this\.state\.confirming \? this\.handleConfirmReset : this\.handleResetCache\}/.test(eb)) {
      errs.push('the first click must only ask; deletion has to be the second one');
    }
    // Not merely that the string appears — the field initialiser says that too. The point is that a re-render
    // *after a crash* disarms the button, so the reset has to live in getDerivedStateFromError.
    if (!/getDerivedStateFromError[\s\S]{0,260}confirming: false/.test(eb)) {
      errs.push('a re-render after a crash must not inherit an armed delete button');
    }
    if (!/cannot be undone/i.test(eb)) errs.push('the dialog has to say the data is gone for good');
    record('local data', 'the error boundary asks before it deletes, and only one module can delete', errs);
  }

  /* ---------------- 5. reduced motion (audit U-01) ---------------- */
  {
    const errs = [];
    const css = read('styles.css');
    const at = css.indexOf('@media (prefers-reduced-motion: reduce)');
    if (at === -1) errs.push('no prefers-reduced-motion rule in the stylesheet');
    else {
      const block = css.slice(at, css.indexOf('\n}', css.indexOf('}', at + 1)));
      for (const prop of ['animation-duration', 'transition-duration', 'animation-delay', 'transition-delay']) {
        if (!block.includes(prop)) errs.push(`${prop} is not collapsed`);
      }
      if (/animation:\s*none|transition:\s*none/.test(block)) {
        errs.push('animation:none would strand an element that depends on its entry animation for its final state');
      }
      // Specificity, not style: `*` is the weakest selector in the cascade, so without !important every
      // `.foo { transition: ... }` rule in a 9,954-line sheet outranks this block and the whole media query does
      // nothing. The browser suite caught the first version of this — it asserted 0.12s survived — and the text
      // scan could not have, so it now pins the reason the rule works rather than only that it exists.
      for (const prop of ['animation-duration', 'transition-duration', 'animation-iteration-count']) {
        if (!new RegExp(prop + ':\\s*[^;]+!important').test(block)) {
          errs.push(`${prop} is set on * without !important, which loses to every class rule in the sheet`);
        }
      }
      // Two directions to fail. A selector that appears only inside this block is decorative; a selector that
      // appears only *outside* it means the wildcard cut a loop that carries information. So every meaningful
      // animation must exist in the sheet and be re-declared after the wildcard — with its `infinite` keyword
      // and with `!important`, because the wildcard above it is important and would otherwise beat it.
      const before = css.slice(0, at);
      for (const [sel, kf] of [['.spin', 'spin'], ['.team-status-warn .team-status-dot', 'team-pulse'], ['.inspector-team-btn.is-conflict .inspector-team-dot', 'team-pulse']]) {
        if (!before.includes(sel)) errs.push(`${sel} is only mentioned in the reduced-motion block`);
        // Slice to the closing brace, not a fixed window: a 240-character grab runs `.spin` straight into the
        // next rule, whose `!important` then answers for a declaration that never had one.
        const from = block.indexOf(sel);
        const until = block.indexOf('}', from);
        const decl = until === -1 ? '' : block.slice(from, until);
        const keepsLoop = decl.includes('animation:') && decl.includes(kf) && decl.includes('infinite') && decl.includes('!important');
        if (!keepsLoop) errs.push(`${sel} loses its ${kf} loop under reduced motion, which is information, not decoration`);
      }
      for (const kf of ['spin', 'team-pulse']) {
        if (!new RegExp(`@keyframes\\s+${kf}\\s*\\{`).test(css)) errs.push(`@keyframes ${kf} does not exist`);
      }
    }
    record('styles', 'prefers-reduced-motion collapses transitions without stranding an element mid-animation', errs);
  }

  /* ---------------- 6. the copy the product makes about itself ---------------- */
  {
    const errs = [];
    const hits = [];
    // Only string literals count as claims. `web/src/App.tsx` has a comment about the Playwright suite that says
    // "the browser E2E kept catching", and scanning comments would have the test fail on prose about tests rather
    // than on prose about encryption. So: strip line and block comments first, then look at quoted text.
    const stringsOf = src => {
      const noComments = src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^\s*\/\/.*$/gm, ' ').replace(/[^'"]\/\/[^'"]*$/g, ' ');
      return (noComments.match(/'[^'\n]{6,}'|"[^"\n]{6,}"|`[^`]{6,}`/g) || []).join('\n');
    };
    const files = [];
    const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).forEach(e => {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) return walk(p);
      if (/\.(ts|tsx)$/.test(e.name)) files.push(p);
    });
    walk(SRC);
    files.push(path.join(WEB, 'index.html'));
    // The package manifests are copy too: `npm view`, the GitHub repo sidebar and the Figma listing all render
    // `description`. web/package.json carried "E2E encrypted handoff" and "12-target codegen" (the studio ships
    // 13) long after the panel said neither, because the scan stopped at src/.
    for (const rel of ['package.json', path.join('web', 'package.json')]) {
      const jp = path.join(__dirname, '..', rel);
      if (!fs.existsSync(jp)) continue;
      const text = String(JSON.parse(fs.readFileSync(jp, 'utf8')).description || '');
      if (/\bE2E\b|end-to-end encrypted/i.test(text)) hits.push(`${rel}: "E2E encrypted" in the manifest description`);
      if (/zero[- ]knowledge/i.test(text)) hits.push(`${rel}: "zero-knowledge" in the manifest description`);
      const declared = text.match(/(\d+)[- ]target/i);
      if (declared) {
        const n = Number(declared[1]);
        const src = fs.readFileSync(path.join(WEB, 'src', 'lib', 'codegen.ts'), 'utf8');
        const webCount = new Set([...src.matchAll(/\bid:\s*'([a-z0-9-]+)'/g)].map(m => m[1])).size;
        if (!rel.startsWith('web') && n !== 12) hits.push(`${rel}: the plugin ships 12 targets, the description says ${n}`);
        if (rel.startsWith('web') && n !== webCount) hits.push(`${rel}: the description says ${n} targets, web/src/lib/codegen.ts defines ${webCount}`);
      }
    }
    for (const p of files) {
      const text = stringsOf(fs.readFileSync(p, 'utf8'));
      const rel = path.relative(path.join(__dirname, '..'), p);
      if (/zero[- ]knowledge/i.test(text)) hits.push(`${rel}: "zero-knowledge"`);
      if (/\bE2E\b/.test(text)) hits.push(`${rel}: "E2E"`);
      if (/end-to-end encrypted/i.test(text)) hits.push(`${rel}: "end-to-end encrypted"`);
    }
    if (hits.length) errs.push(`claims the server does not support: ${hits.slice(0, 4).join(' | ')}`);

    const privacy = fs.readFileSync(path.join(__dirname, '..', 'PRIVACY.md'), 'utf8');
    if (!/Team Sync/.test(privacy)) errs.push('PRIVACY.md has no Team Sync section while /api/sync stores plain-text threads');
    if (!/label, never an identity/i.test(privacy)) errs.push('the author field has to be described as a label somewhere the user can read');
    if (!/room id is the credential/i.test(privacy)) errs.push('a room id being the only credential is the thing users get wrong');
    record('copy', 'security claims in the UI match what /api actually keeps', errs);
  }

  /* ---------------- 7. image alt text (audit U-02, which turned out to be false) ---------------- */
  {
    const errs = [];
    // The audit reported six `<img>` tags without an alt "on the opening line", hedged as unconfirmed because the
    // tags span lines. Measured properly, every image element in the app already carries one — so the useful
    // deliverable is not a fix but the check that stops it from becoming true on the next commit. Attribute
    // spreading across lines is exactly why a line-based grep found nothing and the claim looked plausible.
    const files = [];
    const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).forEach(e => {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) return walk(p);
      if (/\.tsx$/.test(e.name)) files.push(p);
    });
    walk(SRC);
    let found = 0;
    for (const p of files) {
      const src = fs.readFileSync(p, 'utf8');
      for (const m of src.matchAll(/<img\b([\s\S]{0,700}?)\/?>/g)) {
        found += 1;
        const tag = m[1];
        if (!/(^|[\s{])alt\s*=/.test(tag)) {
          errs.push(`${path.relative(WEB, p)}: an <img> with no alt attribute`);
        }
      }
    }
    if (found < 5) errs.push(`only ${found} <img> elements were scanned — the pattern has drifted, not the markup`);
    record('styles', `every image element in the app has alt text (${found} checked)`, errs);
  }

  /* ---------------- 8. every CI step names a script that exists ---------------- */
  {
    const errs = [];
    // This is the shape of the bug CI caught last round and the local suite could not: `.github/workflows/ci.yml`
    // grew a step `npm --prefix web run lint` while the `lint` script itself was never added to `web/package.json`
    // — the patch that should have inserted it hid behind an `if` whose anchor did not match, so it did nothing and
    // said nothing. Nothing in the repository suite runs CI's commands, so a step can invoke a script nobody has.
    // Parse the workflows, read the scripts out of them, and look each one up in the package it belongs to.
    const ROOT = path.join(__dirname, '..');
    const wfDir = path.join(ROOT, '.github', 'workflows');
    const manifest = dir => {
      const fp = path.join(dir, 'package.json');
      if (!fs.existsSync(fp)) return null;
      try { return JSON.parse(fs.readFileSync(fp, 'utf8')).scripts || {}; } catch (e) { return null; }
    };
    const scripts = { '.': manifest(ROOT), 'web': manifest(path.join(ROOT, 'web')) };
    let steps = 0;
    const report = (file, line, cmd, why) => errs.push(`${file}:${line} runs \`${cmd}\` — ${why}`);
    for (const f of fs.readdirSync(wfDir).filter(f => /\.ya?ml$/.test(f))) {
      const lines = fs.readFileSync(path.join(wfDir, f), 'utf8').split('\n');
      lines.forEach((line, i) => {
        const m = line.match(/^\s*run:.*(npm|pnpm|yarn)\s[^#]*?\brun\s+([a-zA-Z0-9:_-]+)/);
        if (!m) return;
        steps += 1;
        const script = m[2];
        const pm = line.match(/--prefix\s+([\w./-]+)/) || line.match(/-w\s+([\w./-]+)/);
        const dir = pm ? pm[1].replace(/^\.\//, '') : '.';
        const table = scripts[dir];
        if (!table) return errs.push(`${f}:${i + 1}: --prefix ${dir} has no readable package.json`);
        if (!table[script]) report(f, i + 1, `npm${pm ? ' --prefix ' + dir : ''} run ${script}`, `no such script in ${dir}/package.json`);
      });
    }
    if (steps < 5) errs.push(`only ${steps} npm-run steps were scanned — the parser has drifted from the workflow files`);
    // …and every binary a script shells out to must be declared, because `npm ci` on a fresh clone installs
    // exactly the manifest and nothing else — a script that works on a laptop with a global `eslint` is not a
    // script. (The first draft of this check listed the binary names as if they were package names and called
    // `tsc` undeclared; `tsc` comes from `typescript`, which is the sort of thing worth writing down.)
    const PKG_FOR_BIN = { eslint: 'eslint', vitest: 'vitest', vite: 'vite', playwright: '@playwright/test' };
    for (const dir of ['.', 'web']) {
      const fp = path.join(ROOT, dir, 'package.json');
      // No `let pkg = null` + reassignment: the root linter's `no-useless-assignment` rejects it, and the try/catch
      // around a `continue` was the less honest version of the same thing — a manifest that fails to parse should
      // say so rather than be skipped silently.
      if (!fs.existsSync(fp)) continue;
      let pkg;
      try { pkg = JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { errs.push(`${dir}/package.json does not parse: ${e.message}`); continue; }
      const declared = Object.assign({}, pkg.dependencies, pkg.devDependencies);
      for (const [name, cmd] of Object.entries(pkg.scripts || {})) {
        for (let seg of String(cmd).split(/&&|;/)) {
          // `tsc -b && vite build` chains a bare binary into the next segment, so strip leading `npx`/`npm run`
          // wrappers before reading the first token — otherwise the wrapper is the token and nothing is checked.
          seg = seg.trim().replace(/^(npx|pnpm exec|yarn)\s+/, '');
          if (/^npm\s/.test(seg)) continue;
          const bin = (seg.match(/^([a-z][a-z0-9_.-]*)/) || [])[1];
          if (!bin) continue;
          const pkgName = PKG_FOR_BIN[bin];
          if (pkgName && !declared[pkgName]) {
            errs.push(`${dir}/package.json script "${name}" runs ${bin}, but ${pkgName} is not a declared dependency`);
          }
        }
      }
    }
    record('gate', `every CI step invokes a script that exists (${steps} npm-run steps)`, errs);
  }

  /* ---------------- 9. the two codegen engines are still compared, and the comparison is current ---------------- */
  {
    const errs = [];
    // P-08. `scripts/compare-engines.mjs` is the only artefact that answers "has the plugin engine drifted from
    // the web engine?", and it was unreachable from CI. Reading why was more interesting than the missing step:
    // the script rewrote `docs/plugin-vs-web-codegen.md` whole, and that document carries hand-written prose the
    // script does not contain — so the honest cost of refreshing the numbers was deleting the sentences. The
    // document had drifted exactly as far as that cost predicts: five figures were two codegen changes behind.
    const ROOT = path.join(__dirname, '..');
    const scriptRel = path.join('scripts', 'compare-engines.mjs');
    const docRel = path.join('docs', 'plugin-vs-web-codegen.md');
    if (!fs.existsSync(path.join(ROOT, scriptRel))) {
      errs.push('scripts/compare-engines.mjs is gone — the parity question has no answer left');
    } else {
      const src = fs.readFileSync(path.join(ROOT, scriptRel), 'utf8');
      if (!src.includes('--check')) {
        errs.push('compare-engines.mjs has no --check mode, so it can only overwrite the document it is meant to verify');
      }
      // An earlier draft of this check hunted for prose that lived only in the document by looking each sentence up
      // as a substring of the script. It mis-flagged three lines — including the "Generated by …" header, which the
      // script *does* emit, from a template literal, so no 60-character window of it appears in the source. The
      // equality assertion below makes that check unnecessary and correct: if a fresh run reproduces the document
      // byte for byte, then every sentence in it demonstrably comes from the generator, whatever its syntax.
      // And the gate itself: run the check, rather than asserting that somebody could.
      // Declared without placeholders on purpose: both branches below assign, so an initial `null`/`''` is a value
      // no path can read — the rule eslint 10 added and eslint 9 did not have.
      let status;
      let out;
      try {
        const { execFileSync } = require('child_process');
        out = execFileSync(process.execPath, [scriptRel, '--check'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 90000 });
        status = 0;
      } catch (e) {
        status = e.status === undefined ? -1 : e.status;
        out = `${e.stdout || ''}${e.stderr || ''}${e.message}`;
      }
      if (status !== 0) {
        const line = String(out).split('\n').find(l => /is stale|does not exist|Error/.test(l)) || `exit ${status}`;
        errs.push(`${docRel} does not match a fresh run of the comparison — ${line.trim()}`);
      }
      const rootScripts = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).scripts || {};
      const wired = Object.values(rootScripts).some(c => /compare-engines\.mjs\s+--check/.test(String(c)));
      if (!wired) errs.push('no npm script runs compare-engines.mjs --check, so the gate is only reachable by hand');
    }
    record('gate', 'the plugin/web codegen comparison is current and re-runnable as a gate', errs);
  }

  /* ---------------- 10. the phone layout keeps the geometry the browser test measures ---------------- */
  {
    const errs = [];
    // U-03 asked for "a real device check" of the studio below 720px. The Playwright job now measures it in
    // Chromium (web/tests/browser_e2e.py, check 6: sideways scroll range and dock target size at 390x844), but
    // two of those properties are arithmetic in the stylesheet rather than behaviour, and they are the two a
    // future density tweak breaks without noticing. Pinned here so the rule fails in `npm test`, in every job,
    // not only where a browser is installed.
    // Comments stripped first. The first draft scanned the raw file, and a comment inside the very rule it
    // measured said "line-height: 16px" — so the scanner read prose as a declaration, and a mutation that cut the
    // padding to 4px (real height ≈22px, a WCAG miss) still passed. Same trap as matching shell commands against
    // raw YAML: a rule that reads documentation is documenting, not checking.
    const css = fs.readFileSync(path.join(WEB, 'src', 'styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const blockOf = selector => {
      const i = css.indexOf(selector);
      if (i === -1) return null;
      const open = css.indexOf('{', i);
      const close = css.indexOf('}', open);
      return open === -1 || close === -1 ? null : css.slice(open + 1, close);
    };

    // 1. Any fixed width wider than a phone must be clamped in the same rule. There are nine such declarations in
    //    9,966 lines; both of the ones above 390px carry `max-width: calc(100vw - …)`, and one forgotten rule with
    //    `width: 420px` on a mobile-reachable panel is enough to make the studio scroll sideways on a phone.
    const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
    let m;
    let scanned = 0;
    while ((m = ruleRe.exec(css))) {
      const [, selector, body] = m;
      if (/@media/.test(selector)) continue;
      for (const decl of body.split(';')) {
        const w = /(^|[\s;])(min-)?width:\s*(\d{3,})px/.exec(decl);
        if (!w) continue;
        const px = Number(w[3]);
        if (px <= 390) continue;
        scanned += 1;
        if (!/max-width:\s*calc\(\s*100vw/.test(body)) {
          errs.push(`${selector.trim().split('\n').pop().trim()} sets width: ${px}px with no 100vw clamp — wider than a phone viewport`);
        }
      }
    }
    if (scanned === 0) errs.push('no fixed width above 390px was found to scan, so the clamp rule has nothing to check — the stylesheet or this parser changed');

    // 2. Dock buttons stay ≥24px tall — and what this rule may *assume* is the lesson. The first version computed
    //    padding + the base rule's `line-height: 16px` and reported 26px; Chromium measured **23px** and failed the
    //    browser assertion, because form controls do not inherit `line-height`, so that 16px was never in play and
    //    the UA sheet's `normal` was. A mutation test then showed the scanner reading the rule's own comment text
    //    as a declaration, so comments are stripped before any of this. Two wrong assumptions, one pixel apart.
    const dock = blockOf('.mobile-inspect-dock button');
    if (!dock) {
      errs.push('.mobile-inspect-dock button is gone — the mobile drawer control has no rule to measure');
    } else {
      const MIN_TARGET = 24; // WCAG 2.2 SC 2.5.8, Target Size (Minimum)
      const floor = /min-height:\s*(\d+(?:\.\d+)?)px/.exec(dock);
      const ownLh = /line-height:\s*(\d+(?:\.\d+)?)px/.exec(dock);
      const pad = /padding:\s*(\d+(?:\.\d+)?)px/.exec(dock) || /padding-top:\s*(\d+(?:\.\d+)?)px/.exec(dock);
      if (floor && Number(floor[1]) >= MIN_TARGET) {
        // Stated as a floor: nothing to infer, and no dependence on a UA stylesheet.
      } else if (!ownLh) {
        errs.push('the mobile dock buttons set neither min-height nor their own line-height — their height is whatever the UA sheet says, which is how a 23px target shipped (form controls do not inherit line-height)');
      } else if (!pad) {
        errs.push('the mobile dock buttons set no vertical padding and no min-height, so their height is text-only');
      } else {
        const height = Number(pad[1]) * 2 + Number(ownLh[1]);
        if (height < MIN_TARGET) {
          errs.push(`mobile dock buttons compute to ${height}px tall (padding ${pad[1]}px + their own line-height ${ownLh[1]}px), below the WCAG 2.2 ${MIN_TARGET}px target minimum`);
        }
      }
    }
    record('styles', 'the phone layout keeps its 390px geometry: fixed widths clamped, dock targets ≥24px', errs);
  }
};
