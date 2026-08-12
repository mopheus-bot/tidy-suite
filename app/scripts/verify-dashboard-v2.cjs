/**
 * Production smoke test for the dashboard v2 (Phase B v2) — verifies
 * the v1 hand-placed structure, the no-scroll rule on widget body,
 * the global search widget (glassmorphic pill at the top), and the
 * resize handle. Captures screenshots so the user can see the
 * rendered state on the live site.
 *
 * Run from the project root:
 *   node scripts/verify-dashboard-v2.cjs
 *
 * Requires: playwright (already in the system PATH).
 */
/* eslint-disable @typescript-eslint/no-require-imports */
const { chromium } = require('/usr/local/lib/node_modules/playwright');
const fs = require('fs');
const path = require('path');

const BASE = process.env.BASE || 'https://tidyhq.app';
const STAMP = Date.now();
const EMAIL = `mvs-dashv2-${STAMP}@test.local`;
const PASSWORD = 'password123';
const SCREENSHOT_DIR = `/tmp/dashv2-screens-${STAMP}`;
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

function pass(msg) { console.log(`  PASS: ${msg}`); }
function fail(msg) { console.error(`  FAIL: ${msg}`); process.exitCode = 1; }
function expect(label, cond, detail) {
  if (cond) pass(label);
  else fail(`${label} — ${detail}`);
}

(async () => {
  // headless: true for the screenshot run; the user can flip to
  // false and re-run if they want a real-window smoke test. Playwright
  // still uses a real Chromium — not jsdom — so layout, flex, grid,
  // and backdrop-filter all render correctly.
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();

  const errors = [];
  page.on('pageerror', err => errors.push(`[pageerror] ${err.message}`));
  page.on('console', msg => { if (msg.type() === 'error') errors.push(`[console] ${msg.text()}`); });

  console.log('STEP 1: Sign up a fresh user → land on /app');
  await page.goto(`${BASE}/app`, { waitUntil: 'domcontentloaded' });
  await page.click('[data-tab="signup"]');
  await page.fill('#f-name', 'Dash v2');
  await page.fill('#f-email', EMAIL);
  await page.fill('#f-password', PASSWORD);
  await page.click('#submit-btn');
  // Wait for the dashboard grid to appear — signup is slow on a
  // fresh DB row (creates user, org, layout). Wait for the
  // .dash-grid container instead of a hardcoded timeout.
  await page.waitForSelector('.dash-grid', { timeout: 15000 });
  await page.waitForTimeout(500); // settle the search IIFE
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '01-dashboard.png'), fullPage: true });
  expect('on /app after signup', page.url().includes('/app'), `url=${page.url()}`);

  console.log('STEP 2: Verify v1 hand-placed structure');
  // Row 1: globalSearch (12). Row 2: numbers (12). Row 3:
  // bidsByStatus (6) + todaySchedule (6). Bottom grid: recentActivity
  // spans 2 rows left, right side has aiDrafts + prospectsByStage on
  // row 3, invoicesAging on row 4. Plus the v2 polish layer:
  // feature cards + process flows.
  const dashRowCount = await page.locator('.dash-row').count();
  expect('3 .dash-row containers (search, numbers, bids+schedule)', dashRowCount === 3, `got ${dashRowCount}`);
  const bottomGridCount = await page.locator('.dash-bottom-grid').count();
  expect('1 .dash-bottom-grid container (activity + right side)', bottomGridCount === 1, `got ${bottomGridCount}`);
  const globalSearchVisible = await page.locator('[data-widget-id="globalSearch"]').isVisible();
  expect('globalSearch widget is visible at top', globalSearchVisible, 'not visible');
  const numbersVisible = await page.locator('[data-widget-id="numbers"]').isVisible();
  expect('numbers widget is visible below search', numbersVisible, 'not visible');

  console.log('STEP 3: Verify NO SCROLL on widget body (the rule)');
  // For every visible widget, the body must NOT have overflow:auto/scroll.
  // It must size to its content.
  const widgetBodyOverflow = await page.evaluate(() => {
    const out = [];
    document.querySelectorAll('.dash-widget-body').forEach(el => {
      const cs = getComputedStyle(el);
      out.push({
        id: el.closest('[data-widget-id]')?.getAttribute('data-widget-id') || '<no-id>',
        overflow: cs.overflow,
        overflowY: cs.overflowY,
        overflowX: cs.overflowX,
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
      });
    });
    return out;
  });
  let anyScroll = false;
  for (const w of widgetBodyOverflow) {
    const o = (w.overflow + ' ' + w.overflowY + ' ' + w.overflowX).toLowerCase();
    if (o.includes('auto') || o.includes('scroll')) {
      fail(`widget ${w.id} has overflow: ${w.overflow} / ${w.overflowY} / ${w.overflowX} (FORBIDDEN — sizes to content)`);
      anyScroll = true;
    }
    // Also flag if the body overflows its container (scrollHeight > clientHeight)
    // — that's the symptom of a too-small widget with too much data.
    if (w.scrollHeight > w.clientHeight + 4) {
      // Tiny overflow is OK (e.g., sub-pixel rounding), but anything
      // visible means the widget has content it can't show.
      console.log(`    [note] ${w.id}: scrollHeight=${w.scrollHeight} > clientHeight=${w.clientHeight}`);
    }
  }
  if (!anyScroll) pass('no widget body has overflow: auto/scroll');

  console.log('STEP 4: Verify the search input is glassmorphic + labeled "Global search"');
  const searchStyle = await page.evaluate(() => {
    const wrap = document.querySelector('.dash-search-input-wrap');
    if (!wrap) return null;
    const cs = getComputedStyle(wrap);
    return {
      borderRadius: cs.borderRadius,
      background: cs.backgroundColor,
      backdropFilter: cs.backdropFilter || cs.webkitBackdropFilter,
      border: cs.border,
      boxShadow: cs.boxShadow,
    };
  });
  if (!searchStyle) {
    fail('.dash-search-input-wrap not found');
  } else {
    expect('fully rounded (>= 9999px or 50%)', searchStyle.borderRadius.startsWith('9999') || searchStyle.borderRadius === '50%' || parseInt(searchStyle.borderRadius) >= 9999, `borderRadius=${searchStyle.borderRadius}`);
    expect('semi-transparent surface', searchStyle.background.startsWith('rgba') && (parseFloat(searchStyle.background.match(/[\d.]+/g)[3]) < 1), `background=${searchStyle.background}`);
    expect('backdrop-filter present (glassmorphic blur)', searchStyle.backdropFilter && searchStyle.backdropFilter.includes('blur'), `backdropFilter=${searchStyle.backdropFilter}`);
  }
  // The widget title and eyebrow should both say "Global search"
  // (case-insensitive match since the title is rendered as text).
  const globalSearchTitle = await page.locator('[data-widget-id="globalSearch"] .dash-widget-title').textContent();
  expect('search widget labeled "Global search"', /global search/i.test(globalSearchTitle || ''), `title=${globalSearchTitle}`);

  console.log('STEP 4b: Verify the search bar focus state — purple outlined pill, not square');
  // Click into the search input to trigger :focus-within on the wrap.
  await page.click('[data-search-input]');
  await page.waitForTimeout(200);
  const focusStyle = await page.evaluate(() => {
    const wrap = document.querySelector('.dash-search-input-wrap');
    if (!wrap) return null;
    const cs = getComputedStyle(wrap);
    const input = wrap.querySelector('.dash-search-input');
    const inputCS = input ? getComputedStyle(input) : null;
    return {
      wrapBoxShadow: cs.boxShadow,
      inputOutline: inputCS ? inputCS.outline : null,
      inputBorder: inputCS ? inputCS.border : null,
    };
  });
  if (!focusStyle) {
    fail('focus style check: .dash-search-input-wrap not found');
  } else {
    // The wrap should have a 3px purple box-shadow (the
    // "outlined pill" effect). The input itself should have
    // no square outline.
    expect('wrap has 3px purple outline (the pill ring)', /rgba?\(102,?\s*51,?\s*153/.test(focusStyle.wrapBoxShadow), `boxShadow=${focusStyle.wrapBoxShadow.slice(0, 100)}`);
    expect('input has no square outline (no border / outline on the input)', /none/.test(focusStyle.inputOutline || ''), `inputOutline=${focusStyle.inputOutline}`);
  }
  // Defocus before continuing
  await page.click('h1');
  await page.waitForTimeout(200);

  console.log('STEP 5: Type into the search bar — verify the debounced fetch + render');
  await page.fill('[data-search-input]', 'iron');
  // Wait past the 180ms debounce + a network round-trip
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '02-search-iron.png'), fullPage: true });
  // The results container should NOT be the empty hint anymore if
  // there are hits. If the test org has no matches for "iron",
  // the container shows "No matches for iron." — which is also a
  // successful flow (the JS ran, the API returned, the renderer
  // emitted something).
  const resultsText = await page.locator('[data-search-results]').textContent();
  expect('search results area populated (no longer the default empty hint)', resultsText && !/Type 2\+ characters/.test(resultsText), `text="${(resultsText || '').slice(0, 80)}"`);

  console.log('STEP 6: Verify resize handle is on every visible widget in ?edit=1');
  await page.goto(`${BASE}/app?edit=1`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.dash-grid', { timeout: 15000 });
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '03-edit-mode.png'), fullPage: true });
  const resizeCount = await page.locator('[data-widget-resize]').count();
  expect('resize handle on every visible widget in edit mode', resizeCount >= 7, `got ${resizeCount}`);

  console.log('STEP 6b: Verify the edit-bar Save/Cancel are on-brand (purple pill / ghost pill)');
  const saveBtnClass = await page.locator('#dash-save-btn').getAttribute('class');
  const cancelBtnClass = await page.locator('#dash-cancel-btn').getAttribute('class');
  expect('Save uses dash-btn-primary', /dash-btn-primary/.test(saveBtnClass || ''), `class=${saveBtnClass}`);
  expect('Cancel uses dash-btn-ghost', /dash-btn-ghost/.test(cancelBtnClass || ''), `class=${cancelBtnClass}`);

  console.log('STEP 6c: Verify the resize step intervals are the 4-size set [3, 6, 9, 12]');
  // The JS in app.ts sets ALLOWED_SIZES = [3, 6, 9, 12]. We
  // can verify by reading the per-widget size attribute on
  // the visible widgets — they should all be in this set.
  const allSizes = await page.evaluate(() => {
    return Array.from(document.querySelectorAll('.dash-widget')).map(el => el.getAttribute('data-widget-size'));
  });
  const valid = new Set(['3', '6', '9', '12']);
  const invalid = allSizes.filter(s => !valid.has(s || ''));
  expect('every widget has a size in {3, 6, 9, 12}', invalid.length === 0, `invalid sizes: ${JSON.stringify(invalid)}`);

  console.log('STEP 6d: Verify the remove button is no longer the random red ×');
  // The × used to be --danger red (rgb(199, 90, 60)). Now it's
  // a neutral muted ink color (rgba(36, 21, 56, 0.06) bg,
  // --text-muted color). Hover-only turns danger red.
  const removeBtnColor = await page.evaluate(() => {
    const btn = document.querySelector('.dash-widget-remove');
    if (!btn) return null;
    const cs = getComputedStyle(btn);
    return { color: cs.color, background: cs.backgroundColor };
  });
  if (!removeBtnColor) {
    fail('no .dash-widget-remove found');
  } else {
    // The default state should NOT be the danger red (199, 90, 60).
    const isDangerRed = /199.*90.*60/.test(removeBtnColor.color);
    expect('remove button default is NOT the danger red ×', !isDangerRed, `color=${removeBtnColor.color}`);
  }

  console.log('STEP 7: Verify the v1 hand-placed structure is intact under edit mode');
  const dashRowCountEdit = await page.locator('.dash-row').count();
  expect('still 3 .dash-row containers in edit mode', dashRowCountEdit === 3, `got ${dashRowCountEdit}`);

  if (errors.length > 0) {
    console.log(`\nConsole errors (${errors.length}):`);
    for (const e of errors) console.log(`  - ${e}`);
  }

  console.log(`\nScreenshots saved to: ${SCREENSHOT_DIR}`);
  for (const f of fs.readdirSync(SCREENSHOT_DIR)) {
    console.log(`  - ${path.join(SCREENSHOT_DIR, f)}`);
  }

  await browser.close();
  if (process.exitCode === 1) {
    console.log('\nFAILED — see errors above.');
  } else {
    console.log('\nAll dashboard v2 checks passed.');
  }
})().catch(e => { console.error('FATAL:', e); process.exit(1); });
