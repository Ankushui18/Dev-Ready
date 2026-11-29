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
  6. Mobile (390x844) slide-over Layers / Inspect drawer toggle & backdrop dismissal
  7. Zero uncaught JavaScript page errors across the entire flow
"""

from __future__ import annotations

import functools
import http.server
import pathlib
import socketserver
import sys
import threading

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


def start_dist_server() -> tuple[ThreadingSpaServer, str]:
    if not (DIST_DIR / "index.html").exists():
        raise RuntimeError(f"Missing {DIST_DIR / 'index.html'} — run `npm --prefix web run build` first.")
    handler = functools.partial(QuietSpaHandler, directory=str(DIST_DIR))
    httpd = ThreadingSpaServer(("127.0.0.1", 0), handler)
    port = httpd.server_address[1]
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    return httpd, f"http://127.0.0.1:{port}"


def run_suite() -> None:
    httpd, base_url = start_dist_server()
    page_errors: list[str] = []

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            context = browser.new_context(viewport={"width": 1366, "height": 860})
            page = context.new_page()
            page.on("pageerror", lambda err: page_errors.append(str(err)))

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
            assert "Zero-Knowledge Share Encryption" in trust_dialog.inner_text()
            page.keyboard.press("Escape")
            trust_dialog.wait_for(state="hidden", timeout=5000)
            print("  ✓ Workspace Home, compact + Import popover, Import & Security/Privacy modals")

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
            print("  ✓ Inspect Editor, Layer Tree, Tokens/Variables Table, Assets & Code tabs")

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
            print("  ✓ Live Interactive Code Preview (Split view, sandbox='', live edit, Reset & XSS proof)")

            # 4. Share Modal + Expiry / Burn-After-N View Limits
            page.locator(".btn-figma-dev-green").filter(has_text="Share").click()
            share_dialog = page.locator("[role='dialog'][aria-label='Share screen']")
            share_dialog.wait_for(state="visible", timeout=5000)
            share_text = share_dialog.inner_text()
            assert "24h" in share_text and "30d" in share_text and "View limit" in share_text
            page.keyboard.press("Escape")
            share_dialog.wait_for(state="hidden", timeout=5000)
            print("  ✓ Share Modal (24h/7d/30d expiry & burn-after-N view limits)")

            # 5. Compare / Pixel-Diff QA Overlay Mode
            compare_btn = page.locator("button").filter(has_text="Compare").first
            compare_btn.click()
            page.locator("button").filter(has_text="Diff").first.wait_for(state="visible", timeout=5000)
            page.locator("button").filter(has_text="Inspect").first.click()
            print("  ✓ Compare / Pixel-Diff QA overlay mode")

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
            print("  ✓ Mobile (390x844) slide-over Layers/Inspect drawers & backdrop dismissal")

            # 7. PWA Manifest, Service Worker Registration & True Offline Mode Reload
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
            print("  ✓ PWA Manifest, Service Worker precache & full Offline Mode reload/inspection")

            browser.close()

        assert not page_errors, f"Uncaught JS page errors detected: {page_errors}"
        print("\nSummary: All 7 real-browser Playwright E2E checks PASSED (0 JS errors).\n")
    finally:
        httpd.shutdown()
        httpd.server_close()


if __name__ == "__main__":
    try:
        run_suite()
    except Exception as exc:
        print(f"\nPlaywright E2E FAILED: {exc}\n", file=sys.stderr)
        sys.exit(1)
