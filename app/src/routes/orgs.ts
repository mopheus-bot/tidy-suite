/**
 * /api/orgs — Organization management.
 *
 * v0.7 surface:
 *   GET  /api/orgs         — list orgs the current user is a member of.
 *                            Marks the active one (from cookie) with
 *                            `isActive: true` so the switcher can show it.
 *   GET  /api/orgs/active  — get the user's current active org (cookie-
 *                            driven, falls back to first membership).
 *   POST /api/orgs         — create a new org (caller becomes owner).
 *   POST /api/orgs/switch  — change the active org. Sets the
 *                            `tidy_active_org` cookie and returns the
 *                            new active org. Membership is verified.
 */
import { Hono } from 'hono';
import { and, asc, eq, ne } from 'drizzle-orm';
import { getCookie, setCookie } from 'hono/cookie';
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import { ACTIVE_ORG_COOKIE, type SessionUser } from '../lib/auth-middleware';
import { addResendDomain, getResendDomain, deleteResendDomain, sendEmail } from '../lib/email';
import { validateMailSlug } from '../lib/mail-slug';
import {
  connectCloudflare,
  disconnectCloudflare,
  resyncCloudflareRecords,
  getPath3Status,
} from '../lib/tenant-cf-setup';

function generateId(): string {
  return crypto.randomUUID().replace(/-/g, '');
}

const orgs = new Hono<{ Bindings: Env; Variables: { user: SessionUser } }>();

// Auth middleware: every orgs route requires a session.
orgs.use('*', async (c, next) => {
  const ba = createAuth(c.env);
  const session = await ba.api.getSession({ headers: c.req.raw.headers });
  if (!session) {
    return c.json({ error: 'unauthorized' }, 401);
  }
  c.set('user', session.user as SessionUser);
  await next();
});

// GET /api/orgs — list orgs the user is a member of, with `isActive` marker.
orgs.get('/', async (c) => {
  const db = getDb(c.env.DB);
  const user = c.get('user');

  const rows = await db
    .select({
      id: schema.organizations.id,
      name: schema.organizations.name,
      role: schema.members.role,
      createdAt: schema.organizations.createdAt,
    })
    .from(schema.members)
    .innerJoin(schema.organizations, eq(schema.members.orgId, schema.organizations.id))
    .where(eq(schema.members.userId, user.id))
    .orderBy(asc(schema.organizations.createdAt));

  const cookieOrgId = getCookie(c, ACTIVE_ORG_COOKIE);
  // isActive honors the cookie first, then falls back to the first row.
  const activeId = cookieOrgId && rows.some((r) => r.id === cookieOrgId)
    ? cookieOrgId
    : (rows[0]?.id ?? null);

  return c.json({
    orgs: rows.map((r) => ({ ...r, isActive: r.id === activeId })),
  });
});

// GET /api/orgs/active — get the user's "active" org.
// v0.7: cookie-driven, falls back to the first membership.
orgs.get('/active', async (c) => {
  const db = getDb(c.env.DB);
  const user = c.get('user');

  const rows = await db
    .select({
      id: schema.organizations.id,
      name: schema.organizations.name,
      role: schema.members.role,
      createdAt: schema.organizations.createdAt,
    })
    .from(schema.members)
    .innerJoin(schema.organizations, eq(schema.members.orgId, schema.organizations.id))
    .where(eq(schema.members.userId, user.id))
    .orderBy(asc(schema.organizations.createdAt));

  if (rows.length === 0) {
    return c.json({ error: 'no_org', message: 'User has no organization. POST /api/orgs to create one.' }, 404);
  }

  const cookieOrgId = getCookie(c, ACTIVE_ORG_COOKIE);
  let active = cookieOrgId ? rows.find((r) => r.id === cookieOrgId) : undefined;
  if (!active) active = rows[0];

  // Make the choice sticky. If the cookie wasn't set or pointed somewhere
  // stale, set it now so the next request reads the right org.
  if (active && getCookie(c, ACTIVE_ORG_COOKIE) !== active.id) {
    setCookie(c, ACTIVE_ORG_COOKIE, active.id, {
      path: '/',
      maxAge: 60 * 60 * 24 * 365,
      sameSite: 'Lax',
      httpOnly: true,
    });
  }

  return c.json({ org: active });
});

// POST /api/orgs/switch — change the active org.
// Body: { orgId: string }. Verifies membership, sets the cookie.
orgs.post('/switch', async (c) => {
  const db = getDb(c.env.DB);
  const user = c.get('user');

  const body = (await c.req.json().catch(() => ({}))) as { orgId?: string };
  const orgId = typeof body.orgId === 'string' ? body.orgId.trim() : '';
  if (!orgId) {
    return c.json({ error: 'invalid_orgId', message: 'orgId is required.' }, 400);
  }

  // Verify the user is a member of the target org.
  const rows = await db
    .select({
      id: schema.organizations.id,
      name: schema.organizations.name,
      role: schema.members.role,
    })
    .from(schema.members)
    .innerJoin(schema.organizations, eq(schema.members.orgId, schema.organizations.id))
    .where(eq(schema.members.userId, user.id))
    .orderBy(asc(schema.organizations.createdAt));

  const target = rows.find((r) => r.id === orgId);
  if (!target) {
    return c.json({ error: 'not_a_member', message: 'You are not a member of that organization.' }, 403);
  }

  setCookie(c, ACTIVE_ORG_COOKIE, target.id, {
    path: '/',
    maxAge: 60 * 60 * 24 * 365,
    sameSite: 'Lax',
    httpOnly: true,
  });

  return c.json({ ok: true, org: target });
});

// POST /api/orgs — create a new org (caller becomes owner).
orgs.post('/', async (c) => {
  const db = getDb(c.env.DB);
  const user = c.get('user');

  const body = (await c.req.json().catch(() => ({}))) as { name?: string };
  const name = (body.name ?? `${user.name}'s Cleaning Co.`).trim().slice(0, 100);
  if (!name) {
    return c.json({ error: 'invalid_name', message: 'Organization name is required.' }, 400);
  }

  const orgId = generateId();
  const memberId = generateId();
  const now = new Date();

  await db.insert(schema.organizations).values({
    id: orgId,
    name,
    createdBy: user.id,
    settings: { source: 'user_created' },
    createdAt: now,
    updatedAt: now,
  });

  await db.insert(schema.members).values({
    id: memberId,
    orgId,
    userId: user.id,
    role: 'owner',
    acceptedAt: now,
    createdAt: now,
    updatedAt: now,
  });

  // Make the freshly created org the active one.
  setCookie(c, ACTIVE_ORG_COOKIE, orgId, {
    path: '/',
    maxAge: 60 * 60 * 24 * 365,
    sameSite: 'Lax',
    httpOnly: true,
  });

  return c.json({ org: { id: orgId, name, role: 'owner', createdAt: now } }, 201);
});

/**
 * PATCH /api/orgs/:id — update org settings (name, emailFrom).
 *
 * Owner-only. v2 of the email architecture (2026-08-10) introduces
 * per-org `emailFrom` so re-engage emails go out as the org's own
 * address instead of the dev's Resend account. We validate the
 * format lightly (must contain an `@` and look like `Name <email>`
 * or `email`) and rely on Resend to reject unverified domains at
 * send time. The org owner is responsible for verifying their
 * domain in Resend before the field becomes useful.
 *
 * Body: { name?: string, emailFrom?: string | null }
 *   - name: 1-100 chars, trimmed. The org's display name.
 *   - emailFrom: full RFC 5322 "Name <email@domain>" or just
 *     "email@domain", OR null to clear (fall back to env).
 *
 * Returns: { org: { id, name, emailFrom, role } }.
 *
 * Errors: 400 (validation), 401 (no session), 403 (not owner),
 * 404 (not found).
 */
orgs.patch('/:id', async (c) => {
  const db = getDb(c.env.DB);
  const user = c.get('user');
  const orgId = c.req.param('id');
  if (!orgId) return c.json({ error: 'missing_id' }, 400);

  // Owner-only.
  const memberRows = await db
    .select({ role: schema.members.role })
    .from(schema.members)
    .where(and(eq(schema.members.orgId, orgId), eq(schema.members.userId, user.id)))
    .limit(1);
  if (memberRows.length === 0) return c.json({ error: 'not_found' }, 404);
  if (memberRows[0]!.role !== 'owner') {
    return c.json({ error: 'forbidden', message: 'Only the org owner can edit org settings.' }, 403);
  }

  let body: Record<string, unknown>;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'invalid_json' }, 400);
  }
  if (!body || typeof body !== 'object') {
    return c.json({ error: 'body_required' }, 400);
  }

  const updates: Partial<typeof schema.organizations.$inferInsert> = { updatedAt: new Date() };
  if (body.name !== undefined) {
    if (typeof body.name !== 'string') return c.json({ error: 'name must be a string' }, 400);
    const trimmed = body.name.trim();
    if (trimmed.length === 0) return c.json({ error: 'name cannot be empty' }, 400);
    if (trimmed.length > 100) return c.json({ error: 'name must be ≤ 100 chars' }, 400);
    updates.name = trimmed;
  }
  if (body.mailSlug !== undefined) {
    if (body.mailSlug === null || body.mailSlug === '') {
      // Clearing the slug: drop the auto-derived emailFrom. We do
      // NOT clear `resendDomainId` — Path 2 and Path 1 are
      // independent. If the operator was using Path 2, they fall
      // back to whatever Path 1 they had set, or the shared sender.
      updates.mailSlug = null;
    } else {
      if (typeof body.mailSlug !== 'string') {
        return c.json({ error: 'mailSlug must be a string or null' }, 400);
      }
      const v = validateMailSlug(body.mailSlug);
      if (!v.ok) return c.json({ error: v.reason }, 400);
      // Reject duplicates — the DB has a partial unique index
      // (migration 0016) that catches this on the write, but we
      // return a clean 409 instead of letting D1 throw a 500.
      const dup = await db
        .select({ id: schema.organizations.id })
        .from(schema.organizations)
        .where(and(eq(schema.organizations.mailSlug, v.slug), ne(schema.organizations.id, orgId)))
        .limit(1);
      if (dup.length > 0) {
        return c.json({
          error: 'mail_slug_taken',
          message: 'That slug is already in use. Pick a different one.',
        }, 409);
      }
      updates.mailSlug = v.slug;
    }
  }
  if (body.emailFrom !== undefined) {
    if (body.emailFrom === null || body.emailFrom === '') {
      // null/empty = clear. The route layer falls back to env.RESEND_FROM.
      updates.emailFrom = null;
    } else {
      if (typeof body.emailFrom !== 'string') {
        return c.json({ error: 'emailFrom must be a string or null' }, 400);
      }
      const trimmed = body.emailFrom.trim();
      if (trimmed.length > 254) {
        return c.json({ error: 'emailFrom must be ≤ 254 chars' }, 400);
      }
      // Validate. Two accepted forms:
      //   - bare:   "email@domain"
      //   - named:  "Name <email@domain>"
      // We don't try to be strict RFC 5322 — Resend will reject
      // anything Resend itself can't parse. We just check there's
      // an `@` and (if named form) the brackets balance.
      const namedMatch = /^([^<>]+)\s*<\s*([^<>\s]+@[^<>\s]+)\s*>$/.exec(trimmed);
      const bareMatch = /^[^<>\s]+@[^<>\s]+$/.exec(trimmed);
      if (!namedMatch && !bareMatch) {
        return c.json({
          error: 'emailFrom must look like "you@example.com" or "Acme Co <you@example.com>"',
        }, 400);
      }
      updates.emailFrom = trimmed;
    }
  }
  // H7d.10 (2026-08-16) — per-org default tax rate. Integer in
  // [0, 10000] basis points (0%–100%). 0 = no default tax (the
  // bid-create flow treats this as "no tax on new bids"; operator
  // can still set the rate per-bid via Quick Edit).
  if (body.defaultTaxRateBps !== undefined) {
    if (typeof body.defaultTaxRateBps !== 'number' || !Number.isInteger(body.defaultTaxRateBps) || body.defaultTaxRateBps < 0 || body.defaultTaxRateBps > 10_000) {
      return c.json({ error: 'defaultTaxRateBps must be an integer in [0, 10000]' }, 400);
    }
    updates.defaultTaxRateBps = body.defaultTaxRateBps;
  }
  if (Object.keys(updates).length === 1 /* updatedAt only */) {
    return c.json({ error: 'no_fields_to_update' }, 400);
  }

  await db
    .update(schema.organizations)
    .set(updates)
    .where(eq(schema.organizations.id, orgId));

  const updated = await db
    .select({
      id: schema.organizations.id,
      name: schema.organizations.name,
      emailFrom: schema.organizations.emailFrom,
      mailSlug: schema.organizations.mailSlug,
      role: schema.members.role,
    })
    .from(schema.organizations)
    .innerJoin(schema.members, eq(schema.members.orgId, schema.organizations.id))
    .where(and(eq(schema.organizations.id, orgId), eq(schema.members.userId, user.id)))
    .limit(1);
  return c.json({ org: updated[0] });
});

/**
 * GET /api/orgs/:id/mail-slug/check?slug=X — live availability check
 * for the /app/org-settings slug input. Returns { available: bool, reason?: string }.
 * Used as the operator types the slug — green check / red X.
 * Public-ish: any member of the org can call it (so the form can
 * use it on the client without an owner check).
 *
 * Errors: 400 (invalid slug format), 401, 404.
 */
orgs.get('/:id/mail-slug/check', async (c) => {
  const db = getDb(c.env.DB);
  const user = c.get('user');
  const orgId = c.req.param('id');
  if (!orgId) return c.json({ error: 'missing_id' }, 400);
  const slug = c.req.query('slug') ?? '';
  const v = validateMailSlug(slug);
  if (!v.ok) return c.json({ available: false, reason: v.reason }, 400);

  // Member check.
  const memberRows = await db
    .select({ id: schema.members.id })
    .from(schema.members)
    .where(and(eq(schema.members.orgId, orgId), eq(schema.members.userId, user.id)))
    .limit(1);
  if (memberRows.length === 0) return c.json({ error: 'not_found' }, 404);

  // Exclude this org's own slug from the check — saving the same
  // value shouldn't show as "taken".
  const dup = await db
    .select({ id: schema.organizations.id })
    .from(schema.organizations)
    .where(and(eq(schema.organizations.mailSlug, v.slug), ne(schema.organizations.id, orgId)))
    .limit(1);
  if (dup.length > 0) {
    return c.json({ available: false, reason: 'That slug is already in use' });
  }
  return c.json({ available: true, slug: v.slug });
});

/**
 * GET /api/orgs/:id/domain — get the org's Resend domain config.
 *
 * Returns the Resend domain object (status + DNS records) so the
 * /app/org-settings page can show "pending" / "verified" + the records
 * the operator needs to add. We poll Resend on every page load
 * (and the UI auto-polls every 30s while the page is open) so the
 * badge flips as soon as the operator finishes adding the records.
 *
 * Response: { domain: { id, name, status, records, region, createdAt } }
 *   or { domain: null } when no domain is configured.
 *
 * Errors: 401, 403 (not owner), 404, 502 (Resend failure).
 */
orgs.get('/:id/domain', async (c) => {
  const db = getDb(c.env.DB);
  const user = c.get('user');
  const orgId = c.req.param('id');
  if (!orgId) return c.json({ error: 'missing_id' }, 400);

  // Any member can read (so the org-settings page renders for everyone).
  const memberRows = await db
    .select({ role: schema.members.role })
    .from(schema.members)
    .where(and(eq(schema.members.orgId, orgId), eq(schema.members.userId, user.id)))
    .limit(1);
  if (memberRows.length === 0) return c.json({ error: 'not_found' }, 404);

  const orgRows = await db
    .select({ resendDomainId: schema.organizations.resendDomainId, emailFrom: schema.organizations.emailFrom })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, orgId))
    .limit(1);
  const org = orgRows[0];
  if (!org) return c.json({ error: 'not_found' }, 404);
  if (!org.resendDomainId) {
    return c.json({ domain: null, emailFrom: org.emailFrom });
  }

  try {
    const domain = await getResendDomain(c.env as unknown as Env, org.resendDomainId);
    // Side effect: when Resend reports 'verified' but we don't yet
    // have an emailFrom set, auto-populate it from the verified
    // domain. This is the moment the operator's setup "completes"
    // — they don't need to manually set the emailFrom after
    // verification, Tidy does it for them.
    if (domain.status === 'verified' && !org.emailFrom) {
      const autoFrom = domain.name;
      await db
        .update(schema.organizations)
        .set({ emailFrom: autoFrom, updatedAt: new Date() })
        .where(eq(schema.organizations.id, orgId));
      return c.json({ domain, emailFrom: autoFrom, autoSet: true });
    }
    return c.json({ domain, emailFrom: org.emailFrom });
  } catch (err) {
    console.error('orgs: getResendDomain failed', { orgId, err });
    const detail = err instanceof Error ? err.message : String(err);
    return c.json({ error: 'resend_failed', message: detail.slice(0, 300) }, 502);
  }
});

/**
 * POST /api/orgs/:id/domain — register a domain with Resend.
 *
 * Body: { name: "moescleaning.com" }
 *
 * Adds the domain via Resend's POST /domains, stores the returned
 * id on the org, returns the domain object so the page can show
 * the DNS records. Resend returns status='pending' immediately —
 * the operator adds the records, then the page polls until
 * status='verified' (which also auto-sets emailFrom, see GET above).
 *
 * Owner-only. Errors: 400 (validation), 401, 403, 404, 502 (Resend).
 */
orgs.post('/:id/domain', async (c) => {
  const db = getDb(c.env.DB);
  const user = c.get('user');
  const orgId = c.req.param('id');
  if (!orgId) return c.json({ error: 'missing_id' }, 400);

  // Owner-only.
  const memberRows = await db
    .select({ role: schema.members.role })
    .from(schema.members)
    .where(and(eq(schema.members.orgId, orgId), eq(schema.members.userId, user.id)))
    .limit(1);
  if (memberRows.length === 0) return c.json({ error: 'not_found' }, 404);
  if (memberRows[0]!.role !== 'owner') {
    return c.json({ error: 'forbidden', message: 'Only the org owner can manage the sending domain.' }, 403);
  }

  let body: Record<string, unknown>;
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  if (!body || typeof body !== 'object') return c.json({ error: 'body_required' }, 400);

  const name = typeof body.name === 'string' ? body.name.trim().toLowerCase() : '';
  if (!name) return c.json({ error: 'name required' }, 400);
  // Light FQDN validation. Resend does the real check, but we
  // catch the obvious errors client-side for a cleaner UX.
  if (name.length > 253) return c.json({ error: 'domain name too long' }, 400);
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(name)) {
    return c.json({ error: 'name must look like a domain (e.g. moescleaning.com)' }, 400);
  }

  try {
    const domain = await addResendDomain(c.env as unknown as Env, name);
    await db
      .update(schema.organizations)
      .set({ resendDomainId: domain.id, updatedAt: new Date() })
      .where(eq(schema.organizations.id, orgId));
    return c.json({ domain });
  } catch (err) {
    console.error('orgs: addResendDomain failed', { orgId, name, err });
    const detail = err instanceof Error ? err.message : String(err);
    return c.json({ error: 'resend_failed', message: detail.slice(0, 400) }, 502);
  }
});

/**
 * DELETE /api/orgs/:id/domain — remove the org's Resend domain.
 *
 * Deletes the domain from Resend (best-effort) and clears the
 * `resendDomainId` + `emailFrom` fields on the org. The route layer
 * falls back to env.RESEND_FROM for any subsequent sends. Owner-only.
 *
 * Use case: the operator added a wrong domain, or wants to fall
 * back to the shared sender. Idempotent — returns 200 even if no
 * domain was configured.
 */
orgs.delete('/:id/domain', async (c) => {
  const db = getDb(c.env.DB);
  const user = c.get('user');
  const orgId = c.req.param('id');
  if (!orgId) return c.json({ error: 'missing_id' }, 400);

  // Owner-only.
  const memberRows = await db
    .select({ role: schema.members.role })
    .from(schema.members)
    .where(and(eq(schema.members.orgId, orgId), eq(schema.members.userId, user.id)))
    .limit(1);
  if (memberRows.length === 0) return c.json({ error: 'not_found' }, 404);
  if (memberRows[0]!.role !== 'owner') {
    return c.json({ error: 'forbidden', message: 'Only the org owner can remove the sending domain.' }, 403);
  }

  const orgRows = await db
    .select({ resendDomainId: schema.organizations.resendDomainId })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, orgId))
    .limit(1);
  const org = orgRows[0];
  if (!org) return c.json({ error: 'not_found' }, 404);

  if (org.resendDomainId) {
    // Best-effort delete on Resend. If it fails (e.g. domain was
    // already removed via the Resend dashboard), we still clear
    // the local fields — the operator wants the local state
    // cleared either way.
    try {
      await deleteResendDomain(c.env as unknown as Env, org.resendDomainId);
    } catch (err) {
      console.error('orgs: deleteResendDomain failed (continuing)', { orgId, err });
    }
  }
  await db
    .update(schema.organizations)
    .set({ resendDomainId: null, emailFrom: null, updatedAt: new Date() })
    .where(eq(schema.organizations.id, orgId));

  return c.json({ ok: true });
});

/**
 * POST /api/orgs/:id/test-email — send a test email to the operator.
 *
 * Uses the org's current emailFrom (or env.RESEND_FROM if null) and
 * sends a real test email to the operator's own email. Lets the
 * operator verify the FROM works BEFORE relying on it for an
 * actual re-engage. Owner-only (the test reveals the env.RESEND_FROM
 * fallback, which we don't want surfaced to non-owners).
 *
 * Body: none. Sends to `user.email` (the operator's sign-in email).
 *
 * Response 200: { ok: true, messageId, sentFrom, sentTo }
 * Errors: 401, 403, 404, 500 (Resend not configured), 502 (Resend failed).
 */
orgs.post('/:id/test-email', async (c) => {
  const db = getDb(c.env.DB);
  const user = c.get('user');
  const orgId = c.req.param('id');
  if (!orgId) return c.json({ error: 'missing_id' }, 400);

  // Owner-only.
  const memberRows = await db
    .select({ role: schema.members.role })
    .from(schema.members)
    .where(and(eq(schema.members.orgId, orgId), eq(schema.members.userId, user.id)))
    .limit(1);
  if (memberRows.length === 0) return c.json({ error: 'not_found' }, 404);
  if (memberRows[0]!.role !== 'owner') {
    return c.json({ error: 'forbidden', message: 'Only the org owner can send test emails.' }, 403);
  }

  const orgRows = await db
    .select({ emailFrom: schema.organizations.emailFrom, name: schema.organizations.name })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, orgId))
    .limit(1);
  const org = orgRows[0];
  if (!org) return c.json({ error: 'not_found' }, 404);

  const env = c.env as unknown as Env;
  // PR Cloudflare Email (2026-08-12): the dispatcher in sendEmail()
  // picks Cloudflare Email Service when the from address is on an
  // onboarded domain (tidyhq.app, tidyhq.app), and Resend otherwise
  // (per-org custom domains). We accept either path being wired;
  // the actual provider is decided at send-time.
  const cloudflareReady = Boolean(env.EMAIL);
  const resendReady = Boolean(env.RESEND_API_KEY);
  if (!cloudflareReady && !resendReady) {
    return c.json({
      error: 'email_not_configured',
      message: 'Email is not configured on this environment. Set up the Cloudflare Email Service binding or RESEND_API_KEY.',
    }, 500);
  }
  const from = org.emailFrom || env.RESEND_FROM;
  if (!from) {
    return c.json({ error: 'no_from', message: 'No FROM address (set org.emailFrom or env.RESEND_FROM).' }, 500);
  }

  const subject = 'Tidy · test email from your org';
  const html = '<div style="font-family:-apple-system,sans-serif;font-size:14px;line-height:1.55;color:#222;max-width:480px;">' +
    '<p style="margin:0 0 12px;">This is a test email from your Tidy account.</p>' +
    '<p style="margin:0 0 12px;">If you can read this with the FROM showing <strong>' + escapeHtml(from) + '</strong>, your custom sender is working.</p>' +
    '<p style="margin:0 0 12px;color:#666;">Sent to ' + escapeHtml(user.email) + '. Reply to this address if you want to test the reply-to path too.</p>' +
    '</div>';
  const text = 'This is a test email from your Tidy account.\n\n' +
    'If you can read this with the FROM showing ' + from + ', your custom sender is working.\n\n' +
    'Sent to ' + user.email + '.';

  try {
    const result = await sendEmail(env, {
      from,
      to: user.email,
      subject,
      html,
      text,
      tags: [{ name: 'type', value: 'test_email' }, { name: 'org', value: orgId }],
    });
    return c.json({
      ok: true,
      messageId: result.id,
      sentFrom: from,
      sentTo: user.email,
    });
  } catch (err) {
    console.error('orgs: test-email failed', { orgId, err });
    const detail = err instanceof Error ? err.message : String(err);
    return c.json({
      error: 'resend_failed',
      message: 'Resend rejected the test send. ' + detail.slice(0, 400),
    }, 502);
  }
});

// ============================================================================
// Path 3 — per-tenant Cloudflare (DESIGN.md §10a.5, 2026-08-10)
// ============================================================================

/**
 * GET /api/orgs/:id/connect-cloudflare — get the org's Path 3 status.
 *
 * Returns the connection state + the Resend domain's verification
 * status (re-fetched live so the page can auto-poll). Any member
 * can read (so the org-settings page renders for everyone).
 *
 * Response: { status: { connected, zoneId, accountId, zoneActive,
 *                       resendStatus, resendDomainName } }
 *
 * Errors: 401, 404.
 */
orgs.get('/:id/connect-cloudflare', async (c) => {
  const db = getDb(c.env.DB);
  const user = c.get('user');
  const orgId = c.req.param('id');
  if (!orgId) return c.json({ error: 'missing_id' }, 400);

  const memberRows = await db
    .select({ id: schema.members.id })
    .from(schema.members)
    .where(and(eq(schema.members.orgId, orgId), eq(schema.members.userId, user.id)))
    .limit(1);
  if (memberRows.length === 0) return c.json({ error: 'not_found' }, 404);

  const status = await getPath3Status(c.env as unknown as Env, orgId);
  return c.json({ status });
});

/**
 * POST /api/orgs/:id/connect-cloudflare — connect the org to Path 3.
 *
 * Body: { apiToken: string, domain: string }.
 *   - apiToken: the operator's CF API token, plaintext. Encrypted
 *     server-side before persisting. Never logged, never returned.
 *   - domain: the email domain to send from (e.g. "moescleaning.com"
 *     or "mail.moescleaning.com"). Must exist as a zone (or a
 *     parent of a zone) in the operator's CF account.
 *
 * Flow: verifyToken → getUserAccount → findZoneForDomain →
 * (reuse or create Resend domain) → addDnsRecord for each Resend
 * record → encrypt + persist. See `lib/tenant-cf-setup.ts`.
 *
 * Owner-only. The encryption key must be set in env. Errors:
 * 400 (validation), 401, 403, 404, 500 (crypto), 502 (CF/Resend).
 */
orgs.post('/:id/connect-cloudflare', async (c) => {
  const db = getDb(c.env.DB);
  const user = c.get('user');
  const orgId = c.req.param('id');
  if (!orgId) return c.json({ error: 'missing_id' }, 400);

  const role = await requireOwner(c, db, user.id, orgId);
  if (role.error) return c.json({ error: role.error }, role.status as 400 | 401 | 403 | 404);

  if (!c.env.TIDY_TENANT_SECRET_ENCRYPTION_KEY) {
    return c.json({
      error: 'encryption_not_configured',
      message: 'TIDY_TENANT_SECRET_ENCRYPTION_KEY is not set on this environment. Path 3 is disabled until it is.',
    }, 500);
  }

  let body: Record<string, unknown>;
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  if (!body || typeof body !== 'object') return c.json({ error: 'body_required' }, 400);

  const apiToken = typeof body.apiToken === 'string' ? body.apiToken.trim() : '';
  const domain = typeof body.domain === 'string' ? body.domain.trim().toLowerCase() : '';

  if (!apiToken) return c.json({ error: 'apiToken required' }, 400);
  if (apiToken.length < 20 || apiToken.length > 200) {
    return c.json({ error: 'apiToken must be 20-200 chars' }, 400);
  }
  if (!/^[A-Za-z0-9_-]+$/.test(apiToken)) {
    return c.json({ error: 'apiToken contains invalid characters' }, 400);
  }
  if (!domain) return c.json({ error: 'domain required' }, 400);
  if (domain.length > 253) return c.json({ error: 'domain too long' }, 400);
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) {
    return c.json({ error: 'domain must look like "moescleaning.com"' }, 400);
  }

  const result = await connectCloudflare(c.env as unknown as Env, orgId, apiToken, domain);
  if (!result.ok) {
    // Map reason → status code. crypto_failed is a server config
    // issue (500). token_invalid is the operator's fault (400).
    // zone_not_found means the operator hasn't added the domain
    // to CF yet (422 — "I understood but can't fulfill").
    const status =
      result.reason === 'crypto_failed' ? 500
      : result.reason === 'token_invalid' ? 400
      : result.reason === 'zone_not_found' ? 422
      : 502;
    return c.json({ error: result.reason, message: result.hint }, status);
  }
  return c.json({
    ok: true,
    zone: result.zone,
    resendDomain: result.resendDomain,
    account: { id: result.account.id, email: result.account.email, name: result.account.name },
    recordsAdded: result.recordsAdded,
    recordsSkipped: result.recordsSkipped,
  });
});

/**
 * DELETE /api/orgs/:id/connect-cloudflare — disconnect Path 3.
 *
 * Clears the encrypted CF token, account id, and zone id. Does NOT
 * delete the DNS records from CF (the operator might want them)
 * and does NOT delete the Resend domain (the operator might want
 * to keep using it via Path 1's manual flow). Idempotent.
 *
 * Owner-only. Errors: 401, 403, 404.
 */
orgs.delete('/:id/connect-cloudflare', async (c) => {
  const db = getDb(c.env.DB);
  const user = c.get('user');
  const orgId = c.req.param('id');
  if (!orgId) return c.json({ error: 'missing_id' }, 400);

  const role = await requireOwner(c, db, user.id, orgId);
  if (role.error) return c.json({ error: role.error }, role.status as 401 | 403 | 404);

  const result = await disconnectCloudflare(c.env as unknown as Env, orgId);
  return c.json({ ok: true, cleared: result.cleared });
});

/**
 * POST /api/orgs/:id/connect-cloudflare/resync — re-add any
 * Resend records that are missing from the CF zone.
 *
 * Use case: the operator accidentally deleted a record, or edited
 * one of the values and now Resend can't verify. We re-fetch the
 * Resend records and add any that are missing in CF.
 *
 * Owner-only. Errors: 401, 403, 404, 500 (crypto/decrypt), 502.
 */
orgs.post('/:id/connect-cloudflare/resync', async (c) => {
  const db = getDb(c.env.DB);
  const user = c.get('user');
  const orgId = c.req.param('id');
  if (!orgId) return c.json({ error: 'missing_id' }, 400);

  const role = await requireOwner(c, db, user.id, orgId);
  if (role.error) return c.json({ error: role.error }, role.status as 401 | 403 | 404);

  const result = await resyncCloudflareRecords(c.env as unknown as Env, orgId);
  if (!result.ok) {
    const status =
      result.reason === 'crypto_failed' ? 500
      : result.reason === 'not_connected' || result.reason === 'no_resend_domain' ? 422
      : 502;
    return c.json({ error: result.reason, message: result.hint }, status);
  }
  return c.json({ ok: true, recordsAdded: result.recordsAdded, recordsSkipped: result.recordsSkipped });
});

/**
 * Shared owner-check helper. Returns `{ error, status }` on failure
 * (which the caller short-circuits on) or `{}` on success. We pull
 * the role check out so the four Path 3 endpoints don't repeat it.
 */
async function requireOwner(
  c: { req: { param: (k: string) => string } },
  db: ReturnType<typeof getDb>,
  userId: string,
  orgId: string,
): Promise<{ error?: string; status?: number }> {
  if (!orgId) return { error: 'missing_id', status: 400 };
  const memberRows = await db
    .select({ role: schema.members.role })
    .from(schema.members)
    .where(and(eq(schema.members.orgId, orgId), eq(schema.members.userId, userId)))
    .limit(1);
  if (memberRows.length === 0) return { error: 'not_found', status: 404 };
  if (memberRows[0]!.role !== 'owner') {
    return { error: 'forbidden', status: 403 };
  }
  return {};
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export default orgs;
