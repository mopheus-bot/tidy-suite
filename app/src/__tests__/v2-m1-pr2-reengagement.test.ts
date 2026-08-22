/**
 * Tests for the v2 M1 PR2 polish (2026-08-14) — Re-engagement workflow.
 *
 * Per V2-M1.md §3 + §10.0 (locked Q3.1 + Q3.1a + Q3.2 + Q3.4 + Q15):
 *
 *   PR2.0 — Rename "Lost bids" → "Re-engagement" everywhere
 *     - file: app-lost-bids.ts → app-reengagement.ts
 *     - URL: /app/prospects/lost → /app/prospects/reengagement
 *     - 301 redirects: /app/prospects/lost, /app/lost-bids, /app/pipeline/lost
 *       all → /app/prospects/reengagement
 *     - topbar subtab: href is /app/prospects/reengagement
 *     - h1: "Re-engagement"
 *     - page title: "Re-engagement · Tidy"
 *
 *   PR2.1 — Migration 0037
 *     - bids.lostReason TEXT (6-value enum at app layer)
 *     - idx_email_log_prospect_type composite index
 *
 *   PR2.2 — "Mark as lost" reason picker (Q3.2)
 *     - renderMarkAsLostDialog + markAsLostDialogScript in page.ts
 *     - 6 options: Price / Scope / Timing / Competitor / Cancelled / Other
 *     - "Other" reveals a textarea
 *     - "Skip" button (ghost, NULL)
 *     - PATCH /api/bids/:id/status accepts lostReason
 *     - 3 call sites use window.openMarkAsLostDialog()
 *
 *   PR2.3 — Stats banner + per-card enhancements
 *     - 3-cell .lost-bids-stats-grid (Lost this month / Re-engaged
 *       this month / Pipeline value lost)
 *     - 4th sub-line: "By reason: [Price]×N · [Scope]×N · …"
 *     - Per-card: 3-tier days badge (.status-days-7/30/90/none)
 *     - Per-card: reason chip (.status-reason-{price,scope,timing,competitor,cancelled,other})
 *     - Per-card: retry cadence hint (.lost-bid-retry-hint)
 *
 *   PR2.4 — Re-engage CTA per card
 *     - data-action="reengage-cta" links to
 *       /app/prospects/comms?prospect=:id&template=reengage-checkin
 *     - Capture-phase click handler stops parent <a> popup trigger
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const PAGE_TS = join(__dirname, '..', 'lib', 'page.ts');
const APP_REENGAGEMENT = join(__dirname, '..', 'routes', 'app-reengagement.ts');
const APP_BID_DETAIL = join(__dirname, '..', 'routes', 'app-bid-detail.ts');
const APP_BIDS_LIST = join(__dirname, '..', 'routes', 'app-bids.ts');
const APP_BIDS_PIPELINE = join(__dirname, '..', 'routes', 'app-bids-pipeline.ts');
const BIDS_API = join(__dirname, '..', 'routes', 'bids.ts');
const INDEX_TS = join(__dirname, '..', 'index.ts');
const SCHEMA_TS = join(__dirname, '..', 'db', 'schema.ts');
const MIGRATION_0037 = join(__dirname, '..', '..', 'migrations', '0037_bids_lost_reason.sql');

function readSrc(p: string): string {
  return readFileSync(p, 'utf8');
}

function existsSync(p: string): boolean {
  try {
    readFileSync(p);
    return true;
  } catch {
    return false;
  }
}

// =============================================================================
// PR2.0 — File + URL rename + 301 redirects
// =============================================================================

describe('PR2.0 — file + URL rename', () => {
  it('app-reengagement.ts exists', () => {
    expect(existsSync(APP_REENGAGEMENT)).toBe(true);
  });

  it('app-lost-bids.ts does NOT exist (renamed)', () => {
    const oldPath = join(__dirname, '..', 'routes', 'app-lost-bids.ts');
    expect(existsSync(oldPath)).toBe(false);
  });

  it('mounts /app/prospects/reengagement (not /app/prospects/lost)', () => {
    const idx = readSrc(INDEX_TS);
    expect(idx).toMatch(/app\.route\(['"]\/app\/prospects\/reengagement['"]/);
    expect(idx).not.toMatch(/app\.route\(['"]\/app\/prospects\/lost['"]/);
  });

  it('301 redirect: /app/prospects/lost → /app/prospects/reengagement', () => {
    const idx = readSrc(INDEX_TS);
    expect(idx).toMatch(/app\.get\(['"]\/app\/prospects\/lost['"][\s\S]{0,200}navRedirect[\s\S]{0,80}\/app\/prospects\/reengagement['"]/);
  });

  it('301 redirect: /app/lost-bids → /app/prospects/reengagement (A11Y-011, Pass 13, 2026-08-22)', () => {
    // A11Y-011 (Pass 13, v0.10.39): /app/lost-bids 301s to
    // /app/prospects/reengagement. The V3 IA never wired the 301,
    // so the URL fell through to Hono's notFound which returned
    // raw JSON with no <html lang> + no <main> + no <h1> (4 axe
    // rules per page). Pass 13 added the redirect; this test
    // pins its presence (a future agent that deletes it regresses
    // A11Y-011).
    const idx = readSrc(INDEX_TS);
    expect(idx).toMatch(
      /app\.get\(['"]\/app\/lost-bids['"][\s\S]{0,200}navRedirect[\s\S]{0,80}\/app\/prospects\/reengagement['"]/
    );
  });

  it('the V2 /app/pipeline/lost 301 is REMOVED (URL never live in prod)', () => {
    const idx = readSrc(INDEX_TS);
    // Same as above — V2 /app/pipeline/lost was never live in prod.
    expect(idx).not.toMatch(/app\.get\(['"]\/app\/pipeline\/lost['"]/);
  });

  it('topbar PROSPECTS_SUBTABS href is /app/prospects/reengagement', () => {
    const page = readSrc(PAGE_TS);
    // The Re-Engagement subtab has href /app/prospects/reengagement
    expect(page).toMatch(/\{ label: 'Re-Engagement',\s+href: '\/app\/prospects\/reengagement'/);
  });

  it('topbar PROSPECTS_SUBTABS description mentions re-engagement', () => {
    const page = readSrc(PAGE_TS);
    // The new description mentions "re-engagement queue" + "re-engage"
    expect(page).toMatch(/Closed-lost\.\s*The re-engagement queue/);
    expect(page).toMatch(/mark as lost/);
    expect(page).toMatch(/re-engage with one click/);
  });

  it('app-reengagement.ts renders h1 "Re-engagement"', () => {
    const r = readSrc(APP_REENGAGEMENT);
    expect(r).toMatch(/<h1>Re-engagement<\/h1>/);
  });

  it('app-reengagement.ts sets title "Re-engagement · Tidy"', () => {
    const r = readSrc(APP_REENGAGEMENT);
    expect(r).toMatch(/title: 'Re-engagement · Tidy'/);
  });

  it('app-reengagement.ts keeps the internal .lost-bid-card / .lost-bid-item / data-entity-card="lost-bid" classes (unchanged per locked Q3.1)', () => {
    const r = readSrc(APP_REENGAGEMENT);
    expect(r).toMatch(/data-entity-card="lost-bid"/);
    expect(r).toMatch(/class="bid-card lost-bid-card"/);
  });
});

// =============================================================================
// PR2.1 — Migration 0037 + schema
// =============================================================================

describe('PR2.1 — migration 0037 + bids.lostReason column', () => {
  it('migration file exists: 0037_bids_lost_reason.sql', () => {
    expect(existsSync(MIGRATION_0037)).toBe(true);
  });

  it('migration adds bids.lost_reason column', () => {
    const m = readSrc(MIGRATION_0037);
    expect(m).toMatch(/ALTER TABLE bids ADD COLUMN lost_reason TEXT/);
  });

  it('migration creates idx_email_log_prospect_type', () => {
    const m = readSrc(MIGRATION_0037);
    expect(m).toMatch(/CREATE INDEX (IF NOT EXISTS)?(IF NOT EXISTS)? idx_email_log_prospect_type/);
    expect(m).toMatch(/ON email_log \(org_id, prospect_id, type\)/);
  });

  it('schema has bids.lostReason with the 6-value enum', () => {
    const s = readSrc(SCHEMA_TS);
    expect(s).toMatch(/lostReason:\s*text\('lost_reason',\s*\{/);
    expect(s).toMatch(/enum:\s*\['price',\s*'scope',\s*'timing',\s*'competitor',\s*'cancelled',\s*'other'\]/);
  });
});

// =============================================================================
// PR2.2 — Mark as lost reason picker
// =============================================================================

describe('PR2.2 — Mark as lost reason picker', () => {
  it('page.ts exports renderMarkAsLostDialog', () => {
    const page = readSrc(PAGE_TS);
    expect(page).toMatch(/export function renderMarkAsLostDialog\(\): string/);
  });

  it('page.ts exports markAsLostDialogScript', () => {
    const page = readSrc(PAGE_TS);
    expect(page).toMatch(/export function markAsLostDialogScript\(\): string/);
  });

  it('renderShell includes the mark-as-lost dialog (signed-in only)', () => {
    const page = readSrc(PAGE_TS);
    expect(page).toMatch(/\$\{env === 'signed-in' \? renderMarkAsLostDialog\(\) : ''\}/);
    expect(page).toMatch(/\$\{env === 'signed-in' \? markAsLostDialogScript\(\) : ''\}/);
  });

  it('dialog has all 6 reason radio options', () => {
    const page = readSrc(PAGE_TS);
    expect(page).toMatch(/name="lostReason"\s+value="price"/);
    expect(page).toMatch(/name="lostReason"\s+value="scope"/);
    expect(page).toMatch(/name="lostReason"\s+value="timing"/);
    expect(page).toMatch(/name="lostReason"\s+value="competitor"/);
    expect(page).toMatch(/name="lostReason"\s+value="cancelled"/);
    expect(page).toMatch(/name="lostReason"\s+value="other"/);
  });

  it('dialog has a Skip button (ghost, sets NULL)', () => {
    const page = readSrc(PAGE_TS);
    expect(page).toMatch(/data-mark-lost-skip[^>]*>Skip</);
  });

  it('dialog exposes window.openMarkAsLostDialog(bidId, opts)', () => {
    const page = readSrc(PAGE_TS);
    expect(page).toMatch(/window\.openMarkAsLostDialog = function \(bidId, opts\)/);
  });

  it('PATCH /api/bids/:id/status accepts optional lostReason', () => {
    const api = readSrc(BIDS_API);
    // The validator accepts lostReason (string or null)
    expect(api).toMatch(/LOST_REASON_VALUES/);
    expect(api).toMatch(/'price',\s*'scope',\s*'timing',\s*'competitor',\s*'cancelled',\s*'other'/);
    // The DB update writes lostReason on the lost transition
    expect(api).toMatch(/if \(nextStatus === 'lost' && body\.lostReason !== undefined\)/);
  });

  it('all 3 call sites use window.openMarkAsLostDialog for the mark-lost action', () => {
    const detail = readSrc(APP_BID_DETAIL);
    const list = readSrc(APP_BIDS_LIST);
    const pipeline = readSrc(APP_BIDS_PIPELINE);
    // Each file calls openMarkAsLostDialog at least once
    expect((detail.match(/openMarkAsLostDialog/g) || []).length).toBeGreaterThanOrEqual(1);
    expect((list.match(/openMarkAsLostDialog/g) || []).length).toBeGreaterThanOrEqual(1);
    expect((pipeline.match(/openMarkAsLostDialog/g) || []).length).toBeGreaterThanOrEqual(1);
  });

  it('PATCH endpoint accepts optional lostReasonDetail for the "Other" free-text', () => {
    const api = readSrc(BIDS_API);
    // The validator accepts lostReasonDetail
    expect(api).toMatch(/lostReasonDetail\?: string \| null/);
    // The handler appends to bids.notes with the [Lost reason] prefix
    expect(api).toMatch(/\[Lost reason\] \$\{body\.lostReasonDetail\}/);
    // The note is appended (not overwritten) — preserves prior notes
    expect(api).toMatch(/prev\.notes \? `\$\{prev\.notes\}\\n\$\{noteLine\}` : noteLine/);
  });

  it('dialog sends lostReasonDetail in the PATCH body when "Other" has free-text', () => {
    const page = readSrc(PAGE_TS);
    // The dialog's submit() includes lostReasonDetail when reason='other' and freeText is present
    expect(page).toMatch(/reason === 'other' && freeText[\s\S]{0,200}body\.lostReasonDetail = freeText/);
    // The success toast no longer mentions "add to notes" — the server handles it now
    expect(page).not.toMatch(/Add the detail.*to the bid notes from the detail page/);
  });
});

// =============================================================================
// PR2.3 — Stats banner + per-card enhancements
// =============================================================================

describe('PR2.3 — stats banner + per-card enhancements', () => {
  it('re-engagement page queries the 3 stats-banner cells', () => {
    const r = readSrc(APP_REENGAGEMENT);
    // Lost this month
    expect(r).toMatch(/Lost this month/);
    // Re-engaged this month
    expect(r).toMatch(/Re-engaged this month/);
    // Pipeline value lost
    expect(r).toMatch(/Pipeline value lost/);
  });

  it('re-engagement page renders the .lost-bids-stats-grid class', () => {
    const r = readSrc(APP_REENGAGEMENT);
    expect(r).toMatch(/class="cream-card-sm lost-bids-stats-grid"/);
  });

  it('page.ts defines .lost-bids-stats-grid + 3 stat cells', () => {
    const page = readSrc(PAGE_TS);
    expect(page).toMatch(/\.lost-bids-stats-grid\s*\{[^}]*grid-template-columns:\s*repeat\(3,\s*1fr\)/);
    expect(page).toMatch(/\.lost-bids-stat-cell/);
    expect(page).toMatch(/\.lost-bids-stat-label/);
    expect(page).toMatch(/\.lost-bids-stat-value/);
    expect(page).toMatch(/\.lost-bids-stat-meta/);
  });

  it('re-engagement page renders the per-card days badge (3-tier)', () => {
    const r = readSrc(APP_REENGAGEMENT);
    // daysBadge() helper exists
    expect(r).toMatch(/function daysBadge\(daysWaiting/);
    // Returns one of the 3 .status-days-* pills
    expect(r).toMatch(/status-days-7/);
    expect(r).toMatch(/status-days-30/);
    expect(r).toMatch(/status-days-90/);
  });

  it('page.ts defines the 4 .status-days-* pill variants', () => {
    const page = readSrc(PAGE_TS);
    expect(page).toMatch(/\.status-days-7\s*\{/);
    expect(page).toMatch(/\.status-days-30\s*\{/);
    expect(page).toMatch(/\.status-days-90\s*\{/);
    expect(page).toMatch(/\.status-days-none\s*\{/);
  });

  it('re-engagement page renders the per-card reason chip', () => {
    const r = readSrc(APP_REENGAGEMENT);
    expect(r).toMatch(/function reasonChip\(reason/);
    expect(r).toMatch(/status-reason-\$\{escape\(reason\)\}/);
  });

  it('page.ts defines all 6 .status-reason-* pill variants', () => {
    const page = readSrc(PAGE_TS);
    expect(page).toMatch(/\.status-reason-price\s*\{/);
    expect(page).toMatch(/\.status-reason-scope\s*\{/);
    expect(page).toMatch(/\.status-reason-timing\s*\{/);
    expect(page).toMatch(/\.status-reason-competitor\s*\{/);
    expect(page).toMatch(/\.status-reason-cancelled\s*\{/);
    expect(page).toMatch(/\.status-reason-other\s*\{/);
  });

  it('re-engagement page renders the retry cadence hint', () => {
    const r = readSrc(APP_REENGAGEMENT);
    expect(r).toMatch(/function retryHint\(daysWaiting/);
    expect(r).toMatch(/class="lost-bid-retry-hint"/);
  });

  it('page.ts defines the .lost-bid-retry-hint class', () => {
    const page = readSrc(PAGE_TS);
    expect(page).toMatch(/\.lost-bid-retry-hint\s*\{/);
    expect(page).toMatch(/font-style: italic/);
  });
});

// =============================================================================
// PR2.4 — Re-engage CTA per card
// =============================================================================

describe('PR2.4 — Re-engage CTA per card', () => {
  it('re-engagement page renders the per-card Re-engage CTA', () => {
    const r = readSrc(APP_REENGAGEMENT);
    expect(r).toMatch(/data-action="reengage-cta"/);
    expect(r).toMatch(/class="btn btn-primary btn-sm lost-bid-reengage-cta"/);
  });

  it('CTA href points to /app/prospects/comms?prospect=:id&template=reengage-checkin', () => {
    const r = readSrc(APP_REENGAGEMENT);
    expect(r).toMatch(/href="\$\{escape\(reengageHref\)\}"/);
    // The reengageHref builder
    expect(r).toMatch(/reengageHref = b\.prospectId\s*\?\s*`\/app\/prospects\/comms\?prospect=\$\{encodeURIComponent\(b\.prospectId\)\}&template=reengage-checkin`/);
  });

  it('CTA href falls back to /app/customers/comms for customer-only bids', () => {
    const r = readSrc(APP_REENGAGEMENT);
    expect(r).toMatch(/\/app\/customers\/comms\?customer=/);
    expect(r).toMatch(/template=reengage-checkin/);
  });

  it('re-engagement page has a capture-phase click handler to stop parent <a> popup', () => {
    const r = readSrc(APP_REENGAGEMENT);
    expect(r).toMatch(/data-action="reengage-cta"[\s\S]{0,200}stopPropagation/);
  });

  it('page.ts defines .lost-bid-reengage-cta + .lost-bid-card-side', () => {
    const page = readSrc(PAGE_TS);
    expect(page).toMatch(/\.lost-bid-reengage-cta\s*\{/);
    expect(page).toMatch(/\.lost-bid-card-side\s*\{/);
  });
});
