# SEO & Discoverability

Guidelines for making **DevReady** discoverable while keeping all branding independent
and trademark-safe (never using third-party product trademarks as our own brand name).

## 1. Repository & Site Metadata

Run `./scripts/setup-github-meta.sh` once with your own `gh auth login` to apply:

- **Description:** "Independent design-to-code inspection & handoff workspace: redlines, 12-target codegen, Live Preview, W3C design tokens, WCAG checks, MCP server, and offline PWA."
- **Topics:** `design-handoff`, `design-to-code`, `design-tokens`, `dtcg`, `codegen`, `react`, `tailwindcss`, `vue`, `svelte`, `swiftui`, `jetpack-compose`, `flutter`, `accessibility`, `pwa`, `mcp`, `wcag`, `ui-inspector`, `developer-tools`, `non-commercial`.
- **Web Studio URL:** `https://devready-studio.vercel.app/`
- **Docs URL:** `https://ankushui18.github.io/Dev-Ready/`

## 2. Target Search Phrases (Independent Brand-Safe)

Primary:
- `DevReady Studio` / `DevReady Inspect`
- `design-to-code handoff workspace`
- `design spec inspector web app`
- `W3C DTCG design token generator`

Secondary:
- `hover-to-measure redlines web`
- `design handoff MCP server`
- `UI to React Tailwind SwiftUI Compose Flutter codegen`
- `offline design handoff PWA`

## 3. Setup Checklist

Status as of **2 December 2026** — checked against GitHub and the live deployment rather than assumed.
The unchecked items below are the whole gap between "good metadata" and being findable.

- [ ] **Run `./scripts/setup-github-meta.sh` from your machine.** Not done: `gh api repos/Ankushui18/Dev-Ready`
      returns `description: null` and `topics: []`. It has to be you — an installation token (CI, and this
      agent's GitHub connection) gets `403 Resource not accessible by integration` on repository metadata.
- [ ] **Enable GitHub Pages** (the script does it). Not done: `has_pages: false`, the Pages API 404s, so the
      `https://ankushui18.github.io/Dev-Ready/` link in the README and in `LAUNCH.md`'s listing copy is a 404
      today and `docs/sitemap.xml` describes a site that does not exist. Turn it on or repoint the links.
- [ ] Verify OpenGraph card at `https://devready-studio.vercel.app/og-card.png` — and shrink it: the file is
      **766 kB** and doubles as the PWA screenshot, so every unfurl and every install pays for it once.
      Regenerate it after the name is settled ([PRODUCT.md](PRODUCT.md) §2).
- [ ] Submit `https://ankushui18.github.io/Dev-Ready/sitemap.xml` in Google Search Console — and the app's own
      `https://devready-studio.vercel.app/sitemap.xml` (added 2 Dec 2026; `web/public/robots.txt` had no
      `Sitemap:` line before that). Two domains with different pages, so two properties and two submissions, not
      a canonical conflict.
- [x] Structured data on the app: `SoftwareApplication` + `WebSite` JSON-LD in `web/index.html` (2 Dec 2026),
      carrying the feature list long-tail queries actually match. No `FAQPage` node on purpose — that markup has
      to describe text a visitor can read, which waits for the prerendered landing page in [PRODUCT.md](PRODUCT.md) §5.
      `web/tests/regression.mjs` pins all three files, and fails if the sitemap ever lists a share link.
- [ ] Keep the independent non-affiliation notice visible in the README and Security & Privacy modal.
