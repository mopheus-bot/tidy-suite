/**
 * /api/bids — Bid CRUD + the calculate preview.
 *
 * The bidding engine v1 (week 4) exposes two surfaces:
 *
 *   POST /api/bids/calculate   — pure preview. Takes a price profile + areas,
 *                                 returns the calculation. NO DB WRITE.
 *                                 Use this for the live preview in the bid
 *                                 builder UI.
 *
 *   POST /api/bids              — calculate + save as a draft. Same inputs,
 *                                 plus title + optional customerId/prospectId
 *                                 + optional buildingId. Creates the bid
 *                                 row and one bid_line_items row per area,
 *                                 with hoursX100 + totalCents cached.
 *
 *   GET  /api/bids              — list bids for the active org (latest first).
 *   GET  /api/bids/:id          — get a bid with its line items.
 *   DELETE /api/bids/:id        — delete a draft (won/lost are archived in v2).
 *
 * Week 5 will add: PATCH /api/bids/:id (edit title/building/profile/areas),
 * duplicate-bid, and template application.
 */
import { Hono } from 'hono';
import { and, desc, eq, sql } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { generateId, parseJson, requireAuth, requireTier, type AppContext } from '../lib/auth-middleware';
import { recordEvent } from '../lib/usage-events';
import { enforceTierCap, getOrgEffectiveTier } from '../lib/tier-limits';
import { safeJsonParse } from '../lib/safe-json';
import { calculateBid, type CalculationResult, type AreaInput, type PriceProfileInput } from '../lib/bidding/calculator';
import { convertProspectToCustomer } from '../lib/prospect-conversion';
import { trySendEmail } from '../lib/email';
import { bidSent } from '../lib/email-templates';
import { compose, outboundNextPage } from '../lib/outbound-actions';
// v2 M2+ H8.3.x polish (2026-08-17) — import the post-send
// hook module for its registration side effect. The hook
// fires when the operator clicks "Send" on the preview page.
// It flips the bid status to 'sent' + writes the bid_sent
// usage event AFTER the email is sent (replacing the H8.3
// v1 inline status flip that fired before the 302).
import './../lib/outbound-hooks-bid-send';
import { resolveOrgFrom } from '../lib/mail-slug';
import { queryByOrg, updateByOrg } from '../lib/db-safety';
import { computeBidTotals, lookupInitialTaxRateBps } from '../lib/bid-tax';
import { publishRealtimeEvent } from '../lib/realtime';

const bids = new Hono<AppContext>();

bids.use('*', requireAuth);

// =============================================================================
// Helpers
// =============================================================================

/**
 * Resolve a price profile from the org's profiles, falling back to the default
 * if no id is provided. Throws an error if none exists.
 */
async function resolveProfile(
  c: { env: AppContext['Bindings']; get: AppContext['Variables'] extends never ? never : (k: 'org') => { id: string } },
  profileId: string | undefined
): Promise<PriceProfileInput & { id: string; name: string; isDefault: boolean }> {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  let rows: Array<typeof schema.priceProfiles.$inferSelect>;
  if (profileId) {
    rows = await db
      .select()
      .from(schema.priceProfiles)
      .where(
        and(
          eq(schema.priceProfiles.id, profileId),
          eq(schema.priceProfiles.orgId, org.id)
        )
      )
      .limit(1);
  } else {
    // Default
    rows = await db
      .select()
      .from(schema.priceProfiles)
      .where(
        and(
          eq(schema.priceProfiles.orgId, org.id),
          eq(schema.priceProfiles.isDefault, true)
        )
      )
      .limit(1);
    if (rows.length === 0) {
      // Any profile at all?
      rows = await db
        .select()
        .from(schema.priceProfiles)
        .where(eq(schema.priceProfiles.orgId, org.id))
        .limit(1);
    }
  }

  if (rows.length === 0) {
    throw Object.assign(new Error('No price profile found. Create one first.'), { code: 'no_profile' });
  }
  const p = rows[0]!;
  return {
    id: p.id,
    name: p.name,
    isDefault: p.isDefault,
    wagePerHourCents: p.wagePerHourCents,
    overheadPct: p.overheadPct,
    profitPct: p.profitPct,
    productivity: p.productivity,
    consumablesPerSqftCents: p.consumablesPerSqftCents,
  };
}

/**
 * Resolve areas from either (a) a buildingId (loads building.areas) or
 * (b) inline area objects in the request.
 */
async function resolveAreas(
  c: { env: AppContext['Bindings']; get: AppContext['Variables'] extends never ? never : (k: 'org') => { id: string } },
  input: { buildingId?: string; areas?: AreaInput[] }
): Promise<{ areas: Array<AreaInput & { areaId?: string }> }> {
  if (input.buildingId) {
    const db = getDb(c.env.DB);
    const org = c.get('org');
    const buildingRows = await db
      .select()
      .from(schema.buildings)
      .where(
        and(
          eq(schema.buildings.id, input.buildingId),
          eq(schema.buildings.orgId, org.id)
        )
      )
      .limit(1);
    if (buildingRows.length === 0) {
      throw Object.assign(new Error('Building not found'), { code: 'building_not_found' });
    }
    const areaRows = await db
      .select()
      .from(schema.areas)
      .where(eq(schema.areas.buildingId, input.buildingId));
    return {
      areas: areaRows.map((a) => ({
        name: a.name,
        sqft: a.sqft ?? 0,
        task: a.task ?? undefined,
        areaId: a.id,
      })),
    };
  }
  if (input.areas && input.areas.length > 0) {
    return { areas: input.areas };
  }
  throw Object.assign(new Error('Either buildingId or areas[] is required'), { code: 'no_areas' });
}

// =============================================================================
// Validate calculate payload
// =============================================================================

type CalculateBody = {
  profileId?: string;
  /** When set, return calculations for each profile side-by-side. */
  profileIds?: string[];
  buildingId?: string;
  areas?: AreaInput[];
  visitsPerMonth?: number;
  defaultTask?: string;
  minHoursPerVisit?: number;
};

// Body for POST /api/bids/draft-with-llm — the natural-language
// "Draft with AI" endpoint. Free-form description + the minimum
// bid context to constrain the LLM's task vocabulary.
type DraftWithLlmBody = {
  /** Free-form building description. 1-4000 chars. */
  description: string;
  /** Price profile to constrain the LLM's task vocabulary. */
  profileId?: string;
  /** Optional building context — used to seed sqft defaults. */
  buildingId?: string;
  /** Optional: existing area rows the LLM should not duplicate. */
  existingAreas?: Array<{ name: string; sqft: number; task: string }>;
  /** Optional: fallback task when the LLM picks something not in the profile. */
  defaultTask?: string;
  /**
   * Split-behavior control. Default 1 (first call). The frontend
   * sends 2 on the second call after a `isPartial: true` response,
   * passing the first batch in `existingAreas`. The LLM produces
   * only the remaining areas. See src/lib/llm.ts for the prompt
   * contract.
   */
  part?: 1 | 2;
};

function validateDraftWithLlmBody(raw: unknown): DraftWithLlmBody | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Body must be a JSON object' };
  const r = raw as Record<string, unknown>;
  if (typeof r.description !== 'string' || r.description.trim().length === 0) {
    return { error: 'description is required' };
  }
  if (r.description.length > 4000) {
    return { error: 'description must be ≤ 4000 chars' };
  }
  if (r.profileId !== undefined && typeof r.profileId !== 'string') {
    return { error: 'profileId must be a string' };
  }
  if (r.buildingId !== undefined && typeof r.buildingId !== 'string') {
    return { error: 'buildingId must be a string' };
  }
  if (r.existingAreas !== undefined) {
    if (!Array.isArray(r.existingAreas)) return { error: 'existingAreas must be an array' };
    for (let i = 0; i < r.existingAreas.length; i++) {
      const a = r.existingAreas[i] as Record<string, unknown> | null;
      if (!a || typeof a !== 'object') return { error: `existingAreas[${i}] must be an object` };
      if (typeof a.name !== 'string') return { error: `existingAreas[${i}].name must be a string` };
      if (typeof a.sqft !== 'number' || a.sqft < 0) return { error: `existingAreas[${i}].sqft must be a non-negative number` };
      if (typeof a.task !== 'string') return { error: `existingAreas[${i}].task must be a string` };
    }
  }
  if (r.defaultTask !== undefined && typeof r.defaultTask !== 'string') {
    return { error: 'defaultTask must be a string' };
  }
  if (r.part !== undefined && r.part !== 1 && r.part !== 2) {
    return { error: 'part must be 1 or 2' };
  }
  return {
    description: r.description.trim(),
    profileId: typeof r.profileId === 'string' ? r.profileId : undefined,
    buildingId: typeof r.buildingId === 'string' ? r.buildingId : undefined,
    existingAreas: r.existingAreas as DraftWithLlmBody['existingAreas'],
    defaultTask: typeof r.defaultTask === 'string' ? r.defaultTask : undefined,
    part: r.part === 2 ? 2 : 1,
  };
}

function validateCalculateBody(raw: unknown): CalculateBody | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Body must be a JSON object' };
  const r = raw as Record<string, unknown>;
  if (r.profileId !== undefined && typeof r.profileId !== 'string') {
    return { error: 'profileId must be a string' };
  }
  if (r.profileIds !== undefined) {
    if (!Array.isArray(r.profileIds)) return { error: 'profileIds must be an array of strings' };
    for (let i = 0; i < r.profileIds.length; i++) {
      if (typeof r.profileIds[i] !== 'string') return { error: `profileIds[${i}] must be a string` };
    }
  }
  if (r.profileId && r.profileIds) {
    return { error: 'Specify profileId OR profileIds, not both.' };
  }
  if (r.buildingId !== undefined && typeof r.buildingId !== 'string') {
    return { error: 'buildingId must be a string' };
  }
  if (r.areas !== undefined && !Array.isArray(r.areas)) {
    return { error: 'areas must be an array' };
  }
  if (r.areas && Array.isArray(r.areas)) {
    for (let i = 0; i < r.areas.length; i++) {
      const a = r.areas[i] as Record<string, unknown> | null;
      if (!a || typeof a !== 'object') return { error: `areas[${i}] must be an object` };
      if (typeof a.name !== 'string' || a.name.trim().length === 0) {
        return { error: `areas[${i}].name is required` };
      }
      if (a.name.length > 200) return { error: `areas[${i}].name must be ≤ 200 chars` };
      if (a.sqft !== undefined && (typeof a.sqft !== 'number' || a.sqft < 0 || !Number.isInteger(a.sqft))) {
        return { error: `areas[${i}].sqft must be a non-negative integer` };
      }
      if (a.task !== undefined && a.task !== null && typeof a.task !== 'string') {
        return { error: `areas[${i}].task must be a string` };
      }
      if (a.includeEvenEmpty !== undefined && typeof a.includeEvenEmpty !== 'boolean') {
        return { error: `areas[${i}].includeEvenEmpty must be a boolean` };
      }
    }
  }
  if (r.visitsPerMonth !== undefined && (typeof r.visitsPerMonth !== 'number' || r.visitsPerMonth < 1)) {
    return { error: 'visitsPerMonth must be ≥ 1' };
  }
  if (r.defaultTask !== undefined && typeof r.defaultTask !== 'string') {
    return { error: 'defaultTask must be a string' };
  }
  if (r.minHoursPerVisit !== undefined && (typeof r.minHoursPerVisit !== 'number' || r.minHoursPerVisit < 0)) {
    return { error: 'minHoursPerVisit must be ≥ 0' };
  }
  if (!r.profileId && !r.buildingId && !r.areas) {
    return { error: 'Provide at least one of: profileId, buildingId, or areas[]' };
  }
  // buildingId + areas together is fine: buildingId wins (areas are loaded
  // from the building's saved areas). The form sends both because the
  // areasJson hidden field always reflects the current editor state.
  const out: CalculateBody = {};
  if (typeof r.profileId === 'string') out.profileId = r.profileId;
  if (Array.isArray(r.profileIds)) out.profileIds = r.profileIds as string[];
  if (typeof r.buildingId === 'string') out.buildingId = r.buildingId;
  if (Array.isArray(r.areas)) {
    out.areas = (r.areas as Array<Record<string, unknown>>).map((a) => {
      const obj: AreaInput = { name: (a.name as string).trim() };
      if (typeof a.sqft === 'number') obj.sqft = a.sqft;
      if (typeof a.task === 'string') obj.task = a.task;
      if (typeof a.includeEvenEmpty === 'boolean') obj.includeEvenEmpty = a.includeEvenEmpty;
      return obj;
    });
  }
  if (typeof r.visitsPerMonth === 'number') out.visitsPerMonth = r.visitsPerMonth;
  if (typeof r.defaultTask === 'string') out.defaultTask = r.defaultTask;
  if (typeof r.minHoursPerVisit === 'number') out.minHoursPerVisit = r.minHoursPerVisit;
  return out;
}

type CreateBidBody = CalculateBody & {
  title: string;
  customerId?: string;
  prospectId?: string;
  buildingId?: string;
  coverSubtitle?: string;
  /**
   * v2 M4 iOS M5.2c (2026-09-05) — the operator's scan review
   * state, JSON-encoded `ScanReviewSidecar` (iOS type in
   * `ios/TidyGo/Sources/Modules/Scanner/ScanReviewState.swift`).
   * Stored verbatim in the `scan_review_sidecar` column. M5.3
   * (per-category pricing) reads this for per-attribute rules
   * + the "you excluded X worth $Y" audit prompt. Optional
   * — manual + web-only bids leave it null. When present, it
   * must be a JSON object (not array, not primitive); the
   * top-level fields are validated below.
   */
  scanReviewSidecar?: ScanReviewSidecarBody;
};

/**
 * Minimal shape validation for the iOS sidecar. We don't
 * deep-validate every nested field (the iOS type is
 * authoritative); we just enforce the high-level shape so a
 * malformed body fails fast. The `editedDimensions` /
 * `editedSubTypes` keys are typed as `Record<string, ...>`
 * since the iOS app encodes them as JSON object maps.
 */
type ScanReviewSidecarBody = {
  scanResult: Record<string, unknown>;
  includedIds: string[];
  excludedIds: string[];
  profileId?: string | null;
  reviewedAt: number;
  editedDimensions?: Record<string, { lengthM: number; widthM: number; heightM: number }>;
  editedSubTypes?: Record<string, string>;
  lowConfidenceCount?: number;
};

function validateScanReviewSidecar(raw: unknown): ScanReviewSidecarBody | { error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: 'scanReviewSidecar must be a JSON object' };
  }
  const s = raw as Record<string, unknown>;
  if (!s.scanResult || typeof s.scanResult !== 'object') {
    return { error: 'scanReviewSidecar.scanResult must be an object' };
  }
  if (!Array.isArray(s.includedIds)) {
    return { error: 'scanReviewSidecar.includedIds must be an array' };
  }
  if (!Array.isArray(s.excludedIds)) {
    return { error: 'scanReviewSidecar.excludedIds must be an array' };
  }
  for (const id of s.includedIds) {
    if (typeof id !== 'string') return { error: 'scanReviewSidecar.includedIds entries must be strings' };
  }
  for (const id of s.excludedIds) {
    if (typeof id !== 'string') return { error: 'scanReviewSidecar.excludedIds entries must be strings' };
  }
  if (typeof s.reviewedAt !== 'number') {
    return { error: 'scanReviewSidecar.reviewedAt must be a number (unix ms)' };
  }
  if (s.profileId !== undefined && s.profileId !== null && typeof s.profileId !== 'string') {
    return { error: 'scanReviewSidecar.profileId must be a string or null' };
  }
  if (s.editedDimensions !== undefined && (typeof s.editedDimensions !== 'object' || s.editedDimensions === null || Array.isArray(s.editedDimensions))) {
    return { error: 'scanReviewSidecar.editedDimensions must be a JSON object' };
  }
  if (s.editedSubTypes !== undefined && (typeof s.editedSubTypes !== 'object' || s.editedSubTypes === null || Array.isArray(s.editedSubTypes))) {
    return { error: 'scanReviewSidecar.editedSubTypes must be a JSON object' };
  }
  if (s.lowConfidenceCount !== undefined && typeof s.lowConfidenceCount !== 'number') {
    return { error: 'scanReviewSidecar.lowConfidenceCount must be a number' };
  }
  return raw as ScanReviewSidecarBody;
}

function validateCreateBidBody(raw: unknown): CreateBidBody | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Body must be a JSON object' };
  const r = raw as Record<string, unknown>;
  if (typeof r.title !== 'string' || r.title.trim().length === 0) return { error: 'title is required' };
  if (r.title.length > 200) return { error: 'title must be ≤ 200 chars' };
  if (r.customerId !== undefined && typeof r.customerId !== 'string') return { error: 'customerId must be a string' };
  if (r.prospectId !== undefined && typeof r.prospectId !== 'string') return { error: 'prospectId must be a string' };
  if (r.customerId !== undefined && r.prospectId !== undefined) {
    return { error: 'Specify exactly one of customerId or prospectId, not both.' };
  }
  if (r.coverSubtitle !== undefined && r.coverSubtitle !== null) {
    if (typeof r.coverSubtitle !== 'string') return { error: 'coverSubtitle must be a string' };
    if (r.coverSubtitle.length > 200) return { error: 'coverSubtitle must be ≤ 200 chars' };
  }
  // v2 M4 iOS M5.2c (2026-09-05) — validate the sidecar
  // envelope. Optional; null is accepted (manual entry path).
  let scanReviewSidecar: ScanReviewSidecarBody | undefined = undefined;
  if (r.scanReviewSidecar !== undefined && r.scanReviewSidecar !== null) {
    const parsed = validateScanReviewSidecar(r.scanReviewSidecar);
    if ('error' in parsed) return parsed;
    scanReviewSidecar = parsed;
  }
  const calcResult = validateCalculateBody(r);
  if ('error' in calcResult) return calcResult;
  // Re-assemble.
  return {
    title: r.title.trim(),
    customerId: typeof r.customerId === 'string' ? r.customerId : undefined,
    prospectId: typeof r.prospectId === 'string' ? r.prospectId : undefined,
    coverSubtitle: typeof r.coverSubtitle === 'string' ? r.coverSubtitle : undefined,
    scanReviewSidecar,
    ...calcResult,
  };
}

// =============================================================================
// Serializers
// =============================================================================

function serializeBidSummary(b: typeof schema.bids.$inferSelect) {
  return {
    id: b.id,
    orgId: b.orgId,
    customerId: b.customerId,
    prospectId: b.prospectId,
    buildingId: b.buildingId,
    priceProfileId: b.priceProfileId,
    title: b.title,
    coverSubtitle: b.coverSubtitle,
    status: b.status,
    totalCents: b.totalCents,
    subtotalCents: b.subtotalCents,
    taxCents: b.taxCents,
    taxRateBps: b.taxRateBps,
    visitsPerMonth: b.visitsPerMonth,
    sentAt: b.sentAt ? (b.sentAt instanceof Date ? b.sentAt.toISOString() : b.sentAt) : null,
    viewedAt: b.viewedAt ? (b.viewedAt instanceof Date ? b.viewedAt.toISOString() : b.viewedAt) : null,
    decidedAt: b.decidedAt ? (b.decidedAt instanceof Date ? b.decidedAt.toISOString() : b.decidedAt) : null,
    followUpCount: b.followUpCount,
    pdfR2Key: b.pdfR2Key,
    // v2 M4 iOS M5.2c (2026-09-05) — the operator's scan review
    // state. Null for bids without a scan. M5.3 reads this for
    // per-attribute pricing + the audit prompt.
    scanReviewSidecar: b.scanReviewSidecar ? safeJsonParse(b.scanReviewSidecar, null) : null,
    createdAt: b.createdAt instanceof Date ? b.createdAt.toISOString() : b.createdAt,
    updatedAt: b.updatedAt instanceof Date ? b.updatedAt.toISOString() : b.updatedAt,
  };
}

function serializeBid(
  b: typeof schema.bids.$inferSelect,
  lineItems: Array<typeof schema.bidLineItems.$inferSelect>
) {
  return {
    ...serializeBidSummary(b),
    lineItems: lineItems.map((li) => ({
      id: li.id,
      areaId: li.areaId,
      description: li.description,
      task: li.task,
      sqft: li.sqft,
      hoursX100: li.hoursX100,
      rateCentsPerHour: li.rateCentsPerHour,
      totalCents: li.totalCents,
      sortOrder: li.sortOrder,
    })),
  };
}

function calcToJson(calc: CalculationResult) {
  return {
    lineItems: calc.lineItems.map((li) => ({
      description: li.description,
      task: li.task,
      sqft: li.sqft,
      hoursX100: li.hoursX100,
      rateCentsPerHour: li.rateCentsPerHour,
      totalCents: li.totalCents,
      sortOrder: li.sortOrder,
    })),
    subtotals: calc.subtotals,
    perArea: calc.perArea,
    warnings: calc.warnings,
    visitsPerMonth: calc.visitsPerMonth,
    totalHoursPerVisit: calc.totalHoursPerVisit,
  };
}

// =============================================================================
// Routes
// =============================================================================

// POST /api/bids/calculate — pure preview, no DB write.
// Supports side-by-side comparison via profileIds: string[].
bids.post('/calculate', async (c) => {
  const parsed = await parseJson<CalculateBody>(c, validateCalculateBody);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  const { areas } = await resolveAreas(c, { buildingId: body.buildingId, areas: body.areas });

  // Side-by-side: profileIds array. Returns calculations for each profile.
  if (body.profileIds && body.profileIds.length > 0) {
    const results: Array<{
      profile: { id: string; name: string; isDefault: boolean };
      calculation: ReturnType<typeof calcToJson>;
    }> = [];
    for (const profileId of body.profileIds) {
      const profile = await resolveProfile(c, profileId);
      const calc = calculateBid({
        profile,
        areas,
        visitsPerMonth: body.visitsPerMonth,
        defaultTask: body.defaultTask,
        minHoursPerVisit: body.minHoursPerVisit,
      });
      results.push({
        profile: { id: profile.id, name: profile.name, isDefault: profile.isDefault },
        calculation: calcToJson(calc),
      });
    }
    return c.json({ calculations: results });
  }

  // Single profile (default behavior).
  const profile = await resolveProfile(c, body.profileId);
  const calc = calculateBid({
    profile,
    areas,
    visitsPerMonth: body.visitsPerMonth,
    defaultTask: body.defaultTask,
    minHoursPerVisit: body.minHoursPerVisit,
  });
  return c.json({
    calculation: calcToJson(calc),
    profile: { id: profile.id, name: profile.name, isDefault: profile.isDefault },
  });
});

// POST /api/bids/draft-with-llm — parse a free-form building
// description into a structured area list using the mmx LLM
// (Level 3 / LLM-SHIFT-PLAN.md). Single round-trip, retry once on
// parse failure. The result is NOT saved to the database — the
// form is the source of truth. We only count the event for
// per-tier monthly metering.
bids.post('/draft-with-llm', async (c) => {
  const user = c.get('user');
  if (!user) return c.json({ error: 'unauthorized' }, 401);
  const org = c.get('org');
  const env = c.env as AppContext['Bindings'];

  // 1. Check the LLM is configured for this environment. When the
  //    key is missing, return 503 (the bid form hides the button
  //    when this happens) so the operator knows the feature is
  //    unavailable without surfacing an internal config error.
  const apiKey = (env as { MMX_API_KEY?: string }).MMX_API_KEY;
  if (!apiKey) {
    return c.json({
      error: 'llm_not_configured',
      message: 'Draft with AI is not enabled on this environment. Set MMX_API_KEY to enable it.',
    }, 503);
  }

  // 2. Parse + validate the request body.
  const parsed = await parseJson<DraftWithLlmBody>(c, validateDraftWithLlmBody);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  // 3. Enforce the per-tier monthly limit + the per-minute burst limit
  //    BEFORE calling the LLM. The monthly cap protects the org's
  //    cost ceiling; the per-minute cap (5 drafts/min) protects
  //    against a single operator bursting 25 clicks in 10 seconds.
  //    Both are read from the same usage_events table — see
  //    lib/usage-events.ts for the implementation notes.
  //
  //    Locked 2026-08-11: AI is Pro+ only. Free, Solo, and Business
  //    return 403 ("AI not available on this tier") before the cap
  //    check. Pro and Corporate get a per-month cap tied to their
  //    bid count (Pro=75, Corporate=500). The marketing claim is
  //    "tied to your bid count" — there is no separate AI allowance.
  const { draftBidAreas, LlmError } = await import('../lib/llm');
  const {
    isAiDraftingAvailableForTier,
    getLlmUsageThisMonth,
    getLlmUsageLastMinute,
    recordEvent,
  } = await import('../lib/usage-events');
  const orgRow = await getDb(env.DB)
    .select({ tier: schema.organizations.tier })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, org.id))
    .limit(1);
  const tier = orgRow[0]?.tier ?? 'free';

  // 3a. Tier check — AI is locked to Pro and Corporate.
  if (!isAiDraftingAvailableForTier(tier)) {
    return c.json({
      error: 'tier_not_eligible',
      message: `Draft with AI is available on Pro and Corporate. Your current tier is ${tier}. Upgrade to use AI drafting.`,
      tier,
    }, 403);
  }

  // 3b. Cap check — the cap is the tier's bid count.
  const usage = await getLlmUsageThisMonth(env.DB, org.id, tier);
  if (usage.remaining <= 0) {
    return c.json({
      error: 'limit_reached',
      message: `You've used all ${usage.limit} AI drafts for this month on the ${tier} tier. The cap is tied to your bid count — upgrade to a higher tier for more capacity.`,
      used: usage.used,
      limit: usage.limit,
    }, 429);
  }
  const minuteUsage = await getLlmUsageLastMinute(env.DB, org.id);
  if (minuteUsage.remaining <= 0) {
    return c.json({
      error: 'rate_limited',
      message: `Slow down — ${minuteUsage.limit} drafts per minute max. Wait a few seconds and try again.`,
      used: minuteUsage.used,
      limit: minuteUsage.limit,
    }, 429);
  }

  // 4. Resolve the profile (and optionally the building context)
  //    so the LLM has the task vocabulary + the building's name +
  //    total sqft.
  const profile = await resolveProfile(c, body.profileId);
  let buildingCtx: { name: string; sqft: number | null } | undefined = undefined;
  if (body.buildingId) {
    const db = getDb(env.DB);
    const bRows = await db
      .select({ id: schema.buildings.id, name: schema.buildings.name, sqft: schema.buildings.sqft })
      .from(schema.buildings)
      .where(and(eq(schema.buildings.id, body.buildingId), eq(schema.buildings.orgId, org.id)))
      .limit(1);
    if (bRows[0]) buildingCtx = { name: bRows[0].name, sqft: bRows[0].sqft };
  }

  // 5. Call the LLM. The wrapper handles retries + validation.
  try {
    const result = await draftBidAreas(
      {
        description: body.description,
        profile: {
          name: profile.name,
          productivity: profile.productivity,
          defaultTask: body.defaultTask ?? Object.keys(profile.productivity)[0] ?? 'general',
        },
        building: buildingCtx,
        existingAreas: body.existingAreas,
      },
      {
        apiKey,
        fetch: (c.env as { fetch?: typeof fetch }).fetch ?? fetch,
        env: env as unknown as import('../lib/env').Env,
        // Split behavior: part=1 is the first call, part=2 is the
        // continuation. The body validator coerces this to 1 or 2.
        part: body.part,
      },
    );

    // 6. Record the usage event for metering. Metadata captures
    //    the LLM stats so the operator can see what they spent.
    //    We tag the event with `part` so analytics can distinguish
    //    first-call vs continuation events (useful for tuning the
    //    split heuristic + measuring the rate of split responses).
    await recordEvent(env.DB, {
      orgId: org.id,
      userId: user.id,
      type: 'llm_bid_draft',
      metadata: {
        attempts: result.attempts,
        model: result.model,
        inputTokens: result.usage.inputTokens,
        outputTokens: result.usage.outputTokens,
        areaCount: result.areas.length,
        isPartial: result.isPartial,
        part: body.part ?? 1,
      },
    });

    return c.json({
      ok: true,
      areas: result.areas,
      model: result.model,
      attempts: result.attempts,
      usage: result.usage,
      // Split behavior flag. When true, the frontend should surface
      // a "Fetch the rest" button that re-calls with part=2 and the
      // existing areas. When false, this is a complete result.
      isPartial: result.isPartial,
      // Surface the new used/limit/remaining so the UI can update
      // its counter without a round-trip.
      llm: { used: usage.used + 1, limit: usage.limit, remaining: usage.remaining - 1, tier },
    });
  } catch (err) {
    if (err instanceof LlmError) {
      const status = err.code === 'api_error' ? 502 : 400;
      return c.json({ error: err.code, message: err.message }, status);
    }
    throw err;
  }
});

// POST /api/bids — create a draft bid from a calculation.
bids.post('/', async (c) => {
  const parsed = await parseJson<CreateBidBody>(c, validateCreateBidBody);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  const db = getDb(c.env.DB);
  const org = c.get('org');
  const now = new Date();

  // v4 propagation (PRICING-V4.md, 2026-08-21) — the per-tier
  // bid cap is RETIRED on every paid tier. Free keeps the
  // 10-bids/mo cap as the conversion lever (a Free operator
  // who hits 10 bids/mo sees the 402 `cap_reached` toast and
  // upgrades to Solo for $19). Paid tiers are uncapped on bids
  // (the only cap that survives v4 is the user count, enforced
  // on the team-invite accept path in `routes/team.ts`).
  //
  // We still call `getOrgEffectiveTier` here because it's the
  // canonical way to resolve the org's tier (and the call is
  // also used by the rest of the route handler below). The
  // Free-only `enforceTierCap` call is gated on `tier === 'free'`
  // so paid tiers skip the COUNT(*) + the cap check entirely.
  const tier = await getOrgEffectiveTier(db, org.id);
  if (tier === 'free') {
    const cap = await enforceTierCap(db, org.id, tier, 'bids');
    if (!cap.allowed) {
      return c.json(cap.response, 402);
    }
  }

  // Resolve profile + areas (and verify the building/customer/prospect belongs to org if provided).
  const profile = await resolveProfile(c, body.profileId);
  const { areas } = await resolveAreas(c, { buildingId: body.buildingId, areas: body.areas });

  // Optional: validate that customerId / prospectId belong to the org.
  if (body.customerId) {
    const cust = await db
      .select({ id: schema.customers.id })
      .from(schema.customers)
      .where(and(eq(schema.customers.id, body.customerId), eq(schema.customers.orgId, org.id)))
      .limit(1);
    if (cust.length === 0) return c.json({ error: 'customer_not_found' }, 404);
  }
  if (body.prospectId) {
    const pros = await db
      .select({ id: schema.prospects.id })
      .from(schema.prospects)
      .where(and(eq(schema.prospects.id, body.prospectId), eq(schema.prospects.orgId, org.id)))
      .limit(1);
    if (pros.length === 0) return c.json({ error: 'prospect_not_found' }, 404);
  }

  // Calculate.
  const calc = calculateBid({
    profile,
    areas,
    visitsPerMonth: body.visitsPerMonth,
    defaultTask: body.defaultTask,
    minHoursPerVisit: body.minHoursPerVisit,
  });

  // H7d.10 (2026-08-16) — copy the org's default tax rate onto the bid
  // at create time. The bid is the source of truth from here on; changing
  // the org's default later doesn't rewrite history. Operator can still
  // override per-bid via PATCH /api/bids/:id (Quick Edit panel).
  // H7d.10 polish (2026-08-17) — also check the customer's taxExempt
  // flag. A tax-exempt customer forces taxRateBps=0 regardless of
  // the org's default. Resolved via the lookupInitialTaxRateBps
  // helper (the 7 bid create sites share this resolution logic).
  const initialTaxRateBps = await lookupInitialTaxRateBps(db, org.id, body.customerId);
  const totals = computeBidTotals(calc.subtotals.perVisitCents, initialTaxRateBps);

  // Insert the bid row. totalCents is the per-visit total in v1 — v2 stores
  // per-visit + monthly separately. For a single-visit (one-time) bid this
  // IS the total. For a recurring bid, v1 also stores per-visit and the
  // monthly is the follow-up field on the bid (added in v2).
  // H7d.10: stamp subtotal/tax/taxRate from the org's default tax rate.
  const bidId = generateId();
  await db.insert(schema.bids).values({
    id: bidId,
    orgId: org.id,
    customerId: body.customerId ?? null,
    prospectId: body.prospectId ?? null,
    buildingId: body.buildingId ?? null,
    priceProfileId: profile.id,
    title: body.title,
    coverSubtitle: body.coverSubtitle ?? null,
    visitsPerMonth: body.visitsPerMonth ?? 1,
    status: 'draft',
    totalCents: totals.totalCents,
    subtotalCents: totals.subtotalCents,
    taxCents: totals.taxCents,
    // Only store the rate when there's actually tax. A bid with
    // taxCents=0 also has taxRateBps=0 — keeps the field's
    // meaning clean (a non-zero rate always implies non-zero tax).
    taxRateBps: totals.taxCents > 0 ? initialTaxRateBps : 0,
    // v2 M4 iOS M5.2c (2026-09-05) — the operator's scan
    // review state, JSON-encoded verbatim. Null when no scan
    // was involved (manual entry, web-only, skip path).
    scanReviewSidecar: body.scanReviewSidecar ? JSON.stringify(body.scanReviewSidecar) : null,
    followUpCount: 0,
    createdAt: now,
    updatedAt: now,
  });

  // Insert line items.
  if (calc.lineItems.length > 0) {
    const lineItemValues = calc.lineItems.map((li, idx) => {
      const matchedArea = calc.perArea[idx];
      return {
        id: generateId(),
        bidId,
        areaId: matchedArea ? findAreaIdFor(areas, matchedArea.areaName, idx) : null,
        description: li.description,
        task: li.task,
        sqft: li.sqft,
        hoursX100: li.hoursX100,
        rateCentsPerHour: li.rateCentsPerHour,
        totalCents: li.totalCents,
        sortOrder: li.sortOrder,
      };
    });
    await db.insert(schema.bidLineItems).values(lineItemValues);
  }

  // Read back.
  const bidRows = await db
    .select()
    .from(schema.bids)
    .where(eq(schema.bids.id, bidId))
    .limit(1);
  const lineRows = await db
    .select()
    .from(schema.bidLineItems)
    .where(eq(schema.bidLineItems.bidId, bidId));

  // v2 M2+ H5.3 (2026-08-17) — broadcast a `bid_created`
  // realtime event to the org's DO so the bid pipeline
  // (and any other subscribed view) updates within 2s.
  // Per DB-HARDEN.md §5.12 (H5.3 spec): the publish is
  // best-effort + waitUntil'd (H5.1 §5.10 contract).
  publishRealtimeEvent(
    c.env,
    org.id,
    {
      type: 'bid_created',
      payload: { bidId, bidName: body.title },
    },
    c
  );

  return c.json(
    {
      bid: serializeBid(bidRows[0]!, lineRows),
      calculation: calcToJson(calc),
    },
    201
  );
});

// Helper: find the areaId for a perArea result by matching name + index.
function findAreaIdFor(areas: Array<AreaInput & { areaId?: string }>, name: string, idx: number): string | null {
  // First try name match.
  for (let i = 0; i < areas.length; i++) {
    const a = areas[i]!;
    if (a.name === name && a.areaId) return a.areaId;
  }
  // Fall back to index, skipping areas that were filtered out (zero sqft).
  const indexed = areas.filter((a) => (a.sqft ?? 0) > 0 || a.includeEvenEmpty);
  return indexed[idx]?.areaId ?? null;
}

// GET /api/bids
bids.get('/', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const status = c.req.query('status');
  const limit = Math.min(Math.max(parseInt(c.req.query('limit') ?? '50', 10) || 50, 1), 200);

  const filters = [eq(schema.bids.orgId, org.id)];
  if (status) filters.push(eq(schema.bids.status, status as 'draft' | 'sent' | 'viewed' | 'won' | 'lost'));

  const rows = await db
    .select()
    .from(schema.bids)
    .where(and(...filters))
    .orderBy(desc(schema.bids.createdAt))
    .limit(limit);

  return c.json({ bids: rows.map(serializeBidSummary) });
});

// GET /api/bids/:id
bids.get('/:id', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  const bidRows = await db
    .select()
    .from(schema.bids)
    .where(and(eq(schema.bids.id, id), eq(schema.bids.orgId, org.id)))
    .limit(1);
  if (bidRows.length === 0) return c.json({ error: 'not_found' }, 404);

  const lineRows = await db
    .select()
    .from(schema.bidLineItems)
    .where(eq(schema.bidLineItems.bidId, id));
  // Sort line items in memory by sortOrder.
  lineRows.sort((a, b) => a.sortOrder - b.sortOrder);

  return c.json({ bid: serializeBid(bidRows[0]!, lineRows) });
});

// DELETE /api/bids/:id
bids.delete('/:id', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  const existing = await db
    .select()
    .from(schema.bids)
    .where(and(eq(schema.bids.id, id), eq(schema.bids.orgId, org.id)))
    .limit(1);
  if (existing.length === 0) return c.json({ error: 'not_found' }, 404);

  // Only drafts can be deleted in v1. Sent/viewed/won/lost are archived (v2).
  if (existing[0]!.status !== 'draft') {
    return c.json(
      { error: 'not_deletable', message: `Bids in '${existing[0]!.status}' status cannot be deleted in v1.` },
      409
    );
  }

  // Cascade delete line items first (FK cascade should handle it but be explicit).
  await db.delete(schema.bidLineItems).where(eq(schema.bidLineItems.bidId, id));
  await db
    .delete(schema.bids)
    .where(and(eq(schema.bids.id, id), eq(schema.bids.orgId, org.id)));

  return c.json({ ok: true });
});

// =============================================================================
// PATCH /api/bids/:id — edit a draft bid.
// =============================================================================
// Editable: title, customerId, prospectId, buildingId, priceProfileId, areas.
// Recalculates line items if areas or profile change. Locked once status !== draft.
type PatchBidBody = Partial<{
  title: string;
  customerId: string | null;
  prospectId: string | null;
  buildingId: string | null;
  priceProfileId: string;
  areas: AreaInput[];
  visitsPerMonth: number;
  defaultTask: string;
  minHoursPerVisit: number;
  coverSubtitle: string | null;
  /**
   * v3 (2026-08-11): which sub-categories render in the PDF sub-line.
   * Array of 'count' | 'sqft' | 'hours' | 'rate'. NULL = all four.
   */
  showSubCategories: ShowSubCategory[] | null;
  /**
   * v2 M2+ H7d.10 (2026-08-16) — per-bid tax rate override in
   * basis points (e.g. 825 = 8.25%). Re-stamped onto the bid
   * on save; `tax_cents` is recomputed from the new rate. 0 means
   * "no tax on this bid" (e.g. tax-exempt customer). 10000 means
   * 100% (the cap — anything higher is rejected).
   */
  taxRateBps: number;
  /**
   * v2 M4 iOS M5.2c (2026-09-05) — the operator's scan review
   * state. Re-stored on PATCH when the operator edits from
   * inside BidEdit's "Manage scanned items" sheet. JSON-encoded
   * `ScanReviewSidecar` (iOS type). null is also valid (the
   * operator can clear the sidecar by sending an explicit null
   * — e.g. when they decide the scan was wrong and want to
   * start over with manual areas).
   */
  scanReviewSidecar: ScanReviewSidecarBody | null;
}>;

/** Allowed values for the v3 showSubCategories toggle. */
const SHOW_SUB_CATEGORIES = ['count', 'sqft', 'hours', 'rate'] as const;
type ShowSubCategory = (typeof SHOW_SUB_CATEGORIES)[number];

function validatePatchBidBody(raw: unknown): PatchBidBody | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Body must be a JSON object' };
  const r = raw as Record<string, unknown>;
  if (Object.keys(r).length === 0) return { error: 'No fields to update' };
  const out: PatchBidBody = {};
  if (r.title !== undefined) {
    if (typeof r.title !== 'string' || r.title.trim().length === 0) return { error: 'title must be a non-empty string' };
    if (r.title.length > 200) return { error: 'title must be ≤ 200 chars' };
    out.title = r.title.trim();
  }
  if (r.customerId !== undefined) {
    if (r.customerId !== null && typeof r.customerId !== 'string') return { error: 'customerId must be a string or null' };
    out.customerId = typeof r.customerId === 'string' ? r.customerId : null;
  }
  if (r.prospectId !== undefined) {
    if (r.prospectId !== null && typeof r.prospectId !== 'string') return { error: 'prospectId must be a string or null' };
    out.prospectId = typeof r.prospectId === 'string' ? r.prospectId : null;
  }
  if (r.buildingId !== undefined) {
    if (r.buildingId !== null && typeof r.buildingId !== 'string') return { error: 'buildingId must be a string or null' };
    out.buildingId = typeof r.buildingId === 'string' ? r.buildingId : null;
  }
  if (r.priceProfileId !== undefined) {
    if (typeof r.priceProfileId !== 'string') return { error: 'priceProfileId must be a string' };
    out.priceProfileId = r.priceProfileId;
  }
  if (r.areas !== undefined) {
    if (!Array.isArray(r.areas)) return { error: 'areas must be an array' };
    for (let i = 0; i < r.areas.length; i++) {
      const a = r.areas[i] as Record<string, unknown> | null;
      if (!a || typeof a !== 'object') return { error: `areas[${i}] must be an object` };
      if (typeof a.name !== 'string' || a.name.trim().length === 0) {
        return { error: `areas[${i}].name is required` };
      }
      if (a.sqft !== undefined && (typeof a.sqft !== 'number' || a.sqft < 0 || !Number.isInteger(a.sqft))) {
        return { error: `areas[${i}].sqft must be a non-negative integer` };
      }
    }
    out.areas = (r.areas as Array<Record<string, unknown>>).map((a) => {
      const obj: AreaInput = { name: (a.name as string).trim() };
      if (typeof a.sqft === 'number') obj.sqft = a.sqft;
      if (typeof a.task === 'string') obj.task = a.task;
      if (typeof a.includeEvenEmpty === 'boolean') obj.includeEvenEmpty = a.includeEvenEmpty;
      return obj;
    });
  }
  if (r.visitsPerMonth !== undefined) {
    if (typeof r.visitsPerMonth !== 'number' || r.visitsPerMonth < 1) return { error: 'visitsPerMonth must be ≥ 1' };
    out.visitsPerMonth = r.visitsPerMonth;
  }
  if (r.defaultTask !== undefined) {
    if (typeof r.defaultTask !== 'string') return { error: 'defaultTask must be a string' };
    out.defaultTask = r.defaultTask;
  }
  if (r.minHoursPerVisit !== undefined) {
    if (typeof r.minHoursPerVisit !== 'number' || r.minHoursPerVisit < 0) {
      return { error: 'minHoursPerVisit must be ≥ 0' };
    }
    out.minHoursPerVisit = r.minHoursPerVisit;
  }
  if (r.coverSubtitle !== undefined) {
    if (r.coverSubtitle !== null && typeof r.coverSubtitle !== 'string') {
      return { error: 'coverSubtitle must be a string or null' };
    }
    if (typeof r.coverSubtitle === 'string' && r.coverSubtitle.length > 200) {
      return { error: 'coverSubtitle must be ≤ 200 chars' };
    }
    out.coverSubtitle = typeof r.coverSubtitle === 'string' ? r.coverSubtitle : null;
  }
  if (r.showSubCategories !== undefined) {
    if (r.showSubCategories === null) {
      out.showSubCategories = null;
    } else if (Array.isArray(r.showSubCategories)) {
      const valid: ShowSubCategory[] = [];
      for (let i = 0; i < r.showSubCategories.length; i++) {
        const v = r.showSubCategories[i];
        if (typeof v !== 'string') return { error: `showSubCategories[${i}] must be a string` };
        if (!(SHOW_SUB_CATEGORIES as readonly string[]).includes(v)) {
          return { error: `showSubCategories[${i}] must be one of: ${SHOW_SUB_CATEGORIES.join(', ')}` };
        }
        valid.push(v as ShowSubCategory);
      }
      out.showSubCategories = valid;
    } else {
      return { error: 'showSubCategories must be an array or null' };
    }
  }
  // H7d.10 (2026-08-16) — per-bid tax rate override. Integer in [0, 10000].
  if (r.taxRateBps !== undefined) {
    if (typeof r.taxRateBps !== 'number' || !Number.isInteger(r.taxRateBps) || r.taxRateBps < 0 || r.taxRateBps > 10_000) {
      return { error: 'taxRateBps must be an integer in [0, 10000]' };
    }
    out.taxRateBps = r.taxRateBps;
  }
  // v2 M4 iOS M5.2c (2026-09-05) — the scan review sidecar.
  // Optional in PATCH; null is also valid (the operator can
  // clear it). When present, the same envelope validation
  // rules apply as on create.
  if (r.scanReviewSidecar !== undefined) {
    if (r.scanReviewSidecar === null) {
      out.scanReviewSidecar = null;
    } else {
      const parsed = validateScanReviewSidecar(r.scanReviewSidecar);
      if ('error' in parsed) return parsed;
      out.scanReviewSidecar = parsed;
    }
  }
  if (out.customerId !== undefined && out.prospectId !== undefined) {
    return { error: 'Specify exactly one of customerId or prospectId, not both.' };
  }
  return out;
}

bids.patch('/:id', async (c) => {
  const parsed = await parseJson<PatchBidBody>(c, validatePatchBidBody);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  const existing = await db
    .select()
    .from(schema.bids)
    .where(and(eq(schema.bids.id, id), eq(schema.bids.orgId, org.id)))
    .limit(1);
  if (existing.length === 0) return c.json({ error: 'not_found' }, 404);

  if (existing[0]!.status !== 'draft') {
    return c.json(
      { error: 'not_editable', message: `Bids in '${existing[0]!.status}' status cannot be edited in v1.` },
      409
    );
  }

  // Verify customer/prospect/building belong to the org if changed.
  if (typeof body.customerId === 'string') {
    const cust = await db
      .select({ id: schema.customers.id })
      .from(schema.customers)
      .where(and(eq(schema.customers.id, body.customerId), eq(schema.customers.orgId, org.id)))
      .limit(1);
    if (cust.length === 0) return c.json({ error: 'customer_not_found' }, 404);
  }
  if (typeof body.prospectId === 'string') {
    const pros = await db
      .select({ id: schema.prospects.id })
      .from(schema.prospects)
      .where(and(eq(schema.prospects.id, body.prospectId), eq(schema.prospects.orgId, org.id)))
      .limit(1);
    if (pros.length === 0) return c.json({ error: 'prospect_not_found' }, 404);
  }
  if (typeof body.buildingId === 'string') {
    const bld = await db
      .select({ id: schema.buildings.id })
      .from(schema.buildings)
      .where(and(eq(schema.buildings.id, body.buildingId), eq(schema.buildings.orgId, org.id)))
      .limit(1);
    if (bld.length === 0) return c.json({ error: 'building_not_found' }, 404);
  }

  // If areas or profile changed, recalculate and replace line items.
  const needsRecalc = body.areas !== undefined || body.priceProfileId !== undefined || body.visitsPerMonth !== undefined;
  // H7d.10 — track the latest subtotalCents. Updated by the recalc
  // branch below; used by the `taxRateBps` branch in the scalar
  // updates block to recompute the final tax + total.
  let currentSubtotalCents = existing[0]!.subtotalCents;
  if (needsRecalc) {
    const profile = await resolveProfile(c, body.priceProfileId);
    // If areas not provided, leave them as-is. If buildingId is being changed
    // (or no areas provided), resolve from building/areas on the request.
    let areas: Array<AreaInput & { areaId?: string }>;
    if (body.areas) {
      // Areas explicit; areaId references the previous building's areas only if same building.
      const previousBuildingId = body.buildingId !== undefined
        ? body.buildingId
        : (existing[0]!.buildingId ?? undefined);
      if (previousBuildingId) {
        const areaRows = await db
          .select()
          .from(schema.areas)
          .where(eq(schema.areas.buildingId, previousBuildingId));
        const byName = new Map(areaRows.map((a) => [a.name, a.id]));
        areas = body.areas.map((a) => ({ ...a, areaId: byName.get(a.name) }));
      } else {
        areas = body.areas;
      }
    } else {
      // No new areas: keep existing. The "areas" on the bid ARE the existing line items, denormalized.
      const lineRows = await db
        .select()
        .from(schema.bidLineItems)
        .where(eq(schema.bidLineItems.bidId, id));
      lineRows.sort((a, b) => a.sortOrder - b.sortOrder);
      areas = lineRows.map((li) => ({
        name: li.description.replace(/ — .*$/, ''),
        sqft: li.sqft,
        task: li.task ?? undefined,
        areaId: li.areaId ?? undefined,
      }));
    }

    const calc = calculateBid({
      profile,
      areas,
      visitsPerMonth: body.visitsPerMonth,
      defaultTask: body.defaultTask,
      minHoursPerVisit: body.minHoursPerVisit,
    });

    // Replace line items.
    await db.delete(schema.bidLineItems).where(eq(schema.bidLineItems.bidId, id));
    if (calc.lineItems.length > 0) {
      const lineItemValues = calc.lineItems.map((li, idx) => {
        const matchedArea = calc.perArea[idx];
        return {
          id: generateId(),
          bidId: id,
          areaId: matchedArea ? findAreaIdFor(areas, matchedArea.areaName, idx) : null,
          description: li.description,
          task: li.task,
          sqft: li.sqft,
          hoursX100: li.hoursX100,
          rateCentsPerHour: li.rateCentsPerHour,
          totalCents: li.totalCents,
          sortOrder: li.sortOrder,
        };
      });
      await db.insert(schema.bidLineItems).values(lineItemValues);
    }

    // Update subtotalCents + totalCents. tax_cents is recomputed below
    // (in the scalar updates block) from the bid's tax_rate_bps — the
    // recalc here uses the bid's CURRENT tax_rate_bps, which is the
    // correct value if the body didn't include `taxRateBps`. If the
    // body does include a new `taxRateBps`, the scalar block below
    // overwrites the tax + total.
    const subtotalAfterRecalc = calc.subtotals.perVisitCents;
    const rateForRecalc = body.taxRateBps ?? existing[0]!.taxRateBps;
    const totalsAfterRecalc = computeBidTotals(subtotalAfterRecalc, rateForRecalc);
    await db
      .update(schema.bids)
      .set({
        subtotalCents: totalsAfterRecalc.subtotalCents,
        taxCents: totalsAfterRecalc.taxCents,
        totalCents: totalsAfterRecalc.totalCents,
        updatedAt: new Date(),
      })
      .where(eq(schema.bids.id, id));
    // Keep currentSubtotalCents in sync for the scalar block below.
    currentSubtotalCents = totalsAfterRecalc.subtotalCents;
  }

  // Update scalar fields.
  const updates: Partial<typeof schema.bids.$inferInsert> = { updatedAt: new Date() };
  if (body.title !== undefined) updates.title = body.title;
  if (body.customerId !== undefined) updates.customerId = body.customerId;
  if (body.prospectId !== undefined) updates.prospectId = body.prospectId;
  if (body.buildingId !== undefined) updates.buildingId = body.buildingId;
  if (body.priceProfileId !== undefined) updates.priceProfileId = body.priceProfileId;
  if (body.coverSubtitle !== undefined) updates.coverSubtitle = body.coverSubtitle;
  if (body.visitsPerMonth !== undefined) updates.visitsPerMonth = body.visitsPerMonth;
  if (body.showSubCategories !== undefined) {
    // Store as JSON-encoded text. NULL = use the v3 default (all four).
    updates.showSubCategories =
      body.showSubCategories === null
        ? null
        : JSON.stringify(body.showSubCategories);
  }
  // H7d.10 (2026-08-16) — per-bid tax rate override. Re-stamp the rate
  // + recompute tax + total from the bid's current subtotal.
  if (body.taxRateBps !== undefined) {
    updates.taxRateBps = body.taxRateBps;
    // Use the post-recalc subtotal (if a recalc just happened) or
    // the original subtotal (if this is a tax-rate-only update).
    const finalTotals = computeBidTotals(currentSubtotalCents, body.taxRateBps);
    updates.taxCents = finalTotals.taxCents;
    updates.totalCents = finalTotals.totalCents;
  }
  // v2 M4 iOS M5.2c (2026-09-05) — the scan review sidecar.
  // PATCH can set, replace, or clear (null) the sidecar. The
  // "Manage scanned items" sheet in BidEdit re-sends the full
  // sidecar on save.
  if (body.scanReviewSidecar !== undefined) {
    updates.scanReviewSidecar = body.scanReviewSidecar === null
      ? null
      : JSON.stringify(body.scanReviewSidecar);
  }
  if (Object.keys(updates).length > 1) {
    await updateByOrg(db, schema.bids, org.id).set(updates).where(and(eq(schema.bids.orgId, org.id), eq(schema.bids.id, id)));
  }

  // Read back.
  const updated = await queryByOrg(db, schema.bids, org.id).where(and(eq(schema.bids.orgId, org.id), eq(schema.bids.id, id))).limit(1);
  const lineRows = await db.select().from(schema.bidLineItems).where(eq(schema.bidLineItems.bidId, id));
  lineRows.sort((a, b) => a.sortOrder - b.sortOrder);

  return c.json({ bid: serializeBid(updated[0]!, lineRows) });
});

// =============================================================================
// PATCH /api/bids/:id/status — change a bid's lifecycle status.
// =============================================================================
// v0.8 (week 7 polish): this is the only way an operator explicitly
// advances a bid through the pipeline. (Auto-bumps — like the share link
// setting status to 'viewed' on first view — live in src/routes/share.ts.)
//
// Allowed transitions:
//   draft  → sent
//   sent   → viewed | won | lost
//   viewed → won | lost
//   won    → (terminal in v1)
//   lost   → draft (reopen as draft — preserves line items + history, lets
//                   the operator edit prices and re-send without losing
//                   context. Distinct from "Duplicate" which copies a new
//                   bid and starts a fresh lifecycle.)
//
// Side effects per transition:
//   draft → sent     : set sentAt = now
//   sent  → viewed   : set viewedAt = now (only if null)
//   any   → won|lost : set decidedAt = now
//   lost  → draft    : clear decidedAt so the timeline reflects the
//                      "reopened" lifecycle (the old decidedAt is still
//                      available via the audit log on the detail page)
//
// Records a `bid_status_changed` usage event on every successful transition
// with metadata { from, to }. Best-effort, never throws.
//
// Body: { status: 'sent' | 'viewed' | 'won' | 'lost' | 'draft' }

/**
 * The full bid status state machine. Exported so the rules can be
 * unit-tested without booting D1.
 */
export const BID_STATUS_TRANSITIONS: Record<string, readonly string[]> = {
  draft: ['sent'],
  sent: ['viewed', 'won', 'lost'],
  viewed: ['won', 'lost'],
  won: [],
  lost: ['draft'], // reopen as draft for re-engagement
};

export function canTransitionBidStatus(from: string, to: string): boolean {
  const allowed = BID_STATUS_TRANSITIONS[from];
  return Array.isArray(allowed) && allowed.includes(to);
}

type PatchBidStatusBody = {
  status?: string;
  /**
   * v2 M1 PR2 (2026-08-14) — optional reason when transitioning to
   * 'lost'. Per V2-M1.md §10.0 Q3.2: the "Mark as lost" popup has a
   * 6-option radio (Price / Scope / Timing / Lost to competitor /
   * Project cancelled / Other) + a "Skip" option. Skip = omit this
   * field; the existing value (NULL for the backlog) stays. One of
   * the 6 enum values = write it. Honored ONLY when status='lost';
   * ignored on any other transition.
   */
  lostReason?: string | null;
  /**
   * v2 M1 PR2 (2026-08-14) — free-text detail for the "Other" reason.
   * When lostReason='other' and this field is present, the value
   * is APPENDED to `bids.notes` (prefixed with `[Lost reason] `).
   * Honored ONLY when status='lost' AND lostReason='other'. Ignored
   * on any other transition. Max 500 chars (matches the textarea
   * maxlength on the dialog). v1 doesn't have a dedicated column
   * for the free-text; the existing `bids.notes` field carries both
   * internal notes AND the lost-reason free-text, distinguishable
   * by the `[Lost reason] ` prefix.
   */
  lostReasonDetail?: string | null;
};

const LOST_REASON_VALUES = ['price', 'scope', 'timing', 'competitor', 'cancelled', 'other'] as const;

function validatePatchBidStatusBody(raw: unknown): PatchBidStatusBody | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Body must be a JSON object' };
  const r = raw as Record<string, unknown>;
  if (typeof r.status !== 'string') return { error: 'status is required' };
  // 'draft' is allowed because the only way to reach this validator
  // with status='draft' is via lost → draft (reopen), which the
  // state-machine check below enforces. Direct draft → draft (no-op)
  // is rejected by the same check.
  const allowed = ['sent', 'viewed', 'won', 'lost', 'draft'] as const;
  if (!(allowed as readonly string[]).includes(r.status)) {
    return { error: `status must be one of: ${allowed.join(', ')}` };
  }
  // v2 M1 PR2 (2026-08-14): validate lostReason if provided.
  // Must be null OR one of the 6 enum values. Any other type or
  // value is rejected.
  let lostReason: string | null | undefined = undefined;
  if ('lostReason' in r) {
    if (r.lostReason === null) {
      lostReason = null;
    } else if (typeof r.lostReason === 'string') {
      if (!(LOST_REASON_VALUES as readonly string[]).includes(r.lostReason)) {
        return { error: `lostReason must be one of: ${LOST_REASON_VALUES.join(', ')} (or null)` };
      }
      lostReason = r.lostReason;
    } else {
      return { error: 'lostReason must be a string or null' };
    }
  }
  // v2 M1 PR2 (2026-08-14): validate lostReasonDetail if provided.
  // Must be a non-empty string (max 500 chars) or null. Only honored
  // when status='lost' AND lostReason='other' (validated server-side
  // in the handler, not the validator).
  let lostReasonDetail: string | null | undefined = undefined;
  if ('lostReasonDetail' in r) {
    if (r.lostReasonDetail === null) {
      lostReasonDetail = null;
    } else if (typeof r.lostReasonDetail === 'string') {
      const trimmed = r.lostReasonDetail.trim();
      if (trimmed.length > 500) {
        return { error: 'lostReasonDetail must be 500 chars or fewer' };
      }
      lostReasonDetail = trimmed.length === 0 ? null : trimmed;
    } else {
      return { error: 'lostReasonDetail must be a string or null' };
    }
  }
  const out: PatchBidStatusBody = { status: r.status };
  if (lostReason !== undefined) out.lostReason = lostReason;
  if (lostReasonDetail !== undefined) out.lostReasonDetail = lostReasonDetail;
  return out;
}

bids.patch('/:id/status', async (c) => {
  const parsed = await parseJson<PatchBidStatusBody>(c, validatePatchBidStatusBody);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;
  const nextStatus = body.status as 'sent' | 'viewed' | 'won' | 'lost' | 'draft';

  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  const existing = await db
    .select()
    .from(schema.bids)
    .where(and(eq(schema.bids.id, id), eq(schema.bids.orgId, org.id)))
    .limit(1);
  if (existing.length === 0) return c.json({ error: 'not_found' }, 404);
  const prev = existing[0]!;
  const prevStatus = prev.status;

  if (!canTransitionBidStatus(prevStatus, nextStatus)) {
    const allowed = BID_STATUS_TRANSITIONS[prevStatus] ?? [];
    return c.json(
      {
        error: 'invalid_transition',
        message:
          prevStatus === 'won'
            ? `Bid is already won; status changes are not allowed in v1.`
            : `Cannot transition from '${prevStatus}' to '${nextStatus}'.`,
        allowedNext: allowed,
      },
      409
    );
  }

  const now = new Date();
  const updates: Partial<typeof schema.bids.$inferInsert> = {
    status: nextStatus,
    updatedAt: now,
  };
  if (nextStatus === 'sent' && !prev.sentAt) updates.sentAt = now;
  if (nextStatus === 'viewed' && !prev.viewedAt) updates.viewedAt = now;
  if (nextStatus === 'won' || nextStatus === 'lost') updates.decidedAt = now;
  // Reopen (lost → draft): clear decidedAt so the timeline reflects
  // the new lifecycle. The old decidedAt is preserved in the
  // `bid_status_changed` audit event and (eventually) in the bid
  // history view. v1 doesn't render the old value back; v2 can.
  if (prevStatus === 'lost' && nextStatus === 'draft') updates.decidedAt = null;
  // v2 M1 PR2 (2026-08-14): write lostReason when transitioning to
  // 'lost'. The "Mark as lost" popup's 6-option radio + Skip maps
  // to the 6 enum values or null. Honored only on the sent/viewed
  // → lost transition; ignored on lost → draft (reopen), which
  // doesn't change the reason (the bid's existing reason stays).
  // Reopen → re-lost writes a new reason (the user might have
  // learned more about why it lost the second time).
  if (nextStatus === 'lost' && body.lostReason !== undefined) {
    updates.lostReason = body.lostReason as 'scope' | 'price' | 'timing' | 'competitor' | 'cancelled' | 'other' | null;
  }
  // v2 M1 PR2 (2026-08-14): persist the "Other" free-text to
  // bids.notes (prefixed with "[Lost reason] "). Only applies when
  // status='lost' AND lostReason='other' AND lostReasonDetail is a
  // non-empty string. We APPEND to the existing notes (not
  // overwrite) so any prior internal notes are preserved. The
  // prefix makes the lost-reason free-text filterable downstream
  // (e.g. "show me all bids whose lost reason mentions 'budget'").
  if (
    nextStatus === 'lost' &&
    body.lostReason === 'other' &&
    typeof body.lostReasonDetail === 'string' &&
    body.lostReasonDetail.length > 0
  ) {
    const noteLine = `[Lost reason] ${body.lostReasonDetail}`;
    updates.notes = prev.notes ? `${prev.notes}\n${noteLine}` : noteLine;
  }

  // Auto-convert on win (week 8): if this bid has a prospectId and no
  // customerId, the bid winning means the prospect wins. Convert them.
  // We do this BEFORE the status update so the bid's customerId is set
  // atomically with the win — and we include the conversion in the
  // returned payload so the UI knows to redirect to the customer page.
  let autoConversion: {
    customerId: string;
    prospectId: string;
    convertedBids: number;
    // IA-V3 PR-F (2026-08-14): the re-point cascade counts.
    rePointedBuildings: number;
    rePointedEmailLog: number;
    cancelledFollowups: number;
    // v2 M1 PR4.4 (2026-08-15): the contracts auto-created from
    // the won bid. Always length-1 on the auto-convert path
    // (the bid that won births at most one contract per V2-M1.md
    // §5.4).
    createdContractIds: string[];
  } | null = null;
  if (nextStatus === 'won' && prev.prospectId && !prev.customerId) {
    const conversion = await convertProspectToCustomer(
      c.env,
      org.id,
      c.get('user').id,
      prev.prospectId,
      // v2 M1 PR4.4 (2026-08-15) — pass the specific bid that
      // triggered the conversion so the helper can auto-create a
      // `contracts` row from the bid's line items. Without this
      // the manual convert path is also taken (POST /api/prospects/:id/convert)
      // but it doesn't pass wonBidId — operators create contracts
      // manually in that flow. The auto-convert here is the
      // unambiguous "this engagement is won, birth a contract"
      // signal.
      { wonBidId: prev.id }
    );
    if (conversion.ok) {
      updates.customerId = conversion.result.customer.id;
      updates.prospectId = null; // clear the now-stale prospect link
      autoConversion = {
        customerId: conversion.result.customer.id,
        prospectId: prev.prospectId,
        convertedBids: conversion.result.convertedBids.length,
        // IA-V3 PR-F (2026-08-14): the re-point cascade counts. The
        // UI can use these to tell the operator "the prospect had
        // 3 buildings, 12 emails, 1 followup — all re-pointed to
        // the new customer" instead of just "you're now a customer".
        rePointedBuildings: conversion.result.rePointedBuildings,
        rePointedEmailLog: conversion.result.rePointedEmailLog,
        cancelledFollowups: conversion.result.cancelledFollowups,
        // v2 M1 PR4.4 (2026-08-15): the IDs of the contracts
        // auto-created from the won bid. The UI surfaces this as
        // "this bid birthed a contract — view it here" so the
        // operator can edit the start/end dates + add notes.
        createdContractIds: conversion.result.createdContractIds,
      };
    }
    // If conversion refused (already won, lost, etc.), we still mark the
    // bid won. The mismatch is rare and the operator can reconcile.
  }

  await updateByOrg(db, schema.bids, org.id).set(updates).where(and(eq(schema.bids.orgId, org.id), eq(schema.bids.id, id)));

  // Instrument: bid_status_changed (week 7). The health score adds 15
  // points per transition (and 0 for same-status no-op, which we
  // already 409'd above).
  await recordEvent(c.env.DB, {
    orgId: org.id,
    userId: c.get('user').id,
    type: 'bid_status_changed',
    metadata: {
      from: prevStatus,
      to: nextStatus,
      bidId: id,
      ...(autoConversion ? { autoConvertedProspect: autoConversion.prospectId, customerId: autoConversion.customerId } : {}),
    },
  });

  // Read back.
  const updated = await queryByOrg(db, schema.bids, org.id).where(and(eq(schema.bids.orgId, org.id), eq(schema.bids.id, id))).limit(1);
  const lineRows = await db.select().from(schema.bidLineItems).where(eq(schema.bidLineItems.bidId, id));
  lineRows.sort((a, b) => a.sortOrder - b.sortOrder);

  // v2 M2+ H5.3 (2026-08-17) — broadcast a `bid_status_changed`
  // realtime event. Mirrors the bid_created publish above. The
  // bid pipeline toast says "{bidName}: {oldStatus} → {newStatus}".
  // Best-effort + waitUntil'd (H5.1 §5.10 contract).
  publishRealtimeEvent(
    c.env,
    org.id,
    {
      type: 'bid_status_changed',
      payload: {
        bidId: id,
        bidName: prev.title,
        oldStatus: prevStatus,
        newStatus: nextStatus,
      },
    },
    c
  );

  return c.json({
    bid: serializeBid(updated[0]!, lineRows),
    transition: { from: prevStatus, to: nextStatus },
    ...(autoConversion ? { autoConversion } : {}),
  });
});

// =============================================================================
// POST /api/bids/:id/send — the canonical "send to customer" action.
// =============================================================================
// Per docs/DESIGN.md §20.2, this is the route that actually emails the
// customer. It's the load-bearing fix for the v0.8 gap where
// `draft → sent` was a no-op status flip with no customer-facing
// action.
//
// All tiers (Free / Solo / Pro / Business / Corporate): creates a
// share token + emails the customer the bidSent template. Customer
// opens the link, sees the bid in their browser, signs (native
// e-sign on top, 1 envelope per signed bid per
// docs/PRICING-DECISION-LOG.md §3.2). The DocuSign path that
// previously branched off here for paid tiers was dropped 2026-08-11
// — see the decision log for the rationale.
//
// Free tier: identical to the paid flow now. The previous paid-tier
// branch returned a 503 placeholder; that placeholder is gone and
// the same share-link path serves every tier.
//
// Idempotency: not strictly enforced. A double-click creates two
// share tokens. The operator can revoke the duplicate via
// DELETE /api/bids/:id/share/:tokenId. The share-link path is
// cheap; over-engineering idempotency here is a v2 concern.
bids.post('/:id/send', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const user = c.get('user');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  // 1. Load the bid.
  const bidRows = await db
    .select()
    .from(schema.bids)
    .where(and(eq(schema.bids.id, id), eq(schema.bids.orgId, org.id)))
    .limit(1);
  if (bidRows.length === 0) return c.json({ error: 'not_found' }, 404);
  const bid = bidRows[0]!;

  // 2. Validate the bid is in a sendable state. M3.5 PR 1 (2026-08-19):
  //   draft  → send (flips to sent via the post-send hook)
  //   sent   → resend (no status flip — the bid is already sent;
  //            this composes a fresh `bidSent` outbound_emails row)
  //   viewed → resend (same)
  //   lost   → resend (the existing 'reopen as draft' path is the
  //            canonical way to re-engage; sending on a lost bid is
  //            an explicit override)
  //   won    → 409 (the bid is already accepted; there's no "send to
  //            customer" semantics here — see the bid popup's
  //            bid-state-aware matrix for the "won" actions)
  if (bid.status !== 'draft' && bid.status !== 'sent' && bid.status !== 'viewed' && bid.status !== 'lost') {
    return c.json(
      {
        error: 'not_sendable',
        message: `Bids in '${bid.status}' status cannot be sent. Reopen as draft first.`,
      },
      409
    );
  }
  if (!bid.customerId) {
    return c.json(
      { error: 'no_customer', message: 'Add a customer to the bid before sending.' },
      400
    );
  }

  // 3. Load the customer.
  const customerRows = await db
    .select()
    .from(schema.customers)
    .where(eq(schema.customers.id, bid.customerId))
    .limit(1);
  if (customerRows.length === 0 || !customerRows[0]!.contactEmail) {
    return c.json(
      { error: 'customer_no_email', message: 'The customer has no contact email on file.' },
      400
    );
  }
  const customer = customerRows[0]!;

  // 4. Load the org (for tier + name + emailFrom).
  const orgRow = await db
    .select({
      tier: schema.organizations.tier,
      name: schema.organizations.name,
      emailFrom: schema.organizations.emailFrom,
      mailSlug: schema.organizations.mailSlug,
    })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, org.id))
    .limit(1);
  const tier = (orgRow[0]?.tier ?? 'free') as 'free' | 'solo' | 'pro' | 'business' | 'corporate';
  const orgName = orgRow[0]?.name ?? 'Tidy';
  // v2 M2+ H8.3 (2026-08-17) — the per-org emailFrom resolution
  // (Path 1 of the multi-tenant email architecture, DESIGN.md
  // §10a). The same resolver is used in lost-bids-api.ts. The
  // shared `compose()` helper accepts the resolved fromAddress
  // as a string; the call site does the resolution.
  const orgResolved = resolveOrgFrom(
    { emailFrom: orgRow[0]?.emailFrom, mailSlug: orgRow[0]?.mailSlug, name: orgRow[0]?.name },
    c.env,
  );
  const orgEmailFrom = orgResolved?.from ?? null;

  // 5. All tiers: share-link + native e-sign path.
  //    As of 2026-08-11 the DocuSign placeholder is dropped — every
  //    tier uses the same share-link flow, with native e-sign on top
  //    (1 envelope per signed bid, see docs/PRICING-DECISION-LOG.md
  //    §3.2). The share-link page renders the PDF; the explicit
  //    "Sign this proposal" UI is a v2 enhancement. Free falls
  //    through to the same path so the operator gets a real share
  //    link and the customer gets a real view-tracked page.
  if (!bid.pdfR2Key) {
    return c.json(
      { error: 'no_pdf', message: 'Generate the PDF first.' },
      400
    );
  }

  // 7. Create a share token.
  const token = genShareToken();
  const tokenRowId = genShareToken();
  const now = Date.now();
  const expiresAt = now + SHARE_TOKEN_DEFAULT_EXPIRES_DAYS * 24 * 60 * 60 * 1000;
  await db.insert(schema.bidShareTokens).values({
    id: tokenRowId,
    bidId: id,
    orgId: org.id,
    token,
    expiresAt,
    viewCount: 0,
    label: null,
    createdBy: user.id,
    createdAt: new Date(now),
  });

  // 8. Build the public URL.
  const proto = c.req.header('x-forwarded-proto') ?? 'https';
  const host = c.req.header('host') ?? 'tidyhq.app';
  const shareUrl = `${proto}://${host}/share/${token}`;

  // 9. Compose a draft `outbound_emails` row for the H8 preview
  //    page. v2 M2+ H8.3 (2026-08-17) — the bid-send call site
  //    composes a draft + 302s the operator to the preview page.
  //    The operator reviews + edits + sends via the H8.2 polish's
  //    preview page (which delegates to the shared sendOutbound()
  //    helper).
  //
  //    v2 M2+ H8.4 (2026-08-18) — the 302 destination is
  //    tier-aware. Pro+ orgs get the full preview page; Free + Solo
  //    orgs get the slim confirm page. The helper lives in
  //    `lib/outbound-actions.ts` (single source of truth).
  //
  //    The fromAddress is the per-org emailFrom (or env.RESEND_FROM
  //    as fallback). The call site resolves it inline (per
  //    DESIGN.md §10a) — the shared `compose()` helper just
  //    accepts a string.
  const fromAddress = orgEmailFrom ?? c.env.RESEND_FROM ?? 'Tidy <hello@tidyhq.app>';
  const composeResult = await compose(
    { db, env: c.env, orgId: org.id, userId: user.id },
    {
      template: 'bidSent',
      toAddress: customer.contactEmail!,
      fromAddress,
      variables: {
        customerName: customer.contactName ?? customer.name,
        bidTitle: bid.title,
        totalCents: bid.totalCents,
        visitsPerMonth: bid.visitsPerMonth,
        shareUrl,
        fromOperatorName: user.name,
        fromOrgName: orgName,
      },
      // v2 M2+ H8.3.x polish (2026-08-17) — the post-send hook
      // spec. The preview page's send handler reads this AFTER
      // `sendOutbound()` succeeds + fires the `flipBidStatus`
      // hook (registered in `lib/outbound-hooks-bid-send.ts`).
      // The hook flips the bid status to 'sent' + writes the
      // `bid_sent` usage event. This replaces the H8.3 v1
      // inline status flip (which fired before the 302).
      metadata: {
        __postSend: {
          type: 'flipBidStatus',
          bidId: id,
          shareTokenId: tokenRowId,
        },
      },
    },
  );
  if (!composeResult.ok) {
    return c.json(
      { error: composeResult.error, message: composeResult.message },
      composeResult.error === 'unknown_template' ? 400 : 500,
    );
  }
  // `composeResult.id` is the new draft id. The 302 takes the
  // operator to the preview page.
  const draftId = composeResult.id;

  // 10. v2 M2+ H8.3.x polish — the bid status flip + the
  //     `bid_sent` usage event are no longer inline. They're
  //     fired by the `flipBidStatus` post-send hook from the
  //     preview page's send handler (AFTER the email is
  //     sent, not before). If the operator cancels on the
  //     preview, the hook never fires — the bid stays in
  //     its current state (the v1 limitation is fixed).
  //     See §7.10 of DB-HARDEN.md.

  // 11. Read back the bid (for the response payload, if any).
  //     v2 M2+ H8.3 (2026-08-17) — we no longer return the bid in
  //     the response. The call site now 302s to the H8.2 polish's
  //     preview page, which renders the draft + handles the
  //     send/cancel/save-draft actions. The UI that called this
  //     endpoint follows the 302 to the preview page.
  const updated = await queryByOrg(db, schema.bids, org.id).where(and(eq(schema.bids.orgId, org.id), eq(schema.bids.id, id))).limit(1);
  const lineRows = await db.select().from(schema.bidLineItems).where(eq(schema.bidLineItems.bidId, id));
  lineRows.sort((a, b) => a.sortOrder - b.sortOrder);

  // 12. Redirect to the H8.2 polish's preview page. The operator
  //     reviews + edits + sends via the preview page. 303 is the
  //     standard for POST-redirect-GET (prevents form resubmission
  //     on browser back).
  return c.redirect(outboundNextPage(tier, draftId), 303);
});

// =============================================================================
// POST /api/bids/:id/duplicate — clone a bid as a new draft.
// =============================================================================
bids.post('/:id/duplicate', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  const source = await db
    .select()
    .from(schema.bids)
    .where(and(eq(schema.bids.id, id), eq(schema.bids.orgId, org.id)))
    .limit(1);
  if (source.length === 0) return c.json({ error: 'not_found' }, 404);
  const sourceBid = source[0]!;

  const sourceLines = await db
    .select()
    .from(schema.bidLineItems)
    .where(eq(schema.bidLineItems.bidId, id));
  sourceLines.sort((a, b) => a.sortOrder - b.sortOrder);

  const newId = generateId();
  const now = new Date();
  await db.insert(schema.bids).values({
    id: newId,
    orgId: org.id,
    customerId: sourceBid.customerId,
    prospectId: sourceBid.prospectId,
    buildingId: sourceBid.buildingId,
    priceProfileId: sourceBid.priceProfileId,
    title: `${sourceBid.title} (copy)`,
    status: 'draft',
    totalCents: sourceBid.totalCents,
    // H7d.10 (2026-08-16) — copy the source's tax profile verbatim.
    // The duplicate is meant to be a clone, not a fresh proposal.
    subtotalCents: sourceBid.subtotalCents,
    taxCents: sourceBid.taxCents,
    taxRateBps: sourceBid.taxRateBps,
    followUpCount: 0,
    createdAt: now,
    updatedAt: now,
  });

  if (sourceLines.length > 0) {
    await db.insert(schema.bidLineItems).values(
      sourceLines.map((li) => ({
        id: generateId(),
        bidId: newId,
        areaId: li.areaId,
        description: li.description,
        task: li.task,
        sqft: li.sqft,
        hoursX100: li.hoursX100,
        rateCentsPerHour: li.rateCentsPerHour,
        totalCents: li.totalCents,
        sortOrder: li.sortOrder,
      }))
    );
  }

  const newBid = await queryByOrg(db, schema.bids, org.id).where(and(eq(schema.bids.orgId, org.id), eq(schema.bids.id, newId))).limit(1);
  const newLines = await db.select().from(schema.bidLineItems).where(eq(schema.bidLineItems.bidId, newId));
  newLines.sort((a, b) => a.sortOrder - b.sortOrder);

  // Instrument: bid_created (week 7).
  await recordEvent(c.env.DB, {
    orgId: org.id,
    userId: c.get('user').id,
    type: 'bid_created',
  });

  return c.json({ bid: serializeBid(newBid[0]!, newLines) }, 201);
});

// =============================================================================
// POST /api/bids/:id/pdf — generate the proposal PDF and save it to R2.
// GET  /api/bids/:id/pdf — fetch the saved PDF (binary stream).
// =============================================================================
// Week 6 (v1) behavior:
//   - The PDF is rendered on demand and stored at `bids/{id}/proposal.pdf`.
//   - We re-render on every POST (idempotent — same input = same output
//     except for the date). Re-rendering on POST is simpler than checking
//     staleness, and the renderer is fast (~50-100ms).
//   - GET serves the file from R2. 404 if no PDF has been generated yet.
//   - The bid detail page should call POST first (to generate), then GET
//     (or just include a "Download" link that calls GET).
//   - The bids.pdfR2Key column stores the R2 object key for tracking.
//
// Free-tier awareness: R2 is free up to 10GB-month. PDFs are ~50-200KB
// each; even 100K bids = 5-20GB. v1 won't come close to the limit.

/** Render the PDF for a bid, given the loaded bid + line items + org context. */
async function renderBidPdf(
  c: { env: AppContext['Bindings']; get: AppContext['Variables'] extends never ? never : (k: 'org') => { id: string } },
  bid: typeof schema.bids.$inferSelect,
  lineItems: Array<typeof schema.bidLineItems.$inferSelect>
): Promise<string> {
  // v0.11.14 hotfix — switched from @react-pdf/renderer (Yoga WASM,
  // blocked in Workers) to HTML rendering. See pdf-html.ts + AGENTS.md
  // rule #13. The v5 design work is preserved in pdf-v5.tsx.
  const { renderBidProposalHTMLFromV3 } = await import('../lib/pdf-html');

  // Load the org (for "prepared by" header).
  const db = getDb(c.env.DB);
  const orgRows = await db
    .select({ id: schema.organizations.id, name: schema.organizations.name })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, bid.orgId))
    .limit(1);
  const org = orgRows[0];

  // Load the customer (optional).
  let customer: { name: string; contactName?: string; address?: string; contactEmail?: string; contactPhone?: string } | undefined;
  if (bid.customerId) {
    const c2 = await db
      .select()
      .from(schema.customers)
      .where(eq(schema.customers.id, bid.customerId))
      .limit(1);
    if (c2[0]) {
      customer = {
        name: c2[0].name,
        contactName: c2[0].contactName ?? undefined,
        address: c2[0].address ?? undefined,
        contactEmail: c2[0].contactEmail ?? undefined,
        contactPhone: c2[0].contactPhone ?? undefined,
      };
    }
  }

  // Load the building (optional).
  let building: { name: string; address?: string; sqft?: number; numRooms?: number; segment?: 'commercial' | 'residential' } | undefined;
  if (bid.buildingId) {
    const b2 = await db
      .select()
      .from(schema.buildings)
      .where(eq(schema.buildings.id, bid.buildingId))
      .limit(1);
    if (b2[0]) {
      building = {
        name: b2[0].name,
        address: b2[0].address ?? undefined,
        sqft: b2[0].sqft ?? undefined,
        numRooms: b2[0].numRooms ?? undefined,
        segment: b2[0].segment as 'commercial' | 'residential' | undefined,
      };
    }
  }

  // Load the profile (for the summary block).
  let profile: { name: string; wagePerHourCents: number; overheadPct: number; profitPct: number; consumablesPerSqftCents: number } | undefined;
  if (bid.priceProfileId) {
    const p = await db
      .select()
      .from(schema.priceProfiles)
      .where(eq(schema.priceProfiles.id, bid.priceProfileId))
      .limit(1);
    if (p[0]) {
      profile = {
        name: p[0].name,
        wagePerHourCents: p[0].wagePerHourCents,
        overheadPct: p[0].overheadPct,
        profitPct: p[0].profitPct,
        consumablesPerSqftCents: p[0].consumablesPerSqftCents,
      };
    }
  }

  // For v1, the schema doesn't store the calculation breakdown — we have
  // the per-visit total + per-line-item totals. We re-run the calculator
  // here against the cached line items to get the full breakdown. This is
  // safe because line items are denormalized snapshots.
  let subtotals = {
    laborCents: 0, consumablesCents: 0, overheadCents: 0, profitCents: 0,
    perVisitCents: bid.totalCents, monthlyCents: bid.totalCents,
  };
  if (profile && lineItems.length > 0) {
    // Compute labor + consumables from line items.
    let laborCents = 0;
    let consumablesCents = 0;
    for (const li of lineItems) {
      // li.totalCents includes both labor + consumables for that area.
      // We need to split: hoursX100 / 100 * rate = labor; sqft * consumables / sqft = consumables.
      const hours = li.hoursX100 / 100;
      const labor = Math.round(hours * li.rateCentsPerHour);
      const consumables = li.totalCents - labor;
      laborCents += labor;
      consumablesCents += consumables;
    }
    const sub = laborCents + consumablesCents;
    const overheadCents = Math.round((sub * profile.overheadPct) / 100);
    const profitCents = Math.round(((sub + overheadCents) * profile.profitPct) / 100);
    const perVisit = sub + overheadCents + profitCents;
    subtotals = {
      laborCents, consumablesCents, overheadCents, profitCents,
      perVisitCents: perVisit,
      monthlyCents: perVisit * (bid.visitsPerMonth ?? 1),
    };
  }

  return renderBidProposalHTMLFromV3({
    title: bid.title,
    coverSubtitle: bid.coverSubtitle,
    proposalDate: new Date().toISOString(),
    preparedBy: {
      name: org?.name ?? 'Tidy',
    },
    customer,
    building,
    profile: profile ?? { name: 'Default', wagePerHourCents: 0, overheadPct: 0, profitPct: 0, consumablesPerSqftCents: 0 },
    visitsPerMonth: bid.visitsPerMonth ?? 1,
    lineItems: lineItems.map((li) => ({
      description: li.description,
      task: li.task ?? 'general',
      sqft: li.sqft,
      hoursX100: li.hoursX100,
      rateCentsPerHour: li.rateCentsPerHour,
      totalCents: li.totalCents,
      count: li.count,
      freq: li.freq,
    })),
    subtotals,
    taxCents: bid.taxCents,
    taxRateBps: bid.taxRateBps,
  });
}

/**
 * Parse the JSON-encoded showSubCategories column. Returns the
 * validated array, or undefined if the column is NULL/invalid (the
 * renderer then falls back to all four).
 */
function parseShowSubCategories(
  raw: string | null | undefined
): ShowSubCategory[] | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return undefined;
    const valid: ShowSubCategory[] = [];
    for (const v of parsed) {
      if (typeof v === 'string' && (SHOW_SUB_CATEGORIES as readonly string[]).includes(v)) {
        valid.push(v as ShowSubCategory);
      }
    }
    return valid.length > 0 ? valid : undefined;
  } catch {
    return undefined;
  }
}

bids.post('/:id/pdf', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  const existing = await db
    .select()
    .from(schema.bids)
    .where(and(eq(schema.bids.id, id), eq(schema.bids.orgId, org.id)))
    .limit(1);
  if (existing.length === 0) return c.json({ error: 'not_found' }, 404);

  const lineItems = await db
    .select()
    .from(schema.bidLineItems)
    .where(eq(schema.bidLineItems.bidId, id));
  lineItems.sort((a, b) => a.sortOrder - b.sortOrder);

  if (lineItems.length === 0) {
    return c.json({ error: 'no_line_items', message: 'Add areas before generating a PDF.' }, 400);
  }

  // Render.
  const html = await renderBidPdf(c, existing[0]!, lineItems);

  // Save to R2.
  if (!c.env.TIDY_ASSETS) {
    return c.json({ error: 'r2_not_configured', message: 'R2 binding TIDY_ASSETS is not configured.' }, 500);
  }
  const key = `bids/${id}/proposal.html`;
  await c.env.TIDY_ASSETS.put(key, html, {
    httpMetadata: {
      contentType: 'text/html; charset=utf-8',
      contentDisposition: `inline; filename="tidy-proposal-${id}.html"`,
    },
    customMetadata: {
      bidId: id,
      orgId: org.id,
      generatedAt: new Date().toISOString(),
    },
  });

  // Update the bid row.
  await db
    .update(schema.bids)
    .set({ pdfR2Key: key, updatedAt: new Date() })
    .where(eq(schema.bids.id, id));

  // Instrument: bid_pdf_generated (week 7).
  await recordEvent(c.env.DB, {
    orgId: org.id,
    userId: c.get('user').id,
    type: 'bid_pdf_generated',
  });

  return c.json({
    ok: true,
    pdfR2Key: key,
    sizeBytes: html.length,
    downloadUrl: `/api/bids/${id}/pdf`,
  });
});

bids.get('/:id/pdf', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  const existing = await db
    .select({ pdfR2Key: schema.bids.pdfR2Key })
    .from(schema.bids)
    .where(and(eq(schema.bids.id, id), eq(schema.bids.orgId, org.id)))
    .limit(1);
  if (existing.length === 0) return c.json({ error: 'not_found' }, 404);

  const key = existing[0]!.pdfR2Key;
  if (!key) return c.json({ error: 'no_pdf', message: 'Generate the PDF first via POST /api/bids/:id/pdf.' }, 404);

  if (!c.env.TIDY_ASSETS) {
    return c.json({ error: 'r2_not_configured' }, 500);
  }
  const obj = await c.env.TIDY_ASSETS.get(key);
  if (!obj) {
    return c.json({ error: 'pdf_missing', message: 'The PDF is referenced but not in R2. Regenerate it.' }, 404);
  }

  // Return the HTML with proper headers. v0.11.14 hotfix — the
  // stored blob is HTML (TidySuite proposal/invoice rendered as a
  // self-contained page), not binary PDF. The browser renders it
  // directly; the user can use the "Print to PDF" button to save
  // a real PDF locally.
  const headers = new Headers();
  headers.set('Content-Type', obj.httpMetadata?.contentType ?? 'text/html; charset=utf-8');
  const disposition = obj.httpMetadata?.contentDisposition ?? `inline; filename="tidy-proposal-${id}.html"`;
  headers.set('Content-Disposition', disposition);
  headers.set('Cache-Control', 'private, max-age=60');
  return new Response(obj.body, { headers });
});

// =============================================================================
// Share-token endpoints (week 6+ polish).
// =============================================================================
// v1 lets the operator share the PDF with a customer via a signed link
// (no Resend binding required — the operator picks the channel: email,
// text, Slack, etc.). Tokens are 64-hex (32 random bytes), scoped to a
// single bid, default 30-day expiry, revocable. Public GET lives in
// src/routes/share.ts so it can be unauthenticated.

import { generateToken as genShareToken } from './share';

/** Default expiry for share tokens (30 days from creation). */
const SHARE_TOKEN_DEFAULT_EXPIRES_DAYS = 30;

bids.post('/:id/share', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const user = c.get('user');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  // Verify the bid belongs to the org and has a generated PDF.
  const bidRows = await db
    .select({ id: schema.bids.id, pdfR2Key: schema.bids.pdfR2Key, title: schema.bids.title })
    .from(schema.bids)
    .where(and(eq(schema.bids.id, id), eq(schema.bids.orgId, org.id)))
    .limit(1);
  if (bidRows.length === 0) return c.json({ error: 'not_found' }, 404);
  if (!bidRows[0]!.pdfR2Key) {
    return c.json({ error: 'no_pdf', message: 'Generate the PDF first.' }, 400);
  }

  // Parse optional body.
  const body = (await c.req.json().catch(() => ({}))) as { label?: string; expiresInDays?: number };
  const expiresInDays = body.expiresInDays ?? SHARE_TOKEN_DEFAULT_EXPIRES_DAYS;
  if (typeof expiresInDays !== 'number' || expiresInDays < 1 || expiresInDays > 365) {
    return c.json({ error: 'invalid_expiresInDays', message: 'expiresInDays must be 1-365.' }, 400);
  }
  const label = typeof body.label === 'string' ? body.label.slice(0, 100) : null;

  const token = genShareToken();
  const id2 = genShareToken(); // reuse helper for the row id (random + unguessable)
  const now = Date.now();
  const expiresAt = now + expiresInDays * 24 * 60 * 60 * 1000;

  await db.insert(schema.bidShareTokens).values({
    id: id2,
    bidId: id,
    orgId: org.id,
    token,
    expiresAt,
    viewCount: 0,
    label,
    createdBy: user.id,
    createdAt: new Date(now),
  });

  // Build the public URL.
  const proto = c.req.header('x-forwarded-proto') ?? 'https';
  const host = c.req.header('host') ?? 'tidyhq.app';
  const url = `${proto}://${host}/share/${token}`;

  // Instrument: bid_shared (week 7).
  await recordEvent(c.env.DB, {
    orgId: org.id,
    userId: c.get('user').id,
    type: 'bid_shared',
    metadata: { tokenId: id2, expiresInDays },
  });

  return c.json(
    {
      token: id2,
      shareUrl: url,
      tokenValue: token,
      expiresAt,
      expiresInDays,
      label,
    },
    201
  );
});

bids.get('/:id/share', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  const rows = await db
    .select()
    .from(schema.bidShareTokens)
    .where(and(eq(schema.bidShareTokens.bidId, id), eq(schema.bidShareTokens.orgId, org.id)))
    .orderBy(sql`${schema.bidShareTokens.createdAt} DESC`);

  return c.json({
    shares: rows.map((r) => ({
      id: r.id,
      token: r.token,
      shareUrl: `${c.req.header('x-forwarded-proto') ?? 'https'}://${c.req.header('host') ?? 'tidyhq.app'}/share/${r.token}`,
      label: r.label,
      expiresAt: r.expiresAt,
      lastViewedAt: r.lastViewedAt,
      viewCount: r.viewCount,
      revokedAt: r.revokedAt,
      createdAt: r.createdAt instanceof Date ? r.createdAt.toISOString() : r.createdAt,
    })),
  });
});

bids.delete('/:id/share/:tokenId', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  const tokenId = c.req.param('tokenId');
  if (!id || !tokenId) return c.json({ error: 'missing_id' }, 400);

  // Revoke (soft delete) the token if it belongs to this org's bid.
  const result = await db
    .update(schema.bidShareTokens)
    .set({ revokedAt: Date.now() })
    .where(
      and(
        eq(schema.bidShareTokens.id, tokenId),
        eq(schema.bidShareTokens.bidId, id),
        eq(schema.bidShareTokens.orgId, org.id)
      )
    )
    .returning({ id: schema.bidShareTokens.id });
  if (result.length === 0) return c.json({ error: 'not_found' }, 404);
  return c.json({ ok: true });
});

// =============================================================================
// POST /api/bids/:id/schedule — the "Move to schedule" action (M3.5 PR 2)
//
// M3.5 PR 2 (2026-08-19) — converts a won bid into a customer + a
// contract + a schedule entry. The popup exposes the action on won
// bids only (per the bid-state-aware matrix from PR 1).
//
// Body shape:
//   {
//     startAt: number,           // epoch ms (UTC). The schedule entry's start_at.
//     endAt: number,             // epoch ms (UTC). The schedule entry's end_at.
//     // crewUserId defaults to the operator who clicked the button
//     // (the "lead by default"). The dispatch dnd (PR 3) reassigns
//     // via the same PATCH /api/schedule/entries/:id endpoint that
//     // the dispatch page uses.
//   }
//
// What the route does, in order:
//   1. Load the bid + verify it's 'won' (the only sendable state for
//      this action; the matrix gates this on the client too).
//   2. Load the building (required) — the schedule entry needs a
//      buildingId. The bid must have a buildingId set; without it,
//      return 400 (the operator should attach a building first).
//   3. Call convertProspectToCustomer() with wonBidId=bid.id. This is
//      the auto-convert path: it creates the customer + re-points
//      the bid + auto-creates the contract (per PR4.4). The bid
//      already has a prospectId (won bids are always linked to a
//      prospect pre-PR1).
//   4. Create the schedule_entries row. crewUserId = the operator
//      (the "lead by default"). crewId = null (no crew assignment
//      yet — the dispatch dnd sets it).
//   5. Return { scheduleEntryId, customerId, contractId, startAt, endAt }
//      so the popup can close + the source card can refresh.
//
// Error model:
//   - 400 not_won: the bid is not in 'won' status. The client
//     shouldn't have surfaced the action — but we enforce it
//     server-side anyway. The popup will just close + show the
//     error toast.
//   - 400 no_building: the bid has no buildingId. The operator
//     should attach a building first (the bid detail page's
//     Quick Edit panel).
//   - 400 no_prospect: the bid has no prospectId. Won bids
//     always have a prospectId (you can't win a bid without a
//     prospect), but we guard anyway.
//   - 409 customer_already_exists: the prospect was already
//     converted previously. The convertProspectToCustomer helper
//     returns { kind: 'already_won' } in this case. We surface
//     it as 409 so the client can show the right message.
//   - 422 invalid_window: endAt <= startAt.
//
// Tier gate: requireTier('business') for the whole mounted `/api/bids`
// sub-app is acceptable (Business+ tier can hit any bi route). The
// dispatch + schedule routes are already Business+ tier-gated
// (per TIER-AUDIT.md Row 21). The bid-list + bid-create routes are
// available to all tiers (the Free/Solo tier keeps the bidding
// engine).
// =============================================================================

function validateScheduleBody(raw: unknown): { startAt: number; endAt: number } | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Body must be a JSON object' };
  const r = raw as Record<string, unknown>;
  if (typeof r.startAt !== 'number' || r.startAt <= 0 || !Number.isFinite(r.startAt)) {
    return { error: 'startAt must be a positive epoch ms number' };
  }
  if (typeof r.endAt !== 'number' || r.endAt <= 0 || !Number.isFinite(r.endAt)) {
    return { error: 'endAt must be a positive epoch ms number' };
  }
  if (r.endAt <= r.startAt) {
    return { error: 'endAt must be after startAt' };
  }
  // Reject windows longer than 24h (sanity check). The schedule table
  // doesn't enforce a max, but a 24h+ work shift is almost certainly
  // a unit error (forgot to set endAt to startAt + 2h).
  const maxMs = 24 * 60 * 60 * 1000;
  if (r.endAt - r.startAt > maxMs) {
    return { error: 'endAt must be within 24h of startAt' };
  }
  return { startAt: r.startAt, endAt: r.endAt };
}

bids.post('/:id/schedule', requireTier('business'), async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const user = c.get('user');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  // 1. Validate the body.
  const parsed = await parseJson(c, validateScheduleBody);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  // 2. Load the bid + verify it's 'won'.
  const bidRows = await db
    .select({
      id: schema.bids.id,
      orgId: schema.bids.orgId,
      title: schema.bids.title,
      status: schema.bids.status,
      customerId: schema.bids.customerId,
      prospectId: schema.bids.prospectId,
      buildingId: schema.bids.buildingId,
    })
    .from(schema.bids)
    .where(and(eq(schema.bids.id, id), eq(schema.bids.orgId, org.id)))
    .limit(1);
  if (bidRows.length === 0) return c.json({ error: 'not_found' }, 404);
  const bid = bidRows[0]!;
  if (bid.status !== 'won') {
    return c.json(
      { error: 'not_won', message: 'Only won bids can be moved to the schedule.' },
      400
    );
  }

  // 3. The bid needs a building (the schedule entry needs a buildingId).
  if (!bid.buildingId) {
    return c.json(
      { error: 'no_building', message: 'Add a building to the bid before scheduling.' },
      400
    );
  }

  // 4. The bid needs a prospect (the convertProspectToCustomer helper
  //    requires a prospect). Post-PR1, won bids always have either
  //    a customerId OR a prospectId. If the bid has a customerId
  //    already (the prospect was converted BEFORE this PR), the
  //    helper short-circuits — we just create the schedule entry.
  let createdCustomerId: string | null = null;
  let createdContractId: string | null = null;
  if (bid.prospectId && !bid.customerId) {
    const conversion = await convertProspectToCustomer(
      c.env,
      org.id,
      user.id,
      bid.prospectId,
      { wonBidId: bid.id }
    );
    if (!conversion.ok) {
      if (conversion.error.kind === 'already_won') {
        return c.json(
          { error: 'customer_already_exists', message: 'This prospect was already converted to a customer.' },
          409
        );
      }
      if (conversion.error.kind === 'lost_prospect') {
        return c.json(
          { error: 'prospect_lost', message: 'This prospect is marked as lost. Reopen as a prospect first.' },
          409
        );
      }
      return c.json({ error: 'conversion_failed', message: 'Failed to convert the prospect to a customer.' }, 500);
    }
    createdCustomerId = conversion.result.customer.id;
    // The new contract (if any) is in the result. The convertProspectToCustomer
    // helper only creates a contract when wonBidId is set (the auto-convert path —
    // our case). Empty array when the manual convert path was used.
    if (conversion.result.createdContractIds.length > 0) {
      createdContractId = conversion.result.createdContractIds[0]!;
    }
  }

  // 5. Create the schedule_entries row.
  const scheduleEntryId = generateId();
  const now = new Date();
  await db.insert(schema.scheduleEntries).values({
    id: scheduleEntryId,
    orgId: org.id,
    buildingId: bid.buildingId,
    // The "lead by default" is the operator who clicked the button.
    // The dispatch dnd will let the office reassign via the same
    // PATCH /api/schedule/entries/:id endpoint that the dispatch
    // page uses — the entry is unassigned as far as crewId is
    // concerned (the crewId field is nullable).
    crewUserId: user.id,
    startAt: new Date(body.startAt),
    endAt: new Date(body.endAt),
    status: 'scheduled',
    notes: null,
    // Link to the contract if we just created one (the auto-convert path).
    // For pre-existing customers (the bid already had a customerId),
    // there's no contract link — the bid is the only signal.
    contractId: createdContractId,
    recurringRuleId: null,
    crewId: null,
    createdAt: now,
    updatedAt: now,
  });

  // 6. Instrument: schedule_entry_created.
  await recordEvent(c.env.DB, {
    orgId: org.id,
    userId: user.id,
    type: 'schedule_entry_created',
    metadata: {
      source: 'bid_move_to_schedule',
      bidId: bid.id,
      buildingId: bid.buildingId,
      customerId: createdCustomerId,
      contractId: createdContractId,
    },
  });

  return c.json({
    ok: true,
    scheduleEntryId,
    customerId: createdCustomerId ?? bid.customerId,
    contractId: createdContractId,
    startAt: body.startAt,
    endAt: body.endAt,
  });
});

export default bids;
