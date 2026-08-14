/**
 * /app/customers/contracts — V3 Customers > Contracts (STUB).
 *
 * Per IA-V3.md §3.2 + §9.5 + §6.1 (2026-08-14): the V3 IA
 * lists Customers > Contracts as a subtab, but the entity
 * doesn't exist yet (no `contracts` table in the schema — the
 * "contract" is currently just the bid with `status = 'won'`).
 * The page is a STUB: shows what's planned, captures waitlist
 * interest, and links to a few related surfaces the user can
 * use TODAY.
 *
 * The V3 popup pattern doesn't apply (no editable entity, no
 * per-org state). The page IS the experience: a cream-card
 * "Coming in v2 M1" + a waitlist CTA + 3 cards pointing at
 * the closest in-app substitutes (invoices, schedule, bids).
 *
 * Why we ship a stub instead of deferring: the V3 topnav popup
 * lists Contracts as a subtab. Without a stub, the user sees
 * the subtab, clicks it, and gets a 404. The stub keeps the
 * information architecture honest — the link works, and the
 * page tells the user when the real thing ships.
 *
 * Subtab: `Contracts` in the Customers popup — was marked
 * `future: true` per §14.4, now un-flagged since this stub
 * page ships (the entity is still FUTURE, but the link goes
 * somewhere real).
 */
import { Hono } from 'hono';
import type { Env } from '../lib/env';
import { loadUserOrgs, getTrialState } from '../lib/auth-middleware';
import { escape, renderShell, type SessionUser } from '../lib/page';

const appCustomersContracts = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

// IA-V3 PR-B (2026-08-14): sub-app middleware scoped to `/` (not
// `*`) so V3 sub-paths under this surface fall through to the
// parent's notFound handler. See IA-V3.md §14.3 for the rationale.
appCustomersContracts.use('/', async (c, next) => {
  const user = c.get('user');
  if (!user) return c.redirect('/');
  await next();
});

function buildStubBody(orgNameHtmlEscaped: string, orgNameUrlEncoded: string): string {
  // Two pre-escaped forms of the org name so the email subject +
  // body get URL-encoded (the mailto) and the on-page card title
  // gets HTML-escaped (the user-visible text). Both forms are
  // produced by the caller — this function is pure string assembly.
  return '<div class="shell" style="max-width: 720px; margin: 0 auto;">'
    + '<div class="page-head" style="margin-bottom: 24px;">'
    + '<div>'
    + '<span class="eyebrow">Customers</span>'
    + '<h1 style="margin-top:8px;">Contracts</h1>'
    + '<p class="page-sub">Active and renewing contracts. Renewal generation. Ship in v2 M1.</p>'
    + '</div>'
    + '</div>'

    // Main stub card
    + '<div class="cream-card" style="padding: 40px 32px; text-align: center; margin-bottom: 24px;">'
    + '<div class="contracts-stub-badge">'
    + '<span class="contracts-stub-badge-dot" aria-hidden="true"></span>'
    + '<span>Coming in v2 M1</span>'
    + '</div>'
    + '<h2 style="margin: 16px 0 8px; font-size: 24px; font-family: \'Fraunces\', Georgia, serif;">Track every contract, every renewal</h2>'
    + '<p style="margin: 0 auto 24px; max-width: 480px; color: rgba(0, 0, 0, 0.7); line-height: 1.55;">'
    + 'Today, a signed bid <em>is</em> the contract &mdash; the moment a bid moves to <code>won</code>, the customer is created and the work begins. v2 M1 adds a dedicated <code>contracts</code> table: start/end dates, renewal flag, auto-generated renewal proposals, and an at-risk queue.'
    + '</p>'
    + '<div style="display: inline-flex; flex-wrap: wrap; gap: 8px; justify-content: center;">'
    + '<a class="btn btn-cta" href="mailto:hello@tidyhq.app?subject=Contracts%20waitlist%20%2F%20' + orgNameUrlEncoded + '&body=Hi%20Tidy%20team%2C%0A%0AI%27d%20like%20early%20access%20to%20the%20Contracts%20feature.%0A%0AOrg%3A%20' + orgNameUrlEncoded + '%0A%0AThanks%21" style="text-decoration: none; display: inline-flex; align-items: center; gap: 8px;">'
    + '<span aria-hidden="true">→</span> Join the waitlist'
    + '</a>'
    + '<a class="btn" href="/app/concierge">Have feedback? Tell us</a>'
    + '</div>'
    + '</div>'

    // Substitute cards — what the user can do TODAY
    + '<div class="contracts-stub-grid">'
    + '<a class="contracts-stub-link" href="/app/customers/invoices">'
    + '<div class="contracts-stub-link-eyebrow">Invoices</div>'
    + '<div class="contracts-stub-link-title">Send the first invoice</div>'
    + '<div class="contracts-stub-link-desc">A won bid has no automatic invoice yet. Send one manually for the first month\'s work.</div>'
    + '</a>'
    + '<a class="contracts-stub-link" href="/app/customers/schedule">'
    + '<div class="contracts-stub-link-eyebrow">Schedule</div>'
    + '<div class="contracts-stub-link-title">Book the first visit</div>'
    + '<div class="contracts-stub-link-desc">Recurring or one-off. Each scheduled visit becomes a line on the next invoice.</div>'
    + '</a>'
    + '<a class="contracts-stub-link" href="/app/prospects/bids">'
    + '<div class="contracts-stub-link-eyebrow">Bids</div>'
    + '<div class="contracts-stub-link-title">See the won bid</div>'
    + '<div class="contracts-stub-link-desc">The signed bid is the source of truth for line items, pricing, and scope until the contracts table lands.</div>'
    + '</a>'
    + '</div>'

    // Org name in a hidden meta so screen readers can confirm
    // which org the user is waitlisting for (also useful for
    // analytics later).
    + '<meta name="contracts-waitlist-org" content="' + orgNameHtmlEscaped + '" />'

    + '<style>'
    + '.contracts-stub-badge { display: inline-flex; align-items: center; gap: 8px; padding: 4px 12px; border-radius: 999px; background: color-mix(in srgb, var(--primary, #663399) 12%, transparent); color: var(--primary, #663399); font-family: ui-monospace, "JetBrains Mono", monospace; font-size: 11px; font-weight: 600; letter-spacing: 0.10em; text-transform: uppercase; }'
    + '.contracts-stub-badge-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--primary, #663399); }'
    + '.contracts-stub-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; }'
    + '.contracts-stub-link { display: block; padding: 18px 20px; background: var(--cream-1, #F5EFE6); border: 1px solid rgba(0, 0, 0, 0.08); border-radius: 10px; text-decoration: none; color: var(--ink, #241538); transition: transform 150ms ease, box-shadow 150ms ease, border-color 150ms ease; }'
    + '.contracts-stub-link:hover { transform: translateY(-1px); box-shadow: 0 4px 12px rgba(0, 0, 0, 0.08); border-color: color-mix(in srgb, var(--primary, #663399) 35%, transparent); }'
    + '.contracts-stub-link-eyebrow { font-family: ui-monospace, "JetBrains Mono", monospace; font-size: 10px; font-weight: 600; letter-spacing: 0.12em; text-transform: uppercase; color: var(--primary, #663399); margin-bottom: 6px; }'
    + '.contracts-stub-link-title { font-family: "Fraunces", Georgia, serif; font-size: 16px; font-weight: 600; margin-bottom: 4px; }'
    + '.contracts-stub-link-desc { font-size: 12px; line-height: 1.5; color: rgba(0, 0, 0, 0.65); }'
    + '</style>'

    + '</div>';
}

appCustomersContracts.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/');

  const { orgs } = await loadUserOrgs(c, user);
  if (orgs.length === 0) return c.redirect('/app');
  const activeOrg = orgs.find((o) => o.isActive) ?? orgs[0]!;
  const trial = await getTrialState(c, activeOrg.id);

  // Pre-compute the two encodings once, pass them as plain
  // strings into buildStubBody. Avoids the body-variable
  // pattern (separate string assembly pass per escape form)
  // that nested template literals get confused by.
  const orgNameHtml = escape(activeOrg.name);
  const orgNameUrl = encodeURIComponent(activeOrg.name);
  const body = buildStubBody(orgNameHtml, orgNameUrl);

  return c.html(
    renderShell({
      title: 'Contracts · ' + activeOrg.name,
      body,
      env: 'signed-in',
      user,
      currentPath: c.req.path,
      orgs,
      trial,
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

export default appCustomersContracts;
