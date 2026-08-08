const { chromium } = require('/usr/local/lib/node_modules/playwright');
(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  page.on('response', r => {
    if (r.url().includes('127.0.0.1:8788')) {
      console.log('RESP', r.status(), r.url());
    }
  });
  page.on('requestfailed', r => console.log('FAIL', r.url(), r.failure()?.errorText));
  const resp = await page.goto('http://127.0.0.1:8788/app', { waitUntil: 'domcontentloaded' });
  console.log('Final status:', resp?.status());
  console.log('Title:', await page.title());
  await browser.close();
})();
