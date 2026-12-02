// Capture the README screenshots from the live product.
//
// The earlier captures pointed at a subdomain that does not exist, so every
// image in docs/screenshots was a picture of the marketing site's 404 page.
// This one points at the real deployment, signs up a throwaway account, loads
// the sample bids, and captures the screens the README shows.
//
//   node _audit/capture-readme-shots.cjs
//
// Set BASE to capture a different deployment.

const { chromium, devices } = require('/usr/local/lib/node_modules/playwright');
const path = require('node:path');
const fs = require('node:fs');

const OUT = path.resolve(__dirname, '..', 'docs', 'screenshots');
const BASE = process.env.BASE || 'https://tidyhq.app';
const CSV = path.resolve(__dirname, '..', 'app', 'fixtures', 'sample-bids.csv');

const DESKTOP = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 };
const PHONE = { ...devices['iPhone 13'] };

const EMAIL = process.env.SHOT_EMAIL || 'readme.shot@brightsidedemo.com';
const PASSWORD = 'Shot-Readme-2026!';

async function shoot(page, url, file, wait = 3000) {
  console.log('   ->', file, url);
  await page.goto(BASE + url, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(wait);
  const title = await page.title();
  if (/404|not found|page isn/i.test(title)) {
    console.log('      !! looks like an error page:', title);
  }
  await page.screenshot({ path: path.join(OUT, file), fullPage: false });
}

async function signIn(page) {
  await page.goto(BASE + '/app', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  const signupTab = await page.$('[data-tab="signup"]');
  if (signupTab) {
    await signupTab.click();
    await page.waitForTimeout(400);
    await page.fill('#f-name', 'Brightside');
    await page.fill('#f-email', EMAIL);
    await page.fill('#f-password', PASSWORD);
    await page.click('#submit-btn');
    await page.waitForTimeout(5000);
  }
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });

  const browser = await chromium.launch();

  const ctx = await browser.newContext({ ...DESKTOP });
  const page = await ctx.newPage();
  page.on('pageerror', e => console.log('   [pageerror]', e.message));

  console.log('1. signing up as', EMAIL);
  await signIn(page);

  // The organisation is created by an after-hook on user creation, so it
  // lands a moment after the signup response. Reload until it is there.
  console.log('2. waiting for the workspace');
  for (let i = 0; i < 10; i++) {
    await page.goto(BASE + '/app', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2500);
    const text = await page.evaluate(() => document.body.innerText);
    if (!/0 organizations/i.test(text)) {
      console.log('   workspace ready after', i + 1, 'reload(s)');
      break;
    }
    await page.waitForTimeout(2000);
  }

  console.log('3. importing the sample bids');
  await page.goto(BASE + '/app/import', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2000);
  const fileInput = await page.$('#file-input');
  if (fileInput) {
    await fileInput.setInputFiles(CSV);
    await page.waitForTimeout(1500);
    const count = await page.evaluate(() => {
      const el = document.getElementById('import-count');
      return el ? el.textContent.trim() : '?';
    });
    console.log('   file staged, rows offered:', count);
    const importBtn = await page.$('#import-btn');
    if (importBtn) {
      await importBtn.click();
      await page.waitForTimeout(20000);
      const status = await page.evaluate(() => {
        const el = document.getElementById('import-status');
        return el ? el.textContent.trim() : '';
      });
      console.log('   import status:', status.slice(0, 200));
    }
  } else {
    console.log('   !! no file input - import page did not render');
  }

  console.log('4. capturing the desktop screens');
  await shoot(page, '/app', 'app-dashboard.png', 4000);
  await shoot(page, '/app/pipeline/bids', 'app-bids.png');
  await shoot(page, '/app/outbound/invoices', 'app-invoices.png');
  await shoot(page, '/app/pipeline/customers', 'app-customers.png');
  await shoot(page, '/app/prospects', 'app-prospects.png');
  await shoot(page, '/app/team', 'app-team.png');
  await shoot(page, '/app/bids/new', 'app-buildings.png');
  await shoot(page, '/app/pipeline/profiles', 'app-profiles.png');

  console.log('5. capturing the phone view');
  const mobile = await browser.newContext({ ...PHONE });
  const mpage = await mobile.newPage();
  await signIn(mpage);
  await mpage.goto(BASE + '/app', { waitUntil: 'domcontentloaded' });
  await mpage.waitForTimeout(4000);
  console.log('   -> mobile-dashboard.png');
  await mpage.screenshot({ path: path.join(OUT, 'mobile-dashboard.png') });

  await browser.close();
  console.log('\nSaved to', OUT);
})().catch(e => {
  console.error('FATAL:', e);
  process.exit(1);
});
