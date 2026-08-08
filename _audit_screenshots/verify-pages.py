"""
Tidy MVP visual smoke test — renders each new marketing page and the
landing page, captures desktop + mobile screenshots, and surfaces any
JS errors or failed network requests.

Output:  /Users/mo/Documents/tidy-software/tidy/_audit_screenshots/v2-verify/
"""

import os
import sys
from pathlib import Path
from playwright.sync_api import sync_playwright

BASE = "http://localhost:8765"
OUT = Path("/Users/mo/Documents/tidy-software/tidy/_audit_screenshots/v2-verify")
OUT.mkdir(parents=True, exist_ok=True)

PAGES = [
    ("index", "/index.html"),
    ("about", "/about.html"),
    ("contact", "/contact.html"),
    ("404", "/404.html"),
    ("privacy", "/privacy.html"),
    ("terms", "/terms.html"),
]

VIEWPORTS = [
    ("desktop", 1280, 900),
    ("mobile", 390, 844),
]

THEMES = ["dark", "light"]


def main() -> int:
    errors: list[str] = []

    with sync_playwright() as p:
        browser = p.chromium.launch()
        try:
            for theme in THEMES:
                for vp_name, vw, vh in VIEWPORTS:
                    ctx = browser.new_context(
                        viewport={"width": vw, "height": vh},
                        color_scheme=theme,
                        device_scale_factor=1,
                    )
                    page = ctx.new_page()

                    # Capture console errors
                    console_errs: list[str] = []
                    page.on("pageerror", lambda exc: console_errs.append(f"PAGEERROR: {exc}"))
                    page.on("console", lambda msg: console_errs.append(f"CONSOLE.{msg.type}: {msg.text}") if msg.type in ("error",) else None)

                    # Capture failed requests
                    failed_reqs: list[str] = []
                    def on_request_failed(req, fail=failed_reqs):
                        # Allow fonts to fail (Google Fonts sometimes slow on local)
                        if "fonts.googleapis.com" in req.url or "fonts.gstatic.com" in req.url:
                            return
                        fail.append(f"FAILED: {req.url} ({req.failure})")
                    page.on("requestfailed", on_request_failed)

                    for page_name, url in PAGES:
                        console_errs.clear()
                        failed_reqs.clear()
                        full_url = BASE + url
                        try:
                            page.goto(full_url, wait_until="networkidle", timeout=20000)
                            # Give animations a moment to settle
                            page.wait_for_timeout(1200)
                            # Mark all .reveal as visible so we capture post-animation state
                            page.evaluate("""() => {
                                document.querySelectorAll('.reveal, .reveal-stagger').forEach(el => el.classList.add('in'));
                            }""")
                            # Wait long enough for the staggered reveals (max delay 240ms + 700ms transition = 940ms)
                            page.wait_for_timeout(1200)
                        except Exception as e:
                            errors.append(f"[{theme}/{vp_name}/{page_name}] goto failed: {e}")
                            continue

                        # Capture the full page
                        out_path = OUT / f"{page_name}-{vp_name}-{theme}.png"
                        try:
                            page.screenshot(path=str(out_path), full_page=True)
                            print(f"  ✓ {out_path.name}")
                        except Exception as e:
                            errors.append(f"[{theme}/{vp_name}/{page_name}] screenshot failed: {e}")

                        # Report issues
                        for err in console_errs:
                            # Skip noisy font preconnect warnings
                            if "fonts.googleapis.com" in err or "fonts.gstatic.com" in err:
                                continue
                            if "favicon" in err.lower():
                                continue
                            errors.append(f"[{theme}/{vp_name}/{page_name}] {err}")
                        for req in failed_reqs:
                            errors.append(f"[{theme}/{vp_name}/{page_name}] {req}")

                    ctx.close()
        finally:
            browser.close()

    if errors:
        print("\n--- ISSUES FOUND ---")
        for e in errors:
            print(f"  ✗ {e}")
        print(f"\n{len(errors)} issue(s).")
        return 1
    print("\nAll pages rendered cleanly.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
