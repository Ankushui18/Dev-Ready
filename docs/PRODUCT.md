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

The engineering itself is in good shape: 165 repository checks, 18 web regression suites, a jsdom mount check,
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
2. **Real code, 12 targets, no seat fee.** React + TS, Tailwind, Vue, Svelte, RN, SwiftUI, Compose, Flutter —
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

## 4. The gaps, ranked by (impact ÷ effort)

| # | Gap | Why it is the bottleneck | Cost | Who |
|---|---|---|---|---|
| 1 | Name + one canonical domain | Every other marketing artefact (listing, OG card, sitemap, docs, repo About) is generated from these two; doing them before deciding means doing them twice | decide | `decide` |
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
