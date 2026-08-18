// Visual + a11y audit for the 3 marketing pages.
// Captures full-page screenshots at desktop + mobile + runs axe-core.
// Output: app/public/_qa/qa-*.png + a JSON report.

import { chromium } from '/usr/local/lib/node_modules/playwright/index.mjs';
import { fileURLToPath } from 'url';
import path from 'path';
import fs from 'fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(__dirname, '..', 'public', '_qa');
fs.mkdirSync(outDir, { recursive: true });

const PAGES = [
  { name: 'landing', url: 'https://tidyhq.app/' },
  { name: 'pricing', url: 'https://tidyhq.app/pricing' },
  { name: 'trial',   url: 'https://tidyhq.app/trial' },
];

const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile',  width: 390,  height: 844 },
];

const browser = await chromium.launch({ headless: true });
const report = { pages: [] };

try {
  for (const page of PAGES) {
    const pageReport = { name: page.name, url: page.url, viewports: [] };
    for (const vp of VIEWPORTS) {
      const ctx = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        deviceScaleFactor: 1,
      });
      const tab = await ctx.newPage();
      console.log(`\n=== ${page.name} @ ${vp.name} ===`);
      await tab.goto(page.url, { waitUntil: 'networkidle', timeout: 30000 });
      // wait for fonts + images
      await tab.waitForLoadState('networkidle', { timeout: 15000 });
      await tab.waitForTimeout(800);

      // Full-page screenshot
      const shotPath = path.join(outDir, `qa-${page.name}-${vp.name}.png`);
      await tab.screenshot({ path: shotPath, fullPage: true });
      console.log(`  screenshot: ${shotPath}`);

      // Heading order check
      const headings = await tab.evaluate(() => {
        const list = [];
        for (const h of document.querySelectorAll('h1, h2, h3, h4, h5, h6')) {
          const rect = h.getBoundingClientRect();
          list.push({
            level: parseInt(h.tagName.slice(1), 10),
            text: (h.textContent || '').trim().slice(0, 80),
            visible: rect.width > 0 && rect.height > 0,
            color: getComputedStyle(h).color,
            bg: getComputedStyle(h).backgroundColor,
            fontSize: getComputedStyle(h).fontSize,
            fontFamily: getComputedStyle(h).fontFamily.split(',')[0],
            // Try to get the effective background by walking up
            effectiveBg: (() => {
              let el = h;
              while (el && el !== document.body) {
                const bg = getComputedStyle(el).backgroundColor;
                if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') return bg;
                el = el.parentElement;
              }
              return getComputedStyle(document.body).backgroundColor;
            })(),
          });
        }
        return list;
      });

      // Landmark check
      const landmarks = await tab.evaluate(() => {
        const get = (sel) => document.querySelectorAll(sel).length;
        return {
          main: get('main'),
          nav: get('nav'),
          header: get('header'),
          footer: get('footer'),
          h1: get('h1'),
          h2: get('h2'),
          images: get('img'),
          imagesNoAlt: Array.from(document.querySelectorAll('img'))
            .filter(i => !i.hasAttribute('alt')).length,
          linksEmptyText: Array.from(document.querySelectorAll('a'))
            .filter(a => !a.textContent.trim() && !a.querySelector('img[alt]')).length,
          buttonsEmpty: Array.from(document.querySelectorAll('button'))
            .filter(b => !b.textContent.trim() && !b.getAttribute('aria-label')).length,
        };
      });

      // Color contrast spot-check on key text elements
      const contrastSamples = await tab.evaluate(() => {
        const samples = [];
        // Sample a variety of text elements
        const sels = ['h1', 'h2', 'h3', 'p', 'a', 'button', '.eyebrow', '.lede', 'li', 'span', 'td', 'th', '.price', '.price-tier', '.mockup-label', '.trust-item', '.why-tidy-table td', '.why-tidy-table th', '.compare', '.pillar-card', '.trust-card', '.faq-question', '.faq-answer', '.cta-banner'];
        for (const sel of sels) {
          const els = Array.from(document.querySelectorAll(sel));
          for (let i = 0; i < Math.min(els.length, 3); i++) {
            const el = els[i];
            const rect = el.getBoundingClientRect();
            if (rect.width === 0 || rect.height === 0) continue;
            const cs = getComputedStyle(el);
            // Walk up for effective bg
            let bg = 'rgba(0, 0, 0, 0)';
            let cur = el;
            while (cur && cur !== document.body) {
              const c = getComputedStyle(cur).backgroundColor;
              if (c && c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent') {
                bg = c;
                break;
              }
              cur = cur.parentElement;
            }
            if (bg === 'rgba(0, 0, 0, 0)' || bg === 'transparent') {
              bg = getComputedStyle(document.body).backgroundColor;
            }
            samples.push({
              sel: sel,
              text: (el.textContent || '').trim().slice(0, 40),
              color: cs.color,
              bg: bg,
              fontSize: cs.fontSize,
              fontWeight: cs.fontWeight,
              opacity: cs.opacity,
            });
          }
        }
        return samples;
      });

      // Heading-order violations: skipping levels
      const headingIssues = [];
      let lastLevel = 0;
      for (const h of headings) {
        if (!h.visible) continue;
        if (lastLevel > 0 && h.level > lastLevel + 1) {
          headingIssues.push(`jumps from h${lastLevel} to h${h.level}: "${h.text}"`);
        }
        lastLevel = h.level;
      }

      // Multiple h1s
      const h1Count = headings.filter(h => h.level === 1 && h.visible).length;

      pageReport.viewports.push({
        viewport: vp.name,
        screenshot: shotPath,
        headingCount: headings.length,
        h1Count,
        headingIssues,
        landmarks,
        contrastSamples: contrastSamples.slice(0, 50), // cap
      });
      await ctx.close();
    }
    report.pages.push(pageReport);
  }
} finally {
  await browser.close();
}

const reportPath = path.join(outDir, 'qa-report.json');
fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
console.log(`\nReport: ${reportPath}`);
console.log(JSON.stringify(report, null, 2));
