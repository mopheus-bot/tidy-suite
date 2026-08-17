/**
 * v2 M2+ H2f.2 (2026-08-16) — R2 helpers for SP photo upload + retrieval.
 *
 * Per DB-HARDEN.md §2.16.2 (H2f plan, locked 2026-08-16):
 *   SPs upload photos of a job (before/after cleaning,
 *   broken faucet, completed work). The photo bytes live
 *   in the TIDY_ASSETS R2 bucket; service_provider_photos
 *   is the metadata index.
 *
 * What lives here:
 *   - getSpPhotoKey(orgId, spId, photoId, filename) — build
 *     the canonical R2 key. The orgId prefix enables
 *     per-org lifecycle policies (delete all photos when
 *     an org is deleted — when bulk-delete lands, the
 *     R2 lifecycle rule can scope to `sp-photos/{orgId}/*`).
 *   - putPhoto(env, key, body, contentType) — thin wrapper
 *     over env.TIDY_ASSETS.put() with the httpMetadata.
 *     Mirrors the invoices.ts + bid-pdf-preview.ts pattern
 *     (each sets httpMetadata + customMetadata).
 *   - getPhotoUrl(env, photoId) — returns the public-facing
 *     URL the UI uses to <img src=> the photo. In v1 the
 *     TIDY_ASSETS bucket is private, so the URL points to
 *     the Worker's GET /api/sp/photos/:photoId/blob
 *     endpoint (not a raw R2.dev URL). The Worker does
 *     the scope check + streams the bytes.
 *
 * Why serve through the Worker (not a public R2 URL):
 *   - The TIDY_ASSETS bucket is private (it holds invoice
 *     PDFs + bid PDFs that aren't public-readable).
 *   - The existing pattern (invoices.ts, bid-pdf-preview.ts,
 *     share.ts) serves all binary assets through a Worker
 *     route: /api/invoices/:id/pdf, /api/bids/:id/pdf-preview,
 *     /api/share/:token. SP photos follow the same shape:
 *     /api/sp/photos/:id/blob.
 *   - A future "make this photo public" toggle would just
 *     flip getPhotoUrl to return the raw R2.dev URL — no
 *     schema change, no R2 lifecycle rule change.
 *
 * What does NOT live here:
 *   - The R2 binding access. The route handler passes
 *     env (typed as Env, where TIDY_ASSETS is optional)
 *     to putPhoto / getPhotoUrl. We don't import Env here
 *     to avoid a circular dep with lib/env.ts.
 *   - The DB row insert. The route handler does that
 *     after putPhoto returns.
 *
 * Hard size cap:
 *   The route handler enforces a 10MB max (MAX_PHOTO_BYTES).
 *   The plan's typical photo is 1-5MB; 10MB is a generous
 *   v1 cap that won't run into the 100MB Workers body
 *   limit. AR-grade photos (50-200MB) require pre-signed
 *   URLs (post-H2) — the `status='pending'` column is
 *   reserved for that future flow.
 */

const SP_PHOTO_PREFIX = 'sp-photos';

/**
 * Build the canonical R2 key for an SP photo.
 *
 * Pattern: `sp-photos/{orgId}/{spId}/{photoId}-{filename}`.
 * The orgId prefix enables per-org lifecycle policies.
 *
 * @param orgId     The org the SP belongs to (denormalized
 *                  on the service_provider_photos row).
 * @param spId      The SP who uploaded the photo.
 * @param photoId   The DB row ID (also the photo's R2 key suffix).
 * @param filename  The original filename from the upload.
 *                  Sanitized to remove path separators
 *                  (an SP uploading "../../etc/passwd" is
 *                  the threat model here). Optional —
 *                  a curl-based upload may not include one.
 */
export function getSpPhotoKey(
  orgId: string,
  spId: string,
  photoId: string,
  filename?: string | null
): string {
  const safe = sanitizeFilename(filename);
  return safe
    ? `${SP_PHOTO_PREFIX}/${orgId}/${spId}/${photoId}-${safe}`
    : `${SP_PHOTO_PREFIX}/${orgId}/${spId}/${photoId}`;
}

/**
 * Write a photo's bytes to R2.
 *
 * Sets httpMetadata.contentType so the Worker's blob
 * endpoint can return the right Content-Type header.
 * Sets customMetadata with the photoId + spId for
 * debugging (`wrangler r2 object get --props`).
 *
 * Throws if the binding is missing — the route handler
 * catches this and returns 500.
 */
export async function putPhoto(
  bucket: R2Bucket,
  key: string,
  body: ArrayBuffer | Uint8Array | ReadableStream,
  contentType: string | null,
  photoId: string,
  spId: string
): Promise<void> {
  await bucket.put(key, body, {
    httpMetadata: contentType ? { contentType } : undefined,
    customMetadata: {
      photoId,
      spId,
      uploadedAt: String(Date.now()),
    },
  });
}

/**
 * Read a photo's bytes from R2.
 *
 * Returns null if the binding is missing OR the object
 * doesn't exist. The route handler turns the null into
 * 404 (the metadata says the photo exists, but the bytes
 * are gone — typically because someone deleted the bucket).
 */
export async function getPhoto(
  bucket: R2Bucket | undefined,
  key: string
): Promise<R2ObjectBody | null> {
  if (!bucket) return null;
  return bucket.get(key);
}

/**
 * Return the URL the UI uses to <img src=> the photo.
 *
 * In v1 the bucket is private, so the URL points to the
 * Worker's /api/sp/photos/:photoId/blob endpoint. The
 * Worker does the scope check (SP session + org match)
 * and streams the bytes back with the right Content-Type.
 *
 * The endpoint is on the same origin as the page (Worker
 * routes are under tidyhq.app/api/*), so no CORS dance.
 */
export function getPhotoUrl(photoId: string): string {
  return `/api/sp/photos/${encodeURIComponent(photoId)}/blob`;
}

/**
 * Strip path separators + control chars from a filename.
 * Defense in depth: the route handler already rejects
 * filenames with `/` or `\` via the form parser, but a
 * direct R2.put() call with a malicious key would be
 * worse — this is the last line of defense.
 */
function sanitizeFilename(filename?: string | null): string | null {
  if (!filename) return null;
  // Strip the path + the control chars. Keep dots, dashes,
  // underscores, spaces, alphanumerics.
  const cleaned = filename
    .replace(/[\\/]/g, '_')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .trim();
  if (cleaned.length === 0) return null;
  // Cap to 100 chars to keep the R2 key reasonable.
  return cleaned.slice(0, 100);
}

/** Hard cap for v1. Mirrors the DB-HARDEN §2.16.2 rationale. */
export const MAX_PHOTO_BYTES = 10 * 1024 * 1024; // 10 MB
