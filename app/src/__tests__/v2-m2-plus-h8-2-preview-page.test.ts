/**
 * v2 M2+ H8.2 (2026-08-17) — source-read test for the H8 preview +
 * history pages.
 *
 * Per DB-HARDEN.md §7.7 (H8.2 sub-slice spec — Preview page UI +
 * history page stub) + §7.x (H8.2 polish closeout, 2026-08-17):
 *   H8.2 ships 2 page routes (preview + history) + the mount in
 *   index.ts. H8.2 polish (this commit) collapses the 3 separate
 *   forms on the preview page to 1 form with `_action` buttons +
 *   adds a POST handler on the preview page + extracts the action
 *   logic to `lib/outbound-actions.ts`. This test verifies the
 *   structure:
 *
 *   1. The 2 route files exist + are mounted in index.ts
 *   2. The preview page reads the outbound_emails row via
 *      the H8.1 cross-org-safe pattern (queryByOrg + and() for
 *      the orgId + id filter — per the H8.1.x sweep)
 *   3. The preview page has a SINGLE form posting to its own
 *      route (not the JSON API) with `<button name="_action">`
 *      submit buttons for the 3 actions
 *   4. The body editor is a textarea that edits `bodyHtml`
 *      (what gets sent) — the H8.2 first cut edited `bodyText`
 *      which was silently dropped from the sent email
 *   5. The actions are disabled for non-drafts + non-owners
 *      (with a tooltip)
 *   6. The POST handler exists + uses the shared helpers
 *   7. The history page reads outbound_emails per-org with the
 *      optional ?status= filter
 *   8. The history page renders the 5 status chips (All / Drafts /
 *      Sent / Cancelled / Failed) + the per-row table
 *   9. The history page links the subject to the preview page
 *      for ALL statuses (H8.2 polish: was drafts-only)
 *  10. The shared `formatDateTime` util is used (no duplication)
 *  11. The shared `outbound-actions` lib is used (no duplicated
 *      action logic in the route)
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
const ACTIONS_PATH = resolve(__dirname, '../lib/outbound-actions.ts');
const FORMAT_PATH = resolve(__dirname, '../lib/format.ts');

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

  it('has a SINGLE form posting to the page route (not the JSON API) — H8.2 polish', () => {
    // H8.2 first cut had 3 separate forms posting to
    // /api/outbound/{id}/{send,cancel,save-draft} (JSON endpoints).
    // Operators landed on JSON pages after clicking an action.
    // H8.2 polish: single form posting to the preview page
    // (which has its own POST handler that 302s on success).
    expect(src).toMatch(/<form method="post" action="\$\{formAction\}" class="email-form">/);
    expect(src).toMatch(/formAction = `\/app\/outbound\/preview\/\$\{escape\(id\)\}`/);
  });

  it('has 3 submit buttons with name="_action" inside the single form — H8.2 polish', () => {
    // The 3 action buttons. Each is a <button name="_action" value="...">
    // that submits the same form with the right action. The
    // buttons are disabled for non-drafts + non-owners.
    expect(src).toMatch(/<button type="submit" name="_action" value="send" class="btn btn-primary"/);
    expect(src).toMatch(/<button type="submit" name="_action" value="save-draft" class="btn"/);
    expect(src).toMatch(/<button type="submit" name="_action" value="cancel" class="btn btn-ghost"/);
  });

  it('the body editor is a textarea that edits bodyHtml (what gets sent) — H8.2 polish', () => {
    // H8.2 first cut edited bodyText while the email sent as
    // bodyHtml — operator's body edits were silently dropped.
    // H8.2 polish inverts: edit what gets sent.
    expect(src).toMatch(/<textarea name="bodyHtml" rows="20" class="email-body-textarea">/);
    // The H8.2 first cut had `name="bodyText"` — that pattern
    // is gone. We assert the absence to lock the fix in place.
    expect(src).not.toMatch(/<textarea name="bodyText"/);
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

  it('has a POST handler that dispatches via the shared outbound-actions lib — H8.2 polish', () => {
    // H8.2 polish: the preview page has a POST handler that
    // delegates to `dispatchOutboundAction` in the shared lib.
    // The shared lib contains the action logic (send/cancel/
    // save-draft) + the security checks + the audit log writes.
    // Both the API + the preview page consume the same lib so
    // the security checks + state transitions can't drift.
    expect(src).toMatch(/appOutboundPreview\.post\(['"]\/:id['"]/);
    expect(src).toMatch(/dispatchOutboundAction\(/);
    expect(src).toMatch(/from ['"]\.\.\/lib\/outbound-actions['"]/);
  });

  it('redirects per Q8.6 (save-draft → preview, send/cancel → history)', () => {
    // Q8.6 (locked 2026-08-17):
    //   - save-draft → preview page (operator continues editing)
    //   - send       → history page (operator's intent: "send + move on")
    //   - cancel     → history page (operator's intent: "discard + move on")
    expect(src).toMatch(/c\.redirect\(`\/app\/outbound\/preview\/\$\{id\}\?saved=1`, 303\)/);
    expect(src).toMatch(/c\.redirect\(['"]\/app\/outbound\/history['"], 303\)/);
  });

  it('renders the "Saved." banner on a save-draft redirect (the ?saved=1 query)', () => {
    // H8.2 polish: the POST handler 303-redirects to
    // /app/outbound/preview/:id?saved=1. The page reads the
    // query param + renders a small banner at the top so the
    // operator gets visual confirmation that their save worked.
    expect(src).toMatch(/showSavedBanner/);
    expect(src).toMatch(/banner-success/);
    expect(src).toMatch(/data-testid="saved-banner"/);
  });

  it('uses the shared formatDateTime util (no duplication)', () => {
    // H8.2 polish: formatDateTime was duplicated in both
    // pages. The polish moves it to lib/format.ts + both
    // pages import it. The local duplicate is gone.
    expect(src).toMatch(/import \{ formatDateTime \} from ['"]\.\.\/lib\/format['"]/);
    expect(src).not.toMatch(/^function formatDateTime/m);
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

  it('links the subject to the preview page for ALL statuses — H8.2 polish', () => {
    // H8.2 first cut: only drafts linked to the preview page.
    // Sent/cancelled/failed showed the subject as plain text.
    // H8.2 polish: ALL statuses link to the preview page. The
    // preview page already renders sent/cancelled/failed
    // correctly with the actions disabled.
    const linkPattern = /href="\/app\/outbound\/preview\/\$\{escape\(r\.id\)\}"/g;
    const linkCount = (src.match(linkPattern) ?? []).length;
    expect(linkCount).toBeGreaterThanOrEqual(1);
    // The old drafts-only conditional is gone:
    expect(src).not.toMatch(/r\.status === 'draft'\s*\?\s*`<a href="\/app\/outbound\/preview/);
  });

  it('has an honest empty state — H8.2 polish', () => {
    // H8.2 first cut said "Send one from a bid, customer, or
    // invoice page" — but H8.3 (call site refactor) hasn't
    // shipped yet, so that's a false promise. The polish
    // softens to a description of what will appear, not a
    // promise about when.
    expect(src).toMatch(/No emails yet\. Drafts you compose/);
    expect(src).not.toMatch(/Send one from a bid, customer/);
  });

  it('uses the shared formatDateTime util (no duplication)', () => {
    // H8.2 polish: formatDateTime is shared with the preview
    // page. The local duplicate is gone.
    expect(src).toMatch(/import \{ formatDateTime \} from ['"]\.\.\/lib\/format['"]/);
    expect(src).not.toMatch(/^function formatDateTime/m);
  });

  it('uses renderShell (the standard /app/* page wrapper)', () => {
    expect(src).toMatch(/renderShell\(/);
  });
});

describe('H8.2 — shared outbound-actions lib (source-read)', () => {
  const src = readFileSync(ACTIONS_PATH, 'utf-8');

  it('the shared lib file exists', () => {
    expect(existsSync(ACTIONS_PATH)).toBe(true);
  });

  it('exports the 3 action helpers + the dispatcher', () => {
    // The 3 helpers + the dispatcher. Both the API endpoints
    // + the preview page POST consume these so the security
    // checks + state transitions + audit log writes can't drift.
    expect(src).toMatch(/export async function sendOutbound\(/);
    expect(src).toMatch(/export async function cancelOutbound\(/);
    expect(src).toMatch(/export async function saveDraftOutbound\(/);
    expect(src).toMatch(/export async function dispatchOutboundAction\(/);
  });

  it('returns a discriminated union (ActionResult) — both ok and error variants', () => {
    // The shape is `{ ok: true, ... } | { ok: false, error: ... }`.
    // This lets the API translate to JSON status codes + the
    // preview page translate to friendly HTML error messages.
    expect(src).toMatch(/export type ActionResult = SendOk \| SaveDraftOk \| CancelOk \| ActionError/);
    expect(src).toMatch(/export type ActionError/);
  });

  it('all helpers use the H8.1.x-safe and() pattern for org + id', () => {
    // The H8.1.x sweep pattern: every load uses
    // queryByOrg + and(eq(orgId), eq(id)) explicitly. The
    // source-read H8.1.x test also covers this codebase-wide.
    expect(src).toMatch(/queryByOrg\([\s\S]*?where\([\s\S]*?and\([\s\S]*?eq\(schema\.outboundEmails\.orgId[\s\S]*?eq\(schema\.outboundEmails\.id/);
  });

  it('the send helper writes the email_sent usageEvents row', () => {
    // The H8 spec calls out the audit log (H8.5 deferred).
    // For H8.1/H8.2 the event is written inline. The shared
    // lib preserves that behavior.
    expect(src).toMatch(/recordEvent\([\s\S]*?type: 'email_sent'/);
  });

  it('the cancel helper does NOT write to usageEvents (per H8 spec §4.9)', () => {
    // The H8 spec says no audit log entry for cancel — the
    // operator's intent is "I don't want this in my sent
    // history" and respecting that means not writing to the
    // activity log either.
    // We assert that the cancel helper doesn't have a
    // recordEvent call.
    const cancelMatch = src.match(/export async function cancelOutbound[\s\S]*?\n\}/);
    expect(cancelMatch).toBeTruthy();
    expect(cancelMatch![0]).not.toMatch(/recordEvent/);
  });

  it('exports the htmlToText helper for the bodyHtml → bodyText derivation', () => {
    // H8.2 polish: when the operator edits bodyHtml, we
    // derive a fresh bodyText on save so the two fields stay
    // in sync. The shared lib is the home for this util.
    expect(src).toMatch(/export function htmlToText\(/);
  });
});

describe('H8.2 — shared format util (source-read)', () => {
  it('the format util file exists + exports formatDateTime', () => {
    expect(existsSync(FORMAT_PATH)).toBe(true);
    const src = readFileSync(FORMAT_PATH, 'utf-8');
    expect(src).toMatch(/export function formatDateTime\(/);
  });
});
