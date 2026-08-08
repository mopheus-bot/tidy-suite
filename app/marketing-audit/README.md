# marketing-audit

Visual accessibility audit for the Tidy marketing site (`app/public/index.html`).

## What's here

- **`audit-live.mjs`** — Playwright sweep that captures full-page + per-section screenshots of the live marketing site (default: `https://tidy.tidyhq.app`) and the `/app` sign-in page. Runs at desktop (1280×800) and mobile (375×812), in both light and dark mode. Captures console errors and failed network requests.

  ```sh
  # From the repo root, with `tidy.tidyhq.app` reachable:
  node app/marketing-audit/audit-live.mjs

  # Or against a different base URL:
  node app/marketing-audit/audit-live.mjs https://tidy-staging.tidyhq.app

  # Or against the local file (for pre-deploy preview):
  node app/marketing-audit/audit-live.mjs "file://$(pwd)/app/public/index.html"
  ```

  Output goes to `marketing/screenshots/YYYY-MM-DD-rerun/`.

- **`audit-findings.md`** — the latest findings writeup (what was fixed, what was still broken, recommendations). This is the doc to read before starting a new visual audit.

## When to re-run

- After any CSS/HTML change to `app/public/index.html` (the marketing landing page).
- Before tagging a release.
- Whenever you want visual regression evidence for a PR.

## The marketing page is at `app/public/index.html`

Edit that file, not a copy. The Worker serves it directly. Any other file with the same content will drift — that's how the previous audit got out of sync.

## Output folder

Screenshots are written to `marketing/screenshots/` at the repo root. That folder is gitignored — screenshots are transient evidence, regenerate them with the script above rather than committing 50MB of PNGs to the repo.
