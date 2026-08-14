/**
 * /app/pipeline/bids/generator — Bid Generator entry point.
 *
 * As of 2026-08-13, this route is a thin tier-router, not a 3-card
 * chooser. The previous 3-card version (v1 manual / v2 AI / v3 chat)
 * was simplified: there's now one default entry path per tier, so
 * the operator never has to pick.
 *
 *   Free users  →  /app/pipeline/bids/workspace   (manual builder)
 *   Paid users  →  /app/pipeline/bids/chat        (guided chat)
 *
 * Paid users can still skip the chat to the manual builder via the
 * "Skip to manual builder →" link in the chat page head. The chat's
 * Review step creates a bid and redirects to the same workspace, so
 * both paths land on the same destination with the fields pre-filled.
 *
 * The route stays at the same URL so existing links (dashboard
 * "+ New Bid" button, kanban action bar, "All Bids" header) don't
 * 404. The 302 is invisible to the user; the chooser URL is now
 * just a routing helper.
 */
import { Hono } from 'hono';
import { createAuth } from '../lib/auth';
import type { Env } from '../lib/env';
import { loadUserOrgs, getTrialState, hasTierAtLeast, type Tier } from '../lib/auth-middleware';
import { renderShell, APP_TOPNAV, type SessionUser, type OrgSummary } from '../lib/page';

const appBidGenerator = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

appBidGenerator.use('*', async (c, next) => {
  try {
    const ba = createAuth(c.env);
    const session = await ba.api.getSession({ headers: c.req.raw.headers });
    c.set('user', (session?.user as SessionUser) ?? null);
  } catch {
    c.set('user', null);
  }
  await next();
});

appBidGenerator.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/app');

  const { orgs: userOrgs } = await loadUserOrgs(c, user);
  if (userOrgs.length === 0) return c.redirect('/app');
  const orgId = userOrgs.find((o) => o.isActive)?.id ?? userOrgs[0]!.id;

  // Read the active org's tier. getTrialState returns the tier from
  // organizations.tier (defaults to 'free' for new orgs). Drives the
  // Free → manual / Paid → chat routing.
  const trial = await getTrialState(c, orgId);
  const currentTier: Tier = trial.tier;

  // Free users go straight to the manual builder. Paid users (Solo+)
  // get the guided chat. Both paths land on /app/prospects/bids/workspace
  // (the V3 path — was /app/pipeline/bids/workspace in V2; the
  // V2→V3 301 redirect catches any stale internal links).
  const isPaid = hasTierAtLeast(currentTier, 'solo');
  const target = isPaid
    ? '/app/prospects/bids/chat'
    : '/app/prospects/bids/workspace';

  // 302 to the destination. No body — the chooser is a router now,
  // not a 3-card page.
  return c.redirect(target, 302);
});

export default appBidGenerator;
