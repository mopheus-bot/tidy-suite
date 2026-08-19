/**
 * v2 M2+ H9.3 (2026-08-18) — source-read test for the H9.3
 * notification bell icon + dropdown.
 *
 * Per DB-HARDEN.md §12 (H9 plan):
 *   H9.3 ships the topbar bell icon + the dropdown + the
 *   H5 Realtime live update. The H9.1 recordNotification()
 *   already publishes the `notification_created` event;
 *   the bell's IIFE subscribes to the event + increments
 *   the count.
 *
 *   The tests verify the structure:
 *     1. `renderNotificationBell()` exports the bell HTML
 *        (button + count + dropdown).
 *     2. `notificationBellScript()` exports the inline IIFE
 *        (initial count fetch + live update + click handler).
 *     3. The bell is mounted in `renderTopbarV3` (the topbar).
 *     4. The IIFE is rendered at the bottom of the body
 *        (same pattern as the H5.7 topbarPillScript()).
 *     5. The IIFE filters for `notification_created` events
 *        that target the current user.
 *     6. The IIFE wires up the click handler (toggle the
 *        dropdown + fetch the 5 most recent).
 *     7. The IIFE closes on `pagehide` (bfcache safety).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const BELL_PATH = resolve(__dirname, '../lib/notifications-client.ts');
const PAGE_PATH = resolve(__dirname, '../lib/page.ts');

describe('H9.3 — renderNotificationBell() (the bell HTML)', () => {
  const bell = readFileSync(BELL_PATH, 'utf-8');

  it('exports the function + the IIFE script', () => {
    expect(bell).toMatch(/export function renderNotificationBell\(/);
    expect(bell).toMatch(/export function notificationBellScript\(/);
  });

  it('renders the bell button + count + dropdown', () => {
    expect(bell).toMatch(/data-bell-wrap/);
    expect(bell).toMatch(/data-bell-button/);
    expect(bell).toMatch(/data-bell-count/);
    expect(bell).toMatch(/data-bell-dropdown/);
  });

  it('the count badge is hidden by default (rendered as the empty state)', () => {
    // The badge has `hidden` attribute when count = 0; the
    // v1 renders with `hidden` + the "0" text (the IIFE
    // toggles it on first page load).
    expect(bell).toMatch(/<span class="notification-bell-count" data-bell-count hidden>/);
  });

  it('the dropdown has the "View all" link to /app/notifications', () => {
    // The dropdown footer links to the H9.2 page.
    expect(bell).toMatch(/href="\/app\/notifications"/);
    expect(bell).toMatch(/View all notifications/);
  });
});

describe('H9.3 — notificationBellScript() (the IIFE)', () => {
  const bell = readFileSync(BELL_PATH, 'utf-8');
  // The IIFE body. Match from "(function()" to the closing
  // "})();" at the end of the script. The IIFE has its own
  // braces so we use the final close + the script's
  // `.trim()` + `</script>`.
  const iifeMatch = bell.match(/function\(\) \{[\s\S]*?\}\)\(\);/);
  const iife = iifeMatch ? iifeMatch[0] : null;

  it('queries the bell elements + early-returns if not on the page', () => {
    expect(iife, 'IIFE not found').not.toBeNull();
    // The early return when the wrap isn't on the page.
    expect(iife).toMatch(/var wrap = document\.querySelector\('\[data-bell-wrap\]'\);/);
    expect(iife).toMatch(/if \(!wrap\) return;/);
  });

  it('fetches the initial unread count from /api/notifications/unread-count', () => {
    expect(iife).not.toBeNull();
    expect(iife).toMatch(/fetch\('\/api\/notifications\/unread-count'/);
    // The setCount helper updates the badge.
    expect(iife).toMatch(/function setCount\(n\)/);
  });

  it('subscribes to the H5 Realtime notification_created event', () => {
    expect(iife).not.toBeNull();
    expect(iife).toMatch(/new EventSource\('\/api\/realtime\/stream'\)/);
    // The handler filters for notification_created.
    expect(iife).toMatch(/event\.type === 'notification_created'/);
    // Increments the count.
    expect(iife).toMatch(/setCount\(current \+ 1\)/);
  });

  it('filters the live event by current user (the DO broadcasts to all org members)', () => {
    expect(iife).not.toBeNull();
    // The body has a `data-user-id` attribute set by renderShell.
    expect(iife).toMatch(/var me = document\.body\.getAttribute\('data-user-id'\);/);
    // The filter compares the event's userId to the page's
    // current user.
    expect(iife).toMatch(/payload\.userId === me/);
  });

  it('closes the EventSource on pagehide (bfcache safety per H1c)', () => {
    expect(iife).not.toBeNull();
    expect(iife).toMatch(/window\.addEventListener\('pagehide'/);
    expect(iife).toMatch(/source\.close\(\)/);
  });

  it('wires up the click handler (toggle the dropdown)', () => {
    expect(iife).not.toBeNull();
    // The button click opens/closes the dropdown.
    expect(iife).toMatch(/button\.addEventListener\('click'/);
    // Click outside closes the dropdown.
    expect(iife).toMatch(/document\.addEventListener\('click'/);
    // Escape closes the dropdown.
    expect(iife).toMatch(/e\.key === 'Escape'/);
  });

  it('fetches the 5 most recent unread when the dropdown opens', () => {
    expect(iife).not.toBeNull();
    expect(iife).toMatch(/fetch\('\/api\/notifications\?unread=1&limit=5'/);
  });

  it('marks a notification as read when the operator clicks it (the H9.2 PATCH endpoint)', () => {
    expect(iife).not.toBeNull();
    // The click handler on each item calls the mark-read endpoint.
    expect(iife).toMatch(/fetch\('\/api\/notifications\/' \+ encodeURIComponent\(id\) \+ '\/read'/);
    expect(iife).toMatch(/method: 'PATCH'/);
  });
});

describe('H9.3 — renderTopbarV3() mounts the bell', () => {
  const page = readFileSync(PAGE_PATH, 'utf-8');

  it('imports renderNotificationBell from notifications-client', () => {
    expect(page).toMatch(
      /import \{[\s\S]*?renderNotificationBell[\s\S]*?\} from ['"]\.\/notifications-client['"]/,
    );
  });

  it('renders the bell next to the H5.7 realtime pill (signed-in only)', () => {
    // The bell is rendered in the topbar's right side, next
    // to the renderTopbarPill. Both are wrapped in
    // `signedIn ? ... : ''` (the v1 pattern). The H9.3
    // comment explains the placement.
    expect(page).toMatch(/signedIn \? renderTopbarPill\(/);
    expect(page).toMatch(/signedIn \? renderNotificationBell\(\)/);
  });

  it('renders the IIFE at the bottom of the body (same pattern as the H5.7 pill)', () => {
    // The IIFE is rendered next to topbarPillScript() (the
    // H5.7 IIFE). Both early-return if the corresponding
    // wrap element isn't on the page (the v1 pattern).
    expect(page).toMatch(/\$\{topbarPillScript\(\)\}/);
    expect(page).toMatch(/\$\{notificationBellScript\(\)\}/);
  });
});

describe('H9.3 fix (2026-08-19) — notificationBellScript() must wrap its IIFE in <script>', () => {
  // Regression for the "IIFE visible as text on every page" bug
  // that shipped with a1a7099. The function returns a template
  // literal that starts with `<script>` and ends with `</script>`
  // so it can be emitted BARE into the HTML body (same shape
  // as the sibling topbarPillScript()). Without the wrapper,
  // the IIFE source renders as visible text on every signed-in
  // /app/* page (the page.ts renderShell emits it AFTER the
  // main shell script's </script>).
  const bell = readFileSync(BELL_PATH, 'utf-8');

  // Extract the full return template from notificationBellScript().
  function extractReturn(src: string): string {
    const sig = 'export function notificationBellScript(): string {';
    const idx = src.indexOf(sig);
    if (idx === -1) return '';
    const afterReturn = src.indexOf('return `', idx);
    if (afterReturn === -1) return '';
    // Skip "return `" (the 8 chars including the opening backtick).
    const start = afterReturn + 8;
    const end = src.indexOf('`', start);
    return src.slice(start, end);
  }

  it('the return template starts with <script>', () => {
    const t = extractReturn(bell);
    expect(t).toMatch(/^\s*<script>/);
  });

  it('the return template ends with </script>', () => {
    const t = extractReturn(bell);
    expect(t.trimEnd().endsWith('</script>')).toBe(true);
  });

  it('matches the shape of topbarPillScript() (both wrap in <script>)', () => {
    // topbarPillScript lives in realtime-client.ts; it has the
    // SAME shape (wrapped). This test makes the parity explicit
    // so the next person who adds a script helper gets the
    // pattern.
    const realtime = readFileSync(
      resolve(__dirname, '../lib/realtime-client.ts'),
      'utf-8',
    );
    const sig = 'export function topbarPillScript(): string {';
    const idx = realtime.indexOf(sig);
    const afterReturn = realtime.indexOf('return `', idx);
    // Skip "return `" (the 8 chars including the opening backtick).
    const start = afterReturn + 8;
    const end = realtime.indexOf('`', start);
    const topbarTemplate = realtime.slice(start, end);

    expect(topbarTemplate).toMatch(/^\s*<script>/);
    expect(topbarTemplate.trimEnd().endsWith('</script>')).toBe(true);
  });
});
