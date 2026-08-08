// Re-screenshot the actual Tidy product to replace the aspirational mockups.
const { chromium } = require('/usr/local/lib/node_modules/playwright');
const path = require('path');
const fs = require('fs');

const OUT = path.resolve(__dirname, '../app/public/imgs');
const BASE = 'https://tidy.tidyhq.app';

(async () => {
  // Use the user we just created in the signup flow audit.
  // For a real screenshot pass, we'd want a known test user; creating
  // one fresh each run is fine for now.
  const TIMESTAMP = Date.now();
  const email = `screenshot-${TIMESTAMP}@example.com`;
  const password = 'screenshot-test-1234';

  const browser = await chromium.launch();
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,  // for crisp screenshots
  });
  // Clear cookies for a clean state.
  await ctx.clearCookies();
  const page = await ctx.newPage();
  page.on('pageerror', e => console.log('[pageerror]', e.message));

  // 1. Sign up
  console.log('1. Signing up as', email);
  await page.goto(BASE + '/app', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(800);
  await page.click('[data-tab="signup"]');
  await page.waitForTimeout(300);
  await page.fill('#f-name', 'Screenshot Co');
  await page.fill('#f-email', email);
  await page.fill('#f-password', password);
  await page.click('#submit-btn');
  await page.waitForTimeout(2500);

  // 2. Import sample data
  console.log('2. Importing sample data');
  const importUrl = await page.evaluate(() => {
    const a = document.querySelector('a[href*="/app/import"]');
    return a ? a.href : null;
  });
  if (importUrl) {
    await page.goto(importUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(800);
    const csvPath = path.resolve(__dirname, '..', 'app/fixtures/sample-bids.csv');
    if (fs.existsSync(csvPath)) {
      const fileInput = await page.$('input[type="file"]');
      if (fileInput) {
        await fileInput.setInputFiles(csvPath);
        await page.waitForTimeout(1500);
        console.log('   uploaded CSV, clicking Import button');
        // Click the Import button to actually submit
        const importBtn = await page.$('#import-btn');
        if (importBtn) {
          await importBtn.click();
          // Wait for import — could take 10-20s for 22 bids
          await page.waitForTimeout(15000);
          const result = await page.evaluate(() => {
            const el = document.getElementById('result');
            return el ? el.textContent.trim() : 'no result element';
          });
          console.log('   import result:', result.slice(0, 200));
        }
      }
    }
  }

  // 3. Capture the dashboard
  console.log('3. Capturing dashboard');
  await page.goto(BASE + '/app', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(OUT, 'actual-dashboard.png'), fullPage: false });

  // 4. Capture the pipeline
  console.log('4. Capturing pipeline');
  await page.goto(BASE + '/app/bids/pipeline', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(OUT, 'actual-pipeline.png'), fullPage: false });

  // 5. Capture the bid builder / calculator
  console.log('5. Capturing bid builder');
  await page.goto(BASE + '/app/bids/new', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(OUT, 'actual-calculator.png'), fullPage: false });

  // 6. Capture the invoices page
  console.log('6. Capturing invoices');
  await page.goto(BASE + '/app/invoices', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(OUT, 'actual-invoices.png'), fullPage: false });

  // 7. Capture the bid detail (PDF view)
  console.log('7. Capturing bid detail (first bid)');
  const firstBidHref = await page.evaluate(() => {
    const a = document.querySelector('a[href*="/app/bids/"]');
    return a ? a.href : null;
  });
  if (firstBidHref) {
    await page.goto(firstBidHref, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1500);
    await page.screenshot({ path: path.join(OUT, 'actual-bid-detail.png'), fullPage: false });
  }

  await browser.close();
  console.log('\nDone. Screenshots saved to', OUT);
})().catch(e => { console.error('FATAL:', e); process.exit(1); });
