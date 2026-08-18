// Tidy overview screenshots — for the v2 marketing landing page.
// Rebuild of the original capture script (commit 6743496), with three
// corrections per the user feedback on 2026-08-18 15:11 EDT:
//   1. Env-var-driven creds (no hardcoded password in source).
//   2. The previous version's "overview-*.jpg" output was actually
//      the sign-in form (the test account password was rotated by
//      an earlier SAML test on 2026-08-17 and never recovered).
//      This version uses the new password from TIDY_PASSWORD env.
//   3. The previous version's fallback used image_synthesize to
//      generate fake images. mmx-cli is the established tool for
//      branded imagery (per ILLUSTRATION_LANGUAGE.md); fake
//      fallbacks are not used here. If the auth flow fails, the
//      script exits with a clear error rather than producing
//      placeholder images.
//
// Captures 8 screenshots at 2K (deviceScaleFactor: 2 → 3200x2000):
//   - shot-light-dashboard.png  / shot-dark-dashboard.png
//   - shot-light-prospects.png  / shot-dark-prospects.png
//   - shot-light-customers.png  / shot-dark-customers.png
//   - shot-light-team.png       / shot-dark-team.png
//
// Pre-req: the tidy-test-account@proton.me user's primary org must be
// on a non-Corporate tier for the duration of the run. Per
// docs/MARKETING-REFRESH-REDO-2026-08-18.md §4, the temp demote
// is run by the operator as a single SQL UPDATE before this script
// starts, and restored after.
//
// Usage:
//   TIDY_EMAIL=tidy-test-account@proton.me \
//   TIDY_PASSWORD=<from-1Password> \
//   node app/marketing-audit/capture-overview-screenshots.mjs

import { chromium } from '/usr/local/lib/node_modules/playwright/index.mjs';
import { fileURLToPath } from 'url';
import path from 'path';
import fs from 'fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(__dirname, '..', 'public', 'imgs');
fs.mkdirSync(outDir, { recursive: true });

const EMAIL = process.env.TIDY_EMAIL || 'tidy-test-account@proton.me';
const PASSWORD = process.env.TIDY_PASSWORD;
const BASE = process.env.TIDY_BASE || 'https://tidyhq.app';

if (!PASSWORD) {
  console.error('FATAL: TIDY_PASSWORD env var is required.');
  console.error('Set it from the test account entry in your password manager.');
  console.error('Do NOT commit the password to this file. Do NOT echo it in logs.');
  process.exit(1);
}

const browser = await chromium.launch({ headless: true });
const themes = ['light', 'dark'];

try {
  for (const theme of themes) {
    console.log(`\n=== Theme: ${theme} ===`);
    const context = await browser.newContext({
      viewport: { width: 1600, height: 1000 },
      deviceScaleFactor: 2,  // 2K — matches the existing 2752x1536 brand image grid
      colorScheme: theme,
    });
    const page = await context.newPage();

    // Sign in. The /app route renders the sign-in form when there's
    // no session; the form's submit handler is in app.ts renderSignIn.
    console.log(`  → /app (sign-in)`);
    await page.goto(BASE + '/app', { waitUntil: 'networkidle', timeout: 30000 });
    await page.locator('input#f-email').fill(EMAIL);
    await page.locator('input#f-password').fill(PASSWORD);
    await page.locator('button[type="submit"]').first().click();

    // Wait for the post-sign-in navigation. The form does a
    // waitForSessionThenNavigate which polls /api/auth/get-session
    // for ~2s. Use a generous timeout.
    try {
      await page.waitForURL(/\/app(?!\/(sign|forgot|verify|2fa))/, { timeout: 30000 });
    } catch (e) {
      // Capture the current state for debugging.
      const url = page.url();
      const title = await page.title();
      const formError = await page.locator('#form-error').textContent().catch(() => null);
      console.error(`  Sign-in redirect failed.`);
      console.error(`    url: ${url}`);
      console.error(`    title: ${title}`);
      console.error(`    form error: ${formError || '(none)'}`);
      throw new Error(`Sign-in failed for ${EMAIL}. The tidy-test-account org tier may still be corporate (2FA gate would fire). Per docs/MARKETING-REFRESH-REDO-2026-08-18.md §4, run: UPDATE organizations SET tier='business' WHERE id='a19bb74cb4da430296f38eda6f53c0ef'; then retry.`);
    }
    await page.waitForLoadState('networkidle', { timeout: 15000 });
    await page.waitForTimeout(1500);

    // 1) Dashboard (we're already there).
    console.log(`  → dashboard (${page.url()})`);
    await page.waitForTimeout(800);
    const dashFile = path.join(outDir, `shot-${theme}-dashboard.png`);
    await page.screenshot({ path: dashFile, fullPage: false });
    const dashSize = fs.statSync(dashFile).size;
    console.log(`    saved ${(dashSize / 1024).toFixed(1)} KB → shot-${theme}-dashboard.png`);

    // 2-4) Click the in-page topnav parent tabs for Prospects,
    // Customers, Team. The topnav has both the parent tab link
    // AND the subtab inside the popup — target the parent tab
    // specifically via the data-parent selector.
    const targets = [
      { name: 'prospects', url: '/app/prospects' },
      { name: 'customers', url: '/app/customers' },
      { name: 'team',      url: '/app/team' },
    ];

    for (const t of targets) {
      console.log(`  → ${t.name} (click nav link)`);
      const link = page.locator(`.parent-tab-wrap[data-parent="${t.name}"] > a.parent-tab`).first();
      let usedFallback = false;
      try {
        await link.click({ timeout: 8000 });
      } catch (e) {
        console.log(`    parent tab click failed, falling back to nav by URL: ${e.message}`);
        usedFallback = true;
        await page.goto(BASE + t.url, { waitUntil: 'networkidle', timeout: 30000 });
      }
      try {
        await page.waitForLoadState('networkidle', { timeout: 15000 });
      } catch {}
      await page.waitForTimeout(1500);

      const outFile = path.join(outDir, `shot-${theme}-${t.name}.png`);
      await page.screenshot({ path: outFile, fullPage: false });
      const size = fs.statSync(outFile).size;
      console.log(`    saved ${(size / 1024).toFixed(1)} KB → shot-${theme}-${t.name}.png (url=${page.url()}${usedFallback ? ', via fallback' : ''})`);
    }

    await context.close();
  }
} finally {
  await browser.close();
}
console.log('\n✓ done — 8 screenshots captured at 2K');
