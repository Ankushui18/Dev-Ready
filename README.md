<p align="center"><img src="docs/brand/cover-1920x1080.png" alt="DevReady Inspect — design handoff, spec inspector, design tokens and design-to-code workspace" width="100%"></p>

<h1 align="center">DevReady</h1>

<p align="center"><b>Independent design-to-code inspection and handoff workspace.</b><br>
Source-available web studio &amp; local plugin for inspecting layout specs, generating real code in 13 targets, exporting W3C design tokens, running accessibility checks, and tracking changes — for designs your team has marked <i>Ready for dev</i>.</p>

<p align="center">
  <a href=".github/workflows/ci.yml"><img src="https://github.com/Ankushui18/Dev-Ready/actions/workflows/ci.yml/badge.svg" alt="Tests"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-blue" alt="PolyForm Noncommercial 1.0.0"></a>
  <img src="https://img.shields.io/badge/DevReady-Web%20Studio%20%2B%20Plugin-0d99ff" alt="DevReady Web Studio + Plugin">
  <img src="https://img.shields.io/badge/tests-200%20passing-brightgreen" alt="200 checks passing">
</p>

<p align="center"><a href="https://devready-studio.vercel.app/">Web Studio</a> · <a href="https://ankushui18.github.io/Dev-Ready/">Project website</a> · <a href="docs/LICENSING.md">Licensing, in plain English</a></p>

> **Trademark Notice:** DevReady is an independent project and is not affiliated with, endorsed by, or sponsored by Figma, Inc. All product names and trademarks belong to their respective owners.

---

## Start here

DevReady is a **Figma plugin**, not a website. Pick the path that matches you:

| I want to… | Go to |
|---|---|
| **Try it** on a design (2 minutes) | [Install](#install-2-minutes) |
| **Understand what it does** before installing | [What you get](#what-you-get) · [How the gate works](#how-the-gate-works) |
| **Use it as a developer** in Dev Mode | [Developer workflow](#developer-workflow-in-dev-mode) |
| **Understand or change the code** | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — map of `code.js` and `ui.html` |
| **Run the tests / contribute** | [CONTRIBUTING.md](CONTRIBUTING.md) · [Quality](#quality) |
| **See what's missing** (honest list) | [Known limits](#known-limits) |
| **Read the audits** (found, fixed, cleared) | [docs/AUDIT-PASS2.md](docs/AUDIT-PASS2.md) — second pass · [docs/PRODUCT.md](docs/PRODUCT.md) §4 — first pass |
| **Check whether you may use it at work** | [License](#license) · [docs/LICENSING.md](docs/LICENSING.md) |
| **Publish it to Figma Community** | [docs/LAUNCH.md](docs/LAUNCH.md) |
| **Fix the repo if files were uploaded to the wrong place** | [docs/GITHUB_SETUP.md](docs/GITHUB_SETUP.md) |
| **Help people find this repo on Google** | [docs/SEO.md](docs/SEO.md) |

> **Status: v2.0.0, local development plugin.** It is not on Figma Community yet, so you install it from GitHub (below). Everything the plugin does runs inside Figma — no account, no server, no tracking. (The separate Web Studio is also server-free until you choose to share: [PRIVACY.md](PRIVACY.md) lists the four endpoints and what each one sends.)

---

## What is this, in one paragraph

**DevReady** is an independent design-to-code inspection and handoff workspace — available both as a standalone web/desktop PWA (**DevReady Studio**) and as a local development plugin (**DevReady Inspect**). Designers mark a frame *Ready for dev*, and developers can inspect measurements, typography, tokens, assets, WCAG checks, and 12-target code with before → after change tracking. Turn the gate off in one click to use it as a plain spec inspector and code generator.

**Who it is for:** designers handing work to engineers, engineers who need clean specs, design tokens, and code generation, and teams who want a clear "this design is ready" signal instead of a Slack message. See [License](#license) for usage terms.

---

## Core capabilities

| Capability | DevReady Studio (Web / PWA) | DevReady Inspect (Local Plugin) |
|---|---|---|
| Inspect sizes, spacing, type, fills, assets | ✅ | ✅ |
| Code generation (13 targets in the web studio, 12 in the plugin; incl. Next.js, React+TS, Vue, Svelte, SwiftUI, Compose, Flutter) | ✅ | ✅ |
| "Ready for dev" handoff gate & checklists | ✅ | ✅ |
| Change tracking with before → after diffs | ✅ | ✅ |
| WCAG 2.2 contrast & touch-target checks | ✅ | ✅ |
| W3C Design Tokens (DTCG / CSS / Tailwind / SwiftUI / Android / Compose) | ✅ | ✅ |
| Hover-to-measure redlines, Live Code Preview, Live MCP, Offline PWA | ✅ | — (web studio only) |

---

## What you get

| | |
|---|---|
| **Inspect** | Box model, layout and Auto Layout, typography, fills/strokes/effects, variables with **every mode**, component properties and overrides, dev resources, interactions. |
| **Code (13 targets)** | **Next.js (App Router)**, **React + TypeScript**, React + TypeScript + Tailwind, React + Tailwind, React + CSS, HTML + CSS, single-file HTML, Vue, Svelte, React Native, SwiftUI, Jetpack Compose, Flutter. Semantic tags, BEM classes, design tokens, real components for repeated instances — with **typed props** and ambient asset declarations in the TypeScript targets — and a project ZIP with `fonts/` + `assets/`. |
| **Fixed or fluid code** | The Code panel's sizing switch. **Fixed** reproduces the artboard's px boxes; **Responsive** emits intrinsic CSS — `width: 100%` with the design width kept as `max-width`, rows that wrap, `min-height` instead of `height`, `clamp()` type and a unitless `line-height`, with **no `@media` blocks to maintain**. Free-form frames whose children overlap in two dimensions keep their geometry, and the generated stylesheet says so. Honoured by the project ZIP, `HANDOFF.md`, the AI prompt and the MCP context. |
| **Fonts that load** | Every family name Figma reports is resolved against Google Fonts' own catalog — the same 1,950-family table the plugin plans with — before a request is built: `Manrope SemiBold` at 850 becomes `family=Manrope:wght@800` with a CSS stack that matches the face being fetched, in the canvas, the live preview, the exported page and the AI prompt. A weight outside a family's published set is snapped to one inside it, because the endpoint answers such a request by simply leaving that face out. Licensed faces nobody can fetch are named out loud instead of falling back in silence. |
| **Preview & compare** | Renders the generated HTML next to, or on top of, the Figma design. Difference blend mode makes mismatches visible. |
| **Change tracking** | Lists layers that changed since handoff — size/position, style, text, name, added and removed — with **before → after** values. |
| **Accessibility** | Heuristic contrast, touch-target, label and text-size checks on up to 400 non-hidden layers. Unmeasurable contrast and assumed backgrounds are flagged; this is not a full WCAG audit. |
| **Handoff preflight** | Optional, read-only summary of accessibility findings, unavailable fonts and scan limits before marking a frame ready. |
| **Conversion check** | In the Code tab, above the language picker: a score out of 100 for the subtree you are about to copy, from the facts the generator actually reads — stacks held by coordinates, text that never arrived, icons that cannot inline, the 600-node budget. The score is 100 minus the penalties printed beside the rows, so it can be argued with. The *Handoff preflight* above answers "is this design correct"; this answers "will the code need a human". |
| **The same check, for your AI** | `Copy for AI`, the MCP JSON, `HANDOFF.md` in the project ZIP and `get_design_context` all carry it, phrased for an agent: not "add Auto Layout in Figma" (it cannot) but "these x/y values are one artboard wide — build the stack with flex and the reported gaps". A model handed a layer tree reads it as intent; this is the part of the file that says where not to. |
| **Design tokens** | Export this layer or the whole file as CSS variables, SCSS, JSON (design-tokens format) or a Tailwind v4 `@theme`, with every variable mode. |
| **Annotations** | Figma-native annotations with categories and pinned properties, plus a canvas-note fallback that works on every plan. |
| **Assets & export** | Icons and images found automatically. PNG/JPG/SVG/PDF at 0.5–4x, or everything as one ZIP. |
| **Free-plan friendly** | Where Figma's native *Ready for dev* status isn't available (free plans, Dev Mode), DevReady uses its own flag and always labels which one it used. |

<p align="center">
  <img src="docs/screenshots/inspect.png" width="30%" alt="Inspect panel with status, overrides, dev resources and changes">
  <img src="docs/screenshots/layer-properties.png" width="30%" alt="Box model diagram with design token chips">
  <img src="docs/screenshots/code-react.png" width="30%" alt="Generated React + Tailwind component">
</p>
<p align="center"><sub>Inspect · Box model & tokens · Generated React + Tailwind</sub></p>

<p align="center">
  <img src="docs/screenshots/preview-compare.png" width="30%" alt="Live HTML preview compared with the Figma design">
  <img src="docs/screenshots/changes.png" width="30%" alt="Changes since ready with before/after values">
  <img src="docs/screenshots/inspect-dark.png" width="30%" alt="Inspect panel in dark mode">
</p>
<p align="center"><sub>Preview vs design · Changes since handoff · Dark mode</sub></p>

---

## Install (2 minutes)

**You need:** the Figma **desktop app** (plugins can't be imported into the browser version) and the plugin files on disk.

1. **Get the files.** Download `devready-plugin.zip` from [GitHub Releases](https://github.com/Ankushui18/Dev-Ready/releases/latest) and unzip it, or clone the repository with `git clone https://github.com/Ankushui18/Dev-Ready.git`.
2. **Import the plugin.** In Figma: **Plugins → Development → Import plugin from manifest…** → choose `devready-plugin/manifest.json` (the one *inside* the `devready-plugin/` folder).
3. **Run it.** Open any file → **Plugins → Development → DevReady Inspect**.

Where to find it afterwards:

- **Design mode:** **Plugins → Development → DevReady Inspect**.
- **Dev Mode** (press <kbd>Shift</kbd>+<kbd>D</kbd>): **Inspect → Plugins → DevReady Inspect**, or in **Inspect → Code** pick a language named **"DevReady · React + Tailwind"**, and so on.
- **Figma for VS Code:** the DevReady codegen languages appear in the code panel.

**No Figma file handy?** Open `devready-plugin/ui.html` in any browser. The panel runs on sample data — the fastest way to see the UI (and to work on it).

**First run shows a lock.** That is the gate working. Select a frame → optionally **Run preflight** → **Mark as ready for dev** (or **Inspect anyway** if you just want to look around). Preflight does not change the status or block handoff.

---

## How the gate works

The plugin walks up from the selected layer and unlocks at the first ancestor that has a status:

1. **Figma status** — native `READY_FOR_DEV` or `COMPLETED`, set with Figma's own *Mark ready for dev*.
2. **DevReady flag** — shared plugin data, used where native status can't be set (free/Starter plan, or Dev Mode, where plugins are read-only).

The panel always tells you **which source** the status came from, and the flag never overwrites a native status. Families of behaviour:

- **Gate off** (⚙ Settings, or *Inspect anyway*) → it behaves like a plain inspector and code generator.
- **Mark as reviewed** → saves a fresh change-tracking snapshot.
- **Start tracking** → for designs handed off before you installed the plugin.
- **Handoff preflight** → optionally check the locked frame before marking it ready. It reports heuristic accessibility findings, unmeasured or assumed contrast, fonts unavailable in Figma and scan limits. The accessibility scan stops after 400 layers; font/layer scanning stops after 1,501. Results are not a WCAG certification and can become stale after edits.

Menus and layer rows also support keyboard navigation: use <kbd>Tab</kbd> to reach a control, <kbd>Enter</kbd> or <kbd>Space</kbd> to activate it, arrow keys to navigate menus and <kbd>Esc</kbd> to close them.

---

## Developer workflow in Dev Mode

1. Press <kbd>Shift</kbd>+<kbd>D</kbd> to enter Dev Mode.
2. **Inspect → Plugins → DevReady Inspect** — the full inspector inside Figma's own panel (drag the panel edge to widen it).
3. **Inspect → Code** — choose **DevReady · React + Tailwind** (or any other target). Code appears in Figma's native Code section, no plugin window.
4. Copy, or download a **project ZIP** with the code files, `assets/` and any uploaded `fonts/`.

Tip: **Code → Preview → Overlay → Difference** is the fastest way to see whether the generated HTML actually matches the design.

---

## Privacy, in one line

**The plugin code makes no network requests at all.** Fonts are classified using a catalog of **1,950 Google Fonts bundled in the plugin**, so a private or brand font name is never sent anywhere. The only traffic is the *preview iframe* loading public Google Fonts so text renders in the design's typeface — and you can switch that off in **⋯ → Load Google Fonts in preview**.

Details, and everything the plugin stores in your Figma file: **[PRIVACY.md](PRIVACY.md)**. Automated tests check these claims on every commit.

---

## Repository map

```
Dev-Ready/
├── README.md                  ← you are here: what it is, install, map
├── devready-plugin/           ← ONLY what Figma loads. Import manifest.json from here.
│   ├── manifest.json          editor types, capabilities, 10 codegen languages
│   ├── code.js                plugin sandbox: gate, spec extraction, code generation
│   ├── ui.html                the panel (also opens in a browser on sample data)
│   ├── README.md              full feature documentation & behaviour details
│   └── check-sandbox.js       checks code.js against Figma's SES restrictions
├── docs/
│   ├── ARCHITECTURE.md        how the code is organised, message protocol, where to change things
│   ├── FAQ.md                 free plan, Dev Mode, fonts, exports, common confusions
│   ├── LAUNCH.md              Figma Community checklist + manual test matrix
│   ├── GITHUB_SETUP.md        repo settings, upload mistakes, releases
│   ├── NAMING.md              name options and what to rename if you pick one
│   ├── SEO.md                 why the repo was hard to find + discoverability checklist
│   ├── LICENSING.md           PolyForm Noncommercial, in plain English
│   ├── index.html             GitHub Pages landing page (with sitemap.xml, robots.txt)
│   ├── test-report.md         latest test results
│   ├── screenshots/           images used above
│   └── brand/                 icon, cover, social preview
├── tests/                     fixtures × 12 targets, privacy, change tracking, browser sandbox
├── scripts/                   layout check, lint, ZIP builder, GitHub SEO settings
├── .github/workflows/ci.yml   what runs on every push and tag
├── CHANGELOG.md               what changed in each version
├── CONTRIBUTING.md            how to build, test and add a fixture
├── PRIVACY.md · SECURITY.md · LICENSE · NOTICE (PolyForm Noncommercial 1.0.0)
├── docs/index.html            GitHub Pages landing page (SEO)
```

**Rule of thumb:** `devready-plugin/` holds only the four files Figma loads plus its own README. Everything else lives at the root. `npm run check:layout` enforces this, because a mis-placed upload is the most common way this repo breaks.

---

## Quality

Repository tooling requires Node **20.19+ in the 20.x line, 22.13+ in the 22.x line, or 24+** (Node 24+ recommended). Node 18, 21 and 23 do not satisfy ESLint 10's engine requirements. Installing the plugin in Figma itself does not require Node.

```bash
npm ci
npm run verify        # layout + Figma sandbox check + ESLint + tests (what CI runs)
npm test              # 200 checks: 9 fixtures × 12 targets, privacy, messages, tracking,
                      # tsc, golden output, a real bundle of the generated React project,
                      # the serverless API's guards, and the consent gate on deleting local work
npm --prefix web run lint   # ESLint over web/src — the studio had no linter before this
npm test -- --update-golden   # accept a deliberate change to generated output
npm run lint          # ESLint, including the script inside ui.html

# A suite that never finishes must not look like a suite that passed. Each group runs under a stall guard
# (`DEVREADY_TEST_TIMEOUT_MS`, default 120s); with `DEVREADY_HANG_TEST=1` a store stub never settles, which is
# how `tests/api-security.js` proves the runner exits non-zero instead of quietly exiting 0.
# For the separate browser suite, install Python Playwright and Chromium first:
python -m pip install -r tests/requirements-browser.txt
python -m playwright install chromium
npm run test:browser  # contrast, keyboard/preflight and preview isolation
```

Every push runs [CI](.github/workflows/ci.yml):

- Generated code parses: JSX/CSS with **esbuild**; HTML, Swift, Kotlin, Dart and Vue/Svelte templates with structural checks.
- **TypeScript output is compiled by `tsc` in strict mode**, so the generated props types and asset declarations actually type-check.
- **The generated React project is bundled with esbuild**, so every import it emits (`./Component.css`, `./assets/icon.svg`) has to resolve — a parse-only check would miss that.
- **Golden files** pin the output of four fixture × target pairs, so any drift shows up as a one-line diff (`Dashboard.tsx:20  - <h2>Weekly insightZ</h2>  + …`).
- **The published counts can't drift:** a check compares the README badge and `docs/test-report.md` against the number of checks the suite actually ran.
- **Hostile layer names** can't inject markup or break string literals, and design text can't reach `{{ }}`, `{ }` or `$` interpolation.
- **Every UI → plugin message** is validated against a schema (15 attack cases), and crafted component mappings can't inject code.
- **Privacy:** no network APIs in `code.js`, private font names never appear in a Google URL, and only Google Fonts are allowed by the manifest.
- **Change tracking** stays under Figma's 100 kB plugin-data limit, before → after values are correct, and mocked codegen requests refresh warnings after edits.
- **Keyboard and preflight checks** exercise menu and row interaction, focus, scan limits and the read-only handoff flow in mocks and a browser.
- **Panel contrast regression checks** run axe on representative light/dark fallback and simulated Figma themes, plus explicit placeholder measurements. Intentional design-colour samples and generated-preview iframes are excluded; automated checks do not establish full accessibility compliance.
- **The preview iframe is sandboxed** — a hostile document can't run scripts, reach other hosts or touch the panel (checked in a real browser).
- **The web studio's browser suite** drives the built bundle in Chromium and checks its font pipeline against the same catalog the app bundles: every `css2` URL the running app sends names a family Google hosts at a weight it publishes, the artboard styles text with the design's own family rather than the UA default, and the live pane's `srcdoc` fetches the stylesheet its CSS depends on. A request Google would answer only *partially* fails this test — that is how a font silently stops loading.
- **Repository layout** is correct, so a mis-placed upload fails the build.

Latest results: [docs/test-report.md](docs/test-report.md).

---

## Known limits

Honest list — these are APIs Figma doesn't give plugins, not things we haven't tried.

- **This is not Dev Mode.** Hover-to-measure on canvas, version comparison, change notifications and VS Code's built-in Figma integration are Figma features; plugins can't reproduce them.
- **Code** stops after a layer budget: 600 in the panel, 1,500 for project downloads, 150 in Dev Mode's Code section (Figma gives codegen a 3-second budget). The output says when it truncated; pick a smaller frame for the full tree.
- **Change tracking** shows before → after for position, size, fills, strokes, radius, effects, layout/padding, font and text (first 80 characters). Gradients stops and individual effect parameters are flagged by category only. It covers the first 2,500 layers of a frame.
- **Fonts** are resolved against the bundled Google Fonts catalog, which is a snapshot: a family added to Google Fonts after it was cut is reported as unavailable (and self-hosted faces always are), and the request asks for the nearest weight the family publishes rather than the exact variable-axis value a design may carry. Matching names is text heuristics, not a guarantee — a file that spells a family in a way the catalog does not recognise keeps its own name in the stack and is listed on the artboard as "not on Google Fonts". The catalog is vendored from the plugin (`npm run sync:fonts`, parity pinned by a regression test) and is 39 KB minified / 13.5 KB gzipped; measured against the build before this fix, the whole feature costs the studio's initial chunk **+46.9 kB raw / +17.2 kB gzip** (539.4 → 586.3 kB, 159.6 → 176.8 kB gzipped, as Vite reports it).
- **Responsive code mode** is intrinsic sizing, not breakpoints: it never emits a `@media` block, and a free-form frame whose layers overlap in two dimensions keeps its absolute px geometry (stated in the output, not hidden). The fluid output is verified by compiling it (esbuild for JSX, `@vue/compiler-sfc`, `svelte/compiler`, the Tailwind v4 CLI for every arbitrary utility) — **not** by pixel-testing a 390 px viewport in a real browser.
- **SwiftUI, Compose, Flutter and React Native output** is checked for structure and safe escaping, but not compiled in CI. JSX and CSS are parsed by esbuild. Native text with Figma Auto line-height uses the platform font engine's metrics; SVG baseline measurements are applied only to web CSS, where they have a direct meaning.
- **Native annotations and native *Ready for dev*** depend on your Figma plan and seat; DevReady falls back to canvas notes and its own flag, and the UI says which one is in use.
- **Partially tested on a real Figma file** (20 Oct 2026, Design mode, dark theme): the panel, the gate and its status source, inspect data, variables, assets, and full-tree HTML + CSS on a 214-layer frame all worked. **The latest preflight, keyboard and contrast changes have not been tested in real Figma or with a screen reader.** Dev Mode (Inspect → Plugins, the Code section), Figma for VS Code and the light theme also remain untested. [docs/LAUNCH.md](docs/LAUNCH.md#3-environment-test-matrix) has the row-by-row result and screenshots.

---

## The name

`Dev-Ready` describes the gate, but new visitors often read it as "a repo that is ready for dev" rather than a Figma plugin. **DevReady Inspect** is what the plugin is actually called in Figma. If you want a clearer project name, [docs/NAMING.md](docs/NAMING.md) lists options with the trade-offs and a rename checklist.

---

## License

[PolyForm Noncommercial 1.0.0](LICENSE) — **free for non-commercial use**: personal
projects, study, research, hobby work, charities, schools and public institutions.
**Commercial use is not permitted** — no use inside a for-profit business, client work,
or bundling the plugin into a commercial product. The plugin is *source-available*, not
OSI open source. [docs/LICENSING.md](docs/LICENSING.md) has plain-English examples, and
[NOTICE](NOTICE) carries the required copyright notice.

This replaces MIT on 4 November 2026. The published v1.5.0 release and source copies
distributed under MIT before that date retain their original grant. Issues and ideas:
[CONTRIBUTING.md](CONTRIBUTING.md).
