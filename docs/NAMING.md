# Naming

DevReady is an independent **design-to-code inspection and handoff workspace**
(Web Studio PWA + local desktop plugin). Today it carries these names:

| Where | Name |
|---|---|
| GitHub repository | `Dev-Ready` |
| Web / Desktop PWA | `DevReady Studio` |
| Local development plugin | `DevReady Inspect` |

## The actual problem with the current name

`Dev-Ready` reads like an adjective, so on a repository page it sounds like
*"a repository that is ready for development"* rather than *"a handoff tool about
being ready for dev"*. The hyphen adds to it. The plugin name is better
(`DevReady Inspect`), but it duplicates the phrase Figma uses for a **status**
("Ready for dev"), which makes searching ambiguous: the product name and the
feature name are the same words.

Two smaller issues:

- `DevReady` is not merely hard to search for — **the name is already taken in the one channel this product
  needs**. <https://www.figma.com/community/plugin/1541437635991713393/devready> is a live Figma Community plugin
  called **DevReady** (frameverse + Maitreyi Sharma, 148 users, v13), and it holds the `/devready` slug.
  Checked 2 December 2026. The string is taken elsewhere too: `devready` is a published npm package, and
  `devready.com` is a parked "Launching Soon" page.
- The gate is only *half* the product — the other half is a free inspector and
  ten code targets. A name that only says "ready" undersells it and confuses
  people who don't use a handoff process.

## Options, with trade-offs

Checked for npm/GitHub collisions in October 2026; always re-check the Figma
Community, npm and trademarks before committing.

### A. Keep the name, fix the framing — ~~lowest cost, recommended~~ **no longer available: see §1, the name is taken in the Figma Community**

- Repo: `Dev-Ready`; plugin: **DevReady Inspect**.
- Add a tagline that carries the meaning: *"Dev Mode-style inspect and code, unlocked
  when a design is ready for dev."*
- Why: every rename means a second Figma listing later, broken links, and confusion
  for the few people already using it. The current plugin name is descriptive and
  already appears in ten codegen labels (`DevReady · React + Tailwind`), the manifest,
  screenshots, and the ZIP.
- Only fix the repository's **About** description and topics so search works
  ([GITHUB_SETUP.md](GITHUB_SETUP.md#2-about-box)). [SEO.md](SEO.md) has the full
  keyword list, the landing page and the indexing checklist.

### B. Rename the plugin, keep the repo — **clear win, medium cost**

- **DevSpec** — instantly understood as "design specs for developers"; works for the
  inspector and the codegen. Downside: common word, ~97 GitHub repos use it, and the
  npm name is taken (that's fine — you are not publishing an npm package).
- ~~**Handoff Kit**~~ — **no longer available.** <https://handoffkit.com> is a shipping product
  ("HandoffKit — seamless AI session continuity"), checked 2 December 2026, in the same developer/AI-adjacent
  crowd. `handoffkit` being free on npm is the trap to remember: a package name and a product name are two
  different collisions. Downside either way: "handoff" excludes teams that use it as a plain inspector.
- **Specsheet** — evokes a spec document, memorable, free on npm, 66 GitHub repos.
  Downside: sounds like an export format, not a panel.

### B2. Rename around what the user is actually doing — **checked 2 December 2026, best option available**

- **Frameproof** — a *proof* is the check before the press run; this is the check before the code. It covers
  inspect, measure and generate, and it covers change tracking ("is this frame still proofed?"). It is not an
  adjective, and it is free where being free matters: Figma Community search for `frameproof` returns
  **Plugins (0) · Widgets (0) · Creators (0)** with one unrelated file, and npm `frameproof` is 404.
  Downside: an invented compound has to be said out loud once, and domains cannot be checked from a sandbox —
  look at `frameproof.com` / `.app` / `.dev` before committing to anything.
- **Devproof** — same idea, shorter, also free on npm. Not checked in the Community, and weaker: "Dev" makes it
  sound developer-only when designers are half the audience.
- **Redline** — the classic handoff word, instantly understood by designers, and the best *page title* in this
  file even if the brand is something else. Not a brand: `redline` is a published npm package and several tools
  already use the name.

### C. Rename around the gate — **strong product story, highest cost**

- **Readymark** — "the mark that says ready". Short, ownable, free on npm, only 3
  GitHub repositories. Downside: invented words need explaining once; and as of 2 December 2026 `readymark.co`
  is a Pokémon card shop and `ReadMark` is an RSS reader, so the results page stays muddy.
- **Signoff** — the handoff moment; excellent verb use ("sign off this frame").
  Downside: very crowded (415 GitHub repos, npm taken), and it implies approval
  workflows, which the plugin only partly does.
- **Greenlight** — same appeal as Signoff, warmer. Downside: heavily used in other
  categories.

### D. Rename around what developers get

- **Redline** — the classic design-handoff term for measurements and specs.
  Instantly understood by designers. Downside: used by several tools and an npm
  package; also implies *only* measurement, not code generation.

## Recommendation

**Decided 2 December 2026: Frameproof.** The mechanical execution is sequenced in
[PRODUCT.md](PRODUCT.md) §3b (repo strings → tests → Vercel project rename → Community listing), because the
Vercel project's name *is* the production origin and renaming it before the repo follows along takes the live app
offline. Everything below is the reasoning that produced that choice, kept for the record.


1. **Now:** the name has to change *before* the Figma Community listing, not after. Another plugin called
   DevReady already owns that marketplace and that search box, and [LAUNCH.md](LAUNCH.md) is right that the
   listing name is not freely renameable afterwards. Interim hygiene, which is free either way: stop using
   `Dev-Ready` as the headline in prose, write **DevReady** everywhere, and fix the GitHub About box and topics
   (`./scripts/setup-github-meta.sh` — still not run as of 2 Dec 2026).
2. **Recommended: Frameproof** for the product, **Frameproof for Figma** for the listing, **Frameproof
   Studio** for the web app — with the internal identifiers left alone (see the checklist: the plugin data
   namespace and every `localStorage` key must keep the old string, or people's saved work disappears).
   `docs/PRODUCT.md` §2 has the rules the pick was made against, and §4 makes the rename the first item because
   the listing, the OG card, the domain and the About box are all generated from it.
3. **Avoid** renaming to another gate-only word (Signoff, Greenlight): the gate is
   optional and the plugin is useful without it.

Whatever you pick, one rule: **the plugin name inside Figma is the brand.** The
repository name is only a URL.

## Rename checklist

If you do rename, these are all the places that carry the name:

```bash
grep -rn "DevReady\|Dev-Ready\|devready" --include='*.md' --include='*.json' --include='*.js' --include='*.html' . \
  | grep -v node_modules
```

- `devready-plugin/manifest.json` → `"name"` (this is what Figma shows) and every
  `codegenLanguages[].label` (`DevReady · React + Tailwind`, …).
- `package.json` → `"name"`, `"description"`, bad URLs.
- `README.md`, `devready-plugin/README.md`, `docs/*.md`, `CHANGELOG.md`,
  `PRIVACY.md`, `SECURITY.md`, `CONTRIBUTING.md`.
- `devready-plugin/ui.html` → header text, `<title>`, demo data copy.
- `devready-plugin/code.js` → toasts and generated file headers/comments.
- `tests/*.js` → any test asserting the name (search before assuming).
- **Do not rename the shared plugin data namespace** (`const NS = 'devready'`).
  Changing it makes every existing file look unmarked and drops saved baselines and
  mappings. The namespace is an internal identifier, not branding.
- GitHub: repository name, About description, topics, social preview, release ZIP
  name (`scripts/zip.js`), and the Community listing if it exists.
- After the Figma Community listing exists, the plugin name is **not** freely
  renameable — decide before publishing.
