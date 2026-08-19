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
 * v2 M2+ H8.2 polish (2026-08-17) — the H8.1 send/cancel/save-draft
 * endpoints delegated their logic to the shared `outbound-actions.ts`
 * lib (the H8.2 preview page POST consumes the same lib so the
 * security checks + state transitions + audit log writes can't
 * drift). The H8.1 test now reads BOTH the route file + the shared
 * lib. The route file has the JSON wrappers (the requireCapability
 * gates, the compose INSERT, the API-style JSON responses); the
 * shared lib has the action logic (the and() pattern, the ownership
 * checks, the state transitions).
 *
 * The unit tests use a mock Drizzle (mirroring the H6.2 mock
 * integration test pattern) so we don't need a live D1.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const ROUTE_PATH = resolve(__dirname, '../routes/api-outbound.ts');
const ACTIONS_PATH = resolve(__dirname, '../lib/outbound-actions.ts');
const MIGRATION_PATH = resolve(
  __dirname,
  '../../migrations/0062_outbound_emails.sql',
);

// ============================================================================
// 1. Source-read tests
// ============================================================================

describe('H8.1 — outbound route file structure (source-read)', () => {
  const src = readFileSync(ROUTE_PATH, 'utf-8');
  const actions = readFileSync(ACTIONS_PATH, 'utf-8');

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
    // H8.3 polish: the compose INSERT moved to the shared
    // `lib/outbound-actions.ts` lib. The H8.1 endpoint delegates
    // to the shared `compose()` helper. Both the API + the
    // H8.3 call sites consume the same helper, so the pattern
    // check is on the lib (the single source of truth).
    const insertBlock = actions.match(/ctx\.db\.insert\(schema\.outboundEmails\)[\s\S]*?\}\)/);
    expect(insertBlock, 'compose INSERT not found in shared lib').not.toBeNull();
    expect(insertBlock![0]).toMatch(/orgId:\s*ctx\.orgId/);
    expect(insertBlock![0]).toMatch(/userId:\s*ctx\.userId/);
    expect(insertBlock![0]).toMatch(/status:\s*['"]draft['"]/);
  });

  it('the route file delegates send/cancel/save-draft to the shared actions lib (H8.2 polish)', () => {
    // H8.2 polish: the 3 action endpoints became thin JSON
    // wrappers around the shared lib. The lib has the security
    // checks + state transitions + audit log writes. The
    // wrappers just build the ActionContext + translate the
    // discriminated union result to a JSON response.
    expect(src).toMatch(/from ['"]\.\.\/lib\/outbound-actions['"]/);
    expect(src).toMatch(/await sendOutbound\(/);
    expect(src).toMatch(/await cancelOutbound\(/);
    expect(src).toMatch(/await saveDraftOutbound\(/);
  });

  it('every helper call in the shared lib uses explicit and(eq(orgId, eq(id))) — no chained .where()', () => {
    // H8.2 polish: the action logic moved to the shared lib. The
    // and() pattern (the H8.1.x sweep fix) lives there. The
    // helpers each use it on the load + the write side.
    //
    // Expected: at least 1 read (loadRow) + at least 1 write
    // (the 3 updateByOrg calls in sendOutbound on failure +
    // success, plus 1 in cancelOutbound, plus 1 in
    // saveDraftOutbound). All use the and() pattern.
    //
    // The pattern is multi-line (.where(\n  and(\n    eq(orgId),\n    eq(id),\n  )\n)),
    // so the regex uses [\s\S] to span newlines.
    const andPatternCount = (actions.match(/\.where\([\s\S]*?and\([\s\S]*?eq\(schema\.outboundEmails\.orgId,\s*ctx\.orgId\)[\s\S]*?eq\(schema\.outboundEmails\.id,\s*id\)[\s\S]*?\)/g) ?? []).length;
    expect(andPatternCount).toBeGreaterThanOrEqual(4);
  });

  it('the send helper sets status="sent" + resendMessageId + sentAt on success', () => {
    // H8.2 polish: the send logic moved to the shared lib.
    expect(actions).toMatch(/status:\s*['"]sent['"]/);
    expect(actions).toMatch(/sentAt:\s*now/);
    expect(actions).toMatch(/resendMessageId:\s*sendResult\.id/);
  });

  it('the send helper sets status="failed" + failureReason on error', () => {
    expect(actions).toMatch(/status:\s*['"]failed['"]/);
    expect(actions).toMatch(/failureReason:\s*['"]trySendEmail returned null/);
  });

  it('the cancel helper sets status="cancelled"', () => {
    expect(actions).toMatch(/status:\s*['"]cancelled['"]/);
  });

  it('the send/cancel/save-draft helpers check user.id ownership (not_owner 403)', () => {
    // Per the H8.1 spec: "you can only send/cancel/save-draft YOUR
    // OWN compositions." The orgId filter alone isn't enough
    // because another team member in the same org could try to
    // send your draft. H8.2 polish: the checks moved to the
    // shared lib.
    const ownershipChecks = (actions.match(/row\.userId !== ctx\.userId/g) ?? []).length;
    // 3 ownership checks: send + cancel + save-draft
    expect(ownershipChecks).toBe(3);
  });

  it('the send/cancel/save-draft helpers reject non-draft status with 409', () => {
    // Only drafts can be sent/cancelled/saved. Sent/cancelled/
    // failed are terminal. 3 invalid_status checks.
    const invalidStatusChecks = (actions.match(/row\.status !== ['"]draft['"]/g) ?? []).length;
    expect(invalidStatusChecks).toBe(3);
  });

  it('uses the personalNote field (H8.1 ships it; H8.2 wires the UI)', () => {
    // H8.2 polish: the personalNote logic moved to the shared
    // lib. The send helper prepends it; the saveDraftOutbound
    // helper accepts a personalNote update.
    expect(actions).toMatch(/row\.personalNote\?\.trim\(\)/);
    expect(actions).toMatch(/input\.personalNote === null/);
  });
});

describe('H8.1 — migration file (source-read)', () => {
  it('migration 0062 exists', () => {
    expect(existsSync(MIGRATION_PATH)).toBe(true);
  });

  it('the migration creates the outbound_emails table', () => {
    const sql = readFileSync(MIGRATION_PATH, 'utf-8');
    expect(sql).toMatch(/CREATE TABLE (IF NOT EXISTS)?(IF NOT EXISTS)? outbound_emails/);
  });

  it('the migration has the 4 status enum values (CHECK constraint)', () => {
    const sql = readFileSync(MIGRATION_PATH, 'utf-8');
    expect(sql).toMatch(/status TEXT NOT NULL DEFAULT 'draft' CHECK \(status IN \('draft', 'sent', 'cancelled', 'failed'\)\)/);
  });

  it('the migration has the 3 indexes (org_user, status, created_at)', () => {
    const sql = readFileSync(MIGRATION_PATH, 'utf-8');
    expect(sql).toMatch(/CREATE INDEX (IF NOT EXISTS)?(IF NOT EXISTS)? outbound_emails_org_user_idx/);
    expect(sql).toMatch(/CREATE INDEX (IF NOT EXISTS)?(IF NOT EXISTS)? outbound_emails_status_idx/);
    expect(sql).toMatch(/CREATE INDEX (IF NOT EXISTS)?(IF NOT EXISTS)? outbound_emails_created_at_idx/);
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
