/**
 * Tidy — main Worker entry.
 *
 * Stack: Hono on Cloudflare Workers · D1 (SQLite) · Drizzle ORM · better-auth.
 * v0.1 (week 1): health check + landing redirect.
 * v0.2 (week 2): auth (better-auth) + org management + signed-in app page.
 * v0.3 (week 3): price profile + customer + building/area CRUD.
 * v0.4 (week 4): bidding engine v1 — calculator + draft bids + bid list/get/delete.
 * CRM, invoicing land in weeks 5–10.
 */
import { Hono } from 'hono';
import type { Env } from './lib/env';
import health from './routes/health';
import auth from './routes/auth';
import me from './routes/me';
import orgs from './routes/orgs';
import profiles from './routes/profiles';
import customers from './routes/customers';
import buildings from './routes/buildings';
import bids from './routes/bids';
import prospects from './routes/prospects';
import intake from './routes/intake';
import invoices from './routes/invoices';
import stripe from './routes/stripe';
import stripeWebhook from './routes/stripe-webhook';
import billing, { appBilling } from './routes/billing';
import importRoute from './routes/import';
import seedRoute from './routes/seed';
import onboarding from './routes/onboarding';
import { teamInvites, teamMembers, publicInvites } from './routes/team';
import { crew } from './routes/crew';
import { schedule } from './routes/schedule';
import appSchedule from './routes/app-schedule';
import appScheduleNew from './routes/app-schedule-new';
import appScheduleDetail from './routes/app-schedule-detail';
import appCrew from './routes/app-crew';
import appCrewSignIn from './routes/app-crew-sign-in';
import appTimesheet, { appTimesheetCsv } from './routes/timesheet';
import bidTemplates from './routes/bid-templates';
import buildingTemplates from './routes/building-templates';
import lostBidsApi from './routes/lost-bids-api';
import appPage from './routes/app';
import appBids from './routes/app-bids';
import appBidsNew from './routes/app-bids-new';
import appBidDetail from './routes/app-bid-detail';
import appBidsPipeline from './routes/app-bids-pipeline';
import appLostBids from './routes/app-lost-bids';
import appProfile from './routes/app-profile';
import appOrgSettings from './routes/app-org-settings';
import appImport from './routes/app-import';
import appProfiles from './routes/app-profiles';
import appCustomers from './routes/app-customers';
import appBuildings from './routes/app-buildings';
import appProspects from './routes/app-prospects';
import appInvoices from './routes/app-invoices';
import appInvoiceDetail from './routes/app-invoice-detail';
import appTeam from './routes/app-team';
// Dashboard v2 (DASHBOARD-V2.md §PR 1) — the data layer + widget API.
// The page render in app.ts will start consuming this in PR 2.
import dashboardApi from './routes/app-dashboard-api';
import { concierge, conciergePage, adminConcierge } from './routes/concierge';
import share from './routes/share';
import pay from './routes/pay';
import inviteAccept from './routes/invite-accept';
import eligibility from './routes/eligibility';
import admin from './routes/admin';

const app = new Hono<{ Bindings: Env }>();

// ----- Middleware -----

// Hostname canonicalization: redirect www.tidyhq.app → tidyhq.app.
// The custom domain in wrangler.toml only covers the apex; this catches
// the www subdomain and 301s. SEO-friendly: preserves the path + query
// so deep links survive the redirect.
app.use('*', async (c, next) => {
  const host = c.req.header('host') ?? '';
  if (host.startsWith('www.')) {
    const target = 'https://tidyhq.app' + c.req.path + (c.req.url.includes('?') ? c.req.url.slice(c.req.url.indexOf('?')) : '');
    return c.redirect(target, 301);
  }
  return next();
});

app.use('*', async (c, next) => {
  const start = Date.now();
  await next();
  const ms = Date.now() - start;
  c.res.headers.set('X-Response-Time', `${ms}ms`);
  c.res.headers.set('X-Service', 'tidy');
});

// Cache-Control: no-store for every /app/* response.
//
// Why: protected routes do `c.redirect('/app')` when the session is
// missing. Without no-store, the browser caches the 302 and the
// cached Location header — so a user who loaded the old
// `c.redirect('/app/sign-in')` (before commit 8c54f3d) keeps getting
// redirected to /app/sign-in even after the new code ships, until
// they hard-refresh. The 404 handler then returns the JSON 404
// `{"error":"not_found","path":"/app/sign-in"}` they're seeing.
//
// Setting no-store on every /app/* response (including redirects and
// 404s) breaks this cache so the new code path takes effect
// immediately on the next request. The dashboard, the sign-in form,
// and all sub-pages are dynamic / auth-gated — none of them should
// be browser-cached anyway. (Locked 2026-08-10.)
app.use('/app/*', async (c, next) => {
  await next();
  c.res.headers.set('Cache-Control', 'no-store');
});

// ----- Routes -----
app.route('/', health);
// Auth (better-auth catch-all): /api/auth/sign-in, /api/auth/sign-up,
// /api/auth/sign-out, /api/auth/session, /api/auth/callback/google, etc.
app.route('/api/auth', auth);
// Protected: current user.
app.route('/api/me', me);
// PR J (§22.2) — in-app onboarding checklist.
app.route('/api/onboarding', onboarding);
// Protected: org management.
app.route('/api/orgs', orgs);
// Protected: price profiles CRUD (week 3).
app.route('/api/profiles', profiles);
// Protected: customers CRUD (week 3).
app.route('/api/customers', customers);
// Protected: prospects CRUD + convert (week 8).
app.route('/api/prospects', prospects);
// Protected: invoices CRUD + manual payments + PDF (week 9).
app.route('/api/invoices', invoices);
// PR C (§16) — Stripe subscription webhook. MUST be mounted BEFORE
// the general /api/stripe router below: Hono matches in mount order,
// and the older invoice webhook at /api/stripe/webhook (inside the
// stripe router) would otherwise win and silently drop subscription
// events (`customer.subscription.*`, `invoice.payment_*`) by
// returning `{ignored:true,reason:"unhandled_event_type"}`. Bug
// found 2026-08-10 by replaying a real subscription.created event
// against the live Worker — the deployed bundle has the case
// labels but the live route never reaches them. See the webhook
// debug memory note in MEMORY.md for the full timeline.
app.route('/api/stripe/webhook', stripeWebhook);
// Protected: Stripe checkout session creator for an invoice + the
// legacy invoice-only webhook receiver (week 9). Mounted AFTER
// the subscription webhook above so the subscription router wins
// the path match for /api/stripe/webhook.
app.route('/api/stripe', stripe);
// PR C (§16/§17.3) — /app/billing page + POST /api/billing/checkout +
// POST /api/billing/convert (manual convert). Owner-only on convert.
app.route('/api/billing', billing);
app.route('/app/billing', appBilling);
// Protected: CSV bulk-import (week 9 polish).
app.route('/api/import', importRoute);
// Protected: One-click sample data populator (prospects + invoices).
app.route('/api/seed', seedRoute);
// Protected: team-invite flow (v0.8 week 10+). owner/admin create
// invites, anyone in the org lists members, owner changes roles.
app.route('/api/orgs/:id/invites', teamInvites);
app.route('/api/orgs/:id/members', teamMembers);
// Public: invite preview + auth-gated accept.
app.route('/api/invites', publicInvites);
// M3 (V2-M3-SCHEDULING-TIMEKEEPING.md) — crew-side endpoints.
// Both routes live in the same sub-app (mounting two sub-apps at
// the same prefix makes Hono apply the first's middleware to
// requests matching the second). Auth is per-route:
//   /api/crew/invite             — auth + owner/admin + corporate
//   /api/crew/magic-link/request — public (for re-requesting a link)
app.route('/api/crew', crew);
// M3 — office schedule CRUD. All routes gated to corporate tier.
app.route('/api/schedule', schedule);
// M3 — schedule HTML pages: week view (/app/schedule), create
// (/app/schedule/new), detail/edit (/app/schedule/:id).
app.route('/app/schedule', appSchedule);
app.route('/app/schedule', appScheduleNew);
app.route('/app/schedule', appScheduleDetail);
// M3 — crew landing page + sign-in. /app/crew is the magic-link
// callback destination. /app/crew/sign-in lets a crew member
// request a fresh sign-in link by email.
app.route('/app/crew', appCrew);
app.route('/app/crew', appCrewSignIn);
// M3 — timesheet (HTML) + CSV export. Both gated to corporate tier.
app.route('/app/timesheet', appTimesheet);
app.route('/app/timesheet.csv', appTimesheetCsv);
// Public marketing-site intake (week 8). Token-gated, no session.
app.route('/api/intake', intake);
// Protected: buildings + areas CRUD (week 3).
app.route('/api/buildings', buildings);
// Protected: bids + calculate (week 4).
app.route('/api/bids', bids);
// Protected: bid templates (week 5).
app.route('/api/bid-templates', bidTemplates);
// Protected: building-layout templates (Level 2 / LLM-SHIFT-PLAN.md).
// Read-only list of seeded segments. Used by the building form's "Type"
// dropdown and the bid form's "Use template" prompt.
app.route('/api/building-templates', buildingTemplates);
app.route('/api/lost-bids', lostBidsApi);
// Authenticated HTML app: sign-in form (signed out) or dashboard (signed in).
app.route('/app', appPage);
// Authenticated: /app/bids (list, /app/bids, /app/bids/new, /app/bids/:id).
// All bid HTML routes mount at /app/bids and use internal /, /new, /:id paths.
app.route('/app/bids', appBids);
app.route('/app/bids', appBidsNew);
app.route('/app/bids', appBidDetail);
// Pipeline is a top-level page (kanban view of bid lifecycle) at /app/pipeline.
// It used to be mounted at /app/bids/pipeline, but that conflicted with the
// bid-detail route's /:id param — the URL was matching 'pipeline' as a bid id.
app.route('/app/pipeline', appBidsPipeline);
// Authenticated: /app/lost-bids — re-engage queue for bids that didn't close.
// Hardcoded to status='lost' (no other statuses on this page). Stalest-first
// sort. Per-card Reopen-as-draft + Email re-engage actions. v0.9.
app.route('/app/lost-bids', appLostBids);
app.route('/app/profile', appProfile);
app.route('/app/org-settings', appOrgSettings);
// Authenticated: /app/import (drag-drop CSV import)
app.route('/app/import', appImport);
// Authenticated: /app/profiles (list + create + edit inline)
app.route('/app/profiles', appProfiles);
// Authenticated: /app/customers (list + create)
app.route('/app/customers', appCustomers);
// Authenticated: /app/buildings (list + create)
app.route('/app/buildings', appBuildings);
// Authenticated: /app/prospects (list + create + convert)
app.route('/app/prospects', appProspects);
// Authenticated: /app/invoices (list + create)
app.route('/app/invoices', appInvoices);
app.route('/app/invoices', appInvoiceDetail);
// Authenticated: /app/team — list + invite + role change (week 10+).
app.route('/app/team', appTeam);
// Dashboard v2 (DASHBOARD-V2.md §PR 1) — the widget data API.
// Auth: requireAuth (cookie session). All endpoints live under
// /app/api/dashboard/* and return JSON only.
app.route('/app/api/dashboard', dashboardApi);
// Concierge support: API + form (signed-in) + admin (TidySuite team).
app.route('/api/concierge', concierge);
app.route('/app/concierge', conciergePage);
app.route('/app/admin/concierge', adminConcierge);
// Admin operations: cron trigger + future ops. Token-authed via
// X-Admin-Token header (CRON_TRIGGER_SECRET). NOT user-session auth —
// the cron might need to run while the TidySuite team is offline.
// See routes/admin.ts for the full rationale.
app.route('/admin', admin);
// Public: /share/:token (signed link to a bid PDF, no auth)
app.route('/share', share);
// Public: /pay/:invoiceId (customer-facing payment page, no auth)
app.route('/pay', pay);
// Public: /invite/:token (team-invite accept page, no auth)
app.route('/invite', inviteAccept);
// Public: /api/eligibility/trial — trial-eligibility check for the
// marketing site's "Start a 14-day trial" CTA. Returns whether the
// visitor is eligible, the reason, and where to route them. The
// marketing JS intercepts the trial CTA and routes based on this.
// See routes/eligibility.ts for the full state machine.
app.route('/api/eligibility', eligibility);

// Note: GET / is NOT routed here — it's served by the Cloudflare Workers
// Assets feature (public/index.html = the marketing site).

// 404 — try the Workers Assets runtime 404-page first (configured via
// not_found_handling in wrangler.toml); if that doesn't apply (e.g. the
// runtime hasn't picked up the new config yet, or for /api/* paths the
// runtime passes through to here), fall back to JSON for API paths and
// to a fetched 404.html for marketing-surface paths. The API contract
// must always return JSON for /api/* and /app/*.
app.notFound(async (c) => {
  const path = c.req.path;
  // API + app surface: return JSON 404 (preserves the existing contract).
  if (path.startsWith('/api/') || path.startsWith('/app/')) {
    return c.json({ error: 'not_found', path }, 404);
  }
  // Marketing surface + every other 404: 301 to the apex (/).
  // The user asked for 404s to funnel back to the home page so
  // visitors who hit a stale link or typo don't see a dead end.
  return c.redirect('https://tidyhq.app/', 301);
});

// 500
app.onError((err, c) => {
  console.error('unhandled', err);
  return c.json({ error: 'internal_server_error', message: err.message }, 500);
});

// Cron handler (week 7) — runs daily for trial emails + expiry.
// See src/cron.ts for the full schedule. Wired via [triggers] crons
// in wrangler.toml.
import { handleScheduled } from './cron';

// Cloudflare Workers module: default object has `fetch` (the Hono app)
// and `scheduled` (the cron handler). Both bindings are defined in
// wrangler.toml. See https://developers.cloudflare.com/workers/runtime-apis/handlers/scheduled/
//
// For tests: the test suite uses the named `app` export below to
// call `app.fetch(new Request(...))` directly.
export { app };
export default {
  fetch: app.fetch,
  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(handleScheduled(event, env, ctx));
  },
};
