/**
 * Tests for the trial countdown banner (v0.8, week 7).
 *
 * The banner is rendered by `renderTrialBanner(trial)` in src/lib/page.ts.
 * The only piece with non-trivial logic is the human-readable countdown
 * string (e.g. "7 days remaining" vs "ends in 3 hours"). Extracting the
 * pure formatter keeps the renderShell side effect-free and the count
 * message locked-in for design QA.
 */
import { describe, it, expect } from 'vitest';
import { formatTrialCountdownMessage, renderTrialBanner, renderShell, APP_TOPNAV } from '../page';

describe('formatTrialCountdownMessage', () => {
  it('shows N days remaining when daysRemaining >= 2', () => {
    expect(formatTrialCountdownMessage(14, 0)).toBe('14 days remaining');
    expect(formatTrialCountdownMessage(7, 12)).toBe('7 days remaining');
    expect(formatTrialCountdownMessage(2, 23)).toBe('2 days remaining');
  });

  it('shows "1 day remaining" when daysRemaining == 1', () => {
    expect(formatTrialCountdownMessage(1, 23)).toBe('1 day remaining');
    expect(formatTrialCountdownMessage(1, 0)).toBe('1 day remaining');
  });

  it('shows "ends in N hours" when daysRemaining == 0 and hoursRemaining > 1', () => {
    expect(formatTrialCountdownMessage(0, 23)).toBe('ends in 23 hours');
    expect(formatTrialCountdownMessage(0, 2)).toBe('ends in 2 hours');
  });

  it('shows "ends in 1 hour" (singular) when hoursRemaining == 1', () => {
    expect(formatTrialCountdownMessage(0, 1)).toBe('ends in 1 hour');
  });

  it('shows "ends today" when 0 days and 0 hours', () => {
    expect(formatTrialCountdownMessage(0, 0)).toBe('ends today');
  });
});

describe('renderTrialBanner', () => {
  it('renders an amber-bordered banner with the trial pill and message', () => {
    const html = renderTrialBanner({
      isActive: true,
      tier: 'business',
      trialEndsAt: Date.now() + 7 * 24 * 60 * 60 * 1000,
      trialConvertedAt: null,
      daysRemaining: 7,
      hoursRemaining: 0,
    });
    expect(html).toContain('trial-banner');
    expect(html).toContain('TRIAL');
    expect(html).toContain('7 days remaining');
    expect(html).toContain('Business');
  });

  it('includes the trialEndsAt epoch ms in a data attribute (for the future JS countdown)', () => {
    const endsAt = 1_234_567_890_000;
    const html = renderTrialBanner({
      isActive: true,
      tier: 'business',
      trialEndsAt: endsAt,
      trialConvertedAt: null,
      daysRemaining: 1,
      hoursRemaining: 0,
    });
    expect(html).toContain(`data-trial-ends-at="${endsAt}"`);
    expect(html).toContain('data-trial="active"');
  });

  it('omits the "ends today" / hours path when days > 0', () => {
    const html = renderTrialBanner({
      isActive: true,
      tier: 'business',
      trialEndsAt: Date.now() + 3 * 24 * 60 * 60 * 1000,
      trialConvertedAt: null,
      daysRemaining: 3,
      hoursRemaining: 5,
    });
    expect(html).toContain('3 days remaining');
    expect(html).not.toContain('ends in');
  });

  // v0.9.1 — banner now reads trial.tier instead of hardcoding "Business".
  // An org manually promoted to corporate (TidySuite comp, early-access
  // promo, etc.) should see "Corporate", not "Business".
  it('uses the actual tier name (Corporate) — not a hardcoded "Business"', () => {
    const html = renderTrialBanner({
      isActive: true,
      tier: 'corporate',
      trialEndsAt: Date.now() + 7 * 24 * 60 * 60 * 1000,
      trialConvertedAt: null,
      daysRemaining: 7,
      hoursRemaining: 0,
    });
    expect(html).toContain('Corporate');
    expect(html).not.toContain('Business trial');
  });

  it('renders the Pro tier name for Pro-tier trials', () => {
    const html = renderTrialBanner({
      isActive: true,
      tier: 'pro',
      trialEndsAt: Date.now() + 3 * 24 * 60 * 60 * 1000,
      trialConvertedAt: null,
      daysRemaining: 3,
      hoursRemaining: 0,
    });
    expect(html).toContain('Pro');
  });

  it('renders the Solo tier name for Solo-tier trials', () => {
    const html = renderTrialBanner({
      isActive: true,
      tier: 'solo',
      trialEndsAt: Date.now() + 3 * 24 * 60 * 60 * 1000,
      trialConvertedAt: null,
      daysRemaining: 3,
      hoursRemaining: 0,
    });
    expect(html).toContain('Solo');
  });
});

/**
 * Tests for the §21 topbar hamburger menu (v0.9.1).
 *
 * The 5 topbar items (org picker, Profile, Settings, Concierge, Sign out)
 * collapse into a single 36x36 button + cream-card popup. The org picker
 * only renders inside the popup when the user has more than 1 org.
 */
describe('renderShell — topbar hamburger (signed-in)', () => {
  const baseUser = {
    id: 'user_1',
    email: 'mo@acmecleaning.com',
    name: 'Mo Owner',
    image: null,
  };

  it('renders the hamburger button + popup for signed-in users', () => {
    const html = renderShell({
      title: 'Dashboard',
      body: '<p>hi</p>',
      env: 'signed-in',
      user: baseUser,
      orgs: [{ id: 'org_a', name: 'Acme Cleaning Co.', role: 'owner', isActive: true }],
    });
    expect(html).toContain('class="topbar-hamburger"');
    expect(html).toContain('aria-label="Open menu"');
    expect(html).toContain('aria-controls="topbar-menu"');
    expect(html).toContain('id="topbar-menu"');
    expect(html).toContain('role="menu"');
    // The popup starts hidden — the JS toggles it on hamburger click.
    expect(html).toMatch(/<div class="topbar-menu"[^>]*\bhidden\b/);
  });

  it('omits the org-switcher section for single-org users', () => {
    const html = renderShell({
      title: 'Dashboard',
      body: '<p>hi</p>',
      env: 'signed-in',
      user: baseUser,
      orgs: [{ id: 'org_a', name: 'Acme Cleaning Co.', role: 'owner', isActive: true }],
    });
    // Section 1 (org switcher) is not rendered for single-org users.
    expect(html).not.toContain('Switch organization');
    // The 3 quick links are still present.
    expect(html).toContain('href="/app/profile"');
    expect(html).toContain('href="/app/org-settings"');
    expect(html).toContain('href="/app/concierge"');
    // Sign out is present, with the danger class.
    expect(html).toContain('data-action="sign-out"');
    expect(html).toContain('class="topbar-menu-item danger"');
  });

  it('renders the org-switcher section for multi-org users', () => {
    const html = renderShell({
      title: 'Dashboard',
      body: '<p>hi</p>',
      env: 'signed-in',
      user: baseUser,
      orgs: [
        { id: 'org_a', name: 'Acme Cleaning Co.', role: 'owner', isActive: true },
        { id: 'org_b', name: 'Tower Office Group', role: 'admin', isActive: false },
      ],
    });
    // Section 1 label appears.
    expect(html).toContain('Switch organization');
    // Both orgs are listed, with the active one marked.
    expect(html).toContain('data-org-id="org_a"');
    expect(html).toContain('data-org-id="org_b"');
    expect(html).toMatch(/class="org-menu-item active"[^>]*data-org-id="org_a"/);
  });

  it('does not render the hamburger for signed-out users (renders the Back link instead)', () => {
    const html = renderShell({
      title: 'Sign in',
      body: '<p>sign in form</p>',
      env: 'signed-out',
      user: null,
    });
    expect(html).not.toContain('class="topbar-hamburger"');
    expect(html).not.toContain('id="topbar-menu"');
    expect(html).toContain('href="/"');
  });
});

describe('renderShell — bfcache bypass for state-changing navigations (PR fix)', () => {
  // The bfcache stores the FULL page state on top-level
  // navigations; on the next visit to the same URL the browser
  // restores the cached HTML instead of fetching fresh. Cache-
  // Control: no-store does NOT fully prevent this for top-level
  // navigations in Chrome + Safari. The fix is to append ?b=<ts>
  // to every state-changing navigation so the bfcache key is
  // unique and the browser fetches fresh. Locked 2026-08-11
  // after the user reported "the page is one render behind" on
  // Save / Cancel / Logout clicks.
  const opts: Parameters<typeof renderShell>[0] = {
    title: 'Tidy',
    body: '<main id="main-content"></main>',
    env: 'signed-in',
    user: { id: 'u', email: 'm@m', name: 'M', image: null } as any,
    orgs: [],
    topnav: APP_TOPNAV,
    currentPath: '/app',
  };
  const html = renderShell(opts);

  it('defines a bust() helper that appends ?b=<ts> to any URL', () => {
    expect(html).toMatch(/function bust\(url\)/);
  });

  it('sign-out navigates via bust(\'/\') (was bust(\'/?b=ts\') — normalized)', () => {
    expect(html).toMatch(/window\.location\.href\s*=\s*bust\(['"]\/['"]\)/);
  });

  it('includes a delegated click handler for <a href="/app..."> state-change links', () => {
    // The handler intercepts Edit-dashboard, back-to-sign-in, and
    // Refresh-after-5xx links. Modifier keys (cmd/ctrl) are
    // excluded so middle-click opens a clean URL in a new tab.
    expect(html).toContain("a[href]");
    expect(html).toContain("'/app?edit='");
    // Modifier-key guard
    expect(html).toMatch(/metaKey\s*\|\|\s*ev\.ctrlKey/);
  });

  it('every state-changing JS navigation uses ?b=<ts> cache-buster', () => {
    // The dashboard Save + Cancel handlers in app.ts use
    // '?b=' + Date.now() on their window.location.href. The
    // post-signup redirect uses '?b=' + Date.now() on its
    // window.location.replace. All three must be present.
    // (Tested by reading the source file — renderShell doesn't
    // own these navigations, app.ts does.)
    const fs = require('fs');
    const appTs = fs.readFileSync(
      require('path').join(__dirname, '..', '..', 'routes', 'app.ts'),
      'utf8',
    );
    const bustCount = (appTs.match(/window\.location\.[a-z]+\s*[=\(].*?\?b='/g) || []).length;
    // Save, Cancel, post-signup redirect = 3 navigations.
    expect(bustCount).toBeGreaterThanOrEqual(3);
  });
});

describe('dashboard edit-mode — beforeunload listener removal (PR 4b follow-up)', () => {
  // The beforeunload guard against accidental navigation
  // (back button, closing the tab) was originally registered
  // as an anonymous addEventListener handler. The Save +
  // Cancel flows tried to drop it by setting
  // window.onbeforeunload = null, but that only nulls the
  // LEGACY property — the addEventListener handler was still
  // attached, so Chrome's "Leave site? Changes you made may
  // not be saved." popup fired on every post-save navigation.
  // Locked 2026-08-11 after the user reported the popup on
  // Save. The fix: name the handler so removeEventListener
  // can unregister it.
  const fs = require('fs');
  const path = require('path');
  const appTs = fs.readFileSync(
    path.join(__dirname, '..', '..', 'routes', 'app.ts'),
    'utf8',
  );

  it('uses a named function for the beforeunload handler (not anonymous)', () => {
    // Look for "function beforeUnloadGuard" or "function xxx"
    // assigned to addEventListener('beforeunload', ...).
    expect(appTs).toMatch(/function\s+\w+\s*\(\s*\w*\s*\)\s*\{[^}]*hasUnsavedChanges/);
  });

  it('Save + Cancel paths call removeEventListener for beforeunload', () => {
    // The Save .then() body AND the Cancel click handler
    // must call removeEventListener (NOT just onbeforeunload
    // = null) so the post-save / post-cancel navigation
    // doesn't re-trigger Chrome's "Changes you made may not
    // be saved" popup. Locked 2026-08-11.
    // The saveBtn / cancelBtn closures have nested `});` so a
    // non-greedy regex would stop too early. Instead, count
    // removeEventListener calls in the file and assert the
    // number is ≥ 2 (Save + Cancel).
    const removeCalls = (appTs.match(/window\.removeEventListener\(['"]beforeunload['"]/g) || []).length;
    expect(removeCalls).toBeGreaterThanOrEqual(2);
  });
});
