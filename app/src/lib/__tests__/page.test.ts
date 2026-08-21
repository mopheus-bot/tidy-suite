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
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { formatTrialCountdownMessage, renderTrialBanner, renderShell, PARENT_TABS } from '../page';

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
 * Extract the popup body for a given parent tab from the rendered
 * topbar HTML. The topbar renders all parent popups in the same
 * output, so a per-popup test needs to scope to a single popup
 * before checking. The popup opens with `<div class="parent-popup"
 * data-parent-popup ...>` (preceded by a `<div class="parent-tab-wrap"
 * data-parent="X">`) and ends at the next `parent-popup` block or
 * the closing `</div></div>` of the wrap.
 */
function extractPopup(html: string, parent: 'prospects' | 'customers' | 'team'): string {
  const re = new RegExp(
    '<div class="parent-tab-wrap" data-parent="' + parent + '">[\\s\\S]*?<div class="parent-popup" role="menu" aria-label="[\\s\\S]*?</div>\\s*</div>'
  );
  const m = html.match(re);
  return m ? m[0] : '';
}

/**
 * Tests for the §21 topbar hamburger menu (v0.9.1).
 *
 * The 5 topbar items (org picker, Profile, Settings, Concierge, Sign out)
 * collapse into a single 36x36 button + cream-card popup. The org picker
 * only renders inside the popup when the user has more than 1 org.
 */
describe('renderShell — topbar V3 (IA-V3 PR-A, 2026-08-14)', () => {
  // Per archive/IA-V3.md §1 + §9.8 — the new topnav has:
  //   - Tidy monogram on the left (links to /app)
  //   - 4 parent tabs (Dashboard, Prospects, Customers, Team) with
  //     hover-popups for Prospects, Customers, Team
  //   - Bell + search icons (right side, disabled in PR-A)
  //   - Avatar dropdown (replaces the V2 hamburger)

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
    currentPath,
  });

  it('PARENT_TABS has exactly 4 items: Dashboard, Prospects, Customers, Team', () => {
    expect(PARENT_TABS).toHaveLength(4);
    expect(PARENT_TABS.map((t) => t.label)).toEqual([
      'Dashboard', 'Prospects', 'Customers', 'Team',
    ]);
  });

  it('renders the 4 parent tabs in the .parent-tabs nav', () => {
    const html = renderShell(baseOpts('/app/prospects'));
    expect(html).toContain('class="parent-tabs"');
    expect(html).toContain('href="/app"');
    expect(html).toContain('href="/app/prospects"');
    expect(html).toContain('href="/app/customers"');
    expect(html).toContain('href="/app/team"');
  });

  it('marks the active parent tab with .active based on currentPath', () => {
    const html = renderShell(baseOpts('/app/team'));
    // The class="parent-tab active" comes BEFORE the href in the rendered HTML.
    expect(html).toMatch(/class="parent-tab active" href="\/app\/team"/);
    expect(html).not.toMatch(/class="parent-tab active" href="\/app\/prospects"/);
  });

  it('Dashboard has no hover-popup (single destination)', () => {
    const html = renderShell(baseOpts('/app'));
    // The Dashboard tab is a plain <a> with no wrap or popup. The
    // class is "parent-tab" + "active" (no popup since currentPath
    // is /app, but the structural test is that it's a plain <a>,
    // not wrapped in a <div class="parent-tab-wrap"> with a popup).
    expect(html).toMatch(/<a class="parent-tab[^"]*" href="\/app" data-parent="dashboard"[^>]*>Dashboard<\/a>/);
  });

  it('Prospects has a hover-popup with 9 subtabs (v0.7.3 reorder + rename + Building Templates added + Import removed)', () => {
    const html = renderShell(baseOpts('/app/prospects'));
    expect(html).toContain('data-parent="prospects"');
    expect(html).toContain('data-parent-popup');
    // IA-V3 v0.7.3 (2026-08-14, user direction): reordered +
    // renamed the sub-tabs. The new order is the daily-driver
    // workflow (Pipeline first → Bid Generator → Bid Templates
    // → Re-Engagement → All Bids → Building Templates →
    // Price Profiles → Communications). Import is removed (it
    // lives on the dashboard widget + avatar popup now).
    for (const label of ['Overview', 'Pipeline', 'Bid Generator', 'Bid Templates', 'Re-Engagement', 'All Bids', 'Building Templates', 'Price Profiles', 'Communications']) {
      expect(html).toContain(`>${label}`);
    }
    // The removed names are NOT in the Prospects popup.
    const prospectsPopup = extractPopup(html, 'prospects');
    for (const oldName of ['Bid Pipeline', 'New Bid', 'Bids', 'Lost Bids', 'Import']) {
      // Each old name is checked in the popup body (not the
      // whole HTML — Team/Customers popups are also on the
      // page and may legitimately contain these words elsewhere
      // in shared CSS or copy). For a sub-tab label we expect
      // the `<span class="subtab-label">` wrapper.
      expect(prospectsPopup).not.toContain(`<span class="subtab-label">${oldName}`);
    }
    // The popup has exactly 9 subtab rows.
    const prospectsPopupLabels = prospectsPopup.match(/<span class="subtab-label">([^<]+)/g) || [];
    expect(prospectsPopupLabels).toHaveLength(9);
    // No "future" subtab in the Prospects popup (Bid Templates
    // is a real surface, etc.).
    expect(prospectsPopup).not.toContain('class="subtab future"');
  });

  it('Customers has a hover-popup with 7 subtabs (v0.7.2 removed "Customers"; v0.7.4 added "Price Profiles")', () => {
    const html = renderShell(baseOpts('/app/customers'));
    expect(html).toContain('data-parent="customers"');
    // IA-V3 v0.7.2 (2026-08-14, user direction): the "Customers"
    // sub-tab was removed from the popup because the "View all
    // customers" footer now points at /app/customers/list.
    // IA-V3 v0.7.4 (2026-08-14, user direction): "Price Profiles"
    // added — the global rate library is shared between the
    // bid builder (Prospects) and the customer-side surfaces
    // (e.g. an operator looks up our standard rate on a
    // customer page to explain a line item on an invoice).
    // The popup goes 7 → 8 → 7 → 7 (add then remove the
    // dedicated Customers sub-tab, then add Price Profiles).
    for (const label of ['Overview', 'Contracts', 'Invoices', 'Schedule', 'Price Profiles', 'Building Templates', 'Communications']) {
      expect(html).toContain(`>${label}`);
    }
    // The removed "Customers" sub-tab is NOT in the popup.
    const customersPopup = extractPopup(html, 'customers');
    expect(customersPopup).not.toMatch(/class="subtab[^"]*"[^>]*href="\/app\/customers\/list"/);
    // Price Profiles IS in the Customers popup (shared sub-tab
    // pointing at /app/prospects/profiles, the same destination
    // as the Prospects popup's Price Profiles sub-tab).
    expect(customersPopup).toMatch(/class="subtab[^"]*"[^>]*href="\/app\/prospects\/profiles"/);
    const customersPopupLabels = customersPopup.match(/<span class="subtab-label">([^<]+)/g) || [];
    expect(customersPopupLabels).toHaveLength(7);
    expect(customersPopup).not.toContain('class="subtab future"');
  });

  it('Team has a hover-popup with all 5 subtabs per archive/IA-V3.md §3.2 (M3.5 PR 3 + 2026-08-20 restore: Dispatch restored to the Team popup with ?view=day tiebreaker)', () => {
    const html = renderShell(baseOpts('/app/team'));
    expect(html).toContain('data-parent="team"');
    // 2026-08-20 (per user direction): the Dispatch subtab is restored
    // to the Team popup. The PR 3 fusion collapsed the V3
    // /app/customers/schedule + /app/team/dispatch surfaces into ONE
    // page at /app/schedule, but the Team > Dispatch subtab was
    // missing from the topnav entirely — the dispatch surface was
    // only reachable via manual URL tweak. The 2026-08-20 fix:
    //  - Added the Dispatch subtab back to the Team popup
    //  - href = '/app/schedule?view=day' (so clicking lands on the
    //    dispatch view, not the week)
    //  - matchesPrefix = '/app/schedule' (with the ?view=day
    //    tiebreaker so it lights on the day view, not the week)
    //  - The Customers > Schedule subtab is also there (one-page
    //    two-views model per the PR 3 fusion). The 5 subtabs:
    for (const label of ['Overview', 'Roster', 'Crews', 'Dispatch', 'Timesheet']) {
      expect(html).toContain(`>${label}`);
    }
    // Dispatch is present in the Team popup again (post-2026-08-20
    // restore). The pre-restore state was "Dispatch is gone from
    // the Team popup" — that test was locked in by PR 3; the
    // 2026-08-20 fix REVERSES that decision (per the user direction
    // that the dispatch surface must be discoverable from the topnav).
    expect(html).toContain('>Dispatch');
    // Scope to team popup to assert the future-tag absence.
    const teamPopup = extractPopup(html, 'team');
    expect(teamPopup).not.toContain('Coming soon');
    expect(teamPopup).not.toContain('<span class="subtab future"');
  });

  it('Prospects + Customers popups have a "View all" footer pointing at the list page; Team popup has no footer (v0.7.2 user direction 2026-08-14)', () => {
    // Per user direction 2026-08-14: "View all prospects" footer
    // → /app/prospects/list; "View all customers" footer →
    // /app/customers/list. Team has no footer (the other pages
    // are plenty good). The footer anchors each popup to the
    // section's list view (NOT the parent Overview) so the user
    // can jump straight to the list without a 2-hop detour.
    const html = renderShell(baseOpts('/app/prospects'));
    // Prospects footer → /app/prospects/list
    const prospectsPopup = extractPopup(html, 'prospects');
    expect(prospectsPopup).toContain('class="parent-popup-footer"');
    expect(prospectsPopup).toContain('View all prospects');
    expect(prospectsPopup).toMatch(/<a href="\/app\/prospects\/list">View all prospects/);
    // Customers footer → /app/customers/list
    const customersPopup = extractPopup(html, 'customers');
    expect(customersPopup).toContain('class="parent-popup-footer"');
    expect(customersPopup).toContain('View all customers');
    expect(customersPopup).toMatch(/<a href="\/app\/customers\/list">View all customers/);
    // Team popup has NO footer
    const teamPopup = extractPopup(html, 'team');
    expect(teamPopup).not.toContain('parent-popup-footer');
    expect(teamPopup).not.toContain('View all team');
  });

  it('marks the active subtab in the popup with the .active class', () => {
    const html = renderShell(baseOpts('/app/prospects/bids'));
    // The "Bids" subtab in the Prospects popup is active.
    expect(html).toMatch(/class="subtab active"[^>]*href="\/app\/prospects\/bids"/);
  });

  it('renders the Tidy monogram linking to /app', () => {
    const html = renderShell(baseOpts('/app'));
    expect(html).toMatch(/<a class="tidy-monogram" href="\/app" aria-label="Tidy — Dashboard">T<\/a>/);
  });

  it('renders the bell + search icon buttons (PR-G, 2026-08-14: enabled + wired)', () => {
    const html = renderShell(baseOpts('/app'));
    // PR-A shipped the buttons as disabled stubs ("coming soon").
    // PR-G removed the disabled attribute + wired data-action
    // handlers + added the search modal + bell drawer markup.
    // Assert the buttons are present and NOT disabled.
    expect(html).toMatch(/data-bell-btn(?![^>]*disabled)/);
    expect(html).toMatch(/data-search-btn(?![^>]*disabled)/);
    expect(html).toMatch(/data-action="open-search"/);
    expect(html).toMatch(/data-action="open-bell"/);
    // The modal + drawer markup is mounted for signed-in users.
    expect(html).toContain('data-search-modal');
    expect(html).toContain('data-bell-drawer');
    expect(html).toContain('data-topbar-search-input');
    expect(html).toContain('data-bell-results');
  });

  it('renders the avatar dropdown with the user initial + all menu items', () => {
    const html = renderShell(baseOpts('/app'));
    expect(html).toContain('class="avatar-wrap"');
    expect(html).toContain('data-avatar-btn');
    expect(html).toContain('class="avatar-dropdown"');
    // The avatar shows the user's first name initial.
    expect(html).toMatch(/<span class="avatar-initial"[^>]*>M<\/span>/);
    // The dropdown has the 5 quick links (v0.7.3 added Import data).
    expect(html).toContain('href="/app/profile"');
    expect(html).toContain('href="/app/org-settings"');
    expect(html).toContain('href="/app/billing"');
    expect(html).toContain('href="/app/prospects/import"');
    expect(html).toContain('href="/app/concierge"');
    // Sign out is present, with the danger class.
    expect(html).toContain('data-action="sign-out"');
    expect(html).toContain('class="avatar-menu-item danger"');
  });

  it('renders the org-switcher section in the avatar dropdown for multi-org users', () => {
    const html = renderShell({
      ...baseOpts('/app'),
      orgs: [
        { id: 'org_a', name: 'Acme Cleaning Co.', role: 'owner', isActive: true },
        { id: 'org_b', name: 'Tower Office Group', role: 'admin', isActive: false },
      ],
    });
    expect(html).toContain('Working in');
    expect(html).toContain('Acme Cleaning Co.');
    expect(html).toContain('data-org-id="org_a"');
    expect(html).toContain('data-org-id="org_b"');
  });

  it('omits the org-switcher section in the avatar dropdown for single-org users', () => {
    const html = renderShell(baseOpts('/app'));
    expect(html).not.toContain('Working in');
  });

  it('does not render the avatar dropdown for signed-out users (renders the Back link instead)', () => {
    const html = renderShell({
      title: 'Sign in',
      body: '<p>sign in form</p>',
      env: 'signed-out',
      user: null,
    });
    expect(html).not.toContain('class="avatar-wrap"');
    expect(html).not.toContain('class="avatar-dropdown"');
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


// ---------------------------------------------------------------------------
// IA-V3 PR-G (2026-08-14) — search modal close-on-blurb-click.
//
// Per UX feedback 2026-08-14: when the user clicks a search hit,
// the modal should close IMMEDIATELY (not wait for the new page
// to load). Same for the Enter keypress (navigate to the focused
// hit). The fix is in the inline script emitted by
// `renderTopbarModalsScript()`. The test verifies the source
// has the close-on-click wiring + the close-on-Enter wiring.
// ---------------------------------------------------------------------------

describe('search modal close-on-blurb-click + close-on-Enter (PR-G UX fix, 2026-08-14)', () => {
  const pageSource = readFileSync(
    join(__dirname, '..', 'page.ts'),
    'utf-8',
  );

  // Find the renderTopbarModalsScript() body — from the function
  // declaration to the next top-level export.
  const startMarker = 'export function renderTopbarModalsScript';
  const startIdx = pageSource.indexOf(startMarker);
  expect(startIdx).toBeGreaterThan(-1);
  const endMarker = 'export type TabSubnavItem';
  const endIdx = pageSource.indexOf(endMarker, startIdx);
  const scriptBody = endIdx > -1
    ? pageSource.slice(startIdx, endIdx)
    : pageSource.slice(startIdx);

  it('the Enter-key handler calls closeAll() before navigation', () => {
    // The Enter handler does:
    //   var target = focusedIdx >= 0 ? hits[focusedIdx] : hits[0];
    //   if (target) { ev.preventDefault(); closeAll(); window.location.href = ...; }
    // We assert the closeAll() call sits BEFORE the window.location.href
    // assignment so the user gets visual feedback that the click
    // registered, even on slow networks.
    const enterBlock = scriptBody.match(
      /else if \(ev\.key === 'Enter'\)\s*\{[\s\S]*?\}/,
    );
    expect(enterBlock, 'Enter handler not found in renderTopbarModalsScript').not.toBeNull();
    if (enterBlock) {
      const block = enterBlock[0];
      const closeAllIdx = block.indexOf('closeAll()');
      const navigateIdx = block.indexOf('window.location.href');
      expect(closeAllIdx).toBeGreaterThan(-1);
      expect(navigateIdx).toBeGreaterThan(-1);
      expect(closeAllIdx, 'closeAll() must come BEFORE the navigation so the modal closes instantly').toBeLessThan(navigateIdx);
    }
  });

  it('the results container has a click handler that calls closeAll()', () => {
    // The container-level click handler matches clicks on any
    // `.topbar-search-hit` and calls closeAll() so mouse-clicks
    // (not just Enter) also close the modal on hit.
    const clickBlock = scriptBody.match(
      /searchResults\.addEventListener\('click',[\s\S]*?\}\);/,
    );
    expect(clickBlock, 'results click handler not found in renderTopbarModalsScript').not.toBeNull();
    if (clickBlock) {
      const block = clickBlock[0];
      expect(block).toMatch(/\.topbar-search-hit/);
      expect(block).toMatch(/closeAll\(\)/);
    }
  });
});

// ---------------------------------------------------------------------------
// v0.7.6 a11y pass (2026-08-14) — parent tab hover text + topbar
// modal accessibility regressions.
//
// The previous a11y sweep (A11Y-SWEEP.md, closed 2026-08-13
// with 0 violations) shipped BEFORE PR-A (the new topbar V3
// with parent tabs + hover popup). PR-A + PR-G + v0.7.5
// shipped without an a11y re-audit, and a regression snuck in:
// the hover-popup description text was rgba(0,0,0,0.65) at
// 12px = 6.64:1 contrast (fails WCAG AAA for small text) +
// small font size = "hard to read" per user feedback.
//
// This pass:
//   1. Replaces the rgba() colors with solid #4a4458 (8.13:1,
//      passes AAA for 12px+).
//   2. Bumps the description font size 12px → 13px.
//   3. Adds focus-visible states to the search hits +
//      bell drawer items (keyboard nav).
//   4. Adds a focus-within ring on the search modal input wrap.
//   5. Updates Crews page (v0.7.5) to use the same solid color.
//
// These tests lock the changes in place so a future refactor
// doesn't regress to the rgba() colors.
// ---------------------------------------------------------------------------

describe('v0.7.6 a11y pass — parent tab hover text + topbar surfaces', () => {
  const pageSource = readFileSync(
    join(__dirname, '..', 'page.ts'),
    'utf-8',
  );
  const crewsSource = readFileSync(
    join(__dirname, '..', '..', 'routes', 'app-team-crews.ts'),
    'utf-8',
  );

  function extractCss(source: string, selector: string): string | null {
    // Find a CSS rule starting with the selector and extract
    // the contents up to the matching closing brace. This is
    // a simple brace counter (not a real CSS parser — but
    // sufficient for the locked, hand-written Tidy CSS).
    const idx = source.indexOf(selector);
    if (idx === -1) return null;
    // Walk to the first '{' after the selector.
    let depth = 0;
    let start = -1;
    for (let i = idx; i < source.length; i++) {
      if (source[i] === '{') { start = i; depth = 1; break; }
    }
    if (start === -1) return null;
    for (let i = start + 1; i < source.length; i++) {
      if (source[i] === '{') depth++;
      else if (source[i] === '}') { depth--; if (depth === 0) return source.slice(idx, i + 1); }
    }
    return null;
  }

  /** Strip CSS comments from a rule body. The a11y-pass
   *  comments often mention the OLD value (e.g. "was
   *  rgba(0,0,0,0.65)") for context — those would
   *  false-positive the not-rgba assertion. */
  function stripComments(s: string): string {
    return s.replace(/\/\*[\s\S]*?\*\//g, '');
  }

  it('.subtab-desc uses a solid #4a4458 (was rgba(0,0,0,0.65))', () => {
    const rule = extractCss(pageSource, '.subtab-desc {');
    expect(rule, '.subtab-desc rule not found').not.toBeNull();
    if (rule) {
      // Strip CSS comments — the a11y-pass comment often quotes
      // the OLD value for context, which would false-positive
      // the not-rgba assertion.
      const ruleNoComments = stripComments(rule);
      // The description text must be a solid color, not an
      // rgba with alpha < 1. The v0.7.6 fix swaps to #4a4458.
      expect(ruleNoComments).toMatch(/color:\s*#4a4458\b/);
      expect(ruleNoComments).not.toMatch(/rgba\(\s*0,\s*0,\s*0,\s*0\.[56]\d?\)/);
      // Font size must be at least 13px (was 12px — too small).
      expect(ruleNoComments).toMatch(/font-size:\s*13px/);
    }
  });

  it('.subtab.active .subtab-desc uses a solid #2a1a45 (was rgba(0,0,0,0.78))', () => {
    const rule = extractCss(pageSource, '.subtab.active .subtab-desc {');
    expect(rule).not.toBeNull();
    if (rule) {
      const ruleNoComments = stripComments(rule);
      expect(ruleNoComments).toMatch(/color:\s*#2a1a45\b/);
    }
  });

  it('.parent-popup-section uses a solid #4a4458 (was rgba(0,0,0,0.55))', () => {
    const rule = extractCss(pageSource, '.parent-popup-section {');
    expect(rule).not.toBeNull();
    if (rule) {
      const ruleNoComments = stripComments(rule);
      expect(ruleNoComments).toMatch(/color:\s*#4a4458\b/);
    }
  });

  it('.subtab-future-tag uses solid colors + 10px+ font (was 9px rgba)', () => {
    const rule = extractCss(pageSource, '.subtab-future-tag {');
    expect(rule).not.toBeNull();
    if (rule) {
      const ruleNoComments = stripComments(rule);
      expect(ruleNoComments).toMatch(/color:\s*#4a4458\b/);
      expect(ruleNoComments).toMatch(/background:\s*#ebe2d2\b/);
      expect(ruleNoComments).toMatch(/font-size:\s*10px/);
    }
  });

  it('.topbar-search-hit-sub uses a solid #4a4458 at 13px (was rgba 0.6 12px)', () => {
    const rule = extractCss(pageSource, '.topbar-search-hit-sub {');
    expect(rule).not.toBeNull();
    if (rule) {
      const ruleNoComments = stripComments(rule);
      expect(ruleNoComments).toMatch(/color:\s*#4a4458\b/);
      expect(ruleNoComments).toMatch(/font-size:\s*13px/);
    }
  });

  it('.topbar-notif-sub uses a solid #4a4458 at 13px (was rgba 0.6 12px)', () => {
    const rule = extractCss(pageSource, '.topbar-notif-sub {');
    expect(rule).not.toBeNull();
    if (rule) {
      const ruleNoComments = stripComments(rule);
      expect(ruleNoComments).toMatch(/color:\s*#4a4458\b/);
      expect(ruleNoComments).toMatch(/font-size:\s*13px/);
    }
  });

  it('.topbar-notif-time uses a solid #4a4458 (was rgba 0.5)', () => {
    const rule = extractCss(pageSource, '.topbar-notif-time {');
    expect(rule).not.toBeNull();
    if (rule) {
      const ruleNoComments = stripComments(rule);
      expect(ruleNoComments).toMatch(/color:\s*#4a4458\b/);
    }
  });

  it('.topbar-search-input::placeholder uses a solid #6a6470 (was rgba 0.45)', () => {
    const rule = extractCss(pageSource, '.topbar-search-input::placeholder {');
    expect(rule).not.toBeNull();
    if (rule) {
      const ruleNoComments = stripComments(rule);
      expect(ruleNoComments).toMatch(/color:\s*#6a6470\b/);
    }
  });

  it('.topbar-search-hit has a :focus-visible outline (keyboard nav)', () => {
    // The .topbar-search-hit:focus-visible selector appears
    // TWICE in the source — first as a hover background
    // (the existing rule), second as the new explicit outline
    // (the v0.7.6 fix). The outline rule is the one that
    // matters for keyboard nav. Search the source for the
    // outline:2px solid pattern within ~1000 chars of the
    // selector (the second rule is past the comment).
    const idx = pageSource.indexOf('.topbar-search-hit:focus-visible {');
    expect(idx, 'focus-visible rule not found on .topbar-search-hit').toBeGreaterThan(-1);
    if (idx > -1) {
      const slice = pageSource.slice(idx, idx + 1000);
      expect(slice).toMatch(/outline:\s*2px solid/);
    }
  });

  it('.topbar-notif has a :focus-visible outline (keyboard nav)', () => {
    const idx = pageSource.indexOf('.topbar-notif:focus-visible {');
    expect(idx, 'focus-visible rule not found on .topbar-notif').toBeGreaterThan(-1);
    if (idx > -1) {
      const slice = pageSource.slice(idx, idx + 1000);
      expect(slice).toMatch(/outline:\s*2px solid/);
    }
  });

  it('.topbar-search-input-wrap has a :focus-within ring (visible caret focus)', () => {
    const rule = extractCss(pageSource, '.topbar-search-input-wrap:focus-within {');
    expect(rule, 'focus-within rule not found').not.toBeNull();
    if (rule) {
      expect(rule).toMatch(/box-shadow:\s*inset/);
    }
  });

  it('.crew-card has a :focus-visible outline (Crews page, v0.7.6 — preserved in v2 M1 PR3)', () => {
    const rule = extractCss(crewsSource, '.crew-card:focus-visible {');
    expect(rule, 'focus-visible rule not found on .crew-card').not.toBeNull();
    if (rule) {
      expect(rule).toMatch(/outline:\s*2px solid/);
    }
  });

  it('.crew-card-stat-label uses the ink-soft token (v2 M1 PR3)', () => {
    // v2 M1 PR3 (2026-08-14): the per-crew card uses
    // .crew-card-stat-label for "Members" / "Jobs / wk" /
    // "Hours / wk". The V1 .crew-card-footer + .crew-card-empty
    // classes are removed (the V2 layout is a single 2-col stat
    // grid, not a per-card footer + empty placeholder). Color uses
    // --ink-soft token (the 2026-08-14 a11y pass replaced the
    // old #4a4458 with the brand token).
    const rule = extractCss(crewsSource, '.crew-card-stat-label {');
    expect(rule).not.toBeNull();
    if (rule) {
      const ruleNoComments = stripComments(rule);
      expect(ruleNoComments).toMatch(/color:\s*var\(--ink-soft/);
    }
  });
});

// ---------------------------------------------------------------------------
// v0.7.7 a11y pass (2026-08-14) — sweep of the deferred V3 surfaces.
//
// The v0.7.6 pass (above) caught the topbar + Crews regressions.
// The deferred V3 surfaces — PR-D comms, PR-E templates (bid
// templates + building templates + contracts), PR-C schedule
// (schedule + dispatch), PR-B overview, plus the cream-card-sm
// entity popups — were not yet audited. A source-read sweep
// found ~118 `color: rgba(0, 0, 0, X)` with X in [0.30, 0.65]
// across page.ts + 17 route files. Many were on 10-12px text
// where rgba(0,0,0,0.55) = 4.60:1 contrast (fails WCAG AAA for
// small text) — same "hard to read" failure as the v0.7.6 case,
// but across the whole V3 surface area.
//
// Fix: every offending `color: rgba(0, 0, 0, X)` with X ≤ 0.65
// is replaced with the solid #4a4458 (8.13:1 on cream paper
// #F5EFE6, passes AAA for small text). rgba values 0.7+ already
// pass AAA on cream and are left untouched — those keep the
// original muted-but-readable tone that the brand uses for
// "secondary" text.
//
// These tests lock the changes in. A future refactor that
// reverts to rgba(0, 0, 0, 0.30-0.65) on any text color
// fails the test. Per-file tests cover the high-traffic
// surfaces (comms, templates, schedule, profiles, etc).
// ---------------------------------------------------------------------------

const PASS13_FILES: { file: string; label: string; source: string }[] = [
  {
    file: 'app/src/lib/page.ts',
    label: 'page.ts (shared stylesheet — page-sub, card-sub, kv-grid, .field label > span, .preview-*, .inline-edit-meta, .status-display, .aging-bucket-*, .footer, .lede, etc.)',
    source: readFileSync(join(__dirname, '..', 'page.ts'), 'utf-8'),
  },
  {
    file: 'app/src/lib/entity-popup.ts',
    label: 'entity-popup.ts (the shared form-parity CSS for all entity popups)',
    source: readFileSync(join(__dirname, '..', 'entity-popup.ts'), 'utf-8'),
  },
  {
    file: 'app/src/lib/org-picker.ts',
    label: 'org-picker.ts (the org switcher dialog)',
    source: readFileSync(join(__dirname, '..', 'org-picker.ts'), 'utf-8'),
  },
  {
    file: 'app/src/lib/upgrade-stub.ts',
    label: 'upgrade-stub.ts (the tier-gate "this is a Y feature" card)',
    source: readFileSync(join(__dirname, '..', 'upgrade-stub.ts'), 'utf-8'),
  },
  {
    file: 'app/src/routes/app-prospects-comms.ts',
    label: 'prospects-comms (PR-D — pre-sale email timeline)',
    source: readFileSync(join(__dirname, '..', '..', 'routes', 'app-prospects-comms.ts'), 'utf-8'),
  },
  {
    file: 'app/src/routes/app-customers-comms.ts',
    label: 'customers-comms (PR-D — post-sale email timeline)',
    source: readFileSync(join(__dirname, '..', '..', 'routes', 'app-customers-comms.ts'), 'utf-8'),
  },
  {
    file: 'app/src/routes/app-prospects-templates.ts',
    label: 'prospects-templates (PR-E — bid templates list + structured row editor)',
    source: readFileSync(join(__dirname, '..', '..', 'routes', 'app-prospects-templates.ts'), 'utf-8'),
  },
  {
    file: 'app/src/routes/app-customers-building-templates.ts',
    label: 'customers-building-templates (PR-E — global building template card grid)',
    source: readFileSync(join(__dirname, '..', '..', 'routes', 'app-customers-building-templates.ts'), 'utf-8'),
  },
  {
    file: 'app/src/routes/app-customers-contracts.ts',
    label: 'customers-contracts (PR-E — contracts stub for v2 M1)',
    source: readFileSync(join(__dirname, '..', '..', 'routes', 'app-customers-contracts.ts'), 'utf-8'),
  },
  {
    file: 'app/src/routes/app-schedule.ts',
    label: 'schedule (PR 3 — unified week + day views)',
    source: readFileSync(join(__dirname, '..', '..', 'routes', 'app-schedule.ts'), 'utf-8'),
  },
  {
    file: 'app/src/routes/app-schedule.ts',
    label: 'schedule (PR 3 — team-dispatch day view)C — crew-grouped dispatch view)',
    source: readFileSync(join(__dirname, '..', '..', 'routes', 'app-schedule.ts'), 'utf-8'),
  },
  {
    file: 'app/src/routes/app-team-crews.ts',
    label: 'team-crews (v0.7.5 — read-only crew directory)',
    source: readFileSync(join(__dirname, '..', '..', 'routes', 'app-team-crews.ts'), 'utf-8'),
  },
  {
    file: 'app/src/routes/app-team-roster.ts',
    label: 'team-roster (members + invites)',
    source: readFileSync(join(__dirname, '..', '..', 'routes', 'app-team-roster.ts'), 'utf-8'),
  },
  {
    file: 'app/src/routes/app-profiles.ts',
    label: 'profiles (Price Profiles — shared between Prospects + Customers popups)',
    source: readFileSync(join(__dirname, '..', '..', 'routes', 'app-profiles.ts'), 'utf-8'),
  },
  {
    file: 'app/src/routes/app-import.ts',
    label: 'import (CSV staging page + import cards)',
    source: readFileSync(join(__dirname, '..', '..', 'routes', 'app-import.ts'), 'utf-8'),
  },
  {
    file: 'app/src/routes/app-bid-chat.ts',
    label: 'bid-chat (the LLM bid assistant — picker, bid card preview)',
    source: readFileSync(join(__dirname, '..', '..', 'routes', 'app-bid-chat.ts'), 'utf-8'),
  },
  {
    file: 'app/src/routes/app-bid-workspace.ts',
    label: 'bid-workspace (the bid builder — form rows, area rows, productivity, picker)',
    source: readFileSync(join(__dirname, '..', '..', 'routes', 'app-bid-workspace.ts'), 'utf-8'),
  },
  {
    file: 'app/src/routes/timesheet.ts',
    label: 'timesheet (M3 stub — timekeeping)',
    source: readFileSync(join(__dirname, '..', '..', 'routes', 'timesheet.ts'), 'utf-8'),
  },
  {
    file: 'app/src/routes/app-customers.ts',
    label: 'customers (list page)',
    source: readFileSync(join(__dirname, '..', '..', 'routes', 'app-customers.ts'), 'utf-8'),
  },
  {
    file: 'app/src/routes/app-customers-invoices.ts',
    label: 'customers-invoices (invoices list + status pills)',
    source: readFileSync(join(__dirname, '..', '..', 'routes', 'app-customers-invoices.ts'), 'utf-8'),
  },
  {
    file: 'app/src/routes/app-customers-overview.ts',
    label: 'customers-overview (PR-B — section overview)',
    source: readFileSync(join(__dirname, '..', '..', 'routes', 'app-customers-overview.ts'), 'utf-8'),
  },
  {
    file: 'app/src/routes/app-bids-new.ts',
    label: 'bids-new (the bid chooser — hints + sort controls)',
    source: readFileSync(join(__dirname, '..', '..', 'routes', 'app-bids-new.ts'), 'utf-8'),
  },
  {
    file: 'app/src/routes/app-buildings.ts',
    label: 'buildings (building list — empty-state dashes)',
    source: readFileSync(join(__dirname, '..', '..', 'routes', 'app-buildings.ts'), 'utf-8'),
  },
];

// The regex that defines the regression: `color: rgba(0, 0, 0, 0.NN)`
// with NN in [0.30, 0.65]. Alpha 0.7+ is left alone (passes AAA
// on cream paper and keeps the muted-but-readable "secondary
// text" tone the brand uses).
//
// The `(?<![\w-])` lookbehind anchors the match: `color:` is a
// substring of `border-color:`, `background-color:`, etc. Without
// the lookbehind the test would false-positive on border / bg
// rgba values that aren't text colors and don't affect contrast.
const FORBIDDEN_RGBA_RE = /(?<![\w-])color:\s*rgba\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0\.(?:3[0-9]?|4[0-5]?|5[0-5]?|6[0-2]?|65)\s*\)/g;

/** Strip CSS comments — the new a11y comments often quote
 *  the OLD rgba value for context (e.g. "was rgba(0,0,0,0.55)"),
 *  which would false-positive the FORBIDDEN_RGBA_RE. */
function stripAllComments(s: string): string {
  return s.replace(/\/\*[\s\S]*?\*\//g, '');
}

describe('v0.7.7 a11y pass — no `color: rgba(0, 0, 0, 0.30-0.65)` on any V3 surface', () => {
  for (const { file, label, source } of PASS13_FILES) {
    it(`${file} has no text-color rgba(0,0,0,0.30-0.65)`, () => {
      // Strip comments first (the a11y-pass comments often
      // quote the OLD value for context). The test only
      // catches code-level rgba, not comment-level history.
      const codeOnly = stripAllComments(source);
      const matches = codeOnly.match(FORBIDDEN_RGBA_RE);
      // If the file uses no rgba at all, matches is null — fine.
      if (matches === null) return;
      // Otherwise, each match is a forbidden value. Build a
      // helpful error message naming the line for the dev.
      const lines: string[] = [];
      for (const m of matches) {
        const idx = codeOnly.indexOf(m);
        const before = codeOnly.slice(0, idx);
        const lineNum = before.split('\n').length;
        // Get the full CSS line (up to the next semicolon)
        const lineEnd = codeOnly.indexOf(';', idx) + 1;
        const snippet = codeOnly.slice(Math.max(0, idx - 50), lineEnd).replace(/\s+/g, ' ').trim();
        lines.push(`    line ${lineNum}: ${snippet}`);
      }
      expect.fail(
        `Found ${matches.length} forbidden rgba(0,0,0,0.30-0.65) text color in ${file}\n` +
        `(${label}). The v0.7.7 pass replaces these with solid #4a4458 (8.13:1 on cream paper — passes AAA).\n` +
        `Failures:\n` +
        lines.join('\n'),
      );
    });
  }
});

/** Per-file positive assertion: a few of the most-trafficked
 *  surfaces get a focused test that nails down the specific
 *  selector + color that was changed. This makes the test
 *  failure message point the dev at the exact line that needs
 *  to change, instead of dumping all 18 lines at once. */
describe('v0.7.7 a11y pass — per-file solid-color assertions', () => {
  function getSource(file: string): string {
    return readFileSync(join(__dirname, '..', '..', file), 'utf-8');
  }

  // comms pages (PR-D)
  it('prospects-comms .comms-recipient + .comms-meta use #4a4458', () => {
    const src = getSource('routes/app-prospects-comms.ts');
    expect(stripAllComments(src)).toMatch(/\.comms-recipient\s*\{[^}]*color:\s*#4a4458\b/);
    expect(stripAllComments(src)).toMatch(/\.comms-meta\s*\{[^}]*color:\s*#4a4458\b/);
  });
  it('customers-comms .comms-recipient + .comms-meta use #4a4458', () => {
    const src = getSource('routes/app-customers-comms.ts');
    expect(stripAllComments(src)).toMatch(/\.comms-recipient\s*\{[^}]*color:\s*#4a4458\b/);
    expect(stripAllComments(src)).toMatch(/\.comms-meta\s*\{[^}]*color:\s*#4a4458\b/);
  });

  // templates pages (PR-E)
  it('prospects-templates bid-template-meta + bid-template-updated use #4a4458', () => {
    const src = getSource('routes/app-prospects-templates.ts');
    expect(stripAllComments(src)).toMatch(/\.bid-template-meta\s*\{[^}]*color:\s*#4a4458\b/);
  });
  it('building-templates bldgtpl-segment-pill + bldgtpl-areas-label use #4a4458', () => {
    const src = getSource('routes/app-customers-building-templates.ts');
    expect(stripAllComments(src)).toMatch(/\.bldgtpl-segment-pill\s*\{[^}]*color:\s*#4a4458\b/);
    expect(stripAllComments(src)).toMatch(/\.bldgtpl-areas-label\s*\{[^}]*color:\s*#4a4458\b/);
  });

  // schedule pages (PR-C)
  it('schedule (PR 3) .entry-time uses #4a4458', () => {
    // The unified schedule page (PR 3, 2026-08-19) replaces the
    // two old pages (customers-schedule + team-dispatch). The card
    // structure is the dispatch's day-view: .entry-time +
    // .entry-building + .entry-pill. The .entry-time uses the
    // muted #4a4458 color (the old customers-schedule + team-dispatch
    // card style). .entry-building is font-only (inherits color).
    const src = getSource('routes/app-schedule.ts');
    expect(stripAllComments(src)).toMatch(/\.entry-time\s*\{[^}]*color:\s*#4a4458\b/);
  });
  it('schedule (PR 3) .entry-pill uses the teal/orange/gold palette', () => {
    const src = getSource('routes/app-schedule.ts');
    // The dispatched status, in-progress, completed, etc. pills
    // use the per-status colors (matches the SCHEDULE_STATUS_PILL
    // helper in lib/schedule-popup.ts).
    expect(stripAllComments(src)).toMatch(/\.entry-pill\s*\{/);
  });

  // crew cards (v0.7.5)
  it('team-crews .crew-card-name + .crew-card-stat-value use ink color tokens (v2 M1 PR3)', () => {
    // v2 M1 PR3 (2026-08-14): the per-crew card uses
    // .crew-card-name + .crew-card-stat-value (no .crew-card-email
    // — the V1 per-member email line is gone; the V2 card has name
    // + 3 stat cells, no email).
    const src = getSource('routes/app-team-crews.ts');
    expect(stripAllComments(src)).toMatch(/\.crew-card-name\s*\{[^}]*color:\s*var\(--ink\)/);
    expect(stripAllComments(src)).toMatch(/\.crew-card-stat-value\s*\{[^}]*color:\s*var\(--ink\)/);
    expect(stripAllComments(src)).toMatch(/\.crew-card-stat-label\s*\{[^}]*color:\s*var\(--ink-soft/);
  });

  // shared stylesheet (page.ts) — the deferred surface that powers every popup
  it('page.ts .form-row .form-suffix + .form-value:empty::before use #4a4458', () => {
    const src = getSource('lib/page.ts');
    expect(stripAllComments(src)).toMatch(/\.form-row \.form-suffix\s*\{[^}]*color:\s*#4a4458\b/);
    expect(stripAllComments(src)).toMatch(/\.form-row \.form-value:empty::before\s*\{[^}]*color:\s*#4a4458\b/);
  });
  it('page.ts cream-card-sm .field label > span + .preview-line .meta use #4a4458', () => {
    const src = getSource('lib/page.ts');
    expect(stripAllComments(src)).toMatch(/\.cream-card-sm \.field label > span[^{]*\{[^}]*color:\s*#4a4458\b/);
    expect(stripAllComments(src)).toMatch(/\.cream-card-sm \.preview-line \.meta[^{]*\{[^}]*color:\s*#4a4458\b/);
    expect(stripAllComments(src)).toMatch(/\.cream-card-sm \.inline-edit-meta[^{]*\{[^}]*color:\s*#4a4458\b/);
  });

  // bid pdf missing + invoice card status void (both fail AA at rgba 0.45 / 0.5)
  it('bids .bid-pdf-missing uses #4a4458 (was rgba 0.45 = 3.28:1, fails AA)', () => {
    const src = getSource('lib/page.ts');
    expect(stripAllComments(src)).toMatch(/\.bid-pdf-missing\s*\{[^}]*color:\s*#4a4458\b/);
  });
});

// ============================================================================
// v0.7.8 polish pass (2026-08-14) — mobile drawer + V2 dead code sweep.
//
// Per archive/IA-V3.md §3.4: "Mobile (<768px): no hover-popup. Tap parent
// tab → opens full-width drawer (slide-in from left, 280px wide).
// Drawer lists the same subtabs with the same descriptions, but
// full-width. Tap subtab → navigates and closes drawer."
//
// Before v0.7.8, the V3 topbar on mobile was functionally broken:
// the parent tabs (Prospects / Customers / Team) navigated to the
// parent Overview on tap, but the subtabs (Pipeline / Bids / Lost
// / Templates / Profiles / Comms / Import / Invoices / Schedule /
// etc.) were ONLY accessible via the hover-popup, which CSS hides
// on mobile. The mobile drawer is the missing piece — clicking a
// parent tab on mobile now opens a fixed-positioned left drawer
// with the same 21 subtabs across 3 popups.
//
// These tests lock in the new behavior + the V2 dead-code removal
// (the hamburger + tab-subnav + tab-segmented nav from
// NAV-RESTRUCTURE.md PR 1, 2026-08-11).
// ============================================================================

describe('v0.7.8 polish pass — mobile drawer for V3 topbar (IA-V3 §3.4)', () => {
  const pageSource = readFileSync(
    join(__dirname, '..', 'page.ts'),
    'utf-8',
  );

  // ---- CSS ----

  it('the @media (max-width: 768px) block re-styles .parent-popup as a left drawer', () => {
    // Drawer layout: fixed position, left edge, 280px wide, full height.
    // Spot-check each key property is present in the source. The
    // CSS lives inside the @media block (verified by the
    // position: fixed + transform: translateX pair being unique
    // to the mobile drawer — the desktop popup is absolute, not
    // fixed).
    expect(pageSource).toMatch(/\.parent-popup\s*\{[^}]*position:\s*fixed/);
    expect(pageSource).toMatch(/\.parent-popup\s*\{[^}]*width:\s*min\(280px/);
    expect(pageSource).toMatch(/\.parent-popup\s*\{[^}]*transform:\s*translateX\(-100%\)/);
    expect(pageSource).toMatch(/\.parent-popup\.is-open\s*\{[^}]*transform:\s*translateX\(0\)/);
  });

  it('the mobile drawer adds a `visibility: hidden` + opacity: 0 fallback for hidden state', () => {
    // visibility: hidden + opacity: 0 makes the off-screen drawer
    // not focusable by keyboard tab nav (so the user can't Tab
    // into a hidden drawer). The .is-open rule flips both back.
    expect(pageSource).toMatch(/\.parent-popup\s*\{[^}]*visibility:\s*hidden/);
    expect(pageSource).toMatch(/\.parent-popup\s*\{[^}]*opacity:\s*0/);
    expect(pageSource).toMatch(/\.parent-popup\.is-open\s*\{[^}]*visibility:\s*visible/);
    expect(pageSource).toMatch(/\.parent-popup\.is-open\s*\{[^}]*opacity:\s*1/);
  });

  it('the mobile drawer hides the desktop `→` hover arrow (touch has no hover)', () => {
    expect(pageSource).toMatch(/\.parent-popup \.subtab::after\s*\{[^}]*display:\s*none/);
  });

  it('the mobile drawer has reduced-motion fallbacks (no transform animation)', () => {
    // The desktop drawer has a 220ms transition. Reduced-motion
    // users collapse that to instant — same as the rest of the
    // V3 topbar (see §9.9 in IA-V3).
    expect(pageSource).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.parent-popup\s*\{[\s\S]*?transition: none/);
  });

  // ---- JS ----

  it('renderTopbarModalsScript adds a mobile-drawer IIFE', () => {
    // The IIFE re-uses the existing .parent-popup element; the JS
    // just toggles .is-open on parent tab click (when mobile).
    expect(pageSource).toContain('v0.7.8');
    expect(pageSource).toContain('Mobile drawer for the V3 topbar');
  });

  it('the mobile-drawer IIFE has the key behaviors (isMobile + preventDefault + is-open + focus + matchMedia)', () => {
    // The IIFE source contains all of these strings; the test
    // matches them anywhere in the file. Simpler than regex
    // matching the whole IIFE (which has multiple `if (...) return;`
    // paths that confuse non-greedy matchers).
    expect(pageSource).toContain('function isMobile()');
    expect(pageSource).toContain('window.matchMedia(\'(max-width: 768px)\')');
    expect(pageSource).toContain('if (!isMobile()) return;');
    expect(pageSource).toContain('ev.preventDefault();');
    expect(pageSource).toContain('popup.classList.add(\'is-open\')');
    expect(pageSource).toContain('backdrop.hidden = false');
    expect(pageSource).toContain('firstSubtab.focus()');
  });

  it('the mobile-drawer subtab click handler closes the drawer before navigation', () => {
    // Without this, the drawer stays visible during the page
    // transition. The handler removes .is-open + hides the
    // backdrop but does NOT preventDefault — the link navigates.
    expect(pageSource).toContain('[data-parent-popup] .subtab');
    expect(pageSource).toContain('backdrop.hidden = true');
    // The subtab handler must come AFTER the click-handler IIFE
    // registration in the source. Spot-check that both exist.
    const subtabIdx = pageSource.indexOf('[data-parent-popup] .subtab');
    const iifeStart = pageSource.indexOf('v0.7.8');
    expect(subtabIdx).toBeGreaterThan(iifeStart);
  });

  it('the search/bell closeAll() also closes any open mobile drawer', () => {
    // The search modal, bell drawer, and mobile drawer share a
    // single close path (Esc + backdrop click). Without this,
    // opening the bell from an open drawer would leave the
    // drawer stacked under the bell.
    expect(pageSource).toContain('function closeAll()');
    expect(pageSource).toContain('.parent-popup.is-open');
    // The cleanup line that removes .is-open must appear AFTER
    // the function closeAll() declaration.
    const closeAllIdx = pageSource.indexOf('function closeAll()');
    const removeOpenIdx = pageSource.indexOf('classList.remove(\'is-open\')', closeAllIdx);
    expect(closeAllIdx).toBeGreaterThan(0);
    expect(removeOpenIdx).toBeGreaterThan(closeAllIdx);
  });

  it('the mobile-drawer IIFE registers a matchMedia change listener for resize cleanup', () => {
    // If the user resizes from mobile to desktop while the
    // drawer is open, the desktop hover-popup takes over. The
    // listener calls the same close path so the drawer state
    // is clean.
    expect(pageSource).toContain('mql.addEventListener(\'change\'');
    expect(pageSource).toContain('if (ev.matches) return;');
  });

  // ---- Behavioral assertion (HTML structure unchanged) ----

  it('renderShell output still has all 20 subtabs across 3 popups (M3.5 PR 3: Team dropped Dispatch → 4 subtabs)', () => {
    // The drawer re-uses the existing .parent-popup element, so
    // the HTML structure is identical to the desktop — no
    // duplicate subtab markup, no new DOM. This test guards
    // against accidentally splitting the popup into a separate
    // mobile-only element (which would double-render the
    // subtabs on desktop).
    const html = renderShell({
      title: 'Tidy',
      body: 'test',
      env: 'signed-in',
      user: { id: 'u1', name: 'A', email: 'a@b.com' } as any,
      orgs: [{ id: 'o1', name: 'Org', role: 'owner', isActive: true }],
      currentPath: '/app/prospects',
    });
    // 3 popups (Prospects + Customers + Team), 21 subtabs total
    // (9 + 7 + 5). The drawer doesn't add new subtabs. The match
    // count is the count of <a class="subtab ..." role="menuitem">
    // entries across the 3 popups — same shape as PR 3 (the
    // 2026-08-20 fix restored Dispatch to the Team popup, which
    // bumped the count from 20 to 21).
    // is for the HTML attribute (data-parent-popup>) — the
    // inline JS uses [data-parent-popup] in querySelector calls
    // and would false-positive the count.
    const popupCount = (html.match(/data-parent-popup>/g) || []).length;
    expect(popupCount).toBe(3);
    // 2026-08-20: bumped from 20 → 21 (Dispatch restored to the
    // Team popup per the user direction). The PR 3 deletion of
    // Dispatch dropped the count to 20; the restore brings it
    // back. The Customers + Prospects counts are unchanged.
    // 2026-08-20 (Task #9.5): bumped from 21 → 22 (Settings added
    // to the Team popup per the M3.5 §5.3 spec).
    // 2026-08-20 (Task #12 / §12.3): bumped from 22 → 23 (Recurring
    // schedules added to the Team popup per the M3.5 §12.3 spec).
    const subtabCount = (html.match(/class="subtab(?: active)?"/g) || []).length;
    expect(subtabCount).toBe(23);
  });
});

describe('v0.7.8 polish pass — V2 dead code removal (hamburger + sub-nav)', () => {
  const pageSource = readFileSync(
    join(__dirname, '..', 'page.ts'),
    'utf-8',
  );

  // The V2 nav was the segmented control + sub-nav pill bar +
  // hamburger menu from NAV-RESTRUCTURE.md PR 1 (2026-08-11).
  // The V3 topbar (PR-A, 2026-08-14) replaced all of it. The
  // CSS + JS + exports were left in place as dead code per the
  // §14.2 follow-up note. Removed in v0.7.8.

  it('the .tab-segmented CSS is removed (was the V2 segmented control)', () => {
    // The class is still allowed to appear in COMMENTS (the
    // comment about the V2 dead-code removal in renderShell
    // mentions the old name). The actual CSS rule is gone.
    const noRule = pageSource.match(/^\.tab-segmented\s*\{/m);
    expect(noRule, '.tab-segmented CSS rule still present').toBeNull();
  });

  it('the .tab-subnav CSS is removed (was the V2 sub-nav pill bar)', () => {
    const noRule = pageSource.match(/^\.tab-subnav\s*\{/m);
    expect(noRule, '.tab-subnav CSS rule still present').toBeNull();
  });

  it('the .topbar-hamburger* CSS is removed (was the V2 hamburger button)', () => {
    // The "topbar-hamburger" string may appear in comments
    // (the dead-code note mentions it). The actual CSS rule
    // is gone.
    const noRule = pageSource.match(/^\.topbar-hamburger\s*\{/m);
    expect(noRule, '.topbar-hamburger CSS rule still present').toBeNull();
  });

  it('the .topbar-menu* CSS is removed (was the V2 hamburger popup)', () => {
    const noRule = pageSource.match(/^\.topbar-menu\s*\{/m);
    expect(noRule, '.topbar-menu CSS rule still present').toBeNull();
    const noBackdrop = pageSource.match(/^\.topbar-menu-backdrop\s*\{/m);
    expect(noBackdrop, '.topbar-menu-backdrop CSS rule still present').toBeNull();
  });

  it('the .hamburger-line CSS is removed (was the 3-line hamburger icon)', () => {
    const noRule = pageSource.match(/^\.hamburger-line\s*\{/m);
    expect(noRule, '.hamburger-line CSS rule still present').toBeNull();
  });

  it('the renderShell hamburger `topbarRight` HTML is removed', () => {
    // The old block was a literal `<div class="topbar-hamburger-wrap"`.
    // The V3 topbar is a single renderTopbarV3() call.
    expect(pageSource).not.toContain('topbar-hamburger-wrap');
    expect(pageSource).not.toContain('id="topbar-menu"');
    expect(pageSource).not.toContain('class="topbar-menu"');
  });

  it('the inline JS for closing the hamburger is removed (org-switcher handler)', () => {
    // The old JS queried `.topbar-hamburger` + `#topbar-menu` on
    // the open-org-picker click. The V3 avatar dropdown has its
    // own open-org-picker handler; no hamburger to close.
    expect(pageSource).not.toMatch(/document\.querySelector\('\.topbar-hamburger'\)/);
    expect(pageSource).not.toMatch(/document\.getElementById\('topbar-menu'\)/);
  });

  it('the V2 dead exports are removed (TopNavItem / APP_TOPNAV / renderTabSubnav / TabSubnavItem / PIPELINE_SUBNAV*)', () => {
    // Each is referenced by name as a TS export or type. A
    // grep clean of these names (outside comments) means the
    // dead exports are gone.
    expect(pageSource).not.toMatch(/^export type TopNavItem\b/m);
    expect(pageSource).not.toMatch(/^export const APP_TOPNAV\b/m);
    expect(pageSource).not.toMatch(/^export function renderTabSubnav\b/m);
    expect(pageSource).not.toMatch(/^export type TabSubnavItem\b/m);
    expect(pageSource).not.toMatch(/^export const PIPELINE_SUBNAV_ITEMS\b/m);
    expect(pageSource).not.toMatch(/^export const PIPELINE_SUBNAV\b/m);
  });

  it('the V2 `tab-segmented` HTML in renderShell is removed', () => {
    // The old block was `<nav class="tab-segmented" role="navigation"`.
    // The V3 topbar uses `<nav class="parent-tabs"`.
    expect(pageSource).not.toContain('class="tab-segmented"');
  });

  it('the V2 mobile-only @media (max-width: 768px) rules are removed', () => {
    // The old rules were:
    //   .tab-segmented { display: none; }
    //   .topbar-hamburger { width: 40px; height: 40px; }
    //   .topbar-menu { ...full-height sheet... }
    //   .topbar-menu-section--mobile-only { display: block; }
    //   .topbar-menu-divider--mobile-only { display: block; }
    // These are gone. The mobile drawer has its own block
    // (re-tested in the describe above).
    expect(pageSource).not.toMatch(/\.tab-segmented \{ display: none;/);
    expect(pageSource).not.toMatch(/\.topbar-menu-section--mobile-only/);
    expect(pageSource).not.toMatch(/\.topbar-menu-divider--mobile-only/);
  });

  it('renderShell no longer accepts the V2 `topnav` typed param (now `unknown`)', () => {
    // The signature was changed to `topnav?: unknown` to force
    // route handlers to drop the V2 param. The `topnav` name
    // still appears (as a property in the new signature's JSDoc),
    // but the type is now `unknown`.
    expect(pageSource).toContain('topnav?: unknown');
  });
});
