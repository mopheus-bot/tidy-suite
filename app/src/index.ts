/**
 * Tidy — main Worker entry.
 *
 * Stack: Hono on Cloudflare Workers · D1 (SQLite) · Drizzle ORM · better-auth.
 * Health check + landing redirect.
 * Auth (better-auth) + org management + signed-in app page.
 * Price profile + customer + building/area CRUD.
 * Bidding engine — calculator + draft bids + bid list/get/delete.
 * CRM, invoicing land in weeks 5–10.
 */
import { Hono, type Context } from 'hono';
import type { Env } from './lib/env';
import type { AppContext } from './lib/auth-middleware';
import health from './routes/health';
import auth from './routes/auth';
import me from './routes/me';
import orgs from './routes/orgs';
// SAML SSO config endpoints (CF Access SP proxy) (2026-08-17).
// Per docs/SECURITY-POSTURE.md: owner-only, accepts IdP metadata XML,
// creates the CF Access app, returns the SP metadata XML.
import sso from './routes/api-org-sso';
import profiles from './routes/profiles';
import customers from './routes/customers';
import buildings from './routes/buildings';
// IOS Scanner Session 1 (2026-08-23) — scan photo CRUD.
// The crew iOS app POSTs here after a scan to attach reference
// photos (damage, stains, special instructions). The flow
// Mirrors the job_photos flow in routes/schedule.ts
// but with measurement-scoped routes (not schedule-entry-scoped).
import scanPhotos from './routes/scan-photos';
import bids from './routes/bids';
// Bid-signature route removed (2026-08-19).
// DocuSeal on bids is wrong: bids are bait, signatures belong on
// contracts/invoices. The route + the `lib/docuseal.ts` createBidSignatureRequest
// caller are gone; the webhook handler + the emailLog type
// enum values stay (they'll be reused for contract signature
// Events .x per docs/CUSTOMER-PORTAL.md Phase 1.
import bidPdfPreview from './routes/bid-pdf-preview';
import bidDraftFromPreview from './routes/bid-draft-from-preview';
import docusealWebhook from './routes/docuseal-webhook';
import prospects from './routes/prospects';
import intake from './routes/intake';
import invoices from './routes/invoices';
import stripe from './routes/stripe';
import stripeWebhook from './routes/stripe-webhook';
import billing, { appBilling } from './routes/billing';
// Stripe Connect MVP (2026-08-25) — per-org merchant account
// onboarding. POST /api/billing/connect/onboard starts the Stripe
// Connect Express flow + returns the Account Link URL; GET
// /api/billing/connect/status returns the current account state.
// Mounted at /api/billing/connect (NOT /api/billing) to avoid
// shadowing the existing billing router's checkout/convert/upgrade
// routes. See docs/STRIPE-CONNECT.md for the full surface.
import billingConnect from './routes/billing-connect';
// The free-migration (2026-08-21)
// carousel form handler. Mounted at /api/migration-request
// (unauthenticated — a prospect who hasn't signed up can submit).
import apiMigrationRequest from './routes/api-migration-request';
import importRoute from './routes/import';
import seedRoute from './routes/seed';
import onboarding from './routes/onboarding';
import { teamInvites, teamMembers, publicInvites } from './routes/team';
import { crew } from './routes/crew';
// Service Provider auth context (2026-08-16).
// 11 routes: /api/sp/login, /api/sp/logout, /api/sp/me,
// /api/sp/onboard; /api/sp/jobs, /api/sp/jobs/:id;
// /api/sp/jobs/:id/{clock-in,clock-out,complete};
// /api/sp/jobs/:id/{notes,photos} + /api/sp/photos/:id/blob.
// The SP auth context is SEPARATE from better-auth: separate
// cookie (`tidy_sp_session`), separate session store
// (`service_provider_sessions` table), separate middleware
// (`requireServiceProvider` in `auth-sp-middleware.ts`).
// The /api/sp/* routes are mutually exclusive from the
// /api/auth/* routes — a browser has either `tidy_session`
// (better-auth) OR `tidy_sp_session` (SP), never both.
import spAuth from './routes/sp';
import appSp from './routes/app-sp';
// Service Provider org admin API (2026-08-16).
// 9 routes under /api/service-providers/*: invite, list,
// get, patch, delete (deactivate), assignments CRUD, audit log.
// All require auth + service_providers.read or .manage
// capability. Cross-org isolation via the `isActiveOrg` check.
import apiServiceProviders from './routes/api-service-providers';
import { schedule } from './routes/schedule';
// The design notes (2026-08-14): the /app/team/schedule week view
// Splits into two surfaces (Customers > Schedule + Team >
// Dispatch. The routes are killed in this PR; the →
// Smart-redirect for /app/team/schedule (per docs/DESIGN.md)
// lives in the redirect block below.
import appSchedule from './routes/app-schedule';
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
import appBidGenerator from './routes/app-bid-generator';
import appBidWorkspace from './routes/app-bid-workspace';
import appBidChat from './routes/app-bid-chat';
import apiBidChatStep from './routes/api-bid-chat';
import appReengagement from './routes/app-reengagement';
import appProfile from './routes/app-profile';
import appOrgSettings from './routes/app-org-settings';
// Realtime SSE endpoint. The route (2026-08-17)
// forwards authenticated requests to the OrgRealtimeDO Durable
// Object (see `routes/api-realtime.ts` + `durable-objects/org-realtime.ts`).
// Mounted at /api/realtime per the spec.
import apiRealtime from './routes/api-realtime';
import appImport from './routes/app-import';
import appProfiles from './routes/app-profiles';
import appCustomers from './routes/app-customers';
// import appBuildings from './routes/app-buildings'; // dead — /app/buildings is killed; lives inside /app/pipeline/customers
import appProspects from './routes/app-prospects';
// The design notes (2026-08-14): the Outbound tab (`/app/outbound`)
// Splits into two surfaces — Prospects > Communications
// (pre-sale emails, prospectId IS NOT NULL) and Customers >
// Communications (post-sale emails, customerId IS NOT NULL).
// The invoice list at `/app/outbound/invoices` moves to
// `/app/customers/invoices`; the invoice detail at
// `/app/outbound/invoices/:id` is killed (the popup pattern
// Is the only detail path. See docs/DESIGN.md +
import appCustomersInvoices from './routes/app-customers-invoices';
import appCustomersComms from './routes/app-customers-comms';
import appProspectsComms from './routes/app-prospects-comms';
// The design notes (2026-08-14): the last 3 sub-tab surfaces ship
// here. Bid Templates, Building Templates, and a Contracts
// Stub (per docs/DESIGN.md). The "Crews" subtab stays flagged
// `future: true` — no crews data model yet (deferred).
import appProspectsTemplates from './routes/app-prospects-templates';
import appCustomersBuildingTemplates from './routes/app-customers-building-templates';
import appCustomersContracts from './routes/app-customers-contracts';
// The design notes (2026-08-14): the /app/team page (members + invites)
// moved to /app/team/roster. /app/team is now the Team Overview
// (a new route). See app-team-overview.ts for the new page.
import appTeamOverview from './routes/app-team-overview';
import apiTeamClockStatus from './routes/api-team-clock-status';
import appTeamRoster from './routes/app-team-roster';
// Team Settings page (Task #9.5, shipped 2026-08-20).
// Per-org admin surface for every strict-policy toggle (photos
// required, GPS required, clock-in lead-only). The greyed-out UX
// Pattern (TIER-AUDIT.md): every toggle is visible to every
// tier; non-Business renders the upgrade-stub instead of the form.
// The backend route (api-team-settings.ts) enforces the same
// requireTier('business') + requireCapability('team.settings.update')
// pair, so the visual gate is paired with the API gate.
import appTeamSettings from './routes/app-team-settings';
import apiTeamSettings from './routes/api-team-settings';
// The design notes (2026-08-14): the Crews subtab ships a real page.
// Read-only directory of crew members (members.type='crew') with
// per-week activity. See app-team-crews.ts for the full spec.
import appTeamCrews from './routes/app-team-crews';
// Service provider org-admin UI (2026-08-16).
// The c stream shipped the data model + SP auth context
// The 9 org admin API endpoints. is the operator-facing
// surface that calls those APIs: the list page
// (/app/team/service-providers), the invite form, the
// per-SP detail page, + the deactivate action. The page
// Reuses the RBAC capabilities (service_providers.read
// for the list + detail, service_providers.manage for
// the invite + deactivate).
import appTeamServiceProviders from './routes/app-team-service-providers';
// The design notes (2026-08-14): the Prospects + Customers Overview
// Pages. These are the new section-home pages per docs/DESIGN.md
import appProspectsOverview from './routes/app-prospects-overview';
import appCustomersOverview from './routes/app-customers-overview';
// Dashboard (docs/DASHBOARD-WIDGET-DENSITY.md) — the data layer + widget API.
// The page render in app.ts will start consuming this.
import dashboardApi from './routes/app-dashboard-api';
import { concierge, conciergePage, adminConcierge } from './routes/concierge';
import share from './routes/share';
import shareCustomer from './routes/share-customer';
import pay from './routes/pay';
import inviteAccept from './routes/invite-accept';
import eligibility from './routes/eligibility';
import admin from './routes/admin';

const app = new Hono<AppContext>();

// ----- Middleware -----

// TOTP MFA gate middleware import (2026-08-15).
// Imported at top of the middleware section so the global
// /api/* gate (below) can use it. The same export is also
// available to per-route files (e.g. routes/app.ts uses
// `enrollmentStatus` for the page-level gate).
import { requireMfaComplete } from './lib/auth-middleware';
// Cloudflare Access SAML middleware (2026-08-17).
// Reads the `CF_Authorization` cookie, decodes the JWT payload,
// and looks up the SAML'd user by `aud` (CF Access app) +
// `email` (IdP). If found, sets `c.get('cfAccessUser')` +
// `c.get('cfAccessOrgId')` so `requireAuth` can short-circuit
// before falling through to better-auth. Wired globally below
// (before any /app/* or /api/* auth gate). The middleware
// does NOT block requests — it just annotates the context.
import { cfAccessMiddleware } from './middleware/cf-access';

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
  // For SSE responses (text/event-stream
  // with a ReadableStream body), the response headers are
  // immutable — the runtime freezes them as soon as the
  // Response is constructed with the stream body. Setting
  // X-Response-Time / X-Service on those throws
  // "Can't modify immutable headers." We wrap the set in
  // A try/catch so the SSE flow (the realtime stream)
  // doesn't 500.
  //
  // The X-Response-Time / X-Service headers are observability
  // metadata — not load-bearing. Skipping them for SSE is
  // fine (the streaming response is the important signal).
  try {
    c.res.headers.set('X-Response-Time', `${ms}ms`);
    c.res.headers.set('X-Service', 'tidy');
  } catch {
    // Immutable headers — SSE response. Skip.
  }
});

// Cloudflare Access session annotation (2026-08-17).
// Runs on EVERY request, public or private. The middleware is
// cheap (cookie read + JWT decode + 3 indexed PK lookups on a
// hot path that doesn't usually have a CF_Authorization cookie).
// It only does the DB lookups when (a) the cookie is present,
// (b) the cookie decodes cleanly, and (c) the aud + email
// claims are set. Public routes ignore the annotation; private
// routes (`requireAuth`) honor it and skip better-auth.
app.use('*', cfAccessMiddleware);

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
// In-app onboarding checklist.
app.route('/api/onboarding', onboarding);
// Protected: org management.
app.route('/api/orgs', orgs);
app.route('/api/orgs', sso);
// Realtime SSE endpoint. See (2026-08-17)
// `routes/api-realtime.ts` for the auth flow + the DO
// forward. The `requireAuth` middleware in that route
// ensures only authenticated, MFA-complete users get a
// Stream. Mounted at /api/realtime per the spec.
app.route('/api/realtime', apiRealtime);
// Protected: price profiles CRUD (week 3).
app.route('/api/profiles', profiles);
// Protected: customers CRUD (week 3).
app.route('/api/customers', customers);
// Org-admin "Enable disable (2026-08-16)
// customer portal access" API. 1 route mounted at
// /api/customers/:id/portal-access:
//   POST /api/customers/:id/portal-access
//     Body: { enabled: boolean, sendInvite?: boolean }
//     Tier: requireTier('business') (the Customer Portal
//       Lite tier per TIER-AUDIT; the full custom
//       branding from Phase 4 is Corporate-only + future).
//     On enable: sets portalAccessEnabled=1 + fires the
//       customerInvite email (org-admin-initiated variant,
//       separate from customerMagicLink) + audit log.
//     On disable: sets portalAccessEnabled=0 + revokes
//       all sessions + wipes all pending invites + audit log.
// Ships the operator-side button (the UI on the
// Customer popup. ships the customer-side
// /portal/settings/password page.
import apiCustomerPortalAccess from './routes/api-customer-portal-access';
app.route('/api/customers/:id/portal-access', apiCustomerPortalAccess);
// Protected: prospects CRUD + convert (week 8).
app.route('/api/prospects', prospects);
// Protected: invoices CRUD + manual payments + PDF (week 9).
app.route('/api/invoices', invoices);
// Stripe subscription webhook. MUST be mounted BEFORE
// the general /api/stripe router below: Hono matches in mount order,
// and the older invoice webhook at /api/stripe/webhook (inside the
// stripe router) would otherwise win and silently drop subscription
// events (`customer.subscription.*`, `invoice.payment_*`) by
// short-circuiting on the unmatched-path 404. Mount the
// DocuSeal webhook in the same "mount-before-the-general-router"
// pattern: Hono matches in mount order, and the catch-all
// handlers below would otherwise drop DocuSeal's /api/docuseal-webhook
// path before our event handler sees it.
// returning `{ignored:true,reason:"unhandled_event_type"}`. Bug
// found 2026-08-10 by replaying a real subscription.created event
// against the live Worker — the deployed bundle has the case
// labels but the live route never reaches them. See the webhook
// debug memory note in the project notes for the full timeline.
app.route('/api/stripe/webhook', stripeWebhook);
// PR DocuSeal (2026-08-12) — DocuSeal event sink. Mounted here
// (not under the catch-all /api/stripe router) so DocuSeal's
// X-DocuSeal-Signature header reaches our handler, not a Stripe
// one. Signature is verified inside the route.
app.route('/api/docuseal-webhook', docusealWebhook);
// Protected: Stripe checkout session creator for an invoice + the
// legacy invoice-only webhook receiver (week 9). Mounted AFTER
// the subscription webhook above so the subscription router wins
// the path match for /api/stripe/webhook.
app.route('/api/stripe', stripe);
//  — /app/billing page + POST /api/billing/checkout +
// POST /api/billing/convert (manual convert). Owner-only on convert.
app.route('/api/billing', billing);
app.route('/app/billing', appBilling);
// Stripe Connect — operator-side onboarding routes.
app.route('/api/billing/connect', billingConnect);
// The free-migration (2026-08-21)
// carousel form handler. Mounted at /api/migration-request.
app.route('/api/migration-request', apiMigrationRequest);
// Protected: CSV bulk-import (week 9 polish).
app.route('/api/import', importRoute);
// Protected: One-click sample data populator (prospects + invoices).
app.route('/api/seed', seedRoute);
// Protected: team-invite flow (week 10+). owner/admin create
// invites, anyone in the org lists members, owner changes roles.
app.route('/api/orgs/:id/invites', teamInvites);
app.route('/api/orgs/:id/members', teamMembers);
// Public: invite preview + auth-gated accept.
app.route('/api/invites', publicInvites);
// Crew-side endpoints.
// Both routes live in the same sub-app (mounting two sub-apps at
// the same prefix makes Hono apply the first's middleware to
// requests matching the second). Auth is per-route:
//   /api/crew/invite             — auth + owner/admin + corporate
//   /api/crew/magic-link/request — public (for re-requesting a link)
app.route('/api/crew', crew);
// Service Provider auth + APIs (2026-08-16).
// 11 routes, all under /api/sp/*:
//   POST /api/sp/login                       — public (email + password → cookie)
//   POST /api/sp/logout                      — requireServiceProvider
//   GET  /api/sp/me                          — requireServiceProvider
//   POST /api/sp/onboard — public (invite token + password → cookie;)
//   GET /api/sp/jobs — requireServiceProvider
//   GET /api/sp/jobs/:assignmentId — requireServiceProvider
//   POST /api/sp/jobs/:id/clock-in — requireServiceProvider
//   POST /api/sp/jobs/:id/clock-out — requireServiceProvider
//   POST /api/sp/jobs/:id/complete — requireServiceProvider
//   POST /api/sp/jobs/:id/notes — requireServiceProvider
//   POST /api/sp/jobs/:id/photos — requireServiceProvider (multipart → R2)
//   GET /api/sp/photos/:photoId/blob — requireServiceProvider (streams R2 bytes)
app.route('/api/sp', spAuth);
// Service Provider UI surface (2026-08-16).
// 3 routes under /app/sp*:
//   GET  /app/sp-onboard       — set-password page (public; token in query)
//   POST /app/sp-onboard       — set-password action (proxies to /api/sp/onboard)
//   GET  /app/sp               — SP dashboard (Today's / This week / All my jobs)
//   POST /app/sp/logout        — sign out (proxies to /api/sp/logout)
//
// The SP-facing routes are mutually exclusive from the
// Org-admin SP UI ('s /app/team/service-providers/*)
// AND from the regular /app/* (which requires better-auth).
// An SP session cookie does NOT grant access to /app/*,
// and a better-auth session does NOT grant access to
// /app/sp*. The two surfaces share the same spec but
// use different cookies + middleware.
app.route('/app', appSp);
// Service Provider org admin API (2026-08-16).
// 9 routes under /api/service-providers/*:
//   POST   /invite              — create SP + invite token + send email
//   GET    /                    — list SPs
//   GET    /:id                — get one
//   PATCH  /:id                — update name/phone/role
//   DELETE /:id                — deactivate (revoke sessions + delete invite)
//   GET    /:id/assignments    — list assignments
//   POST   /:id/assignments    — add assignment (UNIQUE caught as 409)
//   DELETE /:id/assignments/:aid — remove assignment
//   GET    /:id/audit-log      — list SP audit log (newest first, cap 200)
app.route('/api/service-providers', apiServiceProviders);
// Customer portal auth (2026-08-16).
// 1 route in, mounted at /api/customer/*:
//   GET /me — smoke-test endpoint (returns the current
//             customer's profile + the session expiry).
//             Verifies the requireCustomer middleware
//             end-to-end on tidyhq.app.
// Will add: /api/customer/magic-link/request,
//               /api/customer/magic-link/verify,
//               /api/customer/login,
//               /api/customer/logout,
//               /api/customer/messages.
import customer from './routes/customer';
app.route('/api/customer', customer);
// Customer portal UI sub-app (2026-08-16).
// 4 routes mounted at /portal/*:
//   GET  /           — alias → /portal/login
//   GET /login — email entry page (calls the
//                       /api/customer/magic-link/request
//                       endpoint via client-side fetch)
//   GET  /verify     — server-side magic-link click target
//                       (consumes the token + sets the
//                       session cookie + 302s to /portal/dashboard).
//                       Uses the shared
//                       consumeMagicLinkAndCreateSession helper
//                       From portal-auth.ts (same one the
//                       JSON route uses).
//   GET  /dashboard  — minimal: customer name + org name +
//                       3 counts (bids / invoices / upcoming
//                       services) + a Sign out button.
//   POST /logout — HTML-aware logout (the /api/customer/logout
//                       is the JSON variant; this one sets the
//                       cookie clear + 302s to /portal/login).
// (deferred): /portal/bids, /portal/invoices, /portal/services,
//                    /portal/messages. (deferred): org-admin
//                    "Enable portal access" UI, /portal/settings/password.
import portal from './routes/portal';
app.route('/portal', portal);
// / Task #7 — Maps handoff endpoint (2026-08-20).
// GET /api/schedule/route returns the day's ordered stops for a
// crew + the server-detected Maps provider (Google for desktop/
// Android, Apple for iOS). The client opens the returned URL
// directly — see `lib/maps-handoff.ts` for the URL builder.
import apiScheduleRoute from './routes/api-schedule-route';
app.route('/api/schedule/route', apiScheduleRoute);
// / Task #12 — Recurring schedule rules (2026-08-20).
// GET /api/recurring-rules + /:ruleId + /:ruleId/extend. The metadata
// is derived from `schedule_entries` (no `recurring_rules` table —
// Per the spec, the pattern is fully encoded in the
// entries themselves).
import apiRecurringRules from './routes/api-recurring-rules';
app.route('/api/recurring-rules', apiRecurringRules);
// / Task #12 — Recurring schedule rules page
// (2026-08-20). /app/team/recurring lists the active series;
// /app/team/recurring/:ruleId shows the detail with extend/cancel.
import appTeamRecurring from './routes/app-team-recurring';
import appTeamRecurringDetail from './routes/app-team-recurring-detail';
app.route('/app/team/recurring', appTeamRecurring);
app.route('/app/team/recurring/:ruleId', appTeamRecurringDetail);
// Office schedule CRUD. All routes gated to corporate tier.
app.route('/api/schedule', schedule);
// The design notes (2026-08-14): the office-side schedule route at
// /app/team/schedule splits into two surfaces — Customers >
// Schedule (/app/customers/schedule) and Team > Dispatch
// (/app/team/dispatch). Both render the same `schedule_entries`
// Data; the popup pattern (per docs/DESIGN.md,) handles detail
// (?entry=:id) + create (?new=1) on the list page.
// The /app/team/schedule, /app/team/schedule/new, and
// /app/team/schedule/:id routes are KILLED in this PR. The
// → smart-redirect (per docs/DESIGN.md) lives in the
// redirect block below: /app/team/schedule redirects based on
// ?customer_id (→ /app/customers/schedule) or ?crew_id (→
// /app/team/dispatch), defaulting to the customer view.
app.route('/app/schedule', appSchedule);
// Crew landing page + sign-in. /app/crew is the magic-link
// callback destination. /app/crew/sign-in lets a crew member
// request a fresh sign-in link by email. Stays at /app/crew
// (different auth from the office-side /app/team/).
app.route('/app/crew', appCrew);
app.route('/app/crew', appCrewSignIn);
// Timesheet (HTML) + CSV export. Both gated to corporate tier.
// Per docs/DESIGN.md, the office-side timesheet is at
// /app/team/timesheet (the people surface). The crew-side clock-in
// is at /app/crew (different user, different auth).
app.route('/app/team/timesheet', appTimesheet);
app.route('/app/team/timesheet.csv', appTimesheetCsv);
// Public marketing-site intake (week 8). Token-gated, no session.
app.route('/api/intake', intake);
// Protected: buildings + areas CRUD (week 3).
app.route('/api/buildings', buildings);
// IOS Scanner Session 1 (2026-08-23) — scan photos.
// Mounted as `/api/scans` so the routes become
// /api/scans/:measurementId/photos (the measurement is the
// parent entity, not the scan itself — there's no "scan id"
// because each measurement IS a scan).
app.route('/api/scans', scanPhotos);
// Protected: bid PDF preview (2026-08-12) — stateless PDF
// render for the Bid Generator workspace. Mounted BEFORE /api/bids
// because the latter contains `/:id/pdf` which would otherwise match
// `pdf` as a bid id (same route-order lesson as the chooser fix
// earlier today).
app.route('/api/bids/pdf/preview', bidPdfPreview);
// Protected: bid auto-save from the workspace (2026-08-12).
// Mounted BEFORE /api/bids for the same route-order reason as the PDF
// preview endpoint (the latter contains /:id/pdf which would otherwise
// match `draft-from-preview` as a bid id).
app.route('/api/bids/draft-from-preview', bidDraftFromPreview);
// Protected: bids + calculate (week 4).
app.route('/api/bids', bids);
// Protected: bid signature requests (PR DocuSeal, 2026-08-12).
// Bid-signature route registration removed (2026-08-19).
// Protected: bid templates (week 5).
app.route('/api/bid-templates', bidTemplates);
// Protected: building-layout templates (Level 2 docs/PRICING.md).
// Read-only list of seeded segments. Used by the building form's "Type"
// dropdown and the bid form's "Use template" prompt.
app.route('/api/building-templates', buildingTemplates);
app.route('/api/lost-bids', lostBidsApi);
// Authenticated HTML app: sign-in form (signed out) or dashboard (signed in).
app.route('/app', appPage);
// Playbook-relocation (2026-08-24) — the "Tidy playbook" moved off
// the dashboard to a dedicated page at /app/getting-started. The
// topbar's new "Getting Started" tab (left of Dashboard) links
// here. The content (the 4-stage playbook + tier-aware Send step)
// is unchanged; only the URL + the parent tab moved. See
// app-getting-started.ts and the HIDDEN-2026-08-24 comment block
// in app.ts for the rollback recipe.
import appGettingStarted from './routes/app-getting-started';
app.route('/app/getting-started', appGettingStarted);
// Authenticated: /app/prospects/bids (list, /new, /:id). All bid
// HTML routes mount at /app/prospects/bids and use internal /,
// /new,:id paths. The legacy /app/bids/* and
// /app/pipeline/bids/* URLs are 301'd below in the + →
// redirect block.
//
// Route order matters: appBidDetail's /:id catch-all would otherwise
// match literal sub-paths like /generator or /workspace as bid ids
// (bug fixed 2026-08-12 after the chooser URL showed
// "Bid not found"). All literal sub-paths must be registered BEFORE
// the :id catch-all.
// The design notes retroactive close (2026-08-14): mounts
// Re-homed at paths. The → 301 redirects in the block
// Below catch any external links pointing at the old URLs. The
// Redirect targets that installed also continue to work
// Because they point at the paths where these handlers now live.
app.route('/app/prospects/bids', appBids);
app.route('/app/prospects/bids', appBidsNew);
// Bid Generator landing page — the // chooser (per
// docs/BID-GENERATOR.md and user spec 2026-08-12). The "Bid Generator"
// Tab-subnav item in the Pipeline page points at this route. lands
// On the new workspace. are placeholders until
// ship the AI-draft and chat pages.
app.route('/app/prospects/bids/generator', appBidGenerator);
// Bid Generator workspace (2026-08-12) — the three-column
// Shell. Lands the chooser's option (Build manually). The
// /app/pipeline/bids/new route above is the OLD multi-step form,
// kept for the bid detail's "Open in builder" link (editing flow).
// The new workspace is the CREATE flow from the chooser. They
// Converge in /1c when the inline edit + live PDF preview land.
app.route('/app/prospects/bids/workspace', appBidWorkspace);
// Bid Generator chat (2026-08-13) — the "Build with chat"
// Entry point. Programmatic mode only (no LLM). will add the
// LLM mode. Mounted BEFORE the :id catch-all (same route-order
// lesson as the generator and workspace routes).
app.route('/app/prospects/bids/chat', appBidChat);
// Step endpoint for the chat. Mounted BEFORE /api/bids for the
// same route-order reason as the PDF preview endpoint (the latter
// contains /:id/pdf which would otherwise match `chat` as a
// bid id).
app.route('/api/bids/chat/step', apiBidChatStep);
// :id catch-all MUST come after all literal sub-paths above.
app.route('/app/prospects/bids', appBidDetail);
// Pipeline is a top-level page (kanban view of bid lifecycle) at
// /app/prospects/pipeline. The path /app/pipeline mounted the
// same handler — that path now 301s to here in the redirect block.
app.route('/app/prospects/pipeline', appBidsPipeline);
// Authenticated: /app/prospects/reengagement — re-engagement queue
// For bids that didn't close. (2026-08-14) locked the
// canonical URL. The previous /app/prospects/lost URL 301s to here
// (preserved for any user with browser history pointing at it —
// The page was live at that path.
// The earlier (/app/lost-bids) and (/app/pipeline/lost) URLs
// were NEVER live in production (Tidy hasn't launched); their
// Redirect rules were removed in to keep the launch
// State clean. See docs/DESIGN.md for the locked
// decision.
app.route('/app/prospects/reengagement', appReengagement);
app.route('/app/profile', appProfile);
app.route('/app/org-settings', appOrgSettings);
// Authenticated: /app/prospects/import (drag-drop CSV import).
// Path; the /app/import URL 301s to here.
app.route('/app/prospects/import', appImport);
// Authenticated: /app/prospects/profiles (list + create + edit inline).
// Path; the /app/profiles and /app/pipeline/profiles
// URLs both 301 to here.
app.route('/app/prospects/profiles', appProfiles);
// Authenticated: /app/customers/list (list + create). path;
// The /app/customers/:id (32-char hex), /app/buildings/:id,
// And /app/pipeline/customers URLs all 301 to here (the
// /app/pipeline/customers target also uses ?customer=:id / ?new=1
// / ?building=:id for the popup pattern).
app.route('/app/customers/list', appCustomers);
// Authenticated: /app/prospects/list (list + create + convert).
// Path; the /app/prospects/:id (32-char hex) and
// /app/pipeline/prospects URLs both 301 to here.
app.route('/app/prospects/list', appProspects);
// The design notes (2026-08-14): the /app/outbound/* routes are
// Killed. The Outbound tab is gone (per docs/DESIGN.md — Invoicing
// was demoted from top-level, absorbed into Customers). The
// emails split into Prospects > Communications (pre-sale) and
// Customers > Communications (post-sale), both backed by
// Email_log filtered by entity FK. The invoice list at
// /app/outbound/invoices moves to /app/customers/invoices
// (the customers list, popup pattern: ?invoice=:id for
// Detail, ?new=1 for create. The invoice detail at
// /app/outbound/invoices/:id is killed — the popup is the
// Only detail path. → redirects in the redirect block
// Below send URLs to the new paths.
app.route('/app/customers/invoices', appCustomersInvoices);
app.route('/app/customers/comms', appCustomersComms);
app.route('/app/prospects/comms', appProspectsComms);
// The design notes (2026-08-14): the last 3 NEW surfaces + the
// Contracts stub. Bid Templates + Building Templates are real
// (per-org and global seed respectively); Contracts is a
// "Coming in " stub. See docs/DESIGN.md for the spec.
app.route('/app/prospects/templates', appProspectsTemplates);
app.route('/app/customers/building-templates', appCustomersBuildingTemplates);
app.route('/app/customers/contracts', appCustomersContracts);
// Authenticated: /app/team — list + invite + role change (week 10+).
// No URL change in docs/DESIGN.md.
// The design notes (2026-08-14): /app/team is the Team Overview. The
// Members + invites page moved to /app/team/roster (mounted
// Below. The → redirect for /app/team → /app/team/roster
// Is NOT shipped (per docs/DESIGN.md) — the route at /app/team
// IS the Overview now, so the URL is repurposed. users
// who bookmarked /app/team for the members page navigate to
// /app/team/roster (linked from the Overview's "View roster" CTA).
app.route('/app/team', appTeamOverview);
app.route('/app/api/team/clock-status', apiTeamClockStatus);
// (2026-08-16) — Activity feed API. 2 routes:
//   GET /app/api/team/activity          — paginated feed (the table)
//   GET /app/api/team/activity/top-users — per-user breakdown card
// See docs/SECURITY-POSTURE.md for the spec + lib/activity.ts for
// The helper. The page at /app/team/activity (added in,
// see app-team-activity.ts) consumes these.
import apiTeamActivity from './routes/api-team-activity';
app.route('/app/api/team/activity', apiTeamActivity);
app.route('/app/team/roster', appTeamRoster);
// / Task #9.5 — Team Settings page + backend route.
app.route('/app/team/settings', appTeamSettings);
app.route('/api/team/settings', apiTeamSettings);
// Activity page. /app/team/activity (2026-08-16)
// is the per-org event feed (usageEvents + auditLog +
// service_provider_audit_log merged). Filter bar + table +
// Per-user breakdown card. See docs/SECURITY-POSTURE.md + the
// app-team-activity.ts file header for the full spec.
import appTeamActivity from './routes/app-team-activity';
app.route('/app/team/activity', appTeamActivity);
// Crews build-out. 6 new endpoints (2026-08-14)
// (POST/GET/DELETE /api/crews, POST/DELETE /api/crews/:id/members,
// POST /api/crews/:id/members/swap) + the default-lead picker
// (GET /api/team/crew-members-for-lead). The new schema is
// `crews` + `crew_members` + `crew_membership_history` (migrations
// 0038/0038b). The page at /app/team/crews calls these.
import apiCrews from './routes/api-crews';
import apiTeamLeads from './routes/api-team-leads';
app.route('/api/crews', apiCrews);
app.route('/api/team', apiTeamLeads);

// Contracts (per docs/DESIGN.md). The page (2026-08-15)
// at /app/customers/contracts + the renewal flow call these.
// `contracts` table (migration 0040) + the `bids.source_contract_id`
// column (migration 0042) are the source of truth.
import apiContracts from './routes/api-contracts';
app.route('/api/contracts', apiContracts);
// The design notes (2026-08-14): the last `future: true` subtab ships
// a real page. `/app/team/crews` is a read-only crew directory —
// one card per `members.type = 'crew'` member, with their
// jobs-this-week + hours-this-week + last-active. Corporate-tier
// Gated (matches V2-M3, same gate as `/api/crew/invite` and
// `/app/team/dispatch`). The "crew building" UX (grouping people
// into named crews like "Crew A / Crew B") requires a `crews`
// Table that doesn't exist; that lands in alongside the
// Data model. The directory is the deliverable; the
// subtab loses its `future: true` flag in this PR.
app.route('/app/team/crews', appTeamCrews);
// Service provider org-admin UI (2026-08-16).
// 4 routes mounted at /app/team/service-providers/*:
//   GET  /                       — list (filters by status + role)
//   GET  /invite                 — invite form
//   GET  /:id                    — detail (profile + assignments + audit log + deactivate)
//   POST /:id/deactivate         — deactivate action (form submit)
app.route('/app/team/service-providers', appTeamServiceProviders);

// The design notes (2026-08-14): the Prospects + Customers Overview
// Pages. These are the new section-home pages per docs/DESIGN.md
app.route('/app/prospects', appProspectsOverview);
app.route('/app/customers', appCustomersOverview);

// ---- docs/DESIGN.md (2026-08-11) + docs/DESIGN.md (2026-08-14): 301 redirects for legacy URLs.
//
// The → redirects that landed in (Pipeline tab) and
// (mounts) have been UPDATED in docs/DESIGN.md to point at paths
// (per docs/DESIGN.md). The redirect is always 301 (permanent)
// so the browser caches it for future visits. No DB query, no
// template render — pure header + Location response.
//
// The /app/* Cache-Control: no-store middleware above also runs on
// these redirects; that's intentional (per the lock at line ~95 the
// middleware's purpose is to bust the entire /app/* surface cache
// after deploys, which includes redirect responses).
//
// Query string preservation: c.redirect(to, 301) does NOT preserve
// the request's query string, so the helper below appends the
// original ?qs onto the Location when present. This matters for
// filters like /app/bids?status=draft — without preservation the
// user would land on the unfiltered list. Popup-pattern redirects
// (/app/customers/:id → ?customer=:id, /app/bids/:id → ?bid=:id,
// /app/invoices/:id → ?invoice=:id) explicitly REPLACE the query
// string with the popup param and drop any other params — the
// Popup-id target IS the relevant state. The popup-pattern
// Example was /app/buildings/:id → ?building=:id; the update
// uses the same shape but the target is now /app/customers/list
// (the customers list page) instead of /app/pipeline/customers.
function navRedirect(c: Context, to: string, opts?: { replaceQuery?: string }) {
  let location = to;
  if (opts?.replaceQuery !== undefined) {
    // Explicit override: ignore the request's query string.
    location = to + (opts.replaceQuery ? `?${opts.replaceQuery}` : '');
  } else {
    // Default: preserve the request's query string.
    const qs = c.req.url.split('?')[1];
    if (qs) location = `${to}?${qs}`;
  }
  return c.redirect(location, 301);
}

// /app/customers → /app/customers/list (customers list — was
// /app/pipeline/customers in per docs/DESIGN.md.
// /app/customers is the customers Overview (docs/DESIGN.md 2026-08-14).
// The → redirect that installed to /app/customers/list is
// No longer needed — the path IS the path now. The redirect
// would loop (301 to itself), so it's removed entirely. The new route
// registration below mounts the Overview at /app/customers.

// /app/customers/:id → /app/customers/list?customer=:id (popup
// Pattern — replaces 's /app/pipeline/customers/:id separate-route
// approach with the list+query-param popup pattern). The :id is
// constrained to 32-char lowercase hex (the generateId UUID
// Format so the path /app/customers/list, /app/customers/invoices,
// etc. don't accidentally match this redirect.
app.get('/app/customers/:id{[a-f0-9]{32}}', (c) => navRedirect(c, '/app/customers/list', { replaceQuery: `customer=${c.req.param('id')}` }));

// /app/prospects → /app/prospects/list (prospects list — was
// /app/pipeline/prospects.
// /app/prospects is the prospects Overview (docs/DESIGN.md 2026-08-14).
// The → redirect that installed to /app/prospects/list is
// No longer needed — the path IS the path now. The redirect
// would loop (301 to itself), so it's removed entirely. The new route
// registration below mounts the Overview at /app/prospects.

// /app/prospects/:id → /app/prospects/list?prospect=:id (popup
// Pattern. Constrained to 32-char hex so the paths
// /app/prospects/{bids,pipeline,lost,profiles,templates,comms,import}
// don't match this redirect.
app.get('/app/prospects/:id{[a-f0-9]{32}}', (c) => navRedirect(c, '/app/prospects/list', { replaceQuery: `prospect=${c.req.param('id')}` }));

// /app/bids → /app/prospects/bids (was /app/pipeline/bids).
app.get('/app/bids', (c) => navRedirect(c, '/app/prospects/bids'));
// /app/bids/new → /app/prospects/bids/generator (create entry —
// The chooser, which then 302s to the workspace for free or
// chat for paid). The bid popup is view-only (per lib/bid-popup.ts
// — the bid builder is too complex for a popup, so the create
// Flow stays at the path-based generator + /new route. The
// Popup-pattern spec (docs/DESIGN.md) calls ?new=1, but the
// bid entity doesn't support it (supportsCreate: false), so
// the create flow goes to the generator.
app.get('/app/bids/new', (c) => navRedirect(c, '/app/prospects/bids/generator'));
// /app/bids/:id → /app/prospects/bids?bid=:id (popup pattern —
// The design notes,,. The entity-popup script reads the
// ?bid=<id> query param and opens the shared bid popup
// (lib/bid-popup.ts). The popup is the canonical view for
// bid detail; the path-based /:id route stays live as the
// "View full details" fallback. Constrained to 32-char hex so
// Sub-paths like /app/bids/new /app/bids/generator don't
// match.
app.get('/app/bids/:id{[a-f0-9]{32}}', (c) =>
  navRedirect(c, `/app/prospects/bids?bid=${c.req.param('id')}`)
);

// /app/profiles → /app/prospects/profiles (was /app/pipeline/profiles).
app.get('/app/profiles', (c) => navRedirect(c, '/app/prospects/profiles'));

// (2026-08-14) — removed 2 historical 301s to keep the
// Launch state clean (Tidy hasn't launched; the /app/lost-bids
// And /app/pipeline/lost URLs were never live in production.
// Only /app/prospects/lost is preserved as a redirect, because the
// Page was live at that path from to and users
// May have browser history pointing at it. Per in
// The design notes

// /app/prospects/lost → /app/prospects/reengagement.
// (2026-08-14) renamed the URL + page from "Lost bids" to
// "Re-engagement" (per +). 301 for backward compat with
// any browser history / bookmarks pointing at the old path. The
// /app/lost-bids and /app/pipeline/lost URLs were never
// live in production, so their redirects were removed.
app.get('/app/prospects/lost', (c) => navRedirect(c, '/app/prospects/reengagement'));

// A11Y-011 (pass, 2026-08-22): /app/lost-bids → /app/prospects/reengagement.
// URL retired pre-launch (never live). The IA never wired the
// 301, so the URL fell through to Hono's notFound which returned
// `<pre>{"error":"not_found","path":"/app/lost-bids"}</pre>` — raw
// JSON with no `<html lang>`, no `<main>`, no `<h1>` (axe flagged 4
// rules). 301 clears A11Y-011 (html-has-lang + landmark-one-main +
// page-has-heading-one + region) + A11Y-012's sibling.
app.get('/app/lost-bids', (c) => navRedirect(c, '/app/prospects/reengagement'));

// A11Y-012 (pass, 2026-08-22): /app/admin → /app/admin/concierge.
// The base `/app/admin` (without `/concierge`) was never wired;
// only `/app/admin/concierge` exists (per adminConcierge route at line
// 1103). Same Hono notFound JSON 404 as A11Y-011. 301 clears A11Y-012.
app.get('/app/admin', (c) => navRedirect(c, '/app/admin/concierge'));

// /app/invoices → /app/customers/invoices (was /app/outbound/invoices).
app.get('/app/invoices', (c) => navRedirect(c, '/app/customers/invoices'));
// /app/invoices/:id → /app/customers/invoices?invoice=:id (popup
// Pattern — used /app/outbound/invoices/:id as a separate route.
app.get('/app/invoices/:id', (c) => navRedirect(c, '/app/customers/invoices', { replaceQuery: `invoice=${c.req.param('id')}` }));
// /app/money → /app/customers/invoices ('s /app/money tab is gone
// In; everything money-related is under Customers.
app.get('/app/money', (c) => navRedirect(c, '/app/customers/invoices'));
app.get('/app/money/invoices', (c) => navRedirect(c, '/app/customers/invoices'));
app.get('/app/money/invoices/:id', (c) => navRedirect(c, '/app/customers/invoices', { replaceQuery: `invoice=${c.req.param('id')}` }));

// ---- docs/DESIGN.md (2026-08-14): /app/outbound/* → split.
//
// The /app/outbound routes are KILLED in this PR. The hub
// Becomes two surfaces — Customers > Comms (default target for
// bare /app/outbound, the customer-side default) and Customers >
// Invoices (the invoice list moved to the path). The
// invoice detail at /app/outbound/invoices/:id is killed (the
// Popup pattern is the only detail path; the redirect
// translates :id to ?invoice=:id.
//
// /app/outbound/contracts is the contracts stub. There's no
// Contracts page yet (deferred to as a stub, real in
// ). Redirect to /app/customers (the customers Overview)
// For now — the popup pattern makes Contracts a subtab there
// when the entity ships.
app.get('/app/outbound', (c) => navRedirect(c, '/app/customers/comms'));
// /app/outbound/invoices → /app/customers/invoices (invoice
// List moved to path.
app.get('/app/outbound/invoices', (c) => navRedirect(c, '/app/customers/invoices'));
// /app/outbound/invoices/:id → /app/customers/invoices?invoice=:id
// (detail page → popup). The:id is constrained to 32-char
// Hex (the generateId UUID format) per the hotfix convention
// (see) so path segments don't accidentally match.
app.get('/app/outbound/invoices/:id{[a-f0-9]{32}}', (c) =>
  navRedirect(c, '/app/customers/invoices', { replaceQuery: `invoice=${c.req.param('id')}` })
);
// /app/outbound/contracts — contracts stub → /app/customers
// (customers Overview, until the contracts surface ships).
app.get('/app/outbound/contracts', (c) => navRedirect(c, '/app/customers'));

// /app/buildings → /app/customers/list (was /app/pipeline/customers.
// Buildings are a sub-resource of customers in both.
app.get('/app/buildings', (c) => navRedirect(c, '/app/customers/list'));
// /app/buildings/:id → /app/customers/list?building=:id. Same
// Shape, target. The list page reads ?building and surfaces a
// "This building is now inside a customer page" banner (the
// customers list page will read this same query param — see
// The design notes for the spec.
app.get('/app/buildings/:id', (c) =>
  navRedirect(c, '/app/customers/list', { replaceQuery: `building=${c.req.param('id')}` })
);

// ---- docs/DESIGN.md (2026-08-14): → URL redirects (retroactive
// Close. Per docs/DESIGN.md, the → redirects were
// Supposed to ship in (kills /app/pipeline/*), (kills
// /app/team, /app/import, /app/pipeline/profiles), and the rest
// In later PRs. through shipped without installing the
// Redirects — the routes kept serving live pages, and the
// Sub-pages (e.g. /app/prospects/bids) were never mounted
// (404). This fix re-homes the handlers at the
// Paths (so the URLs work — no page rebuilds, just URL
// Remapping AND installs the → 301 redirects (so any
// External link pointing at the URLs 301s to the URLs.
//
// All targets use the path-based detail shape (e.g.
// /app/prospects/bids/:id, /app/customers/list because the
// Handlers mounted at the paths use internal, /new,:id
// Sub-paths. The popup pattern (?bid=:id, ?customer=:id,
// ?new=1 is docs/DESIGN.md spec, but adopting it here would
// require re-rendering the list pages to read the query params
// for detail/create state. The path-based redirect is the
// No-rebuild shortcut — same destination page, just via the
// Path shape. The popup pattern is a future refinement.

// /app/pipeline → /app/prospects/pipeline (Pipeline page
// Re-homed at the path in the mount block above.
app.get('/app/pipeline', (c) => navRedirect(c, '/app/prospects/pipeline'));
// /app/pipeline/bids → /app/prospects/bids. The literal path
// matches BEFORE the /:id catch-all below (Hono matches in
// registration order).
app.get('/app/pipeline/bids', (c) => navRedirect(c, '/app/prospects/bids'));
// /app/pipeline/bids/new → /app/prospects/bids/new. Same path
// Shape; the appBidsNew handler at /app/prospects/bids
// expects the /new sub-path.
app.get('/app/pipeline/bids/new', (c) => navRedirect(c, '/app/prospects/bids/new'));
// /app/pipeline/bids/generator → /app/prospects/bids/generator.
// The chooser page (appBidGenerator) moved to the path.
app.get('/app/pipeline/bids/generator', (c) => navRedirect(c, '/app/prospects/bids/generator'));
// /app/pipeline/bids/workspace → /app/prospects/bids/workspace.
// The workspace page (appBidWorkspace) moved to the path.
app.get('/app/pipeline/bids/workspace', (c) => navRedirect(c, '/app/prospects/bids/workspace'));
// /app/pipeline/bids/chat → /app/prospects/bids/chat. The chat
// Page (appBidChat) moved to the path.
app.get('/app/pipeline/bids/chat', (c) => navRedirect(c, '/app/prospects/bids/chat'));
// /app/pipeline/bids/:id → /app/prospects/bids?bid=<id> (
// Popup pattern — docs/DESIGN.md,,. The entity-popup
// script reads the ?bid=<id> query param and opens the shared
// Bid popup (lib/bid-popup.ts). The popup is the canonical
// view; the path-based /:id route stays live as the "View full
// details" fallback. The :id is constrained to 32-char hex per
// The hotfix convention (see) so sub-paths like
// /app/pipeline/bids/new, /generator, /workspace, /chat don't
// match this redirect (they have their own literal redirects
// above, registered first).
app.get('/app/pipeline/bids/:id{[a-f0-9]{32}}', (c) =>
  navRedirect(c, `/app/prospects/bids?bid=${c.req.param('id')}`)
);
// The /app/pipeline/lost 301 was removed (2026-08-14)
// (URL was never live in production; redirect was dead weight).
// /app/pipeline/profiles → /app/prospects/profiles. The price
// Profiles page (appProfiles) moved to the path.
app.get('/app/pipeline/profiles', (c) => navRedirect(c, '/app/prospects/profiles'));
// /app/pipeline/customers → /app/customers/list. The customers
// List page (appCustomers) moved to the path. Note: the
// /app/pipeline/customers?customer=<id> detail popup and
// ?building=<id> building banner still work because the
// appCustomers handler at /app/customers/list reads the same
// query params (it's the same code, just mounted at a new path).
app.get('/app/pipeline/customers', (c) => navRedirect(c, '/app/customers/list'));
// /app/pipeline/prospects → /app/prospects/list. The prospects
// List page (appProspects) moved to the path. Same
// query-param compatibility as /app/pipeline/customers above.
app.get('/app/pipeline/prospects', (c) => navRedirect(c, '/app/prospects/list'));
// /app/import → /app/prospects/import. The CSV import page
// (appImport) moved to the path.
app.get('/app/import', (c) => navRedirect(c, '/app/prospects/import'));

// ---- docs/DESIGN.md (2026-08-11) + docs/DESIGN.md (2026-08-14): 301 redirects for URLs.
//
// (scheduling + timekeeping) was originally going to live at
// /app/schedule and /app/timesheet. Per docs/DESIGN.md, the
// Office-side surfaces moved under /app/team/* (the people
// Surface. Per docs/DESIGN.md, the schedule SPLIT into Customers > Schedule
// (when visits happen) + Team > Dispatch (which crew is assigned).
// The legacy /app/schedule/* URL 301s to /app/customers/schedule
// (the customer-context default per docs/DESIGN.md — the smart
// redirect logic based on ?customer_id / ?crew_id lives at the
// /app/team/schedule redirect in, not here, because
// /app/schedule has no query param to disambiguate.
// The crew surface (magic-link auth, /app/crew/*) stays at
// /app/crew because the field worker is a different user.
// The /app/schedule 301-redirect is (2026-08-19)
// Removed — the new /app/schedule is the unified page. The
// URL is now the URL (no redirect needed).
app.get('/app/schedule/new', (c) => navRedirect(c, '/app/schedule', { replaceQuery: 'new=1' }));
app.get('/app/schedule/:id', (c) => navRedirect(c, '/app/schedule', { replaceQuery: `entry=${c.req.param('id')}` }));
app.get('/app/timesheet', (c) => navRedirect(c, '/app/team/timesheet'));
app.get('/app/timesheet.csv', (c) => navRedirect(c, '/app/team/timesheet.csv'));

// ---- docs/DESIGN.md (2026-08-14): /app/team/schedule → split
// (smart-redirect per docs/DESIGN.md).
//
// The /app/team/schedule route is KILLED in this PR. The
// smart-redirect disambiguates based on URL query params (the
// Referer header is NOT used:
//   - ?customer_id=X  → /app/customers/schedule?customer=X&...rest
//   - ?crew_id=X      → /app/team/dispatch?crew=X&...rest
//   - (no context)    → /app/customers/schedule (default)
//
// Other query params (e.g. ?from=<ms> for the week anchor) are
// preserved on the target URL. The customer_id / crew_id params
// Are dropped from the target (they're translated to the
// customer / crew param names).
app.get('/app/team/schedule', (c) => {
  const url = new URL(c.req.url);
  const customerId = url.searchParams.get('customer_id');
  const crewId = url.searchParams.get('crew_id');
  const rest = new URLSearchParams(url.searchParams);
  if (customerId) {
    // Customer context wins per (if/elif/else ladder). Drop
    // The customer_id + crew_id params (the customer view
    // uses ?customer=<id>, not ?crew=<id>).
    rest.delete('customer_id');
    rest.delete('crew_id');
    rest.set('customer', customerId);
    const qs = rest.toString();
    return c.redirect(`/app/schedule${qs ? `?${qs}` : ''}`, 301);
  }
  if (crewId) {
    // Crew context → dispatch view. Drop the crew_id +
    // Customer_id params (the dispatch view uses ?crew=<id>,
    // not ?customer=<id>). The default view is the day view
    // (the dispatch dnd lives there). If the operator explicitly
    // picked a view (e.g. ?view=week), mergeQueryParam preserves
    // it — see the helper's docstring on /app/team/dispatch.
    rest.delete('crew_id');
    rest.delete('customer_id');
    rest.set('crew', crewId);
    // Build the destination as a relative path. The new URL ctor
    // treats the first arg as the path + the second as the base
    // (used for the host). We only emit pathname + search, which
    // is always a relative URL the browser can resolve.
    const dest = new URL('/app/schedule', c.req.url);
    rest.forEach((v, k) => dest.searchParams.set(k, v));
    if (!dest.searchParams.has('view')) {
      dest.searchParams.set('view', 'day');
    }
    return c.redirect(dest.pathname + dest.search, 301);
  }
  // No context cue — default to the customer view. Preserve the
  // original query string as-is.
  const qs = c.req.url.split('?')[1];
  return c.redirect(`/app/schedule${qs ? `?${qs}` : ''}`, 301);
});

// /app/team/schedule/new — always → /app/customers/schedule?new=1
// (default to customer context per docs/DESIGN.md).
app.get('/app/team/schedule/new', (c) =>
  navRedirect(c, '/app/schedule', { replaceQuery: 'new=1' })
);

// /app/team/schedule/:id — always → /app/customers/schedule?entry=:id
// (default to customer context per docs/DESIGN.md). The:id is a
// 32-char lowercase hex (the generateId UUID format). The regex
// Constraint matches 's hotfix convention (see) so
// path segments (e.g. /app/team/schedule/new — wait, 'new' is
// already its own route above; this is just for the 32-char hex
// entry IDs) don't accidentally match.
app.get('/app/team/schedule/:id{[a-f0-9]{32}}', (c) =>
  navRedirect(c, '/app/schedule', { replaceQuery: `entry=${c.req.param('id')}` })
);

// The schedule/dispatch fusion. The (2026-08-19)
// `/app/customers/schedule` (customer-side, week view) + `/app/team/dispatch`
// (team-side, day view + dnd) collapse into ONE URL: `/app/schedule`
// with `?view=week` (default) and `?view=day`. The legacy URLs
// 301 to the new URL with the right view param. The query string
// is preserved as-is (the `?entry=<id>` + `?new=1` patterns
// carry through to the popup on the new page).

// /app/customers/schedule → /app/schedule (the customer-side week view).
// Preserves query string (the `?entry=<id>` popup pattern + the
// `?new=1` create pattern + any customer/crew filters).
app.get('/app/customers/schedule', (c) => {
  const qs = c.req.url.split('?')[1];
  return c.redirect(`/app/schedule${qs ? `?${qs}` : ''}`, 301);
});
app.get('/app/customers/schedule/new', (c) =>
  navRedirect(c, '/app/schedule', { replaceQuery: 'new=1' })
);
app.get('/app/customers/schedule/:id{[a-f0-9]{32}}', (c) =>
  navRedirect(c, '/app/schedule', { replaceQuery: `entry=${c.req.param('id')}` })
);

// The legacy /app/team/dispatch + the legacy (2026-08-19)
// /app/team/schedule redirect to /app/schedule. The default
// view is the dispatch day view (?view=day). If the operator
// EXPLICITLY picked a view (e.g. ?view=week for the week view), we
// RESPECT that choice (the browser uses the last ?view= param, so
// blindly appending ?view=day would override it).
//
// Bug history (the hotfix that prompted this rewrite): the original
// Redirect was `qs ? '?${qs}': ''}&view=day` — appending
// ?view=day to the existing query string. When the original URL
// had ?view=week, the resulting URL was `?view=week&view=day` and
// the browser used `view=day` (the operator's choice was silently
// overridden). The fix uses the URL API to set `view` only when
// the original URL doesn't have one.
//
// The `mergeQueryParam` helper below factors this pattern so the
// same bug can't be re-introduced in any future redirect.
function mergeQueryParam(src: string, key: string, value: string): string {
  // The `src` may be a relative URL (e.g. '/app/schedule?view=day')
  // or a full URL (e.g. 'https://tidyhq.app/app/schedule?view=day').
  // The URL constructor requires a full URL. We use a placeholder base
  // so the relative URL is parsed correctly + the resulting search
  // string is what we want (the path is preserved but the return
  // value is just the search string, not the full URL).
  const BASE = 'http://placeholder';
  const url = new URL(src.startsWith('http') ? src : BASE + src);
  if (!url.searchParams.has(key)) {
    url.searchParams.set(key, value);
  }
  return url.search;
}

app.get('/app/team/dispatch', (c) => {
  // (2026-08-19). The dispatch default view is the day
  // view (the dispatch dnd lives there). The week view is the
  // customer-side summary at /app/schedule?view=week.
  return c.redirect(`/app/schedule${mergeQueryParam(c.req.url, 'view', 'day')}`, 301);
});
app.get('/app/team/dispatch/:id{[a-f0-9]{32}}', (c) =>
  navRedirect(c, '/app/schedule', { replaceQuery: `view=day&entry=${c.req.param('id')}` })
);

// Dashboard (docs/DASHBOARD-WIDGET-DENSITY.md) — the widget data API.
// Auth: requireAuth (cookie session). All endpoints live under
// /app/api/dashboard/* and return JSON only.
app.route('/app/api/dashboard', dashboardApi);

// TOTP MFA gate for /api/* (2026-08-15).
//
// Per docs/SECURITY-POSTURE.md + (locked 2026-08-15): TOTP MFA is
// REQUIRED for the Corporate tier. This global middleware fires
// AFTER `requireAuth` (which sets `c.get('user')` + `c.get('org')`)
// and short-circuits with a 403 JSON for any /api/* path where
// the user is on a Corporate-tier org and has not enabled MFA.
//
// Skip-list: /api/auth/* (better-auth's twoFactor plugin endpoints
// handle their own challenge; the gate would deadlock the verify
// flow). The other /api/* routes are all post-`requireAuth` — the
// gate short-circuits before the handler runs.
//
// Note: the global middleware in `routes/app.ts` handles the same
// gate for /app/* page requests (302 to /app/2fa-enroll). This
// one is the API mirror.
app.use('/api/*', async (c, next) => {
  const path = c.req.path;
  if (path.startsWith('/api/auth/')) {
    await next();
    return;
  }
  await requireMfaComplete(c, next);
});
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
// The Tidy-branded DocuSeal wrapper (/share/:token/sign +
// /share/:token/signed + /api/share/:token/create-submission) is
// mounted BEFORE the catch-all /:token route — same route-order
// lesson as the chooser + workspace + chat. CUSTOMER-PORTAL.md
// Phase 1 (2026-08-13).
app.route('/share', shareCustomer);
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

// (2026-08-17) — Internal HTTP endpoint to trigger the
// audit log anomaly detector on demand. Authed via a static
// ANOMALY_DETECTOR_TOKEN env var (X-Anomaly-Detector-Token header).
// The live-verify (scripts/verify-anomaly-detector.cjs) +
// ad-hoc ops requests use this. The nightly cron (src/cron.ts) does
// NOT use this — it calls runAnomalyDetector directly.
import apiCronAnomalyDetector from './routes/api-cron-anomaly-detector';
app.route('/api/_internal/anomaly-detector', apiCronAnomalyDetector);

// /api/outbound — the email preview (2026-08-17)
// Page's core API. Per docs/SECURITY-POSTURE.md (sub-slice spec):
// 5 endpoints (compose + GET + send + cancel + save-draft). The
// Preview page UI is. The call site refactor is.
import apiOutbound from './routes/api-outbound';
app.route('/api/outbound', apiOutbound);

// /app/outbound/* — the preview (2026-08-17)
// History pages. Per docs/SECURITY-POSTURE.md (sub-slice spec):
// 2 routes (preview + history). The preview page is the
// User-visible surface that the API feeds; the history
// page is the per-org chronological list of outbound_emails.
import appOutboundPreview from './routes/app-outbound-preview';
import appOutboundHistory from './routes/app-outbound-history';
// (2026-08-18) — the slim confirmation page for
// Free + Solo orgs. Same `outbound_emails` table, same shared
// dispatch helpers, different UI surface. The call sites 302
// Free/Solo orgs here (vs. Pro+ orgs to /preview).
import appOutboundConfirm from './routes/app-outbound-confirm';
app.route('/app/outbound/preview', appOutboundPreview);
app.route('/app/outbound/history', appOutboundHistory);
app.route('/app/outbound/confirm', appOutboundConfirm);

// Notification center. The page (2026-08-18)
// is the user's per-row inbox + the API is the data layer.
// The bell icon (a future sub-slice) uses the
// /api/notifications/unread-count endpoint + the Realtime
// `notification_created` event for the live update.
import appNotifications from './routes/app-notifications';
import apiNotifications from './routes/api-notifications';
app.route('/app/notifications', appNotifications);
app.route('/api/notifications', apiNotifications);

// (2026-08-18) — notification settings +
// preferences. The page is the per-user per-type opt-in
// Toggles; the API is the data layer. The email
// fan-out is a future polish.
import appSettingsNotifications from './routes/app-settings-notifications';
import apiNotificationPreferences from './routes/api-notification-preferences';
app.route('/app/settings/notifications', appSettingsNotifications);
app.route('/api/notification-preferences', apiNotificationPreferences);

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
  // 2026-08-21 (QA-pass find #2) — trailing-slash redirect for /app/.
  // The Hono router wires /app (no slash) but not /app/. Users who type
  // the URL with a slash see a JSON 404. Normalize to the canonical URL.
  if (path === '/app/') {
    return c.redirect('/app', 301);
  }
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
// Re-export the OrgRealtimeDO so (2026-08-17)
// wrangler can find the class at build time. The class is
// declared in `src/durable-objects/org-realtime.ts`; the
// `[[durable_objects.bindings]]` block in wrangler.toml
// references `OrgRealtimeDO` by name, and wrangler looks up
// the class in the Worker bundle. Re-exporting it from the
// entrypoint makes it discoverable.
export { OrgRealtimeDO } from './durable-objects/org-realtime';
export default {
  fetch: app.fetch,
  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(handleScheduled(event, env, ctx));
  },
};
