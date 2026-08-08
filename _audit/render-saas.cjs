// Render SaaS app pages
const { chromium } = require('/usr/local/lib/node_modules/playwright');
const path = require('path');
const fs = require('fs');

const OUT = path.resolve(__dirname, '../_audit_screenshots/saas');
const BASE = process.env.SAAS_BASE || 'http://127.0.0.1:8788';

const PAGES = [
  { name: 'app-dashboard', url: '/app' },
  { name: 'app-login', url: '/app/sign-in' },
  { name: 'app-signup', url: '/app/sign-up' },
  { name: 'app-bids', url: '/app/bids' },
  { name: 'app-bids-new', url: '/app/bids/new' },
  { name: 'app-buildings', url: '/app/buildings' },
  { name: 'app-prospects', url: '/app/prospects' },
  { name: 'app-profiles', url: '/app/profiles' },
  { name: 'app-customers', url: '/app/customers' },
  { name: 'app-team', url: '/app/team' },
  { name: 'app-invoices', url: '/app/invoices' },
];

const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
];

(async () => {
  for (const vp of VIEWPORTS) {
    fs.mkdirSync(path.join(OUT, vp.name), { recursive: true });
    const browser = await chromium.launch();
    const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
    // Strip Sec-Fetch-Mode so wrangler dev doesn't intercept with the
    // static 404.html before the Worker handles /app/*.
    await context.route('**/*', (route) => {
      const headers = { ...route.request().headers() };
      delete headers['sec-fetch-mode'];
      delete headers['sec-fetch-site'];
      delete headers['sec-fetch-dest'];
      route.continue({ headers });
    });
    await context.route('**/cloudflareinsights.com/**', (r) => r.abort());
    await context.route('**/fonts.googleapis.com/**', (r) => r.abort());
    await context.route('**/fonts.gstatic.com/**', (r) => r.abort());
    const page = await context.newPage();
    page.on('pageerror', (e) => console.log('[pageerror]', e.message));
    for (const p of PAGES) {
      try {
        const resp = await page.goto(BASE + p.url, { waitUntil: 'domcontentloaded', timeout: 10000 });
        const status = resp ? resp.status() : 'no-resp';
        await page.waitForTimeout(1200);
        const out = path.join(OUT, vp.name, `${p.name}.png`);
        await page.screenshot({ path: out, fullPage: true });
        console.log(`[ok ${status}] ${vp.name}/${p.name}.png`);
      } catch (e) {
        console.log(`[skip] ${p.name}: ${e.message.split('\n')[0]}`);
      }
    }
    await browser.close();
  }
})();
