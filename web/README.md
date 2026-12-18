# DevReady Web Studio

A standalone, **open design-to-code inspection workspace on the web** — isolated in `web/` so the local desktop plugin (`devready-plugin/`) stays 100% untouched.

> **Disclaimer:** DevReady Studio is an independent open project and is not affiliated with, endorsed by, or sponsored by Figma, Inc.

## What You Get
- **Full-Screen Interactive Inspect Canvas**: Zoom, pan (`Space+Drag`), click any layer to inspect, **Hover-to-Measure redline distances** between any two layers, Auto Layout padding overlays, and wireframe outlines (`Shift+O`).
- **3 Canvas Modes**: `Inspect` · `HTML Preview` · `Diff Overlay` (difference blend mode to spot mismatches).
- **13 Codegen Targets**: Next.js (App Router), React + TS + Tailwind, React + Tailwind, React + CSS, HTML + CSS, Vue 3, Svelte, Tailwind, CSS, React Native, SwiftUI, Jetpack Compose, Flutter — plus 1-click **Project ZIP** download. Next output lands at `app/<route>/page.tsx` inside the project ZIP, and carries no `"use client"`: nothing generated is interactive.
- **Conversion Check**: a score for the subtree you are about to copy, read from the layer data codegen consumes, shown above the target picker and shipped inside the AI prompt / MCP pack / `HANDOFF.md` so the agent is told which values not to guess at. Every row names its own deduction; `web/src/lib/preflight.ts` is pure and takes the same inputs the generator does.
- **Design Tokens + Variable Modes**: Export as CSS Variables, Tailwind v4 `@theme`, DTCG JSON, or SCSS.
- **WCAG 2.2 Accessibility Audit & SVG Asset Export**: Real contrast checks + 44×44 touch-target checks + click-to-jump on canvas.
- **Local Workspace (IndexedDB)**: Track screens (`Ready for Dev` / `In Progress` / `Shipped`) locally with zero login.
- **Shared Team Workspace**: one short link per project that several people can keep editing — revision-checked saves, a live "who is here" count, and no account for anyone.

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
| **Offline Clipboard Bridge** | Click **Copy for Web** → opens Web Studio, which reads the code off the clipboard and opens that design (no keystroke in Chrome; `Ctrl+V` / `Cmd+V` is the fallback wherever the browser asks first). Works with zero server and unlimited size. | **$0 forever** |
| **Durable store** | `/api/handoff`, team sync, MCP tokens and the rate limiter share one key→JSON store: Supabase/Postgres (`SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY`, schema in [`web/supabase/schema.sql`](supabase/schema.sql)) or Upstash Redis. Nothing works only with it — without one the store is per-instance memory and share links fall back to portable `#b=` URLs. In `npm run dev` only `/api/handoff` is served locally, so point `SUPABASE_URL` at your project from `web/.env.local` (git-ignored — it holds a secret) and the short-link path is testable without deploying. If the store host is unreachable the response says `degraded: true`, which is also how you can tell the file was read at all. | **$0 / month** |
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

## Shared Team Workspace (several people, one file)

A workspace link is `/api/project`: one row per project, one short URL, no accounts. It answers the
question an encrypted handoff link cannot — *can my teammate keep working in here, not just look?*

```
https://<host>/?p=<11-char id>#k=<edit token>
```

The id is the read capability: **anyone holding it can inspect the workspace** (layers, tokens, redlines,
annotations, generated code) with no login. The fragment is the write capability: a save is accepted only
with the matching edit token, and `#k=` never reaches the server, an access log, or a `Referer` header. Open
the link without it and the app is read-only; open it with it and you are editing.

How concurrent edits stay honest (`web/api/project.js`):

- **One revision per row, checked on write.** A save carries the `rev` it was based on. The store applies it
  with a single statement (`devready_cas` in `web/supabase/schema.sql`) so at most one of two simultaneous
  writers can match; the loser gets `409 {rev, localRev, atomic}` and the UI offers *Load their version* or
  *Keep mine and save*. A rejected write is never silently retried.
- **Structure only travels.** The client projects each screen before sending (`buildProjectScreen` in
  `web/src/lib/sharedProject.ts`) and the server re-applies the same rule rather than trusting it:
  `screenshot*`, `previewHtml`, `history[].rootSnapshot`, `assets[].dataUrl` are dropped, oversized SVG is
  truncated, `source` becomes `shared-project`. Measured on the demo dashboard: a 2-screen workspace stored
  **1,040 bytes** from a 400 kB payload. Two browsers therefore keep their own previews and their own change
  log — sharing those is a conversation that never converges.
- **Presence is separate from the document.** The 5-minute viewer window lives on its own key
  (`POST {action:'ping'}`), so "who is here" never bumps the revision and never schedules a rebase.
- **It degrades honestly.** With no durable store configured, the row lives in one instance and `409` says
  `atomic: false` — the panel then tells you to save one person at a time instead of pretending the check is
  airtight. Fine-grained simultaneous editing of *one screen* is deliberately not attempted: that needs an
  OT/CRDT engine, and the row would leave the free tier behind. Per-screen granularity, last-write-wins
  inside a screen, and a visible conflict are what a 3 MB row and a $0 plan can actually hold.

Server-side caps, all enforced and all in `__limits` for the test suite: 24 screens, 20,000 nodes, depth 60,
200 kB per SVG, 3 MB per workspace (over that → `413`, above the screen cap → truncated, never refused
mid-paste). Rows expire 90 days after the last write; each save refreshes the TTL.

The same three env vars as handoff links (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`) are the whole setup —
plus `CRON_SECRET`, because `web/vercel.json` also schedules `GET /api/keepalive` daily. On a free Supabase
plan a project pauses when nothing touches it, and Postgres cannot schedule its own cleanup, so that one
route pings the store *and* deletes rows whose `expires_at` has passed. Vercel Hobby allows one invocation a
day and sends `Authorization: Bearer $CRON_SECRET`; `/api/keepalive` requires that header whenever the
variable exists, so the URL is not a public "please sweep my database" endpoint. It used to stay **open** when the
variable was missing, which was justified by local development and left any deployment that forgot the secret
exposing a route that reads the store and deletes rows. Now a missing `CRON_SECRET` on `VERCEL_ENV=production`
answers **503 `cron_secret_unset`**, and dev plus self-hosting without cron stay open.

---

## Coming Back: Reload, Restore, and ⌘V

Reloading is the moment a local-first app either remembers you or loses you, so the first frame is decided by
one pure function — `web/src/lib/boot.ts`'s `decideBoot()` — and pinned by tests at two levels.

- **A first run shows the sample design.** Nothing is stored yet, so there is nothing to wait for and no loader
  in front of it.
- **A reload lands where you left off.** Your view and the screen you were in are mirrored synchronously into
  `localStorage` (`devready-studio-boot-hint-v1` plus `devready-studio-saved-ids-v1`), because the screens
  themselves live in IndexedDB, which only answers asynchronously. Until it answers, a veil covers the app
  ("Opening your workspace…") — without it the built-in sample paints first and looks, for about a second, like
  your project was gone. The veil also covers a workspace join (`?s=`), which is the same wait with a network
  attached.
- **The sample deck is a first run, not a row in your workspace.** `screens` starts as the built-in deck so a
  cold visit has something to look at, and the store read that follows is folded *into* it. So the deck is
  dropped (`withoutSampleDeck`, in `web/src/lib/handoff.ts`) the moment the workspace holds anything of your
  own — on the restore and on the paste path — and `pickActiveScreen` refuses to *open* a sample screen while
  real work exists, including when the mirror still names one. A dashboard with your files on it has no sample
  section, because there is nothing left to put in it.
- **A handoff fetches its own payload.** `?from=figma` can only mean "a design is on the clipboard": the plugin
  has no channel into an open tab. So the tab reads the clipboard once and imports it
  (`adoptClipboardHandoff`), and `decideHandoffLanding` compares last-opened against last-imported per screen
  instead of chaining them — a design copied a minute ago opens, a screen opened since a re-sync keeps its
  place. A read the browser refuses is silent and falls back to the waiting card and its pill.

- **Nothing you paste is thrown away.** The store's answer is *folded* into live state (`mergeHydration`), never
  dropped on top of it: a screen you pasted while the read was in flight stays on screen, and a stored copy only
  replaces it if it is strictly newer. A read that fails leaves local work exactly as it was.
- **⌘V accepts every shape the decoder can read** — a `DEVREADY1:` bundle, JSON, an array, or a DevReady share
  link — through the single `isPasteable()` gate that the handler and the failure note share. When it cannot read
  what you pasted you get a message saying why and what to use instead, never silence. An ordinary copied URL
  stays silent on purpose, because nagging on every copy is its own bug.

Two commands check this. The unit pins (CI-enforced) cover the decisions, the merge rules, the paste gate and
that the call sites still use them:

```bash
npm --prefix web test          # suite 18: "Reload lands where you left off…"
```

The mount-level check boots the real `App` in jsdom and asks what the *first paint* actually contains — the one
thing a unit test cannot answer, and the exact shape of every bug reported about this flow. Each scenario owns a
jsdom window and can paste, click a card, and `reload()`; a reload re-imports `App.js` under a fresh query string
because `App` memoises its first-paint decision at module scope, so mounting the same instance twice would report
the previous scenario's answer rather than proving anything. `jsdom` is a declared devDependency of `web/`, and both
scripts **fail** instead of skipping when it cannot be loaded: a gate step that reports success because it did not
run is not a gate.

```bash
npm --prefix web ci              # jsdom comes with everything else; no --no-save dance
npm --prefix web run check:reload
npm --prefix web run check:share
```

These two need **Node ≥ 22.22.2**, because jsdom 31.3.0 declares `engines.node` of
`^22.22.2 || ^24.15.0 || >=26.0.0`. On 22.13.0 the require does not report a version problem — it throws
`Cannot read properties of undefined (reading 'bind')`, which is why CI pinned to that version looked like a missing
install for a round. `tests/api-security.js` checks every Node version pinned in `.github/workflows/ci.yml` against
the locked engines of the packages these scripts load, so the workflow cannot drift under them again.

The same contract is enforced where it is cheapest to see: every CI job installs with `--engine-strict`, so an
incompatible runtime fails the install step with npm's own message instead of surfacing later as a `TypeError`
inside `require()`. The check that keeps it that way walks `.github/workflows/ci.yml` job by job, maps each one
to the lockfile(s) it installs, and requires every `engines.node` declaration in that tree to be satisfied by
the Node version the job pins — the general form of the bug, not a list of packages someone remembered.

---

## Run Locally

```bash
cd web
npm install
npm run dev
npm run lint      # ESLint over src/ (0 errors; the warnings are hook-dependency advisories)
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

   The same two Supabase variables also turn on the shared team workspace (`/api/project`) — one table, the
   same TTL discipline, and one extra function (`devready_cas`) so a second writer cannot clobber the first.
   `CRON_SECRET` is the third var worth setting: it guards the daily `/api/keepalive` route that pings the
   database (a free-tier Supabase project pauses when idle) and sweeps expired rows.

   Two more decide who may talk to the API, and neither has a usable default:

   | Var | What it does | If you leave it unset |
   | --- | --- | --- |
   | `DEVREADY_ALLOWED_ORIGINS` | comma-separated origins allowed to make **writes** (`POST`/`DELETE`) cross-origin | only the production host and same-origin calls can write; a preview deployment that posts to the production API is refused with 403 |
   | `DEVREADY_IP_SALT` | turns the stored viewer digest into an HMAC | the digest is a plain SHA-256 of the address, and an IPv4 space is enumerable — see [PRIVACY.md](../PRIVACY.md) |

   Those two vars are the whole trust story, and the order of the checks in `isTrustedOrigin` is what makes the
   unset case survivable. The **first** checks are the cheap ones: an `Origin` whose host equals the request's own
   host is trusted, and so is the production host itself. That is why leaving `DEVREADY_ALLOWED_ORIGINS` unset does
   **not** break the deployed app — the studio posts to its own origin, and `npm run dev` on `localhost:5173` matches
   its own host. What the unset case gives up is everything *third-party*: only same-origin and production-host
   writes get through. Only after those checks does the function consult `patternHosts`, and if the var is unset it
   returns `false` before reaching the convenience patterns for `localhost`, `*.e2b.app` or `*.vercel.app` — so a
   page on `devready-studio-whatever.vercel.app` can never authorise a write against *someone else's* deployment by
   name-matching a pattern that anybody can register. Add the exact host to `DEVREADY_ALLOWED_ORIGINS` when it is
   yours and it genuinely needs to write.

   **Before this faces real traffic, rotate the two credentials that were created programmatically.** A
   project made through the API keeps whatever `db_pass` was passed at creation, and the service-role key
   that was copied into Vercel has been visible in tool output. Neither rotation is available from the
   connector, so it is two dashboard clicks each: Supabase → Project Settings → Database → *Reset database
   password* (nothing in this app connects over 5432, so the new value only needs to live in your password
   manager), then Project Settings → API Keys → *Rotate* the secret key, update `SUPABASE_SERVICE_ROLE_KEY`
   in Vercel, and redeploy. Until that redeploy lands, the old key is what the running functions use —
   rotation and the env-var update have to happen in the same sitting.

4. **Do not "tidy" `*.amazonaws.com` out of the Content-Security-Policy** in `vercel.json`. It looks dead:
   `grep -r amazonaws web/src` returns nothing, so it reads like a wildcard somebody forgot to narrow. But the host
   never appears in source because **Figma returns it at runtime** — `GET /v1/images/:key` answers with S3 URLs
   (`figma-alpha-api.s3.us-west-2.amazonaws.com`), which the studio loads and re-encodes to build PNG/WebP assets.
   Removing it from `img-src`/`connect-src` breaks photo export, and nothing fails except a blank canvas. A grep
   can only find hosts that were typed in, so it cannot prove a policy entry is unused; `tests/api-security.js`
   pins both directives instead.

## Environment Variables

Every variable the serverless API reads, and what happens when it is missing. The point of writing them all down is
that a deployment can be *half-configured* in ways that look like working: with no `SUPABASE_URL` the store silently
becomes a per-instance memory map, so share links survive a reload until the container recycles, and nothing reports
that. `tests/api-security.js` fails if this list and the code drift apart.

| Var | Used by | If unset |
| --- | --- | --- |
| `SUPABASE_URL` | the durable store | no Postgres backend; falls through to Upstash, then memory |
| `SUPABASE_PROJECT_URL` | same | accepted as an alias of `SUPABASE_URL` (checked second) |
| `SUPABASE_SERVICE_ROLE_KEY` | the durable store | no Postgres backend — the key is required alongside the URL |
| `SUPABASE_KEY`, `SUPABASE_ANON_KEY` | same | aliases, tried in that order after the service-role key. An anon key **cannot** write the table; the store answers with a backend error, not a silent no-op |
| `SUPABASE_KV_TABLE` | the durable store | defaults to `devready_kv`, the table in [`supabase/schema.sql`](supabase/schema.sql) |
| `SUPABASE_KV_RPC` | rate limiting | defaults to `devready_incr`. The other two RPC names are derived from this prefix (`_cas`, `_rev`), so a renamed schema needs one var, not three |
| `SUPABASE_CAS_RPC`, `SUPABASE_REV_RPC` | compare-and-set writes, rev reads | derived from the prefix above; override individually only if the functions are named differently |
| `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` | the durable store | no Redis backend. **When both are configured Upstash wins over Supabase** — native TTL, cheaper `INCR` |
| `DEVREADY_STORE` | backend choice | auto-detect. `upstash`, `supabase` or `memory` pins one — what the suite and any migration use |
| `DEVREADY_STORE_TIMEOUT_MS` | store calls | defaults to 6000 ms (Supabase) / 4500 ms (Upstash). Clamped to 100–30000, so a typo like `5` cannot turn every read into a fake outage |
| `CRON_SECRET` | `/api/keepalive` | on `VERCEL_ENV=production` the route answers **503 `cron_secret_unset`** rather than running unauthenticated; elsewhere it stays open for local dev |
| `HEALTH_SECRET` | `/api/health` | details (`runtime`, metrics) are withheld on Vercel; header-only, never a query parameter |
| `DEVREADY_ALLOWED_ORIGINS` | write trust | third-party `POST`/`DELETE` refused with 403. Same-origin and the production host keep working without it — see the order of checks below |
| `DEVREADY_IP_SALT` | viewer digests | falls back to a plain SHA-256 of the address; an IPv4 space is enumerable, see [PRIVACY.md](../PRIVACY.md) |
| `DEVREADY_URL` | `npm --prefix web run smoke` | the deployment the smoke script targets; defaults to the production host. Pass it as `argv[2]` instead when you can |
| `DEVREADY_ALLOW_SKIP=1` | the two mount-level checks | lets `check:reload` / `check:share` exit 0 when `jsdom` is genuinely absent. Without it they **fail**, because a gate step that skips and reports success is how 13 checks went unnoticed for a round |
| `DEVREADY_SILENT_LOGS=1` | logging | suppresses structured log emission. Set by the test suite; not something to ship with |
| `FIGMA_CLIENT_ID` + `FIGMA_CLIENT_SECRET` | `/api/figma-auth` | the route reports `unconfigured` and the panel offers a personal access token instead |
| `FIGMA_REDIRECT_URI` | `/api/figma-auth` | defaults to `<request origin>/api/figma-auth?action=callback`; must match one registered with Figma exactly |
| `DEVREADY_FIGMA_TIMEOUT_MS` | the three Figma calls | defaults to 8000 ms; a stall is then reported as `figma_request_timeout` instead of hanging the function |

Provided by the platform and never set by you: `NODE_ENV`, `VERCEL`, `VERCEL_ENV`, `VERCEL_REGION`,
`VERCEL_DEPLOYMENT_ID`, `VERCEL_GIT_COMMIT_SHA`. `VERCEL_ENV` is the one the code *reads* for a decision — it is what
makes the keepalive route refuse without a secret.



`applyCommonHeaders` in `web/api/_lib/runtime.js` has three CORS modes, and two of them look like mistakes until you
know what is calling.

| Mode | Sends | Used by | Why |
| --- | --- | --- | --- |
| `strict` (default) | the request's `Origin` only if `isTrustedOrigin` accepts it | every route that a browser page calls | no wildcard, no echo of anything unlisted |
| `plugin` | trusted origins **plus the literal `null`** | `/api/handoff` | the bridge plugin's `ui.html` runs inside Figma's sandboxed iframe, whose `Origin` header *is* the string `null` |
| `public` | `*` | the MCP endpoint | MCP clients are local processes; their origin is arbitrary or absent |

**`null` is a read-only convenience, not a trust signal.** Any sandboxed iframe on any site sends `Origin: null`, so
echoing it cannot mean "this is Figma" — the isolation that makes it unguessable also makes it unidentifiable. What
contains it is the write gate: `isTrustedOrigin('null')` is `false`, so a `null`-origin `POST`/`DELETE` is refused,
and **no route in `web/api` sets `Access-Control-Allow-Credentials`**, so a echoed `null` (or `*`) can never ride a
user's cookies. Removing the `null` echo would break the plugin's share upload; the invariant that matters is that
it buys read access and nothing else, and `tests/api-security.js` pins both halves of that sentence.

**The Figma login uses PKCE (S256).** `/api/figma-auth?action=login` mints a 64-character verifier, sends
`code_challenge` = `BASE64URL(SHA256(verifier))` with `code_challenge_method=S256`, and keeps the verifier in an
`HttpOnly` cookie scoped to `/api/figma-auth` — never in a URL, never in a log. The callback posts it as
`code_verifier` and clears both cookies, so a spent verifier cannot be replayed. Figma's own codes expire after
**30 seconds**, which is why the exchange happens inline in the callback rather than being queued. PKCE is
"optional but highly recommended" in Figma's spec, so a login that started before this deploy — no verifier cookie —
still completes, and that fallback is logged as `oauth_exchange_pkce_absent` rather than passed off as silence. The
gap it closes: the state value travels in the redirect URL, so anyone who could read a leaked redirect or a log line
could previously redeem the code themselves.



Without touching `devready-plugin/`:
1. In Figma Desktop: **Plugins → Development → Import plugin from manifest…**
2. Select `web/figma-bridge-plugin/manifest.json`.
3. Paste your deployed Vercel URL (or `http://localhost:5173`), select any frame, and click **Open in DevReady Studio ↗**.

If the panel opens and looks themed but the button does nothing, the plugin's main thread never evaluated: open
**Plugins → Development → Open console**. A `SyntaxError: possible import expression rejected` line means Figma's
sandbox scanner tripped on source *text* — it reads a plugin without parsing it, so that word beside a
parenthesis or a `//` bricks the whole plugin even inside a comment, and the UI iframe loads regardless, which is
why it looks alive. The `figma sandbox` checks in `npm test` scan every manifest's `main` script for those
sequences; if you are on a local copy older than this fix, `git pull` and re-import the manifest.
