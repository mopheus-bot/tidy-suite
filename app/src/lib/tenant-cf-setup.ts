/**
 * Path 3 of the multi-tenant email architecture (DESIGN.md §10a.5).
 *
 * Per-tenant Cloudflare: the operator grants Tidy a scoped CF API
 * token, Tidy auto-adds Resend's DNS records to the operator's
 * zone, polls for verification, and auto-sets the emailFrom.
 *
 * This module is the orchestrator that wires three things together:
 *   1. The CF API client (`lib/cloudflare.ts`) — talks to the
 *      operator's CF account using their token.
 *   2. The Resend domain client (`lib/email.ts`) — creates or
 *      reuses the Resend domain, returns the DNS records.
 *   3. The D1 database — stores the encrypted token + zone id +
 *      Resend domain id on the org row.
 *
 * The route layer (`routes/orgs.ts`) is the only caller. It maps
 * the public result shape to HTTP responses; this module returns
 * a discriminated union so the route can pick the right status
 * code without re-implementing the logic.
 *
 * Security notes:
 *   - The CF token is decrypted INSIDE this module, used for the
 *     one or two CF calls needed, and then dropped. We never log
 *     the plaintext token, never put it in an error message, and
 *     never return it to the caller.
 *   - All CF/Resend errors are caught and translated to a clean
 *     `{ ok: false, reason, hint }` shape. No raw API error bodies
 *     leak to the operator (they're often verbose + reveal scopes).
 *   - The route layer is owner-only — non-owners can't trigger
 *     connect/disconnect/resync.
 */

import { eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import type { Env } from './env';
import { encrypt, decrypt } from './tenant-crypto';
import {
  verifyToken,
  getUserAccount,
  findZoneForDomain,
  addDnsRecord,
  listDnsRecords,
  mapResendRecordToCf,
  type CfFetch,
  type CfZone,
} from './cloudflare';
import {
  addResendDomain,
  getResendDomain,
  type ResendDomain,
} from './email';

export type TenantCfEnv = Env;

/**
 * Result type for `connectCloudflare`. Discriminated union so the
 * route layer can map each branch to a specific HTTP status.
 *
 * `ok: true` carries the verified zone + Resend domain status.
 * `ok: false` carries a stable `reason` (for client i18n) and a
 * human-readable `hint` (for the operator).
 */
export type ConnectResult =
  | {
      ok: true;
      zone: { id: string; name: string; status: string };
      resendDomain: { id: string; name: string; status: string };
      account: { id: string; email: string; name: string };
      recordsAdded: number;
      recordsSkipped: number;
    }
  | {
      ok: false;
      reason:
        | 'token_invalid'
        | 'zone_not_found'
        | 'resend_failed'
        | 'cf_failed'
        | 'crypto_failed';
      hint: string;
    };

/**
 * Connect an org to Path 3.
 *
 * @param env Worker env (D1, RESEND_API_KEY, encryption key).
 * @param orgId The org to connect.
 * @param plaintextToken The CF API token, as pasted by the operator.
 *                       Plaintext, never logged. Encrypted before
 *                       it touches D1.
 * @param domain The email domain to send from (e.g. "moescleaning.com"
 *               or "mail.moescleaning.com"). Must exist as a zone
 *               (or a parent of a zone) in the operator's CF account.
 * @param fetchImpl Optional fetch override for testing.
 *
 * Flow:
 *   1. Verify the token (calls GET /user/tokens/verify).
 *   2. Get the CF user/account info (for the "this is your account"
 *      confirmation in the UI).
 *   3. Find the zone for `domain` in the operator's CF account.
 *   4. Reuse the org's existing Resend domain if it has one, or
 *      create a new one via Resend.
 *   5. Map each Resend DNS record to CF format + add it (skipping
 *      records that already exist by name+content).
 *   6. Encrypt the token + persist everything to D1.
 */
export async function connectCloudflare(
  env: TenantCfEnv,
  orgId: string,
  plaintextToken: string,
  domain: string,
  fetchImpl: CfFetch = fetch,
): Promise<ConnectResult> {
  // Step 1: verify token.
  let account: { id: string; email: string; name: string };
  try {
    await verifyToken(plaintextToken, fetchImpl);
    account = await getUserAccount(plaintextToken, fetchImpl);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      reason: 'token_invalid',
      hint: `Cloudflare rejected the token. Make sure it has Zone:DNS:Edit scope and isn't expired. (${detail.slice(0, 200)})`,
    };
  }

  // Step 2: find the zone.
  let zone: CfZone | null;
  try {
    zone = await findZoneForDomain(plaintextToken, domain, fetchImpl);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      reason: 'cf_failed',
      hint: `Could not look up the zone in Cloudflare. (${detail.slice(0, 200)})`,
    };
  }
  if (!zone) {
    return {
      ok: false,
      reason: 'zone_not_found',
      hint: `No zone found for "${domain}" in this Cloudflare account. Add the domain to Cloudflare first, then try again.`,
    };
  }

  // Step 3: get or create the Resend domain.
  const db = getDb(env.DB);
  const orgRows = await db
    .select({ resendDomainId: schema.organizations.resendDomainId })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, orgId))
    .limit(1);
  const org = orgRows[0];
  if (!org) {
    return { ok: false, reason: 'cf_failed', hint: 'Org not found.' };
  }

  let resendDomain: ResendDomain;
  try {
    if (org.resendDomainId) {
      // Reuse. If the operator had Path 1 set up, we just add the
      // records to CF for the existing domain.
      resendDomain = await getResendDomain(env, org.resendDomainId);
    } else {
      resendDomain = await addResendDomain(env, domain);
      await db
        .update(schema.organizations)
        .set({ resendDomainId: resendDomain.id, updatedAt: new Date() })
        .where(eq(schema.organizations.id, orgId));
    }
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      reason: 'resend_failed',
      hint: `Could not register the domain with Resend. (${detail.slice(0, 200)})`,
    };
  }

  // Step 4: add each Resend record to CF. Idempotent: skip records
  // that already exist with the same name + content.
  let recordsAdded = 0;
  let recordsSkipped = 0;
  for (const rec of resendDomain.records) {
    try {
      const mapped = mapResendRecordToCf(rec);
      const existing = await listDnsRecords(
        plaintextToken,
        zone.id,
        { name: rec.name, type: mapped.type },
        fetchImpl,
      );
      const alreadyThere = existing.find((r) => r.content === mapped.content);
      if (alreadyThere) {
        recordsSkipped++;
        continue;
      }
      await addDnsRecord(plaintextToken, zone.id, mapped, fetchImpl);
      recordsAdded++;
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        reason: 'cf_failed',
        hint: `Added ${recordsAdded} record(s) then failed on "${rec.name}" (${rec.type}). ${detail.slice(0, 200)}. Click "Resync" to retry.`,
      };
    }
  }

  // Step 5: encrypt + persist.
  let encrypted: string;
  try {
    encrypted = await encrypt(env, plaintextToken);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      reason: 'crypto_failed',
      hint: `Failed to encrypt the token. Check TIDY_TENANT_SECRET_ENCRYPTION_KEY. (${detail.slice(0, 200)})`,
    };
  }

  await db
    .update(schema.organizations)
    .set({
      cfApiTokenEncrypted: encrypted,
      cfAccountId: account.id,
      cfZoneId: zone.id,
      updatedAt: new Date(),
    })
    .where(eq(schema.organizations.id, orgId));

  return {
    ok: true,
    zone: { id: zone.id, name: zone.name, status: zone.status },
    resendDomain: {
      id: resendDomain.id,
      name: resendDomain.name,
      status: resendDomain.status,
    },
    account,
    recordsAdded,
    recordsSkipped,
  };
}

/**
 * Disconnect an org from Path 3. Clears the encrypted token,
 * account id, and zone id from the org row.
 *
 * We do NOT delete the DNS records from CF — the operator might
 * want to keep them (or use them for something else). The records
 * are harmless; they just sit there. The Resend domain is also
 * kept (the operator can keep using it via Path 1's manual flow,
 * or remove it via the "Use the shared sender" button on
 * /app/org-settings).
 *
 * Idempotent: returns ok even if no Path 3 config was present.
 */
export async function disconnectCloudflare(
  env: TenantCfEnv,
  orgId: string,
): Promise<{ ok: true; cleared: boolean }> {
  const db = getDb(env.DB);
  const rows = await db
    .select({ id: schema.organizations.id, hadToken: schema.organizations.cfApiTokenEncrypted })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, orgId))
    .limit(1);
  if (rows.length === 0) return { ok: true, cleared: false };
  await db
    .update(schema.organizations)
    .set({ cfApiTokenEncrypted: null, cfAccountId: null, cfZoneId: null, updatedAt: new Date() })
    .where(eq(schema.organizations.id, orgId));
  return { ok: true, cleared: rows[0]!.hadToken != null };
}

/**
 * Re-add any Resend records that are missing from the CF zone. Use
 * case: the operator accidentally deleted a record, or edited one
 * of the values. We re-fetch the Resend records (they may have
 * changed), diff against what's in CF, and add the missing ones.
 *
 * Same idempotent skip-if-already-there logic as `connectCloudflare`.
 * We do NOT remove or update records the operator may have edited
 * (we don't know which edits were intentional).
 */
export async function resyncCloudflareRecords(
  env: TenantCfEnv,
  orgId: string,
): Promise<
  | { ok: true; recordsAdded: number; recordsSkipped: number; zone: { id: string; name: string } }
  | { ok: false; reason: 'not_connected' | 'no_resend_domain' | 'cf_failed' | 'crypto_failed'; hint: string }
> {
  const db = getDb(env.DB);
  const rows = await db
    .select({
      token: schema.organizations.cfApiTokenEncrypted,
      zoneId: schema.organizations.cfZoneId,
      resendDomainId: schema.organizations.resendDomainId,
    })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, orgId))
    .limit(1);
  const org = rows[0];
  if (!org || !org.token || !org.zoneId) {
    return {
      ok: false,
      reason: 'not_connected',
      hint: 'This org is not connected to Path 3. Connect first.',
    };
  }
  if (!org.resendDomainId) {
    return {
      ok: false,
      reason: 'no_resend_domain',
      hint: 'No Resend domain registered for this org. Reconnect to set one up.',
    };
  }

  let plaintext: string;
  try {
    plaintext = await decrypt(env, org.token);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      reason: 'crypto_failed',
      hint: `Could not decrypt the stored CF token. (${detail.slice(0, 200)})`,
    };
  }

  let resendDomain: ResendDomain;
  try {
    resendDomain = await getResendDomain(env, org.resendDomainId);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      reason: 'cf_failed',
      hint: `Could not fetch the Resend domain. (${detail.slice(0, 200)})`,
    };
  }

  let added = 0;
  let skipped = 0;
  for (const rec of resendDomain.records) {
    try {
      const mapped = mapResendRecordToCf(rec);
      const existing = await listDnsRecords(plaintext, org.zoneId, { name: rec.name, type: mapped.type });
      const alreadyThere = existing.find((r) => r.content === mapped.content);
      if (alreadyThere) {
        skipped++;
        continue;
      }
      await addDnsRecord(plaintext, org.zoneId, mapped);
      added++;
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        reason: 'cf_failed',
        hint: `Added ${added} record(s) then failed on "${rec.name}". ${detail.slice(0, 200)}.`,
      };
    }
  }

  // Look up the zone name for the response (we only stored the id).
  let zoneName = '';
  try {
    const zones = await listDnsRecords(plaintext, org.zoneId);
    // The zone name isn't on a DNS record — fall back to "connected".
    // We could call GET /zones/:id, but it's an extra call. The UI
    // can show the zone id if it wants. For now, leave empty.
    void zones;
    zoneName = '';
  } catch {
    // Ignore — we still successfully resynced.
  }

  return {
    ok: true,
    recordsAdded: added,
    recordsSkipped: skipped,
    zone: { id: org.zoneId, name: zoneName },
  };
}

/**
 * Read the current Path 3 status for an org. Returns the same
 * shape the UI needs, plus the Resend domain's verification status
 * (re-fetched live so the page can auto-poll).
 *
 * Returns `connected: false` when no CF token is stored.
 */
export type Path3Status = {
  connected: boolean;
  zoneId: string | null;
  accountId: string | null;
  /** True if the CF zone lookup confirmed the zone exists. False
   *  when we couldn't verify (token decryption failed, zone deleted
   *  from CF, etc.). */
  zoneActive: boolean | null;
  resendStatus: string | null;
  resendDomainName: string | null;
};

export async function getPath3Status(
  env: TenantCfEnv,
  orgId: string,
): Promise<Path3Status> {
  const db = getDb(env.DB);
  const rows = await db
    .select({
      token: schema.organizations.cfApiTokenEncrypted,
      accountId: schema.organizations.cfAccountId,
      zoneId: schema.organizations.cfZoneId,
      resendDomainId: schema.organizations.resendDomainId,
    })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, orgId))
    .limit(1);
  const org = rows[0];
  if (!org || !org.token) {
    return {
      connected: false,
      zoneId: null,
      accountId: null,
      zoneActive: null,
      resendStatus: null,
      resendDomainName: null,
    };
  }

  // Best-effort re-fetch Resend status. We don't decrypt the CF token
  // here (expensive + not needed for the status badge).
  let resendStatus: string | null = null;
  let resendDomainName: string | null = null;
  if (org.resendDomainId) {
    try {
      const d = await getResendDomain(env, org.resendDomainId);
      resendStatus = d.status;
      resendDomainName = d.name;
    } catch {
      resendStatus = 'unknown';
    }
  }

  return {
    connected: true,
    zoneId: org.zoneId,
    accountId: org.accountId,
    zoneActive: null, // We don't make a CF API call here — too noisy
                      // for a status endpoint that the page hits every
                      // 30s. The UI shows the zone id from the
                      // `zoneId` field.
    resendStatus,
    resendDomainName,
  };
}
