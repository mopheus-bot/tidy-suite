/**
 * /app/getting-started — Getting Started (Tidy Playbook) page.
 *
 * Playbook-relocation (2026-08-24) — the "Tidy playbook" that used
 * to render at the bottom of the dashboard (/app) moved to a
 * dedicated page at /app/getting-started, with a new "Getting
 * Started" tab in the topbar (left of Dashboard). The user wanted
 * the dashboard to be a curated widget-only view; the playbook
 * is operator-onboarding content, not operator-daily work, so it
 * belongs on its own page.
 *
 * The page renders the same 4-stage Playbook that used to live on
 * the dashboard:
 *   1. Set up your workspace — prereqs for the bid calculator
 *   2. Build your bid — open the calculator
 *   3. Send the bid — tier-aware: print+sign on Free, TidySuite-send
 *      on Pro+
 *   4. Track & close — pipeline views, mark won/lost
 *
 * The content lives in `lib/dashboard-process-flows.ts`
 * (`renderProcessFlows` + `PROCESS_FLOWS`). This route is the
 * thin handler — the playbook catalog is unchanged.
 */
import { Hono } from 'hono';
import type { Env } from '../lib/env';
import { requireAuth, loadUserOrgs, getTrialState } from '../lib/auth-middleware';
import { renderProcessFlows } from '../lib/dashboard-process-flows';
import { renderShell, type SessionUser } from '../lib/page';

const appGettingStarted = new Hono<{ Bindings: Env; Variables: { user: SessionUser | null } }>();

// All paths under /app/getting-started require auth. The V3 topbar
// is rendered by renderShell + the new "getting-started" ParentTab.
appGettingStarted.use('*', requireAuth);

appGettingStarted.get('/', async (c) => {
  const user = c.get('user');
  // requireAuth middleware guarantees user is non-null, but the
  // Hono Variables type is SessionUser | null. The null check is
  // a no-op in production.
  if (!user) return c.redirect('/app');
  const { orgs } = await loadUserOrgs(c, user);
  const activeOrg = orgs.find((o) => o.isActive) ?? orgs[0];
  if (!activeOrg) return c.redirect('/app');
  const trial = await getTrialState(c, activeOrg.id);
  const tier = (trial?.tier ?? 'free') as 'free' | 'solo' | 'pro' | 'business' | 'corporate';

  // The Playbook uses the same `renderProcessFlows` that used to
  // live on the dashboard. The function is tier-aware (the "Send"
  // stage's step copy flips between "Print + sign" on Free and
  // "Send via TidySuite" on Pro+).
  const playbookHtml = renderProcessFlows(tier);

  const body = `<a href="#main-content" class="skip-link">Skip to main content</a>
    <div class="shell">
      <div class="cream-section" style="margin-top:24px;">
        <div class="greeting reveal">
          <span class="eyebrow">Welcome</span>
          <h1>Getting Started.</h1>
          <p class="lede">Your Tidy journey, in 4 stages. Set up your workspace, build a bid, send it, and close the loop. Pick up wherever you left off.</p>
        </div>

        <section class="dash-section" aria-labelledby="getting-started-heading" style="margin-top:32px;">
          <h2 id="getting-started-heading" class="dash-section-heading">The Tidy playbook</h2>
          ${playbookHtml}
        </section>
      </div>
    </div>`;

  return c.html(
    renderShell({
      title: 'Getting Started · Tidy',
      body,
      env: 'signed-in',
      user,
      orgs,
      trial,
      currentPath: c.req.path,
    }),
    200,
    { 'Cache-Control': 'no-store' },
  );
});

export default appGettingStarted;
