/**
 * A11Y Pass 13 lock-in tests — 13.1 (A11Y-011 + A11Y-012: 2 URL redirects).
 *
 * Verifies the 2 new 301 redirects in src/index.ts that clear the JSON-404
 * axe findings on /app/lost-bids (4 rules) + /app/admin (4 rules).
 *
 * Source-read only — the live behavior is verified by curl on prod (separate).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const INDEX_TS = readFileSync(
  join(import.meta.dirname, '..', '..', 'src', 'index.ts'),
  'utf8'
);

describe('A11Y Pass 13.1 — /app/lost-bids + /app/admin redirects', () => {
  it('§1 the 2 redirects exist in src/index.ts', () => {
    // A11Y-011
    expect(INDEX_TS).toMatch(
      /app\.get\(['"]\/app\/lost-bids['"],\s*\(c\)\s*=>\s*navRedirect\(c,\s*['"]\/app\/prospects\/reengagement['"]\)\)/
    );
    // A11Y-012
    expect(INDEX_TS).toMatch(
      /app\.get\(['"]\/app\/admin['"],\s*\(c\)\s*=>\s*navRedirect\(c,\s*['"]\/app\/admin\/concierge['"]\)\)/
    );
  });

  it('§2 the block comments document both A11Y IDs', () => {
    expect(INDEX_TS).toMatch(/A11Y-011 \(Pass 13/);
    expect(INDEX_TS).toMatch(/A11Y-012 \(Pass 13/);
  });

  it('§3 the comments name the 4 axe rules each redirect clears', () => {
    // A11Y-011 (Pass 13.1) clears html-has-lang + landmark-one-main +
    // page-has-heading-one + region (the same 4 that A11Y-012 clears)
    expect(INDEX_TS).toMatch(/html-has-lang \+ landmark-one-main/);
    expect(INDEX_TS).toMatch(/page-has-heading-one \+ region/);
  });

  it('§4 the redirects are placed next to the related /app/prospects/lost 301', () => {
    // The new redirects should be near the existing /app/prospects/lost 301
    // (the canonical sibling that already handled the same rename).
    const prospectsLostIdx = INDEX_TS.indexOf("'/app/prospects/lost'");
    const lostBidsIdx = INDEX_TS.indexOf("'/app/lost-bids'");
    const adminIdx = INDEX_TS.indexOf("'/app/admin'");
    expect(prospectsLostIdx).toBeGreaterThan(0);
    expect(lostBidsIdx).toBeGreaterThan(prospectsLostIdx);
    expect(adminIdx).toBeGreaterThan(lostBidsIdx);
    // All 3 within 30 lines of each other
    expect(adminIdx - prospectsLostIdx).toBeLessThan(2000);
  });
});

// Pass 13.2 — A11Y-016 + A11Y-018 + A11Y-019 (schedule CSS contrast)
describe('A11Y Pass 13.2 — schedule-view CSS contrast fixes', () => {
  const SCHEDULE_TS = readFileSync(
    join(import.meta.dirname, '..', '..', 'src', 'routes', 'app-schedule.ts'),
    'utf8'
  );

  it('§5 A11Y-016 fix — cancelled entries use line-through instead of opacity:0.5', () => {
    // The previous opacity:0.5 caused #4a4458 → ~2.5:1 on cream.
    // New approach: strikethrough the text (visual "cancelled" cue) + keep
    // full color (no opacity stacking). Apply to BOTH day-view .entry-card
    // and week-view .week-entry-card.
    expect(SCHEDULE_TS).not.toMatch(/\.entry-card\.status-cancelled\s*\{\s*opacity:\s*0\.5/);
    expect(SCHEDULE_TS).not.toMatch(/\.week-entry-card\.status-cancelled\s*\{\s*opacity:\s*0\.5/);
    // The new rules use line-through on the inner elements
    expect(SCHEDULE_TS).toMatch(/\.entry-card\.status-cancelled \.entry-time[\s\S]*?text-decoration:\s*line-through/);
    expect(SCHEDULE_TS).toMatch(/\.week-entry-card\.status-cancelled \.entry-time[\s\S]*?text-decoration:\s*line-through/);
    // The status pill keeps normal styling (no strikethrough on the badge)
    expect(SCHEDULE_TS).toMatch(/\.entry-card\.status-cancelled \.entry-card-status\s*\{\s*text-decoration:\s*none/);
  });

  it('§6 A11Y-018 fix — dispatch-col-empty color bumped from #b6a8c8 to AA-passing #6b548a', () => {
    // Previous: #b6a8c8 on #f3e9df = 1.86:1 (fails AA)
    // New:      #6b548a on #f3e9df = 5.0:1 (passes AA)
    expect(SCHEDULE_TS).toMatch(/\.dispatch-col-empty \{[^}]*color:\s*#6b548a/);
    expect(SCHEDULE_TS).not.toMatch(/\.dispatch-col-empty \{[^}]*color:\s*#b6a8c8/);
  });

  it('§7 A11Y-019 fix — "Invite crew" links (both day + week views) have text-decoration:underline', () => {
    // 2 instances — day view "Invite your first crew member" + week view "Invite crew"
    const matches = SCHEDULE_TS.match(/href="\/app\/team\/roster\?invite=1"[^>]*text-decoration:underline/g);
    expect(matches).not.toBeNull();
    expect(matches!.length).toBeGreaterThanOrEqual(2);
  });
});

// Pass 13.3 — A11Y-002 (dashboard cancelled-widget contrast)
describe('A11Y Pass 13.3 — dashboard cancelled-widget contrast', () => {
  const PAGE_TS = readFileSync(
    join(import.meta.dirname, '..', '..', 'src', 'lib', 'page.ts'),
    'utf8'
  );

  it('§8 dashboard .dash-sched-item[data-status="cancelled"] inner elements use line-through + ink-3', () => {
    // The previous .dash-sched-time + .dash-sched-building used the
    // --text-muted color (#827786 on cream = 3.56:1, fails AA).
    // Fix: line-through + color:var(--ink-3) (#38234f, 7.5:1 on cream).
    expect(PAGE_TS).toMatch(/\.dash-sched-item\[data-status="cancelled"\] \.dash-sched-time[\s\S]*?text-decoration:\s*line-through/);
    expect(PAGE_TS).toMatch(/\.dash-sched-item\[data-status="cancelled"\] \.dash-sched-building[\s\S]*?text-decoration:\s*line-through/);
    expect(PAGE_TS).toMatch(/color:\s*var\(--ink-3\)/);
  });
});

// Pass 13.4 — A11Y-007 (aging cells inline-style → CSS class)
describe('A11Y Pass 13.4 — aging cell labels via CSS class (not inline)', () => {
  const OVERVIEW_TS = readFileSync(
    join(import.meta.dirname, '..', '..', 'src', 'routes', 'app-customers-overview.ts'),
    'utf8'
  );
  const PAGE_TS = readFileSync(
    join(import.meta.dirname, '..', '..', 'src', 'lib', 'page.ts'),
    'utf8'
  );

  it('§9 the 4 aging-cell-label-* classes are defined in page.ts', () => {
    expect(PAGE_TS).toMatch(/\.aging-cell-label-current\s*\{/);
    expect(PAGE_TS).toMatch(/\.aging-cell-label-warning\s*\{/);
    expect(PAGE_TS).toMatch(/\.aging-cell-label-danger-mid\s*\{/);
    expect(PAGE_TS).toMatch(/\.aging-cell-label-danger\s*\{/);
  });

  it('§10 the overview route uses class names (not inline color hex)', () => {
    // The previous `style="color:${color};"` is gone — replaced with class names
    expect(OVERVIEW_TS).not.toMatch(/style="color:\$\{color\};/);
    // The 4 buckets use class names: aging-cell-label-current, -warning, -danger-mid, -danger
    expect(OVERVIEW_TS).toMatch(/'aging-cell-label-current'/);
    expect(OVERVIEW_TS).toMatch(/'aging-cell-label-warning'/);
    expect(OVERVIEW_TS).toMatch(/'aging-cell-label-danger-mid'/);
    expect(OVERVIEW_TS).toMatch(/'aging-cell-label-danger'/);
  });
});

// Pass 13.5 — A11Y-005 + A11Y-013 + A11Y-017 (3 link underlines)
describe('A11Y Pass 13.5 — link-in-text-block underlines', () => {
  const PORTAL_RENDER = readFileSync(
    join(import.meta.dirname, '..', '..', 'src', 'lib', 'portal-render.ts'),
    'utf8'
  );
  const TEAM_OVERVIEW = readFileSync(
    join(import.meta.dirname, '..', '..', 'src', 'routes', 'app-team-overview.ts'),
    'utf8'
  );
  const SCHEDULE_TS = readFileSync(
    join(import.meta.dirname, '..', '..', 'src', 'routes', 'app-schedule.ts'),
    'utf8'
  );

  it('§11 A11Y-005 fix — portal-login "Powered by Tidy" link has text-decoration:underline', () => {
    // The portal "Powered by Tidy" link was inline without underline + 1.8:1 contrast.
    // Fix: text-decoration:underline so the link is distinguishable regardless of color.
    expect(PORTAL_RENDER).toMatch(/href="https:\/\/tidyhq\.app"[^>]*text-decoration:underline/);
  });

  it('§12 A11Y-013 fix — team overview "View timesheet →" link has text-decoration:underline', () => {
    expect(TEAM_OVERVIEW).toMatch(/href="\/app\/team\/timesheet"[^>]*text-decoration:underline/);
  });

  it('§13 A11Y-017 fix — schedule "Invite crew" links (both views) have text-decoration:underline', () => {
    // Covered by §7 above but explicit again for the doc-traceability
    const matches = SCHEDULE_TS.match(/href="\/app\/team\/roster\?invite=1"[^>]*text-decoration:underline/g);
    expect(matches).not.toBeNull();
    expect(matches!.length).toBeGreaterThanOrEqual(2);
  });
});
