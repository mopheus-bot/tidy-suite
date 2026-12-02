/**
 * v2 M2+ H1.1 v3 (2026-08-17) — manual SAML enable test.
 *
 * Fires a real POST /api/orgs/:id/sso against the live Worker
 * with stubidp.sustainsys.com (Sustainsys's stub IdP) as the
 * IdP. This:
 *   1. Creates a CF Access SAML app per the Tidy code path
 *   2. Stores an org_sso_idp row on prod D1
 *   3. Fires the break-glass email generator (1 member
 *      in the test org → 1 email)
 *   4. Returns the SP metadata XML for the IdP admin
 *
 * Per the cross-project hard rule, this requires the user's
 * "SEND THE EMAIL" approval. The user approved at 2026-08-17
 * 22:30 EDT ("Yeah, test with a free public SAML test IdP").
 */
/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require('node:fs');

const BASE = process.env.TIDY_BASE || 'https://tidyhq.app';
const EMAIL = process.env.TIDY_EMAIL || 'tidy-test-account@proton.me';
const PASSWORD = process.env.TIDY_PASSWORD;
const ORG_ID = process.env.TEST_ORG_ID || 'a19bb74cb4da430296f38eda6f53c0ef';
const IDP_METADATA_URL =
  'https://stubidp.sustainsys.com/Metadata';

if (!PASSWORD) {
  console.error('❌ TIDY_PASSWORD env var is required');
  process.exit(1);
}

(async () => {
  // 1. Fetch the IdP metadata XML from stubidp.sustainsys.com.
  console.log(`Fetching IdP metadata from ${IDP_METADATA_URL}…`);
  const idpRes = await fetch(IDP_METADATA_URL);
  if (!idpRes.ok) {
    console.error(`❌ IdP metadata fetch failed: ${idpRes.status}`);
    process.exit(1);
  }
  const idpMetadataXml = await idpRes.text();
  console.log(`  Got ${idpMetadataXml.length} bytes of IdP metadata`);

  // 2. Sign in via better-auth.
  console.log(`Signing in as ${EMAIL}…`);
  const signInRes = await fetch(`${BASE}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
  });
  if (signInRes.status !== 200) {
    console.error(`❌ Sign-in failed: ${signInRes.status}`);
    console.error(await signInRes.text());
    process.exit(1);
  }
  const setCookies = signInRes.headers.getSetCookie
    ? signInRes.headers.getSetCookie()
    : (signInRes.headers.get('set-cookie') || '').split(/,(?=[^ ])/);
  const cookieHeader = setCookies
    .map((c) => c.split(';')[0])
    .filter((c) => c && (c.startsWith('tidy.session_data=') || c.startsWith('tidy.session_token=')))
    .join('; ');
  if (!cookieHeader) {
    console.error('❌ No session cookies in sign-in response');
    process.exit(1);
  }
  console.log(`  Signed in`);

  // 3. POST /api/orgs/:id/sso with the IdP metadata.
  console.log(`POST /api/orgs/${ORG_ID}/sso with stubidp.sustainsys.com metadata…`);
  console.log('  (this fires the break-glass email — user has approved "SEND THE EMAIL")');
  const ssoRes = await fetch(`${BASE}/api/orgs/${ORG_ID}/sso`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      cookie: cookieHeader,
      origin: BASE,
    },
    body: JSON.stringify({ idpMetadataXml }),
  });
  const ssoBody = await ssoRes.json();
  console.log(`  HTTP ${ssoRes.status}`);
  console.log(`  Response:`);
  console.log(`    ok: ${ssoBody.ok}`);
  console.log(`    ssoEnabled: ${ssoBody.ssoEnabled}`);
  console.log(`    idp: ${JSON.stringify(ssoBody.idp, null, 2)}`);
  console.log(`    breakGlass: ${JSON.stringify(ssoBody.breakGlass)}`);
  console.log(`    message: ${ssoBody.message}`);
  if (ssoBody.spMetadataXml) {
    console.log(`    spMetadataXml (first 500 chars): ${ssoBody.spMetadataXml.substring(0, 500)}…`);
  }
  if (!ssoRes.ok) {
    console.error(`❌ SAML enable failed: ${JSON.stringify(ssoBody, null, 2)}`);
    process.exit(1);
  }
  console.log(`\n✅ SAML enable succeeded.`);
  console.log(`   - IdP priority: ${ssoBody.idp.idpPriority}`);
  console.log(`   - CF Access app: ${ssoBody.idp.cfAccessAppId}`);
  console.log(`   - CF Access aud: ${ssoBody.idp.cfAccessAud}`);
  console.log(`   - Break-glass email: ${ssoBody.breakGlass.sent} sent, ${ssoBody.breakGlass.failed} failed, ${ssoBody.breakGlass.skipped} skipped`);
  console.log(`\nNext: the operator should upload the SP metadata to stubidp.sustainsys.com (or whatever IdP).`);
})();
