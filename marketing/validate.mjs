// Playwright validation for Tidy landing page
// Checks: no 404s on media, no console errors, mobile + desktop renders

import { chromium } from 'playwright';
import { fileURLToPath } from 'url';
import path from 'path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pagePath = `file://${path.join(__dirname, 'index.html')}`;

const failed = [];
const consoleErrors = [];
const failedRequests = [];

async function validate(viewport, label) {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();

  page.on('console', msg => {
    if (msg.type() === 'error') consoleErrors.push(`[${label}] ${msg.text()}`);
  });
  page.on('pageerror', err => {
    consoleErrors.push(`[${label}] pageerror: ${err.message}`);
  });
  page.on('requestfailed', req => {
    failedRequests.push(`[${label}] ${req.url()} - ${req.failure()?.errorText}`);
  });
  page.on('response', resp => {
    if (resp.status() >= 400) {
      failedRequests.push(`[${label}] ${resp.url()} - HTTP ${resp.status()}`);
    }
  });

  await page.goto(pagePath, { waitUntil: 'networkidle' });
  await page.waitForTimeout(800);

  // Take screenshot
  const shotPath = `validate-${label}.png`;
  await page.screenshot({ path: shotPath, fullPage: true });
  console.log(`[${label}] screenshot → ${shotPath}`);

  // Check hero video
  const video = await page.$('video');
  if (video) {
    const src = await video.getAttribute('src');
    const readyState = await video.evaluate(v => v.readyState);
    const naturalWidth = await video.evaluate(v => v.videoWidth);
    const naturalHeight = await video.evaluate(v => v.videoHeight);
    console.log(`[${label}] video src=${src} readyState=${readyState} ${naturalWidth}x${naturalHeight}`);
    if (readyState < 1) failed.push(`[${label}] video not loaded (readyState=${readyState})`);
    if (naturalWidth < 1000) failed.push(`[${label}] video low-res (${naturalWidth}x${naturalHeight})`);
  } else {
    failed.push(`[${label}] no <video> found`);
  }

  // Check theme toggle
  const themeBtn = await page.$('#themeToggle');
  if (!themeBtn) failed.push(`[${label}] no theme toggle`);

  // Check key sections present
  for (const sel of ['#problem', '#wedge', '#how', '#features', '#pricing', '#beta', '#faq', 'footer.site-footer']) {
    const el = await page.$(sel);
    if (!el) failed.push(`[${label}] missing section: ${sel}`);
  }

  // Check no broken images
  const imgs = await page.$$('img');
  for (const img of imgs) {
    const broken = await img.evaluate(i => i.naturalWidth === 0 && i.complete);
    if (broken) failed.push(`[${label}] broken <img>: ${await img.getAttribute('src')}`);
  }

  // Test theme toggle click
  if (themeBtn) {
    const before = await page.getAttribute('html', 'data-theme');
    await themeBtn.click();
    await page.waitForTimeout(200);
    const after = await page.getAttribute('html', 'data-theme');
    if (before === after) failed.push(`[${label}] theme toggle did not flip (${before} → ${after})`);
    console.log(`[${label}] theme toggle: ${before} → ${after}`);
  }

  // Test FAQ accordion
  const firstFaq = await page.$('details.faq-item');
  if (firstFaq) {
    await firstFaq.click();
    await page.waitForTimeout(200);
    const open = await firstFaq.evaluate(d => d.open);
    if (!open) failed.push(`[${label}] FAQ accordion did not open`);
  }

  await browser.close();
}

await validate({ width: 1280, height: 800 }, 'desktop');
await validate({ width: 375, height: 812 }, 'mobile');

console.log('\n=== VALIDATION SUMMARY ===');
if (failed.length === 0) console.log('✓ no functional issues');
else failed.forEach(f => console.log('  ✗', f));

if (failedRequests.length === 0) console.log('✓ no failed network requests');
else failedRequests.forEach(f => console.log('  ✗', f));

if (consoleErrors.length === 0) console.log('✓ no console errors');
else consoleErrors.forEach(f => console.log('  ✗', f));

process.exit(failed.length + failedRequests.length + consoleErrors.length > 0 ? 1 : 0);
