/**
 * /api/team/settings — PATCH endpoint for the Team Settings page
 * (M3.5 §5.3, Task #9.5, shipped 2026-08-20).
 *
 * The Team Settings page is the per-org admin surface for every
 * strict-policy toggle. The page is tier-gated to Business+; on
 * lower tiers, the upgrade-stub is rendered instead. PATCH is the
 * same: tier-gated to Business+ AND capability-gated to
 * `team.settings.update` (owner + admin only — see
 * `app/src/lib/permissions.ts`). The page UI shows the toggles
 * greyed-out for non-Business; the route is the secure surface
 * that backs the visual gate.
 *
 * The endpoint is the canonical write path for
 * `organizations.features` (the JSON column added in migration
 * 0070 + widened in 0075). It does NOT expose `mfa_exempt`
 * (that flag is set via direct SQL per the agent-memory lock
 * from the 0070 era — it's a test-account escape hatch, not a
 * operator-facing toggle).
 *
 * What it accepts (per `OrgFeatures` in `app/src/lib/org-features.ts`):
 *   - photos_required: boolean
 *   - photos_required_kinds: 'before' | 'after' | 'both'
 *   - gps_required: boolean
 *   - clock_in_lead_only: boolean
 *
 * Unknown keys are stripped by `validateOrgFeatures()`. The
 * validator throws on a known key with a wrong type — the route
 * catches that and returns 400.
 *
 * Side effects on success:
 *   1. UPDATE organizations.features with the merged JSON.
 *   2. INSERT into audit_log (action='team_settings_updated')
 *      with the full before/after for traceability.
 *   3. publishRealtimeEvent('org_features_updated', { orgId })
 *      so other open tabs refresh.
 *
 * See also:
 *   - docs/M3.5-FIELD-OPS.md §5.3 (the canonical spec)
 *   - docs/TIER-AUDIT.md §2.4 (the greyed-out UX pattern)
 *   - app/src/lib/org-features.ts (validator + getter)
 *   - app/src/routes/app-team-settings.ts (the GET page)
 */
import { Hono } from 'hono';
import { eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { requireAuth, requireTier, type AppContext } from '../lib/auth-middleware';
import { requireCapability } from '../lib/permissions';
import {
  getOrgFeatures,
  validateOrgFeatures,
  type OrgFeatures,
} from '../lib/org-features';
import { generateId } from '../lib/auth-middleware';
import { publishRealtimeEvent } from '../lib/realtime';

const apiTeamSettings = new Hono<{
  Bindings: AppContext['Bindings'];
  Variables: { user: AppContext['Variables']['user']; org: AppContext['Variables']['org'] };
}>();

/**
 * Tier gate: Business+ per TIER-AUDIT.md Row 21 + M3.5-FIELD-OPS.md
 * §5.3. Solo/Pro/Free users get 402. The route-level gate pairs with
 * the page-level greyed-out UI so lower tiers see what they're
 * missing + can't bypass the visual gate.
 */
apiTeamSettings.use('*', requireAuth, requireTier('business'));

/**
 * PATCH /api/team/settings — update the org's strict-policy toggles.
 * Body: any subset of OrgFeatures. Unknown keys stripped; bad-value
 * known keys return 400.
 *
 * 200 with the merged features on success.
 * 400 on bad body shape (validator throws).
 * 401 if not signed in.
 * 402 if tier is below business.
 * 403 if the user lacks team.settings.update (owner/admin only).
 */
apiTeamSettings.patch('/', requireCapability('team.settings.update'), async (c) => {
  const org = c.get('org');
  const user = c.get('user');
  if (!org || !user) return c.json({ error: 'unauthorized' }, 401);

  // 1. Parse the body. Empty body = no-op (returns current features).
  let rawBody: unknown = {};
  try {
    const text = await c.req.text();
    if (text.length > 0) rawBody = JSON.parse(text);
  } catch (err) {
    return c.json(
      { error: 'invalid_json', message: err instanceof Error ? err.message : String(err) },
      400
    );
  }
  if (rawBody === null || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    return c.json({ error: 'invalid_body', message: 'Body must be a JSON object' }, 400);
  }

  // 2. Validate. validateOrgFeatures strips unknown keys + throws on
  //    bad-value known keys. We catch and return 400 — the validator
  //    is the schema for the JSON column, so a throw here means the
  //    client sent a value we can't store.
  let patch: OrgFeatures;
  try {
    patch = validateOrgFeatures(rawBody);
  } catch (err) {
    return c.json(
      {
        error: 'invalid_features',
        message: err instanceof Error ? err.message : String(err),
      },
      400
    );
  }

  // 3. Merge into the current features. If the patch is empty (no
  //    known keys sent), this is a read-through — we re-read the
  //    current value and return it without writing.
  const db = getDb(c.env.DB);
  const currentFeatures = await getOrgFeatures(db, org.id);
  const merged: OrgFeatures = { ...currentFeatures, ...patch };

  // If nothing actually changed (empty patch), skip the write +
  // audit + realtime. Still return 200 with the current features so
  // the page can re-sync after a no-op submit.
  const patchKeys = Object.keys(patch);
  if (patchKeys.length === 0) {
    return c.json({ ok: true, features: merged, changed: false });
  }

  // 4. Write. JSON.stringify preserves the boolean values as actual
  //    booleans (D1 stores them as 0/1 integers but the JSON parser
  //    round-trips them losslessly for non-strict readers). The next
  //    read through getOrgFeatures() coerces back to JS booleans via
  //    safeParseOrgFeatures — so the round-trip is safe either way.
  const now = Date.now();
  const beforeJson = JSON.stringify(currentFeatures);
  await db
    .update(schema.organizations)
    .set({
      features: merged,
      updatedAt: new Date(now),
    })
    .where(eq(schema.organizations.id, org.id));

  // 5. Audit log row. Captures the full before + after so the
  //    activity feed has the trace + future "undo" flows can read it.
  await db.insert(schema.auditLog).values({
    id: generateId(),
    orgId: org.id,
    actorId: user.id,
    action: 'team_settings_updated',
    targetType: 'organization',
    targetId: org.id,
    metadata: {
      keys: patchKeys,
      before: currentFeatures,
      after: merged,
    },
    createdAt: new Date(now),
  });

  // 6. Realtime. Other open tabs on /app/team/settings (and any
  //    popup that depends on orgFeatures — e.g. the entry popup's
  //    photos_required badge) refresh on this event.
  await publishRealtimeEvent(c.env, org.id, {
    type: 'org_features_updated',
    payload: {
      orgId: org.id,
      keys: patchKeys,
    },
  });

  return c.json({ ok: true, features: merged, changed: true, beforeJson });
});

export default apiTeamSettings;