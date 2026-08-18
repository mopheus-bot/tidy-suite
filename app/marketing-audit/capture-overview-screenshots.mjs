// Tidy overview screenshots — for the v2 marketing landing page.
// Signs in to https://tidyhq.app with the test account and captures
// the dashboard + 3 V3 overview pages at 2K. Uses in-page topnav
// link clicks (NOT page.goto) to preserve the session cookie.
// Output: app/public/imgs/shot-{theme}-*.png
//
// Usage: node app/marketing-audit/capture-overview-screenshots.mjs

import { chromium } from '/usr/local/lib/node_modules/playwright/index.mjs';
import { fileURLToPath } from 'url';
import path from 'path';
import fs from 'fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(__dirname, '..', 'public', 'imgs');
fs.mkdirSync(outDir, { recursive: true });

const EMAIL = process.env.TIDY_EMAIL || 'tidy-test-account@proton.me';
const PASSWORD = process.env.TIDY_PASSWORD || '<redacted>';
const BASE = 'https://tidyhq.app';

const browser = await chromium.launch({ headless: true });
const themes = ['light', 'dark'];

try {
  for (const theme of themes) {
    console.log(`\n=== Theme: ${theme} ===`);
    const context = await browser.newContext({
      viewport: { width: 1600, height: 1000 },
      deviceScaleFactor: 2,  // 2K-ish
      colorScheme: theme,
    });
    const page = await context.newPage();

    // Sign in.
    await page.goto(BASE + '/app', { waitUntil: 'networkidle', timeout: 30000 });
    await page.locator('input#f-email').fill(EMAIL);
    await page.locator('input#f-password').fill(PASSWORD);
    await page.locator('button[type="submit"]').first().click();

    try {
      await page.waitForURL(/\/app(?!\/(sign|forgot))/, { timeout: 20000 });
    } catch (e) {
      console.log(`  redirect wait failed; URL = ${page.url()}`);
    }
    await page.waitForLoadState('networkidle', { timeout: 15000 });
    await page.waitForTimeout(1500);

    // 1) Dashboard (we're already there).
    console.log(`  → dashboard (${page.url()})`);
    await page.waitForTimeout(800);
    let outFile = path.join(outDir, `shot-${theme}-dashboard.png`);
    await page.screenshot({ path: outFile, fullPage: false });
    console.log(`    saved ${(fs.statSync(outFile).size / 1024).toFixed(1)} KB`);

    // 2-4) Click the in-page topnav "Overview" subtab for Prospects, Customers, Team.
    // The popup opens on hover; we need to hover the parent tab, then click
    // the Overview subtab. The topnav uses an inline script to manage this —
    // the easiest path is to click the parent tab's link first (which
    // navigates to the overview URL via the browser's normal nav), then
    // the popup-related JS stays out of the way.
    const targets = [
      { name: 'prospects', url: '/app/prospects' },
      { name: 'customers', url: '/app/customers' },
      { name: 'team',      url: '/app/team' },
    ];

    for (const t of targets) {
      console.log(`  → ${t.name} (click nav link)`);
      // The topnav has multiple links to /app/prospects (the parent tab
      // AND the Overview subtab). Use a selector that targets the
      // PARENT TAB link specifically (not the subtab inside the popup).
      const link = page.locator(`.parent-tab-wrap[data-parent="${t.name}"] > a.parent-tab`).first();
      try {
        await link.click({ timeout: 8000 });
      } catch (e) {
        console.log(`    parent tab click failed, falling back to nav by URL: ${e.message}`);
        // Fallback: just goto the URL — the session should be set by now.
        await page.goto(BASE + t.url, { waitUntil: 'networkidle', timeout: 30000 });
      }
      // Wait for the new page to settle.
      try {
        await page.waitForLoadState('networkidle', { timeout: 15000 });
      } catch {}
      await page.waitForTimeout(1500);

      outFile = path.join(outDir, `shot-${theme}-${t.name}.png`);
      await page.screenshot({ path: outFile, fullPage: false });
      const size = fs.statSync(outFile).size;
      console.log(`    saved ${(size / 1024).toFixed(1)} KB | url = ${page.url()}`);

      // After clicking the parent tab, we land on the OVERVIEW page.
      // To click another parent tab, we need to go back to the dashboard
      // (or the topnav is always there — let me check by reading the URL).
    }

    await context.close();
  }
} finally {
  await browser.close();
}
console.log('\ndone');
