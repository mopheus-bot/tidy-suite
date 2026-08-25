/**
 * /api/scans — Scan photo CRUD (v2 M4 iOS Scanner Session 1, 2026-08-23).
 *
 * Per M4-IOS-AR-MOBILE.md §2.1: the crew snaps reference photos
 * during an AR scan (damage, stains, special instructions).
 * These attach to the building_measurement (NOT the schedule_entry,
 * because the scan is the unit of work, not the schedule entry).
 *
 * Routes:
 *   POST   /api/scans/:id/photos                    — initiate (create row + return proxy upload URL)
 *   PUT    /api/scans/:id/photos/:photoId/upload    — bytes upload to R2 (tidy-scans bucket)
 *   POST   /api/scans/:id/photos/:photoId/commit    — flip status to uploaded/failed
 *   GET    /api/scans/:id/photos                    — list photos for the measurement
 *   GET    /api/scans/:id/photos/:photoId/signed-url — Worker-proxy URL (R2 binding
 *                                                      doesn't expose S3-style signed URLs)
 *   GET    /api/scans/:id/photos/:photoId/bytes     — Worker-proxy bytes stream
 *   DELETE /api/scans/:id/photos/:photoId           — remove (DB + R2 + audit log)
 *
 * Pattern mirrors the M3.5 §1.4 job-photos flow in
 * routes/schedule.ts:840-1390. The only differences:
 *   1. The parent entity is `building_measurements` (NOT
 *      `schedule_entries`). The auth check confirms the
 *      measurement belongs to the org (via building_id
 *      JOIN through the buildings table — see getMeasurementOr404).
 *   2. The photo kinds are scan-specific:
 *      'before_scan' | 'during_scan' | 'after_scan' | 'detail'.
 *      job_photos uses 'before' | 'after' | 'other'.
 *   3. The R2 bucket is TIDY_SCANS (the new tidy-scans bucket),
 *      NOT TIDY_JOB_PHOTOS. Different lifecycle policy.
 *   4. Realtime event types are scan-specific:
 *      'scan_measurement_photo_added' / 'scan_measurement_photo_removed'.
 *      (Future polish — these events aren't wired to the realtime
 *       union yet. The web app's building detail page will subscribe
 *       to them in a follow-up PR to refresh the photo tiles live.)
 */
import { Hono } from 'hono';
import { and, asc, eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { generateId, parseJson, requireAuth, type AppContext } from '../lib/auth-middleware';
import { publishRealtimeEvent } from '../lib/realtime';
import type { Env } from '../lib/env';

const scanPhotos = new Hono<AppContext>();

scanPhotos.use('*', requireAuth);

// ----------------------------------------------------------------------------
// Constants + types
// ----------------------------------------------------------------------------

const SCAN_PHOTO_KINDS = ['before_scan', 'during_scan', 'after_scan', 'detail'] as const;
type ScanPhotoKind = (typeof SCAN_PHOTO_KINDS)[number];

const SCAN_PHOTO_STATUSES = ['pending', 'uploaded', 'failed'] as const;
type ScanPhotoStatus = (typeof SCAN_PHOTO_STATUSES)[number];

const ALLOWED_CONTENT_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/heic',
  'image/heif',
  'image/webp',
]);

// 25 MB cap — matches job_photos. Photos larger than this
// should use a presigned upload pattern (future polish). v1
// proxies through the Worker, so 25 MB is the practical cap
// for in-line uploads on the iOS app.
const MAX_PHOTO_BYTES = 25 * 1024 * 1024;

// 10 minutes from initiate to upload — matches job_photos. The
// iOS app's camera capture is fast (<5s), so 10 minutes is
// generous for any network glitch.
const UPLOAD_WINDOW_SECONDS = 10 * 60;

// 5 minutes for the signed URL TTL — same as job_photos. The
// client should fetch bytes within this window; the cache
// header sets the same TTL so the bytes are cached client-side
// too.
const SIGNED_URL_TTL_SECONDS = 5 * 60;

// ----------------------------------------------------------------------------
// Helpers
// ----------------------------------------------------------------------------

// Generate the canonical R2 key for a scan photo. Path-style:
//   {orgId}/{measurementId}/{photoId}.{ext}
// The extension is inferred from contentType.
function scanPhotoR2Key(orgId: string, measurementId: string, photoId: string, contentType: string): string {
  let ext = 'jpg';
  if (contentType === 'image/png') ext = 'png';
  else if (contentType === 'image/heic' || contentType === 'image/heif') ext = 'heic';
  else if (contentType === 'image/webp') ext = 'webp';
  return `${orgId}/${measurementId}/${photoId}.${ext}`;
}

// Verify the measurement belongs to the active org. Used by
// every photo endpoint as the first auth check. The measurement
// lookup joins through buildings so we can confirm the org
// boundary in one query (without a second roundtrip).
async function getMeasurementOr404(
  c: { get: (k: string) => unknown; env: Env },
  db: ReturnType<typeof getDb>,
  orgId: string,
  measurementId: string
) {
  const rows = await db
    .select({
      id: schema.buildingMeasurements.id,
      orgId: schema.buildingMeasurements.orgId,
      buildingId: schema.buildingMeasurements.buildingId,
    })
    .from(schema.buildingMeasurements)
    .where(
      and(
        eq(schema.buildingMeasurements.id, measurementId),
        eq(schema.buildingMeasurements.orgId, orgId)
      )
    )
    .limit(1);
  return rows[0] ?? null;
}

// ----------------------------------------------------------------------------
// POST /api/scans/:id/photos — initiate an upload
// ----------------------------------------------------------------------------

scanPhotos.post('/:id/photos', async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);
  const me = c.get('user');
  if (!me) return c.json({ error: 'unauthorized' }, 401);

  const measurementId = c.req.param('id');
  if (!measurementId) return c.json({ error: 'invalid_path', message: 'id is required' }, 400);

  const body = (await c.req.json().catch(() => null)) as
    | {
        kind?: string;
        capturedAt?: number;
        lat?: number | null;
        lng?: number | null;
        contentType?: string;
        sizeBytes?: number;
      }
    | null;
  if (!body) return c.json({ error: 'invalid_body' }, 400);

  // Validate kind
  if (!body.kind || !SCAN_PHOTO_KINDS.includes(body.kind as ScanPhotoKind)) {
    return c.json(
      { error: 'invalid_kind', message: `kind must be one of: ${SCAN_PHOTO_KINDS.join(', ')}` },
      400
    );
  }
  // Validate content type
  if (!body.contentType || !ALLOWED_CONTENT_TYPES.has(body.contentType)) {
    return c.json(
      {
        error: 'invalid_content_type',
        message: `contentType must be one of: ${Array.from(ALLOWED_CONTENT_TYPES).join(', ')}`,
      },
      400
    );
  }
  // Validate size (must be > 0 AND <= MAX_PHOTO_BYTES)
  if (
    typeof body.sizeBytes !== 'number' ||
    !Number.isFinite(body.sizeBytes) ||
    body.sizeBytes <= 0 ||
    body.sizeBytes > MAX_PHOTO_BYTES
  ) {
    return c.json(
      { error: 'invalid_size', message: `sizeBytes must be between 1 and ${MAX_PHOTO_BYTES}` },
      400
    );
  }
  // Validate capturedAt (unix ms)
  if (
    typeof body.capturedAt !== 'number' ||
    !Number.isFinite(body.capturedAt) ||
    body.capturedAt <= 0
  ) {
    return c.json({ error: 'invalid_captured_at', message: 'capturedAt must be a unix-ms timestamp' }, 400);
  }

  const db = getDb(c.env.DB);

  // Confirm the measurement belongs to this org.
  const measurement = await getMeasurementOr404(c, db, org.id, measurementId);
  if (!measurement) return c.json({ error: 'measurement_not_found' }, 404);

  const photoId = generateId();
  const r2Key = scanPhotoR2Key(org.id, measurementId, photoId, body.contentType);

  await db.insert(schema.scanPhotos).values({
    id: photoId,
    orgId: org.id,
    measurementId,
    kind: body.kind as ScanPhotoKind,
    r2Key,
    lat: body.lat ?? null,
    lng: body.lng ?? null,
    capturedAt: new Date(body.capturedAt),
    capturedByUserId: me.id,
    status: 'pending',
  });

  const expiresAt = Date.now() + UPLOAD_WINDOW_SECONDS * 1000;
  const uploadUrl = `/api/scans/${encodeURIComponent(measurementId)}/photos/${encodeURIComponent(photoId)}/upload`;

  return c.json(
    {
      ok: true,
      photoId,
      uploadUrl,
      expiresAt,
      contentType: body.contentType,
      sizeBytes: body.sizeBytes,
      r2Key,
    },
    201
  );
});

// ----------------------------------------------------------------------------
// PUT /api/scans/:id/photos/:photoId/upload — bytes upload to R2
// ----------------------------------------------------------------------------

scanPhotos.put('/:id/photos/:photoId/upload', async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);

  const measurementId = c.req.param('id');
  const photoId = c.req.param('photoId');
  if (!measurementId || !photoId) return c.json({ error: 'invalid_path' }, 400);

  const db = getDb(c.env.DB);
  const rows = await db
    .select()
    .from(schema.scanPhotos)
    .where(
      and(
        eq(schema.scanPhotos.id, photoId),
        eq(schema.scanPhotos.measurementId, measurementId),
        eq(schema.scanPhotos.orgId, org.id)
      )
    )
    .limit(1);
  const photo = rows[0];
  if (!photo) return c.json({ error: 'photo_not_found' }, 404);

  // Only allow upload of pending rows (already-uploaded = 409,
  // failed = the client can re-initiate a new row).
  if (photo.status !== 'pending') {
    return c.json(
      { error: 'invalid_state', message: `Cannot upload: photo is in ${photo.status} state.` },
      409
    );
  }

  // Read the body as raw bytes. Cloudflare Workers support
  // request.arrayBuffer() — the body is the raw image bytes.
  const ab = await c.req.arrayBuffer();
  const size = ab.byteLength;
  if (size <= 0) return c.json({ error: 'empty_body', message: 'Photo body is empty.' }, 400);
  if (size > MAX_PHOTO_BYTES) {
    return c.json({ error: 'too_large', message: `Photo size ${size} exceeds ${MAX_PHOTO_BYTES}.` }, 413);
  }

  // Validate the request Content-Type matches the row's expected
  // contentType. We don't strictly enforce because the client's
  // navigator may report a slightly different type, but we want
  // to catch obvious mismatches (e.g. text/html upload).
  const reqCt = c.req.header('content-type')?.split(';')[0]?.trim().toLowerCase();
  if (reqCt && !ALLOWED_CONTENT_TYPES.has(reqCt)) {
    return c.json(
      { error: 'invalid_content_type', message: `Unexpected content-type: ${reqCt}` },
      400
    );
  }

  // Upload to R2.
  const r2 = c.env.TIDY_SCANS;
  if (!r2) {
    return c.json(
      { error: 'r2_not_configured', message: 'TIDY_SCANS binding is not configured.' },
      500
    );
  }

  const contentType = reqCt ?? 'image/jpeg';
  await r2.put(photo.r2Key, ab, {
    httpMetadata: { contentType },
    customMetadata: {
      orgId: org.id,
      measurementId,
      photoId,
      kind: photo.kind,
    },
  });

  // Flip status to 'uploaded'.
  await db
    .update(schema.scanPhotos)
    .set({ status: 'uploaded' })
    .where(eq(schema.scanPhotos.id, photoId));

  return c.json({
    ok: true,
    photoId,
    r2Key: photo.r2Key,
    status: 'uploaded',
  }, 200);
});

// ----------------------------------------------------------------------------
// POST /api/scans/:id/photos/:photoId/commit — flip status
// ----------------------------------------------------------------------------
//
// Marks a pending upload as failed (the client tried the PUT
// and it failed) or confirms an upload the client already
// verified. Lets the building detail page show a retry button
// or refresh the photo tile.

scanPhotos.post('/:id/photos/:photoId/commit', async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);

  const measurementId = c.req.param('id');
  const photoId = c.req.param('photoId');
  if (!measurementId || !photoId) return c.json({ error: 'invalid_path' }, 400);

  const body = (await c.req.json().catch(() => null)) as { status?: string } | null;
  if (!body || (body.status !== 'uploaded' && body.status !== 'failed')) {
    return c.json(
      { error: 'invalid_status', message: 'status must be "uploaded" or "failed"' },
      400
    );
  }

  const db = getDb(c.env.DB);
  await db
    .update(schema.scanPhotos)
    .set({ status: body.status as ScanPhotoStatus })
    .where(
      and(
        eq(schema.scanPhotos.id, photoId),
        eq(schema.scanPhotos.measurementId, measurementId),
        eq(schema.scanPhotos.orgId, org.id)
      )
    );

  return c.json({ ok: true, photoId, status: body.status });
});

// ----------------------------------------------------------------------------
// GET /api/scans/:id/photos — list photos for a measurement
// ----------------------------------------------------------------------------

scanPhotos.get('/:id/photos', async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);

  const measurementId = c.req.param('id');
  if (!measurementId) return c.json({ error: 'invalid_path' }, 400);

  const db = getDb(c.env.DB);

  // Confirm the measurement belongs to this org.
  const measurement = await getMeasurementOr404(c, db, org.id, measurementId);
  if (!measurement) return c.json({ error: 'measurement_not_found' }, 404);

  const rows = await db
    .select({
      id: schema.scanPhotos.id,
      kind: schema.scanPhotos.kind,
      capturedAt: schema.scanPhotos.capturedAt,
      capturedByUserId: schema.scanPhotos.capturedByUserId,
      capturedByName: schema.user.name,
      lat: schema.scanPhotos.lat,
      lng: schema.scanPhotos.lng,
      status: schema.scanPhotos.status,
      r2Key: schema.scanPhotos.r2Key,
      createdAt: schema.scanPhotos.createdAt,
    })
    .from(schema.scanPhotos)
    .leftJoin(schema.user, eq(schema.user.id, schema.scanPhotos.capturedByUserId))
    .where(
      and(
        eq(schema.scanPhotos.measurementId, measurementId),
        eq(schema.scanPhotos.orgId, org.id)
      )
    )
    .orderBy(asc(schema.scanPhotos.capturedAt));

  // For uploaded photos, build a Worker-proxy URL that the
  // client can fetch the bytes from. R2's Workers binding
  // doesn't expose S3-style signed URLs — the supported
  // pattern is to route GETs through the Worker (which
  // enforces auth + org isolation) and stream the bytes
  // back. This is the same pattern as job_photos' /bytes.
  const photos: Array<{
    id: string;
    kind: ScanPhotoKind;
    capturedAt: number;
    capturedBy: { id: string | null; name: string | null };
    lat: number | null;
    lng: number | null;
    status: ScanPhotoStatus;
    signedUrl: string | null;
    expiresAt: number | null;
  }> = [];

  const expiresAt = Date.now() + SIGNED_URL_TTL_SECONDS * 1000;
  for (const r of rows) {
    let signedUrl: string | null = null;
    if (r.status === 'uploaded') {
      signedUrl = `/api/scans/${encodeURIComponent(measurementId)}/photos/${encodeURIComponent(r.id)}/bytes`;
    }
    photos.push({
      id: r.id,
      kind: r.kind as ScanPhotoKind,
      capturedAt: r.capturedAt instanceof Date ? r.capturedAt.getTime() : Number(r.capturedAt),
      capturedBy: { id: r.capturedByUserId, name: r.capturedByName },
      lat: r.lat,
      lng: r.lng,
      status: r.status as ScanPhotoStatus,
      signedUrl,
      expiresAt: signedUrl ? expiresAt : null,
    });
  }

  // Counts by kind — useful for the building detail page's
  // photo section badges.
  const counts = {
    before_scan: photos.filter((p) => p.kind === 'before_scan' && p.status === 'uploaded').length,
    during_scan: photos.filter((p) => p.kind === 'during_scan' && p.status === 'uploaded').length,
    after_scan: photos.filter((p) => p.kind === 'after_scan' && p.status === 'uploaded').length,
    detail: photos.filter((p) => p.kind === 'detail' && p.status === 'uploaded').length,
    totalUploaded: photos.filter((p) => p.status === 'uploaded').length,
  };

  return c.json({ ok: true, photos, counts });
});

// ----------------------------------------------------------------------------
// GET /api/scans/:id/photos/:photoId/signed-url — Worker-proxy URL
// ----------------------------------------------------------------------------

scanPhotos.get('/:id/photos/:photoId/signed-url', async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);

  const measurementId = c.req.param('id');
  const photoId = c.req.param('photoId');
  if (!measurementId || !photoId) return c.json({ error: 'invalid_path' }, 400);

  const db = getDb(c.env.DB);
  const rows = await db
    .select({
      id: schema.scanPhotos.id,
      r2Key: schema.scanPhotos.r2Key,
      status: schema.scanPhotos.status,
    })
    .from(schema.scanPhotos)
    .where(
      and(
        eq(schema.scanPhotos.id, photoId),
        eq(schema.scanPhotos.measurementId, measurementId),
        eq(schema.scanPhotos.orgId, org.id)
      )
    )
    .limit(1);
  const photo = rows[0];
  if (!photo) return c.json({ error: 'photo_not_found' }, 404);
  if (photo.status !== 'uploaded') {
    return c.json(
      { error: 'not_uploaded', message: `Photo is in ${photo.status} state — no URL yet.` },
      409
    );
  }

  // The R2 binding in Workers doesn't expose a direct signed-URL
  // method. The supported pattern: return a Worker-proxy URL
  // that fetches the bytes server-side.
  const photoUrl = `/api/scans/${encodeURIComponent(measurementId)}/photos/${encodeURIComponent(photoId)}/bytes`;
  return c.json({
    ok: true,
    photoId,
    url: photoUrl,
    expiresAt: Date.now() + SIGNED_URL_TTL_SECONDS * 1000,
  });
});

// ----------------------------------------------------------------------------
// GET /api/scans/:id/photos/:photoId/bytes — Worker-proxy bytes
// ----------------------------------------------------------------------------

scanPhotos.get('/:id/photos/:photoId/bytes', async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);

  const measurementId = c.req.param('id');
  const photoId = c.req.param('photoId');
  if (!measurementId || !photoId) return c.json({ error: 'invalid_path' }, 400);

  const db = getDb(c.env.DB);
  const rows = await db
    .select({
      id: schema.scanPhotos.id,
      r2Key: schema.scanPhotos.r2Key,
      status: schema.scanPhotos.status,
    })
    .from(schema.scanPhotos)
    .where(
      and(
        eq(schema.scanPhotos.id, photoId),
        eq(schema.scanPhotos.measurementId, measurementId),
        eq(schema.scanPhotos.orgId, org.id)
      )
    )
    .limit(1);
  const photo = rows[0];
  if (!photo) return c.json({ error: 'photo_not_found' }, 404);
  if (photo.status !== 'uploaded') {
    return c.json(
      { error: 'not_uploaded', message: `Photo is in ${photo.status} state — no bytes yet.` },
      409
    );
  }

  const r2 = c.env.TIDY_SCANS;
  if (!r2) return c.json({ error: 'r2_not_configured' }, 500);

  const obj = await r2.get(photo.r2Key);
  if (!obj) return c.json({ error: 'r2_object_not_found' }, 404);

  // Pass through the original content type + cache headers.
  const ct = obj.httpMetadata?.contentType ?? 'image/jpeg';
  return new Response(obj.body, {
    status: 200,
    headers: {
      'Content-Type': ct,
      'Cache-Control': `private, max-age=${SIGNED_URL_TTL_SECONDS}`,
    },
  });
});

// ----------------------------------------------------------------------------
// DELETE /api/scans/:id/photos/:photoId — remove photo
// ----------------------------------------------------------------------------

scanPhotos.delete('/:id/photos/:photoId', async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);

  const measurementId = c.req.param('id');
  const photoId = c.req.param('photoId');
  if (!measurementId || !photoId) return c.json({ error: 'invalid_path' }, 400);

  const db = getDb(c.env.DB);
  const rows = await db
    .select({
      id: schema.scanPhotos.id,
      r2Key: schema.scanPhotos.r2Key,
      kind: schema.scanPhotos.kind,
    })
    .from(schema.scanPhotos)
    .where(
      and(
        eq(schema.scanPhotos.id, photoId),
        eq(schema.scanPhotos.measurementId, measurementId),
        eq(schema.scanPhotos.orgId, org.id)
      )
    )
    .limit(1);
  const photo = rows[0];
  if (!photo) return c.json({ error: 'photo_not_found' }, 404);

  // Delete the row first (so a retry on R2 failure leaves the
  // row visible to the user — they can retry).
  await db.delete(schema.scanPhotos).where(eq(schema.scanPhotos.id, photoId));

  // Best-effort R2 delete. If the object is missing (orphan row),
  // the delete is a no-op in R2 — we don't fail the request.
  const r2 = c.env.TIDY_SCANS;
  if (r2) {
    try {
      await r2.delete(photo.r2Key);
    } catch {
      // Ignore — the DB row is gone; the R2 object will be
      // cleaned up by the next retention cron (future polish).
    }
  }

  // Audit log row.
  await db.insert(schema.auditLog).values({
    id: generateId(),
    orgId: org.id,
    actorId: c.get('user')?.id ?? null,
    action: 'scan_photo_deleted',
    targetType: 'scan_photo',
    targetId: photoId,
    metadata: { measurementId, r2Key: photo.r2Key, kind: photo.kind },
    createdAt: new Date(),
  });

  return c.json({ ok: true });
});

// IMPORTANT: Hono `route()` is a SNAPSHOT binding. All `scanPhotos.post/get/put/delete`
// calls above MUST happen BEFORE this line. Any registration added after
// this `export default` would be invisible at runtime. See
// AGENTS.md working rule #11 + v0.10.38 (the billing route composition fix)
// for the canonical reference.
export default scanPhotos;
