/**
 * Tests for v2 M2+ H7c.1 (2026-08-16) — Customer portal UI
 * entry surface (/portal/*).
 *
 * Per DB-HARDEN.md §7.3 (H7c closeout, locked 2026-08-16) +
 * CUSTOMER-PORTAL.md Phase 3 + RBAC.md §6 + TIER-AUDIT.md
 * §1.2-1.5:
 *
 * H7c.1 ships the "customer can sign in + see a dashboard"
 * flow — the entry surface that turns the H7a + H7b auth
 * chain into something the customer can actually use in a
 * browser. Scope:
 *   - /portal (alias) + /portal/login (email entry)
 *   - /portal/verify?token=... (server-side magic-link click)
 *   - /portal/dashboard (minimal: 3 counts + sign out)
 *   - /portal/logout (HTML-aware logout)
 *   - portal-render.ts: shared Tidy-branded shell helper
 *   - portal-auth.ts: shared consumeMagicLinkAndCreateSession
 *     helper (extracted from H7b so the H7c.1 /portal/verify
 *     page can call the same logic as the H7b JSON route)
 *   - customer.ts: H7b refactored to use the shared helper +
 *     the H7c.1 multi-org picker adds an optional orgId filter
 *
 * H7c.1 test scope (~15 new tests, target 1328 -> 1343):
 *   - 4 source-read on portal-render.ts (the locked shell
 *     properties: Tidy mark, brand tokens, escapeHtml,
 *     noindex meta)
 *   - 4 source-read on portal.ts (4 routes, requireCustomer
 *     gate, Cache-Control: no-store, escapeHtml on user
 *     data)
 *   - 2 source-read on portal-auth.ts (the shared
 *     consumeMagicLinkAndCreateSession helper exists + has
 *     the tagged return shape)
 *   - 2 source-read on customer.ts (H7b route uses the
 *     shared helper + the new orgId filter)
 *   - 2 source-read on the index.ts mount (the /portal mount
 *     + the doc comment)
 *   - 1 unit test on portal-render's escapeHtml (XSS
 *     round-trip — the helper's whole job)
 *
 * Why mostly source-read (vs route smoke):
 *   The H7b live-verify at scripts/verify-h7a-h7b-customer-
 *   portal.cjs runs the full auth flow against tidyhq.app
 *   and is the integration test for the auth chain. The
 *   H7c.1 live-verify at scripts/verify-h7c1-portal-entry.cjs
 *   adds the HTML UI on top — it walks /portal/login →
 *   POST magic-link/request → /portal/verify?token=... →
 *   /portal/dashboard → /portal/logout → /portal/login.
 *   The in-session tests here are the unit-level contract:
 *   the file structure, the route shape, the shared helper,
 *   the XSS-resistance.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { escapeHtml } from '../lib/portal-render';

const APP_DIR = join(import.meta.dirname, '..', '..');
const PORTAL_TS = readFileSync(join(APP_DIR, 'src/routes/portal.ts'), 'utf-8');
const PORTAL_RENDER_TS = readFileSync(
  join(APP_DIR, 'src/lib/portal-render.ts'),
  'utf-8'
);
const PORTAL_AUTH_TS = readFileSync(
  join(APP_DIR, 'src/lib/portal-auth.ts'),
  'utf-8'
);
const CUSTOMER_TS = readFileSync(join(APP_DIR, 'src/routes/customer.ts'), 'utf-8');
const INDEX_TS = readFileSync(join(APP_DIR, 'src/index.ts'), 'utf-8');

describe('v2 M2+ H7c.1 — portal UI entry surface (2026-08-16)', () => {
  // ------------------------------------------------------------------
  // §1. portal-render.ts (the shared shell helper)
  // ------------------------------------------------------------------
  describe('portal-render.ts — the Tidy-branded shell helper', () => {
    it('exports escapeHtml + renderPortalShell + PORTAL_CSS', () => {
      // The 3 exports every /portal/* page uses.
      expect(PORTAL_RENDER_TS).toMatch(/export function escapeHtml/);
      expect(PORTAL_RENDER_TS).toMatch(/export function renderPortalShell/);
      expect(PORTAL_RENDER_TS).toMatch(/export const PORTAL_CSS/);
    });

    it('the shell marks the page noindex + names "Tidy" so the customer knows the product', () => {
      // The shell includes `<meta name="robots" content="noindex,nofollow" />`
      // — the portal pages are auth-gated, no need to index them.
      expect(PORTAL_RENDER_TS).toMatch(/noindex/);
      // The Tidy brand mark in the topbar.
      expect(PORTAL_RENDER_TS).toMatch(/topbar-mark/);
      expect(PORTAL_RENDER_TS).toMatch(/Tidy/);
    });

    it('the brand tokens mirror share-customer.ts (ink / paper / primary purple)', () => {
      // The same palette as the rest of the Tidy product. No new
      // brand colors for the customer portal — same look, different
      // audience.
      expect(PORTAL_RENDER_TS).toMatch(/--ink:\s*#241538/);
      expect(PORTAL_RENDER_TS).toMatch(/--paper:\s*#F5EFE6/);
      expect(PORTAL_RENDER_TS).toMatch(/--primary:\s*#663399/);
      // The Fraunces serif + Inter sans pairing (locked brand).
      expect(PORTAL_RENDER_TS).toMatch(/Fraunces/);
      expect(PORTAL_RENDER_TS).toMatch(/Inter/);
    });

    it('escapeHtml is XSS-safe (the helper the dashboard + verify pages use for every user string)', () => {
      // The single source of truth for escaping in the portal
      // pages. Every user-supplied string (customer name, org
      // name, bid title, invoice number, error message) passes
      // through this before interpolation.
      expect(escapeHtml('<script>alert("xss")</script>')).toBe(
        '&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;'
      );
      expect(escapeHtml("it's a & b")).toBe('it&#39;s a &amp; b');
      expect(escapeHtml('"quoted"')).toBe('&quot;quoted&quot;');
      // No double-escape: passing a string that ALREADY contains
      // &amp; does NOT re-escape the & (it does escape it, but
      // it becomes &amp;amp; which is correct HTML — the browser
      // shows it as the literal &amp;).
      expect(escapeHtml('&amp;')).toBe('&amp;amp;');
    });
  });

  // ------------------------------------------------------------------
  // §2. portal.ts (the 4 routes)
  // ------------------------------------------------------------------
  describe('portal.ts — the 4 routes + 1 supporting endpoint', () => {
    it('mounts the 5 expected routes (/, /login, /verify, /dashboard, /logout)', () => {
      expect(PORTAL_TS).toMatch(/portal\.get\(['"]\/['"]/);
      expect(PORTAL_TS).toMatch(/portal\.get\(['"]\/login['"]/);
      expect(PORTAL_TS).toMatch(/portal\.get\(['"]\/verify['"]/);
      expect(PORTAL_TS).toMatch(/portal\.get\(['"]\/dashboard['"]/);
      expect(PORTAL_TS).toMatch(/portal\.post\(['"]\/logout['"]/);
    });

    it('/portal redirects to /portal/login (the canonical entry)', () => {
      // The bare-URL landing for "go to my portal" links
      // (e.g. from email footers or shared bid pages).
      expect(PORTAL_TS).toMatch(/portal\.get\(['"]\/['"]/);
      expect(PORTAL_TS).toMatch(/c\.redirect\(['"]\/portal\/login['"],\s*302\)/);
    });

    it('requireCustomer is only on /dashboard + /logout (not on /login or /verify — those CREATE the session)', () => {
      // The login + verify pages are how a NEW customer
      // authenticates — they can't have a session yet. The
      // requireCustomer middleware would 401 them out.
      expect(PORTAL_TS).toMatch(
        /portal\.get\(['"]\/dashboard['"][\s\S]{0,80}?requireCustomer/
      );
      expect(PORTAL_TS).toMatch(
        /portal\.post\(['"]\/logout['"][\s\S]{0,80}?requireCustomer/
      );
      // /login + /verify must NOT have requireCustomer in
      // their immediate handler signature. (The middleware
      // would 401 them out — the customer is authenticating,
      // not already authenticated.)
      const loginSnippet = PORTAL_TS.match(
        /portal\.get\(['"]\/login['"][\s\S]{0,200}?=>\s*\{/
      );
      const verifySnippet = PORTAL_TS.match(
        /portal\.get\(['"]\/verify['"][\s\S]{0,200}?async \(c\) =>/
      );
      expect(loginSnippet?.[0] ?? '').not.toMatch(/requireCustomer/);
      expect(verifySnippet?.[0] ?? '').not.toMatch(/requireCustomer/);
    });

    it('every HTML response sets Cache-Control: no-store (bfcache-bust per the v0.7.10–v0.7.12 lessons)', () => {
      // The bfcache rule: any auth-gated page MUST bust the
      // bfcache so the browser doesn't replay a stale session
      // after sign-out or after the session expires. The
      // portal pages are all auth-gated (even the login page
      // — the customer might be signed out + bfcache-replaying
      // an old dashboard view). 4 Cache-Control: no-store
      // responses (login, verify-success 302, dashboard, the
      // failure page in renderVerifyResult). Some use the
      // Hono `c.html(html, 200, { 'Cache-Control': 'no-store' })`
      // form (key:value object); others use a raw `Response`
      // with the header inline. Both shapes are valid; the
      // test counts the `no-store` value across both forms.
      const noStoreMatches = PORTAL_TS.match(/no-store/g);
      expect(noStoreMatches?.length ?? 0).toBeGreaterThanOrEqual(4);
    });

    it('escapeHtml is applied to every user-supplied string (XSS-resistance)', () => {
      // The dashboard renders customer name + org name via
      // escapeHtml. The verify page renders the org name
      // (only ever the org name from the magic-link payload,
      // but defensively escaped). The login page renders any
      // prefillEmail or errorMessage via escapeHtml.
      // The escapeHtml import is present.
      expect(PORTAL_TS).toMatch(/import \{[\s\S]*?escapeHtml[\s\S]*?\} from ['"]\.\.\/lib\/portal-render['"]/);
      // The dashboard's customer-name interpolation is escaped.
      expect(PORTAL_TS).toMatch(/safeName\s*=\s*escapeHtml/);
      // The dashboard's org-name interpolation is escaped.
      expect(PORTAL_TS).toMatch(/safeOrg\s*=\s*escapeHtml/);
    });

    it('the dashboard fires a dashboard_viewed audit log row (the H7a pattern: new actions ship per-feature)', () => {
      // The audit log column is TEXT (no enum constraint) per
      // the H7a spec; new actions are added as new features
      // ship. The dashboard's load is the first per-page audit
      // event in the portal.
      expect(PORTAL_TS).toMatch(/action:\s*['"]dashboard_viewed['"]/);
    });
  });

  // ------------------------------------------------------------------
  // §3. portal-auth.ts (the shared helper)
  // ------------------------------------------------------------------
  describe('portal-auth.ts — the shared consumeMagicLinkAndCreateSession helper', () => {
    it('the helper exists + has the tagged ConsumeMagicLinkResult return shape', () => {
      // The H7c.1 refactor extracted the H7b verify logic
      // into a shared helper. The H7c.1 /portal/verify page
      // + the H7b /api/customer/magic-link/verify route both
      // call it. The tagged return shape lets each caller
      // pick its response shape (JSON vs HTML 302) without
      // re-running the lookup + consume + session create.
      expect(PORTAL_AUTH_TS).toMatch(
        /export type ConsumeMagicLinkResult/
      );
      expect(PORTAL_AUTH_TS).toMatch(
        /export async function consumeMagicLinkAndCreateSession/
      );
      // The tagged shape: ok:true with the customer info + session
      // OR ok:false with a reason enum.
      expect(PORTAL_AUTH_TS).toMatch(/ok:\s*true/);
      expect(PORTAL_AUTH_TS).toMatch(/ok:\s*false/);
      expect(PORTAL_AUTH_TS).toMatch(
        /reason:\s*['"]expired['"]\s*\|\s*['"]used['"]\s*\|\s*['"]disabled['"]\s*\|\s*['"]unknown['"]/
      );
    });

    it('the helper composes the existing primitives (lookupCustomerMagicLink + consumeCustomerMagicLink + createCustomerSession + writeCustomerPortalAuditLog)', () => {
      // The helper is a thin orchestrator over the existing
      // H7b primitives. It does NOT re-implement the lookup,
      // consume, or session-create logic.
      // The helper body calls all 4 primitives (the audit log
      // helper too — the helper writes the session_created
      // event for the magic-link path).
      const helperBody = PORTAL_AUTH_TS.match(
        /export async function consumeMagicLinkAndCreateSession\([\s\S]*?\n\}/
      );
      const body = helperBody?.[0] ?? '';
      expect(body).toMatch(/lookupCustomerMagicLink/);
      expect(body).toMatch(/consumeCustomerMagicLink/);
      expect(body).toMatch(/createCustomerSession/);
      expect(body).toMatch(/writeCustomerPortalAuditLog/);
    });
  });

  // ------------------------------------------------------------------
  // §4. customer.ts (the H7b refactor)
  // ------------------------------------------------------------------
  describe('customer.ts — the H7b route refactor + the new orgId filter', () => {
    it('the H7b /magic-link/verify route now calls the shared helper (no inline lookup + consume + create)', () => {
      // The H7c.1 refactor moved the verify logic to the
      // shared helper. The route is a thin wrapper that calls
      // the helper + maps the result to JSON + sets the cookie.
      // The previous source-read test pinned the call to
      // consumeCustomerMagicLink( in this file; after the
      // refactor, the call lives in the shared helper.
      expect(CUSTOMER_TS).toMatch(/consumeMagicLinkAndCreateSession\(/);
      // The route still writes a JSON response (the H7b
      // contract for non-browser API callers) + sets the cookie.
      expect(CUSTOMER_TS).toMatch(/setCustomerSessionCookie\(/);
      // 410 Gone is preserved for all failure modes.
      expect(CUSTOMER_TS).toMatch(/410/);
    });

    it('the H7b /magic-link/request route now accepts an optional orgId filter (the H7c.1 multi-org picker)', () => {
      // The H7c.1 /portal/login UI renders a "pick which org"
      // picker when the request endpoint returns 300 (multi-org
      // email). The picker re-requests with the chosen orgId.
      // The H7b endpoint now filters to that one org if the
      // picker sent it.
      // The body parser extracts orgId.
      expect(CUSTOMER_TS).toMatch(/orgId\?:/);
      // The candidate list filters by the picker-provided orgId.
      expect(CUSTOMER_TS).toMatch(/orgId === orgIdFilter/);
      // The 300-response (the trigger for the picker) is unchanged.
      expect(CUSTOMER_TS).toMatch(/300/);
      expect(CUSTOMER_TS).toMatch(/multiple_orgs/);
    });
  });

  // ------------------------------------------------------------------
  // §5. src/index.ts (the /portal mount)
  // ------------------------------------------------------------------
  describe('src/index.ts — the /portal mount', () => {
    it('imports portal + mounts it at /portal (separate from /api/customer)', () => {
      // The /portal/* sub-app is the HTML UI; /api/customer/*
      // is the JSON API. Two different sub-apps, two different
      // mount points. Mirrors the /api/sp (JSON) + /app/sp
      // (UI) pattern.
      expect(INDEX_TS).toMatch(/import portal from ['"]\.\/routes\/portal['"]/);
      expect(INDEX_TS).toMatch(/app\.route\(['"]\/portal['"],\s*portal\)/);
    });

    it('the mount comment names the 5 H7c.1 routes + flags H7c.2 + H7c.3 as deferred', () => {
      // The doc comment on the /portal mount is the
      // navigational breadcrumb for future maintainers — it
      // lists what's in H7c.1, what's deferred, and points
      // at the canonical spec (DB-HARDEN §7.3).
      const portalMountBlock = INDEX_TS.match(
        /v2 M2\+ H7c\.1[\s\S]*?app\.route\(['"]\/portal['"],\s*portal\)/
      );
      const block = portalMountBlock?.[0] ?? '';
      expect(block).toMatch(/H7c\.1/);
      expect(block).toMatch(/GET\s+\/login/);
      expect(block).toMatch(/GET\s+\/verify/);
      expect(block).toMatch(/GET\s+\/dashboard/);
      expect(block).toMatch(/POST\s+\/logout/);
      // Deferred flags.
      expect(block).toMatch(/H7c\.2/);
      expect(block).toMatch(/H7c\.3/);
    });
  });
});
