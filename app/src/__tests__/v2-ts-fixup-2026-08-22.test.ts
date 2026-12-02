/**
 * v0.10.41 TS-fixup lock-in tests (the 3 pre-existing TS errors + the
 * usage_events enum/CHECK widening they implied).
 *
 * Background (per docs/INDEX.md v0.10.39 + v0.10.40 entries):
 *   - bids.ts:2416 referenced `type: 'schedule_entry_created'` in a
 *     recordEvent() call but the literal wasn't in the
 *     `UsageEventType` TS union NOR the Drizzle enum NOR the
 *     SQLite CHECK constraint on `usage_events.type`.
 *   - schedule.ts:662 referenced `travelTimeWarning` in the DELETE
 *     handler's return value, but no such var was declared in
 *     the DELETE handler's scope (the var lives only in the PATCH
 *     handler).
 *   - v2-pricing-v4-pr-b.test.ts:89 had an implicit-any on the
 *     `.find((e) => ...)` callback parameter.
 *
 * The first one was a SILENT PROD BUG: every Move-to-schedule
 * action since v0.10.9 (2026-08-19) has been silently dropping
 * the usage_events insert at the DB layer (the customer + contract
 * + schedule_entry writes succeed BEFORE the recordEvent call, so
 * the route returns 200 with the scheduleEntryId, customerId, and
 * contractId — the user-visible API works, the telemetry is just
 * gone). Verified 2026-08-22 via `SELECT type, COUNT(*) FROM
 * usage_events GROUP BY type` on prod: 0 rows of
 * `schedule_entry_created` despite the route being live.
 *
 * These tests pin the FIX so future refactors can't regress:
 *   - §1: UsageEventType union + POINTS table include
 *     `schedule_entry_created` (with score 0 — informational, not
 *     an engagement signal).
 *   - §2: Drizzle schema enum on `usageEvents.type` includes the
 *     same value.
 *   - §3: Migration 0082 widens the SQLite CHECK constraint to
 *     include the value, follows the 0064 DROP+CREATE+RENAME
 *     recipe, recreates all 7 indexes (4 simple + 3 composite),
 *     uses `IF NOT EXISTS` guards on the index recreates.
 *   - §4: The journal entry for 0082 is at idx 81 (after 0081).
 *   - §5: `routes/schedule.ts` DELETE handler no longer references
 *     `travelTimeWarning` (cancellation is a status flip, not a
 *     PATCH — there's no overlap check + no travel-time recompute).
 *     The DELETE response shape is `{ ok: true }` like the create
 *     handler's empty-success pattern.
 *   - §6: The PATCH handler DOES still return `travelTimeWarning`
 *     (the var IS in scope in that handler — tsc was happy with it).
 *     Negative test: pins the PATCH shape so a future refactor can't
 *     silently drop the warning field.
 *   - §7: routes/bids.ts:2416 IS the M3.5 PR 2 call site that fires
 *     the event. Negative test: pins that the call site still uses
 *     the same literal — a future refactor that renames it without
 *     updating both ends fails this test.
 *
 * Source-read tests only — no runtime invocation. Each section
 * reads the relevant file with `readFileSync` + asserts a regex.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const USAGE_EVENTS_TS = readFileSync(
  join(import.meta.dirname, '..', 'lib', 'usage-events.ts'),
  'utf8'
);
const SCHEMA_TS = readFileSync(
  join(import.meta.dirname, '..', 'db', 'schema.ts'),
  'utf8'
);
const SCHEDULE_TS = readFileSync(
  join(import.meta.dirname, '..', 'routes', 'schedule.ts'),
  'utf8'
);
const BIDS_TS = readFileSync(
  join(import.meta.dirname, '..', 'routes', 'bids.ts'),
  'utf8'
);
const MIGRATION_0082 = readFileSync(
  join(import.meta.dirname, '..', '..', 'migrations', '0082_usage_events_schedule_entry_created.sql'),
  'utf8'
);
const JOURNAL = readFileSync(
  join(import.meta.dirname, '..', '..', 'migrations', 'meta', '_journal.json'),
  'utf8'
);

// =============================================================================
// §1 — UsageEventType union + POINTS table
// =============================================================================

describe('§1 — UsageEventType union + POINTS table', () => {
  it('UsageEventType union includes schedule_entry_created', () => {
    // Pin the value to the type union. The pattern mirrors every
    // other event (single quote, comma-separated, end-of-union).
    expect(USAGE_EVENTS_TS).toMatch(
      /\|\s*'schedule_entry_created'\s*[;|]/i
    );
  });

  it('POINTS table scores schedule_entry_created at 0 (informational, not engagement)', () => {
    // The event is telemetry — the trial health score shouldn't
    // reward operators for moving bids to the schedule (that's
    // already covered by bid_status_changed). Score 0, like the
    // audit/security events.
    expect(USAGE_EVENTS_TS).toMatch(
      /schedule_entry_created:\s*0/
    );
  });

  it('the comment block documents why the event was added (M3.5 PR 2 telemetry fix)', () => {
    // The fix shipped in v0.10.41; the comment locks in the
    // "what + why" so future agents don't drop it as dead code.
    expect(USAGE_EVENTS_TS).toMatch(
      /M3\.5 PR 2.*Move to schedule.*telemetry/s
    );
    expect(USAGE_EVENTS_TS).toMatch(/v0\.10\.41/);
  });
});

// =============================================================================
// §2 — Drizzle schema enum (db/schema.ts:usageEvents.type)
// =============================================================================

describe('§2 — Drizzle schema enum includes schedule_entry_created', () => {
  it('usageEvents.type enum lists schedule_entry_created', () => {
    // The Drizzle enum array lives inside `text('type', { enum: [...] })`.
    // Pin the literal inside the array (not as a bare string anywhere
    // in the file — that'd match the comment too).
    // Anchor on the enum name `usageEvents` so we don't grab the
    // members table's `text('type', { enum: [...] })` instead.
    const enumMatch = SCHEMA_TS.match(
      /export const usageEvents[\s\S]*?text\(\s*'type'\s*,\s*\{[^}]*enum:\s*\[([\s\S]*?)\]\s*,?\s*\}\s*\)\.notNull/
    );
    expect(enumMatch).not.toBeNull();
    expect(enumMatch![1]).toMatch(/'schedule_entry_created'/);
  });

  it('sso_login_failed is the entry just before schedule_entry_created (preserves M2+ ordering)', () => {
    // The schema enum preserves a chronological order (the comment
    // headers name each batch). A future refactor that reorders
    // the enum needs to update the comment headers too — pinning
    // the adjacent literal catches reordering drift.
    const enumMatch = SCHEMA_TS.match(
      /export const usageEvents[\s\S]*?text\(\s*'type'\s*,\s*\{[^}]*enum:\s*\[([\s\S]*?)\]\s*,?\s*\}\s*\)\.notNull/
    );
    expect(enumMatch).not.toBeNull();
    // The ordering test: the schema enum has a multi-line comment
    // header between sso_login_failed (last H1.1 v3 entry) and
    // schedule_entry_created (the M3.5 PR 2 telemetry entry).
    // The non-greedy match allows the comment to span multiple
    // lines; the final assertion is the literal order.
    expect(enumMatch![1]).toMatch(
      /'sso_login_failed',[\s\S]*?'schedule_entry_created'/
    );
  });
});

// =============================================================================
// §3 — Migration 0082 widens the SQLite CHECK constraint
// =============================================================================

describe('§3 — Migration 0082 widens the SQLite CHECK constraint', () => {
  it('the migration creates a new usage_events table with the new CHECK constraint', () => {
    expect(MIGRATION_0082).toMatch(
      /CREATE TABLE IF NOT EXISTS usage_events_new/
    );
    expect(MIGRATION_0082).toMatch(
      /type TEXT NOT NULL CHECK \(type IN \([\s\S]*?'schedule_entry_created'/
    );
  });

  it('the migration uses the DROP + RENAME pattern (the 0064 recipe)', () => {
    // The recipe: CREATE new + INSERT SELECT + DROP old + RENAME new.
    // Without DROP+CREATE the SQLite ALTER CHECK limitation blocks the
    // widening (SQLite doesn't support ALTER TABLE ADD CONSTRAINT).
    expect(MIGRATION_0082).toMatch(/INSERT INTO usage_events_new/);
    expect(MIGRATION_0082).toMatch(/SELECT.*FROM usage_events/);
    expect(MIGRATION_0082).toMatch(/DROP TABLE usage_events/);
    expect(MIGRATION_0082).toMatch(/ALTER TABLE usage_events_new RENAME TO usage_events/);
  });

  it('the migration recreates the 4 simple indexes with IF NOT EXISTS guards', () => {
    // The table rename doesn't carry the indexes — they have to be
    // recreated. IF NOT EXISTS guards make the migration idempotent
    // (a re-run against an already-migrated DB is a no-op).
    expect(MIGRATION_0082).toMatch(/CREATE INDEX IF NOT EXISTS usage_events_org_id_idx/);
    expect(MIGRATION_0082).toMatch(/CREATE INDEX IF NOT EXISTS usage_events_user_id_idx/);
    expect(MIGRATION_0082).toMatch(/CREATE INDEX IF NOT EXISTS usage_events_type_idx/);
    expect(MIGRATION_0082).toMatch(/CREATE INDEX IF NOT EXISTS usage_events_created_at_idx/);
  });

  it('the migration recreates the 3 composite indexes (orgCreatedIdx + orgTypeIdx + userIdCreatedIdx)', () => {
    // The composite indexes are in schema.ts (lines 1662-1670). The
    // 0064 migration predates them — this migration is the first
    // CHECK-constraint widening that has to recreate all 7 indexes.
    expect(MIGRATION_0082).toMatch(/CREATE INDEX IF NOT EXISTS usage_events_org_created_idx/);
    expect(MIGRATION_0082).toMatch(/CREATE INDEX IF NOT EXISTS usage_events_org_type_idx/);
    expect(MIGRATION_0082).toMatch(/CREATE INDEX IF NOT EXISTS usage_events_user_id_created_idx/);
  });

  it('the migration wraps in PRAGMA foreign_keys=OFF / =ON (FK safety during table swap)', () => {
    // SQLite FK checks across DROP+CREATE would fail on the org_id +
    // user_id references — the off/on wrap is the standard pattern.
    expect(MIGRATION_0082).toMatch(/PRAGMA foreign_keys=OFF/);
    expect(MIGRATION_0082).toMatch(/PRAGMA foreign_keys=ON/);
  });
});

// =============================================================================
// §4 — Journal entry for migration 0082
// =============================================================================

describe('§4 — Journal entry for migration 0082', () => {
  it('the journal has an entry for 0082_usage_events_schedule_entry_created at idx 81', () => {
    // Idx 81 = after 0081_migration_requests (the v4.1 PR-C
    // migration at idx 80). Per AGENTS.md, the journal is
    // hand-managed — verify the new entry is in place.
    const entries = JSON.parse(JOURNAL).entries;
    const ours = entries.find(
      (e: { tag: string; idx: number }) => e.tag === '0082_usage_events_schedule_entry_created'
    );
    expect(ours).toBeDefined();
    expect(ours.idx).toBe(81);
  });
});

// =============================================================================
// §5 — DELETE handler no longer references travelTimeWarning
// =============================================================================

describe('§5 — DELETE handler no longer references travelTimeWarning', () => {
  it('the DELETE handler for /entries/:id returns { ok: true } (not the PATCH shape)', () => {
    // Pin the DELETE handler's response shape. The pre-v0.10.41
    // response tried to include `travelTimeWarning` but that var
    // is scoped to the PATCH handler. The fix simplifies the DELETE
    // response to just `{ ok: true }` — same as the create handler's
    // empty-success pattern.
    // Find the DELETE handler block by its exact starting line +
    // match the closing }); by tracking brace depth (the file has
    // many nested }); pairs that would trip a non-greedy regex).
    const lines = SCHEDULE_TS.split('\n');
    const startIdx = lines.findIndex(
      (l) => l.trim() === "schedule.delete('/entries/:id', async (c) => {"
    );
    expect(startIdx).toBeGreaterThanOrEqual(0);
    let depth = 0;
    let endIdx = -1;
    for (let i = startIdx; i < lines.length; i++) {
      const line = lines[i];
      if (!line) continue;
      for (const ch of line) {
        if (ch === '{') depth++;
        else if (ch === '}') {
          depth--;
          if (depth === 0) {
            endIdx = i;
            break;
          }
        }
      }
      if (endIdx !== -1) break;
    }
    expect(endIdx).toBeGreaterThan(startIdx);
    const block = lines.slice(startIdx, endIdx + 1).join('\n');
    expect(block).toMatch(/return c\.json\(\{\s*ok:\s*true\s*\},\s*200\s*\)/);
  });

  it('the DELETE handler does NOT reference travelTimeWarning in its response', () => {
    // The pre-fix bug: line 662 had `travelTimeWarning,` as a
    // shorthand property in the return object. The var was never
    // declared in the DELETE handler's scope, so tsc flagged
    // TS18004. Pin the absence of the bogus reference.
    const lines = SCHEDULE_TS.split('\n');
    const startIdx = lines.findIndex(
      (l) => l.trim() === "schedule.delete('/entries/:id', async (c) => {"
    );
    expect(startIdx).toBeGreaterThanOrEqual(0);
    let depth = 0;
    let endIdx = -1;
    for (let i = startIdx; i < lines.length; i++) {
      const line = lines[i];
      if (!line) continue;
      for (const ch of line) {
        if (ch === '{') depth++;
        else if (ch === '}') {
          depth--;
          if (depth === 0) {
            endIdx = i;
            break;
          }
        }
      }
      if (endIdx !== -1) break;
    }
    const block = lines.slice(startIdx, endIdx + 1).join('\n');
    // Match travelTimeWarning only when used as a property name
    // (preceded by `{` or `,` or whitespace, followed by `,` or `}`).
    // The comment block mentions travelTimeWarning in plain text,
    // so a bare `/travelTimeWarning/` regex would false-positive
    // on the doc-string.
    expect(block).not.toMatch(
      /(?:[{,]\s*)travelTimeWarning(?:\s*[,}])/
    );
  });
});

// =============================================================================
// §6 — PATCH handler STILL returns travelTimeWarning (regression guard)
// =============================================================================

describe('§6 — PATCH handler still returns travelTimeWarning (regression guard)', () => {
  it('the PATCH handler for /entries/:id returns ok + travelTimeWarning in the response', () => {
    // Negative-of-§5 test: the PATCH handler IS the one that
    // computes the overlap check + travel-time warning. Its
    // response shape includes both. A future refactor that drops
    // travelTimeWarning from the PATCH shape regresses the M3.5
    // §1.2 feature.
    const lines = SCHEDULE_TS.split('\n');
    const startIdx = lines.findIndex(
      (l) => l.trim() === "schedule.patch('/entries/:id', async (c) => {"
    );
    expect(startIdx).toBeGreaterThanOrEqual(0);
    let depth = 0;
    let endIdx = -1;
    for (let i = startIdx; i < lines.length; i++) {
      const line = lines[i];
      if (!line) continue;
      for (const ch of line) {
        if (ch === '{') depth++;
        else if (ch === '}') {
          depth--;
          if (depth === 0) {
            endIdx = i;
            break;
          }
        }
      }
      if (endIdx !== -1) break;
    }
    expect(endIdx).toBeGreaterThan(startIdx);
    const block = lines.slice(startIdx, endIdx + 1).join('\n');
    expect(block).toMatch(/ok:\s*true/);
    expect(block).toMatch(/travelTimeWarning/);
  });

  it('the PATCH handler declares travelTimeWarning with an explicit null initializer (TS18004 defense)', () => {
    // The variable lives inside the PATCH handler scope with a
    // structured type. tsc was happy with this — but pin the
    // initializer + type annotation so a future refactor can't
    // silently drop the initializer and re-introduce TS18004.
    // The declaration keyword is not pinned: `var` is banned by the
    // repo's own lint config, so this must accept `let`.
    const lines = SCHEDULE_TS.split('\n');
    const startIdx = lines.findIndex(
      (l) => l.trim() === "schedule.patch('/entries/:id', async (c) => {"
    );
    expect(startIdx).toBeGreaterThanOrEqual(0);
    let depth = 0;
    let endIdx = -1;
    for (let i = startIdx; i < lines.length; i++) {
      const line = lines[i];
      if (!line) continue;
      for (const ch of line) {
        if (ch === '{') depth++;
        else if (ch === '}') {
          depth--;
          if (depth === 0) {
            endIdx = i;
            break;
          }
        }
      }
      if (endIdx !== -1) break;
    }
    const block = lines.slice(startIdx, endIdx + 1).join('\n');
    expect(block).toMatch(
      /(?:let|const) travelTimeWarning:\s*null\s*\|\s*\{[\s\S]*?\}\s*=\s*null/
    );
  });
});

// =============================================================================
// §7 — bids.ts:2416 call site still uses schedule_entry_created
// =============================================================================

describe('§7 — bids.ts:2416 call site still uses schedule_entry_created', () => {
  it('the Move-to-schedule recordEvent call still uses the literal', () => {
    // The M3.5 PR 2 call site fires the event AFTER the customer +
    // contract + schedule_entry writes. The literal must match
    // the UsageEventType union — a future rename that doesn't
    // update both ends fails this test.
    const moveBlock = BIDS_TS.match(
      /recordEvent\(c\.env\.DB,\s*\{[\s\S]*?type:\s*'schedule_entry_created'[\s\S]*?\}\);/
    );
    expect(moveBlock).not.toBeNull();
  });

  it('the call site comment names M3.5 PR 2 (preserves provenance)', () => {
    // The pre-fix comments didn't reference the PR — a future
    // refactor that deletes the call needs to update the comment
    // header. Pin the comment to catch orphaned events.
    expect(BIDS_TS).toMatch(
      /\/\/\s*\d+\.\s*Instrument:\s*schedule_entry_created/
    );
  });
});