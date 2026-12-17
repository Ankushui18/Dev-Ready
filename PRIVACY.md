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
| **Encrypted share link** (`/api/handoff`) | the ciphertext plus the link's own bookkeeping: an id, a TTL, a view counter and the audit entries below. The content key travels in the link's `#` fragment, which a server never receives, so **what is secret is the design — not the fact that a link exists, when it was opened, or from roughly where**. A client without WebCrypto (an older browser or plugin host) may upload `enc: false` plaintext, which the server stores as it is told; the panel says so before it does | the store's configured backend (Supabase/Postgres or Redis; in dev, memory only) with a 1–30 day TTL | the TTL, or opening the link and choosing revoke — and if the store refuses that delete, the app says so with a 502 rather than printing "revoked" |
| **Shared team workspace** (`/api/project`) | a *projection* of the screens: structure, tokens, annotations. Layer-tree-only by design — the 2× PNG backdrops, `previewHtml`, `history[].rootSnapshot` and `assets[].dataUrl` stay on your device (a 400 kB screen projects to about 1 kB, which is the point) | one row per workspace, keyed by an 11-character id, with a revision number; presence is kept on a separate key for 45 minutes | **90 days without a write** refreshes it, or `DELETE` with the edit token — after which the id 404s |
| **Import from Figma** (`/api/figma-auth`) | the OAuth round-trip: a CSRF state cookie (`HttpOnly; SameSite=Lax; Secure; Max-Age=600`, cleared on the callback) and, afterwards, Figma API calls for the file you named | your token lives in *your* browser only (keys `devready-figma-*-v1`) — in `sessionStorage` alone when **Keep this token for this session only** is on, for both a pasted token and an OAuth sign-in including its refresh token. A Personal Access Token never touches this server at all | remove it in the import panel; revoke it in Figma |
| **Team Sync** (`/api/sync`) | the room's thread: status changes and comments, each with the display name the sender typed | one JSON record per room, plain text (**not encrypted the way a share link is**), for 30 days, refreshed on every write | 30 days without a write, or clearing the site data of everyone in the thread — there is no delete endpoint for a room |
| **MCP server** (`/api/mcp`) | whatever your agent asks for, from a workspace or bundle you registered | tokens you register are stored server-side so a remote agent can authenticate. A *published* context is stored too — up to 2 MB of design tree plus agent prompt text, **unencrypted**, for 7 days, readable by anyone holding the id | delete the token or the publish in the panel |

Three things are counted, because a free multi-tenant endpoint has to be (this list used to say "two" while carrying three bullets):

- **Rate limits.** `devready:rl:<route>:<ipHash>:<window>` — the key holds a digest of the IP address, not the
  address, and each row expires a few seconds after its window closes.
- **Per-link audit entries.** Opening a share link appends `{ action, at, ipHash }` to that link's own record,
  capped at a few dozen events and expiring with the link, so the owner can see that a link was opened and how
  many times. The stored value is a 10-character digest. Read it honestly: **an IPv4 address is 4.3 billion
  values**, so a plain digest is not a pseudonym — anyone who has the record and the time can enumerate it back.
  Set `DEVREADY_IP_SALT` and the digest becomes an HMAC, which needs the deployment's secret to reverse. There is
  no separate access log: these entries are the record, and they are deleted with the link.
- **Counters** (`devready:metric:<name>`) — integers such as "how many workspaces were created", read back by
  `/api/health`. They are not per-person and there is nothing to join them to.

Server logs are structured, redact secrets, and carry a per-request id; the shared projection never contains
rasters or the text of a snapshot's history because those fields are dropped on the client **and** re-dropped by
the server rather than trusted. On-device the Studio keeps screens in IndexedDB (with a `localStorage` fallback),
your panel settings and the last screen you were looking at, plus the `devready-shared-project-*` record of any
workspace you joined. Clearing site data removes all of it, and deleting a screen in the app removes it from
storage on the spot. The error boundary's "Reset local cache" button is the one place that deletes any of it, it
asks first, and it clears only the scopes it names — design data does not sign you out of Figma.

### Team Sync has no accounts, so the room id is the credential

Whoever can name a room can post in it. That is a design decision, not an oversight — there is nothing else to
authorise against — and it has three consequences worth stating:

- **Room ids are random by construction.** A room derived from a screen's name (`scr-design-1`) was enumerable, and
  the same string ships in exported code, READMEs and ZIPs. Rooms for local screens now end in a per-device random
  salt (`makeSyncRoomId`), and `/api/sync` refuses to *create* a room whose last segment is shorter than the
  shortest id this product generates for anything (11 characters — a share code). Rooms that already existed keep
  working: their records are in the store, and there is no way to hand their owner a new one.
- **An author name is a label, never an identity.** `author` is free text the sender types, trimmed of control
  characters and cut at 48. Nothing verifies it. "Priya marked this done" means "someone calling themselves Priya".
- **A team thread is not encrypted.** Unlike a share link, the server holds the room's comments, statuses and
  timestamps in readable JSON for 30 days and can read them. Do not put secrets in a comment.

Questions: open an issue at https://github.com/Ankushui18/Dev-Ready/issues.
