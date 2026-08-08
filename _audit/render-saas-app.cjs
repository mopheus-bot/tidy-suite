// Render the SaaS /app sign-in/sign-up page only (dev mode can't render protected routes).
const { chromium } = require('/usr/local/lib/node_modules/playwright');
const path = require('path');
const fs = require('fs');

const OUT = path.resolve(__dirname, '../_audit_screenshots/saas');
const BASE = 'http://127.0.0.1:8788';

(async () => {
  fs.mkdirSync(path.join(OUT, 'app'), { recursive: true });
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(BASE + '/app', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(OUT, 'app', 'app-signin.png'), fullPage: true });
  console.log('[ok] app-signin.png');

  // Click "Create account" tab to see the sign-up state
  try {
    await page.click('[data-tab="signup"]', { timeout: 3000 });
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(OUT, 'app', 'app-signup.png'), fullPage: true });
    console.log('[ok] app-signup.png');
  } catch (e) {
    console.log('[skip] signup tab:', e.message);
  }

  // Also try mobile viewport
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(BASE + '/app', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(OUT, 'app', 'app-signin-mobile.png'), fullPage: true });
  console.log('[ok] app-signin-mobile.png');

  await browser.close();
})();
