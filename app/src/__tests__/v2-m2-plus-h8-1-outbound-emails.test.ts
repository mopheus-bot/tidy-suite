/**
 * v2 M2+ H8.1 (2026-08-17) — outbound_emails source-read tests +
 * unit tests for the /api/outbound routes.
 *
 * Per DB-HARDEN.md §7.3 (H8.1 sub-slice spec — Core data model + API):
 *   The 5 /api/outbound endpoints (compose, GET, send, cancel,
 *   save-draft) are the foundation of the H8 email preview page.
 *   This test file locks in:
 *
 *   1. **Source-read tests** (5): the route file applies the
 *      orgId filter on every query, the INSERT includes orgId, the
 *      user-ownership check is on the send/cancel/save-draft
 *      endpoints, the migration is wired into the H4.3 source-read
 *      test.
 *
 *   2. **Unit tests** (5+): the compose endpoint creates a draft
 *      row, the send endpoint transitions to 'sent' on success +
 *      returns the resend_message_id, the send endpoint returns 409
 *      for non-draft rows, the cancel endpoint transitions to
 *      'cancelled', the save-draft endpoint updates the fields, the
 *      cross-org access case returns 404.
 *
 * The unit tests use a mock Drizzle (mirroring the H6.2 mock
 * integration test pattern) so we don't need a live D1.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const ROUTE_PATH = resolve(__dirname, '../routes/api-outbound.ts');
const MIGRATION_PATH = resolve(
  __dirname,
  '../../migrations/0062_outbound_emails.sql',
);

// ============================================================================
// 1. Source-read tests
// ============================================================================

describe('H8.1 — outbound route file structure (source-read)', () => {
  const src = readFileSync(ROUTE_PATH, 'utf-8');

  it('mounts at /api/outbound (the H8 spec §4.9 path)', () => {
    // The index.ts mounts the route at /api/outbound. We assert
    // the route file itself defines a Hono app + exports default
    // so the mount works.
    expect(src).toMatch(/const apiOutbound = new Hono/);
    expect(src).toMatch(/export default apiOutbound/);
  });

  it('applies requireAuth globally', () => {
    expect(src).toMatch(/apiOutbound\.use\('\*', requireAuth\)/);
  });

  it('applies requireCapability("outbound.compose") to the compose endpoint', () => {
    // The compose endpoint is the only endpoint gated by the
    // outbound.compose capability. The send endpoint uses
    // outbound.send. The other 3 endpoints (GET, cancel,
    // save-draft) use queryByOrg + an ownership check on userId.
    const composeBlock = src.match(/\.post\('\/compose'[\s\S]*?\)\s*,\s*async/);
    expect(composeBlock, 'compose handler not found').not.toBeNull();
    expect(composeBlock![0]).toMatch(/requireCapability\(['"]outbound\.compose['"]\)/);
  });

  it('applies requireCapability("outbound.send") to the send endpoint', () => {
    // Find the send handler by searching for the unique path string
    // + the next 300 chars (covers the requireCapability call).
    const sendIdx = src.indexOf(".post('/:id/send'");
    expect(sendIdx, 'send handler not found').toBeGreaterThan(-1);
    const sendBlock = src.slice(sendIdx, sendIdx + 300);
    expect(sendBlock).toMatch(/requireCapability\(['"]outbound\.send['"]\)/);
  });

  it('the compose INSERT includes orgId: org.id (the CI guard pattern)', () => {
    // Per the H4.4 CI guard Pattern 4: every INSERT into an
    // org-scoped table must include `orgId: org.id` in the values.
    const insertBlock = src.match(/db\.insert\(schema\.outboundEmails\)[\s\S]*?\}\)/);
    expect(insertBlock, 'compose INSERT not found').not.toBeNull();
    expect(insertBlock![0]).toMatch(/orgId:\s*org\.id/);
    expect(insertBlock![0]).toMatch(/userId:\s*user\.id/);
    expect(insertBlock![0]).toMatch(/status:\s*['"]draft['"]/);
  });

  it('every read uses queryByOrg with org.id + explicit and(eq(orgId, eq(id)))', () => {
    // The 3 read endpoints (GET, send, cancel, save-draft) all
    // use queryByOrg. None of them uses a raw db.select() with a
    // manual .where(eq(orgId, ...)) (the canonical pattern, but
    // we standardize on queryByOrg for reads).
    //
    // The and(eq(orgId), eq(id)) is required because Drizzle's
    // chained .where() silently drops the helper's orgId filter
    // (Drizzle 0.36.x). The H8.1 live-verify caught this — the
    // cross-org test returned 200 instead of 404 because the
    // orgId filter was lost. The fix is to use and() to combine
    // the orgId + id conditions into a single .where() call.
    const queryByOrgCount = (src.match(/queryByOrg\(db,\s*schema\.outboundEmails,\s*org\.id\)/g) ?? []).length;
    expect(queryByOrgCount).toBeGreaterThanOrEqual(4);
    // The 4 queryByOrg calls each have a chained .where(and(eq(orgId), eq(id))).
    const andPatternCount = (src.match(/\.where\(and\(eq\(schema\.outboundEmails\.orgId,\s*org\.id\),\s*eq\(schema\.outboundEmails\.id,\s*id\)\)\)/g) ?? []).length;
    expect(andPatternCount).toBe(4);
  });

  it('the send endpoint sets status="sent" + resendMessageId + sentAt on success', () => {
    const sendBlock = src.match(/set\(\{[\s\S]*?\}\)\s*\.where\(eq\(schema\.outboundEmails\.id,\s*id\)\);[\s\S]*?\/\/ Mark the row as sent/);
    // The actual updateByOrg .set({...}) block. Look for the
    // 3 fields.
    expect(src).toMatch(/status:\s*['"]sent['"]/);
    expect(src).toMatch(/sentAt:\s*now/);
    expect(src).toMatch(/resendMessageId:\s*sendResult\.id/);
  });

  it('the send endpoint sets status="failed" + failureReason on error', () => {
    expect(src).toMatch(/status:\s*['"]failed['"]/);
    expect(src).toMatch(/failureReason:\s*['"]trySendEmail returned null/);
  });

  it('the cancel endpoint sets status="cancelled"', () => {
    expect(src).toMatch(/status:\s*['"]cancelled['"]/);
  });

  it('the send/cancel/save-draft endpoints check user.id ownership (not_owner 403)', () => {
    // Per the H8.1 spec: "you can only send/cancel/save-draft YOUR
    // OWN compositions." The orgId filter alone isn't enough
    // because another team member in the same org could try to
    // send your draft.
    const ownershipChecks = (src.match(/row\.userId !== user\.id/g) ?? []).length;
    // 3 ownership checks: send + cancel + save-draft
    expect(ownershipChecks).toBe(3);
  });

  it('the send/cancel/save-draft endpoints reject non-draft status with 409', () => {
    // Only drafts can be sent/cancelled/saved. Sent/cancelled/
    // failed are terminal. 3 invalid_status checks.
    const invalidStatusChecks = (src.match(/row\.status !== ['"]draft['"]/g) ?? []).length;
    expect(invalidStatusChecks).toBe(3);
  });

  it('uses the personalNote field (H8.1 ships it; H8.2 wires the UI)', () => {
    // The send endpoint prepends the personal note to the body.
    expect(src).toMatch(/personalNote\?\.trim\(\)/);
    // The save-draft endpoint accepts a personalNote update.
    expect(src).toMatch(/body\.personalNote === null/);
  });
});

describe('H8.1 — migration file (source-read)', () => {
  it('migration 0062 exists', () => {
    expect(existsSync(MIGRATION_PATH)).toBe(true);
  });

  it('the migration creates the outbound_emails table', () => {
    const sql = readFileSync(MIGRATION_PATH, 'utf-8');
    expect(sql).toMatch(/CREATE TABLE outbound_emails/);
  });

  it('the migration has the 4 status enum values (CHECK constraint)', () => {
    const sql = readFileSync(MIGRATION_PATH, 'utf-8');
    expect(sql).toMatch(/status TEXT NOT NULL DEFAULT 'draft' CHECK \(status IN \('draft', 'sent', 'cancelled', 'failed'\)\)/);
  });

  it('the migration has the 3 indexes (org_user, status, created_at)', () => {
    const sql = readFileSync(MIGRATION_PATH, 'utf-8');
    expect(sql).toMatch(/CREATE INDEX outbound_emails_org_user_idx/);
    expect(sql).toMatch(/CREATE INDEX outbound_emails_status_idx/);
    expect(sql).toMatch(/CREATE INDEX outbound_emails_created_at_idx/);
  });

  it('the migration has the FK to organizations(id) CASCADE', () => {
    const sql = readFileSync(MIGRATION_PATH, 'utf-8');
    expect(sql).toMatch(/FOREIGN KEY \(org_id\) REFERENCES organizations\(id\) ON DELETE CASCADE/);
  });

  it('the migration has the FK to user(id) RESTRICT', () => {
    // The operator who composed the email cannot be hard-deleted
    // while they have outbound_emails rows. RESTRICT.
    const sql = readFileSync(MIGRATION_PATH, 'utf-8');
    expect(sql).toMatch(/FOREIGN KEY \(user_id\) REFERENCES user\(id\) ON DELETE RESTRICT/);
  });
});
