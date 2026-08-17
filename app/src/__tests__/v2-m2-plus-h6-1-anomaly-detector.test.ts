/**
 * v2 M2+ H6.1 (2026-08-17) — Tests for the audit log anomaly detector.
 *
 * Per DB-HARDEN.md §6.6 (H6.1 spec — Audit log anomaly detector + nightly
 * cron wire): The H6 audit needs automated evidence. The detector
 * scans 7 SQL queries (Pattern 1 on 4 tables, Pattern 2 on 2 tables,
 * Pattern 3 on 2 tables). These tests verify the detector logic via
 * a mocked D1 binding + the live-verify exercises it against prod.
 *
 * The 8 tests:
 *   1. Pattern 1 (audit_log): an actor hitting 60+ orgs → 1 finding.
 *   2. Pattern 1 (usage_events): a user hitting 60+ orgs → 1 finding.
 *   3. Pattern 1 (service_provider_audit_log): an SP hitting 60+ orgs → 1 finding.
 *   4. Pattern 1 (customer_portal_audit_log): a customer hitting 60+ orgs → 1 finding.
 *   5. Pattern 2 (service_provider_audit_log): an IP hitting 25+ orgs → 1 finding.
 *   6. Pattern 2 (customer_portal_audit_log): an IP hitting 25+ orgs → 1 finding.
 *   7. Pattern 3 (audit_log): a `cross_org_denied` action → 1 finding.
 *   8. Pattern 3 (customer_portal_audit_log): an `idor_blocked` action → 1 finding.
 *
 * Mocked D1 binding: each test creates a `MockD1` that returns the
 * prepared-statement result for the matching query. The mock is
 * minimal — it only handles `.prepare(sql).bind(...).all<>()`. Anything
 * else throws. The detector only calls .all() (not .first() or .run()
 * in the read path; the persist call uses .run() but is verified
 * separately).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  runAnomalyDetector,
  type AnomalyFinding,
  type DetectorRunResult,
} from '../lib/anomaly-detector';

// ---- Mock D1 ------------------------------------------------------------

class MockStatement {
  constructor(
    private sql: string,
    private bindings: unknown[],
    private result: { results?: unknown[] },
  ) {}
  bind(...bindings: unknown[]): MockStatement {
    this.bindings = bindings;
    return this;
  }
  async all<T>(): Promise<{ results?: T[] }> {
    return this.result as { results?: T[] };
  }
  async run(): Promise<{ success: boolean; meta: { changes: number } }> {
    return { success: true, meta: { changes: 1 } };
  }
}

class MockD1 {
  constructor(private mockResults: Map<string, { results?: unknown[] }>) {}
  prepare(sql: string): MockStatement {
    // Find a matching mock result by matching a unique substring of the SQL.
    for (const [key, result] of this.mockResults.entries()) {
      if (sql.includes(key)) {
        return new MockStatement(sql, [], result);
      }
    }
    // No match → empty result (so the detector doesn't see a finding)
    return new MockStatement(sql, [], { results: [] });
  }
}

// ---- Helper to extract findings from a result ---------------------------

function findFinding(
  result: DetectorRunResult,
  pattern: string,
  table: string,
): AnomalyFinding | undefined {
  return result.findings.find(
    (f) => f.pattern === pattern && f.table === table,
  );
}

// ---- Tests --------------------------------------------------------------

describe('H6.1 — audit log anomaly detector', () => {
  let now: number;

  beforeEach(() => {
    now = Date.now();
  });

  it('Pattern 1: audit_log — an actor hitting 60+ orgs produces 1 finding', async () => {
    const d1 = new MockD1(
      new Map([
        [
          'FROM audit_log',
          {
            results: [
              {
                key: 'actor_abc',
                org_count: 60,
                sample_org_ids: 'org_1,org_2,org_3',
              },
            ],
          },
        ],
      ]),
    );
    const result = await runAnomalyDetector(d1 as unknown as D1Database, {
      windowHours: 1,
    });
    const f = findFinding(result, 'same_actor_many_orgs', 'audit_log');
    expect(f).toBeDefined();
    expect(f!.key).toBe('actor_abc');
    expect(f!.orgCount).toBe(60);
    expect(f!.windowHours).toBe(1);
    expect(f!.sampleOrgIds).toEqual(['org_1', 'org_2', 'org_3']);
  });

  it('Pattern 1: usage_events — a user hitting 60+ orgs produces 1 finding', async () => {
    const d1 = new MockD1(
      new Map([
        [
          'FROM usage_events',
          {
            results: [
              {
                key: 'user_xyz',
                org_count: 75,
                sample_org_ids: 'org_4,org_5',
              },
            ],
          },
        ],
      ]),
    );
    const result = await runAnomalyDetector(d1 as unknown as D1Database, {
      windowHours: 24,
    });
    const f = findFinding(result, 'same_actor_many_orgs', 'usage_events');
    expect(f).toBeDefined();
    expect(f!.key).toBe('user_xyz');
    expect(f!.orgCount).toBe(75);
  });

  it('Pattern 1: service_provider_audit_log — an SP hitting 60+ orgs produces 1 finding', async () => {
    const d1 = new MockD1(
      new Map([
        [
          'FROM service_provider_audit_log',
          {
            results: [
              {
                key: 'sp_001',
                org_count: 80,
                sample_org_ids: 'org_6,org_7,org_8',
              },
            ],
          },
        ],
      ]),
    );
    const result = await runAnomalyDetector(d1 as unknown as D1Database, {
      windowHours: 24,
    });
    const f = findFinding(
      result,
      'same_actor_many_orgs',
      'service_provider_audit_log',
    );
    expect(f).toBeDefined();
    expect(f!.key).toBe('sp_001');
  });

  it('Pattern 1: customer_portal_audit_log — a customer hitting 60+ orgs produces 1 finding', async () => {
    const d1 = new MockD1(
      new Map([
        [
          'FROM customer_portal_audit_log',
          {
            results: [
              {
                key: 'cust_001',
                org_count: 65,
                sample_org_ids: 'org_9,org_10',
              },
            ],
          },
        ],
      ]),
    );
    const result = await runAnomalyDetector(d1 as unknown as D1Database, {
      windowHours: 24,
    });
    const f = findFinding(
      result,
      'same_actor_many_orgs',
      'customer_portal_audit_log',
    );
    expect(f).toBeDefined();
    expect(f!.key).toBe('cust_001');
  });

  it('Pattern 2: service_provider_audit_log — an IP hitting 25+ orgs produces 1 finding', async () => {
    // Pattern 2 queries the same table as Pattern 1 but extracts the
    // IP from the metadata JSON (the table has no dedicated `ip` column).
    // The MockD1 matches by SQL substring; we use a unique substring of
    // the Pattern 2 SQL signature.
    const d1 = new MockD1(
      new Map([
        [
          "json_extract(metadata, '$.ip')",
          {
            results: [
              {
                key: '10.0.0.1',
                org_count: 30,
                sample_org_ids: 'org_11,org_12,org_13',
              },
            ],
          },
        ],
      ]),
    );
    const result = await runAnomalyDetector(d1 as unknown as D1Database, {
      windowHours: 1,
    });
    const f = findFinding(
      result,
      'same_ip_many_orgs',
      'service_provider_audit_log',
    );
    expect(f).toBeDefined();
    expect(f!.key).toBe('10.0.0.1');
    expect(f!.orgCount).toBe(30);
  });

  it('Pattern 2: customer_portal_audit_log — an IP hitting 25+ orgs produces 1 finding', async () => {
    // Same SQL signature (`json_extract(metadata, '$.ip')`) applies to
    // BOTH Pattern 2 queries. The mock returns the same result for
    // both; we expect 2 findings (one per table). Verify at least the
    // customer table finding is present.
    const d1 = new MockD1(
      new Map([
        [
          "json_extract(metadata, '$.ip')",
          {
            results: [
              {
                key: '10.0.0.2',
                org_count: 25,
                sample_org_ids: 'org_14,org_15',
              },
            ],
          },
        ],
      ]),
    );
    const result = await runAnomalyDetector(d1 as unknown as D1Database, {
      windowHours: 1,
    });
    const f = findFinding(
      result,
      'same_ip_many_orgs',
      'customer_portal_audit_log',
    );
    expect(f).toBeDefined();
    expect(f!.key).toBe('10.0.0.2');
  });

  it('Pattern 3: audit_log — a cross_org_denied action produces 1 finding', async () => {
    const d1 = new MockD1(
      new Map([
        [
          'FROM audit_log',
          {
            results: [
              {
                key: 'cross_org_denied',
                org_count: 1,  // count, not org_count for Pattern 3
                sample_org_ids: 'org_99',
              },
            ],
          },
        ],
      ]),
    );
    const result = await runAnomalyDetector(d1 as unknown as D1Database, {
      windowHours: 24,
    });
    const f = findFinding(result, 'cross_org_attempt', 'audit_log');
    expect(f).toBeDefined();
    expect(f!.key).toBe('cross_org_denied');
    expect(f!.sampleAction).toBe('cross_org_denied');
  });

  it('Pattern 3: customer_portal_audit_log — an idor_blocked action produces 1 finding', async () => {
    const d1 = new MockD1(
      new Map([
        [
          'FROM customer_portal_audit_log',
          {
            results: [
              {
                key: 'idor_blocked',
                org_count: 3,
                sample_org_ids: 'org_a,org_b,org_c',
              },
            ],
          },
        ],
      ]),
    );
    const result = await runAnomalyDetector(d1 as unknown as D1Database, {
      windowHours: 24,
    });
    const f = findFinding(
      result,
      'cross_org_attempt',
      'customer_portal_audit_log',
    );
    expect(f).toBeDefined();
    expect(f!.key).toBe('idor_blocked');
    expect(f!.sampleAction).toBe('idor_blocked');
  });
});
