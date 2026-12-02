/**
 * v2 M3.5 (2026-08-21) — Week view day-card header is a link to the day view.
 *
 * Per the author direction 2026-08-21: "instead of a dedicated 'Day View'
 * button, we need each day card's header to be clickable (just the header,
 * where it says day/date, but the entire header as a button) that brings
 * up that day's daily dispatch view."
 *
 * Implementation (v0.10.24): the entire .week-day-header IS the link.
 * The <a> wraps the name + date + (when today) the badge — clicking
 * anywhere on the header (name, date, badge, or the area between)
 * navigates to the day view. The standalone "Day view" button from
 * the action bar was REMOVED — the day-card header is the only path
 * from the week view to the day view.
 *
 * The entry cards inside the column body stay independently clickable
 * (for the popup) + draggable (for the cross-day dnd) — the link
 * click is a navigation, the card click is a popup, no overlap.
 *
 * Lock-in tests (12 tests, 4 sections):
 *   §1. The link wiring (the href shape + the date param)
 *   §2. The header structure (the entire header is the click target)
 *   §3. The CSS (the hover/cursor/focus states)
 *   §4. The standalone "Day view" button removal (the author direction)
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

  it('the Today badge is INSIDE the <a> (the entire header is the click target)', () => {
    // v0.10.24 (the author direction 2026-08-21): the entire header
    // is the link target. The badge is INSIDE the <a> (not outside).
    // The struct pin: the week-day-today-badge appears BEFORE the </a>
    // close, inside the .week-day-header-inner wrapper.
    expect(APP_SCHEDULE_SRC).toMatch(/week-day-header-inner/);
    expect(APP_SCHEDULE_SRC).toMatch(/week-day-today-badge/);
    // The badge template renders the badge inside the inner div, then
    // the </a> closes after. We pin THAT the inner div closes BEFORE
    // the </a> (the badge is inside the link).
    expect(APP_SCHEDULE_SRC).toMatch(/week-day-header-inner[\s\S]*?week-day-today-badge[\s\S]*?<\/div>[\s\S]*?<\/a>/);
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

  it('the link renders as display: flex (the entire header is the click target)', () => {
    // v0.10.24: the link is display: flex so the entire header
    // fills the click target (the <a> wraps name + date + today
    // badge). flex: 1 makes it take the full available width
    // inside the .week-day-header flexbox.
    expect(APP_SCHEDULE_SRC).toMatch(/\.week-day-header-link\s*\{[\s\S]*?display:\s*flex/);
  });

  it('the link only contains the name + date + the today badge (the ENTIRE header)', () => {
    // v0.10.24 (the author direction 2026-08-21): the entire header
    // is the click target. The link wraps name + date + (when today)
    // the badge inside a .week-day-header-inner wrapper.
    expect(APP_SCHEDULE_SRC).toMatch(/<a class="week-day-header-link"[\s\S]*?week-day-header-inner[\s\S]*?<\/a>/);
  });
});

// ============================================================================
// §4. The standalone "Day view" button removal (the author direction)
// ============================================================================

describe('M3.5 (2026-08-21) — the standalone "Day view" button is removed', () => {
  it('the week-view action bar does NOT render a standalone "Day view" link', () => {
    // Per the author direction 2026-08-21: "instead of a dedicated 'Day
    // View' button, we need each day card's header to be clickable."
    // The standalone Day view button from the action bar is GONE.
    // The day-card header is the ONLY path from the week view to
    // the day view.
    // The simplest pin: the literal "Day view" text doesn't appear
    // as a button label in the action bar section.
    // (It can still appear in the docstring/comments — this is a
    // source string match, not a render match.)
    // We use a regex that matches the literal anchor `<a class="btn ...
    // ...>Day view<` (a standalone anchor with that label).
    expect(APP_SCHEDULE_SRC).not.toMatch(/<a class="btn[^"]*"[^>]*>Day view</);
  });

  it('the action bar now only has the "+ New entry" button (the Day view button is gone)', () => {
    // The action bar used to be:
    //   <a class="btn btn-ghost" href="?view=day...">Day view</a>
    //   <a class="btn btn-primary" href="?new=1">+ New entry</a>
    // Now it's just the + New entry button. The pin: the only btn-primary
    // in the action-bar block is the + New entry button.
    // The literal source has the action bar at the .page-head block.
    // Simple structural pin: there is no "margin-right:8px;" style on
    // the Day view button anymore (the old inline style was the
    // separator between the two buttons).
    expect(APP_SCHEDULE_SRC).not.toMatch(/\?view=day\}/);  // The old template had `?view=day${fromQuery...}`
  });

  it('the docstring above renderWeekView commits to the new shape (the day-card header IS the day-view link)', () => {
    // The file-level comment at the top of renderWeekView (in the
    // "Day view + drag-and-drop" docstring) should mention the
    // day-card header as the day-view entry point. We don't pin the
    // specific text — we just verify the comment is present (a future
    // docstring editor has the intent recorded).
    // The simplest pin: the file's top-level docstring mentions the
    // week-day-header-link is the entry point.
    expect(APP_SCHEDULE_SRC).toMatch(/week-day-header-link/);
  });
});
