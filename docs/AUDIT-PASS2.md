# DevReady — second-pass audit (this branch, at the commit `docs/test-report.md` was generated from)

The first external audit arrived as a table of numbered findings — family prefix, claim, evidence, severity —
and the rule it imposed on this repo was: **a finding without a line number is an opinion**. So this pass was
run the same way, against `main` at `071ace7` (production `dpl_8ec7ALjkJnjdWPbUP8WRkpyBA2qU`, same commit) with
PR #86 pending at `fa4ef0e`. Nothing below is inferred from a filename or remembered from a previous round:
every row names the file, the line, and the measurement that made it a finding. Where a suspicion died under
measurement, it is in §3 rather than deleted — a list of cleared items is what tells you the sweep was real.

Method, in the order it was run:

1. **The `types.ts` field sweep the repo already knows about** (§1 of `docs/PRODUCT.md` calls it "the cheapest
   high-yield audit this repo has") — for every declared field: who *writes* it (plugin `code.js`/`ui.html`,
   REST `figmaApi.ts`, the demo fixture) against who *reads* it (`web/src`).
2. **The app's own accessibility, measured rather than counted** — WCAG maths over the shipped tokens, and a
   TypeScript-AST scan of every JSX element that carries `onClick`, because grepping JSX for attributes is how
   you get 50 "findings" of which 12 are backdrop scrims.
3. **Server-side enforcement of the promises the UI makes** — share links, view limits, presence, health.
4. **Production state read from the platform** (Vercel project `prj_QJGorirZ6rVHe9dj4muUA4fw69SL`), not from
   the docs — which is what turned pass 1's S-08 fix into finding P-09: the code is right and the deployment
   never enables it.
5. **Whether a test would fail if the finding regressed.** A finding with no test behind it is a note in a
   document, and this repo has already learned the difference (§3).

Baseline at the time of writing, all green: root `npm test` **197/197**, `npm run lint` OK (19 files),
`cd web && npm test` **31/31 suites**, web typecheck clean, 0 lint errors, build ✓, `check:reload` 13/13,
`check:share` 7/7.

**Postscript from the fix pass (same day).** The P0 cluster was then built, and measuring it properly corrected several
numbers in this document — which is the part worth keeping. The audit had measured the studio's tokens against
`--bg-panel`, the surface they are *usually* on; the WCAG failure is defined by the worst surface they appear on,
which is `--bg-hover` in dark (#3e3e3e) and `--bg-canvas` in light (#e5e5e5). `--text-3` is therefore **2.99:1**
not 3.35, `--blue` as text is **2.38:1** not 2.99 **and it fails in the dark theme too** (3.57:1), and the
measured minimum alphas are **0.55 / 0.56**, not 0.49 / 0.54. Rows **A-26** and **A-27** were found by the fix,
not the audit, because writing the gate forced the question "what is this colour actually painted on?" — and the
answer, 33 times, was a button. See §6.

**The headline, stated once:** this product audits other people's designs for contrast, and its own interface
fails WCAG 1.4.3 on 97 rules of its own stylesheet — while `axe-core` sits in `package.json`, is installed by
CI, and is configured to run exactly one rule against the *plugin* panel. That is not 22 independent oversights;
it is one missing gate (E-12) expressing itself in eight places (A-20 … A-27): two tokens that are dimmer than
the surfaces behind them, six *fill* colours doing double duty as text, five inputs with no focus affordance at
all, 33 buttons asking for white ink on a saturated fill, 32 same-hue washes that eat their own label, and a
layer tree that is invisible to a screen reader.

---

## 1. Findings

Severity uses the same scale as pass 1: **P0** = a user-visible promise the code does not keep, or a control
that a keyboard/screen-reader user cannot operate; **P1** = wrong output or wrong enforcement, contained;
**P2** = accuracy and hygiene.

| Family | Findings | Rows |
|---|---|---|
| **Accessibility** | 8 | A-20 … A-27 (P0/P0/P0/P0/P0/P1/P0/P1) |
| **Server-side enforcement** | 2 | S-14, S-15 (P1/P1) |
| **Trust and accuracy** | 2 | U-16, U-17 (P1/P2) |
| **Generated artefact** | 5 | G-12 … G-16 (P1/P1/P2/P2/P2) |
| **Production configuration** | 3 | P-09 … P-11 (P1/P2/P2) |
| **Test gate** | 6 | E-11 … E-16 (P1/P0/P1/P1/P1/P1) |
| **Total** | **26** | **7 P0 · 13 P1 · 6 P2** |

| # | Sev | Finding | Evidence (verified) | Impact | Cost | Who |
|---|---|---|---|---|---|---|
| **A-20** | **P0** | **The studio's own text tokens fail WCAG AA, on the surfaces they actually sit on.** Measured per theme against *every* background token that theme ships (not just the panel — see §6): `--text-3` = `rgba(255,255,255,0.38)` reaches only **2.99:1** on `--bg-hover #3e3e3e` (dark) and `rgba(0,0,0,0.38)` reaches **2.60:1** on `--bg-canvas #e5e5e5` (light). `--blue` as text: **3.57:1** dark / **2.38:1** light. `--dev-green` as text: **3.69 / 2.93**. `--err-text` in light: **4.18**. AA needs 4.5:1 for the sizes involved. | `web/src/styles.css:21` (dark `--text-3`), `:69` (light), `:22`/`:70` (`--blue`), `:74` (`--err-text` light). 140 rules paint text with `--text-3`, 97 of them below WCAG's large-text threshold (`.p-tab` 11px, `.file-sub` 10px, `.screen-row-dim` 10px); 30 paint with `--blue`. | Every dim label, placeholder, timestamp and count in the product is semi-illegible, and it is the same defect class the product reports on other people's designs. | Bump `--text-3` to **α 0.55 (dark) / 0.56 (light)** — measured minimums that clear 4.5:1 against *all* nine surfaces in each theme: 4.51 and 4.64 worst-case. | `code` |
| **A-21** | **P0** | **Six *fill* tokens are doing double duty as text.** The token set has no text/fill separation, so a colour sized for a white label (`--blue`, `--dev-green`, `--redline`) is also used as ink — and a bright fill is never readable as text. Measured: `--blue` **3.57:1 dark / 2.38:1 light**; `--accent-dev` **3.69 / 2.93**; `--accent-blue` **3.57 / 2.73**; `--redline` **2.92 / 2.91**; `--amber` **4.98 / 2.53**; `--comp-purple` **2.75 / 4.49**. | Sites that ask for them in a `color:` position: `color: var(--blue)` ×30, `var(--dev-green)` ×21, `var(--accent-dev)` ×9, `var(--amber)` ×13, `var(--comp-purple)` ×9, `var(--accent-blue)` ×4, `var(--redline)` ×3 = **89 declarations**, plus 16 more that hard-code the literal (`color: #0d99ff`, `#14ae5c`, `#f24822`, `#f59e0b`, `#5ce09a`…), which additionally ignore `[data-theme]`. `--err-text` and `--blue-text` show the pattern the rest never got. | Failing body text *and* failing icon contrast, in both themes, and the literals cannot be fixed by theming at all. | Semantic text siblings — `--blue-text`, `--dev-green-text`, `--amber-text`, `--comp-purple-text`, `--res-storybook`, `--res-linear` — with measured values (**#43b0ff / #096ab0**, **#42be7c / #0a763e**, **#f59e0b / #9b5504**, **#c292ff / #7e2fd6**), then route the 89+16 sites onto them; the fills keep their colour. | `code` |
| **A-22** | **P0** | **Five inputs have no visible focus indicator at all — and the repo's own convention could not have given them one, even if it had been applied.** Each of these rules sets `outline: none` *and* `border: none`; the convention elsewhere is `.ws-search input:focus { border-color: var(--blue) }`, which recolours a border that does not exist here. No `:focus`/`:focus-visible`/`:focus-within` rule in the sheet names them. | `web/src/styles.css:1642` (`.chk-add-form input`), `:2915` (**`.cmdk-input-row input` — the ⌘K palette**), `:4495` (`.vars-search-box input`), `:4824` (`.rfd-search input`), `:7622` (`.ws-rename-input`, missed by the first draft of this row); `outline: none` at `:1646`, `:2919`, `:4499`, `:5256` and `:7632`. The convention that *does* work where a border exists: `:7277`, `:7895`, `:8440`, `:8540`, `:8649`, `:8720`. A sixth case is worse than nothing: `.pg-editor-textarea:focus` shows focus with `inset 0 0 0 1px var(--blue)` = **2.72:1** against the light theme's own input background — an indicator that fails WCAG 2.4.11 while existing. | WCAG 2.4.7 / 2.4.11. The command palette is the surface keyboard users are *told* to use (README:134, and the modal shipped in #86) and it is the one that shows them nothing. | One shared rule using `outline`, not `border-color` (the five bases have no border to recolour), plus routing the existing rings onto `--blue-text`. Then E-11, which now asserts both halves: that a ring exists, and that its colour clears 3:1 against the surface it is drawn on. | `code` |
| **A-23** | **P0** | **The layer tree is a keyboard widget that assistive technology cannot see.** The container is `role="tree"` with `tabIndex={0}`, an accessible name and a working arrow-key map — and *nothing inside it is a `treeitem`*. No `role`, no `aria-level`, no `aria-selected`, no `aria-expanded`, no `aria-activedescendant`. | `web/src/components/LeftSidebar.tsx:505-508` (`role="tree"`, `tabIndex={0}`, `aria-label="Layer hierarchy"`, `onKeyDown={handleTreeKeyDown}`); rows at `:313-322` are `<div className="tree-row …">` with `onClick` only and depth expressed as `style={{paddingLeft: 8 + depth*14}}`. `grep -c activedescendant web/src` → **0**. `grep -c "role=\"treeitem\"" web/src` → **0**. | A screen reader announces "Layer hierarchy, tree" with no items, and arrow keys move a selection the user cannot hear change. Depth — the entire content of this widget — is carried in a `paddingLeft` number, which is not exposed in any form. This is the same class of defect pass 1's A-01 was, one layer deeper: #86 made Tab reach the interface; this part of the interface still says nothing. | `role="treeitem"` + `aria-selected` + `aria-level={depth+1}` + `aria-expanded` on the row, `aria-activedescendant` on the container (or `tabIndex={-1}` rows and real focus). ~8 lines, and the arrow handler already knows the index. | `code` |
| **A-24** | **P0** | **The file-import path is mouse-only.** The only way to choose a `.devready.json` is a `<div onClick={() => fileRef.current?.click()}>`, and the `<input type="file">` it opens is `hidden` — so neither is focusable and neither has a key handler. | `web/src/components/TransferModal.tsx:779-791` (dropzone div, `onClick`, drag handlers), `:802` (its own label: *"or click to browse from computer"*), `:804-813` (`<input ref={fileRef} type="file" … hidden>`). No `tabIndex`, no `onKeyDown` on the dropzone. | Import-by-file is one of the two ways into the product without Figma. A keyboard-only or screen-reader user can open the modal and cannot complete the action the modal is for. | Make the dropzone a `<button type="button">` (it is one in every respect but markup) and let the hidden input stay hidden. 3 lines. | `code` |
| **A-25** | **P1** | **The same action is keyboard-operable in one layout and not the other.** The workspace grid card has `tabIndex={0}` and an `onKeyDown`; the list row for the same screen has neither. | `web/src/components/WorkspaceHome.tsx:324-330` (`.ws-card`, `tabIndex={0}`, `onKeyDown`) vs `:517` (`.ws-list-row`, `onClick` only). | Switching to the list arrangement silently costs a keyboard user the front door. Two rendering paths, one accessibility contract. | Give `.ws-list-row` the same `tabIndex`/`onKeyDown` pair, or render it as a `<button>`. | `code` |
| **A-26** | **P0** | **Thirty-three buttons ask for white ink on a saturated fill, and the maths does not allow it.** Every rule that paints an accent background and declares its label found: `#ffffff` on `--blue-hover #0b8ce9` = **3.53:1**, on `--blue #0d99ff` = **2.99:1**, on `#14ae5c` = **2.90:1**, on `#f24822` = **3.67:1**, on `rgba(13,153,255,0.85)` = **3.71:1**. WCAG 1.4.3 needs 4.5:1, and these are the primary CTAs — *Import*, *Generate*, *Copy code*, *Publish*. Found while writing the gate for A-20, not by the audit: the audit asked "is this token readable on the panel", and a button label is not on the panel, it is on the button. | `grep -A20 "background: var(--blue" web/src/styles.css` → 31 rules paint the accent fill, 19 of which declare `color: #ffffff` (`:573 .btn-figma-blue`, `:2757 .dock-tool.active`, `:2949 .cmdk-item.active`, `:3123 .fig-btn-primary`, `:7054 .ws-primary-cta`, `:8358 .ws-import-trigger`, `:8443 .ws-pop-go`, `:9071 .mobile-inspect-dock button.active`…); 14 more declare white over a literal or rgba accent. Worse, **15 of those fills are hard-coded hexes** (`background: #14ae5c`, `#0d99ff`, `#f24822`) that ignore `[data-theme]` entirely — which is how a "theming" bug survives a theme rewrite. | The most important text in the product, on both themes, on every screen; plus a light/dark inconsistency that no theme switch can reach. | Keep the fills (they are the brand) and move the **label**: `--on-accent` = **#06131d**, measured 5.05–7.33:1 against every accent fill in both themes. Route the 15 literal fills onto the tokens so theming can reach them. | `code` |
| **A-27** | **P1** | **A colour that clears AA on the panel does not clear it on its own tinted background — 32 washes and 5 syntax colours.** Two sub-cases the token sweep cannot see, because the pair is formed *inside one rule*: (a) seven badges paint a token as text over a literal same-hue wash at α 0.20–0.22, which drags `--amber-text` to **4.26:1** and `--dev-green-text` to **4.41:1**; (b) the generated-code viewer's syntax colours are per-theme literals measured against nothing — `--syn-comment` is **2.84:1** on `--bg-code` in light, `--syn-num` 4.01, `--syn-str` 4.13, `--syn-punct` 4.25, and `--syn-comment` 3.17 in dark. | (a) `web/src/styles.css:3946`/`:3954`/`:6068`/`:8041`/`:9744` (`background: rgba(245, 158, 11, 0.2)` etc. under `.cmp-diff-pill`, `.share-revoke-btn`, `.cmp-prop-val`); (b) `:56` (dark `--syn-comment`) and `:110`+ (light syntax set) against `--bg-code` (`:15` / `:63`). | The code viewer is the product's central deliverable: half of a generated file's tokens were below AA. And every diff pill that reports *what changed* between two designs was unreadable. | Route the washes onto soft tokens (`--amber-soft`, `--danger-soft`, `--dev-green-soft` at α 0.16 / 0.12 — shipped pairs measured 4.70–5.31:1 dark and 4.66–4.96:1 light; the six literal washes left in place all measure ≥4.55:1) and re-solve the syntax values against `--bg-code` (4.50–4.69:1). Then the rule-local check in E-11, which resolves text against *the background its own rule declares* — the assertion that found these. | `code` |

| **S-14** | **P1** | **Burn-after-N is a check-then-act race, so a share link can outlive its own limit.** The GET handler reads the record, compares the view count, increments in memory and writes it back with a blind `SET`. | `web/api/handoff.js:135-156` — `const { value: record } = await kvGetJson(keyFor(id))` → `if (currentViews >= maxViews) 404` → `record.viewCount = currentViews + 1` → `await kvSetJson(...)`. `kvSetJson` is `/set/` with no precondition (`web/api/_lib/runtime.js:580-590`). **The atomic primitive exists and this repo uses it elsewhere**: `kvCas` is imported and called at `web/api/project.js:36`, `:297`, `:333`. | N parallel GETs all read `viewCount = N-1`, all pass the gate, all receive the ciphertext. The counter also under-counts under contention, so the audit trail the owner reads afterwards reports fewer views than happened. The Share modal sells this as a control (`browser_e2e.py` §4 asserts the *words* "View limit"). | An atomic counter, not `kvCas` — the runtime's own comment says Redis and memory fall back to read-check-write with `atomic: false`, so it would have closed one backend and left two open behind a name that implies otherwise. `kvIncrCounter` now wraps `supabaseIncr` (`runtime.js:515`) and Upstash `INCR`. **Closed on this branch:** the returned count is the gate, and `tests/api-security.js` group `api/views` bursts parallel readers at it (mutations M-A, M-B). See §1b. | `code` |
| **S-15** | **P1** | **`/api/health` published capability flags that were constants, not measurements.** `features.durableCloudStorage` and `features.figmaOAuth` are computed from the store ping and the env; `features.liveMcpServer` and `features.teamSync` were literal `true`. | Before the fix, `web/api/health.js:76-78` returned both constants. The route is anonymous-readable by design (`allowDetails` gates only the metrics/runtime block (`:22-32`, `:84-93`)), so it also discloses `storage.backend` and store latency to any caller (`:68-73`). | A health endpoint is the thing an operator trusts during an incident. Two of its four feature claims could not go false, so they could not tell you anything — and the ones that *can* go false are the two nobody doubts. | Remove unmeasured capability claims; only publish facts health actually checks. If MCP/Team Sync liveness is needed, add an actual probe before restoring those keys. | `code` **Closed:** removed the two constant-true keys. `web/tests/regression.mjs`'s health check asserts their absence; restoring either literal makes the test fail. |
| **U-16** | **P1** | **Presence names are attacker-supplied text presented as collaborators.** The heading is literally "Who is in it". | Client side of record: `web/api/project.js:212-218` — `POST action=ping` takes `body.viewerId` / `body.viewerName` from the request body (`cleanText(..., 48)`), appends to the presence list and stores it under the project id; no capability is required beyond knowing the id. Rendered: `web/src/components/TeamWorkspacePanel.tsx:249-253` — `<div className="fig-modal-sec-label">Who is in it</div>` … `state.viewers.map(v => v.name).join(' · ')`. | Not XSS — React escapes, and the length is bounded. It is a trust/phishing shape: anyone with the project id can put **"Figma Support"** or **"ankush (owner)"** in the owner's dialog. The no-account model means a name is a claim, so the UI has to say so. | Label the section "Who is in it *(names are self-declared)*", or mark each entry `viewerName || 'Teammate'` with an "unverified" affordance. Cost: copy + one `title` attribute. The server needs nothing new. | `code` |
| **U-17** | **P2** | **Two docs promise key behaviour the code does not implement.** (a) README says layer rows activate with Enter/Space; the tree's key map is four arrows and no Enter/Space exists in the file. (b) The shortcuts grid lists "Cycle sibling layers — Tab / Shift+Tab" with no scope, which #86 made conditional on canvas focus. | (a) `README.md:133` ("use <kbd>Tab</kbd> to reach a control, <kbd>Enter</kbd> or <kbd>Space</kbd> to activate it"); `grep -c "e.key === 'Enter'" web/src/components/LeftSidebar.tsx` → **0**; the only key branches in `handleTreeKeyDown` (`:273-303`) are ArrowDown/Up/Right/Left. (b) `web/src/components/ShortcutsModal.tsx:21-22` vs the accurate hint at `:114` ("while the canvas has focus"). | A keyboard user does the documented thing, nothing happens, and the conclusion available to them is that the feature is broken. (b) is my own from #86 — the switch hint is right, the table above it is not. | Either implement Enter/Space in the tree (it is 4 lines given the existing index) and scope the shortcut rows, or narrow the sentences. Pick one per row and make the doc and the code agree. | `code` |
| **G-12** | **P1** | **`blendMode` is extracted, stored, and printed to the designer — and never reaches a single output.** The plugin reads it per fill *and* per node; the plugin's own inspector renders it; the web app has no consumer, and no emitter writes `mix-blend-mode`. | Writers: `devready-plugin/code.js:271` (`if (p.blendMode && p.blendMode !== 'NORMAL') o.blendMode = p.blendMode`), `:321` (node-level, excluding `PASS_THROUGH`). Designer-facing read: `devready-plugin/ui.html:928` (`rows += prow('Blend', pretty(sp.blendMode))`). Web reads of the field: **0** across `web/src/**` (`grep -r`). Emitted CSS/JSX: `mix-blend-mode` appears only in `InspectCanvas.tsx:1500` (the pixel-diff overlay's own blend) and `svgTidy.ts:19-24` (which *strips* it as markup noise). | A multiply/overlay/soft-light layer — how every real design does shadows, tints and texture — exports as flat stacked DOM. The developer sees a different page than the designer did, and DevReady's inspector *told them both* the blend mode. Exactly the class of bug pass 1's row 32 fixed for `dash`. | Emit `mix-blend-mode` in the CSS/HTML/Tailwind emitters (Tailwind has `mix-blend-*`), add it to `HANDOFF.md`'s per-layer table and the MCP layer JSON. Then a parity assertion (E-14). | `code` |
| **G-13** | **P1** | **Fixed / hug / fill is known by the plugin and thrown away.** `layoutSizingHorizontal` / `layoutSizingVertical` are read at import, stored on the layer, used by the plugin — and have zero consumers in the web app. | Writers: `devready-plugin/code.js:339` (`if ('layoutSizingHorizontal' in node) s.sizing = { h: … }`), `:921` (used inside the plugin). Web reads of `layoutSizing*`: **0**. The parity doc already concedes the field is Figma-only (`docs/plugin-vs-web-codegen.md:11`: *"the plugin needs a Figma-only fact the demo data cannot carry … it is derived from the layer boxes or stubbed"*) — but no output ever asks for it, so the concession is not load-bearing. | This is the difference between `width: 320px` and `width: fit-content` / `flex: 1`. The tool emits pixel literals for things the design said should stretch — the single most common complaint about design-to-code, and (§3c of `docs/PRODUCT.md`) the thing a competitor charges enterprise money to meter. | Carry `sizing` through the transfer/bundle types, then one rule in the layout emitters: `fill → flex: 1 / width: 100%`, `hug → width: fit-content`, `fixed → px`. | `code` |
| **G-14** | **P2** | **`constraints` (pin to edge / scale) is written six times and read once — and that read is a prose label.** | `devready-plugin/code.js:348` (`if (Object.keys(mm).length) s.constraints = mm`); the only web match for the word is `web/src/lib/preflight.ts:137`, a label string (`'Positions, not constraints'`), not a read of the field. | "This card is pinned to the right edge" is a handoff fact a developer cannot get from the artefact and cannot infer from a screenshot. | Emit per-layer `constraints` into the MCP layer object and `HANDOFF.md`; or drop the write and stop collecting it. | `code` |
| **G-15** | **P2** | **Four declared Figma properties are collected by nobody: `dashCap`, `strokeJoin`, `itemReverseZOrders`, `counterSpacing`.** 0 writers, 0 readers — so dashed rules get browser default butt-caps and miter joins, and reversed auto-layout order is invisible. | `grep -c` across `devready-plugin/code.js`, `devready-plugin/ui.html`, `web/src/lib/figmaApi.ts`, `web/src/data/demoScreens.ts` → **0** for each of the four. `docs/PRODUCT.md` §3 already lists `dashCap`/`strokeJoin` under "**Still open:**" in row 32 — the finding here is that the tail was never scheduled, only noted. | Small per-layer fidelity loss, but it is the same failure mode as G-12: the artefact is quietly approximate about exactly the properties a reviewer can see. | `figma.getDashCap`/`strokeJoin` are single reads; map to `stroke-linecap` / `stroke-linejoin`. | `code` |
| **G-16** | **P2** | **README's documented bound on the a11y audit is not in the code.** "…checks on up to 400 non-hidden layers" — `runA11yAudit` has no cap, and no caller passes one. The same walk is then run 3–4× per artefact build. | `README.md:74`; `web/src/lib/a11y.ts:85` (`export function runA11yAudit(root, artboardBg = '#FFFFFF')` — no limit parameter, no counter, no `400` in the file). Callers: `RightInspector.tsx:653` (memoised on `[bundle.root, bundle.backgroundColor]` ✓), `aiContext.ts:66`, `aiContext.ts:293`, `review.ts:184` — the last three unshared, so one HANDOFF build walks the tree three times. | Either the code is wrong or the doc is, and the doc is the thing a buyer reads. On a 5,000-layer deck the unbounded walk also produces thousands of finding objects per pass, three passes deep in an export path. | Implement the cap (it is 3 lines plus a truncation finding, which the panel can render), *or* delete "up to 400" from README. Do not leave the claim floating. | `code` |
| **P-09** | **P1** | **Production is running the weak branch of pass 1's S-08 fix.** The audit found that "SHA-256 of an IPv4 address is a lookup table"; the fix was an HMAC keyed on `DEVREADY_IP_SALT`. The salt is **not set on the production deployment**, so the code falls back to `sha256('devready-ip:' + ip)` — a constant prefix, public in the repo, i.e. exactly the lookup table S-08 was about. | Vercel `list_env_vars` for `prj_QJGorirZ6rVHe9dj4muUA4fw69SL` returns **three** keys: `CRON_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_URL`. Branch: `web/api/_lib/runtime.js:118-123` (`const pepper = process.env.DEVREADY_IP_SALT; return pepper ? createHmac(…) : createHash('sha256').update(\`devready-ip:${raw}\`)`), whose own comment concedes the fallback keeps "PRIVACY.md's wording" honest — `PRIVACY.md:84` says "a digest of the IP address, not the address", which is true and which is not the same promise as unguessable. | The viewer key in the store, the rate-limit scope keys and the per-link audit entries all become reversible with an afternoon and a wordlist of the addresses that hit the service. | Set `DEVREADY_IP_SALT` (any 32+ random chars) on production. Then make it a *checked* precondition: `/api/health` should report the fallback rather than a feature flag. | `you` (1 env var) |
| **P-10** | **P2** | **The Figma OAuth path is inert in production.** `FIGMA_CLIENT_ID`, `FIGMA_CLIENT_SECRET`, `FIGMA_REDIRECT_URI` are unset, so `oauthConfigured` is false and the documented S256/PKCE flow (pass 1, S-13) has never run against Figma. | Vercel env list (3 keys, above). Consumer: `web/api/health.js:58` (`oauthConfigured = Boolean(FIGMA_CLIENT_ID && FIGMA_CLIENT_SECRET)`), `web/api/figma-auth.js` (503s with `oauthConfigured: false`), asserted as such by `web/tests/browser_e2e.py:234-241`, which stubs exactly that response. | Users are on the personal-access-token paste path, which is the path the docs treat as the fallback. Not a bug — an unmade decision that the UI already renders as a choice. | Register the OAuth app and set the three vars, **or** remove the OAuth affordance from the UI until it can be configured. | `you` (decide) |
| **P-11** | **P2** | **`?metrics=1` is protected only by an implicit platform check.** With no `HEALTH_SECRET`, `isAuthorizedForDetails()` returns `!process.env.VERCEL && NODE_ENV !== 'production'` — correct on Vercel today, and a silent disclosure on any other host. | `web/api/health.js:22-32`; `HEALTH_SECRET` absent from the production env list above. Contrast with `/api/keepalive`, which *refuses to run* in production without its secret (`web/api/keepalive.js:38-46`) — the stricter pattern already exists in the same codebase, applied to one route and not the other. | Self-hosting is documented (`docs/LAUNCH.md`, `web/README.md`), and on that path per-route counters, error counts and store internals go public. | Set `HEALTH_SECRET`, and copy the keepalive precedent: 503 for `?metrics=1` in production when no secret is configured. | `you` + 3 lines |
| **E-11** | **P1** | **No test anywhere asserts that a focus indicator exists.** The suites check declared CSS custom properties, target sizes, z-index, motion and contrast — never visibility of focus. | `grep -ci focus web/tests/regression.mjs tests/ui-safety.js` → the only hits are focus-*trap*/focus-management assertions in mount tests; **0** rules assert `:focus`/`:focus-visible` produces an affordance, and **0** assert `outline` is not removed bare. `tests/ui-safety.js` has a CSS-token guard (undefined variables fail), which is why A-22 shipped while the same file was being read: the guard checks that `var(--blue)` is declared, not that a focused input shows it. | This is the reason A-22 is four inputs rather than zero — six sibling inputs got rings because someone looked at each one individually. | One gate: strip comments, then every rule declaring `outline: none`/`outline: 0` must be matched by a `:focus`/`:focus-within`/`:focus-visible` rule for that selector or its container. | `code` |
| **E-12** | **P0** | **axe-core is a pinned dependency, installed by CI, and configured to run exactly one rule — against the wrong surface.** | `package.json:27` (`"axe-core": "^4.14.1"`); `tests/browser.py:3` ("Browser checks for the **plugin UI**"), `:43` → `axe.run(context, { runOnly: { type: 'rule', values: ['color-contrast'] } })`; CI runs it verbatim (`.github/workflows/ci.yml:159`), and `README.md:227` describes it as "Panel contrast regression checks". | Every rule except one is disabled — `aria-required-children` would have flagged A-23 (`role="tree"` with no `treeitem`) on the day it shipped — and the surface scanned is the plugin panel, not the hosted studio that A-20/A-21/A-22/A-24 live in. Six findings, one cause. | Replace `runOnly` with `tags: ['wcag2a','wcag2aa']` and add a second run against `web/dist` in the existing `browser_e2e.py` context. Expect red on the first run; that is the deliverable. | `code` |
| **E-13** | **P1** | **No test covers view-limit enforcement — only the sentence that advertises it.** | `grep -n maxViews tests/api-security.js` → **1** hit, a fixture with `maxViews: null` at `:444`. `web/tests/regression.mjs` has none. The browser suite asserts the modal *text*: `browser_e2e.py` §4 `assert "24h" in share_text and "30d" in share_text and "View limit" in share_text`. | S-14 is a security control whose only coverage is marketing copy: a test could not fail if burn-after-N stopped working, and did not fail when it was never atomic. | A concurrency test: create a 1-view link, fire N parallel GETs, assert exactly one payload. Same file, ~15 lines, no new dependency. | `code` **Closed:** three checks, three failure modes — memory burst, a payload read that never moves, and a counter outage that must fail open and mark `viewLimit: 'degraded'` (M-A/M-B/M-C). See §1b. |
| **E-14** | **P1** | **The sweep that produces the G-family is a paragraph, not a check.** `docs/PRODUCT.md` §1 instructs: *"Run it again after any change to `types.ts`"* — and the sentence has been carrying rows 31, 32 and now G-12 … G-15 by hand for three passes. | `docs/PRODUCT.md` §1 (prose) vs `grep -n "layoutSizing\|blendMode\|constraints" web/tests/regression.mjs tests/api-security.js tests/*.js` → **0** assertions relating declared fields to consumers. The parity doc names `layoutSizingHorizontal/Vertical` as a known gap (`docs/plugin-vs-web-codegen.md:11`) but nothing compares field coverage between the plugin's output and the web emitters. | The next field added to `types.ts` can be silently unreadable forever, which is the exact failure mode this repo has now paid for five times. | Turn the sweep into a test: parse `web/src/types.ts`, for each field assert (writers > 0 ⇒ readers > 0) or membership in an explicit exception list with a reason string. ~40 lines, and it re-audits itself on every CI run. | `code` |
| **E-15** | **P1** | **The Figma sandbox check reads one of the repo's two main-thread scripts, with a regex narrower than Figma's, and prints a green line about a plugin that cannot load.** | Old `sandboxCheck()` at `tests/run.js` (commit `f402e84`): `[['import(', /\bimport\s*\(/], ['eval(' …]]` tested against `CODE` — i.e. `devready-plugin/code.js` only; `web/figma-bridge-plugin/` was never read. Its line 14 ends `… which is why a token import` and line 15 opens `// dead-ends`, which matches SES `rejectImportExpressions` (`\bimport\s*(?:\(|//|/*)`, documented by its author in Agoric/agoric-sdk#43 and reproduced verbatim in a user's Figma console as *"possible import expression rejected around line 14"*). Measured on `git show f402e84:web/figma-bridge-plugin/code.js`: **0** matches for the shipped regex, **1** for the real one, at the line the console named. `web/README.md:371` instructs every handoff user to import that manifest. | The companion plugin is dead on arrival for anyone following the documented install path: `showUI` has already painted the panel — so the theme, `[Local fonts]` and `PageSyncing` lines look healthy — while the main thread never evaluated, meaning no selection, no export, and no symptom unless the user opens a console they were never told about. A green pipeline shipped it. | Apply Figma's rule, not a narrower one: `sandboxCheck()` derives `main` from every manifest in `PLUGIN_DIRS`, scans the **whole text** (a newline is whitespace, so per-line scanning hides the case) for the documented reject family, and names `file:line` plus the message Figma will show. Two controls keep the detector honest — 5 rejected forms must fire, 4 legal forms (including the emitted module lines this repo's generator depends on) must not. Probes M-A/M-B/M-C in §6.8. | `code` |
| **E-16** | **P1** | **No check validates CSS comment syntax in source that is minified for production.** The A-26/A-27 contrast annotations were written as JavaScript `//` comments inside CSS custom-property blocks. Vite's minifier removed the line break without treating `//` as a comment: the dark `--blue-hover` declaration and light `--blue-soft` declaration became part of invalid property names and disappeared from the served stylesheet. | The live hashed production asset `index-DFnEl67Q.css` contained `--on-comp-purple: #06131d;// 4.84:1 on --comp-purple #a259ff --blue-hover: #0b8ce9;` and the light block similarly joined `--blue-soft` to prose. A browser-style declaration scan measured **3 discarded declarations**. Triage of both plugin panel HTML files found **0** `//` lines in `<style>` blocks. | Source-level contrast checks still passed because they read tokens before CSS parsing/minification; source/build success did not mean those declarations shipped. Five dark-theme `var(--blue-hover)` uses and twenty light-theme `var(--blue-soft)` uses had no corresponding declarations. | Gate CSS files and embedded `<style>` contexts against `//` outside quoted strings, existing block comments and URL schemes; include positive/negative detector controls. Prove it by mutating the real stylesheet and requiring the CSS gate to fail. | `code` **Closed:** `tests/css-comments.js` scans `web/src/styles.css` and both plugin `<style>` contexts; control suite proves the defect is detected and legal CSS constructs are accepted. |

### Disposition on this branch

Which rows this work closed, and what now stops them reopening. A finding with no check behind it is a note, so the
last column is the evidence, not the effort.

| Row | Status | Guarded by |
|---|---|---|
| A-20, A-21, A-26, A-27 | **closed** | `tests/ui-safety.js` contrast sweep — 704 measured pairs, plus the fill-as-text, hard-coded-fill, syntax and rule-local/cascade rules |
| A-22, E-11 | **closed** | the same file's focus sweep (JSX-derived focusable set, ≥3:1 ring, non-vacuity guards) and §5c's live `:focus` assertion in Chromium |
| A-23, A-24, A-25 | **closed** | `web/tests/regression.mjs` on rendered HTML (mutations MA–MG each turned one red) and §5c's live announced-row/focusable-input checks |
| E-12 | **closed** | axe under `wcag2a` + `wcag2aa` in both `tests/browser.py` (panel) and `web/tests/browser_e2e.py` §5c (studio), with two liveness controls so a misconfigured scan cannot read as clean |
| S-14, E-13 | **closed** | `tests/api-security.js` group `api/views`: concurrent burst on a memory store, a burst against a payload read that never moves, and a counter outage that must fail open for the reader and report `viewLimit: 'degraded'` to the owner (mutations M-A/M-B/M-C) |
| E-15 | **closed** | `tests/run.js` group `figma sandbox`, two checks: the reject-family scan over **both** manifests' `main` scripts, and the detector's own positive/negative controls. Probes: M-A restores the incident comment → red naming `web/figma-bridge-plugin/code.js:21`; M-B adds `import (` inside a *string* in the main plugin → red at that line; M-C deletes one rejected form from the detector → the controls go red while the file scan stays green, which is exactly the split that makes the pair meaningful. |
| U-17 | **closed** | the shipped keyboard vocabulary now matches README: Enter/Space collapse in the tree (A-23), and the sibling-cycle line was corrected rather than implemented |
| E-16 | **closed** | `tests/css-comments.js` checks `web/src/styles.css` and both plugin HTML `<style>` contexts. It has controls for a rejected `//` comment and legal block comments, quoted strings and URL schemes; a mutation of the live stylesheet is separately required to turn the source scan red. |
| S-15 | **closed** | `/api/health` no longer claims MCP or Team Sync is live without probing them; `web/tests/regression.mjs` asserts both keys are absent. Restoring either constant-true field turns the health regression red. |
| U-16, G-12 … G-16, P-09 … P-11, E-14 | **open** | presence-name trust, generated-artefact parity, and the production env surface; §5 ranks them |
| P-01 | **not worked** | skipped at the reviewer's instruction |

---

## 2. Re-verified from pass 1 — these stayed closed

Checked against the current tree, not against the CHANGELOG:

- **A-01 / A-02** (keyboard hijack, stale closure) — `web/src/lib/keys.ts` exists and is the only path;
  `showTeamWorkspace` and `keyboardNav` are in the keydown deps (`App.tsx:606-607`); `data-canvas-focus-root` on the
  viewport (`InspectCanvas.tsx:844-845`). 5 real-Chromium checks in `browser_e2e.py` §5b, including the
  positive-control pair.
- **G-06 / G-07** (contrast `NaN`, WCAG thresholds) — `parseCssColor` delegation, `null` for non-finite ratios,
  alpha composited, `Contrast not measurable` finding, 24px/18.66px large-text, 24-vs-44 touch bands, and
  `stats.contrastUnmeasured` carried into the handoff artefact (`review.ts:73`, `:191`, rendered at `:286`).
- **S-06 / U-01** (privacy page vs code) — `PRIVACY.md:5-10` is a two-column plugin/studio table; the
  server-side counters, `ipHash` and audit entries are disclosed at `:76`, `:84`, `:86`. The "no server" claim
  is scoped to the plugin column, where it is true. (The *reversibility* wording is P-09's problem, not the
  document's.)
- **S-10 / S-12 / S-13** — session-only OAuth record, sanitiser/notice envelope on the MCP path, PKCE + 30 s
  code handling; all three have groups in `web/tests/regression.mjs` and mutation coverage.
- **Revoke path** — token required, hash-compared with the length-safe `safeEqual`
  (`handoff.js:194-196`), and a store that refuses the delete returns **502** rather than printing "revoked"
  (`handoff.js:196-205`).
- **Audit trail growth** — `appendAudit` caps at `MAX_AUDIT_EVENTS` (`handoff.js:28` `MAX_AUDIT_EVENTS = 25`, applied at `:51`); a 200-view link does
  not inflate its own record.
- **Headers** — `web/vercel.json` ships HSTS/preload, `nosniff`, `X-Frame-Options: DENY`,
  `Referrer-Policy: no-refer`, COOP, Permissions-Policy, and a CSP with `frame-ancestors 'none'`,
  `base-uri 'self'`, `form-action 'self'`, `object-src 'none'` and a bounded `connect-src`/`img-src`.
- **Service worker precache** — generated at build (`web/public/sw.js:10`, `/*__PRECACHE_MANIFEST__*/`), so the
  list cannot drift from `dist/assets`.
- **Production is current** — the promoted deployment is `dpl_8ec7ALjkJnjdWPbUP8WRkpyBA2qU` @ `071ace77` =
  `origin/main`; pass 1's stale-deployment note is closed.
- **Dependencies / engines** — no new dependency surface since #83; the pinned Node matrix still matches every
  transitive `engines` field.

---

## 3. Cleared — suspected, measured, not true

Listed because a sweep that reports only hits is not a sweep.

| Suspicion | What the measurement said |
|---|---|
| The workspace front door is mouse-only (would be a P0 after #86) | **False.** `.ws-card` has `tabIndex={0}` *and* an `onKeyDown` — `WorkspaceHome.tsx:326-330`. Only its list-view twin is missing them (A-25). |
| 50 `onClick` elements on non-interactive tags = 50 missing keyboard paths | **False, and the grep was the problem.** AST-classified: 12 are backdrop scrims (Esc is the documented dismissal), 14 are containment handlers whose body is `e => e.stopPropagation()` (`InspectCanvas.tsx:868`, `:2202`, `TransferModal.tsx:370`). 24 remain, of which A-24/A-25 are the ones that actually cost an action. |
| `.screen-row` (screen switching) is click-only | **False.** ⌘K lists screens — `CommandPalette.tsx:171` builds `screenItems`. |
| `--text-2` (the other secondary token) fails AA | **False.** 6.35:1 dark / 5.32:1 light on panel — passes AA, below AAA. Not a finding. |
| `.pg-editor-textarea` and `.quiet-search input` lose their focus ring | **Half false.** `.quiet-search:focus-within` with `box-shadow: 0 0 0 1px var(--blue)` (`:351`) genuinely exists — it is now the *negative control* for the focus sweep, so the check stays honest about rules that hide the outline but supply a container ring. `.pg-editor-textarea:focus` (`:9292`) does show focus, but with `inset 0 0 0 1px var(--blue)`: **2.72:1** on the light theme's own input background, i.e. an indicator that fails WCAG 2.4.11 while existing. My first pass at this scan missed them because the ring is on the *wrapper*. |
| 20 of the 30 env vars the API reads are undocumented | **False.** `web/README.md` documents all of them (`CRON_SECRET`, `FIGMA_*`, `SUPABASE_*`, `UPSTASH_*`, `KV_REST_API_*`, `DEVREADY_*`, `HEALTH_SECRET`). The *production values* are the gap (P-09 … P-11), not the docs. |
| `/api/health?metrics=1` is publicly readable on production | **False today** — `VERCEL` is set, so `allowDetails` is false and the payload says `metricsProtected: true` (`health.js:95`). The fragility of that guard is P-11. |
| Any `web/src/lib` module is dead code | **False** — every file in `web/src/lib` is imported by at least one source module. |
| `console.log` in shipped source | **0** occurrences in `web/src/**/*.ts(x)`. |
| The MCP/CORS wildcard is a live write hole | **Not a finding** — `isTrustedOrigin(origin, req, { patternHosts: false })` is the state-changing path (`runtime.js:126-139`), `isTrustedOrigin` at `runtime.js:139`, whose doc comment `:126-138` explains the split — leaving same-origin, the exact production host, or `DEVREADY_ALLOWED_ORIGINS` on writes. Documented in-code and tested (`tests/api-security.js` group 3). |
| `localStorage` keys are used without being registered | **False** — every literal key read/written in `web/src` appears in `localData.ts`'s inventory, including the `devready-studio-keyboard-nav-v1` I added in #86. |
| Docs counts drifted after #86 | **Checked and fixed in #86** — `docs/PRODUCT.md:27` reads 197 checks / 31 web suites, `docs/test-report.md` is regenerated by `npm test -- --report`, and the `--check` gate (pass 1, P-08) fails CI on drift. |

---

## 4. What this pass says about the audit process itself

Three structural observations, which matter more than any single row:

1. **The gate was pointed at the wrong half of the product.** `tests/browser.py` runs axe-core with
   `runOnly: { type: 'rule', values: ['color-contrast'] }` (line 43) against **the plugin panel**, and CI runs
   it as-is (`.github/workflows/ci.yml:159`). So the hosted studio — the half with accounts-less share links,
   the ⌘K palette and the layer tree — has never been scanned by a rule engine, and the one rule that *is*
   enabled was enabled for the other surface. A-20 … A-25 are not six oversights; they are E-12.
2. **Pass 1's strongest technique was never made permanent.** The `types.ts` who-writes/who-reads sweep found
   `wrap` (row 31), then four more fields (row 32), and `docs/PRODUCT.md` says *"Run it again after any change
   to `types.ts`"* — in prose. I ran it by hand and it produced G-12 … G-15 immediately. A procedure that lives
   in a paragraph is a procedure that dies (E-14).
3. **A shipped fix is not an applied fix.** S-08's HMAC branch, the Figma PKCE flow, and the metrics gate all
   exist in code and are all inert or fragile in the one environment that matters, because the deployment has
   three env vars and the code reads twenty-two (P-09 … P-11). Pass 1 audited the repository. The product is
   the repository *plus* `vercel env ls`.

---

## 5. Ranked by impact ÷ effort

| Order | Rows | Why here |
|---|---|---|
| 1 | **E-12 + E-11** | Widen axe to the `wcag2a`/`wcag2aa` tags and point it at the *studio* (the harness and the dependency already exist in CI), and add one CSS gate that fails on `outline: none` without a focus affordance. This is the step that turns A-20 … A-25 from "found again next year" into "cannot come back". Expect it to go red the first run — that is the point. |
| 2 | **A-20, A-21, A-22** | ~10 lines total, measured minimums above (α 0.49 / α 0.54, `--blue-text` `#096EB2`, one focus rule). Every screen, both themes, and it is the product's own credibility about contrast. |
| 3 | **A-23** | Five ARIA attributes on a row that already knows its depth and index. Without it the layer tree — the spine of the tool — is silent in a screen reader. |
| 4 | **P-09** | One environment variable closes a finding pass 1 already "fixed". |
| 5 | **S-14 + E-13** | The primitive (`kvCas`) is imported in a sibling route; the test that would have caught this is a concurrent burst against a 1-view link. |
| 6 | **A-24, A-25** | Two markup changes; both are "the action exists but you cannot press it". |
| 7 | **G-12, G-13** | The two fields that change what a developer *builds* from the artefact: blend maths and stretch behaviour. Medium diff, and the parity assertion (E-14) makes the rest of the family self-reporting. |
| 8 | **U-16, S-15, G-16** | One honest label, two honest measurements, one honest bound. Each is a sentence or a constant, and each is a claim currently unbacked. |
| 9 | **U-17, P-10, P-11, G-14, G-15, E-14** | Accuracy and hygiene: pick a side (implement it or stop promising it), schedule the noted tail, and make the sweep a check. |

Three of these (**P-09**, **P-10**, **P-11**, and the *decision* half of **U-17**) are `you` rather than `code`: one needs a Figma
OAuth app registration, the other needs someone to decide whether the tree should activate on Enter or whether
README should stop saying it does. The rest are code, with the diff sketched above and a measurement
attached to each claim.

---

## 6. Notes from the fix pass (E-11/E-12 + A-20 … A-27)

Written after the cluster was built, because the build disagreed with the audit in four places. A report that is
never implemented hides its own errors; these are the ones the implementation exposed.

**1. The audit measured the wrong background.** Rows A-20/A-21 were computed against `--bg-panel`, the surface
tokens are *usually* on. WCAG 1.4.3 is about the contrast a user actually sees, so the governing number is the
worst surface a token appears on: `--bg-hover #3e3e3e` in dark and `--bg-canvas #e5e5e5` in light. That turned a
3.35 into a 2.99 and moved `--blue` from "passes, barely" to a failure. It also raised the required alphas from
0.49/0.54 to **0.55/0.56**. The gate therefore compares **8 text tokens × 9 surfaces × 2 themes**, not against
one surface.

**2. Two families existed that the audit's model cannot represent** — A-26 (label-on-fill) and A-27 (text on a
same-hue wash / per-theme syntax colours). Both fail *within one rule*, where the background is the rule's own
`background` declaration rather than a theme surface. So the gate has two contrast checks, and the second is the
one that found 33 + 32 real failures: **a rule that paints its own background must make its token text readable
on that background**. The first version of that check was written against WCAG 1.4.11 (non-text contrast) and
reported 5 failures on buttons that were fine — a 3:1 rule for a *fill* is not a rule for the label inside it.
Wrong clause, not wrong direction; the fix was to check the label, which is what A-26/A-27 actually are.

**3. A check must assert what shipped code guarantees.** Three probes came back green for reasons that had
nothing to do with the code:

| Probe | Why it was vacuous | What replaced it |
|---|---|---|
| `aria-selected` must name a rendered row | `aria-level={1}` (a literal, not `depth+1`) left every row at depth 0, so the selected row *was* in the slice and a bad `id` could not be produced | the `aria-level` ladder assertion, and a `data-*`-only mutation so the probe cannot satisfy itself |
| `--text-3` must clear AA | renaming `--bg-surface` shrank the token set from 9 surfaces to 8 and the check kept passing | the gate's own surface-set size is asserted (`MIN_SURFACES`), and the two theme blocks are diffed against each other so a rename cannot halve coverage silently |
| every focusable rule that hides the outline must restore a ring | an element made focusable by `{...spread}` has no literal `tabIndex`, so it was never scanned | the scanner reads the class list off the JSX element (brace- and quote-aware), and reports `N focusable / 1 non-focusable` so a class that vanishes from the scan is visible |

**4. The gate's shape, and how it was proven.** `tests/ui-safety.js` now carries: per-theme/per-surface token
contrast; a *fill-as-text* structural rule (a token used in a `color:` position may not be used as a `background`
or a border colour — that is the A-21 class of defect, and it is why `--blue` cannot come back as text);
hard-coded `background` on an accent (A-26); a syntax sweep against `--bg-code`; and the focus sweep. Two vacuity
guards fail the run if zero pairs are compared or zero rules are scoped. Each family is mutation-proven with the
probe id recorded next to it: N1–N10 for the contrast and focus sweeps, N11–N12 for the living-doc prose gate,
N13–N14 for `scripts/check_python_names.py`, N15–N16 for the cascade walk below, and MA–MG for the ARIA work in
`web/tests/regression.mjs`. Restoring each file returned every suite to green.

**4b. The gate had the same blind spot as the audit, and Chromium found it.** The rule-local contrast check read
`color:` and `background:` *inside one rule*. The box-model spacing pill failed axe at 2.99:1 while that check was
green, because the pair is written the way pills are always written: the ink on the base selector
(`.fbm2-outer-pill { color: #ffffff }`) and the fill on the modifier (`.is-blue { background: var(--blue) }`). So
the check now resolves a rule's effective text colour along its compound chain (`.a.b:hover` → `.a.b` → `.a`,
nearest declaration wins, source order breaks ties), which took coverage from 620 to **704 measured pairs** and
produced three more genuine fixes — including `--on-accent`, tuned for the blue/green/red fills, reaching only
**3.32:1** on the light component-purple, and now themed as `--on-comp-purple`. Two false positives were corrected
rather than filtered out: an off-by-one that skipped the base rule so the check could not see the case it was
written for, and `content: ""` being read as text, which flagged a 2px `::after` underline whose colour is
supposed to match its label. The lesson generalises: **a check that models one rule at a time is a check that
models CSS badly**, because splitting a component's colour declarations across base and modifier rules is the
normal way CSS is written, not an edge case.

**5. Where E-12 actually landed — and the round it cost.** The plan was "widen axe and point it at the studio",
and the local pre-check said the panel was already clean: `devready-plugin/ui.html` under `wcag2a` + `wcag2aa` in
jsdom reported **0 violations / 0 incomplete / 24 passes**. That number was worthless, and CI disproved it in the
next run — red on `tests/browser.py`, a job that had been green for months. jsdom performs no layout, so axe finds
nothing *visible*: it listed `color-contrast` as a **pass**, which is only possible for a rule that never saw a
pixel. Every layout-dependent rule the widening enables (`label-content-name-mismatch`, `nested-interactive`,
`aria-hidden-focus`, `duplicate-id-active`) is silently skipped locally and fully evaluated in Chromium. "0
violations" from an engine that cannot see the page is not a measurement; it is the absence of one, and I reasoned
from it anyway.

Two permanent consequences, both in `.github/workflows/ci.yml`:

- **`tests/browser.py` is now tee'd and reported.** It was the only browser step whose output is unreadable from
  this sandbox (log bucket unreachable, annotations 404), so the sole evidence for a red pipeline was the step's
  *name* — from which I first inferred, wrongly, that the new §5c assertions had failed. They had not run: the
  panel step failed first, and GitHub skips everything after a failed step, so the suite I had just written stayed
  completely unknown. The reporter step now posts whichever logs exist, so one round in which both suites fail
  reports both.
- **The studio steps run under `if: ${{ !cancelled() && steps.playwright.outcome == 'success' }}`.** Both keep the
  default `continue-on-error: false`, so any failure still reddens the job and nothing is asserted less strongly
  than before — only the *reporting* order changed. The `steps.playwright.outcome` guard stops a missing browser
  from producing an error that looks like a studio defect.

The rule list in `tests/browser.py` was still widened, because the widening **immediately found a defect the
single-rule config could not see** — that is the finding, not the nuisance. It went red on
`scrollable-region-focusable` (WCAG 2.1.1, tagged `wcag2a`) against the generated-code `<pre>`: a region with
`max-height: 520px; overflow: auto` whose entire content is text, so everything below the fold was reachable only
by dragging a scrollbar. Fixed by making the region a named, focusable one
(`<pre tabindex="0" role="region" aria-label="Generated css code">`), which inherits the panel's global
`:focus-visible` ring so the new tab stop is visible; `tests/browser.py` now also asserts the half axe cannot —
that real arrow keys move the region, since a `tabindex` on something that swallows keys would satisfy the rule
and still hide the code. A scan whose header says "accessibility" while running one rule misdescribes its own
coverage: 24 axe rules are in those two tags and the file was running one.

And because the round also produced a self-inflicted `NameError` in the new §5c (`Path(__file__)` in a file that
imports `pathlib`), which no local check could see — `py_compile` validates syntax, and the sandbox has no
Chromium — CI now runs `scripts/check_python_names.py` first: a stdlib AST pass that fails when a Python test
file loads a name nothing in that file binds. Proven on the original bug (line 574) and on a renamed helper
(line 219). The studio run itself lives in **`web/tests/browser_e2e.py` §5c** — live `:focus` rings, the tree's
announced rows, the focusable file input, and axe over the built studio under the AA tags, with the `.a-sw`
chips and the generated preview `iframe` excluded for the same reason the panel run excludes them: they are the
specimen, not the chrome.
**6. Four red rounds, all of them the new gate's own bugs.** §5c reached CI and stayed red until commit 5, and not
once was the studio the problem. Recording the sequence, because each step is a general failure mode rather than a
one-off:

| Round | Symptom | Actual cause |
|---|---|---|
| 1 | `NameError: name 'Path' is not defined` | my edit script died on an unrelated assertion *before* its write; the file still compiled, because `py_compile` and `ast.parse` check syntax, never name binding → now `scripts/check_python_names.py` runs in CI before the suites |
| 2 | axe reported 5 violations, 4 inside design content | `axe.run(root, { exclude })` — exclusions belong on the **context**, not the options, and axe ignores the key without a word → `axe.run({ exclude }, …)`, the shape the panel run had used correctly all along |
| 3 | the injected unreadable probe was *not* reported | `color-contrast` was the wrong instrument for a liveness test: an appended button's colour pair depends on what the stylesheet resolves for it |
| 4 | `button-name` fired, the repaint still "wasn't reported" | axe serialises nodes with the **shortest unique selector it can build**, not with the class I added, so filtering targets on my own marker was testing my guess about selector generation → identity now comes from scope: `{ include: [['#e2e-paint-probe']] }` |

Round 3 is the one worth keeping in mind: I had written a control that could fail for a reason unrelated to the
thing it claimed to check, and it took the *diagnostic payload* — the button-name nodes, the computed colours, the
rect — to say so. A control asserts the harness; an assertion asserts the product. They need different evidence,
and the failure text has to make that difference visible without a fifth round. Final state: both liveness probes
pass, the studio chrome reports **0 violations** under `wcag2a` + `wcag2aa`, and `incomplete` is collected and
named in the message, because "axe saw the node but could not resolve its colours" is a different failure from
"axe never looked".

**7. What the widened runs bought, stated as numbers.** The plugin panel and the studio chrome are now both
scanned by a rule engine over the full A/AA tag set — 24 rules pass in the panel, and the studio returns zero
violations after three genuine fixes. Two of those fixes (white-on-accent pills at 2.99:1 and a scrollable code
region with no keyboard path) existed before this PR, were invisible to the previous single-rule configuration,
and would have stayed invisible through any number of green runs. That is the argument for E-12, and it arrived as
a red pipeline rather than as an opinion.

**8. E-15 — the bug that arrived from a user's screen, and what it says about the gate.** This one came in
backwards: not from a sweep but from a photograph of Figma Desktop on Windows, Dev Mode, showing
`2 × SyntaxError: possible import expression rejected around line 14` with the stack
`rejectImportExpressions → rejectDangerousSources → Object.rewrite → Array.reduce → applyTransforms → realmEvaluate`
inside Figma's minified sandbox bundle. The word doing the work is *possible*: Figma's scanner is a regular
expression over source text, not a parser, which is why it can be wrong about your code and still be fatal —
the SES author's own write-up (Agoric/agoric-sdk#43) ends with *"the culprit turned out to be a comment I'd
written that ended in the word import, and the `//` comment marker on the following line is what qualified it as
a match"*. Reproducing that reasoning against this repo: `devready-plugin/code.js` line 14 is
`const IS_DEV = figma.editorType === 'dev';` — no match anywhere near it, and its earliest such adjacency is
line 1463 — while `web/figma-bridge-plugin/code.js` has exactly **one** occurrence in the whole file, at
**line 14**. A line number that points into the file is the only way to tell them apart, and it pointed at the
companion plugin: the one `web/README.md:371` tells users to import.

Two numbers from that file are worth keeping. `devready-plugin/code.js` contains the trigger *word* 16 times and
is accepted by Figma — because every occurrence is `import {`, `import '…'`, `@import url(` or `import <noun>`,
none of which are in the reject set, and this repo is a code generator that cannot stop emitting module lines. So
the rule is narrow, and the old check was narrower still: it grepped for `import(` and only in the main plugin,
which is why the pipeline that shipped this was green. Note also the diagnostic shape: the UI iframe loads
*before* the main thread is evaluated, so `[Local fonts] using agent` and `afterJoinEnd PageSyncing` in the same
console are Figma's own startup lines — healthy, and completely unrelated to a dead plugin. Any future triage
should not read them as evidence.

Honest limits of this finding. There is no Figma Desktop in this sandbox, so the rejection itself cannot be
re-executed here; what can be shown is (a) the shipped file at `f402e84` contains the one sequence the console
described, at the line it named, (b) upstream documents that sequence as a false-positive trigger, and (c) the
repo's own gate was measured blind to it. The user's re-import after this fix is the confirmation, and
`npm test` now refuses to let a plugin main script ship with that sequence again.


**9. E-16 — the source looked fine to every check, and the production CSS still dropped declarations.** The 704-pair contrast sweep reads tokens from `web/src/styles.css`; it never asks a CSS parser which declarations survive. The source contained JavaScript-style comments at lines 31 and 91, so Vite's minified output glued the following declarations to comment prose. Fetching the exact content-hashed CSS asset served by Vercel showed the corruption in the deployed `:root,[data-theme=dark]` and `[data-theme=light]` blocks. A declaration scan measured **3 discarded chunks**: the dark/default `--blue-hover` declaration, the light-block comment chunk, and the light `--blue-soft` declaration. `--blue-hover` has **5** `var()` uses and `--blue-soft` has **20**. This was not inferred from source alone: the wrong asset was fetched at `https://devready-studio.vercel.app/assets/index-DFnEl67Q.css` and returned 200. Triage ran over every `<style>` block in `devready-plugin/ui.html` and `web/figma-bridge-plugin/ui.html`: **0 `//` lines** in CSS; the remaining file-wide matches are outside CSS contexts and are not invalid CSS comments.

The two annotations are now block comments. A new `tests/css-comments.js` gate checks the studio stylesheet and the two plugin panel `<style>` blocks; its controls reject a `//` mutation and accept block comments, quoted text and URL schemes. The proof is deliberately against the real file: temporarily restoring the invalid token makes the gate report the stylesheet line and the suite fail. The local production build now has a new CSS content hash; verify the emitted stylesheet contains both `--blue-hover: #0b8ce9` in the dark/default block and `--blue-soft: rgba(13,153,255,.12)` in the light block, with **0 invalid `//` chunks**. **Resolution verified after this note was written:** PR #87 merged as `70332aa32ffb522b9ac59cc4b88d17cad5427986`; main CI run `50272644347` succeeded; Vercel production deployment `dpl_8VQy19iGcQ7ja8ptS683NhcojAeC` is **READY / PROMOTED** on that SHA. The live content-hashed asset `https://devready-studio.vercel.app/assets/index-D7TDujVk.css` was fetched and contains both `--blue-hover: #0b8ce9` and light-theme `--blue-soft: rgba(13, 153, 255, .12)` as separate declarations.

**10. S-15 — route existence was mistaken for route health.** `/api/health` answered an anonymous caller with `features.liveMcpServer: true` and `features.teamSync: true` regardless of whether either handler was reachable. Those were not measured; a process-local liveness flag would also be misleading across separately deployed serverless functions. Removed the two fields rather than replace one constant with another. `features` now exposes only durable storage, derived from this request's `kvPing`, and Figma OAuth configuration, derived from the relevant environment variables (`web/api/health.js:74-78`).

The existing health regression asserts both fields are absent (`web/tests/regression.mjs:1097-1098`). Mutation probes reintroduced `liveMcpServer: true` and `teamSync: true` one at a time; each made the health regression fail with its respective assertion message. `/api/health` still reports `status: healthy`, storage latency and measured metrics in the existing observability check, so removing unsupported capability claims does not remove readiness or storage telemetry.
