/**
 * v2 M2+ H1.1 (2026-08-17) — Cloudflare Access API client.
 *
 * Per DB-HARDEN.md §8.3.1 (H1.1 spec — CF Access SAML SSO for org members):
 *   Each Tidy org that enables SAML gets its own CF Access application.
 *   We call the CF API to create the app (returns the SAML SP metadata
 *   for the customer's IdP to consume), update it (when the IdP metadata
 *   changes), and delete it (when SAML is disabled).
 *
 *   CF Access has 2 application types:
 *     - "self_hosted" — for our use case (a Tidy Worker URL is the
 *       application's domain, Tidy is the SP). We pass the IdP config
 *       (entity_id, sso_url, certificate) and the application's allowed
 *       email domains (or none, for per-user matching).
 *     - "ssh" / "saas" / "bookmark" — not for SAML.
 *
 *   The create call returns the application's `aud` (the JWT claim tag)
 *   which Tidy uses to verify the CF Access session cookie. Without
 *   the aud, we can't tell which CF Access app issued a session — and
 *   if the customer has multiple Tidy orgs on the same Cloudflare
 *   account, we need to disambiguate.
 *
 *   Auth: the CF API token is the same one we use for D1 / Workers
 *   (the user-managed `cfut_*` token with `Access:Edit` scope). The
 *   token is read from `env.CF_API_TOKEN` (set as a Worker secret) and
 *   used in the `Authorization: Bearer` header.
 *
 *   The client is intentionally thin — no retry, no rate limit
 *   handling, no caching. CF Access admin operations are user-driven
 *   (the org admin enables/disables SAML), not high-throughput. If
 *   we ever need throughput, we'd add a queue or batch.
 */

import type { Env } from './env';

const CF_API_BASE = 'https://api.cloudflare.com/client/v4';

/**
 * A CF Access SAML application as returned by the API.
 * Only the fields Tidy uses; the full response has more.
 */
export type CfAccessApp = {
  id: string;
  aud: string;
  name: string;
  type: 'self_hosted';
  domain: string;
  sessionDuration: string;
  // The SAML config (only present for self_hosted with SAML IdP).
  samlIdpEntityId?: string;
  samlIdpSsoUrl?: string;
  // The IdP's signing cert fingerprint (not the cert itself).
};

/**
 * Create a CF Access SAML application for a Tidy org.
 *
 * Returns the new app's `id` + `aud` — Tidy stores both. The `id` is
 * the handle for update/delete; the `aud` is the JWT claim tag for
 * session validation.
 *
 * @param env - the Worker env (must have `CF_API_TOKEN` + `CF_ACCOUNT_ID` set)
 * @param orgId - the Tidy org ID (used as the app name suffix for clarity)
 * @param orgName - the Tidy org name (used as the app's display name)
 * @param tidyDomain - the Tidy domain the IdP should redirect back to
 *   (e.g., "tidyhq.app" — the CF Access app's "domain" field)
 * @param idpEntityId - the customer's IdP entity ID
 * @param idpSsoUrl - the customer's IdP SSO URL
 * @param idpCert - the customer's IdP signing cert (PEM, BEGIN/END markers)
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
): Promise<CfAccessApp> {
  const url = `${CF_API_BASE}/accounts/${env.CF_ACCOUNT_ID}/access/apps`;
  const body = {
    name: `Tidy: ${params.orgName}`,
    type: 'self_hosted',
    domain: params.tidyDomain,
    session_duration: '24h',
    saml_config: {
      idp_entity_id: params.idpEntityId,
      sso_url: params.idpSsoUrl,
      sign_request: false,
      // The IdP cert is a multi-line PEM; the CF API expects it
      // as a single line (newlines stripped).
      idp_certificate: params.idpCert.replace(/\n/g, ''),
    },
  };
  const res = await cfFetch(env, url, { method: 'POST', body: JSON.stringify(body) });
  // The CF API response shape: { result: { id, aud, ... }, success, errors }
  const result = (res as { result: CfAccessApp }).result;
  if (!result || !result.id || !result.aud) {
    throw new CfAccessApiError(
      'CF Access create returned no id/aud',
      500,
      JSON.stringify(res)
    );
  }
  return result;
}

/**
 * Update a CF Access SAML application's IdP config. Used when the
 * customer's IdP rotates their cert (typical rotation: every 1-3 years).
 *
 * Returns the updated app.
 */
export async function updateCfAccessSamlApp(
  env: Env,
  appId: string,
  params: {
    idpEntityId: string;
    idpSsoUrl: string;
    idpCert: string;
  }
): Promise<CfAccessApp> {
  const url = `${CF_API_BASE}/accounts/${env.CF_ACCOUNT_ID}/access/apps/${appId}`;
  const body = {
    saml_config: {
      idp_entity_id: params.idpEntityId,
      sso_url: params.idpSsoUrl,
      sign_request: false,
      idp_certificate: params.idpCert.replace(/\n/g, ''),
    },
  };
  const res = await cfFetch(env, url, { method: 'PATCH', body: JSON.stringify(body) });
  return (res as { result: CfAccessApp }).result;
}

/**
 * Delete a CF Access SAML application. Used when SAML is disabled.
 *
 * Throws if the delete fails for any reason except "not found" (which
 * is treated as success — the goal is achieved either way).
 */
export async function deleteCfAccessSamlApp(
  env: Env,
  appId: string
): Promise<void> {
  const url = `${CF_API_BASE}/accounts/${env.CF_ACCOUNT_ID}/access/apps/${appId}`;
  try {
    await cfFetch(env, url, { method: 'DELETE' });
  } catch (e) {
    if (e instanceof CfAccessApiError && e.status === 404) {
      return; // already deleted; treat as success
    }
    throw e;
  }
}

/**
 * Get a CF Access application by ID. Used to refresh the `aud` after
 * a Tidy restart (the aud is the JWT claim tag — we never want to
 * trust a CF Access session without verifying the aud matches the
 * org's app).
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
 * The SAML SP metadata XML for a CF Access application. The customer's
 * IdP needs this to know our entity ID, ACS URL, and signing cert
 * (CF Access handles the signing cert automatically — we don't need
 * to generate one).
 *
 * The CF API doesn't expose this directly; we generate it from the
 * app config + the CF Access ACS URL pattern. The pattern is:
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
  // CF Access signs with a managed cert; we don't need to include
  // it in the SP metadata — the IdP fetches it from CF Access's
  // metadata endpoint at /cdn-cgi/access/saml-metadata/<aud>.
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
