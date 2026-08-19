/**
 * Tests for v2 M1 PR4.1 — contracts data model (2026-08-15).
 *
 * Per V2-M1.md §5.3 (locked 2026-08-14):
 *   - Migration 0040: new `contracts` table
 *   - Migration 0041: `schedule_entries.contract_id` upgraded to a
 *     real FK (was TEXT without FK)
 *   - Migration 0042: `bids.source_contract_id` + the contracts
 *     `source_contract_id` index
 *
 * Plus the schema.ts updates:
 *   - New `contracts` table export
 *   - `bids.sourceContractId` with FK to contracts
 *   - `scheduleEntries.contractId` upgraded to a real FK
 *     reference (the schema mirrors the 0041 migration)
 *   - New indexes on contracts (orgStatus, customer, endDate,
 *     sourceContract) and on bids (sourceContract)
 *
 * Why source-read tests: the schema.ts and SQL files are the
 * source of truth. A future migration that drops a column,
 * changes a default, or removes an index fails fast on these
 * tests. The PR4 workstream is the biggest data-model change
 * since v2 M3 — these tests are the gate.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS_DIR = join(__dirname, '..', '..', 'migrations');
const SCHEMA = join(__dirname, '..', 'db', 'schema.ts');

function readFile(p: string): string {
  return readFileSync(p, 'utf8');
}

describe('v2 M1 PR4.1 — migration files exist (0040/0041/0042)', () => {
  it('migration 0040_contracts.sql exists', () => {
    expect(existsSync(join(MIGRATIONS_DIR, '0040_contracts.sql'))).toBe(true);
  });
  it('migration 0041_schedule_entries_contract_fk.sql exists', () => {
    expect(existsSync(join(MIGRATIONS_DIR, '0041_schedule_entries_contract_fk.sql'))).toBe(true);
  });
  it('migration 0042_source_contract_id.sql exists', () => {
    expect(existsSync(join(MIGRATIONS_DIR, '0042_source_contract_id.sql'))).toBe(true);
  });
});

describe('v2 M1 PR4.1 — migration 0040 (contracts table)', () => {
  const src = readFile(join(MIGRATIONS_DIR, '0040_contracts.sql'));

  it('creates the contracts table with all required columns', () => {
    // The table must have every column documented in V2-M1.md §5.3.
    for (const col of [
      'id TEXT PRIMARY KEY',
      'org_id TEXT NOT NULL',
      'customer_id TEXT NOT NULL',
      'source_bid_id TEXT',
      'source_contract_id TEXT',
      'name TEXT NOT NULL',
      'start_date INTEGER',
      'end_date INTEGER',
      'renewal_flag INTEGER NOT NULL DEFAULT 0',
      'auto_renew INTEGER NOT NULL DEFAULT 0',
      'status TEXT NOT NULL DEFAULT \'active\'',
      'line_items TEXT',
      'notes TEXT',
      'created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)',
      'updated_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)',
    ]) {
      expect(src, `0040 missing column: ${col}`).toContain(col);
    }
  });

  it('status enum includes active / expiring / expired / renewed / cancelled', () => {
    // The 5-value enum from V2-M1.md §5.3.
    expect(src).toMatch(
      /CHECK \(status IN \('active', 'expiring', 'expired', 'renewed', 'cancelled'\)\)/
    );
  });

  it('creates the 4 contracts indexes', () => {
    // (org_id, status) + (customer_id) + (org_id, end_date) + (source_contract_id)
    for (const idx of [
      'idx_contracts_org_status',
      'idx_contracts_customer',
      'idx_contracts_end_date',
      'idx_contracts_source_contract',
    ]) {
      expect(src, `0040 missing index: ${idx}`).toContain(idx);
    }
  });
});

describe('v2 M1 PR4.1 — migration 0041 (schedule_entries.contract_id FK)', () => {
  const src = readFile(join(MIGRATIONS_DIR, '0041_schedule_entries_contract_fk.sql'));

  it('does the standard SQLite rename → add → copy → drop dance', () => {
    // SQLite has no ADD CONSTRAINT, so the FK upgrade requires
    // the 4-step dance. A refactor that tries to ALTER TABLE
    // directly with the FK fails on SQLite.
    expect(src).toMatch(/ALTER TABLE schedule_entries RENAME COLUMN contract_id TO contract_id_old/);
    expect(src).toMatch(/ALTER TABLE schedule_entries ADD COLUMN contract_id TEXT REFERENCES contracts\(id\) ON DELETE SET NULL/);
    expect(src).toMatch(/UPDATE schedule_entries SET contract_id = contract_id_old WHERE contract_id_old IS NOT NULL/);
    expect(src).toMatch(/ALTER TABLE schedule_entries DROP COLUMN contract_id_old/);
  });

  it('creates idx_schedule_entries_contract', () => {
    expect(src).toContain('CREATE INDEX IF NOT EXISTS idx_schedule_entries_contract ON schedule_entries (contract_id)');
  });
});

describe('v2 M1 PR4.1 — migration 0042 (bids.source_contract_id)', () => {
  const src = readFile(join(MIGRATIONS_DIR, '0042_source_contract_id.sql'));

  it('adds bids.source_contract_id with FK to contracts', () => {
    // The renewal bid lineage (Q5.5): a renewal bid points at
    // the contract it's renewing.
    expect(src).toMatch(/ALTER TABLE bids ADD COLUMN source_contract_id TEXT REFERENCES contracts\(id\) ON DELETE SET NULL/);
  });

  it('creates idx_bids_source_contract', () => {
    // The "renewals of this contract" query index.
    expect(src).toContain('CREATE INDEX IF NOT EXISTS idx_bids_source_contract ON bids (source_contract_id)');
  });
});

describe('v2 M1 PR4.1 — schema.ts mirrors the migrations', () => {
  const src = readFile(SCHEMA);

  it('exports the contracts table', () => {
    expect(src).toMatch(/export const contracts = sqliteTable\(\s*\n?\s*'contracts'/);
  });

  it('bids.sourceContractId has the AnySQLiteColumn FK pattern (breaks the cycle)', () => {
    // bids ↔ contracts is a circular type. The AnySQLiteColumn
    // thunk breaks the cycle (per the timeEntries pattern in
    // line 1576 of schema.ts).
    expect(src).toMatch(
      /sourceContractId: text\('source_contract_id'\)\.references\(\s*\n?\s*\(\): AnySQLiteColumn => contracts\.id/
    );
  });

  it('scheduleEntries.contractId is now a real FK reference (was plain text)', () => {
    // Pre-PR4 the column was `text('contract_id')` with a
    // "String for now, FK added later" comment. After PR4 it
    // must be a real .references() call.
    expect(src).toMatch(
      /contractId: text\('contract_id'\)\.references\(\(\) => contracts\.id, \{ onDelete: 'set null' \}\)/
    );
  });

  it('contracts table has all 4 indexes', () => {
    // orgStatus + customer + endDate + sourceContract
    expect(src).toMatch(/orgStatusIdx: index\('idx_contracts_org_status'\)/);
    expect(src).toMatch(/customerIdx: index\('idx_contracts_customer'\)/);
    expect(src).toMatch(/endDateIdx: index\('idx_contracts_end_date'\)/);
    expect(src).toMatch(/sourceContractIdx: index\('idx_contracts_source_contract'\)/);
  });

  it('bids table has the sourceContract index', () => {
    expect(src).toMatch(/sourceContractIdx: index\('idx_bids_source_contract'\)/);
  });

  it('scheduleEntries table has the contract index', () => {
    expect(src).toMatch(/contractIdx: index\('idx_schedule_entries_contract'\)/);
  });
});
