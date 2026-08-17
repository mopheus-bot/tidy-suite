/**
 * /api/bids/draft-from-preview — Auto-save endpoint for the Bid
 * Generator workspace (PR 1d, 2026-08-12).
 *
 * The workspace renders a live PDF preview BEFORE the operator has
 * explicitly saved the bid. If the operator's browser tab crashes,
 * the network drops, or they navigate away mid-edit, all the typed
 * data is lost. Auto-save fixes this:
 *
 *   1. On the FIRST successful PDF render (form has the minimum
 *      required fields: a profile + at least 1 area), the frontend
 *      POSTs the current form state to this endpoint. We create a
 *      draft bid in the DB and return its id.
 *   2. On every subsequent form change, the frontend PATCHes the
 *      existing draft (using the existing PATCH /api/bids/:id
 *      endpoint) instead of POSTing a new bid.
 *   3. When the operator clicks "Save as draft" explicitly, the form
 *      submits to /app/pipeline/bids/new?from=<draftId> — the
 *      existing handler treats this as "load this draft's data into
 *      the form and re-save" (the same flow used for the legacy
 *      /app/pipeline/bids/new?from=<id> edit page). The user lands
 *      on the bid detail page of the (now-explicit) draft.
 *
 * Why a separate endpoint (vs reusing POST /api/bids):
 *   - The existing POST /api/bids requires title + at least 1 area.
 *     Auto-save should be more forgiving — the first save can be
 *     triggered before the operator has filled every field.
 *   - The response shape is different: just `{ bidId }`, not a full
 *     bid + calculation breakdown.
 *
 * Body shape (same as the existing POST /api/bids / PATCH /api/bids/:id):
 *   {
 *     title?: string,
 *     coverSubtitle?: string | null,
 *     visitsPerMonth?: number,         // default 1
 *     priceProfileId: string,          // required — the active price profile
 *                                    // (also accepts `profileId` for the
 *                                    // PDF preview endpoint's field name)
 *     customerId?: string,             // optional
 *     buildingId?: string,             // optional
 *     areas?: Array<{ name, sqft, task }>,   // default []
 *   }
 *
 * Response:
 *   201 { bidId: string }    — created the draft
 *   200 { bidId: string }    — the form state hasn't changed since last save
 *
 * Auth: requireAuth.
 *
 * Mount point: registered in src/index.ts at
 *   app.route('/api/bids/draft-from-preview', bidDraftFromPreview)
 * which MUST be registered BEFORE `app.route('/api/bids', bids)`
 * (the latter contains `/:id/pdf` which would otherwise match).
 */
import { Hono } from 'hono';
import { and, eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { requireAuth, type AppContext } from '../lib/auth-middleware';
import { calculateBid, type AreaInput } from '../lib/bidding/calculator';
import { computeBidTotals } from '../lib/bid-tax';

const bidDraftFromPreview = new Hono<AppContext>();

bidDraftFromPreview.use('*', requireAuth);

bidDraftFromPreview.post('/', async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);

  // ----- 1. Parse + validate the request body -----
  let body: Record<string, unknown> = {};
  try {
    body = (await c.req.json()) as Record<string, unknown>;
  } catch {
    return c.json({ error: 'invalid_json' }, 400);
  }

  const title = typeof body.title === 'string' ? body.title.trim() : '';
  const coverSubtitle = typeof body.coverSubtitle === 'string' && body.coverSubtitle.trim() ? body.coverSubtitle.trim() : null;
  const visitsPerMonth = Math.max(1, Math.min(366, parseInt(String(body.visitsPerMonth ?? '1'), 10) || 1));
  // PR 1d field name consistency: the existing POST /api/bids and
  // PATCH /api/bids/:id use `priceProfileId`. The PDF preview
  // endpoint uses `profileId`. The workspace JS sends both shapes
  // (preview → profileId, draft/PATCH → priceProfileId). We accept
  // either here so the JS can use one consistent field name, and
  // we prefer the long form to match the rest of the API.
  const profileId =
    typeof body.priceProfileId === 'string' && body.priceProfileId
      ? body.priceProfileId
      : typeof body.profileId === 'string'
        ? body.profileId
        : '';
  const customerId = typeof body.customerId === 'string' && body.customerId ? body.customerId : null;
  const buildingId = typeof body.buildingId === 'string' && body.buildingId ? body.buildingId : null;
  const rawAreas = Array.isArray(body.areas) ? body.areas : [];

  if (!profileId) {
    return c.json({ error: 'missing_profile', message: 'Pick a price profile first.' }, 400);
  }

  const db = getDb(c.env.DB);

  // ----- 2. Verify the profile belongs to the org -----
  const profileRows = await db
    .select()
    .from(schema.priceProfiles)
    .where(and(eq(schema.priceProfiles.id, profileId), eq(schema.priceProfiles.orgId, org.id)))
    .limit(1);
  if (profileRows.length === 0) {
    return c.json({ error: 'profile_not_found' }, 404);
  }
  const p = profileRows[0]!;

  // ----- 3. Verify the customer + building belong to the org (if provided) -----
  if (customerId) {
    const c2 = await db
      .select({ id: schema.customers.id })
      .from(schema.customers)
      .where(and(eq(schema.customers.id, customerId), eq(schema.customers.orgId, org.id)))
      .limit(1);
    if (c2.length === 0) return c.json({ error: 'customer_not_found' }, 404);
  }
  if (buildingId) {
    const b2 = await db
      .select({ id: schema.buildings.id })
      .from(schema.buildings)
      .where(and(eq(schema.buildings.id, buildingId), eq(schema.buildings.orgId, org.id)))
      .limit(1);
    if (b2.length === 0) return c.json({ error: 'building_not_found' }, 404);
  }

  // ----- 4. Sanitize areas -----
  const areas: AreaInput[] = rawAreas
    .filter((a): a is Record<string, unknown> => typeof a === 'object' && a !== null)
    .map((a) => ({
      name: typeof a.name === 'string' ? a.name.trim() : '',
      sqft: Math.max(0, parseInt(String(a.sqft ?? '0'), 10) || 0),
      task: typeof a.task === 'string' && a.task ? a.task : 'general',
    }))
    .filter((a) => a.name.length > 0);

  // ----- 5. Run the calculator (so the saved bid has a working total) -----
  const calc = calculateBid({
    profile: {
      wagePerHourCents: p.wagePerHourCents,
      overheadPct: p.overheadPct,
      profitPct: p.profitPct,
      productivity: p.productivity,
      consumablesPerSqftCents: p.consumablesPerSqftCents,
    },
    areas,
    visitsPerMonth,
  });

  // ----- 6. Insert the bid row -----
  // For auto-save drafts, use "Untitled draft" if no title is given. The
  // operator can edit it later. The existing detail page shows the title
  // prominently; an empty title would render an empty <h1>.
  const bidId = generateId();
  const now = new Date();
  // H7d.10 (2026-08-16) — stamp the org's default tax rate at create.
  const orgTaxRows = await db
    .select({ defaultTaxRateBps: schema.organizations.defaultTaxRateBps })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, org.id))
    .limit(1);
  const initialTaxRateBps = orgTaxRows[0]?.defaultTaxRateBps ?? 0;
  const totals = computeBidTotals(calc.subtotals.perVisitCents, initialTaxRateBps);
  await db.insert(schema.bids).values({
    id: bidId,
    orgId: org.id,
    customerId: customerId,
    prospectId: null,
    buildingId: buildingId,
    priceProfileId: p.id,
    title: title || 'Untitled draft',
    coverSubtitle: coverSubtitle,
    visitsPerMonth,
    status: 'draft',
    totalCents: totals.totalCents,
    subtotalCents: totals.subtotalCents,
    taxCents: totals.taxCents,
    taxRateBps: totals.taxCents > 0 ? initialTaxRateBps : 0,
    followUpCount: 0,
    createdAt: now,
    updatedAt: now,
  });

  // ----- 7. Insert line items (if any) -----
  if (calc.lineItems.length > 0) {
    const lineItemValues = calc.lineItems.map((li) => ({
      id: generateId(),
      bidId,
      areaId: null,
      description: li.description,
      task: li.task,
      sqft: li.sqft,
      hoursX100: li.hoursX100,
      rateCentsPerHour: li.rateCentsPerHour,
      totalCents: li.totalCents,
      sortOrder: li.sortOrder,
    }));
    await db.insert(schema.bidLineItems).values(lineItemValues);
  }

  return c.json({ bidId }, 201);
});

function generateId(): string {
  // Same shape as the rest of the codebase. 16 random bytes → hex.
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export default bidDraftFromPreview;
