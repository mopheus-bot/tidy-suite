// Tidy full-site visual audit — runs against the LIVE URL.
// Captures: marketing site (/) + SaaS app (/app), desktop+mobile, light+dark.
// Output: marketing/screenshots/2026-08-08-rerun/ (full-page + per-section)
//
// Usage: node audit-live.mjs [baseUrl]
//   baseUrl defaults to https://tidy.tidyhq.app

import { chromium } from 'playwright';
import { fileURLToPath } from 'url';
import path from 'path';
import fs from 'fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const baseUrl = process.argv[2] || 'https://tidy.tidyhq.app';
const outDir = path.join(__dirname, 'screenshots', '2026-08-08-rerun');
fs.mkdirSync(outDir, { recursive: true });

const targets = [
  {
    name: 'marketing',
    url: baseUrl + '/',
    sections: [
      { sel: 'section.hero',       label: '01-hero' },
      { sel: '.trust',             label: '02-trust' },
      { sel: 'section#problem',    label: '03-problem' },
      { sel: 'section#wedge',      label: '04-wedge' },
      { sel: 'section#how',        label: '05-how' },
      { sel: 'section#inside',     label: '06-inside' },
      { sel: 'section#features',   label: '07-features' },
      { sel: 'section#pricing',    label: '08-pricing' },
      { sel: 'section#beta',       label: '09-beta' },
      { sel: 'section#faq',        label: '10-faq' },
      { sel: 'footer.site-footer', label: '11-footer' },
    ],
  },
  {
    name: 'app',
    url: baseUrl + '/app',
    sections: [
      { sel: 'header',           label: '01-header' },
      { sel: 'main, section, .container, body > div', label: '02-main' },
    ],
  },
];

const viewports = [
  { width: 1280, height: 800, label: 'desktop' },
  { width: 375,  height: 812, label: 'mobile'  },
];

const consoleErrors = [];
const failedRequests = [];

async function snap(target, viewport, theme) {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2 });
  const page = await ctx.newPage();

  const tag = `${target.name}-${viewport.label}-${theme}`;
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(`[${tag}] ${m.text()}`); });
  page.on('pageerror', e => consoleErrors.push(`[${tag}] pageerror: ${e.message}`));
  page.on('requestfailed', r => failedRequests.push(`[${tag}] ${r.url()} - ${r.failure()?.errorText}`));
  page.on('response', r => { if (r.status() >= 400) failedRequests.push(`[${tag}] ${r.url()} - HTTP ${r.status()}`); });

  console.log(`\n→ ${tag} (${target.url})`);
  await page.goto(target.url, { waitUntil: 'networkidle', timeout: 30000 });

  // Force theme + reveal animations to their final state
  await page.evaluate(t => {
    localStorage.setItem('tidy-theme', t);
    document.documentElement.setAttribute('data-theme', t);
  }, theme);
  await page.evaluate(() => {
    document.querySelectorAll('.reveal').forEach(el => el.classList.add('in'));
    document.querySelectorAll('.hero-headline .word, .cta-word').forEach(el => {
      el.style.opacity = '1'; el.style.transform = 'none';
    });
    document.querySelectorAll('.hero-cta-row, .hero-stats, .hero-meta').forEach(el => {
      el.style.opacity = '1'; el.style.transform = 'none';
    });
    document.querySelectorAll('.problem-pill').forEach(el => {
      el.style.transition = 'none'; el.style.opacity = '1';
    });
  });
  await page.waitForTimeout(800);

  // Full-page
  const fullPath = path.join(outDir, `${tag}-full.png`);
  await page.screenshot({ path: fullPath, fullPage: true });
  console.log(`  ✓ full → ${path.basename(fullPath)}`);

  // Per-section
  for (const sec of target.sections) {
    try {
      const el = await page.$(sec.sel);
      if (!el) { console.log(`  ✗ ${sec.sel} not found`); continue; }
      await el.scrollIntoViewIfNeeded();
      await page.waitForTimeout(150);
      // Hide fixed header for clean per-section capture
      await page.evaluate(() => {
        const h = document.getElementById('siteHeader');
        if (h) { h.dataset.wasDisplay = h.style.display || ''; h.style.display = 'none'; }
      });
      await page.waitForTimeout(50);
      const secPath = path.join(outDir, `${tag}-${sec.label}.png`);
      await el.screenshot({ path: secPath });
      await page.evaluate(() => {
        const h = document.getElementById('siteHeader');
        if (h) { h.style.display = h.dataset.wasDisplay || ''; delete h.dataset.wasDisplay; }
      });
      console.log(`  ✓ ${sec.label}`);
    } catch (e) {
      console.log(`  ✗ ${sec.sel} error: ${e.message}`);
    }
  }

  await browser.close();
}

for (const target of targets) {
  for (const vp of viewports) {
    for (const theme of ['dark', 'light']) {
      try {
        await snap(target, vp, theme);
      } catch (e) {
        console.log(`✗ ${target.name} ${vp.label} ${theme} failed: ${e.message}`);
      }
    }
  }
}

console.log('\n=== AUDIT SUMMARY ===');
if (failedRequests.length === 0) console.log('✓ no failed network requests');
else failedRequests.forEach(f => console.log('  ✗', f));
if (consoleErrors.length === 0) console.log('✓ no console errors');
else consoleErrors.forEach(f => console.log('  ✗', f));
console.log(`\nScreenshots: ${outDir}`);
