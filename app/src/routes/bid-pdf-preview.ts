/**
 * /api/bids/pdf/preview — Stateless PDF preview for the Bid Generator
 * workspace (PR 1c, 2026-08-12).
 *
 * Unlike /api/bids/:id/pdf (which loads a SAVED bid from the DB), this
 * endpoint takes a JSON body of the form fields directly and returns
 * a rendered PDF. The workspace is a CREATE flow — at the time of
 * preview there is no saved bid yet, so a stateless preview is the
 * right shape.
 *
 * Body shape (all fields optional except where noted):
 *   {
 *     title?: string,
 *     coverSubtitle?: string | null,
 *     visitsPerMonth?: number,         // default 22
 *     profileId: string,               // required — the active price profile
 *     customerId?: string,             // optional — adds customer to PDF
 *     buildingId?: string,             // optional — adds building to PDF
 *     areas?: Array<{ name, sqft, task }>,   // default []
 *   }
 *
 * Response: application/pdf binary (or 4xx JSON on error).
 *
 * Caching (R2):
 *   - Cache key: pdf-preview/{sha256(canonicalJSON)}.pdf
 *   - Canonical JSON: sorted keys, nulls omitted, includes the
 *     RESOLVED values from DB (org name, profile fields, customer/
 *     building fields, area names) so the cache invalidates when
 *     any of those change.
 *   - On hit, return the cached object directly with
 *     `Cache-Control: public, max-age=31536000, immutable` (the URL
 *     is content-addressed; safe to cache forever).
 *   - On miss, render via renderBidProposal, upload to R2, return.
 *
 * Auth: requireAuth — the preview is workspace-internal, no public
 * access. The free tier has the preview enabled (per BID-GENERATOR.md
 * §6 "Live PDF preview" row — all tiers).
 *
 * Mount point: registered in src/index.ts at
 *   app.route('/api/bids/pdf/preview', bidPdfPreview)
 * which MUST be registered BEFORE `app.route('/api/bids', bids)`
 * (the latter contains `/:id/pdf` which would otherwise match
 * `pdf` as a bid id). Same route-order lesson as the chooser fix
 * (2026-08-12).
 */
import { Hono } from 'hono';
import { and, eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { requireAuth, type AppContext } from '../lib/auth-middleware';
import { calculateBid, type AreaInput, type PriceProfileInput } from '../lib/bidding/calculator';
// v0.11.14 hotfix (2026-08-26) — switched from v5 (react-pdf/renderer
// → Yoga WASM, blocked in Workers) to HTML rendering. The v5 design
// is preserved in `pdf-v5.tsx` as the design archive and remains
// runnable offline via `pnpm exec tsx scripts/render-v5-all.mjs`.
// The HTML renderer (`pdf-html.ts`) reproduces the same TidySuite
// design in a self-contained page; the user can print to PDF from
// the browser. See AGENTS.md rule #13.
import { renderBidProposalHTMLFromV3, type BidProposalHTMLInput } from '../lib/pdf-html';
import { computeBidTotals } from '../lib/bid-tax';

const bidPdfPreview = new Hono<AppContext>();

bidPdfPreview.use('*', requireAuth);

bidPdfPreview.post('/', async (c) => {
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
  const visitsPerMonth = Math.max(1, Math.min(100, parseInt(String(body.visitsPerMonth ?? '22'), 10) || 22));
  const profileId = typeof body.profileId === 'string' ? body.profileId : '';
  const customerId = typeof body.customerId === 'string' && body.customerId ? body.customerId : null;
  const buildingId = typeof body.buildingId === 'string' && body.buildingId ? body.buildingId : null;
  const rawAreas = Array.isArray(body.areas) ? body.areas : [];

  if (!profileId) {
    return c.json({ error: 'missing_profile', message: 'Pick a price profile first.' }, 400);
  }

  // ----- 2. Resolve DB entities (org-scoped) -----
  const db = getDb(c.env.DB);

  // Profile (required).
  const profileRows = await db
    .select()
    .from(schema.priceProfiles)
    .where(and(eq(schema.priceProfiles.id, profileId), eq(schema.priceProfiles.orgId, org.id)))
    .limit(1);
  if (profileRows.length === 0) {
    return c.json({ error: 'profile_not_found' }, 404);
  }
  const p = profileRows[0]!;

  // Org (for "prepared by" header).
  const orgRows = await db
    .select({ name: schema.organizations.name })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, org.id))
    .limit(1);
  const orgName = orgRows[0]?.name ?? 'Tidy';

  // Customer (optional).
  let customer: BidProposalHTMLInput['customer'] | undefined;
  if (customerId) {
    const c2 = await db
      .select()
      .from(schema.customers)
      .where(and(eq(schema.customers.id, customerId), eq(schema.customers.orgId, org.id)))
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

  // Building (optional).
  let building: BidProposalHTMLInput['building'] | undefined;
  if (buildingId) {
    const b2 = await db
      .select()
      .from(schema.buildings)
      .where(and(eq(schema.buildings.id, buildingId), eq(schema.buildings.orgId, org.id)))
      .limit(1);
    if (b2[0]) {
      building = {
        name: b2[0].name,
        address: b2[0].address ?? undefined,
        sqft: b2[0].sqft ?? undefined,
        numRooms: b2[0].numRooms ?? undefined,
        segment: (b2[0].segment as 'commercial' | 'residential' | null) ?? undefined,
      };
    }
  }

  // ----- 3. Sanitize areas -----
  const areas: AreaInput[] = rawAreas
    .filter((a): a is Record<string, unknown> => typeof a === 'object' && a !== null)
    .map((a) => ({
      name: typeof a.name === 'string' ? a.name.trim() : '',
      sqft: Math.max(0, parseInt(String(a.sqft ?? '0'), 10) || 0),
      task: typeof a.task === 'string' && a.task ? a.task : 'general',
    }))
    .filter((a) => a.name.length > 0);

  // ----- 4. Run the calculator -----
  const profileInput: PriceProfileInput = {
    wagePerHourCents: p.wagePerHourCents,
    overheadPct: p.overheadPct,
    profitPct: p.profitPct,
    productivity: p.productivity,
    consumablesPerSqftCents: p.consumablesPerSqftCents,
  };
  const calc = calculateBid({
    profile: profileInput,
    areas,
    visitsPerMonth,
  });

  // ----- 5. Build the renderer input -----
  // H7d.10 (2026-08-16) — preview the org's default tax rate on the
  // rendered proposal. The preview is "what the bid would look like
  // if I saved it now", so apply the same tax math the create flow
  // will. Operators see the tax breakdown in the live preview, not
  // just on the saved PDF.
  const previewTaxRows = await db
    .select({ defaultTaxRateBps: schema.organizations.defaultTaxRateBps })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, org.id))
    .limit(1);
  const previewTaxRateBps = previewTaxRows[0]?.defaultTaxRateBps ?? 0;
  const previewTotals = computeBidTotals(calc.subtotals.perVisitCents, previewTaxRateBps);
  const renderInput: BidProposalHTMLInput = {
    title: title || 'Cleaning Proposal',
    coverSubtitle,
    proposalDate: new Date().toISOString(),
    preparedBy: { name: orgName },
    customer,
    building,
    profile: {
      name: p.name,
      wagePerHourCents: p.wagePerHourCents,
      overheadPct: p.overheadPct,
      profitPct: p.profitPct,
      consumablesPerSqftCents: p.consumablesPerSqftCents,
    },
    visitsPerMonth,
    lineItems: calc.lineItems.map((li) => ({
      description: li.description,
      task: li.task,
      sqft: li.sqft,
      hoursX100: li.hoursX100,
      rateCentsPerHour: li.rateCentsPerHour,
      totalCents: li.totalCents,
      count: 1,
      freq: visitsPerMonth > 1 ? 'monthly' : 'per visit',
    })),
    subtotals: calc.subtotals,
    taxCents: previewTotals.taxCents,
    taxRateBps: previewTotals.taxCents > 0 ? previewTaxRateBps : 0,
  };

  // ----- 6. Build the canonical JSON for cache keying -----
  // Sort keys recursively, omit nulls, omit the preparedBy proposalDate
  // (the renderer fills it in at render-time).
  const canonical = {
    areas: areas.map((a) => ({ name: a.name, sqft: a.sqft, task: a.task })).sort((a, b) => a.name.localeCompare(b.name)),
    building: building
      ? {
          address: building.address ?? null,
          name: building.name,
          numRooms: building.numRooms ?? null,
          segment: building.segment ?? null,
          sqft: building.sqft ?? null,
        }
      : null,
    coverSubtitle,
    customer: customer
      ? {
          address: customer.address ?? null,
          contactEmail: customer.contactEmail ?? null,
          contactName: customer.contactName ?? null,
          contactPhone: customer.contactPhone ?? null,
          name: customer.name,
        }
      : null,
    orgName,
    profile: {
      consumablesPerSqftCents: p.consumablesPerSqftCents,
      name: p.name,
      overheadPct: p.overheadPct,
      productivity: Object.fromEntries(Object.entries(p.productivity).sort(([a], [b]) => a.localeCompare(b))),
      profitPct: p.profitPct,
      wagePerHourCents: p.wagePerHourCents,
    },
    title: title || 'Cleaning Proposal',
    visitsPerMonth,
  };
  const canonicalJson = JSON.stringify(canonical);

  // SHA-256 the canonical JSON for the cache key. Use Web Crypto (available
  // in Cloudflare Workers, Node 18+, and the test runner).
  const hashHex = await sha256Hex(canonicalJson);
  // v0.11.14 hotfix (2026-08-26) — cache key prefix changed from
  // `pdf-preview/` to `html-preview/`. The old `pdf-preview/*.pdf`
  // keys hold binary PDF blobs from the v0.11.14 v5 render that
  // deployed broken; new keys hold the HTML rendered by pdf-html.ts.
  // The old keys are orphaned and will expire via R2 lifecycle.
  const cacheKey = `html-preview/${hashHex}.html`;

  // ----- 7. R2 cache check -----
  if (c.env.TIDY_ASSETS) {
    const cached = await c.env.TIDY_ASSETS.get(cacheKey);
    if (cached) {
      const html = await cached.text();
      return htmlResponse(html, hashHex, true);
    }
  }

  // ----- 8. Render + cache -----
  const html = renderBidProposalHTMLFromV3(renderInput);

  if (c.env.TIDY_ASSETS) {
    // Best-effort upload. Don't fail the request if R2 is misbehaving.
    try {
      await c.env.TIDY_ASSETS.put(cacheKey, html, {
        httpMetadata: {
          contentType: 'text/html; charset=utf-8',
          contentDisposition: `inline; filename="tidy-preview.html"`,
          cacheControl: 'public, max-age=31536000, immutable',
        },
        customMetadata: {
          orgId: org.id,
          hash: hashHex,
          generatedAt: new Date().toISOString(),
        },
      });
    } catch (err) {
      console.error('[bid-pdf-preview] R2 upload failed:', err);
    }
  }

  return htmlResponse(html, hashHex, false);
});

function htmlResponse(html: string, hashHex: string, fromCache: boolean): Response {
  return new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store', // The preview endpoint is auth-gated; let the caller (browser) cache the blob URL.
      'X-Pdf-Hash': hashHex,
      'X-Pdf-Cache': fromCache ? 'HIT' : 'MISS',
    },
  });
}

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export default bidPdfPreview;
