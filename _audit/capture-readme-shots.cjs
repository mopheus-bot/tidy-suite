// Capture the README screenshots from the live deployment.
//
//   QA_EMAIL=... QA_PASSWORD=... QA_TOTP_SECRET=... \
//     node _audit/capture-readme-shots.cjs
//
// Credentials come from the environment, never from this file.
//
// Why this script exists, and what it guards against:
//
// An earlier version signed up a throwaway account and screenshotted
// whatever came back. That is how a repository ends up with images of
// the marketing site's 404 page, captioned as the bid pipeline. This
// version asserts, per screen, that the page is a real application
// page with real content, and fails loudly rather than saving a
// screenshot of a sign-in form or an empty state.
//
// It also sorts the list views. The QA account holds two kinds of
// record: seeded demo data with plausible customer names, and
// internal QA artifacts whose titles are milestone codes and
// timestamps ("H5.7 Test Bid 1787002886506"). The default sort is
// newest-first, which puts the internal artifacts on top — and a
// public screenshot full of milestone codes undercuts the claim that
// the tree's internal vocabulary was scrubbed. The seeded records are
// also the oldest ones, so sorting by creation date (ascending) or by
// amount puts them first.
//
// The account must already be enrolled in 2FA. The Corporate-tier
// gate redirects /app/* to /app/2fa-enroll until it is, so the script
// signs in through the API, answers the TOTP challenge, and captures.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

// Playwright is not a dependency of the app. Look for a local install
// first, then the global one, and fail with something actionable.
function loadPlaywright() {
  const candidates = [
    'playwright',
    '/usr/local/lib/node_modules/playwright',
    '/opt/homebrew/lib/node_modules/playwright',
  ];
  for (const id of candidates) {
    try {
      return require(id);
    } catch (_) {
      /* try the next one */
    }
  }
  console.error(
    'playwright not found. Install it with `npm i -D playwright` or ' +
      '`npm i -g playwright`, then re-run.'
  );
  process.exit(1);
}

const { chromium } = loadPlaywright();

const OUT = path.resolve(__dirname, '..', 'docs', 'screenshots');
const BASE = process.env.BASE || 'https://tidyhq.app';

const EMAIL = process.env.QA_EMAIL;
const PASSWORD = process.env.QA_PASSWORD;
const TOTP_SECRET = process.env.QA_TOTP_SECRET;

if (!EMAIL || !PASSWORD) {
  console.error('Set QA_EMAIL and QA_PASSWORD in the environment.');
  process.exit(1);
}

const DESKTOP = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 };

// ---------------------------------------------------------------- TOTP

function base32Decode(s) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const c = s.toUpperCase().replace(/=+$/g, '').replace(/\s+/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of c) {
    const i = A.indexOf(ch);
    if (i < 0) continue;
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >> bits) & 0xff);
    }
  }
  return Buffer.from(out);
}

function generateTotp(secret) {
  const k = base32Decode(secret);
  const counter = Math.floor(Date.now() / 1000 / 30);
  const buf = Buffer.alloc(8);
  let v = counter;
  for (let i = 7; i >= 0; i--) {
    buf[i] = v & 0xff;
    v = Math.floor(v / 256);
  }
  const h = crypto.createHmac('sha1', k).update(buf).digest();
  const o = h[h.length - 1] & 0x0f;
  const code =
    (((h[o] & 0x7f) << 24) |
      ((h[o + 1] & 0xff) << 16) |
      ((h[o + 2] & 0xff) << 8) |
      (h[o + 3] & 0xff)) %
    1_000_000;
  return String(code).padStart(6, '0');
}

// ---------------------------------------------------------------- sign-in

// Sign-in is done through the API rather than by driving the form.
//
// Two reasons. The form posts with fetch and the browser commits the
// session cookies asynchronously, so navigating immediately after the
// submit can land on the sign-in page — which is how a capture ends
// up photographing the sign-in form under a caption like "the bid
// pipeline". And the account sits behind a 2FA gate, which the API
// path makes explicit: better-auth answers a credential sign-in with
// twoFactorRedirect and a pending cookie, and a real session only
// exists after /api/auth/two-factor/verify-totp accepts a code.
//
// context.request shares its cookie jar with the browser context, so
// the session cookie set here is the one the pages load with.
async function signIn(context) {
  const res = await context.request.post(BASE + '/api/auth/sign-in/email', {
    data: { email: EMAIL, password: PASSWORD },
    headers: { origin: BASE },
  });
  if (!res.ok()) {
    throw new Error(
      `sign-in failed: HTTP ${res.status()} ${(await res.text()).slice(0, 200)}`
    );
  }
  const body = await res.json();

  if (body.twoFactorRedirect) {
    if (!TOTP_SECRET) {
      throw new Error(
        'the account requires 2FA but QA_TOTP_SECRET is not set. ' +
          'Enroll with the app, then export the base32 secret.'
      );
    }
    const verify = await context.request.post(
      BASE + '/api/auth/two-factor/verify-totp',
      { data: { code: generateTotp(TOTP_SECRET) }, headers: { origin: BASE } }
    );
    if (!verify.ok()) {
      throw new Error(
        `TOTP verify failed: HTTP ${verify.status()} ${(await verify.text()).slice(0, 200)}`
      );
    }
  }
  return body;
}

// ---------------------------------------------------------------- screens

// `sort` / `dir` are query parameters on the list views; see the
// sort-form in the rendered page.
const SCREENS = [
  { file: 'app-bids.png', url: '/app/prospects/bids?sort=per_visit&dir=desc', label: 'the bid pipeline' },
  { file: 'app-prospects.png', url: '/app/prospects/list?sort=created&dir=asc', label: 'the prospect list' },
  { file: 'app-customers.png', url: '/app/customers/list?sort=created&dir=asc', label: 'the customer list' },
  { file: 'app-profiles.png', url: '/app/prospects/profiles?default=1', label: 'the price profiles' },
  { file: 'app-invoices.png', url: '/app/customers/invoices?sort=number&dir=asc', label: 'the invoice list' },
  { file: 'app-dashboard.png', url: '/app', label: 'the dashboard' },
  { file: 'app-bid-generator.png', url: '/app/prospects/bids/generator', label: 'the bid builder' },
];

const BAD_TITLE = /sign in|not found|page isn|404/i;

// The two ways a capture goes wrong: a sign-in/404 page, and an empty
// state. An empty state under a caption like "the bid pipeline" is a
// false claim.
async function assertReal(page, screen) {
  const title = await page.title();
  const text = await page.evaluate(() => document.body.innerText || '');

  if (BAD_TITLE.test(title)) {
    throw new Error(`${screen.file}: page title looks wrong — "${title}"`);
  }
  if (/Sign in to TidySuite|Sign in · Tidy/.test(text)) {
    throw new Error(
      `${screen.file}: captured the sign-in page instead of ${screen.label}`
    );
  }
  const empty =
    /\b(no bids|no prospects|no customers|no invoices|no results|nothing here|create your first)\b/i.test(
      text
    );
  if (empty) {
    throw new Error(`${screen.file}: ${screen.label} is an empty state — not publishable`);
  }
  return { title, chars: text.length };
}

// The bid detail page is the one that shows the priced proposal —
// the artifact the product is built around — so it needs a real bid.
//
// The seeded demo bids are titled "<customer> — <service> (<n>x/mo)".
// The QA artifacts that share the account have milestone codes and
// timestamps in the same slot ("H5.5 Test Contract 1787001352828 —
// Renewal"), so match the seeded shape rather than just the em dash.
async function pickDemoBid(context) {
  const res = await context.request.get(BASE + '/api/bids', { headers: { origin: BASE } });
  if (!res.ok()) throw new Error(`could not list bids: HTTP ${res.status()}`);
  const body = await res.json();
  const bids = body.bids || [];
  const demo = bids.find((b) => /\s—\s.*\(\d+x\/mo\)$/.test(b.title || ''));
  if (!demo) throw new Error('no seeded demo bid found to screenshot');
  return demo;
}

// ---------------------------------------------------------------- run

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  const failures = [];

  const ctx = await browser.newContext({ ...DESKTOP });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('   [pageerror]', e.message));

  console.log('1. signing in as', EMAIL);
  await signIn(ctx);

  console.log('2. capturing the desktop screens');
  const screens = SCREENS.slice();

  const demo = await pickDemoBid(ctx);
  screens.unshift({
    file: 'app-bid-detail.png',
    url: '/app/prospects/bids/' + demo.id,
    label: 'the priced proposal',
  });

  for (const screen of screens) {
    console.log('   ->', screen.file, screen.url);
    try {
      await page.goto(BASE + screen.url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(3500);
      const info = await assertReal(page, screen);
      await page.screenshot({ path: path.join(OUT, screen.file), fullPage: false });
      console.log(`      ok — "${info.title}" (${info.chars} chars of text)`);
    } catch (err) {
      console.log('      FAILED:', err.message);
      failures.push(`${screen.file}: ${err.message}`);
    }
  }

  // No phone screenshot is taken on purpose. The app's mobile header
  // collides the notification bell and the search icon into each other
  // at phone widths, and list rows truncate to "Rivers…" / "Gre…",
  // so a phone screenshot would publish a layout bug rather than the
  // product. Fix the header before adding one back.

  await browser.close();

  if (failures.length) {
    console.error('\n' + failures.length + ' screen(s) failed:');
    for (const f of failures) console.error('  - ' + f);
    process.exit(1);
  }
  console.log('\nAll screens captured to', OUT);
})().catch((e) => {
  console.error('FATAL:', e.message);
  process.exit(1);
});
