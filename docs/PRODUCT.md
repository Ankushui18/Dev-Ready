# From tool to product

What "full-fledged" means here, what is actually in the way, and the order to do it in. Every line below was
checked against the repository and the live services on **2 December 2026** — the status column says who has to
act: `code` (this repo), `you` (one command on your account), or `decide` (a decision only you can make).

This file does not repeat [NAMING.md](NAMING.md), [SEO.md](SEO.md), [LAUNCH.md](LAUNCH.md) or
[LICENSING.md](LICENSING.md). Where today's evidence contradicts one of them, that file was updated and points
back here.

## 1. Where it stands, with receipts

| Claim | Evidence (2 Dec 2026) | Status |
|---|---|---|
| The name is not settled | `DevReady` ×27, `DevReady Studio` ×16, `DevReady Inspect`, `DevReady Web`, `DevReady-Web`, package `dev-ready` — counted across README, `web/index.html`, `package.json`, `main.tsx`, `App.tsx` | the same product answers to five names |
| **"DevReady" is taken in the channel that matters** | <https://www.figma.com/community/plugin/1541437635991713393/devready> — a live Figma Community plugin named **DevReady** (by frameverse + Maitreyi Sharma, 148 users, v13). Different function, same marketplace, same name, and the `/devready` slug is gone | blocks `docs/NAMING.md` option A |
| **"Handoff Kit" is taken too** | <https://handoffkit.com> — a shipping product ("HandoffKit — seamless AI session continuity") in an adjacent developer/AI category | `docs/NAMING.md` option B is out |
| **Frameproof is clean** | Figma Community search `frameproof`: **Plugins (0) · Widgets (0) · Creators (0)**, one unrelated file. npm `frameproof` → 404 (free); `devready`, `redline`, `pixelproof`, `handoff-kit` → 200 (taken) | a real option |
| The GitHub repo is invisible to search | `gh api repos/Ankushui18/Dev-Ready` → `description: null`, `topics: []`, `homepage: devready-studio.vercel.app`, 1 star, 1 fork. `scripts/setup-github-meta.sh` exists but was never run — and it **cannot** be run from here: metadata writes return `403 Resource not accessible by integration` | `you` |
| The "Project website" link is a 404 | `README.md:15`, `docs/LAUNCH.md:48`, `docs/SEO.md:13`, `docs/index.html:12`, `docs/sitemap.xml` all point at `https://ankushui18.github.io/Dev-Ready/`; `gh api repos/…/pages` → `404 Not Found`, `has_pages: false` | `you` (one command) or delete the links |
| Social/OG setup | `web/index.html` has title, description, canonical, OG, Twitter, manifest, icons ✓. `web/public/og-card.png` is **766 kB** (used as the OG image *and* the PWA screenshot); `docs/index.html` uses a different 1280×640 card | `code` |
| App-domain indexability | `/robots.txt` serves `Allow: / · Disallow: /api/ · Disallow: /s/` but no `Sitemap:` line; `https://devready-studio.vercel.app/sitemap.xml` → **not found**; no structured data (JSON-LD) anywhere | `code` — fixed today |
| The plugin is not publishable yet | `devready-plugin/manifest.json` → `"id": "devready-inspect-local"` (a local placeholder); `docs/LAUNCH.md` §3 still has rows 2, 5, 6, 7, 12, 13, 15, 16 not run — **including all of Dev Mode**, the surface most developers will use | `you` (Figma desktop app, needs a human) |
| The privacy docs describe half the product | `PRIVACY.md:3` "DevReady is a local Figma plugin. It has no server…", `README.md:38` "no account, no server, no tracking" — while `web/api/` ships `handoff`, `project`, `sync`, `mcp`, `figma-auth`, `health`, `keepalive` on Vercel with a Supabase store | `code` — fixed today |
| Money | `LICENSE` = PolyForm Noncommercial 1.0.0 ("**Commercial use is not permitted**", `docs/LICENSING.md`). Meanwhile the app's own demo data contains a *"Simple, Transparent Pricing — Team Workspace $12/mo"* screen | `decide` |

The engineering itself is in good shape: 199 repository checks, 32 web regression suites, and — since this audit — ESLint over `web/src` plus a CodeQL job, a jsdom mount check,
CI across three Node versions, and a `$0` hosting story (Hobby Vercel + free Supabase + a daily cron). Product
work is **not** blocked on code quality. It is blocked on a name, a domain, a licence stance, and a listing.

## 2. The name — decide this first, it gates everything else

Rules, in priority order:

1. **It has to be free in the Figma Community.** That is the only distribution channel that matters at the
   start, and [NAMING.md](NAMING.md) is right that the name is not freely renameable after approval.
2. No third-party trademark in the name or the marketing copy. Already enforced: `web/tests/regression.mjs`
   fails the build on phrases like `free figma` / `figma dev mode`.
3. Searchable: `DevReady` fails this worst of all, because it reads as an adjective *and* an existing plugin
   owns it.
4. Say something the product actually does. "Ready" describes the gate; the gate is optional and is not what
   people come back for. The thing they come back for is **checking a design before it becomes code**.

Shortlist with what today's check found:

| Candidate | Figma Community | npm | Note |
|---|---|---|---|
| **Frameproof** | 0 plugins | free | "proof" is the pre-press check before print; a design proof before code. Works for inspect, codegen, tokens, and the gate (the mark that says it is proofed). Invented enough to own, common enough to spell. |
| **Readymark** | not yet checked | free | Keeps the gate story; the `.co` is a Pokémon card shop and `ReadMark` is an RSS app, so search stays muddy |
| **Specsheet** | not yet checked | free | Reads like an export format, as NAMING.md says |
| **Devproof** | not yet checked | free | Closest alternative if Frameproof's domain is taken |
| DevReady Studio | **taken** | npm `devready` taken | Keep only as the fallback: ship under it, eat the confusion, rename after there is usage |

Recommendation: **Frameproof** as the single brand — `Frameproof` (the product), *Frameproof for Figma* (the
plugin), *Frameproof Studio* (the web app) — and rename the repo to `frameproof`. Before committing, do the two
checks a repo can't do from a sandbox: whether `frameproof.com` / `.app` / `.dev` resolve to anything, and a
UKIPO/EUIPO knock about (this is a hobby-to-product path, so a full clearance search can wait until there is a
business behind it).

What a rename costs, measured rather than guessed: **184 files** contain the string `DevReady`. The mechanical
half is in NAMING.md's checklist. Two things must **not** be renamed, because tests and saved user data depend
on them: the shared plugin data namespace `NS = 'devready'`, and every `localStorage` key
(`devready-studio-*`, `devready-shared-project-*`) — renaming those silently deletes people's work. Display
strings change; identifiers do not.

## 3. Positioning — one sentence, three claims, three refusals

> **Frameproof is how a design gets checked before it becomes code: inspect it, measure it, generate the
> component, and prove nothing changed after handoff — free, no account, works offline.**

The three things only this product does together:

1. **The gate plus change tracking.** Not "see the specs" but "see the specs *of the version we agreed on*, and
   see what moved since". No competitor frames handoff as an event with a diff.
2. **Real code, 13 targets, no seat fee.** Next.js, React + TS, Tailwind, Vue, Svelte, RN, SwiftUI, Compose, Flutter —
   output that compiles, which is exactly what the regression suite now measures (generated code compiled and
   diffed byte-for-byte).
3. **Architecture as a feature.** Zero-knowledge share links, an 11-character workspace id with a revision
   compare-and-set, `400 kB → 1,040 bytes` of projection, `$0` on free tiers, installable offline PWA. Nobody
   else can say "self-host this for nothing" while keeping encrypted links.

Refuse to claim: "AI design generator" (not the product), "open source" (PolyForm NC is *source-available* —
`docs/LICENSING.md` says so explicitly, and a Community listing that calls it open source is a TOS problem), and
anything that leans on Figma's brand.

**The wedge worth pushing hardest is the MCP server.** "Point Claude/Cursor at your designs" is what a lot of
developers are searching for in 2026, it is already built here, and no competitor pairs it with a free
inspector. It deserves its own page and its own launch post.

## 3b. Decided on 2 Dec 2026, and what each decision touches

The owner's answers, recorded so the next person does not re-litigate them:

- **Name: to be chosen in this file, not left open.** `docs/NAMING.md` recommended Frameproof and the owner
  asked for a good name rather than a menu, so **Frameproof** is the working decision — the checks behind it are
  in NAMING.md, and it is reversible only until the Figma Community listing goes out.
- **Free, non-commercial, source not public yet, ads later.** PolyForm Noncommercial restricts *licensees*, not
  the author: putting ads on **our own** hosted instance is allowed today and needs no relicense. What the
  answer changes is the *distribution* model — see the private-repo consequence below.
- **The repo goes private in a few days.** That is compatible with the hosted app, and incompatible with three
  things already in the repo: the Figma listing copy in `docs/LAUNCH.md` ("Source available:
  github.com/Ankushui18/Dev-Ready"), the CI/license badges and `sameAs` in `web/index.html`'s JSON-LD, and every
  "install it from this repository" instruction. When the repo flips, those become broken links in the one place
  reviewers look. Either keep the repo public until after the Community listing is approved, or make the
  listing a closed-source freeware listing (Figma allows that; the licence text then moves to an in-app screen).
- **Domain: customise on Vercel ($0), not a purchase.** `list_projects` shows the production aliases today are
  `devready-studio.vercel.app`, `devready-studio-syal.vercel.app`, `devready-studio-git-main-syal.vercel.app`,
  and the project id is `prj_QJGorirZ6rVHe9dj4muUA4fw69SL`. Renaming the Vercel project renames the
  `*.vercel.app` subdomain, so the old URL stops answering: it has to happen in the same change as the repo's
  origin updates, never before.

Two findings from the same check, both cheap to fix and both bigger than they look:

1. **`ssoProtection: { "deploymentType": "all_except_custom_domains" }`.** Vercel Authentication is on for every
   `*.vercel.app` URL and waived only for custom domains. Some crawlers are exempted by Vercel and some are not,
   which is exactly the kind of half-open door that makes a site look fine in a browser and empty in Search
   Console. Confirm before spending any SEO effort: check the URL in Search Console's URL Inspection, or fetch
   `/` with a client that does not run JS. If it is blocked, the fix is a project setting
   (Settings → Deployment Protection → Vercel Authentication → *Protected* → off for production), not code.
2. **The long share link is a configuration problem, not a formatting one.** `SUPABASE_URL` and
   `SUPABASE_SERVICE_ROLE_KEY` exist on the project (production, preview and development), but production
   reports `backend: "memory"` because `main` does not have the Supabase code yet — that is PR #44. Until it
   merges and redeploys, `/api/handoff` cannot store anything, so every share falls back to the self-contained
   `#b=` URL that carries the whole design. Today's commit caps it and warns about it; the actual
   "~120 character link" arrives with that merge.

### The rename, executed as one change

Sequence, because each step breaks something if it goes first:

1. Repo: display strings and every origin reference — `devready-plugin/manifest.json` (`name`, the 12
   `codegenLanguages[].label`s), `web/index.html` (title, description, OG, canonical, JSON-LD,
   `apple-mobile-web-app-title`), `web/public/manifest.webmanifest`, `web/public/sitemap.xml`, `web/public/robots.txt`,
   `api/_lib/runtime.js` (the host allowlist at line ~124 and the CORS origin at ~968), `api/mcp.js` and
   `api/figma-auth.js` (the `devready-studio.vercel.app` fallbacks), `web/src/lib/pluginZip.ts` copy,
   `web/figma-bridge-plugin` (the Studio origin it posts to), `README.md`, `web/README.md`, `docs/*`.
   **Not renamed:** `NS = 'devready'` in plugin data, every `localStorage`/IndexedDB key, `devready_kv`, and the
   SQL function names — those are data identifiers and changing them deletes users' saved work.
2. `npm --prefix web test` and the root suite: several assertions quote the old name and will point at exactly
   the files that were missed.
3. Vercel: rename the project, then redeploy production from the branch that has step 1.
4. Only then the Figma Community listing, which is where the name becomes permanent.

## 3c. The nearest competitor, read from their own pages — Locofy (3 Dec 2026)

**The decision this section exists to support: do not become Locofy. Become the half of the handoff they
don't do, and say the pricing sentence they cannot say.** Locofy is a *conversion* business: it spends model
tokens to produce code, so it must meter, seat and monetise that spend. We spend nothing per design — the
codegen is a deterministic function of the layer tree — so "free, unlimited, nothing uploaded" is not a
charity tier for us, it is the structural consequence of having no model in the loop. Every marketing line
worth having comes out of that asymmetry, and every feature worth *refusing* comes in through the door that
would close it.

### What they are, from where they say it

| | Locofy | Source |
| --- | --- | --- |
| Inputs | Figma **and Penpot**, a design link, a CLI, a VS Code extension, and MCP inside Cursor / Claude Code / Copilot / Windsurf | [pricing](https://www.locofy.ai/pricing), [review](https://toolquestor.com/tool/locofyai) |
| Web outputs | React, Next.js, Vue, Angular, Gatsby, HTML/CSS | [review](https://agent-finder.co/reviews/locofy) |
| Native outputs | React Native, Flutter, SwiftUI, Jetpack Compose | same |
| How | "Large Design Models" + Auto-Tagging of interactive layers, then a Builder IDE (Auto-Components → props), then export | [locofy.ai/pricing](https://www.locofy.ai/pricing) |
| Metering | **LDMtokens**: Free = all Hobby features for 7 days with 2,000 tokens, then *auto-converts* to Hobby. Hobby $40/mo = 2,000 tokens, 1 frame at a time, **10 frames per project**. Pro $80/mo = 4,000 tokens, **25 frames per project**. Multi-frame, unlimited frames, GitHub sync, custom components, private cloud/self-host = **Enterprise, quote-only** | pricing page, corroborated by [aitoolscoop](https://aitoolscoop.com/tool/locofy-ai/) and [the Sep 2026 comparison](https://omidsaffari.com/blog/v0-alternatives-for-design-to-code-2026) |
| Privacy | Hobby: **"Your content may be used to improve the platform."** Pro and up: never used to train. SOC2 + ISO, on-prem at Enterprise | pricing page |
| Responsive | Define breakpoints in Figma → generated media queries; **paid plans only**, and their own troubleshooting doc says output quality depends on Auto Layout, with poor structure surfacing as junk CSS and divs | [review](https://agent-finder.co/reviews/locofy), [comparison](https://omidsaffari.com/blog/v0-alternatives-for-design-to-code-2026) |
| Round trip | Builder can push to GitHub, **but changes in GitHub do not sync back into Builder** — so the second export is the real test, and it can fork history against the engineers | [comparison](https://omidsaffari.com/blog/v0-alternatives-for-design-to-code-2026) |
| Third-party quality claim | ~85% of elements tagged correctly on a first pass for a landing page; a dashboard needed 15–20 min of manual tag fixing; filter/sort logic not inferred | [review](https://agent-finder.co/reviews/locofy) — *their test, not ours; we have not run Locofy (it needs an account and a card)* |

### The parts worth stealing, and the cheapest version of each

1. **A framework the repo's engineers actually use: Next.js.** ~~we have no Next target~~ **shipped** as
   `next-tailwind-ts` in `CODE_TARGETS` (`web/src/lib/codegen.ts`), which makes the web studio 13 targets where
   the plugin stays at 12. It is the React+TS+Tailwind emitter, not a new generator: the output is a route file at
   `app/<kebab-name>/page.tsx` with a `metadata` export, a default export, and a header comment saying where to
   paste it — deliberately **no** `"use client"`, because nothing we generate has state, and asserting that is a
   test. Tokens are spelled exactly as in the React target (`isTailwindTarget()` is the single place that decides),
   and the project ZIP keeps the `app/…` path instead of forcing every target under `src/`.
   Two refusals inside this one item, both on purpose: no `<Image>` rewrite, because swapping a layer's
   `imageUrl` for `next/image` needs a remote-patterns config we cannot write for someone else's project, so it
   would generate a runtime error for the sake of a badge; and no `next.config.js` or `package.json` files, because
   the Next/React/Tailwind versions belong to the repo being pasted into, and a generated config conflicts with
   the real one the moment it is dropped in.
2. **Name the pre-flight we already have.** Their weak spot is documented by them: conversion quality rides
   on Auto Layout and grouping, and messy files come out as junk markup. ~~Package `lint.ts` as a score~~
   **shipped** as `web/src/lib/preflight.ts`, shown above the target picker in the Code tab — because that is
   where a person decides whether to copy. Three things make it more than a lint badge: it scores the *selected
   subtree* (the same input `generateCode` receives, not the whole screen), the rows are the facts a generator
   actually consumes (Auto Layout vs coordinates, strings that never reached the bundle, an icon that inlines vs
   one that ships as a "copy it from Assets" stub, the 600-layer budget), and the number is exactly 100 minus the
   penalties printed beside the rows, so nobody has to trust a gauge. `lint.ts` stays the source for `a11y`,
   `token` and `grid` counts rather than being re-derived. The sentence it exists to say out loud, to a designer
   who has been told their file is "fine": *the code is only as committed as the frame* — and unlike a model, we
   can name which two layers cost you the points.
3. **"Design context for your AI" is a first-class button, not a by-product.** The buttons were already in the
   Inspector's Code tab; what was missing is that the pack described the design without saying what the design
   cannot support, which is exactly the failure an LLM fills in with invention. **Shipped:** the conversion check
   now travels inside `buildAiPrompt` (a `## Conversion check` section), `buildMcpJson` (a `preflight` object) and
   therefore `HANDOFF.md` in the project ZIP, and `get_design_context` forwards it. Each row carries a second
   sentence for the machine, because the designer's advice is useless to an agent — not "add Auto Layout in
   Figma" but "these x/y values are one artboard wide; build the stack with flex and the reported gaps". The JSON
   pack keeps `schema` at `v1` (the field is additive, and the server only pins that string) and the server drops
   it when a caller re-scopes to one layer, since the score belongs to the subtree that was published.
   The marketing line stays as written — *free, and the token scopes to one design, not one seat*.
4. **Their round-trip gap is our whole story.** Because their Builder push does not pull, the second export
   competes with the engineers' repo. Ours has no repo to fight: the design is read, annotated and measured
   in the browser, `?p=` workspaces are revision-arbitrated server-side (`web/api/project.js` refuses a stale
   write and the client is not allowed to auto-retry it), and the code is copied out per frame. That is a
   *review* product rather than a *conversion* product, and it is the sentence for the listing's first line.

### What we refuse, and why it is a refusal rather than a backlog item

- **AI tagging / agent-mode refinement / a Builder IDE.** Any of these puts a model between the design and
  the answer, which means a meter, a seat count, and a server that reads the file. All three contradict the
  product as decided in §3b and §6: free tier, zero-knowledge share links, no account. If a competitor's
  feature only fits by breaking the pricing promise, it is positioning, not a gap.
- **Training on user content at any tier** — not because it is unethical to sell it, but because our server
  never sees plaintext: `?s=` payloads are AES-GCM with the key in the fragment. Keep that as the wall.
- **Penpot import**, for now (they have it, we read Figma REST + the bridge plugin). Their file format is
  documented and a converter is a weekend, but the audience overlap with a Figma-plugin distribution channel is
  small; revisit when the §4 row 3 listing is live and the numbers say otherwise.

### What is still unverified about Locofy

Locofy's Figma Community *plugin* install count — the search turned up only their old
"Locofy FREE BETA" community **file** (898 users, updated ~4 years ago), not the plugin's numbers, so
do not quote a distribution figure for them until someone reads the listing. And §4's ranking has not been
reshuffled for these four items on purpose: rows 1–3 (name, repo About, the Figma listing) gate everything
below them, including any Next.js target.

## 3d. The product people actually measure us against — Zeplin, read from their own pages

Zeplin is the reference point every user brings up, so their feature surface was walked in late 2026
(support.zeplin.io, the pricing page, the 2025 feature post, and two independent reviews). Numbers below are
what *they* publish, not what we measured.

**Their free tier is one project, 100 screens, one styleguide, 100 components, and only the owner may upload.**
Unlimited members. The reviewer role is free but gets **no developer specs** — the thing a reviewer most wants.
Basic is $13.75/month *per project*, Advanced $12/seat/month, and per developer that is the same money as Figma
Dev Mode. Everything we do in §3b for free and offline is their paywall. That is the positioning sentence, and
it survives contact with their own pricing page.

**What we already had, and did not know we had:** pixel distance on hover *between two layers* (their signature
interaction — `altDown` + `lockedCompareLayer` in `InspectCanvas.tsx:420-437`), styleguide usage counts
(`screensCount`), version diff (`diff.ts`), token export as JSON and a `.zip` (`tokenPack.ts`), an MCP surface
(`get_design_context`, while Zeplin shipped their MCP server in 2025), Code Connect (`CodeConnectModal.tsx`),
the conversion check (`preflight.ts`), and the pre-handoff review (`review.ts`) — together they are their "AI
Design Review" list minus the model, minus the 3-screens-a-week cap, and minus the part where a designer has to
remember to run it: the review is printed inside the share dialog and inside the artefact the developer opens.

**What this pass closed (§4 row 31):** colour identity — one colour, one swatch, four spellings — which had been
quietly making both the styleguide and the design lint wrong; the palette's missing halves (borders, gradient
 stops, shadow tints, fill opacity); text styles that merged across tracking; a grid rule that hardcoded 4px and
 so lied about both an 8pt file and a 2pt one; `formatUnit` printing `NaNpx` into generated CSS; a zero-area layer
 swallowing a click; and `layoutWrap`, which the type declared, the REST importer mapped and codegen emitted —
 but the bridge plugin never read, so wrap was dead on the path almost every deck takes.

### The remaining distance, with the cheapest honest version of each

| Zeplin has | Cheapest version for us | Cost |
|---|---|---|
| PNG **optimised**, SVG **optimised (SVGO)**, JPG, **WebP**, **AVIF**, at 1×/2×/3× | `assetExport.ts` is SVG + PNG@2 with no minification. A structural SVG tidy (strip ids/defs Figma never needs, collapse `transform`s) is ~40 lines; WebP/AVIF come free from `<canvas>.toBlob('image/webp')` in every browser we support — AVIF is not encodable client-side, so say so in the UI rather than pretending | 1 PR |
| Per-inspection platform: Web px/CSS, iOS pt, Android dp | `formatUnit` already takes a unit and `baseFont`; a third and fourth case is small. The 12 code targets already do this job better (Swift, Compose, RN), so this is an *inspector* toggle, not a codegen feature | half a day |
| Percentages / rem for responsive designs | rem exists; percentages would be a `formatUnit` mode against the artboard width, and the redline labels already know the artboard | half a day |
| Screen Variants grouped and toggleable | Group artboards by the `Component / State` naming convention Figma itself writes into `node.name`, and collapse the rest. Sidebar-only change, no wire change | 1 PR |
| Figma min/max element sizes as "Layout Specs" | `layoutSizingHorizontal/Vertical` + `minWidth/maxWidth` are three more fields in `extractAutoLayout` — the same class of bug as `wrap` above, and found the same way: grep who reads the field | 1 PR |
| Comments, area annotations, approvals, Jira/Slack, REST API, SSO | None of these are inspectable from a deck. They need an account, a database and a server that holds the plaintext, which is exactly what §3b and §6 refuse. Not a gap: a different product | — |
| Tailwind extension (utility classes + theme variables) | We generate the classes as the primary output, not as an extension on top of someone else's codegen | done |

### The review is a gate now, not a tab

Every number the review needs was already computed in pure functions — off-grid spacing, unnamed colours,
unbound tokens, contrast, touch targets, the conversion score — and presented as *panels you can open*. Zeplin
sells "AI Design Review" as a thing that happens **before handoff**, because that is the only moment a designer
still cares, so that is the shape we built: `web/src/lib/review.ts` composes the existing four modules and prints
the answer in three places at once — the share dialog, `HANDOFF.md`, and the agent context — which means a review
a designer never opens is still a review the developer receives. No model, no meter, no server, nothing to pay
for; it is arithmetic over a tree we already hold.

Two rules it had to keep, because both are how a report dies. It **reprints nothing**: the a11y rows and the
conversion rows are already in the artefact, so the review contributes colour binding, the measured spacing step
and counts, and its a11y row says "the rows are in the Accessibility section" instead of copying them. And it
**groups by value, not by layer**: `runDesignLint` reports `gap 9px` once per nav item, which is right for a
panel and wrong for a summary, so the review folds the four into one row naming the value and the layers. The
grid step comes out of `lint.ts` as `gridBase` rather than being assumed — "5 off-grid values" is an accusation,
"5 spacing values are off the 2px scale this file uses" is something a designer can check against their own file.

**What turned it into a workflow was letting a finding be answered.** Zeplin's review is a checklist you resolve or
ignore; ours now records the same thing, with two rules that are the difference between a checklist and a mute
button. An answer is stored on the bundle as `reviewAcks` — and its key is the finding's id **hashed with the
values it measured** — so the day a sixth off-grid value appears, the exception that covered five of them stops
matching, the row comes back, and the artefact prints *"2 accepted exceptions no longer match what this file
measures"*. And a WCAG failure has no Ignore affordance at all: contrast and tap-target rows are deliberately not
answerable, because accessibility is not a style preference. An accepted row never vanishes either — it prints as
`[ACCEPTED] … decided as intentional: "<the designer's words>"`, which is the sentence that stops a developer
"helpfully" rounding a 9px gap back to 8. Because the ack lives on the bundle, it survives paste, the portable
link, the cloud handoff and the team workspace, and a review opened on someone else's laptop prints the same
exceptions.

### The sweep, as a repeatable check

The `wrap` bug (row 31) and the four in row 32 were not found by using the app. They were found by asking, of
every field declared in `web/src/types.ts`: **who writes it** — `code.js`, `ui.html`, `figmaApi.ts`, or the demo
fixture — and **who reads it**. A field that consumers read but only `src/data/demoScreens.ts` writes is a
feature that exists in the screenshots and not in the product. That is the cheapest high-yield audit this repo
has: it takes minutes, and it is now a test — `boundToken`, `extractStrokes`, `extractAutoLayout`,
`extractRadiusToken` and `rotationAwareBox` are exercised by running the plugin's own functions in a sandbox,
not by asserting that they exist. Run it again after any change to `types.ts`. Next candidates it should be
pointed at: `layoutSizingHorizontal`/`layoutSizingVertical`, `minWidth`/`maxWidth`, `dashCap`, `strokeJoin`,
and `constraints`; `blendMode` currently reads as declared on both sides and used by neither.

### What is still unverified about Zeplin

Their marketing numbers (install counts, seat counts) are not public, so none are quoted. And nothing in this
section was validated against a live Zeplin project: it is their documentation, read at face value, plus the
feature names our own users repeat back to us.

## 4. The gaps, ranked by (impact ÷ effort)

| # | Gap | Why it is the bottleneck | Cost | Who |
|---|---|---|---|---|
| 1 | ~~Name + one canonical domain~~ decided 2 Dec 2026 → **execute the rename** (§3b) | Every other marketing artefact (listing, OG card, sitemap, docs, repo About) is generated from these two; doing them before deciding means doing them twice | decide | `decide` |
| 2 | Repo About, topics, Pages (`./scripts/setup-github-meta.sh`) | The cheapest discoverability on the internet, currently zero; and six files already link to a Pages site that 404s | 1 command | `you` |
| 3 | Figma Community listing | The only real distribution channel; needs a plugin id, 2FA, a playground file, and the 8 untested matrix rows | a day of clicking | `you` |
| 4 | A landing page with words a crawler can read | The app is a client-rendered shell: Google executes JS, but Google's *snippet*, X/Slack/WhatsApp unfurl and every LLM citing the product read the static HTML. Add a prerendered first screen (see §5) | 1 PR | `code` |
| 5 | Truthful privacy/legal for the hosted half | Figma asks for a data-security disclosure; `PRIVACY.md` currently denies the server exists | small | `code` (started today) |
| 6 | First-run: 60 seconds to value | A new visitor sees an empty workspace and a `⌘V` prompt. There is nothing to press unless they already have Figma + the bridge plugin. Ship a "try it on this design" path that opens the sample *as if it were yours*, then converts | 1 PR | `code` |
| 7 | Licence stance → how it can pay | PolyForm NC means no paid tier is consistent with the licence. Three real options in §6 | decide | `decide` |
| 8 | Opt-in diagnostics + honest measurement | "No telemetry" is a feature, and it also means nobody knows whether anyone finishes an import. Community install counts + one opt-in, keyless, aggregated counter keeps both promises | 1 PR | `code` |
| 9 | Support surface | Issue templates exist; no "get help" in-app, no video, no FAQ page on the app domain | half a day | `code`+`you` |
| 10 | Docs site for the long tail | `docs/FAQ.md`, `plugin-vs-web-codegen.md`, `ARCHITECTURE.md` are written and unindexable | fold into §5 | `code` |
| 11 | Reliability you can point at | `/api/health` already reports `backend`, `durableCloudStorage`, `configured`; give it a public status page and let the keepalive cron write an uptime trail | small | `code` |
| 12 | Accounts | **Deliberately not a gap.** No sign-in is the differentiator; the workspace link + device-held edit token is the identity model. Revisit only if a paid team tier survives §6 | — | — |
| 13 | ~~Next.js code target (§3c.1)~~ **shipped** as `next-tailwind-ts` | Their headline web output and our only missing mainstream one — and it did not need a generator: the React+TS+Tailwind emitter, wrapped as `app/<route>/page.tsx` with `metadata`, a default export, and deliberately no `"use client"` | done | `code` |
| 14 | ~~Surface `lint.ts` as a pre-flight score (§3c.2)~~ **shipped** as `web/src/lib/preflight.ts` | Their documented weakness (conversion quality rides on Auto Layout) becomes our differentiator, because we can say *which* layers cost what. The Code panel scores the subtree Copy will emit; every row is a fact codegen reads, and the score is the sum of its own rows | done | `code` |
| 15 | **Photos do not travel.** | *Half shipped:* `extractFills` now serialises the `IMAGE` fill as `{ type: 'IMAGE', scaleMode }` (a marker, never a bitmap), `web/src/lib/imageFill.ts` is the one sizing/painting rule the canvas, `html-css`, `tailwind` and the live preview share, the canvas hatches a fill whose pixels stayed in Figma, and the pre-flight panel counts those boxes. The REST import resolves real image URLs with one batched `/images/` call. Still open is the size decision the paste path needs: a per-transfer image budget that carries downscaled JPEGs behind a toggle (~11–20 kB of base64 each — the failure `leanScreen()` exists to prevent), so a paste can show the actual face without growing the clipboard code for a 20-image feed | 1 PR | `decide` → `code` |
| 16 | ~~**Deleting every file brings the sample deck back.**~~ **shipped** as `hasWorkspaceHistory()` + `initialScreens()` | Two leaks, one symptom: an empty `screens` handed the editor sidebar and the dashboard's "return to" chip the placeholder deck, and the next reload re-seeded it because a store with no rows looked exactly like a first run. The workspace now keeps a mark written by a real save or delete (never by a read — a first-time visitor must still get the deck), `withoutSampleDeck(list, true)` distinguishes emptied from unused, and an emptied workspace gets a "Your workspace is empty" state whose sample door is closed when there is no sample to explore | 1 PR | `done` |
| 17 | ~~**Six artboards became six files.**~~ **shipped** as `web/src/lib/projects.ts` + a persisted toolbar record | A multi-artboard copy is one action in Figma; the shelf showed six unrelated cards, because a bundle's only grouping key (`fileName`) was used by the editor sidebar and the multi-artboard canvas but not by the row count. Now one file = one row (name, `N screens · M ready`, newest stamp, primary = most recently opened), singletons are untouched, demo screens never group, and the toolbar's grouping/layout/sort plus the theme are stored instead of resetting on reload | 1 PR | `done` |
| 18 | ~~**One-sided borders became four-sided.**~~ **shipped** as `web/src/lib/strokes.ts` | Figma's individual stroke weights (`strokeTopWeight`…`strokeBottomWeight`) and `strokeAlign` were never read by either importer, so a bottom rule became `border: 1px solid` on the whole box and an outside stroke was painted inside the frame. Also: the live preview emitted no stroke at all. Same-family fidelity gaps still open: `dashCap`/`strokeJoin` (a dash's ends and corners — the lengths themselves have been carried since bridge `2.4.9`, §4 row 32), CENTER alignment is a border (CSS has no half-in-half-out box), and stroke overhang is only compensated on exported SVGs | 1 PR | `done` |
| 19 | ~~**A reload reopened the file you had just left.**~~ **shipped** as `viewLocationHref` + one prefs record | The address bar lagged the view by one navigation in both directions (`/inspect` never cleared on going home, `/` never became `/inspect` on opening a card), and nine arrangement controls were `useState` defaults while the Code panel's own toggle was already stored. Still open, deliberately: zoom/pan are owned by auto-fit, modals and the active token mode are per-file vocabulary, and `?debug=boot` is the escape hatch if a future mirror drifts again | 1 PR | `done` |
| 20 | ~~**Images never came from the plugin.**~~ **shipped** as bridge `fileKey` + `hydrateImageFills` | Image fills were carried as markers only, by design, so the handoff code stayed pasteable — but nothing resolved them afterwards. Now the deck's file key + the user's Figma credential fetch the photos into the local deck. Now, the permanent half (`lib/photoUpload.ts`): the inspector's photo slot takes a file from disk, resamples it to ≤1400px inside a 360k-character budget so it survives `usableImageUrl`, and stores it in the deck — **zero Figma requests**, which is the only path that works for a file whose Tier-1 allowance is gone (row 27). A share code keeps the `{type:'IMAGE'}` marker and drops those bytes (`leanShareBundle`), a `.devready.json`/project ZIP keeps the picture, and a signed-out reader still sees the labelled placeholder by design | 1 PR | `done` |
| 21 | ~~**Underlined links and struck-through prices ship plain.**~~ **shipped** as `web/src/lib/typography.ts` + bridge `2.4.4` | `textDecoration` was read by neither importer and had no field in the type, so the fact did not exist anywhere between the design and the code. Now an array (`UNDERLINE`/`LINE_THROUGH`, both possible on one run), absent when an older deck never carried it, resolved once and shared by CSS, React, React Native, Tailwind, the canvas and the live preview | 1 PR | `done` |
| 22 | **Text boxes do not wrap the way the design does.** `textAutoResize` and `onlyExtents` are never read | `bridge=0` for both. A layer set to *Resize text → Auto width* has no fixed box in Figma, and one set to *Fixed size* clips; the deck carries only `width`/`height`, so the code cannot tell the two apart and long labels either overflow or shift off-centre. This is the usual "Figma me theek tha, web pe text chala gaya" report | 1 PR | `next` |
| 23 | **Constraints are unknown, so responsive output guesses.** `constraintType` (min/center/max/scale/stretch) is never read | The Code panel's responsive mode has to guess whether a child pins to the right edge or scales with the frame, because Figma records that decision per layer and we drop it. Mapping is mechanical: `scale` → percentage box, `max` → `right`, `stretch` → `left` + `right`, `center` → transform | 1 PR | `later` |
| 25 | ~~**Token-imported images look pixelated.**~~ **shipped** as `web/src/lib/imageResolution.ts` | Every raster was ordered at `scale=1` (and photos as JPEG even when they were icons), so a 2x display painted half the pixels available. Now ≤320px → PNG@2, ≤1600px → JPEG@2, larger → JPEG@1, with the nodes bucketed per request because the endpoint takes one format+scale | 1 PR | `done` |
| 26 | ~~**The REST import fetches no vectors at all.**~~ **shipped** as `fetchVectorSvg` + `renderMode.ts` | The token door and the plugin door produced different decks: no `svg` anywhere in `figmaApi.ts`, while inspect mode meanwhile painted the import's PNG instead of the tree the app already had. Both fixed together — vectors are fetched, sanitised and budgeted, and `pickBaseRender` lets the crisp tree win, with the raster kept for geometry-less decks and QA diff | 1 PR | `done` |
| 24 | **What CSS cannot express, named instead of hidden** | `cornerSmoothing` (squircle corners), `dashCap`/`strokeJoin` (a dash's ends and corners — `strokeDashes` itself has been carried since bridge `2.4.9`), `layoutGrids` (column guides), `hyperlink` on text, `styleId`/`componentId` (provenance). Honest answer for the visual ones is an image-export fallback for unrepresentable nodes — the trick every other tool uses — which needs its own design because pixels must not enter the clipboard or a share link | 1 design doc | `later` |
| 28 | ~~**Only the metered door could bring a photo.**~~ **shipped** as bridge `2.4.5` (`collectPhotoBytes` + `attachPhotos`) | The token import was the one door that resolved image fills, and it bills against Figma's Tier-1 allowance — 6–20 requests a **month** for a free plan or a View seat, which a single 6-screen paste can exhaust. The plugin now reads the same photos with `figma.getImageByHash(hash).getBytesAsync()`: **zero REST requests, works on every plan**, deduped by hash (one photo used six times is carried once), capped at 12 unique images and 900 kB raw per image, resampled to ≤1400px inside a 250k-character budget so `usableImageUrl` accepts it. The bytes live in the deck (IndexedDB) and in the `.devready.json` file; `leanScreen()` strips them from the clipboard code and the portable hash, keeping the `{type:'IMAGE'}` marker + hash, so a handoff code is the same 75× leaner it was. Also raised the node cap (350/260/180 → 600/420/280) and the deck now says in `notes` when a frame was capped, instead of arriving quietly short | 1 PR | `done` |
| 27 | ~~**A Figma import spent the user's whole allowance and then said nothing.**~~ **shipped** as `figmaQuotaHold` + `devready-studio-figma-image-urls-v1` | [Figma's rate limits](https://developers.figma.com/docs/rest-api/rate-limits/), in force since 2025-11-17, put `GET /v1/files/:key`, `GET /v1/files/:key/nodes` and `GET /v1/images/:key` in **Tier 1**: 10/min for a Full seat on Professional, and **up to ~20 per *month*** for a View/Collab seat or a file that lives in a Starter plan. A six-screen token paste used to spend a node tree, a vector batch, a photo batch and up to three screenshot attempts per screen — 30+ Tier-1 reads in seconds, every failure swallowed by `continue`. Now `Retry-After` is read off the 429: a *short* wait is waited out inside the same import (a burst must not cost a photo), a *long* one pauses every remaining call, because a request that is guaranteed to be refused also pushes the unlock further down Figma's leaky bucket. Resolved image URLs are cached per file, so re-importing, re-saving and "Try again" spend nothing. Still open, and no client can close it: **the allowance belongs to Figma's plan.** For a file that is genuinely out of reads, row 20's upload control, or the plugin door, which since row 28 carries the bytes itself | 1 PR | `done` |
| 37 | ~~**The API's own P0 findings had no tests to fail.**~~ **shipped** | An external audit landed on the repo with 83 findings, and the first thing worth saying about it is that the backend it described had **no test coverage at all** — `web/api/*.js` was never imported by `tests/run.js`, so every claim about it was unfalsifiable. So the coverage came first, then the fixes it could prove. **S-01:** a rate-limit scope was `project:${method}:${body.action}` and `figma-auth:${query.action}` — attacker text inside a KV key, so every new value opened a fresh bucket *and* wrote a fresh row (an unbounded-key DoS on the store that also disables the limit). `rateScope(route, action, vocabulary)` keeps the four actions a route really branches on and collapses everything else; the suite derives that vocabulary from the source with a regex, so a route that starts handling `?action=renew` fails the build until the list changes. **S-04:** the limiter fell back to per-instance memory on a store error and never said so — in a scale-to-zero runtime that is a suggestion. `failClosed` now refuses writes when a *configured* durable store stops answering, and the test distinguishes that from a memory-backed deployment, which is a mode and not an outage (the first version refused writes in dev and broke six live suites — caught, not reasoned about). **S-03/S-13:** `isTrustedOrigin()` accepted `devready-studio-*.vercel.app` and `*.e2b.app`, both of which match hosts **anyone can register**, and used that answer for POST/DELETE as well as GET. Writes now take the strict path — same-origin, the exact production host, or `DEVREADY_ALLOWED_ORIGINS` — while reads keep the convenience, so previews still load. **S-11:** `REVOKE EXECUTE ON FUNCTION public.devready_incr(...)` sat 9 lines *above* the `create or replace function`, and Postgres errors on a missing function rather than shrugging, so a fresh project could not be initialised at all; the grant now follows the create, and a test walks the whole file asserting the order for every function. **S-08:** the viewer key was a plain SHA-256 of an IPv4 address — 4.3 billion candidates is a lookup table, and the `devready-ip:` pepper ships in public source — so `DEVREADY_IP_SALT` switches it to an HMAC, and PRIVACY.md's "There is no IP log to keep" was replaced with what is actually stored: a per-link audit entry with a 10-character digest. Then the browser side, which the audit also got right and which had no coverage either: **A-08** — `ErrorBoundary` called `indexedDB.deleteDatabase` on the first click of "Reset local cache" while removing `devready:recents`/`devready:pinned`, key names the app had not written for ages, so it destroyed the design database and silently failed at both things the button advertised. Deletion now lives in one module, `localData.ts`, which refuses to touch anything unless the caller passes `confirmed: true` literally (not `'yes'`, not `1`, not `{}`), only removes the scopes it was named for, and keeps credentials out of a design clear; the panel asks, and says what is about to be gone. Its inventory is checked against the `devready-*` keys the source actually writes, which found three more that nothing described. **U-01** — 99 `transition:` declarations and three keyframes with no `prefers-reduced-motion` rule anywhere in `web/src`: durations now collapse to 0.01ms rather than `none`, because an entry animation that carries an element's final opacity would otherwise strand it at its start value — and `!important`, because `*` is the weakest selector in a 9,954-line sheet and the first version of the block was inert: `.fig-btn-primary`'s own `transition: background 0.12s` outranked it, the text scan said nothing, and the Playwright suite failed it with `0.12s, 0.12s`, and the two loops that carry *meaning* — the busy `.spin` and the conflict `.team-status-dot` pulse — are re-declared after the wildcard. **S-02** — a sync room had no accounts behind it, so the room id was the credential: `scr-<screen name>` was enumerable and ships in exported code, so local rooms now end in a per-device random salt and the API refuses to *create* a room whose last segment is shorter than the shortest id this product generates (11 — a share code; a draft that measured total length let `scr-design-1` through), while rooms that already exist keep working, plus a per-room counter keyed on a digest. "Zero-Knowledge" and "AES-256 E2E" are gone from the panel and the palette, and a test scans user-visible string literals — comments excluded, or it fails on prose about the Playwright suite — for exactly those phrases. | 1 PR | `done` |
| 36 | ~~**The asset ZIP believed the format label instead of reading the bytes.**~~ **shipped** | `AssetEntry.format` is what the exporting tool declared, and for a photo uploaded through the Assets panel the declaration is wrong: `photoUpload.ts` re-encodes to `data:image/jpeg` and the entry still says PNG. The ZIP acted on the label — re-encoding the lossy JPEG into **PNG at every density** (identical picture, several times the bytes), flattening a GIF to its first frame, and stretching a 800px photo to a blurry 1206px `@3x` — while `README.md` promised `assets/png/*@2x.png` regardless of the scale that ran, and a `slice(0, 30)` quietly capped which icons got any raster at all. The fix splits the decision from the canvas: `sniffRasterSourceFormat()` reads what the data URL is, `planRasterJobs()` is **pure** (so every rule is testable in Node) and refuses each of those cases with a reason, `executeRasterPlan()` runs it and records failures instead of `catch {}`. WebP is behind a genuine capability probe, because `canvas.toBlob` answers an unsupported type with **PNG bytes and no error** — asking for AVIF produces a valid, openable, mislabelled file — so `canEncodeRasterFormat()` reads back the MIME the browser claims, `encodeMatchesType()` re-checks the blob, and the UI *disables* the AVIF chip on a browser that cannot encode it, and enables it on one that can — the probe, not a hardcoded list, decides. The density control became a **set** (`1×/2×/3×` in one ZIP, ascending, the last one unswitchable-off), because the clamp is per asset: `webp/hero-photo.webp` and `webp/hero-photo@2x.webp` ship together, each at the pixels its own source holds. Originals always ship, rasters are clamped to `naturalWidth`, and the budget counts **encodes** so a 60-icon screen at 1× is not halved; `assets/MANIFEST.md` inside the ZIP lists what was written, what was clamped and what was deliberately refused. Plus `lib/svgTidy.ts` — an SVGO-shaped pass that cannot move a pixel (4-decimal cap = 1/1000 px, ids dropped only when nothing references them, whitespace collapsed only without `xml:space="preserve"`, CSS left byte-exact) applied to the exported `.svg`, the typed `.tsx`, the inline `<svg>` in generated components, the Live Preview and the bundle the portable page embeds: −23% on a Figma icon, −63% on an Illustrator one, −42% on the corpus, **0 B on the demo fixtures**, which were already minimal. Suite 27 (27/27), **66/66 mutations red** — including the ungrouped-alternation bug that made `\s+(?:inkscape\|…\|i)` delete the letter `i` out of every attribute name in an SVG, and a mutant for each of the six places markup gets emitted. Two of the first round's survivors were gaps in the *tests*, not the code — inflating `MAX_RASTER_JOBS` and letting the legacy single-density alias invent a `3×` both stayed green — so the budget is now asserted against its own constant and one density means one density — root 165/165, lint 15 files, tsc clean, build clean, boot 13/13, share-gate 7/7, clipboard still 75× | 1 PR | `done` |
| 35 | ~~**A rotated layer's redlines measured its shadow, not its edges.**~~ **shipped** | The tail row 32 left behind. `rotationAwareBox` fixed the *size* on import, but every consumer that measures, clicks or frames a layer was still reading `x/y/width/height` as if it were what the layer paints — which, post-fix, it is not: those are the layer's own box, and a 240×60 plate turned 15° paints a 247×120 one. So `measure.ts` grew `visualBounds()` (half-extents `w·\|cos\|+h·\|sin\|` over the centre, with trig snapped at exact right angles so a half-turned plate measures integer-identical to an unturned one — JS returns 1.2e-16, not 0), `computeMeasurements` measures against it, and `pointHitsLayer()` hit-tests by rotating the *point* back into the layer's frame: a 400×8 rule at 30° is clickable along its 350×207 bounding box's diagonal and not across the box. Rings and bands follow the pixels — `svgTurn()` on the selection, hover, locked, measure-from, outline and lint rings, one transform on the padding/gap groups via the auto-layout parent, the diff ring in `CompareChangesModal`, and the standalone page's `.hit` boxes (which now also print `Rotation` and its CSS, since the portable inspector was dropping it). Label pills stay straight on purpose. Distances on an unrotated pair are bit-identical, which is the regression guard the suite pins first. Suite 26 (26/26), **19/19 mutations red** — three of them the same field dropped from each of `runDesignLint`'s three issue literals separately, because "the finding carries the turn" is three lines of code and any one of them can regress — root 165/165, lint 15 files, tsc clean, build clean, boot 13/13, share-gate 7/7, clipboard still 75× | 1 PR | `done` |
| 34 | ~~**A review with no way to answer it is a wall of repeat findings.**~~ **shipped** | The gate from row 33 became a checklist: a finding can be recorded as intentional with a reason, and the reason — not the complaint — is what ships. `reviewAcks` on the bundle (`types.ts:301`), keyed on `id + fingerprint(values)` (FNV-1a, so it is stable across reloads, machines and pastes) which means **an answer cannot outlive the numbers it was written for**: add a sixth off-grid gap and the row returns with a stale-ack note. A11y rows have no `ackKey` at all — WCAG is not a preference — and an accepted row still prints, as `[ACCEPTED] … decided as intentional: "…"` in `HANDOFF.md`, in the AI prompt and as `accepted{reason,at}` in the MCP JSON. Sanitised on the way in (key shape, 240-char reason, 200 cap, dedupe) and newline-collapsed so a typed reason cannot forge a bullet in someone's markdown. Suite 25 (25/25), **16/16 mutations red** (value-blind key, `Date.now` in the key, an answerable a11y row, empty-reason-as-mute, newlines kept, uncapped paste, key shape unchecked, unwired UI), mount check **7/7** including typing a reason and undoing it, root 165/165, lint 15 files, tsc clean, build clean, boot 13/13, clipboard still 75× and +1 ack costs ~340 chars | 1 PR | `done` |
| 33 | ~~**The design review was a tab, so nobody reviewed before handing off.**~~ **shipped** | Zeplin's "AI Design Review" is a paid, screen-capped scan for off-styleguide colours, off-grid spacing and text styles that are not in the guide — and every one of those questions is arithmetic over a tree we already hold. `web/src/lib/review.ts` answers them with no model and no meter by composing `lint`, `styleguide`, `a11y` and `preflight`, and the answer is printed in three places at once: the share dialog (a "Before you share" gate with its own Copy review button), `buildAiPrompt` → `HANDOFF.md` in the project ZIP, and a new additive `review` object on `devready.mcp.design-context/v1`. Two constraints kept it from becoming noise: it reprints no row that the Accessibility or Conversion sections already carry, and off-grid spacing groups by value with the layers named behind it, so four nav items sharing one `gap 9px` is one finding rather than four. The scale is measured and passed through (`lint.ts` now returns `gridBase`) because "5 off-grid values" is an accusation while "5 values off the 2px scale this file uses" is checkable. Total by construction — a share path may not throw — so seven malformed bundles are asserted to return an empty review rather than a thrown one, and an answer to a finding is keyed to the values it was written for. | 1 PR | `done` |
review rather than an exception, and `web/scripts/share-gate-check.mjs` mounts the real modal in jsdom (4/4, the
same optional-dependency convention as `check:reload`) to prove the gate renders and that its Copy button puts the
artefact block on the clipboard. Suite 24 (24/24), **17 mutations all red** — including three that survived the
first battery: a count-blind verb, a grid step compared only against itself, and an a11y count duplicated instead
of derived — plus two more the second pass found (a colour preview that listed named hexes among the offenders,
and an empty deck printing a conversion score it had not earned), root 165/165, lint 15 files, tsc clean, build
clean, boot 13/13, clipboard still 75× | 1 PR | `done` |
| 32 | ~~**Four fields existed only in the demo deck.**~~ **shipped** as bridge `2.4.9` | The sweep that found row 31's `wrap` is mechanical, so it was run as a sweep: for every field in `web/src/types.ts`, *who writes it* (`code.js`, `ui.html`, `figmaApi.ts`, `demoScreens.ts`) against *who reads it*. Four answered "the demo fixture, and never the plugin": **`rotation`** (read by `layerToCssMap`, the Tailwind/RN/HTML emitters, `livePreview.ts:412` and `ArtboardVectorView` — five places that rotate a layer the main import path could never mark as rotated); **`dash`** (`strokeBorderStyle()` prints `border-dashed` from it, REST mapped `strokeDashes`, the plugin read nothing, so every dashed rule in a pasted file arrived solid — closing the tail row 18 left open); **`gapToken`/`paddingToken`/`radiusToken`** (`aiContext.ts` and `withToken()` ask for them and nothing any importer wrote, so the token-driven CSS story only ever worked on a sample deck) — now resolved from Figma's `boundVariables` through the variable map the plugin already builds for fills, with the rule that four sides on four different variables are not one padding token and report nothing; and **`componentName`**, which the WCAG touch rule now reads, because a component instance is named `Instance 42` and the word "Button" lives in the component. Rotating also exposed a worse bug underneath: `absoluteBoundingBox` is the box *around* the turn, so a 100×20 rule at 45° arrives as ~85×85 and the receiver (which pivots at the centre, like CSS) draws a square and then rotates it — bigger than the design and off it. Both importers now correct size-from-node / centre-from-box (`rotationAwareBox`); REST has no plain width/height, so the true size is solved out of `W = w·\|cos\|+h·\|sin\|`, and **at exactly 45° that system is singular — a 200×80 plate and an 80×200 plate cast the same shadow — so it declines to guess instead of inventing one.** Version diff gained the comparison it never had: `diffLayerProperties` diffed width, height, padding, gap, fills, radius and opacity and never x/y — and absolute coordinates are why nobody fixed it, since a card that moves moves twelve children with it, so position is now compared *relative to the parent* and one edit is reported once, on the thing that moved (plus Rotation and Wrap, both floored at 0.1°). Suite 23 (23/23), **25 mutations all red**, root 165/165, lint 15 files, tsc clean, boot 13/13, clipboard still 75× — new plugin keys are absent, not null, when nothing is bound. Reinstall + re-import required. **Still open:** ~~redlines measure axis-aligned boxes~~ **closed by row 35**; `dashCap`/`strokeJoin`; ~~WebP/AVIF and per-asset scales~~ **closed by row 36**; pt/dp units; `layoutSizingHorizontal`/min-max (row 31's successor — the same sweep will find it) | 1 PR | `done` |
| 31 | ~~**The palette, the design review and the wrap were all quietly wrong.**~~ **shipped** as bridge `2.4.8` + `web/src/lib/color.ts` | A parity pass against Zeplin's own feature pages (§3d), found by reading what the code compares instead of what it claims. (1) One colour arrives as `#0d99ff`, `rgb(13, 153, 255)`, `rgb(13 153 255)` or `hsl(...)`, and `canonicalColor` deliberately keeps the incoming spelling (right for codegen, wrong as a key), so every string comparison treated one colour as several: new `paletteKey`/`colorsInCss` in `color.ts`, and `buildStyleguide` now collects strokes, gradient stops and shadow tints with the fill's `opacity` folded in — a 6-spelling deck prints one swatch where it printed `["RGBA(10, 20, 30, 0.5)"]` and lost the rest. (2) `runDesignLint` matched fills against tokens by lowercased string, so **every** pasted fill was reported "Hardcoded … (no design token)" including the one that *is* the token; it also hardcoded a 4px grid, which flags an 8pt file as messy and passes a 2pt file as clean, and reported only the first off-grid padding of four (`padding 14px` where the layer said 15/14/15/14). Now canonical on both sides, borders included, `detectGridBase` (8→4→2 at a 70% majority) and every side named: the demo analytics deck went 10 grid findings → 6 (all genuinely odd), a 2px-scale deck went 4 → 0. (3) Typography rows merged across tracking (`Inter\|400\|14\|20`), hiding the `-0.2px` a developer has to copy; the key and the row carry `letterSpacing`/`italic`/`textTransform`. (4) `formatUnit` — 56 call sites, most of them codegen — printed `NaNpx` for a missing length and `Infinityrem` for a root font size of 0, and `hitTestLayerStack` let a 0×0 layer win a click at exactly one coordinate, stealing it from what was painted. (5) `AutoLayoutSpec.wrap` was declared in `types.ts`, mapped by `figmaApi.ts`, and emitted by three codegen targets — and never read by `extractAutoLayout` in the plugin, the path almost every deck takes, so a pasted chip gallery generated an unwrapping row; `counterAxisSpacing` had no field at all, so `gap` printed one number for both axes and the rows came out tight. The canvas agreed with the bug: `computeGapOverlays` sorted by the main axis and measured consecutive pairs, so a 2×2 wrap grid drew **1 of its 4 gaps** and never the row spacing. Plugin sends `wrap`+`rowGap`, codegen emits `row-gap`/`gap-y-[Npx]`/`rowGap` only when the two numbers differ, and gap overlays cluster children into rows by overlapping cross-axis bands. Suite 22 (22/22), **35 mutations all red** — one of which failed for a better reason than its assertion: a pin that compares only *counts* hid a fix and an addition that cancelled out, so the diff is over messages. Root 165/165, lint 15 files, tsc clean, boot 13/13, clipboard still `1,085,540 → 14,426` (75×). **Still not exercised in a real Figma Desktop session**; ZIP reinstall + re-import required for `wrap`/`rowGap` | 1 PR | `done` |
| 30 | ~~**The design arrived as one blurry photograph of itself.**~~ **shipped** as bridge `2.4.7` + `web/src/lib/styleguide.ts` | Three causes, all found by reading the render path instead of guessing. (1) `hasCrispVectorTree` demoted a whole screen to the PNG backdrop when *any* `IMAGE` marker lacked pixels — so one lost avatar turned a faithful DOM render into a scale-2 screenshot upscaled to 300% zoom; the rule is now size-aware (a marker ≤96px on a side is tolerated, up to six; a hero-sized or box-less one still demotes). (2) The backdrop itself was captured at scale 1–2 with a single fallback, so even the raster path was soft — now a descending ladder (3 → 2 → 1 for phone-sized artboards) that stops at the first rung under `MAX_PNG_BYTES`. (3) Every carried photo was JPEG'd at ≤1400px onto a **transparent** canvas, which rings flat edges, blocks smooth gradients and turns a cut-out's alpha black; the pass now tries lossless PNG first inside a 380k-character budget and only lays white under a JPEG. Vectors were the other half of the complaint: the sandbox exported SVG for at most 32 icons under 96px, so real files lost most of their icons — caps are now 96 / 256px / 80 kB. And the Zeplin-style styleguide (`ReadyForDevFeed`) built its asset list from `sc.assets`, which `leanScreen()` empties for a handoff code, so the receiver saw an empty guide while the markup sat on the layers: the computation moved to `buildStyleguide()` in `src/lib/styleguide.ts` and rebuilds assets from `layer.svg`, deduped by markup — zero extra bytes on the wire, same guide on both sides. New suite (21/21), 13 mutations all red, including one that found the summary computing `failed` before the last suite ran — that suite's failures were invisible to CI | 1 PR | `done` |
| 29 | ~~**Photos still did not arrive, and nothing said why.**~~ **shipped** as bridge `2.4.6` (`bytesToBase64` + `toPhotoBytes` + copy-wide ceilings) | The 2.4.5 pass posted `Uint8Array` bytes over `figma.ui.postMessage`, which serializes: a typed array arrives as `{"0":137,"1":80}` (8.9 characters a byte) and `new Uint8Array(that)` is an empty array that throws nothing — a silently skipped photo is indistinguishable from a plugin that sent nothing. Now the sandbox encodes base64 (1.33 chars a byte, its own table because the sandbox has no `btoa` to trust) and the UI accepts all four shapes. Same audit: an image whose `onload` never fired used to hang the copy forever → `PHOTO_DECODE_TIMEOUT_MS = 8000` with a single-settle guard; a blob built with no type → `sniffImageType`; ceilings were per artboard (12 images × 12 artboards = 144 reads) → `MAX_PHOTOS_PER_COPY = 24` / `MAX_PHOTO_BYTES_TOTAL = 3 MB` / 600 kB per image; a skipped photo changed nothing on screen → `attachPhotos` returns `{carried, skipped}`, `photosReady` is per artboard, the count label shows `(N skipped)` and `notes` names both caps instead of one overwriting the other; `history[].rootSnapshot` stored every data url four times per deck → `dropLocalPhotos` is exported from `transfer.ts` and used at all three snapshot writes. Pinned by running the plugin's own photo pass against a stubbed browser, so the checks are about output; **not exercised in a real Figma Desktop run** | 1 PR | `done` |

### Second pass — 27 Dec 2026

This table stopped at row 37. A second audit was run against `main` at `071ace7` in the same format — family,
claim, line number, impact, cost, who — and it is kept separate in **[docs/AUDIT-PASS2.md](AUDIT-PASS2.md)**:
**21 open findings** (6 accessibility, 2 server-side enforcement, 2 trust/accuracy, 5 generated-artefact,
3 production-configuration, 3 test-gate), **12 re-verified as closed**, and **12 suspicions measured and cleared**,
listed because a sweep that reports only hits is not a sweep.

The headline is structural rather than cosmetic: the product audits other people's designs for contrast, and its
own interface measures **3.35:1 dark / 2.68:1 light** on the token behind 97 small-text rules — while `axe-core`
sits in `package.json`, is installed by CI, and is configured to run exactly one rule against the *plugin* panel
(`tests/browser.py:43`, `.github/workflows/ci.yml:159`). Six accessibility findings and one missing gate are the
same bug. Two of the findings (P-09, P-10) are pass-1 fixes that are inert because the production deployment has
three environment variables while the code reads twenty-two — which is the lesson for any future pass: the product
is the repository *plus* `vercel env ls`.

## 5. SEO, concretely

Today: metadata is present on the app and *nothing else is*. What actually moves, in order —

1. **One canonical per page, and mean it.** App = `https://<product>.<tld>/`; docs/marketing on GitHub Pages is
   a *different* page set, so it needs its own canonicals (it has them) and a link back — that part is fine.
   What is not fine: five files advertising a Pages URL that 404s, and two different social cards. Enable Pages
   (item 2 in §4) or point those links at the app.
2. **Static content in `index.html`** (`code`): a prerendered hero + feature list + 4 FAQ lines inside a
   `<div id="landing">` that the app removes on mount. Not React-hydrated markup — a sibling node, so nothing
   can mismatch. This is the whole trick for an SPA on Vercel Hobby: no SSR runtime, no framework change, one
   small build-time render. `dist/sw.js` already precaches `/index.html`, so offline keeps the same copy.
3. **`sitemap.xml` + `robots.txt` on the app domain** (`code`, added today — see the commit that introduces this
   file) with the `Sitemap:` line robots has never had. `/api/` and `/s/` stay disallowed: an ephemeral share
   page must never be indexed, and `?s=`/`#k=` capability URLs in a search index would be a security bug, not an
   SEO win.
4. **JSON-LD** (`code`, added today): `SoftwareApplication` + `WebSite` + `FAQPage` in `web/index.html`. Free
   rich-result surface, and it tells the crawler what the product *is* in words it can match against.
5. **Long-tail pages, one PR each** (`code`, after the name): `Figma Dev Mode pricing`, `design tokens DTCG
   generator`, `Figma to SwiftUI`, `Figma to Compose`, `design handoff checklist`, `what changed since handoff`,
   `MCP server for designs`. The copy already exists in `docs/FAQ.md` and `docs/plugin-vs-web-codegen.md` —
   these are pages, not a blog.
6. **Then** submit both sitemaps in Search Console and watch the URL-inspection API. Nothing else.

Don't bother with: `<meta name="keywords">` (Google ignores it; `docs/index.html` still carries one — harmless,
delete it when you touch the file), keyword-dense titles, and `og:image:width` games. Compress `og-card.png`
from 766 kB to < 200 kB while you are regenerating it for the new name — unfretched cards get dropped on slow
clients, and that file doubles as the PWA screenshot.

## 6. Money, without breaking the promise

`PolyForm Noncommercial 1.0.0` means the licence and the pricing screen in the demo data cannot both be true.
Pick one, and change the copy in the same PR as the choice:

- **Stay free, stay NC** — the honest hobby position. Nothing to build; the "Get Started Free / Upgrade
  Workspace" cards in `web/src/lib/demoScreens.ts` should then stop looking like a pricing page that doesn't
  work.
- **Dual licence** — keep the NC source *and* sell a commercial licence (companies pay to use it at work,
  everyone else keeps it free). Sole author, so it is legally simple; needs a LICENSE text change plus a one-page
  commercial terms doc. The `$12/mo` demo copy becomes real.
- **Relicense to MIT/Apache-2** — maximum adoption, zero revenue, and the switch *away* from MIT on 4 Nov 2026
  was deliberate, so treat this as reversing a decision rather than simplifying one.

My read: **dual licence**. It preserves the "free for hobby and study" identity that makes the privacy/architecture
story credible, and it's the only option where the free-tier infra stays free because someone outside the
noncommercial boundary is paying for the seats.

## 7. Six weeks, one thing a week

1. **Name + domain.** Decide, buy, attach the domain to the existing Vercel project (Hobby allows custom
   domains; nothing else changes), rename display strings only, regenerate the OG card, update `NAMING.md`'s
   checklist as you go.
2. **Discoverability plumbing.** `setup-github-meta.sh`, Pages on, both sitemaps, JSON-LD, prerendered landing,
   `og-card` compressed. Verify with `curl -s https://<domain>/ \| head -40` and the unfurl debuggers.
3. **Truthfulness pass.** `PRIVACY.md`, `SECURITY.md`, README, the in-app trust modal and the Figma
   data-security disclosure all describing the *same* product (this file starts that).
4. **Listing readiness.** Real plugin id, 2FA, playground file, the 8 untested `LAUNCH.md` rows — Dev Mode
   first, because that is where developers live.
5. **First-run + a 40-second video.** One click from cold start to "I inspected and exported a real design".
   The video is the listing's best image slot.
6. **Submit.** Community listing, then one post per strength (change tracking / SwiftUI-Compose-free / MCP) with
   a GIF each, per `LAUNCH.md` §4. Decide the licence question *before* the listing, because it is in the
   listing copy.

## 8. Anti-goals

No accounts. No paid infra. No native desktop app (the PWA already installs). No real-time multiplayer —
revision CAS plus a presence list is the right amount of "team" for a tool people are in and out of. No
AI-generated designs. No growth hacks that require collecting something: the promise that gets this shared is
precisely that nothing is collected, so a single careless pixel of telemetry costs more than it earns.
