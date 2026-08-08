// Debug: check the actual state of the mockup images
const { chromium } = require('/usr/local/lib/node_modules/playwright');
const path = require('path');

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  page.on('console', m => console.log('PAGE:', m.text()));
  page.on('requestfailed', r => console.log('FAILED:', r.url(), r.failure()?.errorText));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('http://localhost:8787/index.html', { waitUntil: 'networkidle' });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => {
    document.querySelectorAll('.reveal').forEach(el => el.classList.add('in'));
  });
  await page.waitForTimeout(1500);

  const info = await page.evaluate(() => {
    const imgs = Array.from(document.querySelectorAll('.mockup-card img'));
    return imgs.map(img => ({
      src: img.currentSrc || img.src,
      naturalWidth: img.naturalWidth,
      naturalHeight: img.naturalHeight,
      complete: img.complete,
      display: getComputedStyle(img).display,
      visibility: getComputedStyle(img).visibility,
      opacity: getComputedStyle(img).opacity,
      filter: getComputedStyle(img).filter,
      width: img.offsetWidth,
      height: img.offsetHeight,
    }));
  });
  console.log('Mockup image states:', JSON.stringify(info, null, 2));

  await browser.close();
})();
