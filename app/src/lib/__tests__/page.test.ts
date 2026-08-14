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
  // Per IA-V3.md §1 + §9.8 — the new topnav has:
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

  it('Team has a hover-popup with all 5 subtabs per IA-V3.md §3.2', () => {
    const html = renderShell(baseOpts('/app/team'));
    expect(html).toContain('data-parent="team"');
    // IA-V3 PR-F (2026-08-14): the Crews subtab is now real
    // (a read-only directory at /app/team/crews — see
    // app-team-crews.ts). All 5 subtabs are present; none are
    // flagged `future: true`. The "Coming soon" badge and the
    // .subtab.future span are GONE from the Team popup. Crew
    // building (named crews, group assignments) still lands in
    // v2 M1 alongside the `crews` data model.
    for (const label of ['Overview', 'Roster', 'Crews', 'Dispatch', 'Timesheet']) {
      expect(html).toContain(`>${label}`);
    }
    // The Team popup has no future subtabs anymore. Scope the
    // check to the team popup's <div class="parent-tab-wrap"
    // data-parent="team">...</div> block — the global
    // `extractPopup` helper does this so a per-popup assertion
    // doesn't false-match another popup's content (the lesson
    // locked at PR-E: any per-popup test must scope to the popup
    // body, not the whole HTML).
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

  it('.crew-card has a :focus-visible outline (Crews page, v0.7.6)', () => {
    const rule = extractCss(crewsSource, '.crew-card:focus-visible {');
    expect(rule, 'focus-visible rule not found on .crew-card').not.toBeNull();
    if (rule) {
      expect(rule).toMatch(/outline:\s*2px solid/);
    }
  });

  it('.crew-card-footer uses a solid #4a4458 at 13px (was rgba 0.55 12px)', () => {
    const rule = extractCss(crewsSource, '.crew-card-footer {');
    expect(rule).not.toBeNull();
    if (rule) {
      const ruleNoComments = stripComments(rule);
      expect(ruleNoComments).toMatch(/color:\s*#4a4458\b/);
      expect(ruleNoComments).toMatch(/font-size:\s*13px/);
    }
  });

  it('.crew-card-empty uses a solid #4a4458 (was rgba 0.65)', () => {
    const rule = extractCss(crewsSource, '.crew-card-empty {');
    expect(rule).not.toBeNull();
    if (rule) {
      const ruleNoComments = stripComments(rule);
      expect(ruleNoComments).toMatch(/color:\s*#4a4458\b/);
    }
  });
});
