// Debug: load just the image
const { chromium } = require('/usr/local/lib/node_modules/playwright');

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  page.on('console', m => console.log('PAGE:', m.text()));
  page.on('requestfailed', r => console.log('FAILED:', r.url(), '::', r.failure()?.errorText));
  page.on('response', r => {
    if (r.url().includes('/imgs/')) {
      console.log('RESP:', r.url(), '->', r.status(), r.headers()['content-type']);
    }
  });

  await page.goto('http://localhost:8787/imgs/pdf.png', { waitUntil: 'networkidle', timeout: 10000 });
  const dim = await page.evaluate(() => ({
    iw: window.innerWidth, ih: window.innerHeight,
    bodyHTML: document.body.innerHTML.slice(0, 200),
  }));
  console.log('Page dims:', dim);

  await browser.close();
})();
