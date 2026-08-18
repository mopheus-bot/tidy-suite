/**
 * /app/org-settings — owner-only page for editing the org's name,
 * email FROM, and Resend domain (Path 1 of the multi-tenant email
 * architecture, §10a).
 *
 * What the operator sees, top to bottom:
 *
 *   1. Org name — editable, owner-only.
 *
 *   2. Email FROM — a single text field. Save it as either
 *      "you@example.com" or "Name <you@example.com>". When set,
 *      every email Tidy sends on this org's behalf uses this FROM.
 *      When empty, falls back to env.RESEND_FROM (the shared
 *      Resend free-tier sender, which works out of the box).
 *
 *   3. Sending domain (optional, owner-only) — operator can add
 *      a Resend-verified domain so the FROM uses their own
 *      "you@moescleaning.com" instead of the free-tier address.
 *      Adds the domain via Resend, shows the DNS records as
 *      copy-paste blocks, auto-polls every 30s for verification,
 *      and auto-fills the FROM when Resend confirms.
 *
 *   4. "Test send" button (owner-only) — sends a real email to
 *      the operator's sign-in address using the current FROM.
 *      Lets them verify the FROM works BEFORE relying on it.
 *
 *   5. "Use the shared sender" link (owner-only) — clears
 *      emailFrom + resendDomainId. One-click fallback.
 *
 * Non-owners get a read-only view of the same fields.
 */
import { Hono } from 'hono';
import { and, eq, sql } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { createAuth } from '../lib/auth';
import { queryByOrg } from '../lib/db-safety';
import {
  escape,
  renderShell,
  type SessionUser,
  type OrgSummary,
} from '../lib/page';
import { loadUserOrgs, getTrialState, type AppContext } from '../lib/auth-middleware';
import { getResendDomain, type DnsRecord, type ResendDomain } from '../lib/email';
import { buildMailFromSlug } from '../lib/mail-slug';
import { renderOrgPickerDialog, orgPickerScript, type OrgPickerRow } from '../lib/org-picker';
// v2 M2+ H1.1 v2 (2026-08-17) — Tidy-branded 403 page for
// non-owners who hit the SSO sub-page. Same helper as the
// 401 path in requireAuth.
import { renderAuthRequiredPage } from '../lib/auth-required-page';

const appOrgSettings = new Hono<{
  Bindings: AppContext['Bindings'];
  Variables: { user: SessionUser | null };
}>();

appOrgSettings.use('*', async (c, next) => {
  try {
    const ba = createAuth(c.env);
    const session = await ba.api.getSession({ headers: c.req.raw.headers });
    c.set('user', (session?.user as SessionUser) ?? null);
  } catch {
    c.set('user', null);
  }
  await next();
});

appOrgSettings.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/app');
  const { orgs } = await loadUserOrgs(c, user);
  const activeOrg = orgs.find((o) => o.isActive) ?? orgs[0];
  if (!activeOrg) return c.redirect('/app');
  const trial = await getTrialState(c, activeOrg.id);

  const db = getDb(c.env.DB);
  // Dashboard refresh 2026-08-12 — the org-settings page hosts
  // the RICH version of the org picker. Per-org bid / customer /
  // prospect counts are 3 COUNT(*) queries — affordable on a
  // settings page (the user is here intentionally), not on the
  // dashboard's hot path. The simple picker in the shell does
  // NOT compute these.
  const orgPickerRows: OrgPickerRow[] = await Promise.all(orgs.map(async (o): Promise<OrgPickerRow> => {
    if (orgs.length === 1) {
      // Single-org user: skip the count queries entirely. The
      // picker still renders (with the active row) but the
      // rich stats row would just show "0 bids · 0 customers"
      // which is noise.
      return { ...o };
    }
    try {
      const [bidCountRow, customerCountRow, prospectCountRow] = await Promise.all([
        queryByOrg(db, schema.bids, o.id, { n: sql<number>`COUNT(*)` }),
        queryByOrg(db, schema.customers, o.id, { n: sql<number>`COUNT(*)` }),
        queryByOrg(db, schema.prospects, o.id, { n: sql<number>`COUNT(*)` }),
      ]);
      return {
        ...o,
        bidCount: bidCountRow[0]?.n ?? 0,
        customerCount: customerCountRow[0]?.n ?? 0,
        prospectCount: prospectCountRow[0]?.n ?? 0,
      };
    } catch (err) {
      console.error('[org-settings] failed to count org', o.id, err);
      return { ...o };
    }
  }));

  const orgRows = await db
    .select({
      id: schema.organizations.id,
      name: schema.organizations.name,
      emailFrom: schema.organizations.emailFrom,
      resendDomainId: schema.organizations.resendDomainId,
      mailSlug: schema.organizations.mailSlug,
      // H7d.10 (2026-08-16) — per-org default tax rate. Copied
      // onto each new bid at create time; operator can override
      // per-bid via Quick Edit on the bid detail page.
      defaultTaxRateBps: schema.organizations.defaultTaxRateBps,
    })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, activeOrg.id))
    .limit(1);
  const org = orgRows[0];
  if (!org) return c.redirect('/app');

  const memberRows = await db
    .select({ role: schema.members.role })
    .from(schema.members)
    .where(and(eq(schema.members.orgId, activeOrg.id), eq(schema.members.userId, user.id)))
    .limit(1);
  const role = memberRows[0]?.role ?? 'member';
  const isOwner = role === 'owner';

  // Look up the Resend domain so we can show its current status +
  // the DNS records. Best-effort — if Resend is down or the token
  // is misconfigured, we just don't show the section.
  let domain: ResendDomain | null = null;
  let domainError: string | null = null;
  if (org.resendDomainId) {
    try {
      domain = await getResendDomain(c.env as unknown as Parameters<typeof getResendDomain>[0], org.resendDomainId);
    } catch (err) {
      domainError = err instanceof Error ? err.message : String(err);
    }
  }

  const env = c.env as {
    RESEND_FROM?: string;
    TIDY_MAIL_DOMAIN?: string;
    TIDY_MAIL_FROM_PREFIX?: string;
    TIDY_TENANT_SECRET_ENCRYPTION_KEY?: string;
  };
  const fallbackFrom = env.RESEND_FROM ?? '';
  const mailDomain = env.TIDY_MAIL_DOMAIN ?? '';
  const mailFromPrefix = env.TIDY_MAIL_FROM_PREFIX ?? 'hello';
  const path2ActiveFrom = org.mailSlug ? buildMailFromSlug(org.mailSlug, org.name, mailDomain, mailFromPrefix) : '';
  const path3Enabled = Boolean(env.TIDY_TENANT_SECRET_ENCRYPTION_KEY);
  // Inline import of the status function — keeps the page loader
  // close to the rest of the org-settings logic. The function
  // re-fetches Resend status (live) but doesn't decrypt the CF
  // token (cheap read).
  const { getPath3Status } = await import('../lib/tenant-cf-setup');
  const path3 = path3Enabled
    ? await getPath3Status(c.env as unknown as Parameters<typeof getPath3Status>[0], activeOrg.id)
    : { connected: false, zoneId: null, accountId: null, zoneActive: null, resendStatus: null, resendDomainName: null };
  const body = renderOrgSettingsBody(org, domain, domainError, fallbackFrom, isOwner, mailDomain, mailFromPrefix, path2ActiveFrom, path3Enabled, path3, orgPickerRows);
  return c.html(
    renderShell({
      title: 'Org settings · Tidy',
      body,
      env: 'signed-in',
      user,
      currentPath: c.req.path,
      orgs: orgs as OrgSummary[],
      trial,
    }),
    200,
    { 'Cache-Control': 'no-store' },
  );
});

// ============================================================================
// /app/org-settings/sso — owner-only SSO configuration page (H1.1 v3)
//
// Per DB-HARDEN.md §8.3.1 (H1.1 spec — CF Access SAML SSO for org
// members). The v3 release adds multi-IdP support (Q1.1.c —
// locked 2026-08-17): the org can have N IdPs (e.g. Okta for
// engineering + Azure AD for field crews) with each IdP getting
// its own `idp_priority` row.
//
// The page is owner-only (matches the API's role guard). Non-owners
// get a 302 to /app (mirroring the General tab's behavior).
//
// What the page shows (v3):
//   1. A status pill: "Enabled" (green) / "Not configured" (muted).
//   2. A list of configured IdPs (1+), each as a card with:
//      - The IdP priority (0 = highest)
//      - The IdP entity ID + SSO URL + CF Access app ID
//      - A "Download SP metadata" button
//      - A "Remove this IdP" button (calls DELETE with idpPriority)
//   3. An "Add another IdP" form (textarea + file picker +
//      optional idpPriority input).
//   4. A "Disable all SSO" master button (deletes every IdP).
//   5. A break-glass note about backup passwords (shown when
//      SSO is enabled — the operator may also reset their
//      password via /app/settings/security, which rotates
//      the break-glass credential per the v3 update).
//
// The JavaScript below handles:
//   - File-picker-to-textarea conversion
//   - Add-IdP form submit (POST /api/orgs/:id/sso)
//   - Remove-IdP buttons (DELETE /api/orgs/:id/sso?idpPriority=N)
//   - Disable-all-SSO button (DELETE /api/orgs/:id/sso)
//   - Copy-to-clipboard + download for SP metadata
// ============================================================================

appOrgSettings.get('/sso', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/app');
  const { orgs } = await loadUserOrgs(c, user);
  const activeOrg = orgs.find((o) => o.isActive) ?? orgs[0];
  if (!activeOrg) return c.redirect('/app');
  const trial = await getTrialState(c, activeOrg.id);

  // Owner-only (matches the API guard). Non-owners get a friendly
  // 403 via the auth-required page helper (the wantsHtml() sniff
  // is the same pattern as requireAuth in lib/auth-middleware.ts).
  if (activeOrg.role !== 'owner') {
    return c.html(
      renderAuthRequiredPage({
        title: 'Owner access required',
        lede:
          'SSO configuration is owner-only. Ask your org owner to manage single sign-on.',
        ctaLabel: 'Back to org settings',
        ctaHref: '/app/org-settings',
      }),
      403,
      { 'Cache-Control': 'no-store' }
    );
  }

  const db = getDb(c.env.DB);
  // v3: read the sso_enabled flag + the IdP list separately.
  const ssoConfigRows = await db
    .select()
    .from(schema.orgSsoConfig)
    .where(eq(schema.orgSsoConfig.orgId, activeOrg.id))
    .limit(1);
  const ssoConfig = ssoConfigRows[0] ?? null;
  const ssoEnabled = ssoConfig?.ssoEnabled ?? false;
  const idpRows = await db
    .select({
      id: schema.orgSsoIdp.id,
      idpPriority: schema.orgSsoIdp.idpPriority,
      cfAccessAppId: schema.orgSsoIdp.cfAccessAppId,
      cfAccessAud: schema.orgSsoIdp.cfAccessAud,
      idpEntityId: schema.orgSsoIdp.idpEntityId,
      idpSsoUrl: schema.orgSsoIdp.idpSsoUrl,
      createdAt: schema.orgSsoIdp.createdAt,
      updatedAt: schema.orgSsoIdp.updatedAt,
    })
    .from(schema.orgSsoIdp)
    .where(eq(schema.orgSsoIdp.orgId, activeOrg.id))
    .orderBy(schema.orgSsoIdp.idpPriority);

  const body = renderSsoBody(activeOrg.id, activeOrg.name, ssoEnabled, idpRows);
  return c.html(
    renderShell({
      title: 'Single sign-on · Org settings · Tidy',
      body,
      env: 'signed-in',
      user,
      currentPath: c.req.path,
      orgs: orgs as OrgSummary[],
      trial,
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

/**
 * Render the SSO page body. The DB rows are passed in so the
 * page can render the current state without re-querying. The
 * function is pure (no DB access) so it's easy to test.
 *
 * v3 (multi-IdP): takes the ssoEnabled flag + a list of IdP
 * rows (already ordered by idpPriority ASC). Renders one card
 * per IdP, plus an "Add another IdP" form.
 */
function renderSsoBody(
  orgId: string,
  orgName: string,
  ssoEnabled: boolean,
  idps: Array<{
    id: string;
    idpPriority: number;
    cfAccessAppId: string | null;
    cfAccessAud: string | null;
    idpEntityId: string | null;
    idpSsoUrl: string | null;
    createdAt: Date;
    updatedAt: Date;
  }>
): string {
  // The status pill text + class. Two states: enabled (when at
  // least one IdP exists + ssoEnabled is true), not-configured
  // (no IdPs). The "configured-but-disabled" state from v1 is
  // folded into "not-configured" in v3 (deleting the last IdP
  // also flips ssoEnabled to false).
  const hasIdps = idps.length > 0;
  const pillText = ssoEnabled && hasIdps ? 'Enabled' : 'Not configured';
  const pillClass =
    ssoEnabled && hasIdps ? 'sso-status-pill is-on' : 'sso-status-pill is-off';

  // The IdP cards — one per configured IdP. Each shows the
  // priority, entity ID, SSO URL, CF Access app ID, an
  // "SP metadata" link, and a "Remove" button.
  const idpCards = idps
    .map((idp) => {
      const priorityLabel = idp.idpPriority === 0 ? 'Highest' : `#${idp.idpPriority}`;
      return `
      <div class="sso-card" style="margin-top:16px;" data-idp-id="${escape(idp.id)}" data-idp-priority="${idp.idpPriority}">
        <div class="sso-idp-header">
          <h2 style="margin:0;">Identity provider ${escape(priorityLabel)}</h2>
          <button type="button" class="btn sso-remove-idp-btn" data-idp-priority="${idp.idpPriority}" style="background:#b1315a;color:#fff;">Remove this IdP</button>
        </div>
        <div class="sso-status-row">
          <div>
            <div style="font-size:12px;text-transform:uppercase;letter-spacing:0.04em;color:rgba(36,21,56,0.55);font-weight:600;margin-bottom:4px;">Entity ID</div>
            <div class="sso-idp-meta">${escape(idp.idpEntityId ?? '—')}</div>
          </div>
        </div>
        <div class="sso-status-row">
          <div>
            <div style="font-size:12px;text-transform:uppercase;letter-spacing:0.04em;color:rgba(36,21,56,0.55);font-weight:600;margin-bottom:4px;">SSO URL</div>
            <div class="sso-idp-meta">${escape(idp.idpSsoUrl ?? '—')}</div>
          </div>
        </div>
        <div class="sso-status-row">
          <div>
            <div style="font-size:12px;text-transform:uppercase;letter-spacing:0.04em;color:rgba(36,21,56,0.55);font-weight:600;margin-bottom:4px;">CF Access app</div>
            <div class="sso-idp-meta">${escape(idp.cfAccessAppId ?? '—')}</div>
            ${
              idp.cfAccessAud
                ? `<div style="font-size:12px;color:rgba(36,21,56,0.55);margin-top:4px;">aud: <code>${escape(idp.cfAccessAud)}</code></div>`
                : ''
            }
          </div>
        </div>
        <div class="sso-actions" style="margin-top:12px;">
          <button type="button" class="btn sso-sp-metadata-btn" data-idp-id="${escape(idp.id)}">View SP metadata</button>
          <span class="sso-status" id="sso-sp-metadata-status-${escape(idp.id)}"></span>
        </div>
      </div>
    `;
    })
    .join('');

  // The "Add another IdP" form — always shown. v3 supports
  // multiple IdPs; the operator can add as many as they want
  // (with unique idp_priority values).
  const formBlock = `
    <div class="sso-card" style="margin-top:16px;">
      <h2>${hasIdps ? 'Add another identity provider' : 'Set up single sign-on'}</h2>
      <p class="sso-lede">Paste the SAML 2.0 EntityDescriptor XML from your IdP (Okta, Azure AD, Google Workspace, OneLogin, etc.). We'll create a Cloudflare Access application for this IdP${hasIdps ? ' (in addition to your existing ones)' : ` and email a one-time backup password to every team member`}.</p>
      <form id="sso-enable-form" data-org-id="${escape(orgId)}">
        <div class="sso-form-row">
          <label for="sso-idp-metadata">IdP metadata XML</label>
          <textarea
            id="sso-idp-metadata"
            name="idpMetadataXml"
            placeholder='&lt;?xml version="1.0"?&gt;&#10;&lt;EntityDescriptor xmlns="urn:oasis:names:tc:SAML:2.0:metadata" entityID="https://..."&gt;&#10;  &lt;IDPSSODescriptor protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol"&gt;&#10;    ...&#10;  &lt;/IDPSSODescriptor&gt;&#10;&lt;/EntityDescriptor&gt;'
            required
          ></textarea>
        </div>
        <div class="sso-form-row" style="margin-top:-8px;">
          <label for="sso-idp-metadata-file" style="font-weight:500;color:rgba(36,21,56,0.72);">…or pick an <code>.xml</code> file</label>
          <input type="file" id="sso-idp-metadata-file" accept=".xml,text/xml,application/xml" />
        </div>
        <div class="sso-form-row">
          <label for="sso-idp-priority">Priority (optional)</label>
          <input type="number" id="sso-idp-priority" name="idpPriority" min="0" step="1" placeholder="auto" style="max-width:120px;" />
          <span class="sso-form-hint">Lower = higher priority. Leave blank to auto-assign (next available).</span>
        </div>
        <div class="sso-actions">
          <button type="submit" class="btn btn-primary" id="sso-enable-btn">${hasIdps ? 'Add IdP' : 'Enable single sign-on'}</button>
          <span class="sso-status" id="sso-enable-status" data-status></span>
        </div>
      </form>
    </div>
  `;

  // The SP metadata placeholder — populated on demand by the
  // "View SP metadata" button. (Each IdP has its own SP
  // metadata; v3 stores them in localStorage by IdP ID.)
  const spMetadataPlaceholder = `
    <div class="sso-sp-metadata" id="sso-sp-metadata-block" hidden>
      <h3>SP metadata — upload this to your IdP</h3>
      <p>After uploading, your IdP will start sending SAML responses to Cloudflare Access, which then forwards them to Tidy.</p>
      <pre id="sso-sp-metadata-pre"></pre>
      <div class="sso-actions">
        <button type="button" class="btn" id="sso-copy-sp-metadata">Copy to clipboard</button>
        <button type="button" class="btn" id="sso-download-sp-metadata">Download .xml</button>
        <span class="sso-status" id="sso-sp-metadata-status"></span>
      </div>
    </div>
  `;

  // The "Disable all SSO" master button — only shown when at
  // least one IdP is configured.
  const disableBlock = hasIdps
    ? `
      <div class="sso-card" style="margin-top:16px;">
        <h2>Disable all single sign-on</h2>
        <p class="sso-lede">Disabling removes every Cloudflare Access app and returns the org to email + password sign-in. Team members keep their break-glass passwords — they can sign in with them at <a href="/app">/app</a> if SSO is down.</p>
        <div class="sso-actions">
          <button type="button" class="btn" id="sso-disable-btn" style="background:#b1315a;color:#fff;">Disable all single sign-on</button>
          <span class="sso-status" id="sso-disable-status" data-status></span>
        </div>
      </div>
    `
    : '';

  // The break-glass note — shown when SSO is enabled (so the
  // operator knows the backup-password flow fired on the first
  // IdP enable). The note now also mentions the password-
  // rotation path via /app/settings/security (per the v3
  // update — the operator's own password change rotates the
  // break-glass credential).
  const breakGlassNote = hasIdps
    ? `<div class="sso-break-glass-note"><strong>Backup passwords:</strong> every team member received a one-time email with a password to use if your IdP is unreachable. If a member changes their own password at <a href="/app/settings/security">/app/settings/security</a>, that new password also serves as the break-glass credential (it's stored in the same <code>account.password</code> column).</div>`
    : `<div class="sso-break-glass-note"><strong>Heads up:</strong> when you enable SSO, every existing team member gets a one-time email with a backup password. Use it to sign in if your IdP is unreachable.</div>`;

  // The next-priority hint for the form. We tell the operator
  // what the auto-assigned priority will be so they can pick
  // their own.
  const maxPriority = idps.reduce((m, r) => Math.max(m, r.idpPriority), -1);
  const nextPriorityHint = maxPriority < 0 ? 0 : maxPriority + 1;

  return `
    <div class="shell">
      <div class="page-head">
        <div>
          <span class="eyebrow">Your organization</span>
          <h1>Single sign-on</h1>
          <p class="page-sub">SAML SSO via Cloudflare Access. Up to 50 seats per org, free. <a href="https://developers.cloudflare.com/cloudflare-one/identity/idp-integration/" target="_blank" rel="noopener noreferrer">CF Access docs</a> · <a href="/app/org-settings">Back to org settings</a></p>
        </div>
      </div>

      <nav class="org-subnav" aria-label="Org settings sections">
        <a class="org-subnav-item" href="/app/org-settings">General</a>
        <a class="org-subnav-item active" href="/app/org-settings/sso">Single sign-on</a>
      </nav>

      <div class="sso-card" style="margin-top:24px;">
        <h2>Status</h2>
        <div class="sso-status-row">
          <span class="${pillClass}">${escape(pillText)}</span>
          <span class="sso-status-meta">
            ${
              ssoEnabled && hasIdps
                ? `Single sign-on is active for <strong>${escape(orgName)}</strong> with ${idps.length} IdP${idps.length === 1 ? '' : 's'}.`
                : `Single sign-on is not configured for <strong>${escape(orgName)}</strong>. Paste your IdP metadata below to enable.`
            }
          </span>
        </div>
        ${breakGlassNote}
      </div>

      ${idpCards}
      ${formBlock}
      ${spMetadataPlaceholder}
      ${disableBlock}
    </div>

    <script>
      (function () {
        var orgId = ${JSON.stringify(orgId)};
        var hasIdps = ${idps.length > 0 ? 'true' : 'false'};
        var nextPriority = ${nextPriorityHint};
        var storageKey = 'tidy.sso.spMetadata.' + orgId;
        // Per-IdP storage keys (v3: store SP metadata per IdP so
        // the operator can re-download it later).
        var idpSpMetadata = {
          ${idps.map((idp) => `${JSON.stringify(idp.id)}: null`).join(',\n          ')}
        };
        // Pre-populate from localStorage if available.
        try {
          for (var key in idpSpMetadata) {
            if (Object.prototype.hasOwnProperty.call(idpSpMetadata, key)) {
              var stored = localStorage.getItem(storageKey + '.' + key);
              if (stored) idpSpMetadata[key] = stored;
            }
          }
        } catch (_) { /* localStorage may be unavailable in private mode */ }

        // Hydrate the SP metadata block from localStorage (set
        // by the add handler on POST success).
        function showSpMetadata(idpId) {
          var xml = idpSpMetadata[idpId];
          if (!xml) return false;
          var block = document.getElementById('sso-sp-metadata-block');
          var pre = document.getElementById('sso-sp-metadata-pre');
          if (block && pre) {
            pre.textContent = xml;
            pre.setAttribute('data-current-idp-id', idpId);
            block.hidden = false;
            block.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          }
          return !!xml;
        }

        // File-picker → textarea handoff.
        var fileInput = document.getElementById('sso-idp-metadata-file');
        var textArea = document.getElementById('sso-idp-metadata');
        if (fileInput && textArea) {
          fileInput.addEventListener('change', function () {
            var f = fileInput.files && fileInput.files[0];
            if (!f) return;
            var reader = new FileReader();
            reader.onload = function () {
              textArea.value = String(reader.result || '');
            };
            reader.readAsText(f);
          });
        }

        // Add-IdP form submit.
        var form = document.getElementById('sso-enable-form');
        if (form) {
          var enableBtn = document.getElementById('sso-enable-btn');
          var enableStatus = document.getElementById('sso-enable-status');
          var oldText = enableBtn ? enableBtn.textContent : '';
          form.addEventListener('submit', async function (e) {
            e.preventDefault();
            if (!textArea || !textArea.value.trim()) {
              if (enableStatus) {
                enableStatus.textContent = 'Paste your IdP metadata XML or pick a file first.';
                enableStatus.className = 'sso-status is-error';
              }
              return;
            }
            // Resolve the priority (auto if blank).
            var priorityInput = document.getElementById('sso-idp-priority');
            var body = { idpMetadataXml: textArea.value };
            if (priorityInput && priorityInput.value.trim() !== '') {
              var p = parseInt(priorityInput.value, 10);
              if (isNaN(p) || p < 0) {
                if (enableStatus) {
                  enableStatus.textContent = 'Priority must be a non-negative integer.';
                  enableStatus.className = 'sso-status is-error';
                }
                return;
              }
              body.idpPriority = p;
            }
            if (enableBtn) {
              enableBtn.disabled = true;
              enableBtn.textContent = hasIdps ? 'Adding…' : 'Enabling…';
            }
            if (enableStatus) {
              enableStatus.textContent = '';
              enableStatus.className = 'sso-status';
            }
            try {
              var res = await fetch('/api/orgs/' + encodeURIComponent(orgId) + '/sso', {
                method: 'POST',
                credentials: 'include',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(body),
              });
              var data = await res.json().catch(function () { return {}; });
              if (res.ok && data.spMetadataXml && data.idp) {
                try {
                  localStorage.setItem(storageKey + '.' + data.idp.id, data.spMetadataXml);
                  idpSpMetadata[data.idp.id] = data.spMetadataXml;
                } catch (_) {}
                if (enableStatus) {
                  var sent = (data.breakGlass && data.breakGlass.sent) || 0;
                  var failed = (data.breakGlass && data.breakGlass.failed) || 0;
                  if (hasIdps) {
                    enableStatus.textContent = 'IdP #' + (data.idp.idpPriority) + ' added. SP metadata saved to your browser.';
                  } else {
                    enableStatus.textContent = 'Single sign-on enabled. Backup passwords emailed to ' + sent + ' member' + (sent === 1 ? '' : 's') + (failed > 0 ? ' (' + failed + ' failed)' : '') + '.';
                  }
                  enableStatus.className = 'sso-status is-success';
                }
                // Reload after a short delay so the operator sees
                // the success message before the page refreshes.
                setTimeout(function () { window.location.reload(); }, 1400);
              } else {
                if (enableBtn) {
                  enableBtn.disabled = false;
                  enableBtn.textContent = oldText;
                }
                if (enableStatus) {
                  enableStatus.textContent = data.message || data.error || 'Failed to add IdP.';
                  enableStatus.className = 'sso-status is-error';
                }
              }
            } catch (err) {
              if (enableBtn) {
                enableBtn.disabled = false;
                enableBtn.textContent = oldText;
              }
              if (enableStatus) {
                enableStatus.textContent = 'Network error. Check your connection and try again.';
                enableStatus.className = 'sso-status is-error';
              }
            }
          });
        }

        // "View SP metadata" button per IdP card.
        var spBtns = document.querySelectorAll('.sso-sp-metadata-btn');
        for (var i = 0; i < spBtns.length; i++) {
          spBtns[i].addEventListener('click', function () {
            var idpId = this.getAttribute('data-idp-id');
            if (!showSpMetadata(idpId)) {
              // The SP metadata isn't cached locally. The operator
              // needs to re-add the IdP to get a fresh one (the
              // SP metadata XML is generated on POST, not stored
              // server-side). This is a rare case — usually the
              // operator added the IdP in the last 1400ms and
              // localStorage has the value.
              alert('SP metadata for this IdP is not in this browser. If you need it, remove the IdP and add it again — the new POST response will include the SP metadata XML.');
            }
          });
        }

        // Copy SP metadata to clipboard.
        var copyBtn = document.getElementById('sso-copy-sp-metadata');
        if (copyBtn) {
          copyBtn.addEventListener('click', async function () {
            var pre = document.getElementById('sso-sp-metadata-pre');
            var status = document.getElementById('sso-sp-metadata-status');
            if (!pre) return;
            try {
              await navigator.clipboard.writeText(pre.textContent || '');
              if (status) {
                status.textContent = 'Copied to clipboard.';
                status.className = 'sso-status is-success';
              }
            } catch (_) {
              if (status) {
                status.textContent = 'Couldn’t copy. Select the text manually and Cmd-C.';
                status.className = 'sso-status is-error';
              }
            }
          });
        }

        // Download SP metadata as a .xml file.
        var dlBtn = document.getElementById('sso-download-sp-metadata');
        if (dlBtn) {
          dlBtn.addEventListener('click', function () {
            var pre = document.getElementById('sso-sp-metadata-pre');
            if (!pre) return;
            var blob = new Blob([pre.textContent || ''], { type: 'application/samlmetadata+xml' });
            var url = URL.createObjectURL(blob);
            var a = document.createElement('a');
            a.href = url;
            a.download = 'tidy-sp-metadata.xml';
            document.body.appendChild(a);
            a.click();
            setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 0);
          });
        }

        // Per-IdP "Remove" buttons.
        var removeBtns = document.querySelectorAll('.sso-remove-idp-btn');
        for (var r = 0; r < removeBtns.length; r++) {
          (function (btn) {
            btn.addEventListener('click', async function () {
              var priority = btn.getAttribute('data-idp-priority');
              if (!confirm('Remove this IdP? Team members who only exist in this IdP will fall back to email + password sign-in (their break-glass password still works).')) return;
              btn.disabled = true;
              btn.textContent = 'Removing…';
              try {
                var res = await fetch('/api/orgs/' + encodeURIComponent(orgId) + '/sso?idpPriority=' + encodeURIComponent(priority), {
                  method: 'DELETE',
                  credentials: 'include',
                });
                if (res.ok) {
                  btn.textContent = 'Removed ✓';
                  setTimeout(function () { window.location.reload(); }, 800);
                } else {
                  var data = await res.json().catch(function () { return {}; });
                  btn.disabled = false;
                  btn.textContent = 'Remove this IdP';
                  alert(data.message || data.error || 'Failed to remove IdP.');
                }
              } catch (err) {
                btn.disabled = false;
                btn.textContent = 'Remove this IdP';
                alert('Network error. Check your connection and try again.');
              }
            });
          })(removeBtns[r]);
        }

        // Disable-all-SSO button.
        var disableBtn = document.getElementById('sso-disable-btn');
        if (disableBtn) {
          var disableStatus = document.getElementById('sso-disable-status');
          var oldDisableText = disableBtn.textContent;
          disableBtn.addEventListener('click', async function () {
            if (!confirm('Disable all single sign-on? Every IdP will be removed and the org will return to email + password sign-in.')) return;
            disableBtn.disabled = true;
            disableBtn.textContent = 'Disabling…';
            if (disableStatus) {
              disableStatus.textContent = '';
              disableStatus.className = 'sso-status';
            }
            try {
              var res = await fetch('/api/orgs/' + encodeURIComponent(orgId) + '/sso', {
                method: 'DELETE',
                credentials: 'include',
              });
              var data = await res.json().catch(function () { return {}; });
              if (res.ok) {
                try { localStorage.removeItem(storageKey); } catch (_) {}
                if (disableStatus) {
                  disableStatus.textContent = 'Disabled. Reloading…';
                  disableStatus.className = 'sso-status is-success';
                }
                setTimeout(function () { window.location.reload(); }, 1000);
              } else {
                disableBtn.disabled = false;
                disableBtn.textContent = oldDisableText;
                if (disableStatus) {
                  disableStatus.textContent = data.message || data.error || 'Failed to disable.';
                  disableStatus.className = 'sso-status is-error';
                }
              }
            } catch (err) {
              disableBtn.disabled = false;
              disableBtn.textContent = oldDisableText;
              if (disableStatus) {
                disableStatus.textContent = 'Network error.';
                disableStatus.className = 'sso-status is-error';
              }
            }
          });
        }
      })();
    </script>
  `;
}

function renderOrgSettingsBody(
  org: { id: string; name: string; emailFrom: string | null; resendDomainId: string | null; mailSlug: string | null; defaultTaxRateBps: number },
  domain: ResendDomain | null,
  domainError: string | null,
  fallbackFrom: string,
  isOwner: boolean,
  mailDomain: string,
  mailFromPrefix: string,
  path2ActiveFrom: string,
  path3Enabled: boolean,
  path3: { connected: boolean; zoneId: string | null; accountId: string | null; resendStatus: string | null; resendDomainName: string | null },
  orgPickerRows: OrgPickerRow[],
): string {
  // The rich org picker lives ONLY on the settings page (per
  // the dashboard refresh scope 2026-08-12). The dialog uses a
  // distinct ID ("orgPickerDialogRich") so it doesn't collide
  // with the shell's "orgPickerDialog" simple picker.
  const orgPickerDialog = orgPickerRows.length > 1
    ? renderOrgPickerDialog({ orgs: orgPickerRows, mode: 'rich', id: 'orgPickerDialogRich' }) +
      orgPickerScript({ orgs: orgPickerRows, mode: 'rich', id: 'orgPickerDialogRich' })
    : '';
  const switchOrgButton = orgPickerRows.length > 1
    ? `<button type="button" class="btn btn-sm" data-action="open-org-picker" data-org-picker-target="orgPickerDialogRich">Switch organization</button>`
    : '';
  return `
    <div class="shell">
      <div class="page-head">
        <div>
          <span class="eyebrow">Your organization</span>
          <h1>Org settings</h1>
          <p class="page-sub">Org name shows on bids. Email FROM is who every Tidy-sent email comes from for this org (re-engage today; bid_sent, invoice_sent as we add them).</p>
        </div>
        ${switchOrgButton}
      </div>

      <nav class="org-subnav" aria-label="Org settings sections">
        <a class="org-subnav-item active" href="/app/org-settings">General</a>
        <a class="org-subnav-item" href="/app/org-settings/sso">Single sign-on</a>
      </nav>

      ${isOwner
        ? renderOwnerForm(org, domain, domainError, fallbackFrom, mailDomain, mailFromPrefix, path2ActiveFrom)
        : renderReadOnlyView(org, domain, domainError, fallbackFrom)}
      ${isOwner ? renderPath3Card(org, path3Enabled, path3) : ''}
    </div>
    ${orgPickerDialog}
    <script>
      (function () {
        var form = document.getElementById('org-settings-form');
        if (!form) return;
        var status = form.querySelector('[data-status]');
        var saveBtn = form.querySelector('button[type="submit"]');
        var oldText = saveBtn.textContent;
        form.addEventListener('submit', async function (e) {
          e.preventDefault();
          saveBtn.disabled = true;
          saveBtn.textContent = 'Saving…';
          if (status) status.textContent = '';
          var name = document.getElementById('f-name').value.trim();
          var ef = document.getElementById('f-email-from').value.trim();
          // H7d.10 (2026-08-16) — per-org default tax rate. The
          // input is a percentage (0-100); convert to basis points
          // (0-10000, integer) for the API. Validate up-front so
          // we don't fire a request the server will reject.
          var taxRatePct = parseFloat(document.getElementById('f-default-tax-rate').value);
          if (!isFinite(taxRatePct) || taxRatePct < 0 || taxRatePct > 100) {
            if (status) status.textContent = 'Default tax rate must be between 0 and 100';
            saveBtn.disabled = false;
            saveBtn.textContent = oldText;
            return;
          }
          var defaultTaxRateBps = Math.round(taxRatePct * 100);
          try {
            var res = await fetch('/api/orgs/${escape(org.id)}', {
              method: 'PATCH',
              credentials: 'include',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                name: name,
                emailFrom: ef === '' ? null : ef,
                defaultTaxRateBps: defaultTaxRateBps,
              }),
            });
            var data = await res.json().catch(function () { return {}; });
            if (res.ok) {
              if (status) status.textContent = 'Saved';
              saveBtn.textContent = 'Saved';
              setTimeout(function () { saveBtn.textContent = oldText; saveBtn.disabled = false; }, 1200);
            } else {
              saveBtn.disabled = false;
              saveBtn.textContent = oldText;
              if (status) status.textContent = data.message || data.error || 'Failed';
            }
          } catch (err) {
            saveBtn.disabled = false;
            saveBtn.textContent = oldText;
            if (status) status.textContent = 'Network error';
          }
        });

        // Test send: hits POST /api/orgs/:id/test-email and shows
        // the result in a status line. Works with the current
        // emailFrom (custom or shared fallback).
        var testBtn = document.getElementById('test-send-btn');
        if (testBtn) {
          testBtn.addEventListener('click', async function () {
            testBtn.disabled = true;
            var oldT = testBtn.textContent;
            testBtn.textContent = 'Sending…';
            var testStatus = document.getElementById('test-send-status');
            if (testStatus) testStatus.textContent = '';
            try {
              var res = await fetch('/api/orgs/${escape(org.id)}/test-email', {
                method: 'POST',
                credentials: 'include',
                headers: { 'content-type': 'application/json' },
                body: '{}',
              });
              var data = await res.json().catch(function () { return {}; });
              if (res.ok) {
                if (testStatus) testStatus.innerHTML = 'Sent to ' + escape(data.sentTo) + ' as ' + escape(data.sentFrom) + '. Check your inbox.';
                testBtn.textContent = 'Sent ✓';
                setTimeout(function () { testBtn.textContent = oldT; testBtn.disabled = false; }, 1500);
              } else {
                if (testStatus) testStatus.textContent = (data && (data.message || data.error)) || 'Test send failed';
                testBtn.textContent = oldT;
                testBtn.disabled = false;
              }
            } catch (err) {
              if (testStatus) testStatus.textContent = 'Network error';
              testBtn.textContent = oldT;
              testBtn.disabled = false;
            }
          });
        }

        // "Use the shared sender" link: clears emailFrom + the
        // Resend domain + the mail_slug in one click.
        var useSharedBtn = document.getElementById('use-shared-btn');
        if (useSharedBtn) {
          useSharedBtn.addEventListener('click', async function () {
            if (!confirm('Clear your custom FROM + remove the Resend domain + clear any Path 2 slug? All org emails will go from the shared sender again.')) return;
            useSharedBtn.disabled = true;
            try {
              await fetch('/api/orgs/${escape(org.id)}/domain', { method: 'DELETE', credentials: 'include' });
              await fetch('/api/orgs/${escape(org.id)}', {
                method: 'PATCH',
                credentials: 'include',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ emailFrom: null, mailSlug: null }),
              });
              window.location.reload();
            } catch (err) {
              useSharedBtn.disabled = false;
              alert('Network error');
            }
          });
        }

        // Add-domain form: POST the domain name, reload on success.
        var addDomainForm = document.getElementById('add-domain-form');
        if (addDomainForm) {
          addDomainForm.addEventListener('submit', async function (e) {
            e.preventDefault();
            var btn = addDomainForm.querySelector('button[type="submit"]');
            var nameInput = document.getElementById('f-domain-name');
            var statusEl = document.getElementById('add-domain-status');
            if (!nameInput) return;
            var name = nameInput.value.trim();
            if (!name) return;
            btn.disabled = true;
            var oldT = btn.textContent;
            btn.textContent = 'Adding…';
            if (statusEl) statusEl.textContent = '';
            try {
              var res = await fetch('/api/orgs/${escape(org.id)}/domain', {
                method: 'POST',
                credentials: 'include',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ name: name }),
              });
              var data = await res.json().catch(function () { return {}; });
              if (res.ok) {
                window.location.reload();
              } else {
                if (statusEl) statusEl.textContent = (data && (data.message || data.error)) || 'Failed to add domain';
                btn.disabled = false;
                btn.textContent = oldT;
              }
            } catch (err) {
              if (statusEl) statusEl.textContent = 'Network error';
              btn.disabled = false;
              btn.textContent = oldT;
            }
          });
        }

        // Auto-poll the domain status every 30s. When status moves
        // to 'verified', reload so the page reflects the auto-set
        // emailFrom (see GET /api/orgs/:id/domain).
        var pollBadge = document.getElementById('domain-status-badge');
        if (pollBadge) {
          setInterval(async function () {
            try {
              var res = await fetch('/api/orgs/${escape(org.id)}/domain', { credentials: 'include' });
              if (!res.ok) return;
              var data = await res.json();
              if (!data.domain) return;
              var newStatus = data.domain.status;
              var currentStatus = pollBadge.getAttribute('data-status');
              if (newStatus !== currentStatus) {
                if (newStatus === 'verified' && data.autoSet) {
                  window.location.reload();
                } else {
                  pollBadge.setAttribute('data-status', newStatus);
                  pollBadge.textContent = humanStatus(newStatus);
                  pollBadge.className = 'domain-status-badge domain-status-' + newStatus;
                }
              }
            } catch (err) { /* ignore */ }
          }, 30000);
        }

        function humanStatus(s) {
          if (s === 'verified') return 'Verified ✓';
          if (s === 'pending') return 'Pending verification';
          if (s === 'failed') return 'Failed';
          if (s === 'temporary_failure') return 'Temporary failure';
          return s;
        }
      })();
    </script>
  `;
}

function renderOwnerForm(
  org: { id: string; name: string; emailFrom: string | null; resendDomainId: string | null; mailSlug: string | null; defaultTaxRateBps: number },
  domain: ResendDomain | null,
  domainError: string | null,
  fallbackFrom: string,
  mailDomain: string,
  mailFromPrefix: string,
  path2ActiveFrom: string,
): string {
  return `
    <form id="org-settings-form" class="cream-card-sm" style="max-width:600px;margin-top:8px;" novalidate>
      <div class="field">
        <label for="f-name">Organization name</label>
        <input id="f-name" name="name" type="text" maxlength="100" value="${escape(org.name)}" required />
      </div>
      <div class="field" style="margin-top:14px;">
        <label for="f-email-from">Email FROM address</label>
        <input id="f-email-from" name="emailFrom" type="text" maxlength="254" value="${escape(org.emailFrom ?? '')}" placeholder="e.g. Moes Cleaning Co &lt;hello@moescleaning.com&gt;"${org.mailSlug ? ' disabled' : ''} />
        <span class="field-hint">
          Format: <code>you@example.com</code> or <code>Acme Co &lt;you@example.com&gt;</code>.
          When set, every email Tidy sends on this org's behalf uses this address.
          ${org.mailSlug
            ? 'Currently overridden by your <a href="#path2">Path 2 slug</a> below. Clear the slug to edit this field.'
            : 'Leave blank to fall back to the system default (' + (fallbackFrom ? '<code>' + escape(fallbackFrom) + '</code>' : 'not configured') + ').'}
        </span>
      </div>
      <div class="field" style="margin-top:14px;">
        <label for="f-default-tax-rate">Default tax rate <span style="color:var(--paper-3);text-transform:none;letter-spacing:0;font-size:11px;">(H7d.10 — applied to every new bid, 0–100%)</span></label>
        <input id="f-default-tax-rate" name="defaultTaxRate" type="number" min="0" max="100" step="0.01" value="${(org.defaultTaxRateBps / 100).toFixed(2)}" />
        <span class="field-hint">
          Copied onto every new bid. Operator can override per-bid via Quick Edit on the bid detail page. 0% for tax-exempt orgs.
        </span>
      </div>
      <div style="margin-top:18px;display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
        <button type="submit" class="btn btn-primary">Save</button>
        <button type="button" class="btn" id="test-send-btn" title="Sends a real test email to your sign-in address using the current FROM">Send test email</button>
        <span class="field-hint" id="test-send-status"></span>
        <span class="field-hint" data-status style="margin-left:auto;"></span>
      </div>
    </form>

    ${mailDomain
      ? renderPath2Card(org, mailDomain, mailFromPrefix, path2ActiveFrom)
      : ''}

    <div class="cream-card-sm" style="max-width:600px;margin-top:24px;">
      <div class="card-label" style="margin:0 0 6px;">Sending domain (optional)</div>
      <p class="card-sub" style="margin:0 0 12px;font-size:13px;">
        Verify a custom domain with Resend so the FROM uses
        <code>you@yourdomain.com</code> instead of the shared free-tier address.
        Most operators can skip this — the shared sender works fine.
      </p>
      ${org.resendDomainId
        ? renderDomainStatus(org, domain, domainError)
        : renderAddDomainForm()}
      <div style="margin-top:18px;display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
        <button type="button" class="btn btn-sm" id="use-shared-btn" title="Clear your custom FROM + remove the Resend domain. Falls back to the shared sender.">Use the shared sender</button>
      </div>
    </div>
  `;
}

/**
 * Path 3 card: per-tenant Cloudflare. Owner-only — the API token
 * is a high-trust credential (can edit DNS), so we restrict to
 * the org owner.
 *
 * Three states:
 *   1. Disabled (TIDY_TENANT_SECRET_ENCRYPTION_KEY not set):
 *      shown as a single-line notice. No form rendered.
 *   2. Not connected: form with API token + email domain.
 *   3. Connected: shows zone id, Resend status, "Resync" and
 *      "Disconnect" buttons. Auto-polls GET /connect-cloudflare
 *      every 30s for Resend status (same pattern as Path 1).
 */
function renderPath3Card(
  org: { id: string; resendDomainId: string | null },
  enabled: boolean,
  status: { connected: boolean; zoneId: string | null; accountId: string | null; resendStatus: string | null; resendDomainName: string | null },
): string {
  if (!enabled) {
    return `
      <div class="cream-card-sm" style="max-width:600px;margin-top:24px;">
        <div class="card-label" style="margin:0 0 6px;">Path 3 · Per-tenant Cloudflare</div>
        <p class="field-hint" style="margin:0;">
          Disabled on this environment. The operator needs to set
          <code>TIDY_TENANT_SECRET_ENCRYPTION_KEY</code> to enable
          per-tenant Cloudflare DNS automation.
        </p>
      </div>
    `;
  }
  if (!status.connected) {
    return `
      <div class="cream-card-sm" style="max-width:600px;margin-top:24px;" id="path3">
        <div class="card-label" style="margin:0 0 6px;">⚡ Path 3 · Connect Cloudflare (auto-add DNS)</div>
        <p class="card-sub" style="margin:0 0 12px;font-size:13px;">
          Skip the manual DNS work. Create a Cloudflare API token with
          <strong>Zone:DNS:Edit</strong> scope for your zone, paste it
          below, and Tidy auto-adds the records Resend needs.
        </p>
        <form id="path3-connect-form" novalidate>
          <div class="field">
            <label for="f-cf-token">Cloudflare API token</label>
            <input id="f-cf-token" name="apiToken" type="password" autocomplete="off" placeholder="cfut_…" style="font-family:ui-monospace,Menlo,monospace;font-size:12px;" />
            <span class="field-hint">
              Get one at
              <a href="https://dash.cloudflare.com/profile/api-tokens" target="_blank" rel="noopener" style="text-decoration:underline;text-underline-offset:2px;">dash.cloudflare.com/profile/api-tokens</a>
              → "Create Token" → "Edit zone DNS" template (or custom with Zone:DNS:Edit). Token is encrypted at rest.
            </span>
          </div>
          <div class="field" style="margin-top:14px;">
            <label for="f-cf-domain">Email domain</label>
            <input id="f-cf-domain" name="domain" type="text" placeholder="moescleaning.com" pattern="[a-z0-9.-]+\\.[a-z]{2,}" />
            <span class="field-hint">
              The domain you want to send from. Must already be added to
              your Cloudflare account (the zone must exist).
            </span>
          </div>
          <div style="margin-top:16px;display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
            <button type="submit" class="btn btn-primary">Connect</button>
            <span class="field-hint" id="path3-connect-status"></span>
          </div>
        </form>
        <script>
          (function () {
            var form = document.getElementById('path3-connect-form');
            if (!form) return;
            var btn = form.querySelector('button[type="submit"]');
            var status = document.getElementById('path3-connect-status');
            form.addEventListener('submit', async function (e) {
              e.preventDefault();
              var token = document.getElementById('f-cf-token').value.trim();
              var domain = document.getElementById('f-cf-domain').value.trim().toLowerCase();
              if (!token || !domain) {
                status.textContent = 'Both fields required';
                status.style.color = '#a42525';
                return;
              }
              btn.disabled = true;
              var oldT = btn.textContent;
              btn.textContent = 'Connecting…';
              status.textContent = '';
              try {
                var res = await fetch('/api/orgs/${escape(org.id)}/connect-cloudflare', {
                  method: 'POST',
                  credentials: 'include',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({ apiToken: token, domain: domain }),
                });
                var data = await res.json().catch(function () { return {}; });
                if (res.ok) {
                  status.textContent = 'Connected. ' + (data.recordsAdded || 0) + ' record(s) added.';
                  status.style.color = '#1f6f33';
                  setTimeout(function () { window.location.reload(); }, 800);
                } else {
                  status.textContent = (data && (data.message || data.error)) || 'Failed';
                  status.style.color = '#a42525';
                  btn.disabled = false;
                  btn.textContent = oldT;
                }
              } catch (err) {
                status.textContent = 'Network error';
                status.style.color = '#a42525';
                btn.disabled = false;
                btn.textContent = oldT;
              }
            });
          })();
        </script>
      </div>
    `;
  }
  // Connected state.
  return `
    <div class="cream-card-sm" style="max-width:600px;margin-top:24px;" id="path3">
      <div class="card-label" style="margin:0 0 6px;">⚡ Path 3 · Cloudflare connected</div>
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px;">
        <span style="font-size:14px;">
          <strong>${escape(status.resendDomainName || '(domain)')}</strong>
        </span>
        <span id="path3-status-badge" data-status="${escape(status.resendStatus || 'unknown')}" class="domain-status-badge domain-status-${escape(status.resendStatus || 'unknown')}">
          ${escape(humanResendStatus(status.resendStatus))}
        </span>
      </div>
      <p class="field-hint" style="margin:0 0 8px;">
        CF account <code>${escape(status.accountId || '?')}</code> · zone
        <code>${escape(status.zoneId || '?')}</code>
      </p>
      <p class="field-hint" style="margin:0 0 12px;">
        Status auto-polls every 30s. Once Resend verifies, the FROM is set automatically.
      </p>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
        <button type="button" class="btn btn-sm" id="path3-resync-btn" title="Re-add any Resend DNS records that are missing in your Cloudflare zone.">Resync records</button>
        <button type="button" class="btn btn-sm" id="path3-disconnect-btn" title="Clear the stored Cloudflare token. DNS records are left in your zone (you can delete them manually).">Disconnect</button>
        <span class="field-hint" id="path3-action-status"></span>
      </div>
      <script>
        (function () {
          var actionStatus = document.getElementById('path3-action-status');
          var resyncBtn = document.getElementById('path3-resync-btn');
          var disconnectBtn = document.getElementById('path3-disconnect-btn');
          if (resyncBtn) {
            resyncBtn.addEventListener('click', async function () {
              if (!confirm('Re-add any Resend DNS records that are missing in your Cloudflare zone?')) return;
              resyncBtn.disabled = true;
              var oldT = resyncBtn.textContent;
              resyncBtn.textContent = 'Resyncing…';
              actionStatus.textContent = '';
              try {
                var res = await fetch('/api/orgs/${escape(org.id)}/connect-cloudflare/resync', {
                  method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: '{}',
                });
                var data = await res.json().catch(function () { return {}; });
                if (res.ok) {
                  actionStatus.textContent = 'Added ' + (data.recordsAdded || 0) + ', skipped ' + (data.recordsSkipped || 0) + '.';
                  actionStatus.style.color = '#1f6f33';
                } else {
                  actionStatus.textContent = (data && (data.message || data.error)) || 'Failed';
                  actionStatus.style.color = '#a42525';
                }
              } catch (e) {
                actionStatus.textContent = 'Network error';
                actionStatus.style.color = '#a42525';
              }
              resyncBtn.disabled = false;
              resyncBtn.textContent = oldT;
            });
          }
          if (disconnectBtn) {
            disconnectBtn.addEventListener('click', async function () {
              if (!confirm('Disconnect Cloudflare? The DNS records will stay in your zone (you can delete them manually in Cloudflare).')) return;
              disconnectBtn.disabled = true;
              try {
                var res = await fetch('/api/orgs/${escape(org.id)}/connect-cloudflare', { method: 'DELETE', credentials: 'include' });
                if (res.ok) window.location.reload();
                else {
                  var data = await res.json().catch(function () { return {}; });
                  actionStatus.textContent = (data && (data.message || data.error)) || 'Failed';
                  actionStatus.style.color = '#a42525';
                  disconnectBtn.disabled = false;
                }
              } catch (e) {
                actionStatus.textContent = 'Network error';
                actionStatus.style.color = '#a42525';
                disconnectBtn.disabled = false;
              }
            });
          }
          // Auto-poll the Resend status (same pattern as Path 1).
          var pollBadge = document.getElementById('path3-status-badge');
          if (pollBadge) {
            setInterval(async function () {
              try {
                var res = await fetch('/api/orgs/${escape(org.id)}/connect-cloudflare', { credentials: 'include' });
                if (!res.ok) return;
                var data = await res.json();
                if (!data || !data.status) return;
                var newStatus = data.status.resendStatus || 'unknown';
                var currentStatus = pollBadge.getAttribute('data-status');
                if (newStatus !== currentStatus) {
                  if (newStatus === 'verified') {
                    // Verified — reload to pick up the auto-set emailFrom.
                    window.location.reload();
                    return;
                  }
                  pollBadge.setAttribute('data-status', newStatus);
                  pollBadge.textContent = humanResendStatusLocal(newStatus);
                  pollBadge.className = 'domain-status-badge domain-status-' + newStatus;
                }
              } catch (e) { /* ignore */ }
            }, 30000);
          }
          function humanResendStatusLocal(s) {
            if (s === 'verified') return 'Verified ✓';
            if (s === 'pending') return 'Pending verification';
            if (s === 'failed') return 'Failed';
            if (s === 'temporary_failure') return 'Temporary failure';
            return s;
          }
        })();
      </script>
    </div>
  `;
}

function humanResendStatus(s: string | null): string {
  if (!s) return 'Unknown';
  if (s === 'verified') return 'Verified ✓';
  if (s === 'pending') return 'Pending verification';
  if (s === 'failed') return 'Failed';
  if (s === 'temporary_failure') return 'Temporary failure';
  return s;
}

/**
 * Path 2 card: lets the operator pick a slug and instantly get a
 * `hello@{slug}.tidy.app` address with zero DNS or Resend setup.
 * Only rendered when `TIDY_MAIL_DOMAIN` is set in the env.
 */
function renderPath2Card(
  org: { id: string; name: string; mailSlug: string | null },
  mailDomain: string,
  mailFromPrefix: string,
  path2ActiveFrom: string,
): string {
  return `
    <div class="cream-card-sm" id="path2" style="max-width:600px;margin-top:24px;">
      <div class="card-label" style="margin:0 0 6px;">✦ Use a ${escape(mailDomain)} address (zero setup)</div>
      <p class="card-sub" style="margin:0 0 12px;font-size:13px;">
        Pick a slug below and Tidy auto-derives the FROM address
        <code>${escape(org.name)} &lt;${escape(mailFromPrefix)}@${'{' + 'slug' + '}'}.${escape(mailDomain)}&gt;</code>.
        No DNS records to add, no Resend setup. The apex domain
        (${escape(mailDomain)}) is verified once at the TidySuite level
        with wildcard DKIM, so every subdomain works.
      </p>
      ${org.mailSlug
        ? renderPath2Active(org, mailDomain, mailFromPrefix, path2ActiveFrom)
        : renderPath2Form(org, mailDomain)}
    </div>
  `;
}

function renderPath2Active(
  org: { mailSlug: string | null },
  mailDomain: string,
  mailFromPrefix: string,
  path2ActiveFrom: string,
): string {
  return `
    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
      <code style="padding:6px 10px;background:rgba(72,167,96,0.12);border-radius:6px;font-size:13px;">${escape(org.mailSlug ?? '')}</code>
      <span class="field-hint">→ ${escape(path2ActiveFrom)}</span>
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;">
      <button type="button" class="btn btn-sm" id="clear-slug-btn" title="Drop the slug and fall back to whatever's in the Email FROM field above (or the shared sender).">Clear slug</button>
    </div>
  `;
}

function renderPath2Form(
  org: { id: string },
  mailDomain: string,
): string {
  return `
    <form id="path2-form" style="display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap;">
      <div class="field" style="flex:1;min-width:200px;margin:0;">
        <label for="f-mail-slug" style="font-size:13px;">Your slug</label>
        <div style="display:flex;align-items:center;gap:0;">
          <input id="f-mail-slug" name="mailSlug" type="text" placeholder="moescleaning" style="border-top-right-radius:0;border-bottom-right-radius:0;" />
          <span style="padding:8px 10px;background:rgba(0,0,0,0.04);border:1px solid rgba(0,0,0,0.12);border-left:0;border-top-right-radius:6px;border-bottom-right-radius:6px;font-size:13px;">.${escape(mailDomain)}</span>
        </div>
        <span class="field-hint" id="mail-slug-status" style="margin-top:4px;display:block;">3-32 chars, lowercase letters/digits/hyphens.</span>
      </div>
      <button type="submit" class="btn btn-primary" id="save-slug-btn">Save slug</button>
    </form>
    <script>
      (function () {
        var form = document.getElementById('path2-form');
        if (!form) return;
        var slugInput = document.getElementById('f-mail-slug');
        var statusEl = document.getElementById('mail-slug-status');
        var saveBtn = document.getElementById('save-slug-btn');
        var checkTimer;
        // Live availability check on input.
        slugInput.addEventListener('input', function () {
          clearTimeout(checkTimer);
          var v = slugInput.value.trim();
          if (!v) { statusEl.textContent = '3-32 chars, lowercase letters/digits/hyphens.'; statusEl.style.color = ''; return; }
          checkTimer = setTimeout(async function () {
            try {
              var res = await fetch('/api/orgs/${escape(org.id)}/mail-slug/check?slug=' + encodeURIComponent(v), { credentials: 'include' });
              var data = await res.json().catch(function () { return {}; });
              if (data.available) {
                statusEl.textContent = 'Available — will become ' + v + '.${escape(mailDomain)} → hello@' + v + '.${escape(mailDomain)}';
                statusEl.style.color = '#1f6f33';
              } else {
                statusEl.textContent = data.reason || 'Not available';
                statusEl.style.color = '#a42525';
              }
            } catch (e) {
              statusEl.textContent = 'Check failed (network)';
              statusEl.style.color = '#a42525';
            }
          }, 300);
        });
        // Save.
        form.addEventListener('submit', async function (e) {
          e.preventDefault();
          var v = slugInput.value.trim();
          if (!v) { statusEl.textContent = 'Pick a slug first'; return; }
          saveBtn.disabled = true;
          var old = saveBtn.textContent;
          saveBtn.textContent = 'Saving…';
          try {
            var res = await fetch('/api/orgs/${escape(org.id)}', {
              method: 'PATCH',
              credentials: 'include',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ mailSlug: v }),
            });
            var data = await res.json().catch(function () { return {}; });
            if (res.ok) {
              window.location.reload();
            } else {
              statusEl.textContent = (data && (data.message || data.error)) || 'Failed';
              statusEl.style.color = '#a42525';
              saveBtn.disabled = false;
              saveBtn.textContent = old;
            }
          } catch (err) {
            statusEl.textContent = 'Network error';
            statusEl.style.color = '#a42525';
            saveBtn.disabled = false;
            saveBtn.textContent = old;
          }
        });
        // Clear button (rendered when the slug is set).
        var clearBtn = document.getElementById('clear-slug-btn');
        if (clearBtn) {
          clearBtn.addEventListener('click', async function () {
            if (!confirm('Clear the slug and fall back to the shared sender?')) return;
            clearBtn.disabled = true;
            try {
              var res = await fetch('/api/orgs/${escape(org.id)}', {
                method: 'PATCH',
                credentials: 'include',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ mailSlug: null }),
              });
              if (res.ok) window.location.reload();
              else clearBtn.disabled = false;
            } catch (err) { clearBtn.disabled = false; }
          });
        }
      })();
    </script>
  `;
}

function renderAddDomainForm(): string {
  return `
    <form id="add-domain-form" style="display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap;">
      <div class="field" style="flex:1;min-width:200px;margin:0;">
        <label for="f-domain-name" style="font-size:13px;">Your domain</label>
        <input id="f-domain-name" name="name" type="text" placeholder="moescleaning.com" pattern="[a-z0-9.-]+\\.[a-z]{2,}" />
      </div>
      <button type="submit" class="btn btn-primary">Add domain</button>
      <span class="field-hint" id="add-domain-status" style="flex-basis:100%;"></span>
    </form>
  `;
}

function renderDomainStatus(
  org: { id: string },
  domain: ResendDomain | null,
  domainError: string | null,
): string {
  if (domainError) {
    return '<div class="field-hint" style="color:var(--danger);">Could not load domain status: ' + escape(domainError.slice(0, 200)) + '</div>';
  }
  if (!domain) {
    return '<div class="field-hint">Loading domain status…</div>';
  }
  const statusClass = 'domain-status-' + domain.status;
  return `
    <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px;">
      <span style="font-size:14px;"><strong>${escape(domain.name)}</strong></span>
      <span id="domain-status-badge" data-status="${escape(domain.status)}" class="domain-status-badge ${statusClass}">${escape(humanStatus(domain.status))}</span>
      <a class="btn btn-sm" href="https://resend.com/domains/${escape(domain.id)}" target="_blank" rel="noopener" title="Manage the domain in Resend">Manage in Resend</a>
    </div>
    ${domain.status === 'verified'
      ? '<p class="field-hint" style="margin:0 0 8px;">This domain is verified. The FROM is set automatically — no further action needed.</p>'
      : renderDnsRecords(domain.records)}
  `;
}

function renderDnsRecords(records: DnsRecord[]): string {
  if (records.length === 0) return '';
  const blocks = records.map((r) => `
    <div style="margin-bottom:12px;">
      <div class="field-hint" style="margin:0 0 4px;">
        <strong>${escape(r.label || r.type)}</strong> — add this ${r.type} record to your DNS:
      </div>
      <div style="display:flex;gap:8px;align-items:stretch;">
        <code style="flex:1;padding:8px 10px;background:rgba(0,0,0,0.04);border-radius:6px;font-size:12px;word-break:break-all;line-height:1.4;">${escape(r.name)}<br/>${escape(r.value)}</code>
        <button type="button" class="btn btn-sm" data-copy="${escape(r.name + ' ' + r.value)}" style="align-self:flex-start;">Copy</button>
      </div>
    </div>
  `).join('');
  return `
    <p class="field-hint" style="margin:0 0 8px;">
      Status auto-polls every 30s. Once Resend verifies, the FROM is set automatically.
    </p>
    ${blocks}
    <script>
      // Inline copy buttons for each DNS record. We bind here
      // because the form section is rendered server-side and we
      // don't have React — straight DOM listeners.
      document.querySelectorAll('[data-copy]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var v = btn.getAttribute('data-copy') || '';
          navigator.clipboard.writeText(v).then(function () {
            var old = btn.textContent;
            btn.textContent = 'Copied';
            setTimeout(function () { btn.textContent = old; }, 1200);
          }).catch(function () { /* clipboard blocked; ignore */ });
        });
      });
    </script>
  `;
}

function renderReadOnlyView(
  org: { name: string; emailFrom: string | null; resendDomainId: string | null; mailSlug: string | null; defaultTaxRateBps: number },
  domain: ResendDomain | null,
  domainError: string | null,
  fallbackFrom: string,
): string {
  return `
    <div class="cream-card-sm" style="max-width:600px;margin-top:8px;">
      <p style="margin:0 0 8px;font-size:14px;">You can view this org's settings, but only the owner can edit them.</p>
      <div class="field">
        <label>Organization name</label>
        <input type="text" value="${escape(org.name)}" disabled />
      </div>
      <div class="field" style="margin-top:14px;">
        <label>Email FROM address</label>
        <input type="text" value="${escape(org.emailFrom || org.mailSlug || '(using shared sender: ' + fallbackFrom + ')')}" disabled />
      </div>
      ${org.mailSlug
        ? `<div class="field-hint" style="margin-top:14px;">Path 2 slug: <code>${escape(org.mailSlug)}</code></div>`
        : ''}
      ${org.resendDomainId
        ? `<div class="field-hint" style="margin-top:14px;">Custom domain: <strong>${escape(domain?.name || org.resendDomainId)}</strong> — ${escape(domain?.status || 'unknown')}</div>`
        : ''}
    </div>
  `;
}

function humanStatus(s: string): string {
  if (s === 'verified') return 'Verified ✓';
  if (s === 'pending') return 'Pending verification';
  if (s === 'failed') return 'Failed';
  if (s === 'temporary_failure') return 'Temporary failure';
  return s;
}

export default appOrgSettings;
