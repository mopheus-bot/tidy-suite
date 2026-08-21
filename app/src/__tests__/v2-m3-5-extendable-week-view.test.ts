/**
 * v2 M3.5 future polish (12.1 + 12.2 + 12.5) — extendable week view
 * source-read lock-in (v0.10.25, 2026-08-21).
 *
 * Per docs/M3.5-FIELD-OPS.md §12.1 + §12.2 + §12.5: the schedule
 * page's week view upgrades to:
 *   - §12.1: variable window size (1w / 2w / 3w / 4w) via a dropdown;
 *     prev/next remain ±7 days. Jump-to-date input.
 *   - §12.2: the day header is clickable → jumps to the day view
 *     at that date (the existing day-view arm of the unified page).
 *   - §12.5: the page accepts `?highlight_entry=<id>` and applies a
 *     3-second yellow glow to the matching card.
 *
 * HISTORY (locked 2026-08-21, this commit): the original tests in
 * this file were written for the pre-rebuild renderWeekView (the
 * customer-week view was rebuilt from scratch on 2026-08-20 from
 * the V3 PR-C canonical shape). The old expectations pinned
 * implementation details that no longer exist:
 *   - `dayAnchor` variable (now an inline href)
 *   - `@keyframes highlight-pulse` (now `week-card-glow`)
 *   - `totalDays = weeks * 7` loop var (now inline `for i < weeks * 7`)
 *   - `cards.length === 0` JS guard (the new script bails earlier)
 *   - `.day-label .day-date a:hover` CSS (the new link uses
 *     `.week-day-header-link:hover`)
 *
 * Rather than re-introduce the old shape (regression risk), this
 * commit REPLACES the skipped tests with a fresh suite that pins
 * the CURRENT implementation. Lock-in: a future refactor that
 * drops the window dropdown, the jump-to-date input, the highlight
 * opt-in, or the clickable day header fails one of these tests.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// __dirname is app/src/__tests__, so '../routes/<file>' is the correct path.
const APP_SCHEDULE_PATH = resolve(__dirname, '../routes/app-schedule.ts');

describe('M3.5 future polish 12.1 — extendable week view (source-read)', () => {
  const src = readFileSync(APP_SCHEDULE_PATH, 'utf-8');

  it('the GET handler reads the weeks query param (default 1, clamps to 1-4)', () => {
    expect(src).toMatch(
      /const weeksRaw = Number\(c\.req\.query\(['"]weeks['"]\)\)/
    );
    expect(src).toMatch(
      /const weeks = \[1, 2, 3, 4\]\.includes\(weeksRaw\) \? weeksRaw : 1/
    );
  });

  it('the GET handler reads the highlight_entry query param (trimmed, empty → null)', () => {
    expect(src).toMatch(
      /const highlightEntry = \(c\.req\.query\(['"]highlight_entry['"]\) \?\? ''\)\.trim\(\) \|\| null/
    );
  });

  it('the GET handler reads the jump query param and translates to a week anchor', () => {
    // ?jump=YYYY-MM-DD → translate to that week's Monday (parseDateQuery
    // already returns UTC midnight; startOfWeekUtc snaps to Monday).
    expect(src).toMatch(
      /const jumpRaw = \(c\.req\.query\(['"]jump['"]\) \?\? ''\)\.trim\(\)/
    );
    expect(src).toMatch(
      /const jumpMs = jumpRaw \? parseDateQuery\(jumpRaw\) : NaN/
    );
  });

  it('the week-view day-column loop iterates weeks * 7 times', () => {
    // The renderer walks weeks * 7 days (Mon → Mon+weeks*7).
    expect(src).toMatch(/for \(let i = 0; i < weeks \* 7; i\+\+\)/);
  });

  it('the data range covers weeks * 7 days (wider than the visible window)', () => {
    // rangeEnd = weekStart + weeks * 7 * 24h. The idx_schedule_entries_org_date
    // covers the wider range so all weeks are queryable.
    expect(src).toMatch(/weeks \* 7 \* 24 \* 60 \* 60 \* 1000/);
  });

  it('the week-grid carries a weeks-{N} class (CSS column count selector)', () => {
    expect(src).toMatch(/class="week-grid weeks-\$\{weeks\}"/);
  });

  it('the CSS has the weeks-{N} column-count rules (1w / 2w / 3w / 4w)', () => {
    expect(src).toMatch(/\.week-grid\.weeks-2 \{ grid-template-columns: repeat\(14/);
    expect(src).toMatch(/\.week-grid\.weeks-3 \{ grid-template-columns: repeat\(21/);
    expect(src).toMatch(/\.week-grid\.weeks-4 \{ grid-template-columns: repeat\(28/);
  });

  it('the week nav has the window-size dropdown (1w / 2w / 3w / 4w)', () => {
    expect(src).toContain('class="form-select weeks-select"');
    expect(src).toContain('aria-label="Window size"');
    expect(src).toContain('>1 week<');
    expect(src).toContain('>2 weeks<');
    expect(src).toContain('>3 weeks<');
    expect(src).toContain('>4 weeks<');
  });

  it('the dropdown preserves the week anchor + crew filter on change', () => {
    // The onchange handler carries the weekStart + crewFilter through
    // to the new URL (only the weeks value changes).
    expect(src).toMatch(/weeks-select.*?onchange=.*?weeks=' \+ encodeURIComponent\(this\.value\)/s);
  });

  it('the week nav has the jump-to-date input + Go button', () => {
    expect(src).toContain('class="week-jump"');
    expect(src).toContain('type="date"');
    expect(src).toContain('name="jump"');
    expect(src).toContain('aria-label="Jump to date"');
  });

  it('the jump form preserves the weeks + crew filter on submit', () => {
    // The hidden weeks + crew fields keep the operator's window size
    // + crew filter when they jump to a date.
    expect(src).toMatch(/<input type="hidden" name="weeks" value="\$\{weeks\}" \/>/);
  });

  it('prev/next jump ±7 days regardless of weeks (the "Previous Week" cadence)', () => {
    expect(src).toMatch(/prevWeekStart: weekStart\.getTime\(\) - 7 \* 24 \* 60 \* 60 \* 1000/);
    expect(src).toMatch(/nextWeekStart: weekStart\.getTime\(\) \+ 7 \* 24 \* 60 \* 60 \* 1000/);
  });

  it('the prev/next anchors preserve the weeks param', () => {
    expect(src).toMatch(/&weeks=\$\{weeks\}/);
  });
});

describe('M3.5 future polish 12.2 — clickable day header (source-read)', () => {
  const src = readFileSync(APP_SCHEDULE_PATH, 'utf-8');

  it('the day header is a real <a href> to the day view', () => {
    // The day-header <a> carries the day-view URL inline.
    expect(src).toMatch(
      /<a class="week-day-header-link" href="\$\{basePath\}\?view=day&date=/
    );
  });

  it('the day-link href uses ?view=day&date=YYYY-MM-DD', () => {
    expect(src).toMatch(/href="\$\{basePath\}\?view=day&date=\$\{escapeAttr\(isoDateUtc\(date\.getTime\(\)\)\)\}"/);
  });

  it('the day-link has the hover state + focus-visible ring (CSS)', () => {
    expect(src).toMatch(/\.week-day-header-link:hover \{/);
    expect(src).toMatch(/\.week-day-header-link:focus-visible \{/);
  });
});

describe('M3.5 future polish 12.5 — ?highlight_entry yellow glow (source-read)', () => {
  const src = readFileSync(APP_SCHEDULE_PATH, 'utf-8');

  it('the week-view entry card gets the highlight class when id matches', () => {
    expect(src).toMatch(
      /highlightEntry && e\.id === highlightEntry \? ' highlight' : ''/
    );
  });

  it('the day-view entry card also gets the highlight class via opts', () => {
    expect(src).toMatch(
      /opts\.highlightEntry && e\.id === opts\.highlightEntry \? ' highlight' : ''/
    );
  });

  it('the highlight CSS keyframe (week-card-glow) is 3 seconds with a gold/yellow palette', () => {
    expect(src).toMatch(/@keyframes week-card-glow/);
    expect(src).toMatch(/\.week-entry-card\.highlight \{ animation: week-card-glow 3s/);
    // The gold tone — hex f6c945 = rgb(246, 201, 69).
    expect(src).toMatch(/#f6c945/);
  });

  it('the page JS scrolls the highlighted card into view + strips the class after 3.1s', () => {
    // The new weekHighlightScript:
    //   - card.scrollIntoView({ block: 'center', behavior: 'smooth' })
    //   - setTimeout(card.classList.remove('highlight'), 3100)
    expect(src).toMatch(/card\.scrollIntoView\(\{ block: 'center'/);
    expect(src).toMatch(/card\.classList\.remove\('highlight'\)/);
    expect(src).toMatch(/setTimeout\([^,]+, 3100\)/);
  });

  it('the highlight script only emits when highlightEntry is set (no overhead when off)', () => {
    // weekHighlightScript returns '' when highlightEntry is null —
    // the page doesn't pay any bytes for the off path.
    expect(src).toMatch(
      /function weekHighlightScript\(highlightEntry: string \| null\): string \{\s*if \(!highlightEntry\) return '';/
    );
  });
});

describe('M3.5 future polish — the unified page still works (regression guard)', () => {
  const src = readFileSync(APP_SCHEDULE_PATH, 'utf-8');

  it('the page still renders both views (week + day) on the same URL', () => {
    expect(src).toMatch(/view === 'day'\s*\n\s*\?\s*renderDayView/);
  });

  it('the dispatch dnd is preserved (the day-view dnd is untouched)', () => {
    expect(src).toContain('dispatchDragDropScript');
  });

  it('the entry popup is shared (the popup script is unchanged)', () => {
    expect(src).toContain('buildScheduleEntryPopupConfig');
    expect(src).toContain('schedulePopupScript');
  });

  it('the realtime listener is preserved (single dispatchRealtimeScript)', () => {
    expect(src).toContain('dispatchRealtimeScript');
  });

  it('the page is Business+ tier-gated (the gate is unchanged from PR 3)', () => {
    expect(src).toContain("hasTierAtLeast(tier, 'business')");
  });
});