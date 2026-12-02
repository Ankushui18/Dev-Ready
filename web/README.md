# DevReady Web Studio

A standalone, **open design-to-code inspection workspace on the web** — isolated in `web/` so the local desktop plugin (`devready-plugin/`) stays 100% untouched.

> **Disclaimer:** DevReady Studio is an independent open project and is not affiliated with, endorsed by, or sponsored by Figma, Inc.

## What You Get
- **Full-Screen Interactive Inspect Canvas**: Zoom, pan (`Space+Drag`), click any layer to inspect, **Hover-to-Measure redline distances** between any two layers, Auto Layout padding overlays, and wireframe outlines (`Shift+O`).
- **3 Canvas Modes**: `Inspect` · `HTML Preview` · `Diff Overlay` (difference blend mode to spot mismatches).
- **12 Codegen Targets**: React + TS + Tailwind, React + Tailwind, React + CSS, HTML + CSS, Vue 3, Svelte, Tailwind, CSS, React Native, SwiftUI, Jetpack Compose, Flutter — plus 1-click **Project ZIP** download.
- **Design Tokens + Variable Modes**: Export as CSS Variables, Tailwind v4 `@theme`, DTCG JSON, or SCSS.
- **WCAG 2.2 Accessibility Audit & SVG Asset Export**: Real contrast checks + 44×44 touch-target checks + click-to-jump on canvas.
- **Local Workspace (IndexedDB)**: Track screens (`Ready for Dev` / `In Progress` / `Shipped`) locally with zero login.

---

## Typography & Webfonts

A design's `fontName.family` is whatever the designer's machine called the face, and that string is
regularly not a family Google Fonts hosts — `Manrope SemiBold` is a static instance of `Manrope`,
`InterTight-Regular` is a PostScript name for `Inter Tight`, and a licensed family is on Google Fonts
never at all. Asking `fonts.googleapis.com/css2` for a face it does not publish does not raise an
error in the browser: it answers **without that face**, so the text drops to the system font and every
non-default typeface in the file looks like it "didn't load".

So `src/lib/googleFonts.ts` is the one place that turns a name into a request, and it resolves against
`src/data/googleFontsCatalog.ts` — the same `GF_DATA` table `devready-plugin/code.js` plans fonts
with, vendored by `npm run sync:fonts` at the repo root and pinned by a regression test:

- family names are canonicalised (suffix, PostScript and case variants), and both spellings stay in the CSS stack;
- weights are snapped to what that family actually publishes, off-ladder values (a variable-axis 750) included;
- italic cuts are requested only for families that ship an italic axis, and `Molle` — the one hosted family with no upright cut — is asked on the italic axis instead of failing;
- one licensed family in a file never takes the others down: unhosted families are left out of the URLs and reported by `missingFontFamilies()` (chip on the artboard, comment in the generated page, note in `HANDOFF.md` and the AI prompt);
- requests are chunked at 10 families, so nothing is silently truncated, and a face the studio's own sheet does not already carry at that weight is always fetched.

The canvas, the Live pane (`srcdoc`, which cannot see the app's `<head>`), the standalone preview and
every generated target go through the same functions. If you are tempted to build a `family → url`
helper anywhere else, use `buildGoogleFontsHrefs()` instead.

Both halves are pinned. `web/tests/regression.mjs` checks the plan, the stacks and the DOM injection
directly — including an exhaustive pass over all 1,950 catalog families at nine weights, upright and
italic, asserting every request is one Google can answer. Step 7 of `web/tests/browser_e2e.py` then
repeats the check in real Chromium against the *running* app, parsing the same catalog file the app
bundles, and fails the build if a request names a family Google does not host or a weight it drops.

---

## Colours in generated code

`FillSpec.color` is documented as a hex string, and both importers write hex — but a bundle can also
arrive as pasted JSON, an uploaded `.devready.json`, or a share link, and those say
`rgba(0, 0, 0, 0.5)` or `hsl(210deg 100% 50%)` as often as not. Generated code therefore parses the
colour once, in `web/src/lib/color.ts`, and re-emits it in the notation each target needs:

| Target | Emitted as |
| --- | --- |
| HTML/CSS, React, Vue, Svelte | the author's own hex, or `rgba(…)` when a layer opacity applies |
| Tailwind, React + Tailwind | `bg-[#rrggbb]/NN` — never a space, because a space ends the class and Tailwind then generates no rule at all |
| Compose, Flutter | `Color(0xAARRGGBB)`; a colour that cannot be read is left out rather than spliced into a numeric literal the compiler rejects |
| SwiftUI | `Color(red:, green:, blue:, opacity:)`, so alpha survives the channel form |
| React Native | a hex string, which is what `processColor` reads |

A layer's opacity multiplies with the colour's own alpha in every target, and the box-shadow emitted
for Tailwind carries the design's real offset, blur, spread and colour — the same values the CSS
targets write. `canonicalColor()` returns `null` rather than guessing: an unreadable string is passed
through where a browser would still understand it and dropped where a generated build would break.


---

## Zero-Cost ($0) Figma → Web Transfer Architecture

| Mode | How it works | Cost |
|---|---|---|
| **1-Click Encrypted Link** | Companion plugin (`web/figma-bridge-plugin/`) compresses + **AES-256-GCM encrypts** the frame locally, uploads ciphertext to Vercel `/api/handoff` (7-day TTL in Supabase/Postgres or Upstash Redis — both free at this scale, see *Deploy to Vercel* below), and opens `https://your-app.vercel.app/?s=<id>#k=<key>` directly. Server never sees the key (`#k=`). | **$0 / month** |
| **Offline Clipboard Bridge** | Click **Copy for Web** → opens Web Studio → press `Ctrl+V` / `Cmd+V`. Works with zero server and unlimited size. | **$0 forever** |
| **Durable store** | `/api/handoff`, team sync, MCP tokens and the rate limiter share one key→JSON store: Supabase/Postgres (`SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY`, schema in [`web/supabase/schema.sql`](supabase/schema.sql)) or Upstash Redis. Nothing works only with it — without one the store is per-instance memory and share links fall back to portable `#b=` URLs. In `npm run dev` only `/api/handoff` is served locally, so point `SUPABASE_URL` at your project from `web/.env.local` (git-ignored — it holds a secret) and the short-link path is testable without
   deploying. If the store host is unreachable the response says `degraded: true`, which is also how you
   can tell the file was read at all. | **$0 / month** |
| **Portable `.html` / `.devready.json`** | Export a self-contained interactive `.html` inspect file or `.devready.json` bundle to share on Slack/Drive. | **$0 forever** |

**What travels.** A share code (`DEVREADY1:…`) and a portable `#b=` link carry the inspectable screen —
layers, tokens, vectors, redlines and the generated code — and leave behind the two fields that exist
only for the sender: `history[].rootSnapshot`, a second full copy of the tree per snapshot that nothing
reads back, and `screenshotDataUrl`, a base64 PNG the bridge allows up to 2.2 MB, which gzip cannot
shrink twice (~3.9 million characters of code nobody can paste). `.devready.json` and the browser's own
store keep everything, and codes written before this rule still open with their PNG intact.

The bridge plugin applies the same rule to its own two transfers (`leanScreen()` in
`web/figma-bridge-plugin/ui.html`): **Copy for Web** and the portable `#b=` link drop
`screenshotDataUrl`, `rootSnapshot` and `assets`, so three artboards travel as ~14 kB of text instead of
~1.1 MB of it. A **long code is a broken code** — a clipboard write that big is what made a paste look like
it had done nothing. `?s=<id>#k=<key>` is the only short link and needs a durable store — Supabase or
Upstash (see below); past 8 kB of
hash the plugin prefers that short link over a long portable one and says so in its status line.

**Icons are indexed, not copied.** A 24×24 icon used 60 times used to put its SVG markup on the wire 60
times, so `packSvgTable` (`web/src/lib/transfer.ts`) writes each distinct SVG once into `svgTable` and
leaves an index on the layer; `expandSvgTable` puts the markup back before any validation, so every
renderer, sanitizer and code target still sees a plain `svg` on every node. It is only worth doing when
there is real repetition (an index costs ~12 bytes a node and breaks the adjacency gzip was exploiting for
free), so packing needs at least two users per icon and 3× the bytes it spends — a screen of one-off icons
is shipped untouched, byte for byte. On a 720-copy icon list the code is 18% shorter.

**Colours are normalised on the way in.** `validateBundle` converts Figma's `{ r, g, b, a }` channel
objects to `#RRGGBB` / `#RRGGBBAA` and validates `tokens[]` (a string name, a string value, one of the five
categories the consumers switch on), because every renderer, preview builder and code target reads colours
as strings: a bundle that skipped that step used to crash the inspector — one bad field unmounted the
workspace after a paste that had otherwise worked.

---

## Run Locally

```bash
cd web
npm install
npm run dev
```

Open `http://localhost:5173`. Both the Web Studio and local `/api/handoff` encrypted share links work out of the box.

## Deploy to Vercel ($0 Hobby Plan)

1. Import this GitHub repository in [Vercel](https://vercel.com/new).
2. Set **Root Directory** to **`web`**.
3. Click **Deploy** (Vite + `/api/handoff` serverless function auto-configure via `web/vercel.json`).
4. *(Optional — for persistent 7-day 1-click cloud links across devices)*: give `/api/handoff` a durable
   store, then every share link is short (`?s=<id>#k=<key>`, ~120 characters) instead of a self-contained
   portable `#b=` link that carries the whole screen in the URL. Two backends, one of them is enough; add
   the vars in Vercel → Project Settings → Environment Variables, then redeploy:

   | Backend | Env vars | Notes |
   | --- | --- | --- |
   | **Supabase / Postgres** | `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | Run [`web/supabase/schema.sql`](supabase/schema.sql) once (one table + one function). Rows are plain SQL: queryable, backuppable, expiring on your own schedule. Optional: `SUPABASE_KV_TABLE`, `SUPABASE_KV_RPC`. |
   | **Upstash Redis** | `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | Zero setup (also accepts Vercel's `KV_REST_API_URL` / `KV_REST_API_TOKEN`). Native TTL and `INCR`. |

   When both are set, Upstash wins (native TTL, cheaper `INCR`); `DEVREADY_STORE=supabase|upstash|memory`
   pins one explicitly. `GET /api/health` reports which store answered (`backend`, `ok`), and
   `/api/handoff` answers `durable: true` only when the row outlives the request — which is exactly what
   the app and the bridge plugin use to decide between a short link and a portable one. With neither
   configured the store is a per-instance in-memory map: links work until the next cold start, so the
   portable link is offered instead. The service-role key is server-only — it never reaches a browser, and
   RLS is enabled with no policies, so the anon key reads nothing.

## Companion Figma Bridge Plugin

Without touching `devready-plugin/`:
1. In Figma Desktop: **Plugins → Development → Import plugin from manifest…**
2. Select `web/figma-bridge-plugin/manifest.json`.
3. Paste your deployed Vercel URL (or `http://localhost:5173`), select any frame, and click **Open in DevReady Studio ↗**.
