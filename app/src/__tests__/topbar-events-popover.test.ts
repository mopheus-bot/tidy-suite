/**
 * Topbar pill events popover tests (2026-08-17).
 *
 * Per docs/SECURITY-POSTURE.md (spec — topbar pill click
 * handler / dashboard): the topbar "Live" pill is a `<button>`
 * that toggles an events popover on click. The popover shows:
 *   - the count of events in the last hour
 *   - the most recent event (type + actor + relative time)
 *   - a "View all activity →" link
 *
 * The IIFE tracks a rolling 1h window of events in memory
 * (no DB / no API). The count badge on the pill shows the
 * current count. Click-outside + Escape close the popover.
 *
 * Test categories:
 *   1. renderTopbarPill — renders the wrap + button + popover
 *      with the correct ARIA + data-* attributes.
 *   2. topbarPillScript IIFE — event tracking (summarizeEvent,
 *      pruneEvents, renderCount, renderLast) + click handler +
 *      click-outside + Escape.
 * 3. — specific: count badge hidden when 0, shown
 *      when >0; relative time formatting; "1 event" vs "N events"
 *      pluralization.
 *
 * Per the spec, this file has ~12 source-read tests.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');

const REALTIME_CLIENT_TS = readFileSync(
  join(APP_DIR, 'src/lib/realtime-client.ts'),
  'utf-8'
);

function getTopbarPillScriptBody(): string {
  const fnIdx = REALTIME_CLIENT_TS.indexOf('export function topbarPillScript(): string {');
  if (fnIdx < 0) throw new Error('topbarPillScript function not found');
  const backtickStart = REALTIME_CLIENT_TS.indexOf('`', fnIdx);
  if (backtickStart < 0) throw new Error('template literal start not found');
  const closeIdx = REALTIME_CLIENT_TS.indexOf('`', backtickStart + 1);
  if (closeIdx < 0) throw new Error('template literal end not found');
  return REALTIME_CLIENT_TS.substring(backtickStart + 1, closeIdx);
}

function getRenderTopbarPillBody(): string {
  const fnIdx = REALTIME_CLIENT_TS.indexOf('export function renderTopbarPill');
  if (fnIdx < 0) throw new Error('renderTopbarPill function not found');
  const backtickStart = REALTIME_CLIENT_TS.indexOf('`', fnIdx);
  if (backtickStart < 0) throw new Error('template literal start not found');
  const closeIdx = REALTIME_CLIENT_TS.indexOf('`', backtickStart + 1);
  if (closeIdx < 0) throw new Error('template literal end not found');
  return REALTIME_CLIENT_TS.substring(backtickStart + 1, closeIdx);
}

const scriptBody = getTopbarPillScriptBody();
const pillBody = getRenderTopbarPillBody();

// ============================================================================
// RenderTopbarPill — HTML structure
// ============================================================================

describe('RenderTopbarPill HTML structure', () => {
  it('renders a wrap (.realtime-topbar-pill-wrap) around the button + popover', () => {
    expect(pillBody).toMatch(/<div class="realtime-topbar-pill-wrap"/);
  });

  it('the wrap has the [data-events-wrap] anchor (for the IIFE early-return guard)', () => {
    expect(pillBody).toMatch(/class="realtime-topbar-pill-wrap"\s+data-events-wrap/);
  });

  it('the button has [data-events-toggle] (the IIFE click handler anchor)', () => {
    expect(pillBody).toMatch(/data-events-toggle/);
  });

  it('the popover is a sibling of the button, inside the wrap', () => {
    // The popover is between the </button> and the </div>
    // that closes the wrap. The IIFE uses
    // [data-events-popover] to find it.
    expect(pillBody).toMatch(/<\/button>[\s\S]{0,500}?data-events-popover/);
  });

  it('the popover has [data-events-count-label] (the dynamic count text)', () => {
    expect(pillBody).toMatch(/data-events-count-label/);
  });

  it('the popover has [data-events-last] (the dynamic last-event container)', () => {
    expect(pillBody).toMatch(/data-events-last/);
  });

  it('the popover has [data-events-view-all] (the activity-page link)', () => {
    expect(pillBody).toMatch(/data-events-view-all/);
  });

  it('the count badge has [data-events-count] (the dynamic count number)', () => {
    expect(pillBody).toMatch(/data-events-count/);
  });

  it('the count badge is hidden by default (no events yet)', () => {
    expect(pillBody).toMatch(/<span class="realtime-topbar-pill-count"[\s\S]{0,80}?hidden/);
  });
});

// ============================================================================
// TopbarPillScript IIFE — event tracking
// ============================================================================

describe('IIFE event tracking (rolling 1h window + last event)', () => {
  it('defines a 1h EVENT_WINDOW_MS constant (60 * 60 * 1000)', () => {
    expect(scriptBody).toMatch(/EVENT_WINDOW_MS\s*=\s*60\s*\*\s*60\s*\*\s*1000/);
  });

  it('defines a summarizeEvent helper that maps event types to display labels', () => {
    expect(scriptBody).toMatch(/function\s+summarizeEvent\s*\(/);
  });

  it('SummarizeEvent handles all 10 event types (4 + 2 + 4 additional)', () => {
    const eventTypes = [
      'crew_clock_in', 'crew_clock_out',
      'bid_created', 'bid_status_changed',
      'prospect_created', 'prospect_updated',
      'contract_created', 'contract_renewed',
      'crew_member_added', 'crew_member_removed',
    ];
    for (const t of eventTypes) {
      expect(scriptBody).toMatch(new RegExp(`case\\s+['"]${t}['"]`));
    }
  });

  it('defines a pruneEvents helper that removes entries older than 1h', () => {
    expect(scriptBody).toMatch(/function\s+pruneEvents\s*\(/);
  });

  it('defines a trackEvent helper that pushes + prunes + renders', () => {
    expect(scriptBody).toMatch(/function\s+trackEvent\s*\(/);
  });

  it('prunes on every minute via setInterval (defensive — handles the no-events case)', () => {
    expect(scriptBody).toMatch(/setInterval\([\s\S]{0,200}?pruneEvents/);
  });

  it('Calls trackEvent on every message event (wiring)', () => {
    expect(scriptBody).toMatch(
      /addEventListener\(\s*['"]message['"][\s\S]{0,1500}?trackEvent\(\s*ev\s*\)/
    );
  });
});

// ============================================================================
// TopbarPillScript IIFE — count badge + popover rendering
// ============================================================================

describe('IIFE count badge + popover rendering', () => {
  it('defines a renderCount helper that updates the count label + badge', () => {
    expect(scriptBody).toMatch(/function\s+renderCount\s*\(/);
  });

  it('the count label uses the "1 event" / "N events" pluralization', () => {
    // The spec: "1 event" (singular) vs "N events" (plural).
    // The renderCount helper handles the pluralization.
    expect(scriptBody).toMatch(
      /n\s*\+\s*['"] event['"]\s*\+\s*\(n\s*===\s*1\s*\?\s*['"]['"]\s*:\s*['"]s['"]\)/
    );
  });

  it('the count badge shows "99+" when count > 99 (cap the badge to 3 chars)', () => {
    expect(scriptBody).toMatch(/n\s*>\s*99\s*\?\s*['"]99\+['"]/);
  });

  it('the count badge is hidden when count is 0', () => {
    // The renderCount helper sets countBadge.hidden = true
    // when n === 0.
    expect(scriptBody).toMatch(/if\s*\(\s*n\s*>\s*0\s*\)/);
  });

  it('defines a renderLast helper that shows the most recent event + relative time', () => {
    expect(scriptBody).toMatch(/function\s+renderLast\s*\(/);
  });

  it('the renderLast helper uses a relative-time formatter ("just now", "Nm ago", "Nh ago")', () => {
    expect(scriptBody).toMatch(/just now/);
    expect(scriptBody).toMatch(/mins\s*\+\s*['"]m ago['"]/);
    expect(scriptBody).toMatch(/hours\s*\+\s*['"]h ago['"]/);
  });
});

// ============================================================================
// TopbarPillScript IIFE — click handler + click-outside + Escape
// ============================================================================

describe('IIFE click handler + popover open/close', () => {
  it('the pill button has a click handler that calls togglePopover', () => {
    expect(scriptBody).toMatch(
      /addEventListener\(\s*['"]click['"][\s\S]{0,200}?togglePopover/
    );
  });

  it('defines openPopover / closePopover / togglePopover helpers', () => {
    expect(scriptBody).toMatch(/function\s+openPopover\s*\(/);
    expect(scriptBody).toMatch(/function\s+closePopover\s*\(/);
    expect(scriptBody).toMatch(/function\s+togglePopover\s*\(/);
  });

  it('openPopover sets popover.hidden = false + aria-expanded = "true"', () => {
    expect(scriptBody).toMatch(
      /openPopover[\s\S]{0,200}?popover\.hidden\s*=\s*false/
    );
    expect(scriptBody).toMatch(
      /openPopover[\s\S]{0,200}?aria-expanded['"][^,]*,\s*['"]true['"]/
    );
  });

  it('closePopover sets popover.hidden = true + aria-expanded = "false"', () => {
    // The polish added focus management (return
    // focus to the pill on close). The popover.hidden +
    // aria-expanded are still set in closePopover — just
    // Not necessarily adjacent. The polish's
    // focus-management logic adds ~200 chars between the
    // function signature and the aria-expanded line, so
    // we use an 800-char window to accommodate.
    expect(scriptBody).toMatch(
      /closePopover[\s\S]{0,800}?popover\.hidden\s*=\s*true/
    );
    expect(scriptBody).toMatch(
      /closePopover[\s\S]{0,800}?aria-expanded['"][^,]*,\s*['"]false['"]/
    );
  });

  it('OpenPopover moves focus to the first focusable element (polish — a11y)', () => {
    // Polish (2026-08-17) — when the
    // popover opens, focus moves to the first focusable
    // element inside (a link, button, or input). The
    // helper getPopoverFocusable finds it + openPopover
    // calls .focus on it.
    expect(scriptBody).toMatch(
      /function\s+getPopoverFocusable\s*\(/
    );
    expect(scriptBody).toMatch(
      /openPopover[\s\S]{0,800}?getPopoverFocusable/
    );
    expect(scriptBody).toMatch(
      /getPopoverFocusable[\s\S]{0,300}?querySelector\(\s*['"]a,\s*button,\s*input/
    );
  });

  it('ClosePopover returns focus to the pill (polish — a11y)', () => {
    // Polish — when the popover closes AND
    // focus is inside the popover, focus returns to the
    // pill (the trigger). The pill.focus call is in the
    // closePopover helper.
    expect(scriptBody).toMatch(
      /closePopover[\s\S]{0,800}?pill\.focus/
    );
  });

  it('click-outside closes the popover (document mousedown + !wrap.contains)', () => {
    expect(scriptBody).toMatch(
      /addEventListener\(\s*['"]mousedown['"][\s\S]{0,400}?wrap\.contains/
    );
  });

  it('Escape closes the popover', () => {
    expect(scriptBody).toMatch(
      /addEventListener\(\s*['"]keydown['"][\s\S]{0,200}?['"]Escape['"][\s\S]{0,200}?closePopover/
    );
  });

  it('the pagehide handler clears the pruneInterval (bfcache safety)', () => {
    expect(scriptBody).toMatch(
      /addEventListener\(\s*['"]pagehide['"][\s\S]{0,200}?clearInterval\(\s*pruneInterval/
    );
  });
});
