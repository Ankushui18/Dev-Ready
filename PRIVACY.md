# Privacy

There are two surfaces, and they have different guarantees. Read the one you are using.

| | **The Figma plugin** (`devready-plugin/`) | **The Web Studio** (`web/`, e.g. `…vercel.app`) |
|---|---|---|
| Server | none — it has no server, no account, no analytics and no telemetry | the app is static; `/api/*` exists only for the features below, and every one of them is optional |
| Where your design lives | in the Figma file, as it was | on your device (IndexedDB), plus whatever you deliberately share |
| Accounts | none | none |
| Tracking | none | none — no analytics, no cookies except a 10-minute CSRF state cookie during Figma OAuth |

The plugin's rule has one exception and it is the preview's, not the plugin's: Google Fonts. Both halves are
described below, and the boundary between them is enforced by tests, not by this document.

## The plugin


## Network requests

**The plugin's main code (`code.js`) makes no network requests.** Whether a font is on Google Fonts is answered by a catalog bundled inside the plugin (≈1,950 families with their weights, italics and variable-weight ranges). No lookups are sent anywhere.

The only network traffic comes from the panel's **live HTML preview**, and only for **public Google Fonts**:

| Domain | Requested by | What is sent | Why |
|---|---|---|---|
| `fonts.googleapis.com` | Preview iframe | A public Google Fonts family and weights from the bundled catalog, e.g. `css2?family=Inter:wght@500` | So the preview renders in the design's typeface |
| `fonts.gstatic.com` | Preview iframe | Requests for the font files that stylesheet references | Same |

- **Never sent:** private, commercial or system font names (e.g. an in-house brand font), layer names, text, images, colors, variables, comments, file names/keys, user names or any other design data. A family is only ever requested if it exists in the public Google Fonts catalog.
- **Turn it off:** ⋯ → **Load Google Fonts in preview**. With it off, the preview makes no requests at all and uses fallback fonts (or fonts you uploaded).
- The preview is also locked down by a Content-Security-Policy: no scripts, no images or requests to other hosts, no forms. Even if a design contained hostile text, the preview could not contact any other server.
- Like any web request, Google receives your IP address and a user agent when the preview loads a font.

**Generated code:** HTML and React output contain a Google Fonts `<link>`/`@import` for Google-hosted fonts. When *you* open that code in a browser, the browser fetches the fonts from Google. Remove the link if you self-host fonts.

**How this is verified** (on every commit, see `npm test` and `npm run test:browser`):
- the code engine runs with a recording `fetch`, and the test fails if it makes **any** request;
- the generated code must link Inter and a variable Space Grotesk weight, and must **not** contain the private font `Acme Internal Display` or `SF Pro` in any Google URL;
- `code.js` must not reference `fetch`, XMLHttpRequest, WebSocket, sendBeacon or EventSource, and the manifest may only allow the two Google Fonts domains;
- in Chromium, the real panel renders a hostile document in the preview. The test fails if a script or `onerror` handler runs, if a request goes to any other host, or (in offline mode) if any font request is made.

## What DevReady stores

**In the Figma file** (shared plugin data, namespace `devready`). This is visible to anyone who can open the file, and readable by other plugins:

| Key | Stored on | Contents |
|---|---|---|
| `status`, `note`, `at` | The ready frame/section | Status type, the handoff note, and a timestamp. No user names. Only written when the DevReady flag is used instead of Figma's native status |
| `baseline:*` | The ready frame | Change-tracking snapshot used for "before → after": layer IDs, the first 40 characters of each layer name, hashes, and compact values per layer: position, size, fill/stroke colors, radius, effects, layout/padding, font, and **the first 80 characters of each text layer**. No images. It only contains what is already in this file, and is split into chunks under Figma's 100 kB entry limit. (Snapshots saved by v1.0 contain hashes only.) |
| `map:*` | File root | Component → code mappings you created (component name, import path) |
| dev resources | The layer | Links you added |
| redlines | Locked measurement layers on the page | Spacing labels you asked to draw (Design Mode only) |
| canvas notes | Locked note layers on the page | The annotation text you wrote, and the ID of the annotated layer |

**On your device only** (Figma `clientStorage`, not shared):
- Plugin settings: unit, language, gate on/off, preview fonts on/off.
- **Uploaded font files.** If you add custom fonts for the preview, they stay on your machine and are only embedded in code you export.

**Native Figma data** the plugin writes when you ask it to: Ready for dev status, annotations, measurements.

## Removing data

- **Change tracking:** clearing a frame's status removes its snapshot, and **Changes → Clear** deletes it without touching the status. **Mark as reviewed** replaces it with the current design.
- **Who can read it:** the snapshot is shared plugin data, so it is part of the file. Anyone with edit access to the file, and any other plugin running on it, can read it. The panel says this next to the Changes section, and there is no way for a plugin to make that data private to one person — if a confidential design must not be snapshotted, clear the snapshot when you are done.
- **Canvas notes:** ⋯ → Remove canvas notes on page.
- **Local data:** remove the plugin from Figma (Plugins → Manage plugins).

## The Web Studio

The Studio is a static site: opening it sends nothing anywhere except the Google Fonts stylesheet the preview
needs, and it sets no cookies. The `/api/*` routes exist for four features, each of which you start explicitly.
Nothing here runs in the background, and there is no account to correlate it with.

| Feature | What leaves the device | Where it is stored | How it ends |
|---|---|---|---|
| **Encrypted share link** (`/api/handoff`) | the ciphertext, never the plaintext — the key travels in the link's `#` fragment, which a server never receives | the store's configured backend (Supabase/Postgres or Redis; in dev, memory only) with a 1–30 day TTL | the TTL, or opening the link and choosing revoke |
| **Shared team workspace** (`/api/project`) | a *projection* of the screens: structure, tokens, annotations. Layer-tree-only by design — the 2× PNG backdrops, `previewHtml`, `history[].rootSnapshot` and `assets[].dataUrl` stay on your device (a 400 kB screen projects to about 1 kB, which is the point) | one row per workspace, keyed by an 11-character id, with a revision number; presence is kept on a separate key for 45 minutes | **90 days without a write** refreshes it, or `DELETE` with the edit token — after which the id 404s |
| **Import from Figma** (`/api/figma-auth`) | the OAuth round-trip: a CSRF state cookie (`HttpOnly; SameSite=Lax; Secure; Max-Age=600`, cleared on the callback) and, afterwards, Figma API calls for the file you named | your token lives in *your* browser (`localStorage`/`sessionStorage`, keys `devready-figma-*-v1`). A Personal Access Token never touches this server at all | remove it in the import panel; revoke it in Figma |
| **MCP server** (`/api/mcp`) | whatever your agent asks for, from a workspace or bundle you registered | tokens you register are stored server-side so a remote agent can authenticate | delete the token in the panel |

Two things are counted, because a free multi-tenant endpoint has to be:

- **Rate limits.** `devready:rl:<route>:<ipHash>:<window>` — the key holds a *hash* of the IP address, not the
  address, and each row expires a few seconds after its window closes. There is no IP log to keep.
- **Counters** (`devready:metric:<name>`) — integers such as "how many workspaces were created", read back by
  `/api/health`. They are not per-person and there is nothing to join them to.

Server logs are structured, redact secrets, and carry a per-request id; the shared projection never contains
rasters or the text of a snapshot's history because those fields are dropped on the client **and** re-dropped by
the server rather than trusted. On-device the Studio keeps screens in IndexedDB (with a `localStorage` fallback),
your panel settings and the last screen you were looking at, plus the `devready-shared-project-*` record of any
workspace you joined. Clearing site data removes all of it, and deleting a screen in the app removes it from
storage on the spot.

Questions: open an issue at https://github.com/Ankushui18/Dev-Ready/issues.
