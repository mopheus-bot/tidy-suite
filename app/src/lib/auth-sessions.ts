/**
 * v2 M2+ H1e (2026-08-15) — Session management helpers.
 *
 * Per DB-HARDEN.md §1.5.11 + §1.5.12 + §1.5.13 (H1e
 * "session management UI" slice, ships in H1e): the
 * /app/settings/security "Active sessions" card lands on
 * the FULL /app/settings/sessions page. That page lists
 * every active session for the current user — device
 * (browser + OS), IP, last-active, "this device" badge,
 * "Log out this session" per row, and a "Log out all
 * other sessions" button at the bottom.
 *
 * The list shape comes from better-auth's
 * `GET /api/auth/list-sessions` endpoint. The raw shape is:
 *
 *   [
 *     {
 *       session: {
 *         id, createdAt, updatedAt, userId, expiresAt,
 *         token, ipAddress, userAgent,
 *       },
 *       user: { id, email, name, ... },
 *     },
 *     ...
 *   ]
 *
 * We don't want to surface `token` to the browser (the
 * revoke endpoint needs it server-side). We DO want to
 * surface a UI-friendly summary — "Chrome on macOS",
 * "Safari on iOS", etc. — so the user can recognize
 * their own devices at a glance.
 *
 * Why a custom UA parser (vs. the `ua-parser-js`
 * dependency): the H1e spec is a 6-test slice. The
 * UAs we see in production are well-formed (Chrome /
 * Firefox / Safari / Edge + Win/macOS/Linux/iOS/Android).
 * A 30-line regex covers those cases. If we ever need
 * exotic browser detection (Brave, Arc, Vivaldi, etc.),
 * the helper's `parseUserAgent` is the single seam —
 * swap the implementation, keep the function signature.
 */

/**
 * The UI-friendly summary we render on the sessions page.
 * `isCurrent` is computed by comparing the session's token
 * to the current request's session cookie. The render
 * function uses it to badge the "this device" row + to
 * hide the per-row "Log out" button (you can't log out
 * the session you're using via UI; use the topbar's
 * "Sign out" for that).
 */
export interface SessionSummary {
  /** better-auth session id (primary key) */
  id: string;
  /** server-side token used by the revoke endpoint */
  token: string;
  /** ISO epoch ms */
  createdAt: number;
  /** ISO epoch ms */
  expiresAt: number;
  /** ISO epoch ms — best guess: max(createdAt, updatedAt?) */
  lastActiveAt: number;
  /** Raw IP from the request that created the session */
  ipAddress: string | null;
  /** Browser name (e.g. "Chrome", "Safari", "Firefox") */
  browser: string;
  /** OS name (e.g. "macOS", "Windows", "iOS") */
  os: string;
  /** Coarse device class (e.g. "Desktop", "Mobile", "Tablet") */
  device: 'Desktop' | 'Mobile' | 'Tablet' | 'Unknown';
  /** True if this session matches the current request's session token */
  isCurrent: boolean;
}

/**
 * Parse a User-Agent string into a { browser, os, device } shape.
 *
 * Order matters: more-specific regexes first. Edge contains
 * "Chrome" in its UA; we check Edge first. ChromeOS contains
 * "Linux" + "Chrome" — the Chrome branch wins. We test the
 * uncommon ones (Edge, Firefox, Opera, Samsung) before Safari
 * because Safari's UA contains "like Gecko" which would
 * false-positive as Firefox.
 *
 * Known limitations: doesn't detect Brave / Arc / Vivaldi
 * (they ship generic Chrome UAs). If we ever need to
 * distinguish them, add the regexes here.
 */
export function parseUserAgent(ua: string | null | undefined): {
  browser: string;
  os: string;
  device: 'Desktop' | 'Mobile' | 'Tablet' | 'Unknown';
} {
  if (!ua) {
    return { browser: 'Unknown', os: 'Unknown', device: 'Unknown' };
  }
  // Device class first (iOS/Android tablets are mobile, but
  // an iPad with no "Mobile" in its UA is a tablet).
  const isTablet = /iPad|Tablet/.test(ua) || (/Android/.test(ua) && !/Mobile/.test(ua));
  const isMobile = /Mobile|iPhone|iPod|Android.*Mobile/.test(ua);
  const device: 'Desktop' | 'Mobile' | 'Tablet' | 'Unknown' = isTablet
    ? 'Tablet'
    : isMobile
    ? 'Mobile'
    : /Windows|Macintosh|Linux|X11|CrOS/.test(ua)
    ? 'Desktop'
    : 'Unknown';

  // Browser — order matters (most specific first).
  let browser = 'Unknown';
  if (/Edg\//.test(ua)) {
    browser = 'Edge';
  } else if (/OPR\/|Opera/.test(ua)) {
    browser = 'Opera';
  } else if (/SamsungBrowser/.test(ua)) {
    browser = 'Samsung Internet';
  } else if (/Firefox\//.test(ua)) {
    browser = 'Firefox';
  } else if (/Chrome\//.test(ua) && !/Chromium/.test(ua)) {
    browser = 'Chrome';
  } else if (/Safari\//.test(ua) && /Version\//.test(ua)) {
    browser = 'Safari';
  } else if (/curl\/|HTTPie|Postman|wget/.test(ua)) {
    browser = 'CLI / API client';
  }

  // OS — order matters (iOS first because "Mac OS X" is in
  // the iOS Safari UA too).
  let os = 'Unknown';
  if (/iPhone|iPad|iPod/.test(ua)) {
    os = 'iOS';
  } else if (/Android/.test(ua)) {
    os = 'Android';
  } else if (/Windows NT/.test(ua)) {
    os = 'Windows';
  } else if (/Macintosh|Mac OS X/.test(ua)) {
    os = 'macOS';
  } else if (/CrOS/.test(ua)) {
    os = 'ChromeOS';
  } else if (/Linux/.test(ua)) {
    os = 'Linux';
  }

  return { browser, os, device };
}

/**
 * Build a UI-friendly summary from a raw better-auth
 * session row. Pure function — no DB calls, no env access.
 * The caller passes `currentToken` (the session row's
 * `token` field, extracted from the signed session
 * cookie's first part) so we can mark the row that
 * matches.
 *
 * Why `token` and not `id`: better-auth's signed session
 * cookie is `<token>.<HMAC signature>` (per the
 * `setSignedCookie` call at better-auth's
 * cookies/index.mjs:127 — the value is `session.session.token`).
 * The `token` field of the session row is the first part
 * of the cookie. The `id` field is the row's primary key
 * (used internally for joins) but is NOT what's stored
 * in the cookie. So the "is this the current session?"
 * check compares against `token`, not `id`.
 *
 * Date fields accept Date | number | string. better-auth's
 * better-call API returns Dates in the typed response, but
 * those get JSON-serialized to ISO strings over the wire
 * (then re-hydrated by the response.json() call in the
 * route). Accepting the union keeps the helper compatible
 * with both shapes.
 */
export function summarizeSession(
  raw: {
    id: string;
    token: string;
    createdAt: Date | number | string;
    updatedAt?: Date | number | string | null;
    expiresAt: Date | number | string;
    ipAddress?: string | null;
    userAgent?: string | null;
  },
  currentToken: string | null
): SessionSummary {
  const createdAt = toEpochMs(raw.createdAt);
  const expiresAt = toEpochMs(raw.expiresAt);
  // better-auth doesn't have a "last active" column on the
  // session row. The closest signal is `updatedAt` (which
  // better-auth updates when the session is refreshed). We
  // fall back to createdAt for sessions that were never
  // refreshed (e.g. signed in 2 minutes ago, no API calls).
  const lastActiveAt = raw.updatedAt ? toEpochMs(raw.updatedAt) : createdAt;
  const { browser, os, device } = parseUserAgent(raw.userAgent ?? null);
  return {
    id: raw.id,
    token: raw.token,
    createdAt,
    expiresAt,
    lastActiveAt,
    ipAddress: raw.ipAddress ?? null,
    browser,
    os,
    device,
    isCurrent: currentToken !== null && raw.token === currentToken,
  };
}

/**
 * Format an epoch-ms timestamp as a relative-time string
 * suitable for the sessions list ("2 min ago", "yesterday",
 * "Mar 12", "2025-01-04"). Stable across timezones — we
 * use UTC for everything (the page is rendered server-side
 * in the Worker, the browser does no timezone math).
 *
 * The thresholds:
 *   < 60s          → "just now"
 *   < 60m          → "Nm ago"
 *   < 24h          → "Nh ago"
 *   < 48h          → "yesterday"
 *   < 7d           → "Nd ago"
 *   < 365d         → "Mon D"
 *   else           → "YYYY-MM-DD"
 */
export function formatRelativeTime(epochMs: number, now: number = Date.now()): string {
  const diffMs = now - epochMs;
  if (diffMs < 0) {
    // Clock skew or future-dated session (shouldn't happen
    // for sessions created on this server, but be safe).
    return 'just now';
  }
  const diffSec = Math.floor(diffMs / 1000);
  if (diffSec < 60) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} min ago`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}h ago`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay === 1) return 'yesterday';
  if (diffDay < 7) return `${diffDay}d ago`;
  const d = new Date(epochMs);
  const sameYear = new Date(now).getUTCFullYear() === d.getUTCFullYear();
  const monDay = `${MONTH_NAMES[d.getUTCMonth()]} ${d.getUTCDate()}`;
  if (sameYear) return monDay;
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

const MONTH_NAMES = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

/**
 * Best-effort: extract the current request's session
 * token from a Cookie header. better-auth sets the
 * session cookie as `<cookiePrefix>.session_token=<token>`
 * where cookiePrefix defaults to "tidy" (per the H1a
 * config). The cookieCache also sets a separate
 * `<prefix>.session_data` cookie with the cached
 * user/session shape — we skip that one (it doesn't
 * contain the live session token).
 *
 * Cookie name format: better-auth's `createCookie`
 * helper builds the name as `${prefix}.${cookieName}`
 * (with a DOT separator, not an underscore). The default
 * prefix is "better-auth"; Tidy's `auth.ts` sets
 * `cookiePrefix: 'tidy'`, so the cookie is `tidy.session_token`.
 * The H1e helper originally had the wrong separator
 * (underscore instead of dot) — the live-verify caught
 * it when the THIS DEVICE badge failed to appear on the
 * current session row.
 *
 * We also accept the legacy `<prefix>_session_token=<token>`
 * form (with an underscore) for older better-auth configs
 * or hand-rolled cookies that don't follow the dot
 * convention. The legacy form is checked second so the
 * canonical dot form wins when both are present.
 */
export function extractSessionToken(cookieHeader: string | null, cookiePrefix = 'tidy'): string | null {
  if (!cookieHeader) return null;
  // Canonical (dot separator) + legacy (underscore separator)
  // forms. The token in the value can be URL-encoded; we
  // pass the raw value back to the caller (the caller
  // already has the raw token from the server side, so
  // URL-decoding isn't needed for matching).
  const candidates = [
    `${cookiePrefix}.session_token=`,
    `${cookiePrefix}.session=`,
    `${cookiePrefix}_session_token=`,
    `${cookiePrefix}_session=`,
  ];
  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim();
    for (const target of candidates) {
      if (trimmed.startsWith(target)) {
        return trimmed.slice(target.length);
      }
    }
  }
  return null;
}

/**
 * Coerce a Date / number / ISO-string to epoch ms.
 * better-auth's API returns Date objects at the type
 * level; the JSON-serialized wire shape is an ISO string.
 * The Drizzle queries return numbers. We accept all three
 * via the same code path.
 */
function toEpochMs(d: Date | number | string | null | undefined): number {
  if (d === null || d === undefined) return 0;
  if (typeof d === 'number') return d;
  if (typeof d === 'string') {
    const ms = Date.parse(d);
    return Number.isNaN(ms) ? 0 : ms;
  }
  return d.getTime();
}
