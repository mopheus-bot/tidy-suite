/**
 * Tests for v2 M2+ H1e (2026-08-15) — session management UI.
 *
 * Per DB-HARDEN.md §0.6 (target +6 tests for H1e):
 *   - 1 source-read test: auth-sessions.ts has the helpers
 *     (parseUserAgent, summarizeSession, formatRelativeTime,
 *     extractSessionToken)
 *   - 1 source-read test: routes/app.ts has the 3 new
 *     routes (GET /app/settings/sessions + POST
 *     /app/settings/sessions/revoke + POST
 *     /app/settings/sessions/revoke-others)
 *   - 1 source-read test: the H1d "Active sessions"
 *     placeholder on /app/settings/security is replaced
 *     with a summary card that links to /app/settings/sessions
 *   - 1 source-read test: page.ts has the new CSS classes
 *     for the sessions list (.settings-sessions-list +
 *     .settings-sessions-row + .settings-sessions-current-badge)
 *   - 1 unit test: parseUserAgent correctly identifies
 *     Chrome / Firefox / Safari / Edge + macOS / Windows /
 *     iOS / Android
 *   - 1 unit test: formatRelativeTime renders the expected
 *     shapes for the 6 buckets (just now / Nm ago / Nh ago /
 *     yesterday / Nd ago / Mon D / YYYY-MM-DD)
 *   - 1 unit test: extractSessionToken pulls the better-auth
 *     session token from a Cookie header (tidy_session_token=...
 *     form, with the legacy tidy_session=... fallback)
 *
 * Why source-read + unit (no end-to-end):
 *   The session-management round-trip is end-to-end tested
 *   by better-auth themselves. Our H1e tests focus on the
 *   parts WE own: the UA parser, the relative-time formatter,
 *   the route wiring, and the UI surface. The live-verify
 *   (verify-h1e-sessions.cjs) walks through the visual
 *   state (page renders, current-session badge, per-row
 *   revoke button) in a real browser session.
 *
 * Scope of H1e (the slice):
 *   - lib/auth-sessions.ts: 4 helpers (parseUserAgent,
 *     summarizeSession, formatRelativeTime, extractSessionToken)
 *   - routes/app.ts: 3 new routes (GET /settings/sessions,
 *     POST /settings/sessions/revoke, POST
 *     /settings/sessions/revoke-others) + renderSessionsView()
 *   - routes/app.ts: H1d "Active sessions" placeholder on
 *     /app/settings/security is replaced with a "View all"
 *     button linking to /app/settings/sessions
 *   - page.ts: new CSS classes for the sessions list
 *   - scripts/verify-h1e-sessions.cjs: live-verify
 *
 * Deferred to H1.1 per Q1.3: the Apple OAuth button
 * (irrelevant for B2B SaaS today) + the regenerate-backup-codes
 * UI (the codes are already generated on enroll).
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  parseUserAgent,
  formatRelativeTime,
  extractSessionToken,
  summarizeSession,
} from '../lib/auth-sessions';

const APP_DIR = join(import.meta.dirname, '..', '..');
const AUTH_SESSIONS_TS = readFileSync(join(APP_DIR, 'src/lib/auth-sessions.ts'), 'utf-8');
const APP_ROUTES_TS = readFileSync(join(APP_DIR, 'src/routes/app.ts'), 'utf-8');
const PAGE_TS = readFileSync(join(APP_DIR, 'src/lib/page.ts'), 'utf-8');

// ============================================================================
// §1. LIB/AUTH-SESSIONS.TS — the 4 helpers
// ============================================================================

describe('v2 M2+ H1e — auth-sessions.ts helpers (source-read)', () => {
  it('exports parseUserAgent, summarizeSession, formatRelativeTime, extractSessionToken', () => {
    // Per DB-HARDEN.md §1.5.11–1.5.13: the sessions page
    // needs UA parsing, session row → summary shape, relative
    // time formatting, and the current-session detection
    // from the request cookie. All 4 helpers live in
    // lib/auth-sessions.ts.
    expect(AUTH_SESSIONS_TS).toMatch(/export function parseUserAgent\(/);
    expect(AUTH_SESSIONS_TS).toMatch(/export function summarizeSession\(/);
    expect(AUTH_SESSIONS_TS).toMatch(/export function formatRelativeTime\(/);
    expect(AUTH_SESSIONS_TS).toMatch(/export function extractSessionToken\(/);
    // The SessionSummary type is the shape the route returns
    // to renderSessionsView.
    expect(AUTH_SESSIONS_TS).toMatch(/export interface SessionSummary/);
    expect(AUTH_SESSIONS_TS).toMatch(/isCurrent:\s*boolean/);
  });
});

// ============================================================================
// §2. ROUTES/APP.TS — the 3 new routes
// ============================================================================

describe('v2 M2+ H1e — routes/app.ts new routes (source-read)', () => {
  it('mounts GET /app/settings/sessions + POST /app/settings/sessions/revoke + POST /app/settings/sessions/revoke-others', () => {
    // Per §1.4.14: the sessions list page.
    expect(APP_ROUTES_TS).toMatch(/app\.get\('\/settings\/sessions'/);
    // The 2 server-side wrappers around better-auth's
    // revoke-session + revoke-other-sessions.
    expect(APP_ROUTES_TS).toMatch(/app\.post\('\/settings\/sessions\/revoke'/);
    expect(APP_ROUTES_TS).toMatch(/app\.post\('\/settings\/sessions\/revoke-others'/);
    // The route forwards the cookie + calls better-auth's
    // /api/auth/list-sessions endpoint.
    expect(APP_ROUTES_TS).toMatch(/\/api\/auth\/list-sessions/);
    // The current-session detection uses the cookie.
    expect(APP_ROUTES_TS).toMatch(/extractSessionToken\(cookieHeader\)/);
  });

  it('replaces the H1d "Active sessions" placeholder with a "View all" link to /app/settings/sessions', () => {
    // Per §1.5.11: the Active sessions card on
    // /app/settings/security now links to the full page.
    // The H1d "Coming soon" copy is removed; the link target
    // is /app/settings/sessions with the bfcache-bust ?b=<ts>.
    expect(APP_ROUTES_TS).toMatch(/href="\/app\/settings\/sessions\?b=\$\{Date\.now\(\)\}"/);
    // The "Coming soon — the sessions management UI ships in H1e."
    // text is removed.
    expect(APP_ROUTES_TS).not.toMatch(/Coming soon — the sessions management UI ships in H1e/);
  });

  it('renderSessionsView renders the per-row revoke + the "Log out all other sessions" button + the THIS DEVICE badge', () => {
    // The page handler renders via renderSessionsView.
    // The view function:
    //   - sorts the current session first
    //   - hides the per-row "Log out" for the current session
    //   - disables "Log out all other sessions" when there's
    //     only one session
    //   - badges the current row with "THIS DEVICE"
    expect(APP_ROUTES_TS).toMatch(/function renderSessionsView\(/);
    expect(APP_ROUTES_TS).toMatch(/THIS DEVICE/);
    expect(APP_ROUTES_TS).toMatch(/btn-revoke-session/);
    expect(APP_ROUTES_TS).toMatch(/revoke-others-btn/);
    // The bfcache-bust ?b=<ts> on the post-revoke reloads.
    expect(APP_ROUTES_TS).toMatch(/window\.location\.href = '\/app\/settings\/sessions\?b=' \+ Date\.now\(\)/);
  });

  it('adds the new paths to the MFA gate allow-list (Corporate-tier users can reach the page even without 2FA enabled)', () => {
    // Per the v0.7.10–v0.7.12 lessons: the gate allow-list
    // is the single seam for "this path bypasses the
    // requireMfaComplete middleware". The 3 new paths
    // (GET /app/settings/sessions + the 2 POST endpoints)
    // are added so a Corporate-tier user without 2FA can
    // still log out of a suspicious device.
    expect(APP_ROUTES_TS).toMatch(/path === '\/app\/settings\/sessions'/);
    expect(APP_ROUTES_TS).toMatch(/path === '\/app\/settings\/sessions\/revoke'/);
    expect(APP_ROUTES_TS).toMatch(/path === '\/app\/settings\/sessions\/revoke-others'/);
  });
});

// ============================================================================
// §3. PAGE.TS — the new CSS classes
// ============================================================================

describe('v2 M2+ H1e — page.ts brand CSS (source-read)', () => {
  it('has the .settings-sessions-list + .settings-sessions-row + .settings-sessions-current-badge classes', () => {
    // Per §1.6: the sessions list reuses the flex-row
    // pattern from .settings-connected-row, with a 2-line
    // label (device + IP / last-active / created) and a
    // "THIS DEVICE" badge on the current row. The current
    // row also gets a 3px --primary border on the left
    // (secondary signal for users who skim past badges).
    expect(PAGE_TS).toMatch(/\.settings-sessions-list\s*\{/);
    expect(PAGE_TS).toMatch(/\.settings-sessions-row\s*\{/);
    expect(PAGE_TS).toMatch(/\.settings-sessions-row\[data-current="true"\]\s*\{/);
    expect(PAGE_TS).toMatch(/\.settings-sessions-current-badge\s*\{/);
    expect(PAGE_TS).toMatch(/\.settings-sessions-device\s*\{/);
    expect(PAGE_TS).toMatch(/\.settings-sessions-sub\s*\{/);
  });
});

// ============================================================================
// §4. PARSEUSERAGENT — unit tests
// ============================================================================

describe('v2 M2+ H1e — parseUserAgent (unit)', () => {
  it('identifies Chrome on macOS as a desktop browser', () => {
    const ua =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
    const r = parseUserAgent(ua);
    expect(r.browser).toBe('Chrome');
    expect(r.os).toBe('macOS');
    expect(r.device).toBe('Desktop');
  });

  it('identifies Firefox on Windows as a desktop browser', () => {
    const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:121.0) Gecko/20100101 Firefox/121.0';
    const r = parseUserAgent(ua);
    expect(r.browser).toBe('Firefox');
    expect(r.os).toBe('Windows');
    expect(r.device).toBe('Desktop');
  });

  it('identifies Safari on iOS as a mobile browser (NOT Firefox, even though "Safari" UAs contain "like Gecko")', () => {
    const ua =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1';
    const r = parseUserAgent(ua);
    expect(r.browser).toBe('Safari');
    expect(r.os).toBe('iOS');
    expect(r.device).toBe('Mobile');
  });

  it('identifies Edge (the "Edg/" UA, not "Chrome/" — order matters in the regex)', () => {
    // The "Edg/" branch must come BEFORE the "Chrome/" branch
    // because Edge's UA contains "Chrome/". If the order is
    // wrong, this test fails.
    const ua =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Edg/120.0.0.0';
    const r = parseUserAgent(ua);
    expect(r.browser).toBe('Edge');
    expect(r.os).toBe('Windows');
    expect(r.device).toBe('Desktop');
  });

  it('identifies Android Chrome as a mobile browser', () => {
    const ua =
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
    const r = parseUserAgent(ua);
    expect(r.browser).toBe('Chrome');
    expect(r.os).toBe('Android');
    expect(r.device).toBe('Mobile');
  });

  it('returns Unknown for null / empty / unparseable UAs (no throw)', () => {
    expect(parseUserAgent(null).browser).toBe('Unknown');
    expect(parseUserAgent(undefined).browser).toBe('Unknown');
    expect(parseUserAgent('').browser).toBe('Unknown');
    expect(parseUserAgent('').device).toBe('Unknown');
  });

  it('identifies iPad as a Tablet (NOT Mobile, even though the UA contains "Mobile" in some iPadOS versions)', () => {
    // iPadOS 13+ defaults to "Macintosh" in the UA when in
    // desktop mode. We test the classic iPad form (which
    // our UA parser sees as Tablet).
    const ua =
      'Mozilla/5.0 (iPad; CPU OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1';
    const r = parseUserAgent(ua);
    expect(r.device).toBe('Tablet');
    expect(r.os).toBe('iOS');
  });

  it('identifies CLI / API clients (curl, Postman) for the session-list user-agent column', () => {
    // When a developer hits /api/auth/sign-in via curl, we
    // want to show "CLI / API client" in the browser column
    // instead of "Unknown" — it tells the user "this is a
    // script, not a real device" at a glance.
    expect(parseUserAgent('curl/8.4.0').browser).toBe('CLI / API client');
    expect(parseUserAgent('PostmanRuntime/7.36.0').browser).toBe('CLI / API client');
  });
});

// ============================================================================
// §5. FORMATRELATIVETIME — unit tests
// ============================================================================

describe('v2 M2+ H1e — formatRelativeTime (unit)', () => {
  // Use a fixed `now` (2026-08-15 12:00:00 UTC) so the
  // year-aware branch is stable.
  const NOW = Date.UTC(2026, 7, 15, 12, 0, 0);

  it('returns "just now" for < 60s', () => {
    expect(formatRelativeTime(NOW - 5_000, NOW)).toBe('just now');
    expect(formatRelativeTime(NOW - 59_000, NOW)).toBe('just now');
  });

  it('returns "Nm ago" for < 60m', () => {
    expect(formatRelativeTime(NOW - 60_000, NOW)).toBe('1 min ago');
    expect(formatRelativeTime(NOW - 5 * 60_000, NOW)).toBe('5 min ago');
    expect(formatRelativeTime(NOW - 59 * 60_000, NOW)).toBe('59 min ago');
  });

  it('returns "Nh ago" for < 24h', () => {
    expect(formatRelativeTime(NOW - 60 * 60_000, NOW)).toBe('1h ago');
    expect(formatRelativeTime(NOW - 5 * 60 * 60_000, NOW)).toBe('5h ago');
    expect(formatRelativeTime(NOW - 23 * 60 * 60_000, NOW)).toBe('23h ago');
  });

  it('returns "yesterday" for 1 day ago', () => {
    expect(formatRelativeTime(NOW - 24 * 60 * 60_000, NOW)).toBe('yesterday');
  });

  it('returns "Nd ago" for 2-6 days ago', () => {
    expect(formatRelativeTime(NOW - 2 * 24 * 60 * 60_000, NOW)).toBe('2d ago');
    expect(formatRelativeTime(NOW - 6 * 24 * 60 * 60_000, NOW)).toBe('6d ago');
  });

  it('returns "Mon D" for 7-364 days ago, same year', () => {
    // 7 days ago, same month
    expect(formatRelativeTime(NOW - 7 * 24 * 60 * 60_000, NOW)).toBe('Aug 8');
    // 60 days ago, different month
    const sixtyDaysAgo = Date.UTC(2026, 5, 16, 12, 0, 0);
    expect(formatRelativeTime(sixtyDaysAgo, NOW)).toBe('Jun 16');
  });

  it('returns "YYYY-MM-DD" for different year', () => {
    // 1 year + 1 day ago
    const oneYearAgo = Date.UTC(2025, 7, 14, 12, 0, 0);
    expect(formatRelativeTime(oneYearAgo, NOW)).toBe('2025-08-14');
  });

  it('returns "just now" for future-dated timestamps (clock-skew safety)', () => {
    expect(formatRelativeTime(NOW + 5_000, NOW)).toBe('just now');
  });
});

// ============================================================================
// §6. EXTRACTSESSIONTOKEN — unit tests
// ============================================================================

describe('v2 M2+ H1e — extractSessionToken (unit)', () => {
  it('returns the token from a `tidy.session_token=...` cookie header (canonical better-auth form, dot separator)', () => {
    // better-auth's createCookie helper builds the name as
    // `${prefix}.${cookieName}` (with a DOT). Tidy's
    // `cookiePrefix: 'tidy'` + better-auth's `session_token`
    // = `tidy.session_token`. The original H1e helper had
    // the wrong separator (underscore) — the live-verify
    // caught it when the THIS DEVICE badge failed to
    // appear on the current session row.
    const cookie = 'tidy.session_token=abc123; tidy.session_data=ignored-cache-value';
    expect(extractSessionToken(cookie)).toBe('abc123');
  });

  it('returns the token from a `tidy.session=...` cookie header (canonical bare form)', () => {
    const cookie = 'tidy.session=bare-token; other=foo';
    expect(extractSessionToken(cookie)).toBe('bare-token');
  });

  it('falls back to the `tidy_session_token=...` form (legacy underscore separator)', () => {
    // Older better-auth configs (or hand-rolled cookies)
    // may use an underscore separator. The helper accepts
    // both forms; the canonical dot form wins when both
    // are present.
    const cookie = 'tidy_session_token=legacy-token; other=foo';
    expect(extractSessionToken(cookie)).toBe('legacy-token');
  });

  it('falls back to the `tidy_session=...` form for the legacy bare-session cookie', () => {
    const cookie = 'tidy_session=legacy-bare; other=foo';
    expect(extractSessionToken(cookie)).toBe('legacy-bare');
  });

  it('returns null when the cookie header is empty or missing', () => {
    expect(extractSessionToken(null)).toBeNull();
    expect(extractSessionToken('')).toBeNull();
    expect(extractSessionToken('other=value')).toBeNull();
  });

  it('handles a custom cookiePrefix (e.g. "better-auth" in dev)', () => {
    const cookie = 'better-auth.session_token=dev-token';
    expect(extractSessionToken(cookie, 'better-auth')).toBe('dev-token');
  });

  it('ignores the cookieCache (`session_data`) — only the live session token counts', () => {
    // The cookieCache is for performance (avoid a DB hit on
    // every request). It doesn't contain the live session
    // token — we don't want to mistake it for one.
    const cookie = 'tidy.session_data=cached-payload';
    expect(extractSessionToken(cookie)).toBeNull();
  });

  it('prefers the canonical dot form when both forms are present', () => {
    // The canonical form is listed first in the candidates
    // array, so it wins when both forms are in the header.
    // This is a defensive check — in practice only one form
    // is ever present.
    const cookie = 'tidy.session_token=canonical; tidy_session_token=legacy';
    expect(extractSessionToken(cookie)).toBe('canonical');
  });
});

// ============================================================================
// §7. SUMMARIZESESSION — the row → UI shape pipeline
// ============================================================================

describe('v2 M2+ H1e — summarizeSession (unit)', () => {
  it('marks the row that matches the currentToken as isCurrent=true', () => {
    // v2 M2+ H1g polish (2026-08-16) — the second arg is
    // the session row's `token` field (extracted from the
    // signed cookie's first part). better-auth's signed
    // session cookie is `<token>.<HMAC signature>` (per
    // the setSignedCookie call at cookies/index.mjs:127,
    // where the value is `session.session.token`). The
    // `id` field is the row's primary key but is NOT
    // what's stored in the cookie.
    const s = summarizeSession(
      {
        id: 'sess_1',
        token: 'live-token',
        createdAt: new Date('2026-08-15T10:00:00Z'),
        updatedAt: new Date('2026-08-15T11:00:00Z'),
        expiresAt: new Date('2026-09-14T10:00:00Z'),
        ipAddress: '1.2.3.4',
        userAgent: 'Mozilla/5.0 (Macintosh) Chrome/120.0.0.0',
      },
      'live-token'
    );
    expect(s.isCurrent).toBe(true);
    expect(s.browser).toBe('Chrome');
    expect(s.os).toBe('macOS');
    expect(s.ipAddress).toBe('1.2.3.4');
    expect(s.lastActiveAt).toBe(Date.parse('2026-08-15T11:00:00Z'));
  });

  it('marks non-matching rows as isCurrent=false', () => {
    const s = summarizeSession(
      {
        id: 'sess_2',
        token: 'other-token',
        createdAt: new Date('2026-08-14T10:00:00Z'),
        expiresAt: new Date('2026-09-13T10:00:00Z'),
      },
      'live-token'
    );
    expect(s.isCurrent).toBe(false);
  });

  it('does NOT match when the arg matches `id` but not `token` (regression test for the H1g polish)', () => {
    // The H1g polish tried comparing against `id` instead
    // of `token` (the cookie value is the session.token,
    // not the session.id — verified by a live probe against
    // /api/auth/list-sessions). If a future refactor
    // accidentally swaps to `id`-comparison, this test
    // fails.
    const s = summarizeSession(
      {
        id: 'matching-id',
        token: 'tok',
        createdAt: new Date('2026-08-14T10:00:00Z'),
        expiresAt: new Date('2026-09-13T10:00:00Z'),
      },
      'matching-id'
    );
    expect(s.isCurrent).toBe(false);
  });

  it('falls back to createdAt for lastActiveAt when updatedAt is null (sessions that were never refreshed)', () => {
    const created = new Date('2026-08-15T10:00:00Z');
    const s = summarizeSession(
      {
        id: 'sess_4',
        token: 'tok',
        createdAt: created,
        updatedAt: null,
        expiresAt: new Date('2026-09-14T10:00:00Z'),
      },
      null
    );
    expect(s.lastActiveAt).toBe(created.getTime());
  });

  it('accepts ISO-string dates (the JSON-serialized shape better-auth returns over the wire)', () => {
    // better-auth's better-call endpoint returns Dates in
    // the typed response, but those get JSON-serialized to
    // ISO strings. After response.json() they're strings.
    const s = summarizeSession(
      {
        id: 'sess_5',
        token: 'tok',
        createdAt: '2026-08-15T10:00:00.000Z',
        updatedAt: '2026-08-15T11:30:00.000Z',
        expiresAt: '2026-09-14T10:00:00.000Z',
      },
      null
    );
    expect(s.createdAt).toBe(Date.parse('2026-08-15T10:00:00.000Z'));
    expect(s.lastActiveAt).toBe(Date.parse('2026-08-15T11:30:00.000Z'));
  });
});
