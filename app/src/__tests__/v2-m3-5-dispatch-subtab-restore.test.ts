/**
 * v2 M3.5 (2026-08-20) — Team > Dispatch subtab + active-subtab
 * matching on /app/schedule?view=day.
 *
 * Per archive/IA-V3.md §3.2 + §9.5 PR-C, the V3 schedule surfaces split into
 * two pages:
 *   - /app/customers/schedule (when visits happen, day-grouped)
 *   - /app/team/dispatch (which crew is assigned, crew-grouped)
 *
 * M3.5 PR 3 (2026-08-19) fused these into ONE page at /app/schedule
 * with ?view=week|day, but the Team > Dispatch subtab was
 * inadvertently removed from the topnav — the dispatch surface
 * was reachable only via manual URL tweak. The 2026-08-20 fix
 * restored the subtab (with ?view=day as the canonical href) and
 * wired the active-subtab matching so the right tab lights on each
 * view.
 *
 * These source-read tests lock the fix in.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const PAGE_TS = readFileSync(resolve(__dirname, '../lib/page.ts'), 'utf-8');
const APP_SCHEDULE_TS = readFileSync(resolve(__dirname, '../routes/app-schedule.ts'), 'utf-8');

describe('M3.5 §1.6 (rebuilt 2026-08-20) — Team > Dispatch subtab restoration', () => {
  it('TEAM_SUBTABS in lib/page.ts includes a Dispatch subtab (the IA-V3 §9.5 PR-C subtab that PR 3 removed)', () => {
    // The Team popup subtab list must contain 'Dispatch' — this is
    // the surface that was removed in M3.5 PR 3 and restored in the
    // 2026-08-20 fix. The href is /app/schedule?view=day (the day
    // view, not the week — the subtab always lands on the dispatch
    // surface when clicked).
    const teamSection = PAGE_TS.match(
      /export const TEAM_SUBTABS:[\s\S]*?\];/
    );
    expect(teamSection, 'TEAM_SUBTABS array not found').not.toBeNull();
    expect(teamSection![0]).toMatch(/label:\s*'Dispatch'/);
    expect(teamSection![0]).toMatch(/href:\s*'\/app\/schedule\?view=day'/);
  });

  it('CUSTOMERS_SUBTABS Schedule subtab keeps the week-view default (no ?view= query param)', () => {
    // The Customers > Schedule subtab is the customer-week view. The
    // 2026-08-20 fix changes its description to mention the week
    // view + drag-and-drop across day-columns, but the href stays
    // /app/schedule (no ?view= — the default is ?view=week).
    const customersSection = PAGE_TS.match(
      /export const CUSTOMERS_SUBTABS:[\s\S]*?\];/
    );
    expect(customersSection, 'CUSTOMERS_SUBTABS array not found').not.toBeNull();
    // Find the Schedule entry (it's the customer-week one).
    const scheduleMatch = customersSection![0].match(
      /label:\s*'Schedule'[\s\S]*?description:\s*'([^']+)'/
    );
    expect(scheduleMatch, 'Schedule subtab not found in CUSTOMERS_SUBTABS').not.toBeNull();
    expect(scheduleMatch![1]).toMatch(/weekly|customer/i);
  });

  it('both schedule subtabs share matchesPrefix: \'/app/schedule\' (the path tiebreaker needs ?view=day to disambiguate)', () => {
    // The two subtabs (Customers > Schedule + Team > Dispatch)
    // both match /app/schedule by path. The 2026-08-20 fix adds
    // a ?view=day tiebreaker: when ?view=day is present in the URL,
    // Team > Dispatch wins; otherwise Customers > Schedule wins.
    const customersSchedule = PAGE_TS.match(
      /export const CUSTOMERS_SUBTABS:[\s\S]*?label:\s*'Schedule'[\s\S]*?\}/
    );
    const teamDispatch = PAGE_TS.match(
      /export const TEAM_SUBTABS:[\s\S]*?label:\s*'Dispatch'[\s\S]*?\}/
    );
    expect(customersSchedule, 'Customers Schedule subtab not found').not.toBeNull();
    expect(teamDispatch, 'Team Dispatch subtab not found').not.toBeNull();
    expect(customersSchedule![0]).toMatch(/matchesPrefix:\s*'\/app\/schedule'/);
    expect(teamDispatch![0]).toMatch(/matchesPrefix:\s*'\/app\/schedule'/);
  });
});

describe('M3.5 §1.6 (rebuilt 2026-08-20) — active-subtab matching on /app/schedule?view=day', () => {
  it('renderTopbarV3 in lib/page.ts accepts a currentQuery parameter (the ?view= tiebreaker source)', () => {
    // The 2026-08-20 fix adds a currentQuery param to renderTopbarV3
    // so the active-subtab matching can read ?view= to pick the
    // right subtab when both share the same prefix.
    const topbarSig = PAGE_TS.match(
      /export function renderTopbarV3\(opts:\s*\{[\s\S]*?\}\):\s*string/
    );
    expect(topbarSig, 'renderTopbarV3 signature not found').not.toBeNull();
    expect(topbarSig![0]).toMatch(/currentQuery\?:\s*string/);
  });

  it('renderTopbarV3 parses the ?view= param via URLSearchParams on the currentQuery', () => {
    // The matching loop reads `viewIsDay` from URLSearchParams on
    // the currentQuery. The boost logic on the matching score
    // uses viewIsDay to pick the Team > Dispatch subtab on
    // /app/schedule?view=day.
    expect(PAGE_TS).toMatch(/URLSearchParams\(currentQuery\)/);
    expect(PAGE_TS).toMatch(/queryParams\.get\('view'\)\s*===\s*'day'/);
  });

  it('renderTopbarV3 boosts the Team > Dispatch subtab score by 100 when ?view=day is present', () => {
    // The active-subtab matching logic in renderTopbarV3
    // preferentially selects the Team > Dispatch subtab over the
    // Customers > Schedule subtab when both match /app/schedule
    // AND ?view=day is set. The boost is +100 to the score.
    const matchingBlock = PAGE_TS.match(
      /viewIsDay[\s\S]*?if \(score > bestLen\)/
    );
    expect(matchingBlock, 'matching block not found').not.toBeNull();
    expect(matchingBlock![0]).toMatch(/score\s*\+=\s*100/);
    expect(matchingBlock![0]).toMatch(
      /st\.href\s*===\s*'\/app\/schedule\?view=day'/
    );
  });

  it('renderShell in lib/page.ts accepts + forwards a currentQuery parameter to renderTopbarV3', () => {
    // The 2026-08-20 fix: renderShell accepts a currentQuery param
    // and passes it through to renderTopbarV3 so the active-subtab
    // matching can read ?view=. Shell callers that don't pass a
    // currentQuery fall back to '' (longest-prefix only — which
    // is exactly Customers > Schedule for any /app/schedule path).
    const shellSig = PAGE_TS.match(
      /export function renderShell\(opts:\s*\{[\s\S]*?\}\):\s*string/
    );
    expect(shellSig, 'renderShell signature not found').not.toBeNull();
    expect(shellSig![0]).toMatch(/currentQuery\?:\s*string/);
    // The forwarder call:
    expect(PAGE_TS).toMatch(
      /renderTopbarV3\(\{[\s\S]*?currentQuery,/
    );
  });

  it('the GET /app/schedule handler in app-schedule.ts extracts ?view=day from c.req.url and passes it as currentQuery to renderSchedulePage', () => {
    // The GET handler builds the currentQuery from c.req.url by
    // stripping the path portion, then passes it through
    // renderSchedulePage → renderWeekView/renderDayView → renderShell
    // → renderTopbarV3. The tiebreaker picks Team > Dispatch when
    // ?view=day is present.
    const handlerEnd = APP_SCHEDULE_TS.match(
      /return c\.html\(\s*renderSchedulePage\(\{[\s\S]*?\}\);/
    );
    expect(handlerEnd, 'GET handler return not found').not.toBeNull();
    expect(handlerEnd![0]).toMatch(/currentQuery:/);
    expect(handlerEnd![0]).toMatch(/c\.req\.url/);
  });

  it('the renderSchedulePage signature in app-schedule.ts accepts + forwards currentQuery through to renderWeekView + renderDayView', () => {
    // All three functions (renderSchedulePage, renderWeekView,
    // renderDayView) have currentQuery in their opts + destructure
    // it. The renderWeekView + renderDayView pass it to renderShell.
    // We check each function declaration line for the currentQuery
    // field (the opts types span many lines, so we use line-scoped
    // regex on the parameter name pattern).
    for (const fn of ['renderSchedulePage', 'renderWeekView', 'renderDayView']) {
      // Each function has a `currentQuery?: string;` line in its
      // opts type. The pattern looks for the line as a substring.
      const re = new RegExp(`function ${fn}[\\s\\S]{0,3000}currentQuery\\?:\\s*string`, 'm');
      const m = APP_SCHEDULE_TS.match(re);
      expect(m, `currentQuery not found in ${fn}`).not.toBeNull();
    }
  });
});
