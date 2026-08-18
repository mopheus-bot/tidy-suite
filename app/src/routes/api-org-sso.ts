/**
 * v2 M2+ H1.1 v3 (2026-08-17) — /api/orgs/:id/sso — multi-IdP SSO
 * config endpoints.
 *
 * Per DB-HARDEN.md §8.3.1 (H1.1 spec — CF Access SAML SSO for org
 * members). The v3 release adds multi-IdP support (Q1.1.c — locked
 * 2026-08-17): an org can now have N IdPs (e.g. Okta for
 * engineering + Azure AD for field crews) with each IdP getting
 * its own `idp_priority` row. The lookup in `cf-access.ts` is by
 * the cookie's `aud` claim, which is unique per IdP (each CF
 * Access app = 1 IdP, period).
 *
 * Endpoints (all owner-only):
 *
 *   GET    /api/orgs/:id/sso
 *     Read the org's SSO state.
 *     Returns: { ssoEnabled, idps: [{ id, idpPriority, idpEntityId,
 *                                     idpSsoUrl, cfAccessAppId,
 *                                     cfAccessAud, createdAt,
 *                                     updatedAt }, ...] }
 *     The cert is intentionally NOT returned in GET (only on POST
 *     + re-POST). The org admin who uploaded it can re-upload if
 *     they need to rotate; we never echo it back over the wire.
 *
 *   POST   /api/orgs/:id/sso
 *     Add a new IdP. Body: { idpMetadataXml: string, idpPriority?:
 *     number }
 *     - idpPriority is optional. If omitted, the next available
 *       priority (MAX(priority) + 1) is used.
 *     - Creates a CF Access SAML app via the CF API.
 *     - Stores the IdP config in `org_sso_idp` + flips
 *       `org_sso_config.sso_enabled = true` if this is the first
 *       IdP for the org.
 *     - Returns the SAML SP metadata XML for the customer's IdP
 *       to consume + the new IdP row.
 *     - On the first IdP enable, triggers the break-glass email
 *       generator (per H1.1 v2). On subsequent IdPs, the
 *       break-glass is NOT re-fired (existing members already
 *       have passwords).
 *
 *   DELETE /api/orgs/:id/sso?idpPriority=N
 *     Delete a specific IdP. Query param `idpPriority` is
 *     required. If this was the last IdP, the CF Access app is
 *     deleted + `org_sso_config.sso_enabled` is flipped to false.
 *     Break-glass passwords are NOT rotated (they stay valid for
 *     future re-enables).
 *
 *   DELETE /api/orgs/:id/sso (no query param)
 *     Delete ALL IdPs for the org (disable SSO entirely). Each
 *     CF Access app is deleted. `org_sso_config.sso_enabled` is
 *     flipped to false. The `org_sso_config` row is kept (just
 *     the flag) for audit history.
 *
 * Auth: better-auth session (existing pattern from orgs.ts).
 * Role: owner only (per the §8.3.1 spec).
 */

import { Hono } from 'hono';
import { and, eq, sql } from 'drizzle-orm';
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
// GET /api/orgs/:id/sso — read current SSO state (no cert in the response)
// ============================================================================

sso.get('/:id/sso', async (c) => {
  const db = getDb(c.env.DB);
  const user = c.get('user');
  const orgId = c.req.param('id');

  const ownerCheck = await requireOwner(c, db, user.id, orgId);
  if (ownerCheck.error) {
    return c.json({ error: ownerCheck.error }, ownerCheck.status as 400 | 403 | 404);
  }

  // v3: read the sso_enabled flag + the IdP list separately.
  const configRows = await db
    .select()
    .from(schema.orgSsoConfig)
    .where(eq(schema.orgSsoConfig.orgId, orgId))
    .limit(1);
  const config = configRows[0] ?? null;
  const ssoEnabled = config?.ssoEnabled ?? false;

  // List IdPs ordered by idp_priority ASC. (Lower = higher priority;
  // 0 is the default for the first IdP.)
  const idpRows = await db
    .select({
      id: schema.orgSsoIdp.id,
      idpPriority: schema.orgSsoIdp.idpPriority,
      // v4: include the IdP handle so the UI can detect a
      // "SAML config was silently dropped" row (cfAccessIdpId
      // is null on v1/v2/v3 rows that were created without an
      // IdP — the operator must add the IdP + policy in the
      // CF dashboard for SAML to work end-to-end).
      cfAccessIdpId: schema.orgSsoIdp.cfAccessIdpId,
      cfAccessAppId: schema.orgSsoIdp.cfAccessAppId,
      cfAccessAud: schema.orgSsoIdp.cfAccessAud,
      idpEntityId: schema.orgSsoIdp.idpEntityId,
      idpSsoUrl: schema.orgSsoIdp.idpSsoUrl,
      createdAt: schema.orgSsoIdp.createdAt,
      updatedAt: schema.orgSsoIdp.updatedAt,
    })
    .from(schema.orgSsoIdp)
    .where(eq(schema.orgSsoIdp.orgId, orgId))
    .orderBy(schema.orgSsoIdp.idpPriority);

  return c.json({
    ssoEnabled,
    configured: idpRows.length > 0,
    idps: idpRows.map((r) => ({
      id: r.id,
      idpPriority: r.idpPriority,
      // v4: include the IdP handle. Null = the SAML config
      // was silently dropped (v1/v2/v3 row, or the CF token
      // didn't have the right scope). The UI can show a
      // "needs dashboard config" warning in that case.
      cfAccessIdpId: r.cfAccessIdpId,
      // The aud is the JWT claim tag — useful for debugging CF
      // Access session validation issues.
      cfAccessAppId: r.cfAccessAppId,
      cfAccessAud: r.cfAccessAud,
      idpEntityId: r.idpEntityId,
      idpSsoUrl: r.idpSsoUrl,
      createdAt: r.createdAt.getTime(),
      updatedAt: r.updatedAt.getTime(),
      // Cert intentionally NOT returned (per the §8.3.1 spec).
    })),
  });
});

// ============================================================================
// POST /api/orgs/:id/sso — add a new IdP (or replace an existing one)
// ============================================================================
//
// Body: {
//   idpMetadataXml: string,
//   idpPriority?: number  // optional; default = MAX(priority) + 1
// }
//
// Returns: { ok, spMetadataXml, idp, ssoEnabled, breakGlass? }
//
// Behavior:
//   - Parses the IdP metadata, creates a CF Access app, stores the
//     IdP config in org_sso_idp.
//   - If this is the FIRST IdP for the org, flips
//     org_sso_config.sso_enabled to true + triggers the
//     break-glass email generator.
//   - If this is a subsequent IdP, the break-glass is NOT
//     re-fired (existing members already have passwords; the
//     new IdP will not generate new break-glass credentials
//     unless the user triggers a manual "rotate break-glass"
//     flow, which is deferred to a follow-up).
//   - The idp_priority is unique per org (enforced by the
//     `org_sso_idp_org_priority_idx` unique index). If a
//     collision occurs, the API returns 409.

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
  // idpPriority is optional. If provided, must be a non-negative integer.
  let requestedPriority: number | null = null;
  if (body.idpPriority !== undefined && body.idpPriority !== null) {
    if (typeof body.idpPriority !== 'number' || !Number.isInteger(body.idpPriority) || body.idpPriority < 0) {
      return c.json(
        { error: 'invalid_idp_priority', message: 'idpPriority must be a non-negative integer (0 = highest priority).' },
        400
      );
    }
    requestedPriority = body.idpPriority;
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

  // Count existing IdPs (to know if this is the first enable, and
  // to compute the next priority if the client didn't specify).
  const existingIdpRows = await db
    .select({
      id: schema.orgSsoIdp.id,
      idpPriority: schema.orgSsoIdp.idpPriority,
      cfAccessAppId: schema.orgSsoIdp.cfAccessAppId,
    })
    .from(schema.orgSsoIdp)
    .where(eq(schema.orgSsoIdp.orgId, orgId));
  const isFirstIdp = existingIdpRows.length === 0;

  // Resolve the idp_priority. If the client didn't specify,
  // use MAX(priority) + 1 (or 0 if this is the first IdP).
  let idpPriority: number;
  if (requestedPriority !== null) {
    // Check for a collision with an existing row.
    const collision = existingIdpRows.find(
      (r) => r.idpPriority === requestedPriority
    );
    if (collision) {
      return c.json(
        {
          error: 'idp_priority_conflict',
          message: `An IdP with idpPriority=${requestedPriority} already exists for this org. Pick a different priority.`,
        },
        409
      );
    }
    idpPriority = requestedPriority;
  } else if (isFirstIdp) {
    idpPriority = 0;
  } else {
    const maxPriority = existingIdpRows.reduce(
      (m, r) => Math.max(m, r.idpPriority),
      -1
    );
    idpPriority = maxPriority + 1;
  }

  // Create the CF Access SAML app + IdP. v4 splits the v1
  // inline `saml_config` into separate IdP + app resources
  // (the 2026 CF API silently dropped the v1 inline shape).
  // The new flow returns `{ app, idpId, warnings }` — the
  // warnings array surfaces any scope-blocker (e.g. the
  // token doesn't have "Access: Identity Providers Write").
  // The app is still created; the operator can fix the SAML
  // config in the CF dashboard after.
  let cfResult: Awaited<ReturnType<typeof createCfAccessSamlApp>>;
  try {
    cfResult = await createCfAccessSamlApp(c.env, {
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

  const now = new Date();
  const newIdpId = generateId();

  // Insert the new IdP row.
  try {
    await db.insert(schema.orgSsoIdp).values({
      id: newIdpId,
      orgId,
      idpPriority,
      // v4: store the IdP handle alongside the app handle
      // (nullable for backwards compat with v1 / v2 / v3 rows
      // that were created without an IdP).
      cfAccessIdpId: cfResult.idpId,
      cfAccessAppId: cfResult.app.id,
      cfAccessAud: cfResult.app.aud,
      idpEntityId: idp.entityId,
      idpSsoUrl: idp.ssoUrl,
      idpCertificate: idp.certificate,
      idpMetadataXml: body.idpMetadataXml,
      createdAt: now,
      updatedAt: now,
    });
  } catch (e) {
    // The unique index on (org_id, idp_priority) would throw
    // here if there's a race (a concurrent POST with the same
    // priority). Clean up the CF app + IdP we just created so
    // we don't leak handles, then return 409.
    try {
      await deleteCfAccessSamlApp(c.env, cfResult.app.id, cfResult.idpId);
    } catch (cleanupErr) {
      console.warn(
        `[sso] could not clean up CF Access app ${cfResult.app.id} after unique-index collision:`,
        cleanupErr
      );
    }
    console.warn(`[sso] unique-index collision on (orgId=${orgId}, idpPriority=${idpPriority}):`, e);
    return c.json(
      {
        error: 'idp_priority_conflict',
        message: `An IdP with idpPriority=${idpPriority} already exists for this org. Pick a different priority.`,
      },
      409
    );
  }

  // Upsert the org_sso_config flag row (insert if first IdP, or
  // update sso_enabled to true if it was previously false).
  if (isFirstIdp) {
    await db.insert(schema.orgSsoConfig).values({
      orgId,
      ssoEnabled: true,
      createdAt: now,
      updatedAt: now,
    });
  } else {
    // /* @allow-raw */ — the org_sso_config row may not exist yet
    // (an IdP could exist from a prior deploy that didn't create
    // the flag row). Use a conditional UPDATE that no-ops if no
    // row exists, then INSERT if the UPDATE affected 0 rows.
    /* @allow-raw */
    const updated = await db
      .update(schema.orgSsoConfig)
      .set({ ssoEnabled: true, updatedAt: now })
      .where(eq(schema.orgSsoConfig.orgId, orgId))
      .returning({ orgId: schema.orgSsoConfig.orgId });
    if (updated.length === 0) {
      await db.insert(schema.orgSsoConfig).values({
        orgId,
        ssoEnabled: true,
        createdAt: now,
        updatedAt: now,
      });
    }
  }

  // Build the SAML SP metadata XML for the customer's IdP to consume.
  const spMetadataXml = buildSamlSpMetadataXml({
    appName: `Tidy: ${org.name}`,
    appId: cfResult.app.id,
    aud: cfResult.app.aud,
    tidyDomain: getCfAccessDomain(c),
  });

  // v2 M2+ H1.1 v2 (2026-08-17) — break-glass password generation.
  //
  // Per §8.3.1: each org member gets an auto-generated password
  // emailed once. We only fire the break-glass on the FIRST IdP
  // enable for the org. Subsequent IdPs (e.g. a customer adding
  // Azure AD after Okta) don't need new break-glass credentials
  // — the existing ones still work for the email+password
  // fallback.
  //
  // The break-glass step is BEST-EFFORT — if it fails, we still
  // return success on the SAML enable.
  let breakGlassSummary:
    | { sent: number; failed: number; skipped: number }
    | null = null;
  if (isFirstIdp) {
    try {
      const generated = await generateBreakGlassForOrgMembers(c.env, orgId);
      let sent = 0;
      let failed = 0;
      for (const m of generated) {
        const firstName = (m.name ?? m.email).split(/\s+/)[0] ?? m.email;
        const ok = await sendBreakGlassEmail(c.env, {
          to: m.email,
          firstName,
          orgName: org.name,
          password: m.password,
        });
        if (ok) sent += 1;
        else failed += 1;
      }
      breakGlassSummary = {
        sent,
        failed,
        skipped: 0,
      };
    } catch (err) {
      console.warn(
        `[sso] break-glass generation failed for org ${orgId}:`,
        err
      );
      breakGlassSummary = { sent: 0, failed: 0, skipped: 0 };
    }
  }

  return c.json({
    ok: true,
    ssoEnabled: true,
    idp: {
      id: newIdpId,
      idpPriority,
      cfAccessIdpId: cfResult.idpId,
      cfAccessAppId: cfResult.app.id,
      cfAccessAud: cfResult.app.aud,
      idpEntityId: idp.entityId,
      idpSsoUrl: idp.ssoUrl,
      createdAt: now.getTime(),
      updatedAt: now.getTime(),
    },
    spMetadataXml,
    breakGlass: breakGlassSummary,
    // v4: surface any non-fatal CF API warnings (e.g. the
    // token doesn't have "Access: Identity Providers Write"
    // scope, so the IdP + policy weren't created). The UI
    // can show these as a yellow warning banner.
    warnings: cfResult.warnings,
    message: isFirstIdp
      ? 'SAML SSO enabled. Upload the spMetadataXml to your IdP, then test the login flow.'
      : `IdP #${idpPriority} added. Upload the spMetadataXml to your IdP, then test the login flow.`,
  });
});

// ============================================================================
// DELETE /api/orgs/:id/sso — delete a specific IdP (or all IdPs)
// ============================================================================
//
// Query params:
//   idpPriority (optional, integer): delete only the IdP with
//     this priority. If absent, delete ALL IdPs for the org.
//
// Returns: { ok, ssoEnabled, deletedIdps: N }

sso.delete('/:id/sso', async (c) => {
  const db = getDb(c.env.DB);
  const user = c.get('user');
  const orgId = c.req.param('id');

  const ownerCheck = await requireOwner(c, db, user.id, orgId);
  if (ownerCheck.error) {
    return c.json({ error: ownerCheck.error }, ownerCheck.status as 400 | 403 | 404);
  }

  // Read the idpPriority query param.
  const priorityParam = c.req.query('idpPriority');
  let targetPriority: number | null = null;
  if (priorityParam !== undefined) {
    const n = Number(priorityParam);
    if (!Number.isInteger(n) || n < 0) {
      return c.json(
        { error: 'invalid_idp_priority', message: 'idpPriority query param must be a non-negative integer.' },
        400
      );
    }
    targetPriority = n;
  }

  // List all current IdPs (we need them to delete the CF Access
  // apps + to know if this is a "disable all" or "delete one" op).
  const idpRows = await db
    .select()
    .from(schema.orgSsoIdp)
    .where(eq(schema.orgSsoIdp.orgId, orgId));
  if (idpRows.length === 0) {
    return c.json({ error: 'not_configured' }, 404);
  }

  // Compute the set of IdPs to delete.
  const toDelete =
    targetPriority === null
      ? idpRows
      : idpRows.filter((r) => r.idpPriority === targetPriority);
  if (toDelete.length === 0) {
    return c.json(
      {
        error: 'idp_not_found',
        message: `No IdP with idpPriority=${targetPriority} for this org.`,
      },
      404
    );
  }

  // Delete the CF Access IdP + app (best-effort; if one fails,
  // log and continue — we still want to remove the local rows
  // so the UI reflects the actual state). v4 passes the IdP
  // handle so the IdP is also deleted (no orphan IdPs).
  const warnings: string[] = [];
  for (const idp of toDelete) {
    if (idp.cfAccessAppId) {
      try {
        const result = await deleteCfAccessSamlApp(
          c.env,
          idp.cfAccessAppId,
          idp.cfAccessIdpId ?? null
        );
        warnings.push(...result.warnings);
      } catch (e) {
        console.warn(
          `[sso] could not delete CF Access app ${idp.cfAccessAppId}:`,
          e
        );
      }
    }
  }

  // Delete the local IdP rows.
  for (const idp of toDelete) {
    await db
      .delete(schema.orgSsoIdp)
      .where(eq(schema.orgSsoIdp.id, idp.id));
  }

  // If we just deleted the LAST IdP, flip sso_enabled to false
  // (or delete the org_sso_config row entirely — keep the row
  // for audit history per the §8.3.1 spec, just set the flag).
  const remainingIdps = await db
    .select({ id: schema.orgSsoIdp.id })
    .from(schema.orgSsoIdp)
    .where(eq(schema.orgSsoIdp.orgId, orgId));
  if (remainingIdps.length === 0) {
    await db
      .update(schema.orgSsoConfig)
      .set({ ssoEnabled: false, updatedAt: new Date() })
      .where(eq(schema.orgSsoConfig.orgId, orgId));
  }

  return c.json({
    ok: true,
    ssoEnabled: remainingIdps.length > 0,
    deletedIdps: toDelete.length,
    // v4: surface any non-fatal CF API warnings (e.g. the
    // IdP delete was scope-blocked, leaving an orphan IdP
    // in CF that the operator must clean up manually).
    warnings,
  });
});

export default sso;

// Re-export the helpers so tests can import them.
export { generateId };
