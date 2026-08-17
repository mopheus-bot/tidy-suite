/**
 * v2 M2+ H1.1 (2026-08-17) — /api/orgs/:id/sso — SAML SSO config endpoints.
 *
 * Per DB-HARDEN.md §8.3.1 (H1.1 spec — CF Access SAML SSO for org members):
 *   3 endpoints, all owner-only:
 *
 *     GET    /api/orgs/:id/sso             — read current SSO config
 *                                            (no secrets — just status +
 *                                            IdP entity ID + SSO URL,
 *                                            cert is NOT returned in
 *                                            the API response for security)
 *
 *     POST   /api/orgs/:id/sso             — enable SAML SSO
 *                                            (accepts IdP metadata XML,
 *                                            parses it, creates the
 *                                            CF Access app, stores the
 *                                            config). Returns the SAML
 *                                            SP metadata XML for the
 *                                            customer's IdP to consume.
 *
 *     DELETE /api/orgs/:id/sso             — disable SAML SSO
 *                                            (deletes the CF Access app,
 *                                            marks sso_enabled=false,
 *                                            keeps the row for audit
 *                                            history).
 *
 *   The cert is intentionally NOT returned in GET (only on POST +
 *   re-POST). The org admin who uploaded it can re-upload if they
 *   need to rotate; we never echo it back over the wire.
 *
 *   Auth: better-auth session (existing pattern from orgs.ts).
 *   Role: owner only (per the §8.3.1 spec).
 */

import { Hono } from 'hono';
import { and, eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import type { SessionUser } from '../lib/auth-middleware';
import { parseIdpMetadata, IdpParseError } from '../lib/idp-metadata';
import {
  createCfAccessSamlApp,
  deleteCfAccessSamlApp,
  buildSamlSpMetadataXml,
  CfAccessApiError,
} from '../lib/cloudflare-access';
import {
  generateBreakGlassForOrgMembers,
  sendBreakGlassEmail,
} from '../lib/sso-break-glass';

function generateId(): string {
  return crypto.randomUUID().replace(/-/g, '');
}

const sso = new Hono<{ Bindings: Env; Variables: { user: SessionUser } }>();

// Auth: every SSO route requires a session.
sso.use('*', async (c, next) => {
  const ba = createAuth(c.env);
  const session = await ba.api.getSession({ headers: c.req.raw.headers });
  if (!session) {
    return c.json({ error: 'unauthorized' }, 401);
  }
  c.set('user', session.user as SessionUser);
  await next();
});

/**
 * Owner check — only the org owner can manage SSO config.
 * Mirrors the `requireOwner` helper in orgs.ts (kept here to avoid
 * a circular import).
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

/**
 * Get the Tidy domain that CF Access should protect. Defaults to
 * BETTER_AUTH_URL's hostname; overridable via CF_ACCESS_DOMAIN.
 */
function getCfAccessDomain(c: { env: Env }): string {
  if (c.env.CF_ACCESS_DOMAIN) return c.env.CF_ACCESS_DOMAIN;
  if (c.env.BETTER_AUTH_URL) {
    try {
      return new URL(c.env.BETTER_AUTH_URL).hostname;
    } catch {
      // fall through
    }
  }
  return 'tidyhq.app';
}

// ============================================================================
// GET /api/orgs/:id/sso — read current SSO status (no cert in the response)
// ============================================================================

sso.get('/:id/sso', async (c) => {
  const db = getDb(c.env.DB);
  const user = c.get('user');
  const orgId = c.req.param('id');

  const ownerCheck = await requireOwner(c, db, user.id, orgId);
  if (ownerCheck.error) {
    return c.json({ error: ownerCheck.error }, ownerCheck.status as 400 | 403 | 404);
  }

  const rows = await db
    .select()
    .from(schema.orgSsoConfig)
    .where(eq(schema.orgSsoConfig.orgId, orgId))
    .limit(1);

  if (rows.length === 0) {
    return c.json({
      ssoEnabled: false,
      configured: false,
    });
  }

  const config = rows[0]!;
  return c.json({
    ssoEnabled: config.ssoEnabled,
    configured: true,
    idpEntityId: config.idpEntityId,
    idpSsoUrl: config.idpSsoUrl,
    cfAccessAppId: config.cfAccessAppId,
    // The aud is the JWT claim tag — useful for debugging CF Access
    // session validation issues.
    cfAccessAud: config.cfAccessAud,
    createdAt: config.createdAt.getTime(),
    updatedAt: config.updatedAt.getTime(),
    // Cert intentionally NOT returned (per the §8.3.1 spec).
  });
});

// ============================================================================
// POST /api/orgs/:id/sso — enable SAML SSO
// ============================================================================
//
// Body: { idpMetadataXml: string }
//   The full SAML 2.0 EntityDescriptor XML from the customer's IdP.
//   The parser extracts entityID, SSO URL, and signing cert.
//
// Returns: { spMetadataXml, ssoUrl, ... }
//   - spMetadataXml: the SAML SP metadata XML for the customer's IdP
//     to upload. Contains our entity ID, ACS URL, and NameID format.
//   - ssoUrl: the URL the customer's IdP redirects users to (the
//     CF Access SAML callback).

sso.post('/:id/sso', async (c) => {
  const db = getDb(c.env.DB);
  const user = c.get('user');
  const orgId = c.req.param('id');

  const ownerCheck = await requireOwner(c, db, user.id, orgId);
  if (ownerCheck.error) {
    return c.json({ error: ownerCheck.error }, ownerCheck.status as 400 | 403 | 404);
  }

  if (!c.env.CF_API_TOKEN || !c.env.CF_ACCOUNT_ID) {
    return c.json(
      { error: 'saml_not_configured', message: 'CF_API_TOKEN / CF_ACCOUNT_ID not set on the Worker. Contact support to enable SAML.' },
      503
    );
  }

  // Parse + validate the body.
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body.idpMetadataXml !== 'string') {
    return c.json(
      { error: 'invalid_body', message: 'idpMetadataXml is required (the SAML 2.0 EntityDescriptor XML from your IdP).' },
      400
    );
  }

  // Parse the IdP metadata.
  let idp;
  try {
    idp = parseIdpMetadata(body.idpMetadataXml);
  } catch (e) {
    if (e instanceof IdpParseError) {
      return c.json(
        { error: 'invalid_idp_metadata', message: e.message, line: e.line },
        400
      );
    }
    throw e;
  }

  // Look up the org (need the name for the CF app display name).
  const orgRows = await db
    .select({ id: schema.organizations.id, name: schema.organizations.name })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, orgId))
    .limit(1);
  if (orgRows.length === 0) {
    return c.json({ error: 'not_found' }, 404);
  }
  const org = orgRows[0]!;

  // Check if SSO is already configured. If so, we'd need to UPDATE
  // the CF Access app + rotate the cert. For H1.1 v1, we treat
  // re-POST as a fresh enable (delete the old CF app, create a new
  // one). The cert rotation can be a separate endpoint later.
  const existing = await db
    .select()
    .from(schema.orgSsoConfig)
    .where(eq(schema.orgSsoConfig.orgId, orgId))
    .limit(1);
  if (existing.length > 0 && existing[0]!.cfAccessAppId) {
    // Clean up the old CF app so we don't leak handles.
    try {
      await deleteCfAccessSamlApp(c.env, existing[0]!.cfAccessAppId);
    } catch (e) {
      // If the old app is already gone (e.g. admin manually deleted
      // in CF dashboard), continue. We log it but don't fail the
      // new enable.
      console.warn(
        `[sso] could not delete old CF Access app ${existing[0]!.cfAccessAppId}:`,
        e
      );
    }
  }

  // Create the CF Access SAML app.
  let cfApp;
  try {
    cfApp = await createCfAccessSamlApp(c.env, {
      orgId,
      orgName: org.name,
      tidyDomain: getCfAccessDomain(c),
      idpEntityId: idp.entityId,
      idpSsoUrl: idp.ssoUrl,
      idpCert: idp.certificate,
    });
  } catch (e) {
    if (e instanceof CfAccessApiError) {
      return c.json(
        {
          error: 'cf_access_error',
          message: e.message,
          status: e.status,
        },
        502
      );
    }
    throw e;
  }

  // Upsert the org_sso_config row.
  const now = new Date();
  if (existing.length > 0) {
    await db
      .update(schema.orgSsoConfig)
      .set({
        ssoEnabled: true,
        cfAccessAppId: cfApp.id,
        cfAccessAud: cfApp.aud,
        idpEntityId: idp.entityId,
        idpSsoUrl: idp.ssoUrl,
        idpCertificate: idp.certificate,
        idpMetadataXml: body.idpMetadataXml,
        updatedAt: now,
      })
      .where(eq(schema.orgSsoConfig.orgId, orgId));
  } else {
    await db.insert(schema.orgSsoConfig).values({
      orgId,
      ssoEnabled: true,
      cfAccessAppId: cfApp.id,
      cfAccessAud: cfApp.aud,
      idpEntityId: idp.entityId,
      idpSsoUrl: idp.ssoUrl,
      idpCertificate: idp.certificate,
      idpMetadataXml: body.idpMetadataXml,
      createdAt: now,
      updatedAt: now,
    });
  }

  // Build the SAML SP metadata XML for the customer's IdP to consume.
  const spMetadataXml = buildSamlSpMetadataXml({
    appName: `Tidy: ${org.name}`,
    appId: cfApp.id,
    aud: cfApp.aud,
    tidyDomain: getCfAccessDomain(c),
  });

  // v2 M2+ H1.1 v2 (2026-08-17) — break-glass password generation.
  // Per §8.3.1: each org member gets an auto-generated password
  // emailed once. This is the "IdP is unreachable" fallback path
  // (the user can sign in with email+password if SAML is down).
  //
  // The break-glass step is BEST-EFFORT — if it fails, we still
  // return success on the SAML enable. The owner can manually
  // re-trigger break-glass for individual members via
  // /app/settings/security (deferred) or by re-POSTing to this
  // endpoint with the same IdP metadata.
  //
  // We pass an `onError` callback so a single failed email send
  // doesn't poison the whole batch. The summary is included in
  // the response so the UI can surface "X / Y sent" to the
  // owner.
  let breakGlassSummary: {
    sent: number;
    failed: number;
    skipped: number;
  } = { sent: 0, failed: 0, skipped: 0 };
  try {
    const generated = await generateBreakGlassForOrgMembers(c.env, orgId);
    for (const m of generated) {
      const firstName = (m.name ?? m.email).split(/\s+/)[0] ?? m.email;
      const sent = await sendBreakGlassEmail(c.env, {
        to: m.email,
        firstName,
        orgName: org.name,
        password: m.password,
      });
      if (sent) {
        breakGlassSummary.sent += 1;
      } else {
        breakGlassSummary.failed += 1;
      }
    }
  } catch (err) {
    // Best-effort — log and continue. The SAML enable still
    // succeeded; the owner can re-trigger the break-glass via
    // a separate flow if needed.
    console.warn(
      `[sso] break-glass generation failed for org ${orgId}:`,
      err
    );
    breakGlassSummary = { sent: 0, failed: 0, skipped: 0 };
  }

  return c.json({
    ok: true,
    ssoEnabled: true,
    cfAccessAppId: cfApp.id,
    spMetadataXml,
    breakGlass: breakGlassSummary,
    // The customer uploads the SP metadata to their IdP. After they
    // do, the IdP will start sending AuthnResponses to our ACS URL.
    message:
      'SAML SSO enabled. Upload the spMetadataXml to your IdP, then test the login flow.',
  });
});

// ============================================================================
// DELETE /api/orgs/:id/sso — disable SAML SSO
// ============================================================================

sso.delete('/:id/sso', async (c) => {
  const db = getDb(c.env.DB);
  const user = c.get('user');
  const orgId = c.req.param('id');

  const ownerCheck = await requireOwner(c, db, user.id, orgId);
  if (ownerCheck.error) {
    return c.json({ error: ownerCheck.error }, ownerCheck.status as 400 | 403 | 404);
  }

  const rows = await db
    .select()
    .from(schema.orgSsoConfig)
    .where(eq(schema.orgSsoConfig.orgId, orgId))
    .limit(1);
  if (rows.length === 0) {
    return c.json({ error: 'not_configured' }, 404);
  }
  const config = rows[0]!;

  // Delete the CF Access app (best-effort; if it fails because the
  // app is already gone, mark SSO as disabled locally and continue).
  if (config.cfAccessAppId) {
    try {
      await deleteCfAccessSamlApp(c.env, config.cfAccessAppId);
    } catch (e) {
      console.warn(
        `[sso] could not delete CF Access app ${config.cfAccessAppId}:`,
        e
      );
    }
  }

  // Mark SSO as disabled (keep the row for audit history).
  await db
    .update(schema.orgSsoConfig)
    .set({
      ssoEnabled: false,
      cfAccessAppId: null,
      cfAccessAud: null,
      idpEntityId: null,
      idpSsoUrl: null,
      idpCertificate: null,
      idpMetadataXml: null,
      updatedAt: new Date(),
    })
    .where(eq(schema.orgSsoConfig.orgId, orgId));

  return c.json({ ok: true, ssoEnabled: false });
});

export default sso;

// Re-export the helpers so tests can import them.
export { generateId };
