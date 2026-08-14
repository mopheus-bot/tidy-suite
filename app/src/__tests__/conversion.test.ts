/**
 * Tests for the prospect → customer conversion helper.
 *
 * IA-V3 PR-F (2026-08-14) — closes the three high-priority §5.5 gaps
 * in convertProspectToCustomer():
 *   1. Buildings re-point (new customer sees the buildings).
 *   2. email_log re-point (new customer's comms view isn't empty).
 *   3. bids_followups cancellation (no followup emails fire after win).
 *
 * Test strategy (per the doc + decision #48):
 *
 *   - **Source-read tests** (the primary coverage) read the source
 *     of `src/lib/prospect-conversion.ts` and assert that the new
 *     SQL operations + the new result fields are present. This
 *     locks the cascade in place against silent refactors. Same
 *     pattern as `src/__tests__/self-invite.test.ts`.
 *
 *   - **Route smoke tests** verify that `POST /api/prospects/:id/
 *     convert` returns 401 without a session (matches `team.test.ts`
 *     + the rest of the suite's D1-mock pattern). A full D1-backed
 *     integration test would need a real D1 binding, which the
 *     current vitest harness doesn't have — the dev server + the
 *     post-deploy smoke test cover the end-to-end behavior.
 *
 *   - **Schema-read test** verifies the `cancelledAt` column is on
 *     `bidsFollowups` (so the cascade in step 3 compiles + the
 *     cron can read it in a future PR).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { app } from '../index';

const conversionSource = readFileSync(
  join(__dirname, '..', 'lib', 'prospect-conversion.ts'),
  'utf-8',
);
const schemaSource = readFileSync(
  join(__dirname, '..', 'db', 'schema.ts'),
  'utf-8',
);
const migrationFile = readFileSync(
  join(__dirname, '..', '..', 'migrations', '0034_bids_followups_cancelled_at.sql'),
  'utf-8',
);

const TEST_ENV = {
  DB: {} as D1Database,
  AUTH_SECRET: 'test-secret',
  BETTER_AUTH_URL: 'http://localhost:8787',
  ENVIRONMENT: 'test' as const,
};

// =============================================================================
// Source-read tests — the §5.5 cascade is present in the helper
// =============================================================================

describe('convertProspectToCustomer() — §5.5 cascade (PR-F, 2026-08-14)', () => {
  it('re-points buildings (sets customerId, clears prospectId) — step 3', () => {
    // The cascade lives between the "Link any existing bids" step
    // (step 2) and the "Mark the prospect as won" step (step 6).
    // Assert the SQL is present.
    expect(conversionSource).toMatch(
      /update\(schema\.buildings\)[\s\S]*?set\(\s*\{\s*customerId,\s*prospectId:\s*null,[\s\S]*?where\([\s\S]*?eq\(schema\.buildings\.prospectId,[\s\S]*?prospectId\)[\s\S]*?eq\(schema\.buildings\.orgId,[\s\S]*?orgId\)/
    );
  });

  it('re-points email_log (sets customerId, KEEPS prospectId for history) — step 4', () => {
    // Note: prospectId is intentionally NOT cleared. The closed-won
    // prospect row is preserved, and the email history stays reachable
    // from both sides (the customer's comms view + the prospect's
    // historical record).
    expect(conversionSource).toMatch(
      /update\(schema\.emailLog\)[\s\S]*?set\(\s*\{\s*customerId\s*\}\s*\)[\s\S]*?where\([\s\S]*?eq\(schema\.emailLog\.prospectId,[\s\S]*?prospectId\)/
    );
    // Defensive: prospectId is NOT in the SET clause for email_log.
    const emailLogSetMatch = conversionSource.match(
      /update\(schema\.emailLog\)[\s\S]*?set\(\s*\{([\s\S]*?)\}\s*\)/
    );
    expect(emailLogSetMatch).not.toBeNull();
    if (emailLogSetMatch) {
      expect(emailLogSetMatch[1]).not.toMatch(/prospectId/);
    }
  });

  it('cancels bids_followups for the converted bids — step 5', () => {
    // The cancellation is scoped to the bids that were re-pointed
    // (inArray on linkedBidIds) AND scoped to the org. The
    // `cancelledAt: now` field is the new column from migration 0034.
    expect(conversionSource).toMatch(
      /update\(schema\.bidsFollowups\)[\s\S]*?set\(\s*\{\s*cancelledAt:\s*now\s*\}\s*\)[\s\S]*?inArray\(schema\.bidsFollowups\.bidId,[\s\S]*?linkedBidIds\)/
    );
  });

  it('skips the followups-cancellation when no bids were re-pointed (empty linkedBidIds)', () => {
    // The cascade guards `cancelledFollowups` behind
    // `if (linkedBidIds.length > 0)` so a prospect with no bids
    // doesn't generate a no-op `inArray([], ...)` query.
    expect(conversionSource).toMatch(/if\s*\(\s*linkedBidIds\.length\s*>\s*0\s*\)/);
  });

  it('returns the new cascade counts in the result (rePointedBuildings, rePointedEmailLog, cancelledFollowups)', () => {
    // The ConvertProspectResult type now includes 3 new numeric
    // fields. Both callers (bids.ts and prospects.ts) surface them
    // in the API response. Assert the result type + the return.
    expect(conversionSource).toMatch(/rePointedBuildings:\s*number/);
    expect(conversionSource).toMatch(/rePointedEmailLog:\s*number/);
    expect(conversionSource).toMatch(/cancelledFollowups:\s*number/);
    expect(conversionSource).toMatch(/rePointedBuildings,[\s\S]*?rePointedEmailLog,[\s\S]*?cancelledFollowups/);
  });

  it('records the cascade counts in the customer_created usage event metadata', () => {
    // The event metadata now includes the cascade counts so the
    // trial health score + the dashboard analytics can see them.
    expect(conversionSource).toMatch(
      /metadata:\s*\{[\s\S]*?source:\s*'prospect_conversion'[\s\S]*?rePointedBuildings[\s\S]*?rePointedEmailLog[\s\S]*?cancelledFollowups/
    );
  });
});

// =============================================================================
// Schema-read test — the cancelledAt column is on bidsFollowups
// =============================================================================

describe('schema: bidsFollowups.cancelledAt (PR-F, 2026-08-14)', () => {
  it('declares the cancelledAt column on bidsFollowups (nullable, timestamp_ms)', () => {
    // The column mirrors the existing sentAt pattern but is nullable
    // (no default) so existing rows are unaffected.
    expect(schemaSource).toMatch(
      /bidsFollowups[\s\S]*?cancelledAt:\s*integer\('cancelled_at',\s*\{\s*mode:\s*'timestamp_ms'\s*\}\s*\)/
    );
  });
});

// =============================================================================
// Migration-read test — the SQL is in the migration file
// =============================================================================

describe('migration 0034: bids_followups.cancelled_at (PR-F, 2026-08-14)', () => {
  it('the migration file adds a nullable cancelled_at column', () => {
    // The column is nullable (no NOT NULL constraint, no DEFAULT) so
    // existing rows are unaffected. The header comment explains why.
    expect(migrationFile).toMatch(/ALTER TABLE `bids_followups` ADD `cancelled_at` integer/);
    // Defensive: no DEFAULT clause (would have been wrong for an
    // already-scheduled followup that hasn't been sent yet).
    const addMatch = migrationFile.match(/ALTER TABLE[\s\S]*?;/);
    expect(addMatch).not.toBeNull();
    if (addMatch) {
      expect(addMatch[0]).not.toMatch(/NOT NULL/);
      expect(addMatch[0]).not.toMatch(/DEFAULT/);
    }
  });
});

// =============================================================================
// Route smoke test — the cascade is reachable from the API surface
// =============================================================================

describe('convert route smoke test (no session = 401)', () => {
  it('POST /api/prospects/abc/convert without session returns 401', async () => {
    // A real end-to-end test would create an org + a prospect + a
    // building + an email_log row + a followup, then convert and
    // assert the cascade. The current vitest harness doesn't boot
    // a real D1 binding (all DBs are `{} as D1Database`), so the
    // 401 is the deepest we can reach. The dev server + the post-
    // deploy smoke test cover the cascade in vivo.
    const res = await app.request(
      '/api/prospects/abc/convert',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}) },
      TEST_ENV
    );
    expect(res.status).toBe(401);
  });

  it('POST /api/prospects/abc/convert with session still 401s when org is missing', async () => {
    // Defensive: even with a bogus session header, the route can't
    // reach the conversion helper without an active org. The
    // requireAuth middleware short-circuits with 401.
    const res = await app.request(
      '/api/prospects/abc/convert',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          // A garbage session cookie — the auth check still fails.
          cookie: 'better-auth.session_token=garbage',
        },
        body: JSON.stringify({}),
      },
      TEST_ENV
    );
    expect(res.status).toBe(401);
  });
});
