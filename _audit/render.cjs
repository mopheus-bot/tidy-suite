// Render every marketing page in both themes, both viewports.
// Usage: node _audit/render.cjs
const { chromium } = require('/usr/local/lib/node_modules/playwright');
const path = require('path');
const fs = require('fs');

const OUT = path.resolve(__dirname, '../_audit_screenshots');
const PAGES = ['index', 'about', 'contact', 'privacy', 'terms', '404'];
const BASE = process.env.BASE_URL || 'http://localhost:8787';

const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
];

const THEMES = ['dark', 'light'];

(async () => {
  fs.mkdirSync(path.join(OUT, 'dark', 'desktop'), { recursive: true });
  fs.mkdirSync(path.join(OUT, 'dark', 'mobile'), { recursive: true });
  fs.mkdirSync(path.join(OUT, 'light', 'desktop'), { recursive: true });
  fs.mkdirSync(path.join(OUT, 'light', 'mobile'), { recursive: true });

  const browser = await chromium.launch();
  const context = await browser.newContext();
  const page = await context.newPage();

  // Block the CF analytics beacon — keeps the audit clean.
  await context.route('**/static.cloudflareinsights.com/**', (r) => r.abort());
  await context.route('**/fonts.googleapis.com/**', (r) => r.abort());
  await context.route('**/fonts.gstatic.com/**', (r) => r.abort());

  for (const vp of VIEWPORTS) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    for (const theme of THEMES) {
      for (const name of PAGES) {
        const url = name === '404'
          ? `${BASE}/404.html`  // The static 404.html is what CF Pages serves for unknown paths.
          : `${BASE}/${name}.html`;
        try {
          // reducedMotion: 'reduce' tells the page's CSS to skip reveal
          // animations — otherwise IntersectionObserver-driven .reveal
          // elements stay opacity:0 in a full-page screenshot.
          await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: theme });
          await page.goto(url, { waitUntil: 'networkidle', timeout: 15000 });
        } catch (e) {
          console.log(`[skip] ${url}: ${e.message}`);
          continue;
        }
        // Force theme by setting data-theme and overriding any prefers-color-scheme logic.
        await page.evaluate((t) => {
          const root = document.documentElement;
          root.setAttribute('data-theme', t);
          try { localStorage.setItem('tidy-theme', t); } catch {}
        }, theme);
        // Force all reveal elements to be visible regardless of scroll.
        await page.evaluate(() => {
          document.querySelectorAll('.reveal').forEach((el) => el.classList.add('in'));
          // Force-load lazy images — Playwright's fullPage screenshot
          // scrolls quickly, which doesn't give IntersectionObserver
          // enough time to load below-the-fold images.
          document.querySelectorAll('img[loading="lazy"]').forEach((img) => {
            img.loading = 'eager';
            // Re-trigger the load by reassigning the src.
            const src = img.getAttribute('src');
            if (src) { img.src = src; }
          });
        });
        // Wait for images to actually decode.
        await page.evaluate(() =>
          Promise.all(
            Array.from(document.querySelectorAll('img'))
              .filter((img) => !img.complete)
              .map(
                (img) =>
                  new Promise((res) => {
                    img.addEventListener('load', res, { once: true });
                    img.addEventListener('error', res, { once: true });
                    // 2s hard cap per image.
                    setTimeout(res, 2000);
                  })
              )
          )
        );
        await page.waitForTimeout(400);

        const outPath = path.join(OUT, theme, vp.name, `${name}.png`);
        await page.screenshot({ path: outPath, fullPage: true });
        console.log(`[ok] ${theme}/${vp.name}/${name}.png`);
      }
    }
  }

  await browser.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
