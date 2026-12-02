#!/usr/bin/env node
/**
 * H1.1 v4 (2026-08-17) — End-to-end SAML SSO round-trip verification.
 *
 * Flow:
 *   1. Submit the stubidp.sustainsys.com form with our CF Access app's
 *      ACS URL + Audience + the test email tidy-test-account@proton.me.
 *   2. stubidp POSTs a signed SAMLResponse to CF Access's ACS callback.
 *   3. CF Access verifies, sets CF_Authorization cookie, redirects to
 *      the original URL (or the configured redirect_url).
 *   4. We follow the redirect chain, capture the CF_Authorization
 *      cookie, then GET tidyhq.app/ with that cookie.
 *   5. Assert: tidyhq.app responds 200 with the Tidy app shell
 *      (or at least doesn't 302 back to CF Access login).
 */

/* eslint-disable @typescript-eslint/no-require-imports */
const https = require('https');
const { URL } = require('url');

// Tiny in-memory cookie jar. Stores {name, value, domain, path, expires}.
class Jar {
  constructor() {
    this.cookies = [];
  }
  ingest(setCookieHeaders, currentUrl) {
    if (!setCookieHeaders) return;
    const u = new URL(currentUrl);
    const list = Array.isArray(setCookieHeaders) ? setCookieHeaders : [setCookieHeaders];
    for (const sc of list) {
      const parts = sc.split(';').map((s) => s.trim());
      const [first, ...attrs] = parts;
      const eq = first.indexOf('=');
      if (eq < 0) continue;
      const name = first.slice(0, eq).trim();
      const value = first.slice(eq + 1).trim();
      const cookie = { name, value, domain: u.hostname, path: '/' };
      for (const a of attrs) {
        const ak = a.toLowerCase();
        if (ak.startsWith('domain=')) cookie.domain = a.slice(7).replace(/^\./, '').toLowerCase();
        else if (ak.startsWith('path=')) cookie.path = a.slice(5);
        else if (ak.startsWith('expires=')) {
          const t = Date.parse(a.slice(8));
          if (!isNaN(t)) cookie.expires = t;
        }
      }
      this.cookies.push(cookie);
    }
  }
  headerFor(urlStr) {
    const u = new URL(urlStr);
    const matched = this.cookies.filter(
      (c) =>
        c.value !== '' &&
        c.value !== 'deleted' &&
        (!c.expires || c.expires > Date.now()) &&
        (u.hostname === c.domain || u.hostname.endsWith('.' + c.domain)) &&
        u.pathname.startsWith(c.path)
    );
    return matched.map((c) => `${c.name}=${c.value}`).join('; ');
  }
}

function fetchUrl(urlStr, { method = 'GET', headers = {}, body = null, jar = new Jar(), maxRedirects = 10 } = {}) {
  return new Promise((resolve, reject) => {
    function doFetch(current, redirectsLeft) {
      const u = new URL(current);
      const cookieHeader = jar.headerFor(current);
      const reqHeaders = { ...headers };
      if (cookieHeader) reqHeaders.Cookie = cookieHeader;
      const req = https.request(
        {
          hostname: u.hostname,
          port: u.port || 443,
          path: u.pathname + u.search,
          method,
          headers: reqHeaders,
        },
        (res) => {
          jar.ingest(res.headers['set-cookie'], current);
          let data = '';
          res.on('data', (chunk) => (data += chunk));
          res.on('end', () => {
            if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirectsLeft > 0) {
              const next = new URL(res.headers.location, current).toString();
              const nextMethod = method === 'POST' && (res.statusCode === 303 || res.statusCode === 302) ? 'GET' : method;
              doFetch(next, redirectsLeft - 1);
              return;
            }
            resolve({ status: res.statusCode, headers: res.headers, body: data, finalUrl: current });
          });
        }
      );
      req.on('error', reject);
      if (body) req.write(body);
      req.end();
    }
    doFetch(urlStr, maxRedirects);
  });
}

function buildStubIdpForm({ acs, audience, email }) {
  const params = new URLSearchParams();
  params.set('CustomDescription', '');
  params.set('AssertionModel.InResponseTo', '');
  params.set('AssertionModel.AssertionConsumerServiceUrl', acs);
  params.set('AssertionModel.Audience', audience);
  params.set('AssertionModel.ResponseBinding', 'HttpPost');
  params.set('AssertionModel.RelayState', '');
  params.set('AssertionModel.NameId', email);
  params.set('AssertionModel.SessionIndex', '42');
  params.set('AssertionModel.AttributeStatements.Index', '0');
  params.set('AssertionModel.AttributeStatements[0].Type', 'email');
  params.set('AssertionModel.AttributeStatements[0].Value', email);
  return params.toString();
}

async function main() {
  const STUBIDP = 'https://stubidp.sustainsys.com/';
  const CF_ACS = 'https://wandering-river-109b.cloudflareaccess.com/cdn-cgi/access/callback';
  const CF_AUD = 'ed9042264f378e9503cd1db631156bb96e16b9d15805906f53850e93f64fd31f';
  const TIDY_URL = 'https://tidyhq.app/';
  const TEST_EMAIL = 'tidy-test-account@proton.me';

  console.log('=== H1.1 v4 SAML round-trip verification ===\n');
  console.log(`1. Submitting stubidp form: email=${TEST_EMAIL}`);
  console.log(`   ACS=${CF_ACS}`);
  console.log(`   Audience=${CF_AUD}\n`);

  const formBody = buildStubIdpForm({ acs: CF_ACS, audience: CF_AUD, email: TEST_EMAIL });
  const jar = new Jar();
  const submitRes = await fetchUrl(STUBIDP, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: formBody,
    jar,
  });
  console.log(`   status: ${submitRes.status}`);
  console.log(`   finalUrl: ${submitRes.finalUrl}`);

  if (submitRes.finalUrl.includes('tidyhq.app')) {
    console.log('   ✓ Landed on tidyhq.app after SAMLResponse\n');
  } else if (submitRes.finalUrl.includes('cloudflareaccess.com')) {
    console.log('   ✗ Landed on CF Access login (SAML response not honored)');
    console.log('   body excerpt:', submitRes.body.slice(0, 800).replace(/\n/g, ' '));
    return;
  } else {
    console.log('   ? Unexpected final URL, body excerpt:');
    console.log(submitRes.body.slice(0, 800).replace(/\n/g, ' '));
    return;
  }

  const cfAuth = jar.cookies.find((c) => c.name === 'CF_Authorization' && c.value && c.value !== 'deleted');
  if (cfAuth) {
    console.log(`   ✓ CF_Authorization cookie set (${cfAuth.value.length} bytes)`);
  } else {
    console.log('   ✗ No CF_Authorization cookie in jar');
    console.log('   cookies:', jar.cookies.map((c) => `${c.name}=${c.value.slice(0, 20)}...`));
    return;
  }

  console.log(`\n2. GET ${TIDY_URL} with CF_Authorization cookie...`);
  const tidyRes = await fetchUrl(TIDY_URL, {
    headers: { Cookie: jar.headerFor(TIDY_URL) },
    jar,
  });
  console.log(`   status: ${tidyRes.status}`);
  console.log(`   finalUrl: ${tidyRes.finalUrl}`);
  console.log(`   body length: ${tidyRes.body.length}`);

  if (tidyRes.finalUrl.includes('cloudflareaccess.com')) {
    console.log('   ✗ Got redirected back to CF Access — SAML session not honored by Tidy middleware');
    console.log('   first 500 chars:', tidyRes.body.slice(0, 500).replace(/\n/g, ' '));
    return;
  }

  console.log('   ✓ Tidy served the request (no CF Access redirect)');
  const hasTidyMarkers = /csrf|data-csrf|<title>[^<]*Tidy/i.test(tidyRes.body);
  console.log(`   Tidy body markers: ${hasTidyMarkers ? 'present' : 'absent'}`);
  console.log('   first 400 chars:');
  console.log(tidyRes.body.slice(0, 400).replace(/\n/g, ' '));

  // Decode CF_Authorization JWT payload to show what Tidy will see
  console.log('\n3. CF_Authorization JWT payload (what Tidy middleware sees):');
  const parts = cfAuth.value.split('.');
  if (parts.length === 3) {
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    try {
      const payload = JSON.parse(Buffer.from(padded, 'base64').toString('utf8'));
      console.log(JSON.stringify(payload, null, 2));
    } catch (e) {
      console.log('   (decode failed)', e.message);
    }
  }

  console.log('\n=== END ===');
}

main().catch((e) => {
  console.error('FATAL:', e);
  process.exit(1);
});
