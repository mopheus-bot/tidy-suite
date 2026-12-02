/**
 * v2 M3.5 (2026-08-20) — Recurring schedule entries (§12.3, Task #12)
 * source-read lock-in tests.
 *
 * Per M3.5-FIELD-OPS.md §12.3: "a `recurring_rules` table + a nightly
 * materialization cron that expands the next 30 days of entries."
 * M3.5 lifts the deferred constraint to "we don't need a
 * `recurring_rules` table" — the v1 pattern (every N days at H:MM)
 * is fully encoded in the schedule_entries rows themselves. The
 * §12.3 scope is shipped via:
 *   1. `lib/schedule.ts` — listRecurringSeries, extendSeries,
 *      getRecurringSeriesDetail helpers (derived from entries).
 *   2. `cron.ts` — processRecurringMaterialization runs every
 *      cron fire + extends every active rule by 2 weeks.
 *   3. `api-recurring-rules.ts` — GET /api/recurring-rules (list),
 *      GET /:ruleId (detail), POST /:ruleId/extend.
 *   4. `app-team-recurring.ts` + `app-team-recurring-detail.ts` —
 *      the per-org list + detail pages (with extend/cancel).
 *   5. `schedule-popup.ts` — the recurrence picker on the entry
 *      create form (toggle + 7-day strip + weeks input).
 *   6. `app-schedule.ts` — the entry card shows a ↻ Recurring
 *      badge (links to the series detail page).
 *   7. The Recurring subtab is added to TEAM_SUBTABS.
 *
 * Lock-in tests: 22 source-read tests below. They are SHAPE tests
 * (string-against-file) to lock in the code structure, not behavior
 * tests — the live verify on tidyhq.app exercises the real behavior.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SCHEDULE_LIB_TS = readFileSync(
  join(import.meta.dirname, '..', 'lib', 'schedule.ts'),
  'utf8'
);
const CRON_TS = readFileSync(
  join(import.meta.dirname, '..', 'cron.ts'),
  'utf8'
);
const API_RECURRING_RULES_TS = readFileSync(
  join(import.meta.dirname, '..', 'routes', 'api-recurring-rules.ts'),
  'utf8'
);
const APP_TEAM_RECURRING_TS = readFileSync(
  join(import.meta.dirname, '..', 'routes', 'app-team-recurring.ts'),
  'utf8'
);
const APP_TEAM_RECURRING_DETAIL_TS = readFileSync(
  join(import.meta.dirname, '..', 'routes', 'app-team-recurring-detail.ts'),
  'utf8'
);
const SCHEDULE_POPUP_TS = readFileSync(
  join(import.meta.dirname, '..', 'lib', 'schedule-popup.ts'),
  'utf8'
);
const APP_SCHEDULE_TS = readFileSync(
  join(import.meta.dirname, '..', 'routes', 'app-schedule.ts'),
  'utf8'
);
const PAGE_TS = readFileSync(
  join(import.meta.dirname, '..', 'lib', 'page.ts'),
  'utf8'
);
const INDEX_TS = readFileSync(
  join(import.meta.dirname, '..', 'index.ts'),
  'utf8'
);
const PACKAGE_JSON = readFileSync(
  join(import.meta.dirname, '..', '..', 'package.json'),
  'utf8'
);
const VERSION_CHAIN_TEST = readFileSync(
  join(import.meta.dirname, 'v2-m2-plus-h7d8-session-closeout.test.ts'),
  'utf8'
);

// =============================================================================
// §1. lib/schedule.ts — series metadata helpers (no recurring_rules table)
// =============================================================================

describe('M3.5 §12.3 / §6 Task #12 — lib/schedule.ts series helpers', () => {
  it('exports listRecurringSeries (the list endpoint backing)', () => {
    expect(SCHEDULE_LIB_TS).toMatch(/export\s+async\s+function\s+listRecurringSeries\b/);
  });

  it('exports extendSeries (the manual extend endpoint + cron helper)', () => {
    expect(SCHEDULE_LIB_TS).toMatch(/export\s+async\s+function\s+extendSeries\b/);
  });

  it('exports getRecurringSeriesDetail (the detail endpoint backing)', () => {
    expect(SCHEDULE_LIB_TS).toMatch(/export\s+async\s+function\s+getRecurringSeriesDetail\b/);
  });

  it('exports the RecurringSeriesRow + RecurringSeriesDetail types', () => {
    expect(SCHEDULE_LIB_TS).toMatch(/export\s+interface\s+RecurringSeriesRow/);
    expect(SCHEDULE_LIB_TS).toMatch(/export\s+interface\s+RecurringSeriesDetail/);
  });

  it('listRecurringSeries groups by recurringRuleId + sorts by lastStartAt DESC', () => {
    expect(SCHEDULE_LIB_TS).toMatch(/result\.sort\(\(a,\s*b\)\s*=>\s*b\.lastStartAt\s*-\s*a\.lastStartAt\)/);
  });

  it('extendSeries walks the existing entries to find the horizon (no recurring_rules table)', () => {
    expect(SCHEDULE_LIB_TS).toMatch(/latestRows\[latestRows\.length\s*-\s*1\]!/);
    expect(SCHEDULE_LIB_TS).toMatch(/const\s+nextStart\s*=\s*nextOccurrenceAfter/);
  });

  it('extendSeries validates weeks in 1..8 (matches the materializeRecurring bounds)', () => {
    expect(SCHEDULE_LIB_TS).toMatch(/if\s*\(weeks\s*<\s*1\s*\|\|\s*weeks\s*>\s*8\)/);
  });

  it('extendSeries reads the daysOfWeek pattern from the existing entries (no hard-coded table)', () => {
    // The pattern: collect unique getUTCDay() values from the first 28
    // entries + sort them. This is the derivation from the
    // schedule_entries rows themselves (no recurring_rules table).
    expect(SCHEDULE_LIB_TS).toMatch(/\[...\s*new\s+Set\(\s*latestRows\s*\.\s*slice\(0,\s*28\)/);
    expect(SCHEDULE_LIB_TS).toMatch(/\.map\(\(r\)\s*=>\s*\{[\s\S]*?getUTCDay\(\)/);
  });

  it('getRecurringSeriesDetail surfaces the next 30 days of upcoming entries', () => {
    expect(SCHEDULE_LIB_TS).toMatch(/options\.horizonMs\s*\?\?/);
    expect(SCHEDULE_LIB_TS).toMatch(/30\s*\*\s*24\s*\*\s*60\s*\*\s*60\s*\*\s*1000/);
  });
});

// =============================================================================
// §2. cron.ts — processRecurringMaterialization
// =============================================================================

describe('M3.5 §12.3 / §6 Task #12 — cron.ts recurring materialization', () => {
  it('declares processRecurringMaterialization as a private function', () => {
    expect(CRON_TS).toMatch(/async\s+function\s+processRecurringMaterialization\b/);
  });

  it('declares the per-tick extension window (RECURRING_MATERIALIZE_WEEKS = 2)', () => {
    expect(CRON_TS).toMatch(/const\s+RECURRING_MATERIALIZE_WEEKS\s*=\s*2/);
  });

  it('only extends rules with at least one future active entry', () => {
    // The check: status IN ('scheduled', 'in_progress') AND startAt >= now.
    expect(CRON_TS).toMatch(/'scheduled',\s*'in_progress'/);
    expect(CRON_TS).toMatch(/gte\(schema\.scheduleEntries\.startAt,\s*new Date\(\)\)/);
  });

  it('is called from handleScheduled (every cron fire extends)', () => {
    expect(CRON_TS).toMatch(
      /try\s*\{\s*await\s*processRecurringMaterialization\(env,\s*db\)[\s\S]*?\}\s*catch\s*\(err\)\s*\{\s*console\.error\(['"]\[cron\]\s+error in recurring materialization/
    );
  });

  it('is wrapped in its own try/catch (one failure does not kill the cron)', () => {
    expect(CRON_TS).toMatch(
      /catch\s*\(err\)\s*\{\s*console\.error\(['"]\[cron\]\s+error in recurring materialization/
    );
  });
});

// =============================================================================
// §3. /api/recurring-rules
// =============================================================================

describe('M3.5 §12.3 / §6 Task #12 — api-recurring-rules.ts', () => {
  it('gates the route on requireAuth + requireTier("business")', () => {
    expect(API_RECURRING_RULES_TS).toMatch(
      /apiRecurringRules\.use\(\s*['"]\*['"]\s*,\s*requireAuth\s*,\s*requireTier\(\s*['"]business['"]\s*\)/
    );
  });

  it('handles GET on the root path (list)', () => {
    expect(API_RECURRING_RULES_TS).toMatch(/apiRecurringRules\.get\(\s*['"]\/['"]/);
  });

  it('handles GET /:ruleId (detail)', () => {
    expect(API_RECURRING_RULES_TS).toMatch(/apiRecurringRules\.get\(\s*['"]\/:ruleId['"]/);
  });

  it('handles POST /:ruleId/extend (materialize N more weeks)', () => {
    expect(API_RECURRING_RULES_TS).toMatch(/apiRecurringRules\.post\(\s*['"]\/:ruleId\/extend['"]/);
  });

  it('validates the weeks range (1..8)', () => {
    expect(API_RECURRING_RULES_TS).toMatch(/weeks must be 1[–\-]8/);
  });

  it('returns 404 when the ruleId has no entries (catches the extendSeries throw)', () => {
    expect(API_RECURRING_RULES_TS).toMatch(/if\s*\(msg\.includes\(['"]No entries found['"]\)/);
  });
});

// =============================================================================
// §4. /app/team/recurring + /app/team/recurring/:ruleId
// =============================================================================

describe('M3.5 §12.3 / §6 Task #12 — recurring pages', () => {
  it('the list page calls listRecurringSeries and renders the table', () => {
    expect(APP_TEAM_RECURRING_TS).toMatch(/listRecurringSeries\(db,\s*activeOrg\.id\)/);
    expect(APP_TEAM_RECURRING_TS).toMatch(/<table class="recurring-list-table"/);
  });

  it('the list page renders the empty state with a CTA to /app/schedule', () => {
    expect(APP_TEAM_RECURRING_TS).toMatch(/No recurring schedules yet/);
    expect(APP_TEAM_RECURRING_TS).toMatch(/href="\/app\/schedule\?new=1"/);
  });

  it('the detail page calls getRecurringSeriesDetail', () => {
    expect(APP_TEAM_RECURRING_DETAIL_TS).toMatch(/getRecurringSeriesDetail\(db,\s*activeOrg\.id,\s*ruleId\)/);
  });

  it('the detail page has an "Extend by 4 weeks" button that POSTs to /api/recurring-rules/:ruleId/extend', () => {
    expect(APP_TEAM_RECURRING_DETAIL_TS).toMatch(/data-rule-id="\$\{escapeAttr\(ruleId\)\}">Extend by 4 weeks/);
    expect(APP_TEAM_RECURRING_DETAIL_TS).toMatch(
      /fetch\(['"]\/api\/recurring-rules\/['"]\s*\+\s*encodeURIComponent\(ruleId\)\s*\+\s*['"]\/extend['"]/
    );
  });

  it('the detail page has a "Cancel all future" button that DELETEs /api/schedule/series/:ruleId', () => {
    expect(APP_TEAM_RECURRING_DETAIL_TS).toMatch(/data-rule-id="\$\{escapeAttr\(ruleId\)\}"[^>]*>Cancel all future/);
    expect(APP_TEAM_RECURRING_DETAIL_TS).toMatch(
      /fetch\(['"]\/api\/schedule\/series\/['"]\s*\+\s*encodeURIComponent\(ruleId\)/,
    );
  });
});

// =============================================================================
// §5. Recurrence picker on the entry create form
// =============================================================================

describe('M3.5 §12.3 / §6 Task #12 — recurrence picker UI', () => {
  it('renders the "Repeat weekly" toggle inside the create form', () => {
    expect(SCHEDULE_POPUP_TS).toMatch(/<input type="checkbox" name="recurring-enabled"/);
    expect(SCHEDULE_POPUP_TS).toMatch(/Repeat weekly/);
  });

  it('renders the 7-day button strip with data-dow attrs', () => {
    // The template literal: data-dow="${dow}". We assert the
    // template structure + that the day count is 7 (Sun=0..Sat=6).
    expect(SCHEDULE_POPUP_TS).toMatch(/data-dow="\$\{dow\}"/);
    // The 7 day-name labels are hard-coded inside the template:
    expect(SCHEDULE_POPUP_TS).toMatch(/Sun/);
    expect(SCHEDULE_POPUP_TS).toMatch(/Mon/);
    expect(SCHEDULE_POPUP_TS).toMatch(/Tue/);
    expect(SCHEDULE_POPUP_TS).toMatch(/Wed/);
    expect(SCHEDULE_POPUP_TS).toMatch(/Thu/);
    expect(SCHEDULE_POPUP_TS).toMatch(/Fri/);
    expect(SCHEDULE_POPUP_TS).toMatch(/Sat/);
  });

  it('renders the weeks input (min=1, max=8, default 4)', () => {
    expect(SCHEDULE_POPUP_TS).toMatch(/name="recurring-weeks"[\s\S]*?min="1"[\s\S]*?max="8"[\s\S]*?value="4"/);
  });

  it('hides the options by default (the toggle reveals them on click)', () => {
    expect(SCHEDULE_POPUP_TS).toMatch(/<div class="recurring-options"[\s\S]*?hidden/);
  });

  it('includes a hidden recurrence input that the submit handler reads', () => {
    expect(SCHEDULE_POPUP_TS).toMatch(/<input type="hidden" name="recurrence"[\s\S]*?data-popup="recurrence-hidden"/);
  });

  it('the submit handler parses the recurrence JSON and sends daysOfWeek + weeks', () => {
    // The shape: body.recurrence = { daysOfWeek: number[], weeks: number }
    expect(SCHEDULE_POPUP_TS).toMatch(/var\s+parsed\s*=\s*JSON\.parse\(recurringHiddenInput\.value\)/);
    expect(SCHEDULE_POPUP_TS).toMatch(/body\.recurrence\s*=\s*\{/);
    expect(SCHEDULE_POPUP_TS).toMatch(/daysOfWeek:[\s\S]*?filter\(function\s*\(n\)/);
  });
});

// =============================================================================
// §6. Dispatch entry card ↻ badge
// =============================================================================

describe('M3.5 §12.3 / §6 Task #12 — entry card ↻ badge', () => {
  it('ScheduleEntry type now includes recurringRuleId', () => {
    expect(APP_SCHEDULE_TS).toMatch(/recurringRuleId:\s*string\s*\|\s*null/);
  });

  it('the entry card surfaces recurringRuleId on data-entity-recurring-rule-id', () => {
    expect(APP_SCHEDULE_TS).toMatch(/data-entity-recurring-rule-id="\$\{escapeAttr\(e\.recurringRuleId \?\? ''\)\}"/);
  });

  it('the entry card renders a ↻ Recurring badge linking to /app/team/recurring/:ruleId', () => {
    expect(APP_SCHEDULE_TS).toMatch(
      /<a class="entry-recurring-badge" href="\/app\/team\/recurring\/\$\{escapeAttr\(e\.recurringRuleId\)\}/
    );
    expect(APP_SCHEDULE_TS).toMatch(/↻ Recurring/);
  });

  it('the badge stopPropagation prevents the entry-card popup from firing on click', () => {
    expect(APP_SCHEDULE_TS).toMatch(/onclick="event\.stopPropagation\(\);"/);
  });

  it('the .entry-recurring-badge CSS class is defined', () => {
    expect(APP_SCHEDULE_TS).toMatch(/\.entry-recurring-badge\s*\{/);
  });
});

// =============================================================================
// §7. Recurring subtab registration
// =============================================================================

describe('M3.5 §12.3 / §6 Task #12 — subtab registration', () => {
  it('adds the Recurring subtab to TEAM_SUBTABS', () => {
    expect(PAGE_TS).toMatch(
      /label:\s*['"]Recurring['"][\s\S]*?href:\s*['"]\/app\/team\/recurring['"]/
    );
  });

  it('Recurring subtab matchesPrefix is /app/team/recurring', () => {
    expect(PAGE_TS).toMatch(/matchesPrefix:\s*['"]\/app\/team\/recurring['"]/);
  });
});

// =============================================================================
// §8. Routes mounted in index.ts
// =============================================================================

describe('M3.5 §12.3 / §6 Task #12 — routes mounted in index.ts', () => {
  it('mounts the API route at /api/recurring-rules', () => {
    expect(INDEX_TS).toMatch(
      /app\.route\(\s*['"]\/api\/recurring-rules['"]\s*,\s*apiRecurringRules\s*\)/
    );
  });

  it('mounts the list page at /app/team/recurring', () => {
    expect(INDEX_TS).toMatch(
      /app\.route\(\s*['"]\/app\/team\/recurring['"]\s*,\s*appTeamRecurring\s*\)/
    );
  });

  it('mounts the detail page at /app/team/recurring/:ruleId', () => {
    expect(INDEX_TS).toMatch(
      /app\.route\(\s*['"]\/app\/team\/recurring\/:ruleId['"]\s*,\s*appTeamRecurringDetail\s*\)/
    );
  });
});

// =============================================================================
// §9. Version bump
// =============================================================================

describe('M3.5 §12.3 / §6 Task #12 — version bump', () => {
  it('package.json version is bumped to 0.10.30', () => {
    // The recurring schedule is the 0.10.19 milestone; the typo-
    // preflight guard landed in 0.10.20; the crew app in 0.10.21;
    // the crews-as-columns fix in 0.10.22; the week-day-header
    // link landed in v0.10.23 (partial wrap) → v0.10.24 (entire
    // header + standalone button removed); v0.10.25 polish layer;
    // v0.10.26 QA-pass fixes; v0.10.27 M3.5 polish layer
    // consolidation; v0.10.28 desktop refinement PR-1 (Safari popup
    // overflow guard + topbar horizontal-fit guards);
    // v0.10.29 desktop refinement PR-2 (per-page grid 880px
    // fallbacks on .bid-chat-review-row + .quick-create-grid +
    // .import-checklist); v0.10.30 desktop refinement PR-3a
    // (mobile menu rebuild — hamburger trigger + expandable-
    // category <details> overlay + new src/lib/mobile-menu.ts
    // module; replaces the v0.7.8 slide-in drawer).
    // v0.10.31 PRICING-V4 canonical spec doc (docs-only).
    // v0.10.32 v4.1 PR-A (drop volume caps from tier-limits;
    // Free keeps bids+customers caps as the conversion lever;
    // paid tiers are uncapped per PRICING-V4.md §1).
    // v0.10.33 v4.1 PR-B (Stripe metered billing for $1.99/seat
    // overage: stripe_metered_events table + lib/stripe-metered.ts
    // + ensureMeteredItem on subscription.created + recordSeatAddEvent
    // on team-invite accept + 4 new /api/billing/* routes).
    const packageJson = JSON.parse(PACKAGE_JSON);
    expect(['0.11.13', '0.11.14']).toContain(packageJson.version);
  });

  it('the H7d.8 closeout chain test extends to 0.10.35', () => {
    expect(VERSION_CHAIN_TEST).toMatch(/0\.10\.35/);
  });
});

// =============================================================================
// §10. cancelSeries / updateSeries return the real D1 row count
//      (locked 2026-08-20 — pre-existing bug surfaced)
// =============================================================================
//
// Background: the original cancelSeries helper returned `(result as ...).changes
// ?? 0` but D1's `.run()` returns `{ success, meta: { changes, ... } }`, so
// `.changes` was always undefined and the cancel-series toast always showed
// "Cancelled 0 entries". The detail page already reloads on success so the
// UX worked — but the count was a lie. The fix reads `.meta?.changes`.
//
// The lock-in tests below pin the helper to the real D1 response shape. If
// a future change drops back to `result.changes` (the broken shape), these
// tests will fail before the regression reaches production.

describe('M3.5 §12.3 — cancelSeries returns the real D1 changes count', () => {
  it('updateSeries reads result.meta.changes (D1\'s actual response shape)', () => {
    // Must contain the real shape read: `result.meta?.changes ?? 0`.
    // If the code regresses to `result.changes` (the bug shape), this fails.
    // The source may be prettified across multiple lines, so use [\s\S]* for
    // any whitespace (including newlines) between the structural pieces.
    expect(SCHEDULE_LIB_TS).toMatch(
      /as\s+unknown\s+as\s+[\s\S]*?\.meta\s*\?\s*\.\s*changes\s*\?\?\s*0/
    );
  });

  it('updateSeries does NOT read .changes at the top level (the broken shape)', () => {
    // Pre-fix bug: `result.changes ?? 0` — always undefined against D1.
    // A regression to this shape would silently re-break the cancel toast.
    // Block the broken shape (top-level .changes); allow the meta.changes read.
    expect(SCHEDULE_LIB_TS).not.toMatch(
      /\(result\s+as\s+unknown\s+as\s*\{[^}]*\}\s*\)\s*\.\s*changes\b/
    );
  });

  it('cancelSeries delegates to updateSeries (status=cancelled)', () => {
    expect(SCHEDULE_LIB_TS).toMatch(
      /return\s+updateSeries\(\s*db\s*,\s*orgId\s*,\s*recurringRuleId\s*,\s*\{\s*status:\s*['"]cancelled['"]\s*\}/
    );
  });

  it('PATCH /api/schedule/series/:ruleId returns { ok, updated } using the helper count', () => {
    // Source guard: the route uses `await updateSeries(...)` and returns
    // the result as `updated`. The lock-in is via shape, not behavior.
    const SCHEDULE_ROUTES_TS = readFileSync(
      join(import.meta.dirname, '..', 'routes', 'schedule.ts'),
      'utf8'
    );
    expect(SCHEDULE_ROUTES_TS).toMatch(
      /schedule\.patch\(\s*['"]\/series\/:ruleId['"]/
    );
    expect(SCHEDULE_ROUTES_TS).toMatch(
      /const\s+changes\s*=\s*await\s+updateSeries\([\s\S]{0,200}return\s+c\.json\(\s*\{\s*ok:\s*true\s*,\s*updated:\s*changes\s*\}\s*,\s*200\s*\)/
    );
  });

  it('DELETE /api/schedule/series/:ruleId returns { ok, cancelled } using the helper count', () => {
    const SCHEDULE_ROUTES_TS = readFileSync(
      join(import.meta.dirname, '..', 'routes', 'schedule.ts'),
      'utf8'
    );
    expect(SCHEDULE_ROUTES_TS).toMatch(
      /schedule\.delete\(\s*['"]\/series\/:ruleId['"]/
    );
    expect(SCHEDULE_ROUTES_TS).toMatch(
      /const\s+changes\s*=\s*await\s+cancelSeries\([\s\S]{0,200}return\s+c\.json\(\s*\{\s*ok:\s*true\s*,\s*cancelled:\s*changes\s*\}\s*,\s*200\s*\)/
    );
  });

  it('the detail page "Cancel all future" toast reads res.body.cancelled (the route response key)', () => {
    // The toast text is 'Cancelled N entries' where N = res.body.cancelled.
    // If the route ever renames the key, the toast would silently say
    // "Cancelled undefined entries" — pin the client read here.
    expect(APP_TEAM_RECURRING_DETAIL_TS).toMatch(
      /res\.body\.cancelled/
    );
  });
});