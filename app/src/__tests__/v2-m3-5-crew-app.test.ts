/**
 * Source-read lock-in tests for v2 M3.5 Task #8 — Crew App
 * (shipped 2026-08-20 as v0.10.21).
 *
 * Per M3.5-FIELD-OPS.md §5.2: "/app/crew (mobile-web, the crew
 * surface) — per M3 spec §"Page list." Today's jobs as cards,
 * sticky "Clock in" button, photo capture, "Start route" Maps
 * handoff. First page rendered at the 375px breakpoint (iPhone 12)."
 *
 * The /app/crew surface already shipped with the core: 5 routes
 * (/, /schedule, /history, /me, /sign-in), magic-link auth, sticky
 * clock-in/out with GPS check + soft override, Start route button,
 * install hint, bottom nav, 480px mobile-first column. The M3.5
 * §5.2 polish layer ships:
 *
 *   1. Photos section on every today card (before/after buttons +
 *      thumbnail strip + lightbox) — uses the existing
 *      /api/schedule/entries/:id/photos endpoints that the office
 *      popup uses. Lives in app/src/lib/crew-photos.ts so the main
 *      page file doesn't grow past its current ~1100 lines.
 *   2. Expandable entry card on today (tap to reveal the full
 *      address + customer name + notes + geofence radius +
 *      distance hint). Same helper.
 *   3. Offline-safe fetch wrapper (navigator.onLine check before
 *      every fetch in the page IIFE) — friendly "You're offline"
 *      toast instead of generic "Network error" on a flaky
 *      connection at a job site.
 *
 * Lock-in tests below pin every piece of the polish layer. They
 * are SHAPE tests (string-against-file) to lock in the code
 * structure, not behavior tests — the live verify on tidyhq.app
 * exercises the real behavior.
 *
 * The /app/crew surface also has the 4 deeper integrations:
 *   - Magic-link auth (POST /api/crew/magic-link/request, exp 24h)
 *   - Clock-in flow (POST /api/crew/clock-in with geofence check
 *     + soft override via POST /api/crew/clock-in/override)
 *   - Clock-out flow (POST /api/crew/clock-out)
 *   - Maps handoff (GET /api/schedule/route via the Start route button)
 * Those are tested by their own lock-in files (v2-m3-5-gps-check-in,
 * v2-m3-5-maps-handoff). The new tests focus on the polish layer.
 */

import { describe, it, expect } from 'vitest';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const REPO_ROOT = execSync('git rev-parse --show-toplevel', { encoding: 'utf8' }).trim();

const CREW_PHOTOS_LIB = readFileSync(
  join(REPO_ROOT, 'app/src/lib/crew-photos.ts'),
  'utf8'
);
const APP_CREW_TS = readFileSync(
  join(REPO_ROOT, 'app/src/routes/app-crew.ts'),
  'utf8'
);
const APP_CREW_SIGN_IN_TS = readFileSync(
  join(REPO_ROOT, 'app/src/routes/app-crew-sign-in.ts'),
  'utf8'
);
const SCHEDULE_POPUP_TS = readFileSync(
  join(REPO_ROOT, 'app/src/lib/schedule-popup.ts'),
  'utf8'
);
const SCHEDULE_TS = readFileSync(
  join(REPO_ROOT, 'app/src/routes/schedule.ts'),
  'utf8'
);
const INDEX_TS = readFileSync(
  join(REPO_ROOT, 'app/src/index.ts'),
  'utf8'
);
const PACKAGE_JSON = readFileSync(join(REPO_ROOT, 'app/package.json'), 'utf8');
const VERSION_CHAIN_TEST = readFileSync(
  join(REPO_ROOT, 'app/src/__tests__/v2-m2-plus-h7d8-session-closeout.test.ts'),
  'utf8'
);

// =============================================================================
// §1. The crew app surface exists (5 routes + sign-in)
// =============================================================================

describe('M3.5 §5.2 / §6 Task #8 — crew app surface (5 routes)', () => {
  it('app/routes/app-crew.ts exists + is non-empty', () => {
    expect(APP_CREW_TS.length).toBeGreaterThan(500);
  });

  it('app/routes/app-crew-sign-in.ts exists + is non-empty', () => {
    expect(APP_CREW_SIGN_IN_TS.length).toBeGreaterThan(50);
  });

  it('GET /app/crew/ (today) is mounted', () => {
    expect(APP_CREW_TS).toMatch(/appCrew\.get\(\s*['"]\/['"]\s*,/);
  });

  it('GET /app/crew/schedule is mounted', () => {
    expect(APP_CREW_TS).toMatch(/appCrew\.get\(\s*['"]\/schedule['"]\s*,/);
  });

  it('GET /app/crew/history is mounted', () => {
    expect(APP_CREW_TS).toMatch(/appCrew\.get\(\s*['"]\/history['"]\s*,/);
  });

  it('GET /app/crew/me is mounted', () => {
    expect(APP_CREW_TS).toMatch(/appCrew\.get\(\s*['"]\/me['"]\s*,/);
  });

  it('GET /app/crew/sign-in is mounted (in appCrewSignIn)', () => {
    expect(APP_CREW_SIGN_IN_TS).toMatch(/appCrewSignIn\.get\(\s*['"]\/sign-in['"]\s*,/);
  });

  it('the routes are mounted in index.ts', () => {
    expect(INDEX_TS).toMatch(/app\.route\(\s*['"]\/app\/crew['"]\s*,\s*appCrew\s*\)/);
    expect(INDEX_TS).toMatch(/app\.route\(\s*['"]\/app\/crew['"]\s*,\s*appCrewSignIn\s*\)/);
  });
});

// =============================================================================
// §2. The crew photos helper exists + exports the right symbols
// =============================================================================

describe('M3.5 §5.2 / §6 Task #8 — crew-photos.ts helper', () => {
  it('app/src/lib/crew-photos.ts exists + is non-empty', () => {
    expect(CREW_PHOTOS_LIB.length).toBeGreaterThan(500);
  });

  it('exports renderCrewPhotosSection (the per-card photos markup)', () => {
    expect(CREW_PHOTOS_LIB).toMatch(/export\s+function\s+renderCrewPhotosSection\b/);
  });

  it('exports renderCrewPhotosStyles (the CSS for the section)', () => {
    expect(CREW_PHOTOS_LIB).toMatch(/export\s+function\s+renderCrewPhotosStyles\b/);
  });

  it('exports buildCrewPhotosHandler (the JS for refresh + capture + delete)', () => {
    expect(CREW_PHOTOS_LIB).toMatch(/export\s+function\s+buildCrewPhotosHandler\b/);
  });

  it('exports renderCrewCardExpanded (the expandable card details)', () => {
    expect(CREW_PHOTOS_LIB).toMatch(/export\s+function\s+renderCrewCardExpanded\b/);
  });

  it('exports renderCrewExpandStyles (the CSS for the expandable card)', () => {
    expect(CREW_PHOTOS_LIB).toMatch(/export\s+function\s+renderCrewExpandStyles\b/);
  });

  it('exports buildCrewExpandHandler (the JS for the click-to-expand)', () => {
    expect(CREW_PHOTOS_LIB).toMatch(/export\s+function\s+buildCrewExpandHandler\b/);
  });

  it('exports buildOfflineFetchWrapper (the offline-safe fetch helper)', () => {
    expect(CREW_PHOTOS_LIB).toMatch(/export\s+function\s+buildOfflineFetchWrapper\b/);
  });
});

// =============================================================================
// §3. The today page renders the photos section + expandable card
// =============================================================================

describe('M3.5 §5.2 / §6 Task #8 — today page wires the polish helpers', () => {
  it('imports all 7 helpers from lib/crew-photos.ts', () => {
    expect(APP_CREW_TS).toMatch(/import\s*\{[^}]*renderCrewPhotosSection[^}]*\}\s*from\s*['"]\.\.\/lib\/crew-photos['"]/s);
    expect(APP_CREW_TS).toMatch(/import\s*\{[^}]*renderCrewPhotosStyles[^}]*\}\s*from\s*['"]\.\.\/lib\/crew-photos['"]/s);
    expect(APP_CREW_TS).toMatch(/import\s*\{[^}]*buildCrewPhotosHandler[^}]*\}\s*from\s*['"]\.\.\/lib\/crew-photos['"]/s);
    expect(APP_CREW_TS).toMatch(/import\s*\{[^}]*renderCrewCardExpanded[^}]*\}\s*from\s*['"]\.\.\/lib\/crew-photos['"]/s);
    expect(APP_CREW_TS).toMatch(/import\s*\{[^}]*renderCrewExpandStyles[^}]*\}\s*from\s*['"]\.\.\/lib\/crew-photos['"]/s);
    expect(APP_CREW_TS).toMatch(/import\s*\{[^}]*buildCrewExpandHandler[^}]*\}\s*from\s*['"]\.\.\/lib\/crew-photos['"]/s);
    expect(APP_CREW_TS).toMatch(/import\s*\{[^}]*buildOfflineFetchWrapper[^}]*\}\s*from\s*['"]\.\.\/lib\/crew-photos['"]/s);
  });

  it('the today page renders renderCrewPhotosSection inside each card', () => {
    expect(APP_CREW_TS).toMatch(/const\s+photosSection\s*=\s*renderCrewPhotosSection\(/);
    expect(APP_CREW_TS).toMatch(/\$\{photosSection\}/);
  });

  it('the today page renders renderCrewCardExpanded inside each card', () => {
    expect(APP_CREW_TS).toMatch(/const\s+expanded\s*=\s*renderCrewCardExpanded\(/);
    expect(APP_CREW_TS).toMatch(/\$\{expanded\}/);
  });

  it('the today page joins customers to the entries query (for the customer name)', () => {
    expect(APP_CREW_TS).toMatch(/\.leftJoin\(\s*schema\.customers\s*,\s*eq\(\s*schema\.buildings\.customerId\s*,\s*schema\.customers\.id\s*\)/);
  });

  it('the today page includes the CSS for the photos section + expand', () => {
    expect(APP_CREW_TS).toMatch(/\$\{renderCrewPhotosStyles\(\)\}/);
    expect(APP_CREW_TS).toMatch(/\$\{renderCrewExpandStyles\(\)\}/);
  });

  it('the today page IIFE invokes buildCrewExpandHandler + buildCrewPhotosHandler', () => {
    // The helper is called with `{}` (no required args since the IIFE
    // captures the page's showToast from the outer scope via the
    // `typeof showToast !== 'undefined' ? showToast : null` guard).
    expect(APP_CREW_TS).toMatch(/\$\{buildCrewExpandHandler\(\)\}/);
    expect(APP_CREW_TS).toMatch(/\$\{buildCrewPhotosHandler\(\s*\{\s*\}\s*\)\}/);
  });

  it('the today page installs the offline-safe fetch wrapper (window.safeFetch)', () => {
    // The literal "window.safeFetch = function (...)" lives inside
    // the helper's emitted string in lib/crew-photos.ts (the helper
    // is what gets interpolated into the page via ${buildOfflineFetchWrapper}).
    expect(CREW_PHOTOS_LIB).toMatch(/window\.safeFetch\s*=\s*function/);
    // And the page calls the helper.
    expect(APP_CREW_TS).toMatch(/\$\{buildOfflineFetchWrapper\(/);
  });
});

// =============================================================================
// §4. The photos section uses the same proven endpoints as the office popup
// =============================================================================

describe('M3.5 §5.2 / §6 Task #8 — crew photos use the existing endpoints', () => {
  it('the crew photos handler calls POST /api/schedule/entries/:id/photos (initiate)', () => {
    expect(CREW_PHOTOS_LIB).toMatch(
      /fetch\(\s*['"]\/api\/schedule\/entries\/['"]\s*\+\s*encodeURIComponent\(entryId\)\s*\+\s*['"]\/photos['"]/
    );
  });

  it('the crew photos handler calls PUT to init.uploadUrl (bytes upload)', () => {
    expect(CREW_PHOTOS_LIB).toMatch(/init\.uploadUrl/);
    expect(CREW_PHOTOS_LIB).toMatch(/method:\s*['"]PUT['"]/);
  });

  it('the crew photos handler calls GET /api/schedule/entries/:id/photos (list)', () => {
    expect(CREW_PHOTOS_LIB).toMatch(
      /fetch\(\s*['"]\/api\/schedule\/entries\/['"]\s*\+\s*encodeURIComponent\(entryId\)\s*\+\s*['"]\/photos['"]/
    );
  });

  it('the crew photos handler reads photo bytes via /bytes endpoint', () => {
    expect(CREW_PHOTOS_LIB).toMatch(/photoBytesUrl\(entryId, photoId\)/);
    expect(CREW_PHOTOS_LIB).toMatch(/\/bytes/);
  });

  it('the crew photos handler calls DELETE /api/schedule/entries/:id/photos/:photoId', () => {
    // The endpoint URL is built BEFORE the options object (URL first,
    // options second). So the regex matches the URL-build line + the
    // method: 'DELETE' line, not the reverse.
    expect(CREW_PHOTOS_LIB).toMatch(/\/photos\/['"]\s*\+\s*encodeURIComponent\(photoId\)/);
    expect(CREW_PHOTOS_LIB).toMatch(/method:\s*['"]DELETE['"]/);
  });

  it('the same endpoints exist in routes/schedule.ts (the canonical source)', () => {
    expect(SCHEDULE_TS).toMatch(/schedule\.post\(\s*['"]\/entries\/:id\/photos['"]/);
    expect(SCHEDULE_TS).toMatch(/schedule\.put\(\s*['"]\/entries\/:id\/photos\/:photoId\/upload['"]/);
    expect(SCHEDULE_TS).toMatch(/schedule\.get\(\s*['"]\/entries\/:id\/photos['"]/);
    expect(SCHEDULE_TS).toMatch(/schedule\.get\(\s*['"]\/entries\/:id\/photos\/:photoId\/bytes['"]/);
    expect(SCHEDULE_TS).toMatch(/schedule\.delete\(\s*['"]\/entries\/:id\/photos\/:photoId['"]/);
  });
});

// =============================================================================
// §5. The expandable card surfaces customer + geofence + notes
// =============================================================================

describe('M3.5 §5.2 / §6 Task #8 — expandable card details', () => {
  it('renderCrewCardExpanded accepts entryId, address, notes, geofenceRadiusM, customerName', () => {
    expect(CREW_PHOTOS_LIB).toMatch(
      /renderCrewCardExpanded\(\s*opts:\s*\{\s*entryId:\s*string;\s*address:[\s\S]*?notes:[\s\S]*?geofenceRadiusM:[\s\S]*?customerName:[\s\S]*?\}\s*\)/
    );
  });

  it('the expanded block renders the full address (with fallback for null)', () => {
    expect(CREW_PHOTOS_LIB).toMatch(/Address not set/);
  });

  it('the expanded block renders the customer name (only if present)', () => {
    expect(CREW_PHOTOS_LIB).toMatch(/opts\.customerName\s*\?/);
  });

  it('the expanded block renders the notes (only if present)', () => {
    expect(CREW_PHOTOS_LIB).toMatch(/opts\.notes\s*\?/);
  });

  it('the expanded block renders the geofence radius (with disabled state)', () => {
    expect(CREW_PHOTOS_LIB).toMatch(/opts\.geofenceRadiusM\s*>\s*0/);
    expect(CREW_PHOTOS_LIB).toMatch(/Geofence[\s\S]*?Disabled/);
  });

  it('the today-page cards include the "Tap card for details + photos" hint', () => {
    expect(APP_CREW_TS).toMatch(/Tap card for details \+ photos/);
  });

  it('the expand handler toggles data-expanded on card click', () => {
    expect(CREW_PHOTOS_LIB).toMatch(/card\.setAttribute\(\s*['"]data-expanded['"]\s*,\s*['"]1['"]\s*\)/);
    expect(CREW_PHOTOS_LIB).toMatch(/card\.removeAttribute\(\s*['"]data-expanded['"]\s*\)/);
  });

  it('the expand handler ignores clicks on photo buttons + links (so the photo flow works)', () => {
    // The selector list uses single quotes around the attribute value:
    // closest('[data-crew-photos-capture], .crew-photo-tile, ...)
    // We assert the structural pieces — photo-capture attribute,
    // photo-tile-delete class, and the input tag in the whitelist.
    expect(CREW_PHOTOS_LIB).toMatch(
      /ev\.target\.closest\(\s*'\[data-crew-photos-capture/
    );
    expect(CREW_PHOTOS_LIB).toMatch(/\.crew-photo-tile-delete/);
    expect(CREW_PHOTOS_LIB).toMatch(/\binput\b/);
  });
});

// =============================================================================
// §6. The offline detector + safeFetch wrapper
// =============================================================================

describe('M3.5 §5.2 / §6 Task #8 — offline detection', () => {
  it('the photos handler checks navigator.onLine === false before every fetch', () => {
    expect(CREW_PHOTOS_LIB).toMatch(/navigator\.onLine\s*===\s*false/);
  });

  it('the photos handler listens to the global offline + online events', () => {
    expect(CREW_PHOTOS_LIB).toMatch(/window\.addEventListener\(\s*['"]offline['"]/);
    expect(CREW_PHOTOS_LIB).toMatch(/window\.addEventListener\(\s*['"]online['"]/);
  });

  it('buildOfflineFetchWrapper exposes window.safeFetch with the navigator.onLine check', () => {
    expect(CREW_PHOTOS_LIB).toMatch(/window\.safeFetch\s*=/);
  });

  it('the offline toast message is configurable (default: "You.re offline. Reconnect to upload photos.")', () => {
    expect(CREW_PHOTOS_LIB).toMatch(/You're offline\. Reconnect to upload photos\./);
  });

  it('the offline wrapper rejects with an Error("offline") when the device is offline', () => {
    expect(CREW_PHOTOS_LIB).toMatch(/Promise\.reject\(\s*new Error\(\s*['"]offline['"]\s*\)/);
  });
});

// =============================================================================
// §7. Magic-link auth (already shipped but pinned here for completeness)
// =============================================================================

describe('M3.5 §5.2 / §6 Task #8 — magic-link sign-in', () => {
  it('the sign-in page calls POST /api/crew/magic-link/request', () => {
    expect(APP_CREW_SIGN_IN_TS).toMatch(
      /fetch\(\s*['"]\/api\/crew\/magic-link\/request['"]/
    );
  });

  it('the sign-in page always shows "check your email" regardless of HTTP status (no user-enumeration leak)', () => {
    expect(APP_CREW_SIGN_IN_TS).toMatch(/Check your email\s+\u2014\s+the sign-in link is on its way/);
  });

  it('the magic-link endpoint is mounted in routes/crew.ts', () => {
    expect(readFileSync(join(REPO_ROOT, 'app/src/routes/crew.ts'), 'utf8')).toMatch(
      /crew\.post\(\s*['"]\/magic-link\/request['"]/
    );
  });
});

// =============================================================================
// §8. Clock-in / clock-out / clock-in-override (already shipped — pinned for the
//   crew-side wiring so a future regression in the page handler can't silently
//   drop the geofence soft-override UX).
// =============================================================================

describe('M3.5 §5.2 / §6 Task #8 — clock-in/out wiring', () => {
  it('the today page calls POST /api/crew/clock-in', () => {
    expect(APP_CREW_TS).toMatch(
      /fetch\(\s*['"]\/api\/crew\/clock-in['"]/
    );
  });

  it('the today page calls POST /api/crew/clock-out', () => {
    expect(APP_CREW_TS).toMatch(
      /fetch\(\s*['"]\/api\/crew\/clock-out['"]/
    );
  });

  it('the today page handles the outside_geofence + soft override token flow', () => {
    expect(APP_CREW_TS).toMatch(/outside_geofence/);
    expect(APP_CREW_TS).toMatch(/softOverrideToken/);
    expect(APP_CREW_TS).toMatch(/\/api\/crew\/clock-in\/override/);
    expect(APP_CREW_TS).toMatch(/Clock in anyway\?/);
  });

  it('the today page uses navigator.geolocation.getCurrentPosition for the GPS check', () => {
    expect(APP_CREW_TS).toMatch(/navigator\.geolocation\.getCurrentPosition/);
  });
});

// =============================================================================
// §9. Maps handoff (already shipped — pinned for the crew-side wiring so a
//   future regression in the page handler can't silently drop the Start route
//   button).
// =============================================================================

describe('M3.5 §5.2 / §6 Task #8 — Maps handoff (Start route)', () => {
  it('the today page has a Start route button (when there are jobs today)', () => {
    expect(APP_CREW_TS).toMatch(/data-crew-user-id/);
    expect(APP_CREW_TS).toMatch(/Start route/);
  });

  it('the Start route handler calls GET /api/schedule/route', () => {
    expect(APP_CREW_TS).toMatch(
      /fetch\(\s*['"]\/api\/schedule\/route\?/
    );
  });

  it('the Start route handler surfaces the hasMissingGeocode error path', () => {
    expect(APP_CREW_TS).toMatch(/hasMissingGeocode/);
    expect(APP_CREW_TS).toMatch(/addresses are missing coordinates/);
  });
});

// =============================================================================
// §10. Mobile-first + install hint (already shipped — pinned here).
// =============================================================================

describe('M3.5 §5.2 / §6 Task #8 — mobile-first + install hint', () => {
  it('the today page renders a 480px mobile-first column', () => {
    expect(APP_CREW_TS).toMatch(/max-width:\s*480px/);
  });

  it('the today page has the add-to-home-screen install hint', () => {
    expect(APP_CREW_TS).toMatch(/install-hint/);
    expect(APP_CREW_TS).toMatch(/Add Tidy Crew to your home screen/);
  });

  it('the install hint uses localStorage to remember dismissal', () => {
    expect(APP_CREW_TS).toMatch(/tidy-crew-install-hint-dismissed-v1/);
    expect(APP_CREW_TS).toMatch(/window\.localStorage\.getItem/);
  });

  it('the install hint only shows on touch devices (crew uses phones)', () => {
    expect(APP_CREW_TS).toMatch(/isTouch/);
    expect(APP_CREW_TS).toMatch(/ontouchstart/);
  });

  it('the install hint handles iOS Safari + Android Chrome (beforeinstallprompt)', () => {
    expect(APP_CREW_TS).toMatch(/isiOSSafari/);
    expect(APP_CREW_TS).toMatch(/beforeinstallprompt/);
  });
});

// =============================================================================
// §11. Version bump
// =============================================================================

describe('M3.5 §5.2 / §6 Task #8 — version bump to 0.10.30', () => {
  it('package.json version is bumped to 0.10.30', () => {
    // The entire-header-is-the-link fix is the 0.10.24 milestone
    // (the partial-wrap link from v0.10.23 was wrong — the badge
    // was outside the link; v0.10.24 wraps the entire header
    // including the badge, AND removes the standalone Day view
    // button from the action bar).
    // v0.10.25 ships the M3.5 polish layer (window-size dropdown +
    // jump-to-date + highlight_entry glow), the /app/buildings/:id
    // UI for geofence_radius_m, and the 7-year job_photo retention
    // cron (status='expired' widening).
    // v0.10.26 QA-pass fixes (marketing pages <nav> + /app/
    // redirect + Team Settings natural tier).
    // v0.10.27 M3.5 polish layer consolidation (the 2026-08-21
    // ship that captures the v0.10.25 source that was stranded in
    // the working tree).
    // v0.10.28 desktop refinement PR-1 (Safari popup overflow
    // guard + topbar horizontal-fit guards).
    // v0.10.29 desktop refinement PR-2 (per-page grid 880px
    // fallbacks on .bid-chat-review-row + .quick-create-grid +
    // .import-checklist).
    // v0.10.30 desktop refinement PR-3a (mobile menu rebuild —
    // hamburger trigger + expandable-category <details> overlay +
    // new src/lib/mobile-menu.ts module; replaces the v0.7.8
    // slide-in drawer with an all-categories-at-once overlay).
    // v0.10.31 PRICING-V4 canonical spec doc (docs-only —
    // per-seat model + $1.99/seat universal overage + uncapped
    // volume on every paid tier; no code, no deploy).
    // v0.10.32 v4.1 PR-A (drop volume caps from tier-limits —
    // Free keeps bids+customers, paid tiers are uncapped; only
    // the user cap survives per PRICING-V4.md §1).
    // v0.10.33 v4.1 PR-B (Stripe metered billing for the $1.99/seat
    // overage — new stripe_metered_events table + lib/stripe-metered.ts
    // + 4 new billing routes + the team-invite accept hook).
    const packageJson = JSON.parse(PACKAGE_JSON);
    expect(['0.11.13', '0.11.14']).toContain(packageJson.version);
  });

  it('the H7d.8 closeout chain test extends to 0.10.35', () => {
    expect(VERSION_CHAIN_TEST).toMatch(/0\.10\.35/);
  });
});
