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

  it('renders the org-switcher trigger for single-org users (the picker is a useful display, not just a switcher)', () => {
    // Dashboard refresh 2026-08-12: the inline org list in the
    // hamburger was replaced by a single "Switch organization"
    // menu item that opens the org picker dialog. The item
    // renders for single-org users too — the picker shows the
    // active org as confirmation, even though there's nothing
    // to switch to.
    const html = renderShell({
      title: 'Dashboard',
      body: '<p>hi</p>',
      env: 'signed-in',
      user: baseUser,
      orgs: [{ id: 'org_a', name: 'Acme Cleaning Co.', role: 'owner', isActive: true }],
    });
    expect(html).toContain('Switch organization');
    // The trigger is a button wired to open the picker dialog.
    expect(html).toContain('data-action="open-org-picker"');
    expect(html).toContain('data-org-picker-target="orgPickerDialog"');
    // The simple picker dialog is mounted at the bottom of the page.
    expect(html).toContain('id="orgPickerDialog"');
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
    // Section 1 label appears (same as single-org now — the
    // picker is always reachable from the hamburger).
    expect(html).toContain('Switch organization');
    // The picker dialog has rows for both orgs.
    expect(html).toContain('data-org-id="org_a"');
    expect(html).toContain('data-org-id="org_b"');
    expect(html).toMatch(/data-org-id="org_a"[\s\S]*?class="org-picker-row active"|class="org-picker-row active"[\s\S]*?data-org-id="org_a"/);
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
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require('fs');
    const appTs = fs.readFileSync(
      // eslint-disable-next-line @typescript-eslint/no-require-imports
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
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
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

describe('renderShell — segmented topnav (NAV-RESTRUCTURE PR 1, 2026-08-11)', () => {
  // PR 1 of NAV-RESTRUCTURE.md collapses the 12-item topnav to a
  // 4-tab segmented control. The hamburger gains a mobile-only
  // "Sections" section that mirrors the segmented control for the
  // mobile merged sheet. The brand mark links to /app (the in-app
  // dashboard) for signed-in users, not / (the marketing landing).

  const baseUser = {
    id: 'user_1',
    email: 'mo@acmecleaning.com',
    name: 'Mo Owner',
    image: null,
  };
  const baseOpts = (currentPath: string): Parameters<typeof renderShell>[0] => ({
    title: 'Dashboard',
    body: '<p>hi</p>',
    env: 'signed-in',
    user: baseUser,
    orgs: [{ id: 'org_a', name: 'Acme Cleaning Co.', role: 'owner', isActive: true }],
    topnav: APP_TOPNAV,
    currentPath,
  });

  it('APP_TOPNAV has exactly 4 items: Dashboard, Pipeline, Teams, Outbound', () => {
    expect(APP_TOPNAV).toHaveLength(4);
    expect(APP_TOPNAV.map((n) => n.label)).toEqual([
      'Dashboard',
      'Pipeline',
      'Teams',
      'Outbound',
    ]);
  });

  it('renders the segmented control nav with the 4 tabs in order', () => {
    const html = renderShell(baseOpts('/app/pipeline'));
    expect(html).toContain('class="tab-segmented"');
    expect(html).toContain('href="/app"');
    expect(html).toContain('href="/app/pipeline"');
    expect(html).toContain('href="/app/team"');
    // Per NAV-RESTRUCTURE PR 5 (2026-08-12), the Invoicing tab was
    // rolled up into the Outbound section. The topnav Outbound
    // tab points at /app/outbound (the default emails view).
    expect(html).toContain('href="/app/outbound"');
    // Order is preserved in the rendered HTML.
    const tabOrder = [
      html.indexOf('href="/app"'),
      html.indexOf('href="/app/pipeline"'),
      html.indexOf('href="/app/team"'),
      html.indexOf('href="/app/outbound"'),
    ];
    expect(tabOrder).toEqual([...tabOrder].sort((a, b) => a - b));
  });

  it('marks the active tab with .active based on currentPath', () => {
    const html = renderShell(baseOpts('/app/team'));
    expect(html).toMatch(/href="\/app\/team" class="active"/);
    expect(html).not.toMatch(/href="\/app\/pipeline" class="active"/);
  });

  it('brand mark links to /app (not /) for the in-app home', () => {
    const html = renderShell(baseOpts('/app'));
    expect(html).toMatch(/<a class="brand" href="\/app"/);
    // The brand href is /app, not / (the marketing landing).
    // The negative check looks for href="/" specifically (the slash
    // followed by a closing quote), not href="/app" which also
    // starts with /.
    expect(html).not.toMatch(/<a class="brand" href="\/"/);
  });

  it('hamburger includes a mobile-only "Sections" section mirroring the segmented control', () => {
    const html = renderShell(baseOpts('/app/team'));
    // The mobile-only section is rendered server-side; CSS hides it
    // on desktop and shows it on mobile (the merged sheet).
    expect(html).toContain('class="topbar-menu-section topbar-menu-section--mobile-only"');
    expect(html).toContain('Sections');
    // The 4 tabs appear inside the mobile-only section.
    // Per NAV-RESTRUCTURE PR 5 (2026-08-12), the Invoicing tab
    // is now Outbound → /app/outbound.
    expect(html).toMatch(/topbar-menu-section--mobile-only[\s\S]*href="\/app"[\s\S]*href="\/app\/pipeline"[\s\S]*href="\/app\/team"[\s\S]*href="\/app\/outbound"/);
  });

  it('CSS hides the mobile-only section on desktop (segmented control is the primary nav)', () => {
    const html = renderShell(baseOpts('/app'));
    expect(html).toMatch(/\.topbar-menu-section--mobile-only\s*\{\s*display:\s*none/);
  });

  it('mobile breakpoint (<=768px) hides the segmented control and converts the hamburger to a sheet', () => {
    const html = renderShell(baseOpts('/app'));
    expect(html).toMatch(/@media \(max-width:\s*768px\)[\s\S]*\.tab-segmented\s*\{\s*display:\s*none/);
    expect(html).toMatch(/@media \(max-width:\s*768px\)[\s\S]*\.topbar-menu\s*\{[\s\S]*position:\s*fixed/);
    expect(html).toMatch(/@media \(max-width:\s*768px\)[\s\S]*\.topbar-menu-section--mobile-only\s*\{\s*display:\s*block/);
  });

  it('mobile sheet has a slide-in animation (translateX) and a depth shadow', () => {
    const html = renderShell(baseOpts('/app'));
    // Slide-in from the right.
    expect(html).toMatch(/@keyframes topbar-sheet-in\s*\{[\s\S]*transform:\s*translateX\(100%\)/);
    // Depth shadow on the sheet.
    expect(html).toMatch(/@media \(max-width:\s*768px\)[\s\S]*\.topbar-menu[\s\S]*box-shadow:\s*-16px 0 48px/);
    // Respects prefers-reduced-motion.
    expect(html).toMatch(/@media \(prefers-reduced-motion:\s*reduce\)[\s\S]*\.topbar-menu\s*\{[\s\S]*animation:\s*none/);
  });

  it('hamburger includes a backdrop element for mobile outside-click-to-close', () => {
    const html = renderShell(baseOpts('/app'));
    expect(html).toContain('data-hamburger-backdrop');
    expect(html).toMatch(/class="topbar-menu-backdrop"[^>]*\bhidden\b/);
  });

  it('hamburger sheet marks the active section with .active (matches the segmented control indicator)', () => {
    const html = renderShell(baseOpts('/app/team'));
    // /app/team is the current path, so the Team section in the
    // sheet has the .active class + aria-current="page".
    expect(html).toMatch(/topbar-menu-section--mobile-only[\s\S]*class="topbar-menu-item active"[^>]*aria-current="page"[^>]*>Team/);
    // Other sections in the sheet are not active.
    expect(html).not.toMatch(/class="topbar-menu-item active"[^>]*>Pipeline/);
  });

  it('JS opens the sheet with aria-modal on mobile (focus containment for screen readers)', () => {
    const html = renderShell(baseOpts('/app'));
    // The hamburger IIFE checks window.matchMedia('(max-width: 768px)')
    // and toggles aria-modal accordingly.
    expect(html).toMatch(/matchMedia\(['"]\(max-width:\s*768px\)['"]\)/);
    expect(html).toContain("popup.setAttribute('aria-modal', 'true')");
    expect(html).toContain("popup.removeAttribute('aria-modal')");
  });

  it('topbar has a stable min-height of 64px (visual consistency regardless of content)', () => {
    const html = renderShell(baseOpts('/app'));
    expect(html).toMatch(/\.topbar\s*\{[\s\S]*min-height:\s*64px/);
  });
});
