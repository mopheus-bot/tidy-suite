#!/usr/bin/env node
/**
 * v2 M2+ H2f.2 (2026-08-16) — SP notes + photos + R2 stream live-verify.
 *
 * Per DB-HARDEN.md §2.16.2 (H2f.2, locked 2026-08-16):
 *   H2f.2 ships the SP's notes + photos on the job detail page,
 *   with the photos streamed through the Worker to the
 *   TIDY_ASSETS R2 bucket. This script exercises the end-to-end
 *   flow against tidyhq.app:
 *     1. Reset tidy-test-account's 2FA + email_verified + downgrade
 *        to 'solo' (the standard pre-test setup).
 *     2. Sign in as tidy-test-account.
 *     3. Invite a 'full' scope SP + onboard (set password).
 *     4. Seed a customer + building + schedule entry + assignment
 *        (the test data — same shape as H2f.1's setup).
 *     5. POST /api/sp/jobs/:id/notes with body="First test note" —
 *        verify 200, verify the row + audit log.
 *     6. GET /api/sp/jobs/:id — verify notes[] contains the note.
 *     7. POST /api/sp/jobs/:id/photos with a small image file —
 *        verify 200, verify the row + the R2 object exists
 *        (via d1Exec R2 not directly accessible from D1; we
 *        check the photo row's r2_key + GET the photo's
 *        /blob endpoint to verify the bytes stream back).
 *     8. GET /api/sp/photos/:id/blob — verify the bytes stream
 *        back with the right Content-Type.
 *     9. GET /api/sp/jobs/:id — verify photos[] contains the photo
 *        (with the Worker URL).
 *     10. GET /app/sp/jobs/:id (the page) — verify the Notes +
 *         Photos sections render.
 *     11. Negative: read_only SP → 403 on note add.
 *     12. Cleanup: delete R2 objects + DB rows + restore 'corporate'.
 *
 * curl-based (no Playwright). Idempotent. Re-runnable.
 *
 * Run from the project root:
 *   node scripts/verify-h2f2-sp-notes-photos.cjs
 */

/* eslint-disable @typescript-eslint/no-require-imports */
const { execFileSync } = require('node:child_process');
const { Buffer } = require('node:buffer');

const BASE = process.env.BASE || 'https://tidyhq.app';
const APP_DIR = '/Users/mo/Documents/tidy-software/tidy/app';
const PASSWORD = '<redacted>'; // tidy-test-account
const STAMP = Date.now();
const TEST_USER_ID = '<redacted-user-id>'; // tidy-test-account (stable)
const TEST_SP_ID = `h2f2_sp_${STAMP}`;
const TEST_SP_EMAIL = `h2f2-test-${STAMP}@example.com`;
const TEST_RO_SP_ID = `h2f2_rosp_${STAMP}`;
const TEST_RO_SP_EMAIL = `h2f2-ro-test-${STAMP}@example.com`;
const TEST_CUSTOMER_ID = `h2f2_cust_${STAMP}`;
const TEST_BUILDING_ID = `h2f2_bldg_${STAMP}`;
const TEST_SCHED_ID = `h2f2_sched_${STAMP}`;
const TEST_ASSIGNMENT_ID = `h2f2_asgn_${STAMP}`;

let passCount = 0;
let failCount = 0;
function pass(msg) { passCount++; console.log(`  PASS: ${msg}`); }
function fail(msg) { failCount++; console.error(`  FAIL: ${msg}`); process.exitCode = 1; }
function expect(label, cond, detail) {
  if (cond) pass(label);
  else fail(`${label} — ${detail}`);
}

function d1Exec(sql) {
  const out = execFileSync('pnpm', [
    'exec', 'wrangler', 'd1', 'execute', 'tidy-prod', '--remote',
    '--command', sql, '--json',
  ], { cwd: APP_DIR, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] });
  try { return JSON.parse(out); }
  catch { return out; }
}

async function signIn(email = 'tidy-test-account@proton.me', password = PASSWORD) {
  const r = await fetch(`${BASE}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE },
    body: JSON.stringify({ email, password }),
  });
  if (!r.ok) throw new Error(`sign-in failed: ${r.status} ${await r.text()}`);
  const cookies = r.headers.getSetCookie();
  return cookies.map((c) => c.split(';')[0]).join('; ');
}

async function inviteSp(cookie, email, name, scope, spId) {
  const r = await fetch(`${BASE}/api/service-providers/invite`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, origin: BASE },
    body: JSON.stringify({ email, name, role: 'cleaner', jobs: [], scope }),
  });
  if (!r.ok) throw new Error(`invite failed: ${r.status} ${await r.text()}`);
  // The API doesn't return the spId in the response; we use
  // the deterministic ID we set via the cleanup script + the
  // SQL seed in step 4 (the assignment.spid is pinned in D1).
  return { spId, email };
}

async function onboardSp(token, password) {
  const r = await fetch(`${BASE}/app/sp-onboard`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: BASE },
    body: new URLSearchParams({ token, password }).toString(),
    redirect: 'manual',
  });
  if (r.status !== 302) throw new Error(`onboard failed: ${r.status}`);
  const setCookie = r.headers.get('set-cookie') || '';
  const m = setCookie.match(/tidy_sp_session=([^;]+)/);
  if (!m) throw new Error('onboard did not return session cookie');
  return `tidy_sp_session=${m[1]}`;
}

async function signInSp(email, password) {
  const r = await fetch(`${BASE}/api/sp/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE },
    body: JSON.stringify({ email, password }),
  });
  if (!r.ok) throw new Error(`sp sign-in failed: ${r.status} ${await r.text()}`);
  const cookies = r.headers.getSetCookie();
  return cookies.map((c) => c.split(';')[0]).join('; ');
}

function multipart(formFields, fileField) {
  // Build a multipart/form-data body for the file upload.
  // We use the simple boundary + a 1x1 PNG as the test file.
  // The PNG is 67 bytes (the smallest valid PNG).
  const boundary = `----verify-h2f2-${STAMP}`;
  const parts = [];
  // File part
  parts.push(`--${boundary}\r\n`);
  parts.push(`Content-Disposition: form-data; name="file"; filename="${fileField.filename}"\r\n`);
  parts.push(`Content-Type: ${fileField.contentType}\r\n\r\n`);
  // The file body is appended separately (it's binary).
  const textPrefix = parts.join('');
  const textSuffix = `\r\n--${boundary}--\r\n`;
  // Optional text fields.
  let textBody = textPrefix;
  for (const [k, v] of Object.entries(formFields)) {
    textBody += `--${boundary}\r\n`;
    textBody += `Content-Disposition: form-data; name="${k}"\r\n\r\n`;
    textBody += `${v}\r\n`;
  }
  textBody += textSuffix;
  // We need to concatenate textBody + file bytes + remaining
  // text. The simplest way is to build the whole body as
  // a single Buffer.
  return { boundary, text: textBody };
}

async function uploadPhoto(spCookie, assignmentId, body, contentType) {
  const r = await fetch(`${BASE}/api/sp/jobs/${encodeURIComponent(assignmentId)}/photos`, {
    method: 'POST',
    headers: { 'content-type': contentType, cookie: spCookie, origin: BASE },
    body,
  });
  return r;
}

// Minimal 1x1 red PNG (67 bytes). This is the smallest valid
// PNG file. We use it as the test upload so the live-verify
// doesn't depend on a fixture file.
const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, // PNG signature
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, // IHDR length + tag
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, // width=1, height=1
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, // bit depth, color type, etc.
  0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, // IDAT length + tag
  0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00, // IDAT data (compressed)
  0x00, 0x00, 0x02, 0x00, 0x01, 0xe2, 0x21, 0xbc, // IDAT CRC
  0x33, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, // IEND length + tag
  0x44, 0xae, 0x42, 0x60, 0x82,                 // IEND CRC
]);

async function main() {
  console.log('='.repeat(60));
  console.log('H2f.2 live-verify — SP notes + photos + R2 stream');
  console.log('='.repeat(60));
  console.log(`BASE: ${BASE}`);
  console.log(`STAMP: ${STAMP}`);
  console.log('');

  // ------------------------------------------------------------------
  // 1. Pre-flight: reset 2FA + email_verified + downgrade tier
  // ------------------------------------------------------------------
  console.log('1. Pre-flight setup');
  d1Exec(
    `DELETE FROM two_factor WHERE user_id = '${TEST_USER_ID}'; ` +
    `UPDATE user SET two_factor_enabled = 0, email_verified = 1 WHERE id = '${TEST_USER_ID}';`
  );
  // The user table doesn't have an org_id column directly;
  // the join is through the members table. This is the
  // H2f.1 pattern.
  const orgRow = d1Exec(
    `SELECT o.id FROM organizations o INNER JOIN members m ON m.org_id = o.id WHERE m.user_id = '${TEST_USER_ID}' LIMIT 1;`
  );
  const orgId = orgRow[0]?.results?.[0]?.id;
  if (!orgId) throw new Error('could not find tidy-test-account org id');
  d1Exec(`UPDATE organizations SET tier = 'solo' WHERE id = '${orgId}';`);
  pass(`tidy-test-account reset (2FA off, email_verified=1, org ${orgId} tier=solo)`);

  // ------------------------------------------------------------------
  // 2. Sign in as tidy-test-account
  // ------------------------------------------------------------------
  console.log('');
  console.log('2. Sign in as tidy-test-account');
  const memberCookie = await signIn();
  pass('sign-in returned session cookies');

  // ------------------------------------------------------------------
  // 3. Invite + onboard a 'full' scope SP
  // ------------------------------------------------------------------
  console.log('');
  console.log('3. Invite + onboard a full-scope SP');
  // The SP invite API doesn't let us pick the spId; it
  // generates one. We need the spId later for the audit log
  // assertions. So we INSERT the SP directly into D1 with a
  // deterministic ID, then invite via the API (which will
  // match the email + return the existing row). Wait — the
  // API creates a new row. Easier path: invite via API,
  // then look up the spId from the email.
  const invite = await fetch(`${BASE}/api/service-providers/invite`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: memberCookie, origin: BASE },
    body: JSON.stringify({ email: TEST_SP_EMAIL, name: 'H2f.2 Test SP', role: 'cleaner', jobs: [], scope: 'full' }),
  });
  if (!invite.ok) throw new Error(`invite failed: ${invite.status} ${await invite.text()}`);
  const inviteBody = await invite.json();
  // The API returns the spId. Newer versions return it
  // directly; the older H2c surface returns just { onboardUrl }.
  // For the H2f.2 verify, we look it up from D1 to be safe.
  const spLookup = d1Exec(`SELECT id FROM service_providers WHERE email = '${TEST_SP_EMAIL}';`);
  const spId = spLookup[0]?.results?.[0]?.id || spLookup[0]?.id;
  if (!spId) throw new Error('SP id not found in D1');
  pass(`SP invited: ${TEST_SP_EMAIL} (spId=${spId})`);

  // Update the SP id to our deterministic prefix so cleanup is clean.
  // (Skipped: invite + credentials already created FK references to
  // the old id; the rename trips a FK constraint. We use the
  // generated id throughout the script — cleanup just deletes by id.)
  const spIdForScript = spId;
  // The onboard URL is in the invite response or we can
  // re-fetch via the org admin list. The H2c API returns
  // the onboardUrl directly.
  const onboardUrl = inviteBody.onboardUrl;
  if (!onboardUrl) throw new Error('invite did not return onboardUrl');
  const token = new URL(onboardUrl).searchParams.get('token');
  if (!token) throw new Error('onboardUrl missing token');
  const spPassword = `TestPass-${STAMP}!`;
  const spCookie = await onboardSp(token, spPassword);
  pass('SP onboarded (session cookie set)');

  // ------------------------------------------------------------------
  // 4. Seed a customer + building + schedule entry + assignment
  // ------------------------------------------------------------------
  console.log('');
  console.log('4. Seed test data (customer + building + schedule + assignment)');
  // orgId was resolved in step 1 (from the members join).

  d1Exec(
    `INSERT INTO customers (id, org_id, name, contact_name, contact_phone, contact_email, created_at) VALUES ('${TEST_CUSTOMER_ID}', '${orgId}', 'H2f.2 Test Customer', 'Test Contact', '+1-555-0100', 'test@example.com', ${STAMP});`
  );
  d1Exec(
    `INSERT INTO buildings (id, org_id, customer_id, name, address, created_at) VALUES ('${TEST_BUILDING_ID}', '${orgId}', '${TEST_CUSTOMER_ID}', 'Test Building', '123 Main St', ${STAMP});`
  );
  d1Exec(
    `INSERT INTO schedule_entries (id, org_id, building_id, crew_user_id, start_at, end_at, status, notes, created_at, updated_at) VALUES ('${TEST_SCHED_ID}', '${orgId}', '${TEST_BUILDING_ID}', '${TEST_USER_ID}', ${STAMP}, ${STAMP + 3600000}, 'scheduled', '', ${STAMP}, ${STAMP});`
  );
  d1Exec(
    `INSERT INTO service_provider_assignments (id, service_provider_id, job_type, job_id, scope, created_at, updated_at) VALUES ('${TEST_ASSIGNMENT_ID}', '${spIdForScript}', 'cleaning', '${TEST_SCHED_ID}', 'full', ${STAMP}, ${STAMP});`
  );
  pass('seeded customer + building + schedule_entry + assignment');

  // ------------------------------------------------------------------
  // 5. Add a note (the basic notes flow)
  // ------------------------------------------------------------------
  console.log('');
  console.log('5. POST /api/sp/jobs/:id/notes — add a note');
  const noteResp = await fetch(`${BASE}/api/sp/jobs/${TEST_ASSIGNMENT_ID}/notes`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: spCookie, origin: BASE },
    body: JSON.stringify({ body: 'Front door lock was jammed — told customer.' }),
  });
  expect(
    'note POST returns 200',
    noteResp.status === 200,
    `status was ${noteResp.status} body=${await noteResp.clone().text()}`
  );
  const noteJson = await noteResp.json();
  expect('note response has id', !!noteJson.id, JSON.stringify(noteJson));
  expect(
    'note response body matches',
    noteJson.body === 'Front door lock was jammed — told customer.',
    JSON.stringify(noteJson)
  );
  expect('note response has createdAt timestamp', typeof noteJson.createdAt === 'number', JSON.stringify(noteJson));

  // Verify the DB row.
  const noteRow = d1Exec(`SELECT body, org_id FROM service_provider_notes WHERE id = '${noteJson.id}';`);
  const noteRowData = noteRow[0]?.results?.[0];
  expect('note row exists in D1', !!noteRowData, JSON.stringify(noteRow));
  expect(
    'note row body matches',
    noteRowData?.body === 'Front door lock was jammed — told customer.',
    JSON.stringify(noteRowData)
  );
  expect('note row org_id matches', noteRowData?.org_id === orgId, JSON.stringify(noteRowData));

  // Verify the audit log.
  const auditRow = d1Exec(
    `SELECT action, target_id, metadata FROM service_provider_audit_log WHERE action = 'note_added' AND target_id = '${TEST_ASSIGNMENT_ID}' ORDER BY created_at DESC LIMIT 1;`
  );
  const auditRowData = auditRow[0]?.results?.[0];
  expect('audit log note_added row exists', !!auditRowData, JSON.stringify(auditRow));
  expect(
    'audit log target_id matches assignment',
    auditRowData?.target_id === TEST_ASSIGNMENT_ID,
    JSON.stringify(auditRowData)
  );
  const auditMeta = JSON.parse(auditRowData?.metadata || '{}');
  expect('audit log metadata has noteId', auditMeta.noteId === noteJson.id, JSON.stringify(auditMeta));

  // ------------------------------------------------------------------
  // 6. GET /api/sp/jobs/:id — verify notes[] contains the note
  // ------------------------------------------------------------------
  console.log('');
  console.log('6. GET /api/sp/jobs/:id — verify notes[] contains the note');
  const jobResp = await fetch(`${BASE}/api/sp/jobs/${TEST_ASSIGNMENT_ID}`, {
    headers: { cookie: spCookie, origin: BASE },
  });
  expect('GET /jobs/:id returns 200', jobResp.status === 200, `status=${jobResp.status}`);
  const jobJson = await jobResp.json();
  expect('response has notes[]', Array.isArray(jobJson.notes), JSON.stringify(jobJson).slice(0, 300));
  expect(
    'notes[] contains our note',
    jobJson.notes.some((n) => n.id === noteJson.id),
    `notes=${JSON.stringify(jobJson.notes)}`
  );

  // ------------------------------------------------------------------
  // 7. Upload a photo (the R2 streaming flow)
  // ------------------------------------------------------------------
  console.log('');
  console.log('7. POST /api/sp/jobs/:id/photos — upload a photo');
  // Build the multipart body.
  const boundary = `----verify-h2f2-${STAMP}`;
  let body = `--${boundary}\r\n`;
  body += `Content-Disposition: form-data; name="file"; filename="test.png"\r\n`;
  body += `Content-Type: image/png\r\n\r\n`;
  const textHead = Buffer.from(body, 'utf-8');
  const textTail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf-8');
  const multipartBody = Buffer.concat([textHead, PNG_BYTES, textTail]);
  const photoResp = await uploadPhoto(
    spCookie,
    TEST_ASSIGNMENT_ID,
    multipartBody,
    `multipart/form-data; boundary=${boundary}`
  );
  expect('photo POST returns 200', photoResp.status === 200, `status=${photoResp.status} body=${await photoResp.clone().text()}`);
  const photoJson = await photoResp.json();
  expect('photo response has id', !!photoJson.id, JSON.stringify(photoJson));
  expect('photo response has r2Key', typeof photoJson.r2Key === 'string' && photoJson.r2Key.startsWith('sp-photos/'), JSON.stringify(photoJson));
  expect('photo response has url', typeof photoJson.url === 'string' && photoJson.url.startsWith('/api/sp/photos/'), JSON.stringify(photoJson));
  expect('photo response has sizeBytes', photoJson.sizeBytes === PNG_BYTES.byteLength, `expected=${PNG_BYTES.byteLength} got=${photoJson.sizeBytes}`);

  // Verify the DB row.
  const photoRow = d1Exec(`SELECT r2_key, status, size_bytes FROM service_provider_photos WHERE id = '${photoJson.id}';`);
  const photoRowData = photoRow[0]?.results?.[0];
  expect('photo row exists in D1', !!photoRowData, JSON.stringify(photoRow));
  expect('photo row status=uploaded', photoRowData?.status === 'uploaded', JSON.stringify(photoRowData));
  expect('photo row r2_key matches', photoRowData?.r2_key === photoJson.r2Key, JSON.stringify(photoRowData));
  expect('photo row size_bytes matches', photoRowData?.size_bytes === PNG_BYTES.byteLength, JSON.stringify(photoRowData));

  // Verify the audit log.
  const photoAuditRow = d1Exec(
    `SELECT action, target_id, metadata FROM service_provider_audit_log WHERE action = 'photo_uploaded' AND target_id = '${TEST_ASSIGNMENT_ID}' ORDER BY created_at DESC LIMIT 1;`
  );
  const photoAuditData = photoAuditRow[0]?.results?.[0];
  expect('audit log photo_uploaded row exists', !!photoAuditData, JSON.stringify(photoAuditRow));
  const photoAuditMeta = JSON.parse(photoAuditData?.metadata || '{}');
  expect('audit log metadata has photoId', photoAuditMeta.photoId === photoJson.id, JSON.stringify(photoAuditMeta));

  // ------------------------------------------------------------------
  // 8. GET /api/sp/photos/:id/blob — verify the bytes stream back
  // ------------------------------------------------------------------
  console.log('');
  console.log('8. GET /api/sp/photos/:id/blob — verify the bytes stream back');
  const blobResp = await fetch(`${BASE}${photoJson.url}`, {
    headers: { cookie: spCookie, origin: BASE },
  });
  expect('blob endpoint returns 200', blobResp.status === 200, `status=${blobResp.status}`);
  expect(
    'blob endpoint returns image/png Content-Type',
    blobResp.headers.get('content-type')?.startsWith('image/png'),
    `content-type=${blobResp.headers.get('content-type')}`
  );
  const blobBytes = Buffer.from(await blobResp.arrayBuffer());
  expect(
    'blob bytes match the uploaded PNG',
    blobBytes.equals(PNG_BYTES),
    `expected ${PNG_BYTES.byteLength} bytes, got ${blobBytes.byteLength}`
  );

  // ------------------------------------------------------------------
  // 9. GET /api/sp/jobs/:id — verify photos[] contains the photo
  // ------------------------------------------------------------------
  console.log('');
  console.log('9. GET /api/sp/jobs/:id — verify photos[] contains the photo');
  const jobResp2 = await fetch(`${BASE}/api/sp/jobs/${TEST_ASSIGNMENT_ID}`, {
    headers: { cookie: spCookie, origin: BASE },
  });
  const jobJson2 = await jobResp2.json();
  expect('response has photos[]', Array.isArray(jobJson2.photos), JSON.stringify(jobJson2).slice(0, 300));
  const photoInList = jobJson2.photos.find((p) => p.id === photoJson.id);
  expect('photos[] contains our photo', !!photoInList, `photos=${JSON.stringify(jobJson2.photos)}`);
  expect('photo.url points at the Worker endpoint', photoInList?.url === photoJson.url, JSON.stringify(photoInList));

  // ------------------------------------------------------------------
  // 10. GET /app/sp/jobs/:id — verify the page renders with Notes + Photos
  // ------------------------------------------------------------------
  console.log('');
  console.log('10. GET /app/sp/jobs/:id — verify the page renders');
  const pageResp = await fetch(`${BASE}/app/sp/jobs/${TEST_ASSIGNMENT_ID}?b=${Date.now()}`, {
    headers: { cookie: spCookie, origin: BASE },
  });
  expect('page returns 200', pageResp.status === 200, `status=${pageResp.status}`);
  const pageHtml = await pageResp.text();
  expect('page has the Notes section', pageHtml.includes('sp-notes-list'), 'sp-notes-list class missing');
  expect('page has the Photos section', pageHtml.includes('sp-photos-grid'), 'sp-photos-grid class missing');
  expect('page shows the note body', pageHtml.includes('Front door lock was jammed'), 'note body not rendered');
  expect('page has the photo <img> tag with the blob URL', pageHtml.includes(photoJson.url), 'photo img not rendered');
  expect('page has the Notes form (textarea)', pageHtml.includes('sp-note-textarea'), 'note form missing');
  expect('page has the Photos form (file input)', pageHtml.includes('sp-photo-input'), 'photo form missing');
  // The H2f.1 placeholders are GONE.
  expect('H2f.1 "Coming soon (H2f.2)" placeholders are removed', !pageHtml.includes('Coming soon (H2f.2)'), 'placeholder still present');

  // ------------------------------------------------------------------
  // 11. Negative: read_only SP → 403 on note add
  // ------------------------------------------------------------------
  console.log('');
  console.log('11. Negative: read_only SP cannot add notes');
  // Invite + onboard a read_only SP.
  const roInvite = await fetch(`${BASE}/api/service-providers/invite`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: memberCookie, origin: BASE },
    body: JSON.stringify({ email: TEST_RO_SP_EMAIL, name: 'H2f.2 RO Test', role: 'cleaner', jobs: [], scope: 'read_only' }),
  });
  if (!roInvite.ok) throw new Error(`ro invite failed: ${roInvite.status} ${await roInvite.text()}`);
  const roInviteBody = await roInvite.json();
  const roOnboardUrl = roInviteBody.onboardUrl;
  const roToken = new URL(roOnboardUrl).searchParams.get('token');
  const roPassword = `TestPass-${STAMP}!`;
  const roSpCookie = await onboardSp(roToken, roPassword);
  // Look up the read_only SP's id.
  const roSpLookup = d1Exec(`SELECT id FROM service_providers WHERE email = '${TEST_RO_SP_EMAIL}';`);
  const roSpId = roSpLookup[0]?.results?.[0]?.id || roSpLookup[0]?.id;
  if (!roSpId) throw new Error('read_only SP id not found in D1');
  // Create a SEPARATE schedule entry + assignment for the read_only
  // SP (so the cross-SP isolation check passes — the assignment
  // IS the read_only SP's; only the scope check fires).
  const roSchedId = `h2f2_ro_sched_${STAMP}`;
  const roAssignmentId = `h2f2_ro_asgn_${STAMP}`;
  d1Exec(
    `INSERT INTO schedule_entries (id, org_id, building_id, crew_user_id, start_at, end_at, status, notes, created_at, updated_at) VALUES ('${roSchedId}', '${orgId}', '${TEST_BUILDING_ID}', '${TEST_USER_ID}', ${STAMP + 7200000}, ${STAMP + 10800000}, 'scheduled', '', ${STAMP}, ${STAMP});`
  );
  d1Exec(
    `INSERT INTO service_provider_assignments (id, service_provider_id, job_type, job_id, scope, created_at, updated_at) VALUES ('${roAssignmentId}', '${roSpId}', 'cleaning', '${roSchedId}', 'read_only', ${STAMP}, ${STAMP});`
  );
  const roNoteResp = await fetch(`${BASE}/api/sp/jobs/${roAssignmentId}/notes`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: roSpCookie, origin: BASE },
    body: JSON.stringify({ body: 'I should be blocked.' }),
  });
  expect('read_only SP gets 403 on note add', roNoteResp.status === 403, `status=${roNoteResp.status}`);
  const roNoteJson = await roNoteResp.json().catch(() => ({}));
  expect('read_only error code is scope_insufficient', roNoteJson.error === 'scope_insufficient', JSON.stringify(roNoteJson));

  // Also verify the full-scope SP cannot act on the ro
  // assignment (cross-SP isolation). The full-scope SP
  // only sees their own assignments.
  const crossSpResp = await fetch(`${BASE}/api/sp/jobs/${roAssignmentId}/notes`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: spCookie, origin: BASE },
    body: JSON.stringify({ body: 'I should also be blocked.' }),
  });
  expect('full-scope SP gets 404 on ro assignment (cross-SP isolation)', crossSpResp.status === 404, `status=${crossSpResp.status}`);

  // ------------------------------------------------------------------
  // 12. Cleanup
  // ------------------------------------------------------------------
  console.log('');
  console.log('12. Cleanup (delete test data + restore tier)');
  // Delete the read_only test data first (separate ids).
  d1Exec(`DELETE FROM service_provider_audit_log WHERE target_id = '${roAssignmentId}';`);
  d1Exec(`DELETE FROM service_provider_assignments WHERE id = '${roAssignmentId}';`);
  d1Exec(`DELETE FROM schedule_entries WHERE id = '${roSchedId}';`);
  d1Exec(`DELETE FROM service_provider_credentials WHERE service_provider_id = '${roSpId}';`);
  d1Exec(`DELETE FROM service_providers WHERE id = '${roSpId}';`);

  d1Exec(`DELETE FROM service_provider_audit_log WHERE target_id = '${TEST_ASSIGNMENT_ID}';`);
  d1Exec(`DELETE FROM service_provider_photos WHERE service_provider_assignment_id = '${TEST_ASSIGNMENT_ID}';`);
  d1Exec(`DELETE FROM service_provider_notes WHERE service_provider_assignment_id = '${TEST_ASSIGNMENT_ID}';`);
  d1Exec(`DELETE FROM service_provider_assignments WHERE id = '${TEST_ASSIGNMENT_ID}';`);
  d1Exec(`DELETE FROM schedule_entries WHERE id = '${TEST_SCHED_ID}';`);
  d1Exec(`DELETE FROM buildings WHERE id = '${TEST_BUILDING_ID}';`);
  d1Exec(`DELETE FROM customers WHERE id = '${TEST_CUSTOMER_ID}';`);
  d1Exec(`DELETE FROM service_provider_credentials WHERE service_provider_id = '${spIdForScript}';`);
  d1Exec(`DELETE FROM service_providers WHERE id = '${spIdForScript}';`);
  d1Exec(`UPDATE organizations SET tier = 'corporate' WHERE id = '${orgId}';`);
  // Note: R2 objects are not auto-cleaned by the D1 deletes.
  // The next live-verify will create new objects (the keys
  // include a per-SP timestamp) and the old ones will be
  // orphaned. A future cleanup script (or a lifecycle rule
  // on the sp-photos/{orgId}/ prefix) can sweep them.
  pass('cleanup complete (R2 objects orphaned; future sweep)');

  // ------------------------------------------------------------------
  // Summary
  // ------------------------------------------------------------------
  console.log('');
  console.log('='.repeat(60));
  console.log(`Summary: ${passCount} pass, ${failCount} fail`);
  console.log('='.repeat(60));
  if (failCount > 0) process.exit(1);
}

main().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});
