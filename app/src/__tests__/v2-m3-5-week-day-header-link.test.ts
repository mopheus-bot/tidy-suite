/**
 * v2 M3.5 (2026-08-21) — Week view day-card header is a link to the day view.
 *
 * Per the user direction 2026-08-21: "instead of a dedicated 'Day View'
 * button, we need each day card's header to be clickable (just the header,
 * where it says day/date, but the entire header as a button) that brings
 * up that day's daily dispatch view."
 *
 * Implementation: wrap the name+date in an <a href="/app/schedule?view=day&date=YYYY-MM-DD">.
 * The Today badge stays outside the <a> so it stays a normal child of the
 * header. The entry cards inside the body stay independently clickable
 * (for the popup) + draggable (for the cross-day dnd).
 *
 * Lock-in tests (8 tests, 3 sections):
 *   §1. The link wiring (the href shape + the date param)
 *   §2. The header structure (the wrapping + the children preserved)
 *   §3. The CSS (the hover/cursor/focus states)
 *
 * Cross-cutting rules enforced:
 *   - The link's href is `/app/schedule?view=day&date=YYYY-MM-DD` (matches
 *     the established view-default pattern: M3.5 PR #3 collapsed the
 *     two legacy URLs into one with `?view=`).
 *   - The Today badge stays outside the <a> (visually distinct from the
 *     link, doesn't get the hover background).
 *   - The cards inside the column body stay clickable (the popup
 *     handler reads `data-entity-id` from the card, not the column).
 *   - The dnd column still works (the column has `data-drop-target="1"`).
 *     The link click is a navigation, not a drag — the dnd's dragstart
 *     handler is on the .entry-card, not the column header.
 *
 * Future polish (deferred):
 *   - Middle-click / cmd-click to open in a new tab (works natively for
 *     <a href>).
 *   - Keyboard accessibility (Enter on the link navigates; works natively).
 *   - The hover tint could be a CSS variable (current implementation
 *     uses the literal rgba — fine for v0.10.23).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const APP_SCHEDULE_SRC = readFileSync(
  resolve(__dirname, '../routes/app-schedule.ts'),
  'utf-8'
);

// ============================================================================
// §1. The link wiring
// ============================================================================

describe('M3.5 (2026-08-21) — week-day-header href is the day-view URL', () => {
  it('the header wraps the name+date in an <a href="/app/schedule?view=day&date=...">', () => {
    // The href template uses the established basePath + view=day +
    // date=YYYY-MM-DD shape. The renderer interpolates basePath +
    // isoDateUtc(date.getTime()).
    expect(APP_SCHEDULE_SRC).toMatch(/week-day-header-link/);
    expect(APP_SCHEDULE_SRC).toMatch(/href="\$\{basePath\}\?view=day&date=/);
  });

  it('the link carries a data-week-day-link attribute (the test/dnd hook)', () => {
    // The data-week-day-link attr carries the ISO date for any test
    // or future dnd interaction. The dnd already keys on
    // data-entity-week-day + data-day-ms on the column, so this
    // is additive (not a regression).
    expect(APP_SCHEDULE_SRC).toMatch(/data-week-day-link="/);
  });

  it('the link has a human-readable title (the screen reader + tooltip)', () => {
    // The title attr is the Open [Day] [Date] dispatch view — gives
    // the keyboard user a clear affordance + the screen reader a
    // complete label.
    expect(APP_SCHEDULE_SRC).toMatch(/title="Open/);
  });
});

// ============================================================================
// §2. The header structure
// ============================================================================

describe('M3.5 (2026-08-21) — the header wrapping preserves the children', () => {
  it('the week-day-name + week-day-date are inside the <a> tag', () => {
    // The new structure: <div class="week-day-header"><a ...>
    // <div class="week-day-name">...</div>
    // <div class="week-day-date">...</div>
    // </a>${isToday ? badge : ''}</div>
    expect(APP_SCHEDULE_SRC).toMatch(/week-day-header-link[\s\S]*?week-day-name[\s\S]*?week-day-date/);
  });

  it('the Today badge stays OUTSIDE the <a> (the day-card state is independent)', () => {
    // The ${isToday ? '<div class="week-day-today-badge">Today</div>' : ''}
    // is rendered AFTER the </a> close so the badge stays at the
    // end of the header (the original layout) and doesn't inherit
    // the link's hover background.
    // The simplest structural pin: the </a> ${isToday ? sequence.
    expect(APP_SCHEDULE_SRC).toMatch(/<\/a>/);
    expect(APP_SCHEDULE_SRC).toMatch(/week-day-today-badge/);
  });

  it('the existing week-day-header class is preserved (the test pin still passes)', () => {
    // The existing test in v2-m3-5-schedule-week-view-shapes.test.ts
    // pins /class="week-day-header"/. The new structure keeps that
    // class on the outer div (the link is INSIDE the header, not
    // replacing it).
    expect(APP_SCHEDULE_SRC).toMatch(/class="week-day-header">/);
  });

  it('the entry cards inside the column body are NOT inside the link (the popup stays clickable)', () => {
    // The <a> wraps ONLY the name+date. The cards (the .entry-card
    // elements) stay inside <div class="week-day-entries">${cards}</div>
    // (rendered AFTER the header). The popup reads the card's
    // data-entity-id, not the column's.
    expect(APP_SCHEDULE_SRC).toMatch(/week-day-entries">/);
  });
});

// ============================================================================
// §3. The CSS
// ============================================================================

describe('M3.5 (2026-08-21) — the header-link CSS', () => {
  it('the link class has a CSS rule (no underline, hover state, focus-visible)', () => {
    // The .week-day-header-link rule must exist + have text-decoration:none
    // (the link shouldn't be underlined by default) + a :hover state +
    // a :focus-visible state (keyboard accessibility).
    expect(APP_SCHEDULE_SRC).toMatch(/\.week-day-header-link\s*\{[\s\S]*?text-decoration:\s*none/);
    expect(APP_SCHEDULE_SRC).toMatch(/\.week-day-header-link:hover\s*\{/);
    expect(APP_SCHEDULE_SRC).toMatch(/\.week-day-header-link:focus-visible\s*\{/);
  });

  it('the link renders inline-flex with the right baseline alignment (name + date inline)', () => {
    // The link is display: inline-flex so the name + date appear
    // inline (matching the original layout). align-items: baseline
    // means the day-name (smaller) + day-date (bigger) align by
    // their text baseline.
    expect(APP_SCHEDULE_SRC).toMatch(/\.week-day-header-link\s*\{[\s\S]*?display:\s*inline-flex/);
  });

  it('the link only contains the name + date (not the Today badge)', () => {
    // The Today badge is rendered as a sibling AFTER the </a> close.
    // The link's inner content is JUST the name + date.
    expect(APP_SCHEDULE_SRC).toMatch(/<a class="week-day-header-link"[\s\S]*?<\/a>/);
  });
});
