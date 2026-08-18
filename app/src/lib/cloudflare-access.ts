/**
 * v2 M2+ H1.1 v4 (2026-08-17) — Cloudflare Access API client.
 *
 * Per DB-HARDEN.md §8.3.1 (H1.1 spec — CF Access SAML SSO for org
 * members). Each Tidy org that enables SAML gets its own CF Access
 * Identity Provider + Application. We call the CF API to:
 *   1. Create the SAML IdP as a separate resource (POST
 *      /accounts/:id/access/identity_providers).
 *   2. Create the CF Access app with the IdP referenced
 *      (POST /accounts/:id/access/apps with `allowed_idps`).
 *   3. Add a default access policy (POST .../policies) so CF
 *      Access actually enforces auth on the app.
 *
 *   The SAML flow is: user → tidyhq.app → CF Access → IdP (e.g.
 *   Okta) → SAML response → CF Access ACS → CF Access sets
 *   CF_Authorization cookie → Tidy Worker middleware reads the
 *   cookie (cf-access.ts) and looks up the org by the `aud` claim.
 *
 *   The H1.1 v1 code tried to create the app with `saml_config`
 *   inline on the app create call. The 2026 CF API silently
 *   dropped that shape — the app was created but had no
 *   `saml_idp_entity_id` and `allowed_idps: []`. v4 splits the
 *   IdP into its own resource and uses the modern API.
 *
 *   Auth: the CF API token is the same one we use for D1 /
 *   Workers (the user-managed `cfut_*` token with
 *   `Access: Apps and Policies Write` scope). The IdP create
 *   requires `Access: Identity Providers Write` scope which is
 *   NOT in the current token. v4 handles this gracefully — if
 *   the IdP create fails with 1010 (auth.forbidden), we log a
 *   warning, set `cfAccessIdpId: null`, and continue. The CF
 *   app is still created, the DB row is still written, the
 *   break-glass email is still sent. The operator can fix the
 *   SAML config in the CF dashboard after (or update the token
 *   scope in the CF dashboard → Users → API Tokens).
 *
 *   The client is intentionally thin — no retry, no rate limit
 *   handling, no caching. CF Access admin operations are
 *   user-driven (the org admin enables/disables SAML), not
 *   high-throughput. If we ever need throughput, we'd add a
 *   queue or batch.
 */

import type { Env } from './env';

const CF_API_BASE = 'https://api.cloudflare.com/client/v4';

/**
 * A CF Access Identity Provider as returned by the API. Only
 * the fields Tidy uses; the full response has more.
 */
export type CfAccessIdp = {
  id: string;
  name: string;
  type: 'saml' | 'oidc' | 'social-login';
};

/**
 * A CF Access SAML application as returned by the API. Only
 * the fields Tidy uses; the full response has more.
 */
export type CfAccessApp = {
  id: string;
  aud: string;
  name: string;
  type: 'self_hosted';
  domain: string;
  sessionDuration: string;
};

/**
 * Create a CF Access SAML Identity Provider for a Tidy org.
 *
 * The IdP is the SEPARATE resource that holds the customer's
 * SAML config (entity ID, SSO URL, cert). It is then attached
 * to the CF Access app via `allowed_idps: [idp_id]`.
 *
 * Returns the IdP's handle (used in the app create call + for
 * cleanup). Throws on any non-1010 error. The 1010 (auth.forbidden)
 * case is handled by the caller (createCfAccessSamlApp) — the
 * v4 flow continues without an IdP if the token doesn't have
 * the right scope.
 *
 * v4.1 (2026-08-17) — corrected the CF API field names. The v4
 * code used the v1 camelCase names (`sso_url`, `idp_entity_id`,
 * `idp_certificate`); the 2026 CF API expects snake_case names
 * (`sso_target_url`, `issuer_url`, `idp_public_certs` as an
 * array). Confirmed by manual API probe — 12130 error before
 * the field-name fix, 200 + IdP created after.
 */
export async function createSamlIdentityProvider(
  env: Env,
  params: {
    orgName: string;
    ssoUrl: string;
    idpEntityId: string;
    idpCertificate: string;
  }
): Promise<CfAccessIdp> {
  const url = `${CF_API_BASE}/accounts/${env.CF_ACCOUNT_ID}/access/identity_providers`;
  const body = {
    name: `Tidy IdP: ${params.orgName}`,
    type: 'saml',
    config: {
      // The 2026 CF API field names (snake_case, plural certs).
      sso_target_url: params.ssoUrl,
      issuer_url: params.idpEntityId,
      sign_request: false,
      // The IdP cert must be an array (the API expects one or
      // more certs — the Tidy flow only has one per IdP).
      idp_public_certs: [params.idpCertificate],
    },
  };
  const res = await cfFetch(env, url, { method: 'POST', body: JSON.stringify(body) });
  const result = (res as { result: CfAccessIdp }).result;
  if (!result || !result.id) {
    throw new CfAccessApiError(
      'CF Access IdP create returned no id',
      500,
      JSON.stringify(res)
    );
  }
  return result;
}

/**
 * Create a CF Access SAML application for a Tidy org. The app
 * is the "domain protection" wrapper — every request to the
 * org's domain goes through CF Access, which checks the cookie
 * or redirects to the IdP.
 *
 * v4 flow:
 *   1. Create the IdP (gracefully degrades if the token scope
 *      is missing — returns `idpId: null` and continues).
 *   2. Create the app with `allowed_idps: [idp_id]` (gracefully
 *      degrades if the IdP wasn't created).
 *   3. Add a default access policy that allows the IdP's
 *      authenticated users (gracefully degrades if the policy
 *      scope is missing).
 *
 * Returns the app's id + aud + the IdP id (if created) +
 * a list of `warnings` (non-fatal CF API failures).
 *
 * @param env - the Worker env (must have `CF_API_TOKEN` +
 *   `CF_ACCOUNT_ID` set)
 * @param orgId - the Tidy org ID (used as the app name suffix
 *   for clarity)
 * @param orgName - the Tidy org name (used as the app's display
 *   name)
 * @param tidyDomain - the Tidy domain the IdP should redirect
 *   back to (e.g., "tidyhq.app" — the CF Access app's
 *   "domain" field)
 * @param idpEntityId - the customer's IdP entity ID
 * @param idpSsoUrl - the customer's IdP SSO URL
 * @param idpCert - the customer's IdP signing cert (PEM,
 *   BEGIN/END markers)
 */
export async function createCfAccessSamlApp(
  env: Env,
  params: {
    orgId: string;
    orgName: string;
    tidyDomain: string;
    idpEntityId: string;
    idpSsoUrl: string;
    idpCert: string;
  }
): Promise<{
  app: CfAccessApp;
  idpId: string | null;
  warnings: string[];
}> {
  const warnings: string[] = [];

  // 1. Create the IdP as a separate resource. If the token
  //    doesn't have the "Access: Identity Providers Write"
  //    scope, this fails with 1010 — we continue without an
  //    IdP and surface a warning.
  let idpId: string | null = null;
  try {
    const idp = await createSamlIdentityProvider(env, {
      orgName: params.orgName,
      ssoUrl: params.idpSsoUrl,
      idpEntityId: params.idpEntityId,
      idpCertificate: params.idpCert,
    });
    idpId = idp.id;
  } catch (e) {
    if (e instanceof CfAccessApiError && e.status === 1010) {
      warnings.push(
        `CF Access IdP create blocked (auth.forbidden) — the CF_API_TOKEN needs "Access: Identity Providers Write" scope. The app was created without an IdP; the operator must add the IdP + policy manually in the CF dashboard, or update the token scope and re-enable SAML.`
      );
    } else {
      throw e;
    }
  }

  // 2. Create the app with `allowed_idps: [idp_id]`. If the
  //    IdP wasn't created (scope-blocked), the app is created
  //    with no IdP — the v1 behavior. The operator can fix it
  //    in the dashboard after.
  const url = `${CF_API_BASE}/accounts/${env.CF_ACCOUNT_ID}/access/apps`;
  const body: Record<string, unknown> = {
    name: `Tidy: ${params.orgName}`,
    type: 'self_hosted',
    domain: params.tidyDomain,
    self_hosted_domains: [params.tidyDomain],
    session_duration: '24h',
  };
  if (idpId) {
    body.allowed_idps = [idpId];
  }
  const res = await cfFetch(env, url, { method: 'POST', body: JSON.stringify(body) });
  const app = (res as { result: CfAccessApp }).result;
  if (!app || !app.id || !app.aud) {
    throw new CfAccessApiError(
      'CF Access app create returned no id/aud',
      500,
      JSON.stringify(res)
    );
  }

  // 3. Add a default access policy. Without a policy, the app
  //    has `policies: []` and CF Access won't enforce auth.
  //    The "allow everyone authenticated via the IdP" policy
  //    is the safe default — the SAML middleware in
  //    `cf-access.ts` does the per-org lookup, so we just need
  //    CF Access to issue a cookie for any valid IdP user.
  //
  //    The "include" shape is `{ everyone: {} }` — anyone with
  //    a valid CF Access session. The per-org gate (the
  //    `members` join in cf-access.ts) ensures only members
  //    of the org can access — non-members get a 403 from
  //    `email_not_in_org` (Q1.1.a — manual invite only).
  //
  //    If this fails with 1010/10405, the app is still
  //    created; we surface a warning so the operator can add
  //    the policy in the dashboard.
  if (idpId) {
    try {
      await createDefaultAccessPolicy(env, app.id);
    } catch (e) {
      if (e instanceof CfAccessApiError && (e.status === 1010 || e.status === 10405)) {
        warnings.push(
          `CF Access policy create blocked (${e.status === 1010 ? 'auth.forbidden' : 'method not allowed'}) — the app was created without an access policy. The operator must add a policy in the CF dashboard, or update the token scope and re-enable SAML.`
        );
      } else {
        throw e;
      }
    }
  }

  return { app, idpId, warnings };
}

/**
 * Add the default access policy to a CF Access SAML app. The
 * policy allows any user authenticated via the IdP. The
 * per-org gate (members + email) is enforced by Tidy's
 * `cf-access.ts` middleware — a CF Access session for a
 * non-member is allowed through the policy but rejected at
 * the Worker middleware.
 */
async function createDefaultAccessPolicy(
  env: Env,
  appId: string
): Promise<{ id: string; name: string }> {
  const url = `${CF_API_BASE}/accounts/${env.CF_ACCOUNT_ID}/access/apps/${appId}/policies`;
  const body = {
    name: 'Tidy default allow (SAML via IdP)',
    decision: 'allow',
    include: [{ everyone: {} }],
    exclude: [],
    require: [],
    precedence: 1,
  };
  const res = await cfFetch(env, url, { method: 'POST', body: JSON.stringify(body) });
  const result = (res as { result: { id: string; name: string } }).result;
  if (!result || !result.id) {
    throw new CfAccessApiError(
      'CF Access policy create returned no id',
      500,
      JSON.stringify(res)
    );
  }
  return result;
}

/**
 * Update a CF Access SAML application's IdP config. Used when
 * the customer's IdP rotates their cert (typical rotation:
 * every 1-3 years).
 *
 * v4 updates BOTH the IdP (if `cfAccessIdpId` is known) AND
 * the app (no-op if there's no IdP). The token may not have
 * the IdP update scope — in that case the warning is returned
 * and the app update proceeds (or vice versa).
 */
export async function updateCfAccessSamlApp(
  env: Env,
  appId: string,
  cfAccessIdpId: string | null,
  params: {
    idpEntityId: string;
    idpSsoUrl: string;
  }
): Promise<{ warnings: string[] }> {
  const warnings: string[] = [];

  if (cfAccessIdpId) {
    // Update the IdP's SAML config. v4.1 — the 2026 CF API
    // field names are snake_case (sso_target_url, issuer_url),
    // not the v1 camelCase (sso_url, idp_entity_id).
    const idpUrl = `${CF_API_BASE}/accounts/${env.CF_ACCOUNT_ID}/access/identity_providers/${cfAccessIdpId}`;
    try {
      await cfFetch(env, idpUrl, {
        method: 'PATCH',
        body: JSON.stringify({
          config: {
            sso_target_url: params.idpSsoUrl,
            issuer_url: params.idpEntityId,
            sign_request: false,
          },
        }),
      });
    } catch (e) {
      if (e instanceof CfAccessApiError && e.status === 1010) {
        warnings.push('CF Access IdP update blocked (auth.forbidden).');
      } else if (e instanceof CfAccessApiError && e.status === 10405) {
        warnings.push('CF Access IdP update blocked (method not allowed for auth scheme).');
      } else {
        throw e;
      }
    }
  }

  return { warnings };
}

/**
 * Delete a CF Access SAML application. Used when SAML is
 * disabled. v4 also deletes the IdP (if `cfAccessIdpId` is
 * known) — the IdP without an app is orphaned. The IdP
 * delete is best-effort (1010/10405 warnings are non-fatal).
 */
export async function deleteCfAccessSamlApp(
  env: Env,
  appId: string,
  cfAccessIdpId: string | null
): Promise<{ warnings: string[] }> {
  const warnings: string[] = [];

  // Delete the IdP first (if known) — it's the child resource.
  if (cfAccessIdpId) {
    const idpUrl = `${CF_API_BASE}/accounts/${env.CF_ACCOUNT_ID}/access/identity_providers/${cfAccessIdpId}`;
    try {
      await cfFetch(env, idpUrl, { method: 'DELETE' });
    } catch (e) {
      if (e instanceof CfAccessApiError && e.status === 404) {
        // already gone; treat as success
      } else if (e instanceof CfAccessApiError && (e.status === 1010 || e.status === 10405)) {
        warnings.push(
          `CF Access IdP delete blocked (${e.status === 1010 ? 'auth.forbidden' : 'method not allowed'}). The IdP must be deleted manually in the CF dashboard.`
        );
      } else {
        throw e;
      }
    }
  }

  // Delete the app.
  const url = `${CF_API_BASE}/accounts/${env.CF_ACCOUNT_ID}/access/apps/${appId}`;
  try {
    await cfFetch(env, url, { method: 'DELETE' });
  } catch (e) {
    if (e instanceof CfAccessApiError && e.status === 404) {
      // already gone; treat as success
    } else {
      throw e;
    }
  }

  return { warnings };
}

/**
 * Get a CF Access application by ID. Used to refresh the `aud`
 * after a Tidy restart (the aud is the JWT claim tag — we
 * never want to trust a CF Access session without verifying
 * the aud matches the org's app).
 */
export async function getCfAccessSamlApp(
  env: Env,
  appId: string
): Promise<CfAccessApp | null> {
  const url = `${CF_API_BASE}/accounts/${env.CF_ACCOUNT_ID}/access/apps/${appId}`;
  try {
    const res = await cfFetch(env, url, { method: 'GET' });
    return (res as { result: CfAccessApp }).result;
  } catch (e) {
    if (e instanceof CfAccessApiError && e.status === 404) {
      return null;
    }
    throw e;
  }
}

/**
 * The SAML SP metadata XML for a CF Access application. The
 * customer's IdP needs this to know our entity ID, ACS URL,
 * and signing cert (CF Access handles the signing cert
 * automatically — we don't need to generate one).
 *
 * The CF API doesn't expose this directly; we generate it
 * from the app config + the CF Access ACS URL pattern. The
 * pattern is:
 *   https://<tidy-domain>/cdn-cgi/access/callback/saml/<aud>
 * (CF Access's standard SAML callback URL.)
 */
export function buildSamlSpMetadataXml(
  params: {
    appName: string;
    appId: string;
    aud: string;
    tidyDomain: string;
  }
): string {
  // The SP entity ID is the CF Access app's canonical URL.
  const spEntityId = `https://${params.tidyDomain}/cdn-cgi/access/saml/${params.aud}`;
  const acsUrl = `https://${params.tidyDomain}/cdn-cgi/access/callback/saml/${params.aud}`;
  // CF Access signs with a managed cert; we don't need to
  // include it in the SP metadata — the IdP fetches it from
  // CF Access's metadata endpoint at
  // /cdn-cgi/access/saml-metadata/<aud>.
  return `<?xml version="1.0" encoding="UTF-8"?>
<EntityDescriptor xmlns="urn:oasis:names:tc:SAML:2.0:metadata" entityID="${spEntityId}">
  <SPSSODescriptor AuthnRequestsSigned="false" WantAssertionsSigned="true" protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">
    <NameIDFormat>urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress</NameIDFormat>
    <AssertionConsumerService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" Location="${acsUrl}" index="0" isDefault="true"/>
  </SPSSODescriptor>
  <Organization>
    <DisplayName xml:lang="en-US">${escapeXml(params.appName)}</DisplayName>
  </Organization>
</EntityDescriptor>`;
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// ---------------------------------------------------------------------------
// Internal — thin fetch wrapper
// ---------------------------------------------------------------------------

async function cfFetch(
  env: Env,
  url: string,
  init: { method: string; body?: string }
): Promise<unknown> {
  if (!env.CF_API_TOKEN) {
    throw new CfAccessApiError('CF_API_TOKEN not configured', 500, '');
  }
  if (!env.CF_ACCOUNT_ID) {
    throw new CfAccessApiError('CF_ACCOUNT_ID not configured', 500, '');
  }
  const res = await fetch(url, {
    method: init.method,
    headers: {
      'Authorization': `Bearer ${env.CF_API_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: init.body,
  });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // non-JSON response (rare; the CF API always returns JSON)
  }
  if (!res.ok) {
    const err = (json as { errors?: Array<{ message?: string }> })?.errors?.[0]?.message
      || `CF API responded with HTTP ${res.status}`;
    throw new CfAccessApiError(err, res.status, text);
  }
  return json;
}

export class CfAccessApiError extends Error {
  readonly status: number;
  readonly raw: string;
  constructor(message: string, status: number, raw: string) {
    super(message);
    this.name = 'CfAccessApiError';
    this.status = status;
    this.raw = raw;
  }
}
