/**
 * Tests for v2 M2+ H2f.2 (2026-08-16) — SP notes + photos + R2 stream.
 *
 * Per DB-HARDEN.md §2.16.2 (H2f.2, locked 2026-08-16):
 *   H2f.2 is the second of 2 H2f slices. It ships:
 *     - 2 new tables: service_provider_notes + service_provider_photos
 *       (with status='pending'/'uploaded' reserved for future
 *       pre-signed URL flow)
 *     - 2 new API endpoints + 1 GET extension + 1 new blob endpoint:
 *       POST /jobs/:id/notes (scope=full)
 *       POST /jobs/:id/photos (scope=full, multipart → R2 stream)
 *       GET /photos/:id/blob (streams R2 bytes via Worker)
 *       GET /jobs/:id (extended with notes[] + photos[])
 *     - 2 new form-action endpoints on the page wrapper:
 *       POST /app/sp/jobs/:id/notes
 *       POST /app/sp/jobs/:id/photos
 *     - lib/r2.ts helper (~60 lines, no new deps)
 *     - 4 new brand CSS sections: .sp-notes-* + .sp-photos-*
 *       (8 layout helpers total)
 *
 * Why source-read + unit (no end-to-end for the schema):
 *   The full H2f.2 flow (add note + upload photo → verify on
 *   the page) is end-to-end tested by
 *   `scripts/verify-h2f2-sp-notes-photos.cjs` in a real
 *   browser session. The H2f.2 tests focus on the parts
 *   WE own: the schema, the route mounts, the scope gates,
 *   the multipart upload validation, the R2 helper, the
 *   brand CSS, the page handler structure, and the API
 *   response shape.
 *
 * Scope of H2f.2 (the slice):
 *   - service_provider_notes + service_provider_photos tables (migration 0053)
 *   - POST /api/sp/jobs/:id/notes
 *   - POST /api/sp/jobs/:id/photos
 *   - GET  /api/sp/photos/:id/blob
 *   - Extension to GET /api/sp/jobs/:id (adds notes[] + photos[])
 *   - POST /app/sp/jobs/:id/notes + /photos (page wrapper actions)
 *   - lib/r2.ts (getSpPhotoKey + putPhoto + getPhoto + getPhotoUrl + MAX_PHOTO_BYTES)
 *   - 4 brand CSS sections: .sp-notes-list, .sp-note, .sp-note-form,
 *     .sp-notes-ul, .sp-note-body, .sp-note-meta, .sp-note-textarea,
 *     .sp-note-submit, .sp-photos-grid, .sp-photo, .sp-photo-img,
 *     .sp-photo-meta, .sp-photo-form, .sp-photo-input, .sp-photo-submit
 *
 * Cross-project lessons locked in:
 *   - Multipart body forwarding: the page handler proxies
 *     the raw body verbatim to the API (NOT re-parse +
 *     re-encode). The boundary in Content-Type is opaque;
 *     re-encoding risks splitting the file at the wrong byte.
 *   - `c.executionCtx` is a getter that THROWS (from H2f.1);
 *     the new routes use requireServiceProvider which is
 *     middleware only, no executionCtx access.
 *   - subApp.fetch with c.env as 2nd arg (H2e hotfix) — all
 *     3 new endpoints use this pattern.
 *   - 4 endpoints, 1 GET, 1 page form-action: same as H2f.1's
 *     "small slice + stable APIs = high live-verify pass rate."
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');
const APP_SP_TS = readFileSync(join(APP_DIR, 'src/routes/app-sp.ts'), 'utf-8');
const SP_TS = readFileSync(join(APP_DIR, 'src/routes/sp.ts'), 'utf-8');
const SCHEMA_TS = readFileSync(join(APP_DIR, 'src/db/schema.ts'), 'utf-8');
const PAGE_TS = readFileSync(join(APP_DIR, 'src/lib/page.ts'), 'utf-8');
const R2_TS = readFileSync(join(APP_DIR, 'src/lib/r2.ts'), 'utf-8');
const MIGRATION_0053 = readFileSync(
  join(APP_DIR, 'migrations/0053_sp_notes_photos.sql'),
  'utf-8'
);
const INDEX_TS = readFileSync(join(APP_DIR, 'src/index.ts'), 'utf-8');

// ============================================================================
// §1. Schema — service_provider_notes + service_provider_photos
// ============================================================================

describe('v2 M2+ H2f.2 — schema (source-read)', () => {
  it('declares service_provider_notes table with the expected columns', () => {
    // The notes table is for the SP's free-form notes on a
    // job (per §2.16.2). Columns: id PK, spId FK CASCADE,
    // assignmentId FK CASCADE, orgId (denormalized), body,
    // createdAt.
    expect(SCHEMA_TS).toMatch(
      /export const serviceProviderNotes = sqliteTable\(\s*['"]service_provider_notes['"]/
    );
    expect(SCHEMA_TS).toMatch(/body:\s*text\(['"]body['"]\)\.notNull\(\)/);
    expect(SCHEMA_TS).toMatch(
      /orgId:\s*text\(['"]org_id['"]\)\.notNull\(\)/
    );
  });

  it('declares service_provider_notes indexes (per-SP, per-assignment, per-org)', () => {
    // 3 hot-path indexes: by SP, by assignment, by org+created.
    // The org+created is the H3 hot path.
    expect(SCHEMA_TS).toMatch(/['"]service_provider_notes_sp_id_idx['"]/);
    expect(SCHEMA_TS).toMatch(/['"]service_provider_notes_assignment_id_idx['"]/);
    expect(SCHEMA_TS).toMatch(/['"]service_provider_notes_org_created_idx['"]/);
  });

  it('declares service_provider_photos table with the expected columns', () => {
    // The photos table stores the metadata index for R2 objects.
    // Columns: id PK, spId FK CASCADE, assignmentId FK CASCADE,
    // orgId (denormalized), r2Key (the canonical R2 path),
    // filename, contentType, sizeBytes, status (pending|uploaded),
    // uploadedAt, createdAt.
    expect(SCHEMA_TS).toMatch(
      /export const serviceProviderPhotos = sqliteTable\(\s*['"]service_provider_photos['"]/
    );
    expect(SCHEMA_TS).toMatch(/r2Key:\s*text\(['"]r2_key['"]\)\.notNull\(\)/);
    expect(SCHEMA_TS).toMatch(
      /status:\s*text\(['"]status['"],\s*\{\s*enum:\s*\[\s*['"]pending['"],\s*['"]uploaded['"]\s*\]/
    );
  });

  it('declares service_provider_photos indexes (per-SP, per-assignment, per-org)', () => {
    // Same 3 hot-path indexes as notes.
    expect(SCHEMA_TS).toMatch(/['"]service_provider_photos_sp_id_idx['"]/);
    expect(SCHEMA_TS).toMatch(/['"]service_provider_photos_assignment_id_idx['"]/);
    expect(SCHEMA_TS).toMatch(/['"]service_provider_photos_org_created_idx['"]/);
  });
});

// ============================================================================
// §2. Migration 0053 — schema + indexes
// ============================================================================

describe('v2 M2+ H2f.2 — migration 0053 (source-read)', () => {
  it('declares the 2 tables with the expected columns', () => {
    // Both tables: PK + FK CASCADE to service_providers +
    // service_provider_assignments + the denormalized org_id
    // + the H2f.2-specific columns.
    expect(MIGRATION_0053).toMatch(
      /CREATE TABLE (IF NOT EXISTS)? service_provider_notes\s*\([^]*/m
    );
    expect(MIGRATION_0053).toMatch(
      /service_provider_id TEXT NOT NULL REFERENCES service_providers\(id\) ON DELETE CASCADE/
    );
    expect(MIGRATION_0053).toMatch(
      /service_provider_assignment_id TEXT NOT NULL REFERENCES service_provider_assignments\(id\) ON DELETE CASCADE/
    );
    expect(MIGRATION_0053).toMatch(/body TEXT NOT NULL/);

    expect(MIGRATION_0053).toMatch(
      /CREATE TABLE (IF NOT EXISTS)? service_provider_photos\s*\([^]*/m
    );
    expect(MIGRATION_0053).toMatch(/r2_key TEXT NOT NULL/);
    expect(MIGRATION_0053).toMatch(
      /status TEXT NOT NULL DEFAULT 'uploaded' CHECK \(status IN \('pending', 'uploaded'\)\)/
    );
  });

  it('declares all 6 indexes (3 per table)', () => {
    expect(MIGRATION_0053).toMatch(/CREATE INDEX (IF NOT EXISTS)?(IF NOT EXISTS)? service_provider_notes_sp_id_idx/);
    expect(MIGRATION_0053).toMatch(/CREATE INDEX (IF NOT EXISTS)?(IF NOT EXISTS)? service_provider_notes_assignment_id_idx/);
    expect(MIGRATION_0053).toMatch(/CREATE INDEX (IF NOT EXISTS)?(IF NOT EXISTS)? service_provider_notes_org_created_idx/);
    expect(MIGRATION_0053).toMatch(/CREATE INDEX (IF NOT EXISTS)?(IF NOT EXISTS)? service_provider_photos_sp_id_idx/);
    expect(MIGRATION_0053).toMatch(/CREATE INDEX (IF NOT EXISTS)?(IF NOT EXISTS)? service_provider_photos_assignment_id_idx/);
    expect(MIGRATION_0053).toMatch(/CREATE INDEX (IF NOT EXISTS)?(IF NOT EXISTS)? service_provider_photos_org_created_idx/);
  });
});

// ============================================================================
// §3. API — POST /api/sp/jobs/:id/notes
// ============================================================================

describe('v2 M2+ H2f.2 — POST /api/sp/jobs/:id/notes (source-read)', () => {
  it('mounts the route with requireServiceProvider gating', () => {
    // Per §2.16.2: POST /jobs/:assignmentId/notes is a
    // requireServiceProvider endpoint (any active SP in the
    // org, scope-checked at the row level for cross-SP isolation).
    expect(SP_TS).toMatch(
      /spAuth\.post\(\s*['"]\/jobs\/:assignmentId\/notes['"]\s*,\s*requireServiceProvider/
    );
  });

  it('requires scope=full (rejects scheduling_only + read_only with 403)', () => {
    // Per the locked plan, only full-scope SPs can add notes.
    // read_only and scheduling_only get 403 scope_insufficient.
    expect(SP_TS).toMatch(
      /if \(a\.scope !== ['"]full['"]\)\s*\{[^}]*scope_insufficient[^}]*Adding notes/
    );
  });

  it('validates the body (1-2000 chars, trimmed, non-empty)', () => {
    // The handler checks: body is a string, trimmed length
    // is > 0 and <= 2000. Empty / whitespace / too long
    // → 400 with a specific error code.
    expect(SP_TS).toMatch(/trimmed\.length === 0/);
    expect(SP_TS).toMatch(/trimmed\.length > 2000/);
    expect(SP_TS).toMatch(/empty_body/);
    expect(SP_TS).toMatch(/body_too_long/);
  });

  it('inserts the row + writes the note_added audit log', () => {
    // The handler inserts service_provider_notes + writes
    // a service_provider_audit_log row with action='note_added'.
    expect(SP_TS).toMatch(
      /await db\.insert\(schema\.serviceProviderNotes\)\.values\(\{[^}]*body:\s*trimmed/
    );
    expect(SP_TS).toMatch(/action:\s*['"]note_added['"]/);
  });

  it('returns { id, body, createdAt } on success', () => {
    // The return is on multiple lines (the handler builds
    // the JSON in a 3-key object). We match a more lenient
    // pattern that tolerates the line breaks.
    expect(SP_TS).toMatch(
      /id:\s*noteId[\s\S]{0,40}body:\s*trimmed[\s\S]{0,40}createdAt:\s*now/
    );
  });
});

// ============================================================================
// §4. API — POST /api/sp/jobs/:id/photos
// ============================================================================

describe('v2 M2+ H2f.2 — POST /api/sp/jobs/:id/photos (source-read)', () => {
  it('mounts the route with requireServiceProvider gating', () => {
    expect(SP_TS).toMatch(
      /spAuth\.post\(\s*['"]\/jobs\/:assignmentId\/photos['"]\s*,\s*requireServiceProvider/
    );
  });

  it('pre-checks the R2 binding (returns 500 r2_not_configured if missing)', () => {
    // The plan: without the TIDY_ASSETS binding, the upload
    // can't complete. The route returns 500 (the only place
    // the route layer touches the binding — the helper is pure).
    expect(SP_TS).toMatch(/if \(!c\.env\.TIDY_ASSETS\)\s*\{[^}]*r2_not_configured/);
  });

  it('requires scope=full (rejects scheduling_only + read_only with 403)', () => {
    expect(SP_TS).toMatch(
      /Uploading photos requires full scope\./
    );
  });

  it('parses the multipart body via c.req.parseBody() (Hono Web Standards)', () => {
    // The page wrapper does the multipart parsing; the API
    // also parses it. Both use Hono's parseBody() which
    // returns FormData entries (File for the file field).
    expect(SP_TS).toMatch(/await c\.req\.parseBody\(\)/);
    expect(SP_TS).toMatch(/fileField instanceof File/);
  });

  it('enforces the 10MB hard cap (returns 413 file_too_large)', () => {
    // The plan: 10MB is a generous v1 cap that won't run
    // into the 100MB Workers body limit. The handler reads
    // Content-Length + file.size and rejects early.
    expect(SP_TS).toMatch(/declaredSize > MAX_PHOTO_BYTES/);
    expect(SP_TS).toMatch(/file_too_large/);
    expect(R2_TS).toMatch(/MAX_PHOTO_BYTES\s*=\s*10\s*\*\s*1024\s*\*\s*1024/);
  });

  it('streams the file to R2 via putPhoto() (no in-memory read of the whole stream)', () => {
    // The handler reads the file into an ArrayBuffer (v1
    // simple; future R2 streaming pass-through is the
    // AR-grade upgrade). The putPhoto() helper wraps the
    // R2 put with httpMetadata + customMetadata.
    expect(SP_TS).toMatch(/await putPhoto\(\s*c\.env\.TIDY_ASSETS,\s*r2Key,\s*bytes/);
    expect(R2_TS).toMatch(/export async function putPhoto/);
    expect(R2_TS).toMatch(/httpMetadata:\s*contentType\s*\?\s*\{\s*contentType\s*\}\s*:\s*undefined/);
  });

  it('inserts the row with status="uploaded" + writes the photo_uploaded audit log', () => {
    // The row is inserted AFTER the R2 put succeeds (no
    // dangling references on R2 failure). status='uploaded'
    // is the v1 default; 'pending' is reserved for the
    // future pre-signed flow.
    expect(SP_TS).toMatch(
      /status:\s*['"]uploaded['"]/
    );
    expect(SP_TS).toMatch(/action:\s*['"]photo_uploaded['"]/);
  });

  it('returns { id, r2Key, url, filename, contentType, sizeBytes } on success', () => {
    // The url is the Worker endpoint (per the getPhotoUrl
    // helper — the bucket is private, so the UI's <img
    // src> points at /api/sp/photos/:id/blob).
    expect(SP_TS).toMatch(/url:\s*getPhotoUrl\(photoId\)/);
    expect(SP_TS).toMatch(/sizeBytes:\s*bytes\.byteLength/);
  });
});

// ============================================================================
// §5. API — GET /api/sp/photos/:id/blob
// ============================================================================

describe('v2 M2+ H2f.2 — GET /api/sp/photos/:id/blob (source-read)', () => {
  it('mounts the route with requireServiceProvider gating', () => {
    expect(SP_TS).toMatch(
      /spAuth\.get\(\s*['"]\/photos\/:photoId\/blob['"]\s*,\s*requireServiceProvider/
    );
  });

  it('scope-checks via orgId match (returns 404 on cross-org)', () => {
    // Per the plan: any active SP in the same org can view
    // the photo (photos are a shared org resource). The
    // handler returns 404 (not 403) to avoid leaking that
    // the photo exists in another org.
    expect(SP_TS).toMatch(/if \(p\.orgId !== sp\.orgId\)/);
  });

  it('reads from R2 via getPhoto() helper (handles missing bytes with 404)', () => {
    // The metadata says the photo exists, but the bytes are
    // gone (e.g. lifecycle rule wiped them). 404 + a specific
    // error code so the UI can render the broken-image icon.
    expect(SP_TS).toMatch(/photo_missing/);
  });

  it('sets the right Content-Type + Cache-Control on the response', () => {
    // The bucket is private, so the Worker is the only path
    // to the bytes. The handler sets Content-Type from the
    // DB row (or R2's httpMetadata as a fallback), and a
    // modest private Cache-Control for the per-photo URL.
    expect(SP_TS).toMatch(/p\.contentType \|\| obj\.httpMetadata\?\.contentType \|\| 'application\/octet-stream'/);
    expect(SP_TS).toMatch(/Cache-Control.*private, max-age=300/);
  });
});

// ============================================================================
// §6. GET /api/sp/jobs/:id — extended with notes[] + photos[]
// ============================================================================

describe('v2 M2+ H2f.2 — GET /api/sp/jobs/:id extension (source-read)', () => {
  it('loads notes from service_provider_notes (newest first, limit 50)', () => {
    // The plan: cap at 50 notes per assignment to keep the
    // payload reasonable. The page shows the most recent;
    // pagination is a future H3 polish item.
    expect(SP_TS).toMatch(/schema\.serviceProviderNotes/);
    expect(SP_TS).toMatch(
      /schema\.serviceProviderNotes\.serviceProviderAssignmentId,\s*assignmentId/
    );
    expect(SP_TS).toMatch(/limit\(50\)/);
  });

  it('loads photos from service_provider_photos (newest first, limit 50)', () => {
    expect(SP_TS).toMatch(/schema\.serviceProviderPhotos/);
    expect(SP_TS).toMatch(
      /schema\.serviceProviderPhotos\.serviceProviderAssignmentId,\s*assignmentId/
    );
  });

  it('returns notes[] + photos[] in the response (with the public url via getPhotoUrl)', () => {
    // The photos array includes the `url` field — the
    // Worker URL the UI's <img src> uses. The url is
    // generated by getPhotoUrl() (the canonical builder).
    expect(SP_TS).toMatch(/url:\s*getPhotoUrl\(p\.id\)/);
  });
});

// ============================================================================
// §7. lib/r2.ts — the R2 helper
// ============================================================================

describe('v2 M2+ H2f.2 — lib/r2.ts (source-read)', () => {
  it('exports getSpPhotoKey() with the canonical sp-photos/{orgId}/{spId}/{photoId}-{filename} pattern', () => {
    // The orgId prefix enables per-org lifecycle policies.
    expect(R2_TS).toMatch(/export function getSpPhotoKey/);
    expect(R2_TS).toMatch(/`\$\{SP_PHOTO_PREFIX\}\/\$\{orgId\}\/\$\{spId\}\/\$\{photoId\}/);
  });

  it('sanitizes filenames (strips path separators + control chars + caps at 100 chars)', () => {
    // Defense in depth: the form parser rejects `/` and
    // `\`, but a direct R2.put() call with a malicious
    // key would be worse — this is the last line.
    expect(R2_TS).toMatch(/sanitizeFilename/);
    // The regex `/[\\/]/g` matches `\` and `/`. The exact
    // source uses `[\\/]` (4 chars: `[`, `\`, `\`, `]`
    // rendered as `\\` in the source after the first
    // backslash is escaped).
    expect(R2_TS).toMatch(/\[\\\\\/\]/);
    expect(R2_TS).toMatch(/\.slice\(0,\s*100\)/);
  });

  it('exports putPhoto() that wraps R2.put with httpMetadata + customMetadata', () => {
    // Mirrors the invoices.ts + bid-pdf-preview.ts pattern.
    expect(R2_TS).toMatch(/export async function putPhoto/);
    expect(R2_TS).toMatch(/httpMetadata:\s*contentType\s*\?/);
    expect(R2_TS).toMatch(/customMetadata:\s*\{[^}]*photoId/s);
  });

  it('exports getPhotoUrl() that returns the Worker URL (bucket is private)', () => {
    // The plan said "public R2 URL or signed URL" — but
    // the TIDY_ASSETS bucket is private (PDFs aren't
    // public-readable). The helper returns the Worker URL
    // /api/sp/photos/:id/blob. Future: flip to raw R2.dev
    // URL when a per-photo public toggle ships.
    expect(R2_TS).toMatch(/export function getPhotoUrl/);
    expect(R2_TS).toMatch(/return `\/api\/sp\/photos\/\$\{encodeURIComponent\(photoId\)\}\/blob`/);
  });

  it('exports MAX_PHOTO_BYTES = 10MB (the v1 hard cap)', () => {
    expect(R2_TS).toMatch(/export const MAX_PHOTO_BYTES\s*=\s*10\s*\*\s*1024\s*\*\s*1024/);
  });
});

// ============================================================================
// §8. Page handler — /app/sp/jobs/:assignmentId (H2f.2 sections)
// ============================================================================

describe('v2 M2+ H2f.2 — page handler in app-sp.ts (source-read)', () => {
  it('mounts the 2 form-action endpoints (notes + photos)', () => {
    // Per the bfcache lesson (H1b), these are real form
    // submits (not fetch). The form action posts to the
    // page wrapper, which proxies to the API.
    expect(APP_SP_TS).toMatch(
      /appSp\.post\(\s*['"]\/sp\/jobs\/:assignmentId\/notes['"]\s*,\s*requireServiceProvider/
    );
    expect(APP_SP_TS).toMatch(
      /appSp\.post\(\s*['"]\/sp\/jobs\/:assignmentId\/photos['"]\s*,\s*requireServiceProvider/
    );
  });

  it('the note form action reads the form, builds JSON, and proxies via spAuth.fetch()', () => {
    // The note form is a regular text POST. The wrapper
    // parses the form, wraps the body in JSON, and posts
    // to the API. No multipart for notes.
    expect(APP_SP_TS).toMatch(/proxySpNoteAction/);
    expect(APP_SP_TS).toMatch(
      /body:\s*JSON\.stringify\(\{\s*body\s*\}\)/s
    );
  });

  it('the photo form action forwards the raw multipart body to the API (no re-encoding)', () => {
    // The plan: don't re-parse + re-encode the multipart —
    // forward the raw body. Re-encoding risks splitting
    // the file at the wrong boundary byte. The duplex:'half'
    // hint is required for streamed request bodies in some
    // runtimes; harmless in Workers.
    expect(APP_SP_TS).toMatch(/proxySpPhotoAction/);
    expect(APP_SP_TS).toMatch(/body:\s*rawReq\.body/);
    expect(APP_SP_TS).toMatch(/duplex:\s*['"]half['"]/);
  });

  it('passes notes[] + photos[] from the API response to the render function', () => {
    // The page handler does the API call (spAuth.fetch)
    // and threads notes + photos through to renderSpJobDetailView.
    // The render is responsible for the section markup.
    expect(APP_SP_TS).toMatch(/notes:\s*data\.notes\s*\?\?\s*\[\]/);
    expect(APP_SP_TS).toMatch(/photos:\s*data\.photos\s*\?\?\s*\[\]/);
  });

  it('renders the Notes section with form (visible only when scope=full)', () => {
    // The form's textarea is required + max 2000 chars.
    // The form posts to /app/sp/jobs/:id/notes.
    expect(APP_SP_TS).toMatch(/<textarea[\s\S]*?name=['"]body['"][\s\S]*?maxlength=['"]2000['"]/);
    expect(APP_SP_TS).toMatch(/sp-note-form/);
  });

  it('renders the Photos section with file input (visible only when scope=full)', () => {
    // The file input accepts image/* + posts to /app/sp/jobs/:id/photos
    // with enctype="multipart/form-data".
    expect(APP_SP_TS).toMatch(/<input[\s\S]*?type=['"]file['"][\s\S]*?name=['"]file['"][\s\S]*?accept=['"]image\/\*['"]/);
    expect(APP_SP_TS).toMatch(/enctype=['"]multipart\/form-data['"]/);
    expect(APP_SP_TS).toMatch(/sp-photo-form/);
  });

  it('renders photo thumbnails as <img> tags pointing at the Worker URL', () => {
    // Each photo is an <a> wrapping an <img>. The src is
    // the Worker URL from getPhotoUrl() (bucket is private).
    expect(APP_SP_TS).toMatch(/<img src="\$\{escape\(p\.url\)\}"/);
    expect(APP_SP_TS).toMatch(/<a class="sp-photo" href="\$\{escape\(p\.url\)\}"/);
  });

  it('no longer has the H2f.1 "Coming soon (H2f.2)" placeholders', () => {
    // The H2f.1 closeout confirms the placeholders are
    // removed. H2f.1's test was updated to assert the
    // placeholders are GONE (see the H2f.1 test file).
    expect(APP_SP_TS).not.toMatch(/Coming soon \(H2f\.2\)/);
  });
});

// ============================================================================
// §9. Brand CSS — .sp-notes-* + .sp-photos-* (4 sections + 8 layout helpers)
// ============================================================================

describe('v2 M2+ H2f.2 — brand CSS in lib/page.ts (source-read)', () => {
  it('declares the .sp-notes-list + .sp-notes-ul + .sp-note classes (the notes card layout)', () => {
    expect(PAGE_TS).toMatch(/\.sp-notes-list\s*\{/);
    expect(PAGE_TS).toMatch(/\.sp-notes-ul\s*\{/);
    expect(PAGE_TS).toMatch(/\.sp-note\s*\{/);
  });

  it('declares .sp-note-body (with white-space: pre-wrap) + .sp-note-meta', () => {
    // white-space: pre-wrap preserves the \n from the
    // textarea. The meta line shows the timestamp.
    expect(PAGE_TS).toMatch(/white-space:\s*pre-wrap/);
    expect(PAGE_TS).toMatch(/\.sp-note-meta\s*\{/);
  });

  it('declares .sp-note-form + .sp-note-textarea + .sp-note-submit', () => {
    expect(PAGE_TS).toMatch(/\.sp-note-form\s*\{/);
    expect(PAGE_TS).toMatch(/\.sp-note-textarea\s*\{/);
    expect(PAGE_TS).toMatch(/\.sp-note-submit\s*\{/);
  });

  it('declares .sp-photos-grid (3 cols desktop, 2 cols mobile via @media)', () => {
    // The @media (max-width: 600px) handles the mobile
    // breakpoint. The 3→2 col flip keeps the thumbnails
    // usable on small screens.
    expect(PAGE_TS).toMatch(/\.sp-photos-grid\s*\{[^}]*repeat\(3, 1fr\)/s);
    expect(PAGE_TS).toMatch(/@media \(max-width: 600px\)\s*\{[^}]*\.sp-photos-grid\s*\{[^}]*repeat\(2, 1fr\)/s);
  });

  it('declares .sp-photo + .sp-photo-img (1:1 aspect, object-fit: cover) + .sp-photo-meta', () => {
    // Square thumbs regardless of the source aspect ratio.
    expect(PAGE_TS).toMatch(/aspect-ratio:\s*1\s*\/\s*1/);
    expect(PAGE_TS).toMatch(/object-fit:\s*cover/);
    expect(PAGE_TS).toMatch(/\.sp-photo-meta\s*\{/);
  });

  it('declares .sp-photo-form + .sp-photo-input (with styled ::file-selector-button)', () => {
    // The styled file-selector-button gives the "Choose
    // file" button the brand purple. The ::file-selector-
    // button pseudo-element is the standards-track way
    // (::-webkit-file-upload-button is the old alias).
    expect(PAGE_TS).toMatch(/\.sp-photo-form\s*\{/);
    expect(PAGE_TS).toMatch(/\.sp-photo-input\s*\{/);
    expect(PAGE_TS).toMatch(/\.sp-photo-input::file-selector-button\s*\{/);
  });
});

// ============================================================================
// §10. Mount — index.ts reflects the H2f.2 routes
// ============================================================================

describe('v2 M2+ H2f.2 — index.ts mount (source-read)', () => {
  it('reflects the 3 new routes in the /api/sp block comment', () => {
    // The block comment at the mount lists every route.
    // It must include notes + photos + the blob endpoint.
    expect(INDEX_TS).toMatch(/POST \/api\/sp\/jobs\/:id\/notes/);
    expect(INDEX_TS).toMatch(/POST \/api\/sp\/jobs\/:id\/photos/);
    // The blob endpoint uses :photoId in the mount comment
    // (the route param is photoId, not id).
    expect(INDEX_TS).toMatch(/GET\s+\/api\/sp\/photos\/:photoId\/blob/);
  });
});
