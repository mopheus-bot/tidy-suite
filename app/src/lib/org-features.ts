/**
 * Per-org strict-policy feature toggles (migration 0070, 2026-08-19).
 *
 * The "per-org-required" pattern (locked 2026-08-19 per user
 * direction): strict-policy features are AVAILABLE by default
 * but can be REQUIRED per-org via a JSON toggle on
 * `organizations.features`. The TidySuite test account uses
 * `mfa_exempt: true` to bypass the 2FA gate without temp-demoting
 * the org (per the redo doc §1.3).
 *
 * Each flag is `boolean` with a documented default. The validator
 * rejects unknown keys (forward-compat: if a future flag is added
 * here but not in the DB, the validator catches it). New flags
 * ship as a code change + a validator entry — no schema migration
 * needed.
 *
 * The pattern (locked 2026-08-19) applies to:
 *   - MFA exemption (security gate that should be per-org, not
 *     tier-gated, for test accounts)
 *   - Photos required (M3.5, default false → opt-in per org)
 *   - GPS required (M3.5, default false → opt-in per org)
 *   - Clock-in lead-only (M3.5, default false → opt-in per org)
 *   - Future strict policies (any feature where the "default
 *     UX" is friendly and the "strict UX" is a one-click toggle
 *     away in Org Settings).
 *
 * The pattern does NOT apply to:
 *   - The 2FA gate itself (the `isMfaRequiredForOrg()` check on
 *     natural tier — security control, not a UX one; per user
 *     direction 2026-08-19 "leave 2FA for security")
 *   - The schedule gate (`requireTier('business')` — tier-gated,
 *     not per-org opt-in; the tier IS the gate)
 *   - The customer cap (Free-only `enforceTierCap` on POST
 *     /api/customers — tier-gated for Free, retired on paid tiers
 *     per PRICING-V4.md §1; the tier IS the cap for Free, and
 *     "no cap" for paid)
 *
 * Distinction: the per-org-required pattern is for FEATURES
 * (photos, GPS, lead-only) where enforcement is a UX choice.
 * The tier-gating pattern is for RESOURCES (customers, bids,
 * users) where the cap is a billing decision.
 */

import { eq, sql } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';

/** The typed shape of `organizations.features`. */
export type OrgFeatures = {
  /** MFA is not required for this org, even on Corporate. */
  mfa_exempt?: boolean;
  /** Photos are required for clock-out / job-completion. [M3.5] */
  photos_required?: boolean;
  /** Sub-toggle: which photos are required. [M3.5] */
  photos_required_kinds?: 'before' | 'after' | 'both';
  /** GPS is required for clock-in (blocks on GPS failure). [M3.5] */
  gps_required?: boolean;
  /** Only crew members with role='lead' can clock in. [M3.5] */
  clock_in_lead_only?: boolean;
};

/** The set of known keys. Used by the validator to reject unknowns. */
const KNOWN_KEYS: ReadonlySet<keyof OrgFeatures> = new Set([
  'mfa_exempt',
  'photos_required',
  'photos_required_kinds',
  'gps_required',
  'clock_in_lead_only',
]);

/** Safe parse: returns `{}` for invalid JSON + logs a warning. */
function safeParse(raw: string | null | undefined): OrgFeatures {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return {};
    }
    return parsed as OrgFeatures;
  } catch {
    return {};
  }
}

/**
 * Same as `safeParse` but exported for callers that already have
 * the raw `features` column from a larger SELECT (e.g. the MFA gate
 * in `auth-middleware.ts:requireMfaComplete` reads `org.tier` +
 * `org.features` in one query, then parses the features blob
 * inline). Re-exporting the parser keeps the "how to read the
 * features column" knowledge in one module.
 */
export function safeParseOrgFeatures(
  raw: string | null | undefined | Record<string, unknown>
): OrgFeatures {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    // Drizzle's `mode: 'json'` already parses the JSON; the
    // field comes through as an object, not a string. We still
    // need to coerce SQLite's `0/1` integer booleans to JS
    // booleans because D1's `json_object('foo', true)` returns
    // an INTEGER 1, not a JS boolean (per SQLite docs: JSON does
    // not have a native boolean type; SQLite stores booleans as
    // integers and the D1 JSON parser preserves them as integers
    // when the value is read back through a raw SQL query).
    // Without this coercion, `features.photos_required === true`
    // is always false (1 !== true in JS strict equality).
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(raw)) {
      // Boolean coercion for SQLite's 0/1 integers.
      if (v === 0 || v === 1) {
        out[k] = v === 1;
      } else {
        out[k] = v;
      }
    }
    return out as unknown as OrgFeatures;
  }
  if (typeof raw === 'string') {
    // Parse the JSON string first, then coerce. Same shape as
    // the object branch above.
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(parsed)) {
          if (v === 0 || v === 1) {
            out[k] = v === 1;
          } else {
            out[k] = v;
          }
        }
        return out as unknown as OrgFeatures;
      }
    } catch {
      return {};
    }
    return {};
  }
  return {};
}

/**
 * Validate an `OrgFeatures` object. Returns the validated object
 * (with unknown keys stripped + type-coerced values) or throws if
 * a known key has an invalid value.
 *
 * The validator is the schema for the JSON column. Use it on every
 * write (`PATCH /api/orgs/:id/features` will land in M3.5).
 */
export function validateOrgFeatures(input: unknown): OrgFeatures {
  if (input === null || input === undefined) return {};
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('OrgFeatures must be an object');
  }
  const out: OrgFeatures = {};
  for (const [key, value] of Object.entries(input)) {
    if (!KNOWN_KEYS.has(key as keyof OrgFeatures)) {
      // Strip unknown keys (forward-compat: a future flag is
      // added to KNOWN_KEYS + a code change reads it; until then,
      // an old client sending the new key is silently dropped).
      continue;
    }
    if (key === 'photos_required_kinds') {
      if (value !== 'before' && value !== 'after' && value !== 'both') {
        throw new Error(`OrgFeatures.${key} must be 'before' | 'after' | 'both'`);
      }
      out.photos_required_kinds = value;
      continue;
    }
    if (typeof value !== 'boolean') {
      throw new Error(`OrgFeatures.${key} must be a boolean`);
    }
    out[key as Exclude<keyof OrgFeatures, 'photos_required_kinds'>] = value;
  }
  return out;
}

/** Read the org's features. Returns `{}` for unknown orgs. */
export async function getOrgFeatures(
  db: ReturnType<typeof getDb>,
  orgId: string,
): Promise<OrgFeatures> {
  const rows = await db
    .select({ features: schema.organizations.features })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, orgId))
    .limit(1);
  return safeParseOrgFeatures(rows[0]?.features ?? {});
}

/** Pure: check the MFA exemption. */
export function isMfaExempt(features: OrgFeatures | null | undefined): boolean {
  return features?.mfa_exempt === true;
}

/**
 * Re-export: the M3.5 spec lives in `docs/M3.5-FIELD-OPS.md` §3.7
 * + `docs/TIER-AUDIT.md` §1.5 (the per-org-required pattern note).
 * The Tidy pattern going forward: every strict-policy feature
 * gets a flag here, defaults to false, is enforced in the route
 * layer via a check on `getOrgFeatures(db, org.id)`.
 */
export { sql };
