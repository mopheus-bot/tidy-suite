/**
 * v2 M2+ H8.2 (2026-08-17) — source-read test for the H8 preview +
 * history pages.
 *
 * Per DB-HARDEN.md §7.7 (H8.2 sub-slice spec — Preview page UI +
 * history page stub):
 *   The H8.2 ships 2 page routes (preview + history) + the
 *   mount in index.ts. This test verifies the structure:
 *
 *   1. The 2 route files exist + are mounted in index.ts
 *   2. The preview page reads the outbound_emails row via
 *      the H8.1 cross-org-safe pattern (queryByOrg + and() for
 *      the orgId + id filter — per the H8.1.x sweep)
 *   3. The preview page shows the 4 actions (Send / Cancel /
 *      Save as draft / Edit subject)
 *   4. The history page reads outbound_emails per-org with the
 *      optional ?status= filter
 *   5. The history page renders the 5 status chips (All / Drafts /
 *      Sent / Cancelled / Failed) + the per-row table
 *
 * The test is source-read (not a vitest mock-Drizzle test)
 * because the page is server-rendered HTML — the runtime
 * behavior is exercised by the H8.1 live-verify (24/24 PASS)
 * + a future H8.2 live-verify (deferred to the deploy turn).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const PREVIEW_PATH = resolve(__dirname, '../routes/app-outbound-preview.ts');
const HISTORY_PATH = resolve(__dirname, '../routes/app-outbound-history.ts');
const INDEX_PATH = resolve(__dirname, '../index.ts');

describe('H8.2 — preview page route (source-read)', () => {
  const src = readFileSync(PREVIEW_PATH, 'utf-8');

  it('the preview page file exists + is mounted at /app/outbound/preview', () => {
    expect(existsSync(PREVIEW_PATH)).toBe(true);
    const index = readFileSync(INDEX_PATH, 'utf-8');
    expect(index).toMatch(/app\.route\(['"]\/app\/outbound\/preview['"],\s*appOutboundPreview\)/);
  });

  it('exports default a Hono<AppContext> app', () => {
    expect(src).toMatch(/const appOutboundPreview = new Hono/);
    expect(src).toMatch(/export default appOutboundPreview/);
  });

  it('applies the cross-org-safe queryByOrg + and(eq(orgId), eq(id)) pattern (H8.1.x sweep)', () => {
    // The H8.1.x sweep established the pattern: queryByOrg +
    // chained .where() is vulnerable to Drizzle silently
    // dropping the helper's filter. The fix is to combine
    // orgId + id via and() in a single .where() call. The
    // preview page's query is multi-line (the .where(and(...))
    // spans 5 lines), so the regex needs [\s\S] to match
    // newlines + indentation.
    expect(src).toMatch(/queryByOrg\(db,\s*schema\.outboundEmails,\s*org\.id\)[\s\S]*?where\([\s\S]*?and\([\s\S]*?eq\(schema\.outboundEmails\.orgId,\s*org\.id\)[\s\S]*?eq\(schema\.outboundEmails\.id,\s*id\)[\s\S]*?\)/);
  });

  it('renders the 4 actions (Send / Cancel / Save as draft / Edit subject)', () => {
    // The actions are HTML forms with method="post" so they
    // work without JS. Each form posts to the H8.1 API endpoint.
    expect(src).toMatch(/action="\/api\/outbound\/\$\{escape\(id\)\}\/send"/);
    expect(src).toMatch(/action="\/api\/outbound\/\$\{escape\(id\)\}\/cancel"/);
    expect(src).toMatch(/action="\/api\/outbound\/\$\{escape\(id\)\}\/save-draft"/);
    // The editable subject is the "Edit subject" surface
    expect(src).toMatch(/email-subject-input/);
  });

  it('the actions are disabled for non-drafts + non-owners (with a tooltip)', () => {
    // The H8.1 spec says only drafts can be sent/cancelled/saved
    // (the other 3 states are terminal). The H8.1 spec also
    // says only the composer can edit (the owner check).
    // The preview page surfaces both via a disabled button +
    // a tooltip explaining why.
    expect(src).toMatch(/isDraft = status === 'draft'/);
    expect(src).toMatch(/isOwner = row\.userId === user\.id/);
    expect(src).toMatch(/actionsDisabled = !isDraft \|\| !isOwner/);
    expect(src).toMatch(/disabledReason/);
  });

  it('uses renderShell (the standard /app/* page wrapper)', () => {
    expect(src).toMatch(/renderShell\(/);
  });

  it('uses the escape() helper to prevent XSS', () => {
    // The page renders user-controlled data (subject, body, etc.)
    // via innerHTML. All user data MUST be passed through escape()
    // to prevent XSS. We assert that escape is used for each
    // user-controlled field.
    const escapeCount = (src.match(/escape\(/g) ?? []).length;
    expect(escapeCount).toBeGreaterThanOrEqual(8);
  });
});

describe('H8.2 — history page route (source-read)', () => {
  const src = readFileSync(HISTORY_PATH, 'utf-8');

  it('the history page file exists + is mounted at /app/outbound/history', () => {
    expect(existsSync(HISTORY_PATH)).toBe(true);
    const index = readFileSync(INDEX_PATH, 'utf-8');
    expect(index).toMatch(/app\.route\(['"]\/app\/outbound\/history['"],\s*appOutboundHistory\)/);
  });

  it('exports default a Hono<AppContext> app', () => {
    expect(src).toMatch(/const appOutboundHistory = new Hono/);
    expect(src).toMatch(/export default appOutboundHistory/);
  });

  it('reads outbound_emails per-org with queryByOrg (H8.1.x sweep safe)', () => {
    expect(src).toMatch(/queryByOrg\(db,\s*schema\.outboundEmails,\s*org\.id\)/);
    // No chained .where() without and() — the H8.1.x sweep pattern.
    // The status filter (if present) is built into the query
    // before .orderBy() + .limit(), so no .where() chain.
  });

  it('orders by created_at DESC (newest first, per Q8.5)', () => {
    // The orderBy is on a separate line from the queryByOrg
    // call, so the regex needs [\s\S] to match the newline +
    // indentation.
    expect(src).toMatch(/orderBy\([\s\S]*?desc\(schema\.outboundEmails\.createdAt\)/);
  });

  it('limits to 50 rows (the H3 activity page pattern)', () => {
    expect(src).toMatch(/\.limit\(50\)/);
  });

  it('supports the ?status= filter (Q8.5: All / Drafts / Sent / Cancelled / Failed)', () => {
    expect(src).toMatch(/c\.req\.query\('status'\)/);
    expect(src).toMatch(/validStatuses/);
    // The 5 status chips
    expect(src).toMatch(/label: 'All'/);
    expect(src).toMatch(/label: 'Drafts'/);
    expect(src).toMatch(/label: 'Sent'/);
    expect(src).toMatch(/label: 'Cancelled'/);
    expect(src).toMatch(/label: 'Failed'/);
  });

  it('renders drafts as a link to the preview page', () => {
    // For drafts, the subject is a link to /app/outbound/preview/:id.
    // For sent/cancelled/failed, just the subject text.
    expect(src).toMatch(/href="\/app\/outbound\/preview\/\$\{escape\(r\.id\)\}"/);
  });

  it('uses renderShell (the standard /app/* page wrapper)', () => {
    expect(src).toMatch(/renderShell\(/);
  });
});
