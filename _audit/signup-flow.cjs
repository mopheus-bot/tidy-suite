// Test the signup flow end-to-end against the LIVE production site
const { chromium } = require('/usr/local/lib/node_modules/playwright');

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },  // mobile viewport to match the user's screenshot
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2,
  });
  const page = await ctx.newPage();
  page.on('console', m => console.log('PAGE:', m.text()));
  page.on('requestfailed', r => console.log('FAIL:', r.url().slice(0, 80), '::', r.failure()?.errorText));
  page.on('response', r => {
    if (r.url().includes('tidy.tidyhq.app/api/auth') || r.url().includes('tidy.tidyhq.app/app')) {
      console.log('RESP', r.status(), r.url().slice(0, 80));
    }
  });

  const TIMESTAMP = Date.now();
  const testEmail = `audit-${TIMESTAMP}@example.com`;
  const testPassword = 'audit-test-1234';

  console.log('\n=== 1. Visit /app (the sign-in/up page) ===');
  await page.goto('https://tidy.tidyhq.app/app', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  const title1 = await page.title();
  const h1Text1 = await page.textContent('h1').catch(() => 'no h1');
  console.log('title:', title1);
  console.log('h1:', h1Text1);

  console.log('\n=== 2. Click "Sign up" tab ===');
  try {
    await page.click('[data-tab="signup"]', { timeout: 5000 });
    await page.waitForTimeout(500);
    const h1AfterTab = await page.textContent('h1');
    const subText = await page.textContent('.auth-sub').catch(() => 'no sub');
    const submitText = await page.textContent('#submit-btn').catch(() => 'no btn');
    console.log('h1 after tab:', h1AfterTab);
    console.log('sub after tab:', subText);
    console.log('submit btn after tab:', submitText);
    const nameFieldVisible = await page.isVisible('[data-field="name"]');
    console.log('name field visible:', nameFieldVisible);
  } catch (e) {
    console.log('tab click failed:', e.message.split('\n')[0]);
  }

  console.log('\n=== 3. Fill form and submit ===');
  await page.fill('#f-name', 'Audit User');
  await page.fill('#f-email', testEmail);
  await page.fill('#f-password', testPassword);
  await page.click('#submit-btn');
  await page.waitForTimeout(3000);

  // Check where we ended up
  const finalUrl = page.url();
  const finalTitle = await page.title();
  const h1Final = await page.textContent('h1').catch(() => 'no h1');
  const bodyText = await page.evaluate(() => document.body.innerText.slice(0, 500));
  console.log('final url:', finalUrl);
  console.log('final title:', finalTitle);
  console.log('h1:', h1Final);
  console.log('body text (first 500):', bodyText);

  await browser.close();
})().catch(e => { console.error('FATAL:', e); process.exit(1); });
