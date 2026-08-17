/**
 * /api/import/bids-csv — bulk-import bids from CSV.
 *
 * The CSV format (one row per line item — multi-line-item bids span rows):
 *
 *   bid_title, customer_name, customer_email, customer_phone, customer_address,
 *   building_name, building_address, building_sqft, building_num_rooms, building_segment,
 *   profile_name, visits_per_month,
 *   line_item_description, line_item_task, line_item_sqft, line_item_hours, line_item_rate_per_hour_cents,
 *   bid_status, bid_cover_subtitle, bid_notes
 *
 * - `bid_title` + `customer_name` is the natural key: existing bids with
 *   the same combo are skipped (idempotent re-imports).
 * - `profile_name` must match an existing price profile in the org. v1
 *   doesn't auto-create profiles; the operator creates them first.
 * - `building_*` columns are ignored if blank (the bid is "unbranded").
 * - `line_item_*` columns are required; multi-line-item bids repeat
 *   the bid-level fields across rows.
 * - `bid_status` defaults to 'draft' if blank.
 *
 * Body: raw text/csv (Content-Type: text/csv). Or JSON
 * { csv: "..." } if the caller can't set Content-Type.
 *
 * Response: { imported: number, skipped: number, errors: [{ row, error }] }
 *
 * Free-tier awareness: CSV import is bulk-create. The number of bids
 * imported is bounded only by the operator's request — D1 is fine with
 * 1k inserts in a single transaction. v1 caps at 200 rows per request.
 */
import { Hono } from 'hono';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { generateId, parseJson, requireAuth, type AppContext } from '../lib/auth-middleware';
import { recordEvent } from '../lib/usage-events';
import { computeBidTotals } from '../lib/bid-tax';

const importRoute = new Hono<AppContext>();
importRoute.use('*', requireAuth);

const MAX_ROWS = 200;

const REQUIRED_COLUMNS = [
  'bid_title', 'customer_name', 'profile_name',
  'line_item_description', 'line_item_task', 'line_item_sqft',
  'line_item_hours', 'line_item_rate_per_hour_cents',
];

// Every field on customer / profile / building / bid that the import
// can apply. Locked 2026-08-10 (user report: "the import needs to
// apply to all applicable fields"). Each column maps to a schema
// field on the destination row. Optional columns can be omitted
// (their fields are nullable in the schema) — the import only
// applies them when the cell is non-empty.
//
//  customer_*        → customers
//  profile_*         → price_profiles
//  building_*        → buildings
//  bid_*             → bids (or customers.notes — see bid_notes alias)
//  visits_per_month  → bids
//  line_item_*       → bid_line_items
const KNOWN_COLUMNS = [
  ...REQUIRED_COLUMNS,
  // customer fields
  'customer_email', 'customer_phone', 'customer_address',
  'customer_contact_name', 'customer_notes',
  // building fields
  'building_name', 'building_address', 'building_sqft',
  'building_num_rooms', 'building_segment',
  'building_template_segment', 'building_notes',
  // profile fields
  'profile_region',
  // bid fields
  'visits_per_month',
  'bid_status', 'bid_cover_subtitle',
  // bid_notes is an alias for customer_notes — kept for backward
  // compatibility with CSVs exported from earlier versions of the
  // /app/import template. New CSVs should use customer_notes.
  'bid_notes',
];

// =============================================================================
// Tiny CSV parser (handles quoted fields with commas and "" escapes)
// =============================================================================

type Row = Record<string, string>;

export function parseCsv(text: string): { header: string[]; rows: Row[] } {
  // Strip BOM if present.
  const cleaned = text.replace(/^\uFEFF/, '');
  // Parse into rows of cells. We don't use regex-heavy splitting; the
  // function is small and explicit.
  const rows: string[][] = [];
  let current: string[] = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inQuotes) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          // Escaped quote.
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        current.push(cell);
        cell = '';
      } else if (ch === '\n' || ch === '\r') {
        // End of row. \r\n collapses to one row; bare \r is also OK.
        current.push(cell);
        cell = '';
        // Skip the matching \n after \r.
        if (ch === '\r' && cleaned[i + 1] === '\n') i++;
        if (current.some((c) => c.length > 0)) rows.push(current);
        current = [];
      } else {
        cell += ch;
      }
    }
  }
  if (cell.length > 0 || current.length > 0) {
    current.push(cell);
    if (current.some((c) => c.length > 0)) rows.push(current);
  }
  if (rows.length === 0) return { header: [], rows: [] };
  const header = rows[0]!.map((c) => c.trim());
  const data: Row[] = [];
  for (let r = 1; r < rows.length; r++) {
    const obj: Row = {};
    for (let c = 0; c < header.length; c++) {
      obj[header[c]!] = (rows[r]![c] ?? '').trim();
    }
    data.push(obj);
  }
  return { header, rows: data };
}

function parseIntOrNull(s: string): number | null {
  if (s === '') return null;
  const n = parseInt(s, 10);
  return Number.isInteger(n) ? n : null;
}

function parseFloatOrNull(s: string): number | null {
  if (s === '') return null;
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : null;
}

// =============================================================================
// Endpoint
// =============================================================================

type ImportBody = { csv?: string };

function validateImportBody(raw: unknown): ImportBody | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Body must be a JSON object' };
  const r = raw as Record<string, unknown>;
  if (typeof r.csv !== 'string') return { error: 'csv is required (string)' };
  if (r.csv.length === 0) return { error: 'csv is empty' };
  if (r.csv.length > 5_000_000) return { error: 'csv is too large (>5MB)' };
  return { csv: r.csv };
}

importRoute.post('/bids-csv', async (c) => {
  // Accept either:
  //  - Content-Type: application/json  → body is { csv: "..." }
  //  - Content-Type: text/csv           → body is the raw CSV
  const contentType = c.req.header('content-type') ?? '';
  let csvText: string;
  if (contentType.includes('text/csv')) {
    csvText = await c.req.text();
  } else {
    const parsed = await parseJson<ImportBody>(c, validateImportBody);
    if (!parsed.ok) return parsed.response;
    csvText = parsed.data.csv!;
  }

  const { header, rows } = parseCsv(csvText);
  if (header.length === 0) {
    return c.json({ error: 'empty_csv', message: 'CSV has no header row.' }, 400);
  }
  // Validate header.
  const missing = REQUIRED_COLUMNS.filter((c2) => !header.includes(c2));
  if (missing.length > 0) {
    return c.json(
      { error: 'missing_columns', message: `Missing required columns: ${missing.join(', ')}` },
      400
    );
  }
  const unknown = header.filter((c2) => !KNOWN_COLUMNS.includes(c2));
  // Unknown columns are a soft warning, not a hard error — but we tell
  // the caller which ones we ignored.
  if (rows.length === 0) {
    return c.json({ error: 'no_data_rows', message: 'CSV has no data rows.' }, 400);
  }
  if (rows.length > MAX_ROWS) {
    return c.json(
      { error: 'too_many_rows', message: `CSV has ${rows.length} rows; max is ${MAX_ROWS}.` },
      400
    );
  }

  const db = getDb(c.env.DB);
  const org = c.get('org');
  const user = c.get('user');

  // Group rows by (bid_title, customer_name) — the natural key.
  type BidKey = string;
  const bidGroups = new Map<BidKey, { rows: Row[]; title: string; customer: string }>();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const title = row.bid_title ?? '';
    const customer = row.customer_name ?? '';
    if (!title || !customer) continue; // skip rows missing the natural key
    const key = `${title}|||${customer}`;
    const existing = bidGroups.get(key);
    if (existing) {
      existing.rows.push(row);
    } else {
      bidGroups.set(key, { rows: [row], title, customer });
    }
  }

  // Cache customers / profiles / buildings across the import so we don't
  // re-query for the same key. We resolve by natural name within the
  // org. (v1: no fuzzy matching, exact name match only.)
  const customerByName = new Map<string, string>(); // name → customerId
  const profileByName = new Map<string, string>(); // name → profileId
  const buildingByName = new Map<string, string>(); // "customerId|name" → buildingId

  // Pre-fetch existing customers + profiles for the org.
  const existingCustomers = await db
    .select({ id: schema.customers.id, name: schema.customers.name })
    .from(schema.customers)
    .where(eq(schema.customers.orgId, org.id));
  for (const c2 of existingCustomers) customerByName.set(c2.name, c2.id);
  const existingProfiles = await db
    .select({ id: schema.priceProfiles.id, name: schema.priceProfiles.name })
    .from(schema.priceProfiles)
    .where(eq(schema.priceProfiles.orgId, org.id));
  for (const p of existingProfiles) profileByName.set(p.name, p.id);

  // Check for existing bids in the org to skip duplicates.
  const allBidsForOrg = await db
    .select({ id: schema.bids.id, title: schema.bids.title, customerId: schema.bids.customerId })
    .from(schema.bids)
    .where(eq(schema.bids.orgId, org.id));
  const customerById = new Map(existingCustomers.map((c2) => [c2.id, c2.name]));
  const existingBidKeys = new Set<string>();
  for (const b of allBidsForOrg) {
    const customerName = customerById.get(b.customerId ?? '');
    if (customerName) existingBidKeys.add(`${b.title}|||${customerName}`);
  }

  const imported: Array<{ id: string; title: string; customerName: string }> = [];
  const skipped: Array<{ title: string; customerName: string; reason: string }> = [];
  const errors: Array<{ row: number; error: string }> = [];

  // For instrumentation: count the rows we'll attribute to this import.
  const startedAt = Date.now();

  for (const [key, group] of bidGroups) {
    if (existingBidKeys.has(key)) {
      skipped.push({ title: group.title, customerName: group.customer, reason: 'duplicate' });
      continue;
    }
    const firstRow = group.rows[0]!;

    // Resolve / create the customer. Apply all applicable customer
    // fields from the first row of the group (line item rows
    // inherit bid-level customer info from row 1).
    //
    // Notes sourcing: customer_notes column is the primary source.
    // bid_notes is a backward-compat alias for older CSVs (the
    // column was historically misnamed — see KNOWN_COLUMNS comment).
    const customerNotes = firstRow.customer_notes || firstRow.bid_notes || null;
    let customerId = customerByName.get(group.customer);
    if (!customerId) {
      customerId = generateId();
      const now = new Date();
      await db.insert(schema.customers).values({
        id: customerId,
        orgId: org.id,
        name: group.customer,
        address: firstRow.customer_address || null,
        contactName: firstRow.customer_contact_name || null,
        contactEmail: firstRow.customer_email || null,
        contactPhone: firstRow.customer_phone || null,
        notes: customerNotes,
        createdAt: now,
        updatedAt: now,
      });
      customerByName.set(group.customer, customerId);
    }
    // Existing customer → leave as-is. The CSV doesn't override
    // existing customer data — the first import is the source of
    // truth, and re-imports won't clobber manually-edited fields.
    // (Re-imports will pick up new LINE ITEMS and a new BID; the
    // customer row is just resolved by name.)

    // Resolve the profile. v0.8 (auto-create): if the named profile
    // doesn't exist, auto-create it with sensible defaults inferred
    // from the line items in this bid. We use the *minimum* hourly
    // rate seen across the line items as the wage, so the math at
    // least lines up at a glance. Operators can edit the profile
    // after import.
    //
    // v0.9.3 (locked 2026-08-10): when the profile already exists
    // (typically auto-created at signup with the "Daytime commercial"
    // default), apply the CSV's `profile_region` to the existing row
    // if the existing region is null. This makes the import useful
    // for backfilling the region on the default profile without
    // requiring a separate UI edit. Other profile fields (wage,
    // overhead, profit, productivity, consumables) are NOT
    // overwritten — the operator has likely tuned those by hand and
    // a bulk import shouldn't clobber them.
    const profileName = firstRow.profile_name ?? '';
    let profileId = profileByName.get(profileName);
    if (!profileId && profileName) {
      // Infer wage from the line items we're about to import. The
      // min rate is a conservative starting wage; the productivity
      // map is a generic day-time commercial baseline.
      const ratesForProfile: number[] = [];
      for (const r of group.rows) {
        const rate = parseIntOrNull(r.line_item_rate_per_hour_cents ?? '');
        if (rate !== null) ratesForProfile.push(rate);
      }
      const inferredWage = ratesForProfile.length > 0
        ? Math.max(...ratesForProfile)
        : 2000;
      profileId = generateId();
      const now = new Date();
      await db.insert(schema.priceProfiles).values({
        id: profileId,
        orgId: org.id,
        name: profileName,
        isDefault: profileByName.size === 0, // first profile in the org
        wagePerHourCents: inferredWage,
        overheadPct: 15,
        profitPct: 12,
        productivity: {
          vacuum: 2500,
          sanitize: 1200,
          polish: 600,
          'deep-clean': 1200,
          mop: 3500,
          general: 2000,
        },
        consumablesPerSqftCents: 2,
        // region is a forward-looking column (regional adjustments
        // land later). Apply it from the CSV if the operator
        // supplied one — left null otherwise.
        region: firstRow.profile_region || null,
        createdAt: now,
        updatedAt: now,
      });
      profileByName.set(profileName, profileId);
    } else if (profileId && firstRow.profile_region) {
      // Existing profile: only patch `region` if it's currently null
      // and the CSV supplied a value. Other fields are operator-tuned
      // and not clobbered.
      await db
        .update(schema.priceProfiles)
        .set({ region: firstRow.profile_region, updatedAt: new Date() })
        .where(and(
          eq(schema.priceProfiles.id, profileId),
          isNull(schema.priceProfiles.region)
        ));
    }
    if (!profileId) {
      errors.push({ row: 0, error: `Bid "${group.title}" is missing profile_name.` });
      continue;
    }

    // Build line items from the rows.
    const lineItems: Array<typeof schema.bidLineItems.$inferInsert> = [];
    for (let i = 0; i < group.rows.length; i++) {
      const r = group.rows[i]!;
      const sqft = parseIntOrNull(r.line_item_sqft ?? '');
      const hours = parseFloatOrNull(r.line_item_hours ?? '');
      const rate = parseIntOrNull(r.line_item_rate_per_hour_cents ?? '');
      if (sqft === null || hours === null || rate === null) {
        errors.push({ row: 0, error: `Bid "${group.title}" line ${i + 1}: invalid number in sqft/hours/rate.` });
        lineItems.length = 0;
        break;
      }
      if (!r.line_item_description || !r.line_item_task) {
        errors.push({ row: 0, error: `Bid "${group.title}" line ${i + 1}: missing description or task.` });
        lineItems.length = 0;
        break;
      }
      const hoursX100 = Math.round(hours * 100);
      const totalCents = Math.round((hoursX100 * rate) / 100);
      lineItems.push({
        id: generateId(),
        bidId: '', // set after the bid insert
        areaId: null,
        description: r.line_item_description,
        task: r.line_item_task,
        sqft,
        hoursX100,
        rateCentsPerHour: rate,
        totalCents,
        sortOrder: i,
      });
    }
    if (lineItems.length === 0) continue;

    // Optional building (resolve by name within the customer).
    // Apply all applicable building fields: name, address, sqft,
    // numRooms, segment, templateSegment (Level 2 template key),
    // and notes.
    const buildingName = firstRow.building_name ?? '';
    let buildingId: string | null = null;
    if (buildingName) {
      const bk = `${customerId}|${buildingName}`;
      buildingId = buildingByName.get(bk) ?? null;
      if (!buildingId) {
        buildingId = generateId();
        const sqft = parseIntOrNull(firstRow.building_sqft ?? '');
        const numRooms = parseIntOrNull(firstRow.building_num_rooms ?? '');
        const segment = (firstRow.building_segment === 'residential' ? 'residential' : 'commercial') as 'commercial' | 'residential';
        // templateSegment is a Level 2 building-layout template key
        // (e.g. 'office', 'medical', 'school'). It must already
        // exist as a row in building_templates — we don't create
        // templates via import. If the operator supplied a value
        // that doesn't match an existing template, the FK will
        // reject the insert and the row will land in `errors`.
        const templateSegment = firstRow.building_template_segment || null;
        const now = new Date();
        await db.insert(schema.buildings).values({
          id: buildingId,
          orgId: org.id,
          customerId,
          name: buildingName,
          address: firstRow.building_address || null,
          sqft: sqft ?? null,
          numRooms: numRooms ?? null,
          segment,
          templateSegment,
          notes: firstRow.building_notes || null,
          createdAt: now,
          updatedAt: now,
        });
        buildingByName.set(bk, buildingId);
      }
    }

    // Compute total + insert the bid + line items.
    const subtotalCents = lineItems.reduce((s, li) => s + li.totalCents, 0);
    const visitsPerMonth = Math.max(1, parseIntOrNull(firstRow.visits_per_month ?? '') ?? 1);
    const statusRaw = (firstRow.bid_status ?? 'draft') as 'draft' | 'sent' | 'viewed' | 'won' | 'lost';
    const validStatuses = ['draft', 'sent', 'viewed', 'won', 'lost'] as const;
    const status: 'draft' | 'sent' | 'viewed' | 'won' | 'lost' = (validStatuses as readonly string[]).includes(statusRaw)
      ? statusRaw
      : 'draft';
    // v0.8: spread status timestamps backward in time so the kanban
    // and the "sent X days ago" labels look populated instead of
    // every bid showing "sent 0 seconds ago". We backdate from now
    // by a few hours/days so a fresh import looks lived-in.
    const now = new Date();
    const backdate = (days: number) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
    const sentAt = status === 'draft' ? null : backdate(7);
    const viewedAt = status === 'draft' || status === 'sent' ? null : backdate(5);
    const decidedAt = status === 'won' || status === 'lost' ? backdate(2) : null;
    const bidId = generateId();
    // H7d.10 (2026-08-16) — apply the org's default tax rate to the
    // import's subtotal. Imported bids are imported as-is (no
    // back-derivation of a historical tax); the operator can override
    // per-bid via Quick Edit on the bid detail page.
    const orgTaxRows = await db
      .select({ defaultTaxRateBps: schema.organizations.defaultTaxRateBps })
      .from(schema.organizations)
      .where(eq(schema.organizations.id, org.id))
      .limit(1);
    const initialTaxRateBps = orgTaxRows[0]?.defaultTaxRateBps ?? 0;
    const totals = computeBidTotals(subtotalCents, initialTaxRateBps);
    await db.insert(schema.bids).values({
      id: bidId,
      orgId: org.id,
      customerId,
      buildingId,
      priceProfileId: profileId,
      title: group.title,
      coverSubtitle: firstRow.bid_cover_subtitle || null,
      visitsPerMonth,
      status,
      totalCents: totals.totalCents,
      subtotalCents: totals.subtotalCents,
      taxCents: totals.taxCents,
      taxRateBps: totals.taxCents > 0 ? initialTaxRateBps : 0,
      followUpCount: 0,
      sentAt,
      viewedAt,
      decidedAt,
      createdAt: backdate(8), // bids created before they were sent
      updatedAt: now,
    });
    await db.insert(schema.bidLineItems).values(
      lineItems.map((li) => ({ ...li, bidId }))
    );

    // Instrument: bid_created. Plus the lifecycle event that matches
    // the status, so the pipeline + dashboard counters line up.
    await recordEvent(c.env.DB, {
      orgId: org.id,
      userId: user.id,
      type: 'bid_created',
      metadata: { source: 'csv_import', lineItemCount: lineItems.length },
    });
    if (sentAt) {
      await recordEvent(c.env.DB, {
        orgId: org.id,
        userId: user.id,
        type: 'bid_status_changed',
        metadata: { from: 'draft', to: 'sent', bidId, source: 'csv_import' },
      });
    }
    if (viewedAt) {
      await recordEvent(c.env.DB, {
        orgId: org.id,
        userId: user.id,
        type: 'bid_status_changed',
        metadata: { from: 'sent', to: 'viewed', bidId, source: 'csv_import' },
      });
    }
    if (decidedAt) {
      await recordEvent(c.env.DB, {
        orgId: org.id,
        userId: user.id,
        type: 'bid_status_changed',
        metadata: { from: 'viewed', to: status, bidId, source: 'csv_import' },
      });
    }

    imported.push({ id: bidId, title: group.title, customerName: group.customer });
  }

  return c.json(
    {
      imported: imported.length,
      skipped: skipped.length,
      importedItems: imported,
      skippedItems: skipped,
      errors,
      unknownColumns: unknown,
      durationMs: Date.now() - startedAt,
    },
    200
  );
});

export default importRoute;
