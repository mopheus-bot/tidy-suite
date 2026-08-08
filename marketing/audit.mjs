// Tidy landing page audit — full-page + per-section screenshots
// in both light and dark mode, plus a quick console/network report.
//
// Usage: node audit.mjs [basePath]
//   basePath defaults to file:// .../marketing/index.html

import { chromium } from 'playwright';
import { fileURLToPath } from 'url';
import path from 'path';
import fs from 'fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const basePath = process.argv[2] || `file://${path.join(__dirname, 'index.html')}`;
const outDir = path.join(__dirname, 'screenshots');
fs.mkdirSync(outDir, { recursive: true });

const sections = [
  { id: 'top',              sel: 'section.hero',           label: '01-hero' },
  { id: 'trust',            sel: 'div.trust',              label: '02-trust' },
  { id: 'problem',          sel: 'section#problem',        label: '03-problem' },
  { id: 'wedge',            sel: 'section#wedge',          label: '04-wedge' },
  { id: 'how',              sel: 'section#how',            label: '05-how' },
  { id: 'inside',           sel: 'section#inside',         label: '06-inside' },
  { id: 'features',         sel: 'section#features',       label: '07-features' },
  { id: 'pricing',          sel: 'section#pricing',        label: '08-pricing' },
  { id: 'beta',             sel: 'section#beta',           label: '09-beta' },
  { id: 'faq',              sel: 'section#faq',            label: '10-faq' },
  { id: 'site-footer',      sel: 'footer.site-footer',     label: '11-footer' },
];

const consoleErrors = [];
const failedRequests = [];

async function snap(viewport, labelPrefix, theme) {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2 });
  const page = await ctx.newPage();

  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(`[${labelPrefix}] ${m.text()}`); });
  page.on('pageerror', e => consoleErrors.push(`[${labelPrefix}] pageerror: ${e.message}`));
  page.on('requestfailed', r => failedRequests.push(`[${labelPrefix}] ${r.url()} - ${r.failure()?.errorText}`));
  page.on('response', r => { if (r.status() >= 400) failedRequests.push(`[${labelPrefix}] ${r.url()} - HTTP ${r.status()}`); });

  await page.goto(basePath, { waitUntil: 'networkidle' });

  // Set theme via the toggle (it stores in localStorage as 'theme')
  await page.evaluate(t => {
    if (t === 'light') {
      document.documentElement.setAttribute('data-theme', 'light');
      localStorage.setItem('theme', 'light');
    } else {
      document.documentElement.setAttribute('data-theme', 'dark');
      localStorage.setItem('theme', 'dark');
    }
  }, theme);
  // Force reveal animation to its final state for screenshot capture.
  // The IntersectionObserver only fires for elements in the viewport, so
  // full-page screenshots otherwise leave most sections at opacity:0.
  await page.evaluate(() => {
    document.querySelectorAll('.reveal').forEach(el => el.classList.add('in'));
    document.querySelectorAll('.hero-headline .word').forEach(el => {
      el.style.opacity = '1';
      el.style.transform = 'none';
    });
    document.querySelectorAll('.hero-cta-row, .hero-stats, .hero-meta').forEach(el => {
      el.style.opacity = '1';
      el.style.transform = 'none';
    });
    document.querySelectorAll('.problem-pill').forEach((el, i) => {
      el.style.transition = 'none';
      el.style.opacity = '1';
    });
    document.querySelectorAll('.cta-word').forEach(el => {
      el.style.opacity = '1';
      el.style.transform = 'none';
    });
  });
  await page.waitForTimeout(600);

  // Hide the fixed site header so it doesn't paste itself into the middle
  // of per-section screenshots. The header is part of the page layout, but
  // it floats in the viewport, so capturing a section element below the
  // fold pulls the fixed header into the middle of the image.
  // We'll only do this for per-section captures; full-page captures are
  // not affected because the header is at the top of the document.
  const hideHeader = async () => {
    await page.evaluate(() => {
      const h = document.getElementById('siteHeader');
      if (h) {
        h.dataset.wasDisplay = h.style.display || '';
        h.style.display = 'none';
      }
    });
  };
  const restoreHeader = async () => {
    await page.evaluate(() => {
      const h = document.getElementById('siteHeader');
      if (h) {
        h.style.display = h.dataset.wasDisplay || '';
        delete h.dataset.wasDisplay;
      }
    });
  };

  // Full-page screenshot
  const fullPath = path.join(outDir, `${labelPrefix}-full.png`);
  await page.screenshot({ path: fullPath, fullPage: true });
  console.log(`✓ ${labelPrefix} full → ${path.basename(fullPath)}`);

  // Per-section screenshots
  for (const sec of sections) {
    const el = await page.$(sec.sel);
    if (!el) {
      console.log(`  ✗ ${sec.sel} not found`);
      continue;
    }
    const secPath = path.join(outDir, `${labelPrefix}-${sec.label}.png`);
    // Scroll the section into view, then briefly hide the fixed header so
    // it doesn't get pasted into the middle of the section capture.
    await el.scrollIntoViewIfNeeded();
    await page.waitForTimeout(200);
    await hideHeader();
    await page.waitForTimeout(50);
    await el.screenshot({ path: secPath });
    await restoreHeader();
    console.log(`  ✓ ${labelPrefix} ${sec.label}`);
  }

  await browser.close();
}

const viewports = [
  { width: 1280, height: 800, label: 'desktop' },
  { width: 375,  height: 812, label: 'mobile'  },
];

for (const vp of viewports) {
  for (const theme of ['dark', 'light']) {
    await snap(vp, `${vp.label}-${theme}`, theme);
  }
}

console.log('\n=== AUDIT SUMMARY ===');
if (failedRequests.length === 0) console.log('✓ no failed network requests');
else failedRequests.forEach(f => console.log('  ✗', f));
if (consoleErrors.length === 0) console.log('✓ no console errors');
else consoleErrors.forEach(f => console.log('  ✗', f));
