#!/usr/bin/env python3
"""
DevReady Web Studio — Real Browser Playwright E2E Suite

Serves the built `web/dist` bundle over localhost and verifies real Chromium
rendering, interactions, accessibility, security sandboxing, and mobile layout:
  1. Workspace Home + compact `+ Import` dropdown popover + Import modal focus trap & Escape
  2. Enter Inspect Editor + Layer Tree + Tokens / Assets / Code tabs + Variables Table modal
  3. Live Interactive Code Preview (Design <-> Sandboxed HTML/CSS, live edit, Reset, XSS proof)
  4. Share Modal (24h/7d/30d TTL & burn-after-N view limits + Escape close)
  5. Compare / Pixel-Diff QA Overlay mode activation
  5b. Keyboard traversal: Tab moves focus outside the canvas and cycles layers inside it, a focused
      <select> is never a canvas shortcut, and the shortcuts modal's opt-out persists (A-01/A-02)
  6. Mobile (390x844) slide-over Layers / Inspect drawer toggle & backdrop dismissal
  7. Webfonts: every css2 request the running app sends names a hosted family at a published weight,
     the canvas renders with the design's family, and the handed-over HTML fetches what its CSS names
  8. PWA manifest, service worker precache & a true offline reload
  9. Zero uncaught JavaScript page errors across the entire flow
"""

from __future__ import annotations

import functools
import http.server
import pathlib
import re
import socketserver
import base64
import gzip
import json
import sys
import threading
from urllib.parse import parse_qs, unquote_plus, urlparse

from playwright.sync_api import sync_playwright

WEB_DIR = pathlib.Path(__file__).resolve().parent.parent
DIST_DIR = WEB_DIR / "dist"


class QuietSpaHandler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".webmanifest": "application/manifest+json",
        ".js": "application/javascript",
        ".mjs": "application/javascript",
        ".svg": "image/svg+xml",
    }

    def log_message(self, format: str, *args: object) -> None:  # noqa: A002
        return

    def do_GET(self) -> None:
        # SPA fallback for /inspect or /s/:id
        req_path = self.path.split("?", 1)[0]
        target = DIST_DIR / req_path.lstrip("/")
        if req_path != "/" and not target.exists():
            self.path = "/index.html"
        super().do_GET()


class ThreadingSpaServer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


def load_font_catalog() -> dict[str, int]:
    """Google's catalog as {lowercased family: weight bitmask}, read from the file the app bundles.

    The web engine builds its <link> URLs from exactly this table (web/src/data/googleFontsCatalog.ts,
    vendored from the plugin by `npm run sync:fonts`), so the browser test can check the URLs the
    running app asked for against the same source of truth: a family in a request must be hosted, and
    every weight must be one that family publishes. Parsed here rather than imported so the test stays
    a plain script — the record format is `family|category|base36 bitmask|min-max` per `;`-row, with
    bits 0-8 the upright 100..900 weights and bits 9-17 the italics."""
    src = (WEB_DIR / "src" / "data" / "googleFontsCatalog.ts").read_text(encoding="utf-8")
    literal = re.search(r"export const GOOGLE_FONTS_CATALOG = '([^']*)'", src)
    assert literal, "could not read GOOGLE_FONTS_CATALOG — did the catalog file change shape?"
    out: dict[str, int] = {}
    for row in literal.group(1).split(";"):
        if not row:
            continue
        parts = row.split("|")
        out[parts[0].lower()] = int(parts[2], 36) if len(parts) > 2 else 0
    return out


def check_css2_url(url: str, catalog: dict[str, int], where: str) -> list[str]:
    """Asserts one css2 request is a URL Google can answer, returning the family names it carries.

    Names come back as the URL spelled them, so a caller can assert a design's family is present;
    the dedupe check below is case-insensitive, because that is how a browser matches families.

    This is the whole point of the font fix: `css2` never errors on a family it does not host or a
    weight it does not publish, it answers *without* that face, so a bad request looks like a font
    that silently failed to load. Checked from the request the browser actually sent.
    """
    query = parse_qs(urlparse(url).query, keep_blank_values=True)
    families = query.get("family", [])
    assert families, f"{where}: css2 request with no family= param: {url}"
    assert len(families) <= 10, f"{where}: more than 10 families in one request ({len(families)}): {url}"
    assert re.search(r"[?&]display=swap(?:&|$)", url), f"{where}: request does not ask for font-display:swap: {url}"
    seen: set[str] = set()
    names: list[str] = []
    for entry in families:
        name = unquote_plus(entry.split(":", 1)[0]).strip()
        spec = entry.split(":", 1)[1] if ":" in entry else ""
        assert name, f"{where}: empty family in {url}"
        key = name.lower()
        assert key not in seen, f"{where}: {name!r} requested twice in one URL: {url}"
        seen.add(key)
        names.append(name)
        mask = catalog.get(key)
        assert mask is not None, (
            f"{where}: the app asked Google Fonts for {name!r}, which it does not host — a request "
            f"that names an unhosted family comes back without it and the text falls back in silence: {url}"
        )
        axis = spec.split("@", 1)[1] if "@" in spec else ""
        if spec.startswith("ital,"):
            asked = [(int(w), it == "1") for it, w in re.findall(r"(\d),(\d{3})", axis)]
        else:
            asked = [(int(w), False) for w in re.findall(r"\d{3}", axis)] or [(400, False)]
        for weight, italic in asked:
            assert weight % 100 == 0 and 100 <= weight <= 900, f"{where}: {name} asked for off-ladder weight {weight}: {url}"
            bit = (9 if italic else 0) + weight // 100 - 1
            assert mask & (1 << bit), f"{where}: {name} does not publish {weight}{' italic' if italic else ''}, so css2 would answer without it: {url}"
    return names


def start_dist_server() -> tuple[ThreadingSpaServer, str]:
    if not (DIST_DIR / "index.html").exists():
        raise RuntimeError(f"Missing {DIST_DIR / 'index.html'} — run `npm --prefix web run build` first.")
    handler = functools.partial(QuietSpaHandler, directory=str(DIST_DIR))
    httpd = ThreadingSpaServer(("127.0.0.1", 0), handler)
    port = httpd.server_address[1]
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    return httpd, f"http://127.0.0.1:{port}"


FONT_FAILURES: list[str] = []


def build_handoff_code() -> str:
    """A `DEVREADY1:` code shaped like the bridge plugin's Copy-for-Web payload (lean: no PNG preview,
    no assets), gzipped + base64url — the same bytes a user pastes after leaving Figma."""
    bundle = {
        "version": 1,
        "id": "figma-handoff-checkout",
        "name": "Handoff Checkout",
        "fileName": "Handoff check",
        "pageName": "Page 1",
        "status": "ready",
        "source": "figma-plugin",
        "pluginVersion": "2.4.0",
        "width": 320,
        "height": 180,
        "backgroundColor": "#FFFFFF",
        "tokens": [{"name": "--color-ink", "category": "color", "value": "#111827"}],
        "assets": [],
        "root": {
            "id": "root",
            "name": "Handoff Checkout",
            "type": "FRAME",
            "x": 0,
            "y": 0,
            "width": 320,
            "height": 180,
            "fills": [{"type": "SOLID", "color": "#FFFFFF"}],
            "children": [
                {
                    "id": "title",
                    "name": "Heading / 24",
                    "type": "TEXT",
                    "x": 20,
                    "y": 24,
                    "width": 240,
                    "height": 30,
                    "text": "Handed over from Figma",
                    "typography": {"fontFamily": "Manrope", "fontWeight": 700, "fontSize": 24, "lineHeight": 30},
                    "fills": [{"type": "SOLID", "color": "#111827"}],
                }
            ],
        },
    }
    raw = gzip.compress(json.dumps(bundle, separators=(",", ":")).encode("utf-8"), 6)
    return "DEVREADY1:" + base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def note_font_failure(req) -> None:
    """Records a Google Fonts request the page could not finish.

    A `srcdoc` iframe (the live preview, the standalone viewer) is destroyed the moment its modal
    closes, and Chromium then reports every request still in flight inside that frame as a failure —
    `net::ERR_ABORTED`, which says nothing about the app. What the live pane must fetch is checked
    structurally from its own srcdoc below, so an abort is ignored only outside the main frame: a
    face the studio document itself never loaded is still the signal it was meant to be.
    """
    if "fonts.g" not in req.url:
        return
    aborted = (req.failure or "").startswith("net::ERR_ABORTED")
    main_frame = req.frame is not None and req.frame is req.frame.page.main_frame
    if aborted and not main_frame:
        return
    where = req.frame.url if req.frame is not None else "?"
    FONT_FAILURES.append(f"{req.url} (in {where})")


def run_suite() -> None:
    httpd, base_url = start_dist_server()
    page_errors: list[str] = []
    checks: list[str] = []

    def done(message: str) -> None:
        # Announce and count in one place. The total in the summary line had already drifted from the
        # assertions in this file — a check count nobody can verify is a badge, not evidence.
        checks.append(message)
        print(f"  \u2713 {message}")
    catalog = load_font_catalog()
    font_requests: list[str] = []
    font_failures = FONT_FAILURES  # the request listener above appends to this same list

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            context = browser.new_context(viewport={"width": 1366, "height": 860})
            page = context.new_page()
            page.on("pageerror", lambda err: page_errors.append(str(err)))
            page.on("request", lambda req: font_requests.append(req.url) if "fonts.googleapis.com/css2" in req.url else None)
            page.on("requestfailed", note_font_failure)

            # Stub external Google Fonts & API calls so CI stays 100% deterministic
            page.route("https://fonts.googleapis.com/**", lambda route: route.fulfill(status=200, body=""))
            page.route("https://fonts.gstatic.com/**", lambda route: route.fulfill(status=200, body=b""))
            page.route(
                "**/api/figma-auth?action=status",
                lambda route: route.fulfill(
                    status=200,
                    content_type="application/json",
                    body='{"oauthConfigured":false,"scopes":"files:read","callbackUrl":"https://devready-studio.vercel.app/api/figma-auth?action=callback"}',
                ),
            )
            page.route(
                "**/api/sync**",
                lambda route: route.fulfill(
                    status=200,
                    content_type="application/json",
                    body='{"room":"demo","status":null,"updatedAt":null,"updatedBy":null,"comments":[],"backend":"memory"}',
                ),
            )

            print("\nDevReady Web Studio — Real Browser Playwright E2E\n")

            # 1. Workspace Home + compact + Import dropdown + TransferModal focus trap
            page.goto(base_url, wait_until="networkidle")
            page.locator(".ws-card").first.wait_for(state="visible", timeout=10000)
            assert page.locator(".ws-card").count() >= 3, "Expected demo screen cards on Workspace Home"

            import_btn = page.locator("button[aria-haspopup='dialog']").filter(has_text="Import").first
            import_btn.click()
            pop = page.locator(".ws-import-pop")
            pop.wait_for(state="visible", timeout=5000)

            pop.locator(".ws-pop-item").first.click()
            import_dialog = page.locator("[role='dialog'][aria-label='Import from Figma']")
            import_dialog.wait_for(state="visible", timeout=5000)
            assert "Session only" in import_dialog.inner_text() or "Remember token" in import_dialog.inner_text()

            # Verify Escape closes the modal cleanly
            page.keyboard.press("Escape")
            import_dialog.wait_for(state="hidden", timeout=5000)

            # Security & Privacy Trust modal
            page.locator("button[aria-label='Security and privacy']").click()
            trust_dialog = page.locator("[role='dialog'][aria-label='Security and privacy architecture']")
            trust_dialog.wait_for(state="visible", timeout=5000)
            # The pillar has to name what the client really does. This line used to assert the panel contained
            # "Zero-Knowledge Share Encryption" — a claim /api/handoff does not support, since it keeps a link's
            # name, permissions, view count and one audit entry per open in plaintext. A test that pins a slogan
            # cannot fail while the slogan is wrong; it fails only when somebody edits the copy.
            trust_text = trust_dialog.inner_text()
            assert "Encrypted in your browser, before upload" in trust_text
            assert "AES-256-GCM" in trust_text
            assert "zero-knowledge" not in trust_text.lower(), "the panel may not claim zero-knowledge"
            assert "end-to-end encrypted" not in trust_text.lower(), "the server is an endpoint that stores ciphertext"
            page.keyboard.press("Escape")
            trust_dialog.wait_for(state="hidden", timeout=5000)
            done("Workspace Home, compact + Import popover, Import & Security/Privacy modals")

            # 2. Enter Inspect Editor + Layer Tree + Tokens / Variables Table / Assets / Code
            page.locator(".ws-card").first.click()
            page.locator("[role='tree'][aria-label='Layer hierarchy']").wait_for(state="visible", timeout=10000)
            page.locator(".floating-panel.right-panel").wait_for(state="visible", timeout=5000)

            # Tokens tab -> Variables table modal -> Escape
            page.locator(".p-tab").filter(has_text="Tokens").click()
            page.locator("button").filter(has_text="Token Pack (.zip)").wait_for(state="visible", timeout=5000)
            page.locator("button").filter(has_text="Variables table").click()
            vars_dialog = page.locator("[role='dialog'][aria-label='Variables table']")
            vars_dialog.wait_for(state="visible", timeout=5000)
            assert vars_dialog.locator("button").filter(has_text="Export Token Pack (.zip)").is_visible()
            page.keyboard.press("Escape")
            vars_dialog.wait_for(state="hidden", timeout=5000)

            # Assets tab -> Dev Starter Pack
            page.locator(".p-tab").filter(has_text="Assets").click()
            page.locator(".starter-pack-card").wait_for(state="visible", timeout=5000)

            # Code tab
            page.locator(".p-tab").filter(has_text="Code").click()
            page.locator(".code-well.full").wait_for(state="visible", timeout=5000)
            done("Inspect Editor, Layer Tree, Tokens/Variables Table, Assets & Code tabs")

            # 3. Live Interactive Code Preview (Design <-> Sandboxed HTML/CSS + XSS isolation)
            page.locator(".p-tab").filter(has_text="Inspect").click()
            page.locator(".live-preview-pill").click()
            pg_dialog = page.locator(".pg-modal-live")
            pg_dialog.wait_for(state="visible", timeout=10000)

            iframe = pg_dialog.locator("iframe.pg-live-iframe")
            iframe.wait_for(state="visible", timeout=5000)
            sandbox_attr = iframe.get_attribute("sandbox")
            assert sandbox_attr == "", f"Expected empty sandbox='', got {sandbox_attr!r}"

            # Edit HTML live with a malicious script attempt -> must mark Edited & never execute script
            html_box = pg_dialog.locator("textarea[aria-label='Editable live HTML']")
            html_box.fill('<div class="e2e-check" onclick="window.__xss=1"><script>window.__xss=1</script>Live Edited</div>')
            assert "Edited" in pg_dialog.locator(".pg-pane-tag.is-live").inner_text()
            assert pg_dialog.locator("button").filter(has_text="Reset").is_visible()
            assert page.evaluate("Boolean(window.__xss)") is False, "XSS escaped sandbox!"

            pg_dialog.locator("button").filter(has_text="Reset").click()
            page.keyboard.press("Escape")
            pg_dialog.wait_for(state="hidden", timeout=5000)
            done("Live Interactive Code Preview (Split view, sandbox='', live edit, Reset & XSS proof)")

            # 4. Share Modal + Expiry / Burn-After-N View Limits
            page.locator(".btn-figma-dev-green").filter(has_text="Share").click()
            share_dialog = page.locator("[role='dialog'][aria-label='Share screen']")
            share_dialog.wait_for(state="visible", timeout=5000)
            share_text = share_dialog.inner_text()
            assert "24h" in share_text and "30d" in share_text and "View limit" in share_text
            page.keyboard.press("Escape")
            share_dialog.wait_for(state="hidden", timeout=5000)
            done("Share Modal (24h/7d/30d expiry & burn-after-N view limits)")

            # 5. Compare / Pixel-Diff QA Overlay Mode
            compare_btn = page.locator("button").filter(has_text="Compare").first
            compare_btn.click()
            page.locator("button").filter(has_text="Diff").first.wait_for(state="visible", timeout=5000)
            page.locator("button").filter(has_text="Inspect").first.click()
            done("Compare / Pixel-Diff QA overlay mode")

            # 5b. Keyboard traversal and the shortcut hijack (A-01/A-02), measured in the engine.
            #     Every case below pairs a *negative* assertion (the app must leave this key alone) with a
            #     *positive control* (the same key still drives the canvas when nothing owns it). Without the
            #     control, a handler that simply never ran would pass the whole section, which is exactly the
            #     kind of green that hides a regression.
            def zoom_label():
                return page.evaluate(
                    "() => document.querySelector('.zoom-menu-btn span')?.textContent || null"
                )

            def install_kbd_probe():
                # A bubble-phase window listener that reports the verdict the app reached. The subtle part is
                # *when* it reads it: the app's own handler is re-registered on every selection change (it is in
                # the effect's dependency list), so it can easily end up added AFTER this one, and a synchronous
                # read of e.defaultPrevented then reports false for a key the app did consume. Three CI failures
                # came from that, not from the product. Reading the flag after the dispatch has finished is the
                # only version that tells the truth, because the event object keeps its state.
                page.evaluate(
                    """() => {
                        window.__kbd = [];
                        window.addEventListener('keydown', (e) => {
                            const a = document.activeElement;
                            const snap = {
                                key: e.key,
                                tag: e.target.tagName,
                                // focus is sampled at keydown, which is the question "who owned this key"
                                active: a && a.getAttribute('data-canvas-focus-root') !== null ? 'CANVAS' : (a ? a.tagName : 'none')
                            };
                            setTimeout(() => {
                                snap.prevented = e.defaultPrevented;
                                window.__kbd.push(snap);
                            }, 0);
                        });
                    }"""
                )

            def last_kbd():
                # One round-trip, so the setTimeout(0) above has run for the key that was just pressed.
                return page.evaluate(
                    "() => new Promise((r) => setTimeout(() => r(window.__kbd.at(-1) || null), 80))"
                )

            install_kbd_probe()
            page.locator(".zoom-menu-btn").wait_for(state="visible", timeout=10000)

            # --- positive control: with nothing focused, the canvas shortcuts really do fire.
            page.evaluate("() => document.activeElement?.blur()")
            page.keyboard.press("1")
            page.wait_for_function("() => document.querySelector('.zoom-menu-btn span')?.textContent === '100%'", timeout=5000)
            page.keyboard.press("=")
            page.wait_for_function(
                "() => parseInt(document.querySelector('.zoom-menu-btn span').textContent, 10) > 100", timeout=5000
            )
            done("Canvas shortcuts fire when no control owns the keyboard (positive control)")

            # --- A-01: Tab on the document moves FOCUS. Before the fix the handler treated "not a button,
            #     anchor or contenteditable" as "canvas owns Tab", and the document satisfies that — so Tab was
            #     preventDefault()-ed, the *selection* moved, and a keyboard-only visitor could never reach the
            #     studio's controls.
            selection_before = page.evaluate(
                "() => document.querySelector('.tree-row.selected .tree-name')?.textContent || null"
            )
            page.evaluate("() => document.activeElement?.blur()")
            page.keyboard.press("Tab")
            step = last_kbd()
            assert step["prevented"] is False, (
                f"Tab with focus on the document was swallowed by the canvas shortcut (A-01): {step}"
            )
            assert page.evaluate("() => document.activeElement !== document.body"), (
                "the first Tab landed nowhere: the UI is still unreachable without a mouse"
            )
            assert page.evaluate(
                "() => document.querySelector('.tree-row.selected .tree-name')?.textContent || null"
            ) == selection_before, "Tab moved the layer selection instead of focus"
            done("Tab on the document moves focus, not the canvas selection (A-01)")

            # --- A-01, other half: inside the canvas the Figma behaviour has to survive, or the fix is a
            #     removal. Two earlier versions of this check failed in CI, and both failures were the test's
            #     fault rather than the product's: it demanded preventDefault on the artboard *root* (clicking
            #     the canvas calls onSelect(bundle.root.id), and a root has no siblings to cycle), then on a
            #     layer that happened to have no children. So nothing below is assumed. The tree is measured
            #     first and the check only runs against a container the file actually provides — a container
            #     row that is expanded and has at least two rendered children, which is precisely the shape
            #     where Enter and Tab have defined behaviour.
            canvas_root = page.locator("[data-canvas-focus-root]").first
            canvas_root.click(position={"x": 6, "y": 6})
            assert page.evaluate(
                "() => document.activeElement?.getAttribute('data-canvas-focus-root') !== null"
            ), "the canvas viewport is not focusable by click, so canvas navigation has no scope to live in"

            plan = page.evaluate(
                """() => {
                    const rows = [...document.querySelectorAll('.tree-row')];
                    const depth = (r) => parseInt(r.style.paddingLeft, 10) || 0;
                    const name = (r) => r.querySelector('.tree-name')?.textContent || '';
                    for (let i = 0; i < rows.length; i++) {
                        const d = depth(rows[i]);
                        const kids = [];
                        for (let j = i + 1; j < rows.length && depth(rows[j]) > d; j++) {
                            if (depth(rows[j]) === d + 14) kids.push(name(rows[j]));
                        }
                        if (kids.length >= 2) return { index: i, container: name(rows[i]), kids: kids.slice(0, 2) };
                    }
                    return null;
                }"""
            )
            assert plan, "the layer tree shows no expanded container with two children, so sibling cycling cannot be measured"
            # Clicked on the name, not the row's centre: a row also carries a caret button and, once selected,
            # trailing action buttons, and Playwright clicks the middle of whatever box it is handed.
            page.locator(".tree-row").nth(plan["index"]).locator(".tree-name").click()
            assert page.evaluate(
                "() => document.querySelector('.tree-row.selected .tree-name')?.textContent || null"
            ) == plan["container"], f"selecting the tree row named {plan['container']!r} did not make it the selection"

            canvas_root.evaluate("el => el.focus()")
            page.keyboard.press("Enter")
            step = last_kbd()
            assert step["prevented"] is True, (
                f"Enter inside the canvas no longer steps into the children of {plan['container']!r}: {step}"
            )
            entered = page.evaluate(
                "() => document.querySelector('.tree-row.selected .tree-name')?.textContent || null"
            )
            assert entered == plan["kids"][0], (
                f"Enter stepped to {entered!r} instead of the container's first child {plan['kids'][0]!r}"
            )
            page.keyboard.press("Tab")
            step = last_kbd()
            assert step["prevented"] is True, (
                f"Tab did not cycle the children of {plan['container']!r} even though it has {plan['kids']}: {step}"
            )
            assert page.evaluate(
                "() => document.activeElement?.getAttribute('data-canvas-focus-root') !== null"
            ), "Tab was consumed by the canvas but focus escaped it anyway"
            cycled = page.evaluate(
                "() => document.querySelector('.tree-row.selected .tree-name')?.textContent || null"
            )
            assert cycled == plan["kids"][1], f"Tab cycled to {cycled!r} instead of the next sibling {plan['kids'][1]!r}"
            done("Enter steps into a child and Tab cycles siblings, both only inside the canvas")

            # --- A-01: a <select> is a typing domain. The shipped guard named two tags with `instanceof`, so a
            #     focused select fell straight through and the letters that jump between options also zoomed the
            #     canvas. Injected rather than found: the studio renders PopoverSelect today, and the guard has to
            #     hold for the native control it will meet next.
            page.evaluate(
                """() => {
                    const sel = document.createElement('select');
                    sel.id = 'kbd-probe-select';
                    sel.innerHTML = '<option>alpha</option><option>beta</option><option>gamma</option>';
                    document.body.append(sel);
                    sel.focus();
                }"""
            )
            # Wait for the smooth-view animation from the positive control to settle before treating the label
            # as a baseline, or the test would be racing its own previous keystroke.
            page.wait_for_timeout(700)
            zoom_before = zoom_label()
            for typed in ["1", "=", "-", "0", "A", "R"]:
                page.keyboard.press(typed)
                step = last_kbd()
                assert step["prevented"] is False, (
                    f"typing {typed!r} into a focused <select> reached a canvas shortcut (A-01): {step}"
                )
                assert zoom_label() == zoom_before, (
                    f"typing {typed!r} into a focused <select> moved the canvas zoom to {zoom_label()!r} (A-01)"
                )
            page.evaluate("() => document.getElementById('kbd-probe-select').remove()")
            done("Typing into a focused <select> never reaches a canvas shortcut (A-01)")

            # --- A-01: the documented off switch is a real control, it persists, and it actually passes the keys
            #     back. Asserted through zoom rather than Tab, because an open modal returns early for its own
            #     reason and would hide a dead gate.
            page.evaluate("() => document.activeElement?.blur()")
            page.keyboard.press("?")
            shortcut_dialog = page.locator("[role='dialog']").filter(has_text="Keyboard shortcuts").first
            shortcut_dialog.wait_for(state="visible", timeout=5000)
            nav_switch = shortcut_dialog.locator("[role='switch']").first
            nav_switch.wait_for(state="visible", timeout=5000)
            assert nav_switch.get_attribute("aria-checked") == "true", (
                "canvas navigation must default to on; it is the documented behaviour"
            )
            nav_switch.click()
            assert page.evaluate(
                "() => localStorage.getItem('devready-studio-keyboard-nav-v1')"
            ) == "0", "the opt-out has to survive a reload, not just the current view"
            page.keyboard.press("Escape")
            shortcut_dialog.wait_for(state="hidden", timeout=5000)
            page.wait_for_timeout(700)
            zoom_before = zoom_label()
            page.evaluate("() => document.activeElement?.blur()")
            page.keyboard.press("1")
            page.keyboard.press("=")
            assert zoom_label() == zoom_before, (
                f"the off switch did not hand the keyboard back: zoom moved to {zoom_label()!r} (A-01)"
            )
            page.keyboard.press("?")
            shortcut_dialog.wait_for(state="visible", timeout=5000)
            shortcut_dialog.locator("[role='switch']").first.click()
            page.keyboard.press("Escape")
            shortcut_dialog.wait_for(state="hidden", timeout=5000)
            assert page.evaluate(
                "() => localStorage.getItem('devready-studio-keyboard-nav-v1')"
            ) == "1", "switching canvas navigation back on must not leave it disabled for the next visit"
            page.evaluate("() => document.activeElement?.blur()")
            page.keyboard.press("1")
            page.wait_for_function("() => document.querySelector('.zoom-menu-btn span')?.textContent === '100%'", timeout=5000)
            done("Shortcuts modal exposes a persisted canvas-navigation opt-out (A-01)")

            # 5c. The studio under axe, and the focus rings that the CSS gate can only predict (E-12, A-22 … A-25).
            #
            # `tests/browser.py` runs axe against the plugin panel and, until now, exactly one rule: color-contrast.
            # That is how a product that audits other people's contrast shipped `role="tree"` with no treeitems and
            # four inputs with no focus indicator — the gate existed and was pointed at the other half of the
            # product. Here the same axe build (a root devDependency, installed by this job's `npm ci`) runs over
            # the real studio with the full A/AA tag set.
            #
            # Design content is excluded, for the same reason the panel run excludes its `.a-sw` chips: the canvas
            # and the asset thumbnails render the *user's* colours. Auditing those is a feature of this product
            # (`runA11yAudit` in lib/a11y.ts reports them in the panel); failing CI on somebody else's contrast is
            # not a regression check. Everything left over is the studio's own chrome.
            axe_path = pathlib.Path(__file__).resolve().parents[2] / "node_modules" / "axe-core" / "axe.min.js"
            assert axe_path.exists(), f"axe-core is missing at {axe_path} — this job must install the root devDependencies"
            page.add_script_tag(content=axe_path.read_text(encoding="utf-8"))
            studio_scan = page.evaluate(
                """async () => {
                  // .artboard-vector-root is the vector rendering of the *user's* layers, and it appears inside
                  // the canvas, the sibling-artboard strip and every thumbnail. axe excludes the whole subtree, so
                  // the design's own colours stop failing the studio build while the surrounding chrome stays in
                  // scope — which matters, because the chrome is exactly where this run earned its keep: the
                  // box-model pill it flagged (white on --blue, 2.99:1) was chrome, not content, and the button
                  // wrapping a thumbnail is still checked for a name even though its preview is not.
                  const exclude = [
                    ['[data-canvas-focus-root]'], ['iframe'], ['.asset-pro-svg'], ['.asset-pro-prev'],
                    ['.insp-asset-thumb'], ['.sg-asset-preview'], ['.sg-asset-card'], ['.a-sw'],
                    ['.artboard-vector-root']
                  ];
                  const root = document.getElementById('root') || document.body;
                  // `exclude` belongs on the *context*, not the options: `axe.run(root, { exclude })` parses,
                  // runs, and ignores it — which is how the exclusion above appeared to work while the design
                  // content was still being reported. The panel run has always passed it as a context.
                  const r = await axe.run({ exclude }, {
                    runOnly: { type: 'tags', values: ['wcag2a', 'wcag2aa'] },
                    resultTypes: ['violations']
                  });
                  return {
                    total: r.violations.length,
                    nodes: r.violations.flatMap(v => (v.nodes || []).map(n => ({
                      id: v.id, impact: v.impact, target: (n.target || []).join(' '), why: (n.failureSummary || '').slice(0, 180)
                    }))),
                    scanned: root.querySelectorAll('*').length
                  };
                }"""
            )
            studio_violations = studio_scan["nodes"]
            # Two liveness probes, both independent of the app's state, because "0 violations" cannot
            # distinguish a clean chrome from a scan that lost its configuration — which this run had already
            # done once: the exclusion list above was silently ignored by axe, and a green run said nothing about
            # it. (1) an unnamed <button>: axe must report `button-name`, which needs no layout maths. (2) an
            # existing visible chrome element repainted white-on-accent: axe must report it under color-contrast.
            # Every field axe returned is included in the failure text, so a disagreement explains itself instead
            # of costing another round of guessing.
            control = page.evaluate(
                """async () => {
                  const out = {};
                  const probe = document.createElement('button');
                  probe.className = 'e2e-name-probe';
                  document.body.appendChild(probe);
                  const cands = Array.from(document.querySelectorAll('#root *')).filter(e => {
                    const r = e.getBoundingClientRect();
                    return r.width > 40 && r.height > 14 && e.textContent.trim().length > 2;
                  });
                  const paint = cands[0] || null;
                  const prevStyle = paint ? paint.getAttribute('style') : null;
                  // axe serialises each node with the *shortest unique* selector it can build, which is not
                  // necessarily the class I add — so identity is carried by an id and by scope instead: the
                  // contrast probe runs with `include`, and every node it can report belongs to the probe.
                  if (paint) paint.id = 'e2e-paint-probe';
                  const ctx = { exclude: [['iframe']] };
                  const r = await axe.run(ctx, { runOnly: { type: 'tags', values: ['wcag2a', 'wcag2aa'] } });
                  const targets = v => (v.nodes || []).map(n => (n.target || []).join(' '));
                  out.buttonNameNodes = r.violations.filter(v => v.id === 'button-name').flatMap(targets);
                  out.contrastViolations = r.violations.filter(v => v.id === 'color-contrast').flatMap(targets);
                  out.total = r.violations.length;
                  out.probePaint = paint ? {
                    tag: paint.tagName.toLowerCase(),
                    color: getComputedStyle(paint).color,
                    bg: getComputedStyle(paint).backgroundColor,
                    rect: paint.getBoundingClientRect().toJSON(),
                    cssText: paint.getAttribute('style')
                  } : null;
                  if (paint) {
                    paint.style.setProperty('color', '#ffffff', 'important');
                    paint.style.setProperty('background-color', '#0d99ff', 'important');
                    const again = await axe.run({ include: [['#e2e-paint-probe']] },
                      { runOnly: { type: 'rule', values: ['color-contrast'] } });
                    out.afterRepaint = again.violations.flatMap(targets);
                    // incomplete would mean axe found the node but could not resolve its colours — worth
                    // distinguishing from "the scan never looked", so it is reported rather than accepted.
                    out.probeIncomplete = (again.incomplete || []).flatMap(targets);
                  }
                  probe.remove();
                  if (paint) {
                    // Leave no trace: sections 6 and 7 screenshot and assert against this same chrome, and a
                    // repainted element that survives the probe would make those sections test a page the user
                    // never sees.
                    if (prevStyle === null) paint.removeAttribute('style');
                    else paint.setAttribute('style', prevStyle);
                    paint.removeAttribute('id');
                  }
                  return out;
                }"""
            )
            assert control["buttonNameNodes"], f"axe did not report the injected unnamed button: {control}"
            assert control["afterRepaint"], (
                f"axe did not report the repainted chrome element as a color-contrast violation "
                f"(incomplete: {control.get('probeIncomplete')}): {control}"
            )
            assert studio_scan["scanned"] > 200, f"axe scanned only {studio_scan['scanned']} nodes; the studio did not mount"
            assert not studio_violations, (
                f"axe reports {len(studio_violations)} WCAG A/AA violation(s) in the studio chrome: "
                f"{studio_violations[:4]}"
            )
            done("axe (wcag2a + wcag2aa) runs over the studio chrome, not only the plugin panel (E-12)")

            tree_state = page.evaluate(
                """() => {
                  const t = document.querySelector("[role='tree'][aria-label='Layer hierarchy']");
                  if (!t) return { error: 'no role=tree container' };
                  const rows = Array.from(t.querySelectorAll('[role=treeitem]'));
                  const ad = t.getAttribute('aria-activedescendant');
                  return {
                    rows: rows.length,
                    // The point of A-23: depth used to live only in paddingLeft. In the live engine, with the
                    // real stylesheet, aria-level has to agree with the indent that is actually painted.
                    mismatched: rows.filter(r => {
                      const pad = parseFloat(getComputedStyle(r).paddingLeft);
                      return Math.abs((pad - 8) / 14 + 1 - Number(r.getAttribute('aria-level'))) > 0.001;
                    }).map(r => `${r.textContent?.trim().slice(0, 18)}: pad ${getComputedStyle(r).paddingLeft}, level ${r.getAttribute('aria-level')}`),
                    leavesWithExpanded: rows.filter(r => r.querySelector('.tree-caret.empty') && r.hasAttribute('aria-expanded')).length,
                    selected: rows.filter(r => r.getAttribute('aria-selected') === 'true').length,
                    ad, adResolves: ad ? Boolean(document.getElementById(ad)) : null
                  };
                }"""
            )
            assert "error" not in tree_state, tree_state["error"]
            assert tree_state["rows"] >= 3, f"the live tree rendered {tree_state['rows']} treeitems"
            assert not tree_state["mismatched"], f"aria-level disagrees with the painted indent: {tree_state['mismatched'][:3]}"
            assert tree_state["leavesWithExpanded"] == 0, "a leaf row announces aria-expanded"
            assert tree_state["selected"] <= 1, f"{tree_state['selected']} rows claim aria-selected=true"
            assert tree_state["adResolves"] in (True, None), f"aria-activedescendant names {tree_state['ad']!r}, which is not in the DOM"
            done("the live tree owns treeitems whose aria-level matches the painted indent (A-23)")

            # Focus visibility, measured in the engine. tests/ui-safety.js computes the ring's contrast from the
            # tokens; this proves the declaration survives the cascade, which is the half a stylesheet reader
            # cannot know. Surfaces that need a modal open are probed with the markup the modal itself renders.
            rings = page.evaluate(
                """() => {
                  const targets = [
                    ['.chk-add-form', 'input'], ['.cmdk-input-row', 'input'], ['.vars-search-box', 'input'],
                    ['.rfd-search', 'input'], [null, '.ws-rename-input']
                  ];
                  const out = [];
                  for (const [wrapper, inner] of targets) {
                    let el = wrapper ? document.querySelector(`${wrapper} ${inner}`) : document.querySelector(inner);
                    let synthetic = false;
                    if (!el) {
                      synthetic = true;
                      const host = document.createElement('div');
                      if (wrapper) { host.className = wrapper.slice(1); el = document.createElement(inner); }
                      else {
                        // .ws-rename-input is an <input> in the app. A synthetic div is not focusable, so it
                        // needs a tabindex or :focus never matches and the probe reports a missing ring.
                        host.className = inner.slice(1); host.tabIndex = -1; el = host;
                      }
                      if (wrapper) host.appendChild(el);
                      document.body.appendChild(host);
                      host.dataset.synthetic = '1';
                    }
                    el.focus();
                    const cs = getComputedStyle(el);
                    out.push({
                      selector: `${wrapper || ''} ${inner}`.trim(), synthetic,
                      outlineStyle: cs.outlineStyle, outlineWidth: cs.outlineWidth, outlineColor: cs.outlineColor,
                      boxShadow: cs.boxShadow, borderColor: cs.borderTopColor, tagName: el.tagName
                    });
                    el.blur();
                    if (synthetic) document.querySelector('[data-synthetic="1"]')?.remove();
                  }
                  return out;
                }"""
            )
            for ring in rings:
                visible = ring["outlineStyle"] != "none" and float(ring["outlineWidth"].replace("px", "") or 0) > 0
                if not visible:
                    visible = "inset 0 0 0" in ring["boxShadow"] or (ring["boxShadow"] not in ("none", ""))
                assert visible, f"{ring['selector']} shows no focus indicator in Chromium: {ring}"
            done(f"{len(rings)} borderless inputs show a computed focus ring in Chromium (A-22)")

            # A-25: the dashboard list layout used to be the mouse-only twin of the keyboard-operable grid card.
            # The dashboard opens in grid layout unless the preference was saved, so the list layout is seeded the
            # way a user seeds it — by writing the store the component reads. The key name comes out of
            # src/lib/storage.ts rather than being retyped here: a fixture that guesses a key writes somewhere the
            # app never looks, and then the check passes while proving nothing.
            prefs_key = re.search(
                r"const DASHBOARD_VIEW_KEY = '([^']+)'",
                (pathlib.Path(__file__).resolve().parents[1] / "src" / "lib" / "storage.ts").read_text(encoding="utf-8"),
            ).group(1)
            page.evaluate(
                "key => localStorage.setItem(key, JSON.stringify({ layout: 'list', sort: 'recent', grouping: 'file' }))",
                prefs_key,
            )
            page.goto(base_url, wait_until="networkidle")
            list_rows = page.evaluate(
                """() => Array.from(document.querySelectorAll('.ws-list-row')).map(r => ({
                     role: r.getAttribute('role'), tab: r.getAttribute('tabindex'), label: r.getAttribute('aria-label') }))"""
            )
            assert list_rows, "the list layout rendered no rows in Chromium — the dashboard changed shape"
            for row in list_rows:
                assert row["role"] == "button" and row["tab"] == "0", f"list row is not keyboard reachable: {row}"
            # Hand the preference back: every section below assumes the grid layout this file has always used.
            page.evaluate("key => localStorage.removeItem(key)", prefs_key)
            page.goto(base_url, wait_until="networkidle")
            page.locator(".ws-card, .ws-list-row").first.click()
            page.locator("[role='tree'][aria-label='Layer hierarchy']").wait_for(state="visible", timeout=10000)
            done(f"{len(list_rows)} dashboard list rows are tabbable with a role and a label (A-25)")

            # Leave the page in the state section 6 expects. This section pressed 1/= and left the desktop
            # artboard at 100%, and the mobile checks below measure sideways scroll — a zoom the previous
            # section happened to leave behind is exactly the kind of coupling that turns a green suite into a
            # flaky one, so the state is rebuilt rather than inherited (same entry pattern as section 7).
            page.goto(base_url, wait_until="networkidle")
            page.locator(".ws-card").first.click()
            page.locator("[role='tree'][aria-label='Layer hierarchy']").wait_for(state="visible", timeout=10000)

            # 6. Mobile / Narrow-Tablet Responsive Slide-Over Drawers (390x844)
            page.set_viewport_size({"width": 390, "height": 844})
            dock = page.locator(".mobile-inspect-dock")
            dock.wait_for(state="visible", timeout=5000)
            stage = page.locator(".ui3-stage")
            assert stage.get_attribute("data-mobile-drawer") == "none"

            dock.locator("button").filter(has_text="Layers").click()
            assert stage.get_attribute("data-mobile-drawer") == "layers"

            dock.locator("button").filter(has_text="Inspect").click()
            assert stage.get_attribute("data-mobile-drawer") == "inspect"

            page.locator(".mobile-drawer-backdrop").click(position={"x": 16, "y": 420})
            assert stage.get_attribute("data-mobile-drawer") == "none"

            # U-03 asked for "a real device check" of the phone layout, and the drawer mechanics above were only half
            # of it. Two things are what a person on a 390px screen actually feels: a page that scrolls sideways, and
            # controls too small to hit with a thumb. Neither is a drawer state. The audit's reasoning was also off —
            # it counted breakpoints, but the shell collapses to a single column at 720px and stays there, so the
            # number of media queries is not what decides the phone experience.
            def phone_metrics() -> dict:
                return page.evaluate(
                    "() => {"
                    "  const doc = document.documentElement;"
                    "  const dock = document.querySelector('.mobile-inspect-dock');"
                    "  const small = [], beyond = [];"
                    "  if (dock) {"
                    "    for (const b of dock.querySelectorAll('button')) {"
                    "      const r = b.getBoundingClientRect();"
                    "      if (r.width < 24 || r.height < 24) {"
                    "        small.push(b.textContent.trim().slice(0, 18) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height));"
                    "      }"
                    "    }"
                    "  }"
                    "  for (const el of document.querySelectorAll('body *')) {"
                    "    const cs = getComputedStyle(el);"
                    "    if (cs.position !== 'fixed' || cs.pointerEvents === 'none') continue;"
                    "    const r = el.getBoundingClientRect();"
                    "    if (r.width === 0 || r.height === 0) continue;"
                    "    if (r.right > window.innerWidth + 1) {"
                    "      beyond.push((el.className || el.tagName).toString().slice(0, 44) + ' → right ' + Math.round(r.right));"
                    "    }"
                    "  }"
                    "  const se = document.scrollingElement || doc;"
                    "  se.scrollLeft = 9999;"
                    "  const maxScrollLeft = se.scrollLeft;"
                    "  se.scrollLeft = 0;"
                    "  return {"
                    "    scrollWidth: doc.scrollWidth, clientWidth: doc.clientWidth,"
                    "    innerWidth: window.innerWidth, maxScrollLeft: maxScrollLeft,"
                    "    dockButtons: dock ? dock.querySelectorAll('button').length : 0,"
                    "    smallTargets: small, fixedBeyondViewport: beyond.slice(0, 6)"
                    "  };"
                    "}"
                )

            metrics = phone_metrics()
            # The measure is whether the page *can be scrolled sideways*, not what `scrollWidth` reports. The
            # stylesheet sets `overflow: hidden` on html/body, and `position: fixed` descendants are not clipped by
            # an ancestor's overflow — so a scrollWidth number here would be inflated by the translated-out drawers
            # (opacity 0, pointer-events none, never reachable) and would fail for a reason no user can experience.
            # Scroll range is the honest version: it is exactly what a thumb on a phone can do. If this fails,
            # `fixedBeyondViewport` lists the interactive fixed elements sitting past the right edge.
            assert metrics["maxScrollLeft"] <= 1, (
                f"the studio scrolls sideways at 390px: scrollLeft advanced to {metrics['maxScrollLeft']}px "
                f"(innerWidth {metrics['innerWidth']}, scrollWidth {metrics['scrollWidth']}); suspects: "
                f"{metrics['fixedBeyondViewport']}"
            )
            assert metrics["dockButtons"] >= 2, f"the mobile dock lost its controls at 390px: {metrics}"

            dock.locator("button").filter(has_text="Inspect").click()
            stage.wait_for(timeout=4000)
            open_metrics = phone_metrics()
            assert open_metrics["maxScrollLeft"] <= 1, (
                f"opening the Inspect drawer makes the page scroll sideways: scrollLeft {open_metrics['maxScrollLeft']}px "
                f"at innerWidth {open_metrics['innerWidth']}; suspects: {open_metrics['fixedBeyondViewport']}"
            )
            # WCAG 2.2 AA, 2.5.8: 24x24 CSS px. The dock's buttons are 5px padding over an 11.5px label, which
            # clears it; this fails if the padding is ever trimmed for density.
            assert not open_metrics["smallTargets"], (
                f"mobile dock buttons are below the 24x24 target minimum: {open_metrics['smallTargets']}"
            )
            page.locator(".mobile-drawer-backdrop").click(position={"x": 16, "y": 420})
            done(
                "Mobile (390x844) slide-over drawers, backdrop dismissal, no sideways scroll "
                f"(scrollWidth {metrics['scrollWidth']}px, range {metrics['maxScrollLeft']}px) and ≥24px dock targets"
            )

            # 7. Webfonts in a real browser: what the app asks Google for, and what it writes down
            page.set_viewport_size({"width": 1366, "height": 860})
            font_requests.clear()
            font_failures.clear()
            page.goto(base_url, wait_until="networkidle")
            page.locator(".ws-card").first.click()
            page.locator("[role='tree'][aria-label='Layer hierarchy']").wait_for(state="visible", timeout=10000)

            # The demo file is set in Inter 400-700, which the studio's own stylesheet already covers,
            # so the app must not fire a second request for faces that are on screen. Requesting what
            # is already loaded and skipping what is not are the same bug seen from two sides.
            assert page.locator("link[data-devready-gfonts]").count() == 0, (
                "the app injected a stylesheet for weights index.html already loads"
            )
            sheet = page.evaluate(
                """() => {
                const sel = 'link[href*="fonts.googleapis.com/css2"]';
                return [...document.querySelectorAll(sel)].map(l => l.getAttribute('href')).join(' ');
            }"""
            )
            assert "family=Inter:wght@400;500;600;700" in sheet, f"studio sheet not on the page: {sheet!r}"
            for url in font_requests:
                check_css2_url(url, catalog, "studio document")

            # The artboard has to render with the design's family named, not the UA default.
            canvas = page.evaluate(
                """() => {
                const host = document.querySelector('.ui3-stage .artboard-vector-root')
                    || document.querySelector('.artboard-vector-root');
                if (!host) return { error: 'no .artboard-vector-root canvas rendered on the stage' };
                const nodes = [...host.querySelectorAll('div')].filter(
                    d => d.style.fontFamily && d.textContent.trim().length > 3
                );
                if (!nodes.length) return { error: 'no canvas text layer carries an inline font-family' };
                const n = nodes[0];
                return { count: nodes.length, inline: n.style.fontFamily, computed: getComputedStyle(n).fontFamily };
            }"""
            )
            assert "error" not in canvas, f"canvas font check: {canvas['error']}"
            assert "Inter" in canvas["inline"], f"canvas dropped the design's family: {canvas['inline']!r}"
            assert re.search(r"(sans-serif|serif|monospace|cursive)\s*$", canvas["computed"]), (
                f"canvas stack ends on no generic, so a missing face has nothing to fall back to: {canvas['computed']!r}"
            )

            # And the live pane must fetch what it names. It is a srcdoc document, so it can never see
            # the studio's own <link> — a frame that writes `font-family: 'Poppins'` and fetches nothing
            # is exactly the "font loaded in the app but not in the preview" report.
            assert page.locator(".font-missing-note").count() == 0, (
                "the artboard claims a demo family is not on Google Fonts"
            )
            page.locator(".p-tab").filter(has_text="Inspect").click()
            page.locator(".live-preview-pill").click()
            preview = page.locator(".pg-modal-live")
            preview.wait_for(state="visible", timeout=10000)
            srcdoc = preview.locator("iframe.pg-live-iframe").get_attribute("srcdoc") or ""
            links = re.findall(r"<link[^>]*href=\"([^\"]*fonts\.googleapis\.com/css2[^\"]*)\"", srcdoc)
            assert links, "the live pane fetches no webfont at all, so any family it names renders in the fallback"
            for href in links:
                requested = check_css2_url(href, catalog, "live pane")
                assert "Inter" in requested, f"the live pane never asks for the body family it styles with: {href}"
            assert not font_failures, f"font requests the browser could not load: {font_failures}"
            page.keyboard.press("Escape")
            preview.wait_for(state="hidden", timeout=5000)
            done(
                f"Webfonts: {len(font_requests)} css2 request(s) from the running app, every one"
                " a family Google hosts at a weight it publishes; canvas stack and preview <link> agree"
            )

            # 8. PWA Manifest, Service Worker Registration & True Offline Mode Reload
            page.set_viewport_size({"width": 1366, "height": 860})
            page.goto(base_url, wait_until="networkidle")
            manifest_ok = page.evaluate("""async () => {
                const res = await fetch('/manifest.webmanifest');
                if (!res.ok) return false;
                const m = await res.json();
                return m.display === 'standalone' && Array.isArray(m.icons) && m.icons.length >= 3;
            }""")
            assert manifest_ok is True, "PWA manifest failed validation"

            sw_ready = page.evaluate("""async () => {
                if (!('serviceWorker' in navigator)) return false;
                const reg = await navigator.serviceWorker.ready;
                return Boolean(reg && reg.active);
            }""")
            assert sw_ready is True, "Service Worker failed to register/activate"

            # Reload once so SW actively controls the page, then go 100% offline
            page.reload(wait_until="networkidle")
            context.set_offline(True)
            page.reload(wait_until="domcontentloaded")
            page.locator(".ws-card").first.wait_for(state="visible", timeout=10000)
            page.locator("[data-offline-banner='true']").wait_for(state="visible", timeout=5000)

            # Confirm Inspect Editor + Live Code Preview continue working while offline
            page.locator(".ws-card").first.click()
            page.locator("[role='tree'][aria-label='Layer hierarchy']").wait_for(state="visible", timeout=10000)
            page.locator(".live-preview-pill").click()
            page.locator(".pg-modal-live").wait_for(state="visible", timeout=10000)
            page.keyboard.press("Escape")
            context.set_offline(False)
            done("PWA Manifest, Service Worker precache & full Offline Mode reload/inspection")

            # 9. Figma handoff entry: empty workspace, and the paste prompt retires on arrival.
            #    Fresh context because sections 1-8 touched IndexedDB and offline mode.
            handoff_ctx = browser.new_context(
                viewport={"width": 1366, "height": 860},
                permissions=["clipboard-read", "clipboard-write"],
            )
            hpage = handoff_ctx.new_page()
            hpage.on("pageerror", lambda err: page_errors.append(str(err)))
            hpage.route("https://fonts.googleapis.com/**", lambda route: route.fulfill(status=200, body=""))
            hpage.route("https://fonts.gstatic.com/**", lambda route: route.fulfill(status=200, body=b""))
            hpage.goto(base_url + "/?from=figma", wait_until="networkidle")

            waiting = hpage.locator(".handoff-card")
            waiting.wait_for(state="visible", timeout=10000)
            assert "Waiting for your Figma handoff" in waiting.inner_text(), "a handoff must say it is waiting"
            assert not hpage.locator(".floating-paste-pill").count(), "the pill and the waiting card must not both show"
            assert not hpage.locator(".sample-onboarding-pill").count(), "the sample project must not be offered as the workspace"

            code = build_handoff_code()
            hpage.evaluate("async (t) => navigator.clipboard.writeText(t)", code)
            hpage.locator("body").click(position={"x": 6, "y": 6})
            hpage.keyboard.press("Control+v")
            if not hpage.evaluate("() => document.body.innerText.includes('Handoff Checkout')"):
                # Headless Chromium does not always route Ctrl+V to the document; fire the same event a
                # real paste produces so the state transition under test is still covered.
                hpage.evaluate(
                    """async (t) => {
                        const dt = new DataTransfer();
                        dt.setData('text/plain', t);
                        window.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true }));
                    }""",
                    code,
                )
            waiting.wait_for(state="hidden", timeout=8000)
            assert not hpage.locator(".handoff-waiting").count(), "a paste that worked must retire the prompt"
            assert not hpage.locator(".floating-paste-pill").count(), "the pill must not outlive the transfer"
            body_text = hpage.locator("body").inner_text()
            assert "Handoff Checkout" in body_text, "the pasted artboard must be the active project"
            assert "PulsePay" not in body_text, "the sample design must not stay presented as the user's file"
            assert "Screens (1)" in body_text, "the handoff must be its own project, not the sample plus one"
            # the same code again must update the screen in place, not duplicate it
            hpage.evaluate(
                """async (t) => {
                    const dt = new DataTransfer();
                    dt.setData('text/plain', t);
                    window.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true }));
                }""",
                code,
            )
            hpage.wait_for_function("() => document.body.innerText.includes('Screens (1)')", timeout=8000)
            done("Figma handoff opens an empty workspace and the paste prompt retires on arrival")

            # 9. Reduced motion, measured in the engine rather than read out of the stylesheet. The CSS check in
            # tests/ui-safety.js can tell that the block exists and that `.spin` is named inside it; it cannot
            # tell that the media query still means *reduced motion*, that the wildcard actually wins over the
            # author rule, or that the busy spinner kept its loop. A rule swapped to `@media (min-width: 1px)`
            # passes a text scan and animates anyway, so both halves are asserted here: the same probe element,
            # two contexts, different durations.
            probe = """() => {
                const btn = document.createElement('div');
                btn.className = 'fig-btn-primary';
                const spin = document.createElement('div');
                spin.className = 'spin';
                document.body.append(btn, spin);
                const cb = getComputedStyle(btn);
                const cs = getComputedStyle(spin);
                const out = {
                    transition: cb.transitionDuration,
                    animDuration: cs.animationDuration,
                    animCount: cs.animationIterationCount,
                    reduce: window.matchMedia('(prefers-reduced-motion: reduce)').matches
                };
                btn.remove(); spin.remove();
                return out;
            }"""
            def seconds(value):
                head = (value or "0s").split(",")[0].strip()
                return float(head.replace("ms", "").replace("s", "")) / (1000 if head.endswith("ms") else 1)

            full_ctx = browser.new_context(viewport={"width": 1280, "height": 800})
            full_page = full_ctx.new_page()
            full_page.goto(base_url, wait_until="networkidle")
            normal = full_page.evaluate(probe)
            reduced_ctx = browser.new_context(viewport={"width": 1280, "height": 800}, reduced_motion="reduce")
            reduced_page = reduced_ctx.new_page()
            reduced_page.goto(base_url, wait_until="networkidle")
            calm = reduced_page.evaluate(probe)
            full_ctx.close()
            reduced_ctx.close()

            assert calm["reduce"] is True, "the context did not actually ask for reduced motion"
            assert normal["reduce"] is False, "the control context must be the animated one"
            assert seconds(normal["transition"]) >= 0.05, f"the control has no transition to reduce ({normal['transition']})"
            assert seconds(calm["transition"]) < 0.005, f"transition survived reduced motion ({calm['transition']})"
            # 0.01ms rather than `none`: the browser still completes the transition, so an element whose entry
            # animation carries its final opacity lands on that state instead of being stranded at the start.
            assert seconds(calm["animDuration"]) > 0, "duration was zeroed rather than collapsed"
            assert calm["animCount"] == "infinite", (
                f"the busy spinner stopped meaning busy under reduced motion ({calm['animCount']})"
            )
            assert normal["animCount"] == "infinite", "the spinner loop is the baseline, not the exception"
            done("Reduced motion collapses transitions but keeps the spinner's busy loop")

            browser.close()

        assert not page_errors, f"Uncaught JS page errors detected: {page_errors}"
        done("Zero uncaught JavaScript page errors across the entire flow")
        print(f"\nSummary: All {len(checks)} real-browser Playwright E2E checks PASSED (0 JS errors).\n")
    finally:
        httpd.shutdown()
        httpd.server_close()


if __name__ == "__main__":
    try:
        run_suite()
    except Exception as exc:
        print(f"\nPlaywright E2E FAILED: {exc}\n", file=sys.stderr)
        # Actions turns an ::error line into an annotation on the check run, so `gh api
        # .../check-runs/<id>/annotations` explains a red browser job without the raw log.
        one_line = " ".join(str(exc).split())[:500].replace("%", "%25")
        print(f"::error file=web/tests/browser_e2e.py::{type(exc).__name__}: {one_line}")
        sys.exit(1)
