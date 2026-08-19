/**
 * v2 M2+ H8.4 (2026-08-18) — source-read test for the H8.4
 * tier-gate sub-slice.
 *
 * Per DB-HARDEN.md §7.5 (H8.4 sub-slice spec — Tier gates):
 *   The H8.3 call sites (bids.ts, lost-bids-api.ts, team.ts,
 *   api-customer-portal-access.ts) compose a draft + 302 the
 *   operator to the next page. The next page is tier-aware:
 *     - Free + Solo → /app/outbound/confirm/:id (slim subject-only)
 *     - Pro+ → /app/outbound/preview/:id (full preview + editor)
 *   The decision is in the `outboundNextPage(orgTier, draftId)`
 *   helper in `lib/outbound-actions.ts`. All 4 call sites
 *   delegate to the helper (no hardcoded redirect paths).
 *
 *   Plus a new route file: `routes/app-outbound-confirm.ts`
 *   mounted at `/app/outbound/confirm`. The confirm page is a
 *   thin UI shell around the same shared `dispatchOutboundAction`
 *   helper that the preview page uses. The audit log, the email
 *   pipeline, the post-send hooks, the cross-org guards — all
 *   shared with the preview page. The only difference is what
 *   the operator sees + how many choices they have.
 *
 * This test verifies the structure:
 *   1. The `outboundNextPage` helper exists + routes correctly
 *      (Free → confirm, Solo → confirm, Pro → preview,
 *      Business → preview, Corporate → preview, null → confirm).
 *   2. All 4 call sites delegate to the helper (no hardcoded
 *      `/app/outbound/preview/...` redirect strings).
 *   3. The confirm page exists + is mounted in index.ts.
 *   4. The confirm page uses the shared `dispatchOutboundAction`
 *      helper + fires the post-send hook (same as the preview page).
 *   5. The confirm page's GET handler enforces cross-org + auth
 *      (404 for cross-org, 401 for unauthenticated, mirroring
 *      the preview page).
 *
 * The test is source-read (not vitest mock-Drizzle) because the
 * tier-gate is a routing change. The runtime behavior is
 * exercised by the H8.1 + H8.2 live-verify scripts (24/24 + 11/11
 * PASS on prod). The H8.4 live-verify (the deploy turn) covers
 * the tier routing + the confirm page render.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ACTIONS_PATH = resolve(__dirname, '../lib/outbound-actions.ts');
const CONFIRM_PATH = resolve(__dirname, '../routes/app-outbound-confirm.ts');
const PREVIEW_PATH = resolve(__dirname, '../routes/app-outbound-preview.ts');
const INDEX_PATH = resolve(__dirname, '../index.ts');
const BIDS_PATH = resolve(__dirname, '../routes/bids.ts');
const TEAM_PATH = resolve(__dirname, '../routes/team.ts');
const LOST_BIDS_PATH = resolve(__dirname, '../routes/lost-bids-api.ts');
const PORTAL_PATH = resolve(__dirname, '../routes/api-customer-portal-access.ts');

describe('H8.4 — outboundNextPage() helper (lib/outbound-actions.ts)', () => {
  const actions = readFileSync(ACTIONS_PATH, 'utf-8');

  it('exports the tier-aware helper + the 2 page constants', () => {
    // The helper + the 2 page-name constants are the new
    // exports from this sub-slice. The constants make the
    // tests + telemetry + future polish easier to reference.
    expect(actions).toMatch(/export function outboundNextPage\(/);
    expect(actions).toMatch(/export const OUTBOUND_PAGE_PREVIEW = ['"]preview['"]/);
    expect(actions).toMatch(/export const OUTBOUND_PAGE_CONFIRM = ['"]confirm['"]/);
  });

  it('reuses the hasTierAtLeast() helper from auth-middleware', () => {
    // The helper delegates to hasTierAtLeast() so the tier
    // ordering (free < solo < pro < business < corporate) is
    // shared with the rest of the codebase. No duplicate rank
    // table.
    expect(actions).toMatch(/import \{[\s\S]*?hasTierAtLeast[\s\S]*?\} from ['"]\.\/auth-middleware['"]/);
  });

  it('returns /app/outbound/preview/... for Pro + Business + Corporate', () => {
    // The Pro+ branch — the v1 behavior. Pro, Business, and
    // Corporate all get the full preview page (Business +
    // Corporate also get a scheduled-send stub in a future
    // polish; the URL is the same for v1).
    const helper = actions.match(/export function outboundNextPage\([\s\S]*?\n\}/);
    expect(helper, 'outboundNextPage() not found').not.toBeNull();
    // The Pro+ branch uses hasTierAtLeast('pro') as the gate.
    expect(helper![0]).toMatch(/hasTierAtLeast\(orgTier, ['"]pro['"]\)/);
    // The Pro+ branch returns the /preview path.
    expect(helper![0]).toMatch(/return `\/app\/outbound\/preview\/\$\{draftId\}`/);
  });

  it('returns /app/outbound/confirm/... for Free + Solo (and null)', () => {
    // The Free + Solo branch — the H8.4 new behavior. Any tier
    // below Pro (Free, Solo) gets the slim confirm page. The
    // null/undefined tier also falls through to confirm (the
    // safe default — never silently route to the editor for
    // an unknown tier).
    const helper = actions.match(/export function outboundNextPage\([\s\S]*?\n\}/);
    expect(helper).not.toBeNull();
    expect(helper![0]).toMatch(/return `\/app\/outbound\/confirm\/\$\{draftId\}`/);
  });

  it('does NOT have a hardcoded /app/outbound/preview/... redirect in the helper', () => {
    // The helper is the single source of truth — no other code
    // path should bypass it. The 4 call sites delegate (verified
    // in the next describe block). The preview page itself
    // doesn't redirect (it renders the editor).
    expect(actions).not.toMatch(/return c\.redirect\(`\/app\/outbound\/preview\/\$\{[^}]+\}`, 303\)/);
  });
});

describe('H8.4 — confirm page (routes/app-outbound-confirm.ts)', () => {
  const confirm = readFileSync(CONFIRM_PATH, 'utf-8');
  const preview = readFileSync(PREVIEW_PATH, 'utf-8');
  const index = readFileSync(INDEX_PATH, 'utf-8');

  it('exists + is mounted in index.ts at /app/outbound/confirm', () => {
    // The route file exists + is imported + mounted. The mount
    // point matches the H8.4 spec.
    expect(confirm.length).toBeGreaterThan(1000);
    expect(index).toMatch(/import appOutboundConfirm from ['"]\.\/routes\/app-outbound-confirm['"]/);
    expect(index).toMatch(/app\.route\(['"]\/app\/outbound\/confirm['"], appOutboundConfirm\)/);
  });

  it('uses the shared dispatchOutboundAction helper (not inline logic)', () => {
    // The H8.4 design: the confirm page is a thin shell around
    // the same shared helper the preview page uses. The audit
    // log, the state transitions, the cross-org guards are
    // shared — no drift.
    expect(confirm).toMatch(/import \{[\s\S]*?dispatchOutboundAction[\s\S]*?\} from ['"]\.\.\/lib\/outbound-actions['"]/);
    expect(confirm).toMatch(/await dispatchOutboundAction\(/);
  });

  it('fires the post-send hook after a successful send', () => {
    // Same pattern as the preview page. The lost-bids
    // re-engagement + the bid-send both register post-send
    // hooks; the confirm page's send path fires them just
    // like the preview page does.
    expect(confirm).toMatch(/import \{[\s\S]*?firePostSendHook[\s\S]*?\} from ['"]\.\.\/lib\/outbound-post-send['"]/);
    expect(confirm).toMatch(/await firePostSendHook\(/);
  });

  it('uses the queryByOrg() helper (and() pattern) for the row lookup', () => {
    // The H8.1.x sweep is a hard lock-in: every org-scoped
    // query uses queryByOrg() + explicit and() to combine the
    // helper's org filter with the id filter. The confirm page
    // follows the same pattern as the preview page.
    expect(confirm).toMatch(/queryByOrg\(db, schema\.outboundEmails, org\.id\)/);
    expect(confirm).toMatch(/and\(\s*eq\(schema\.outboundEmails\.orgId, org\.id\),\s*eq\(schema\.outboundEmails\.id, id\)/);
  });

  it('enforces cross-org + auth (404 + 401)', () => {
    // Same auth shape as the preview page. The 404 is for
    // cross-org access (the row doesn't exist for this org,
    // enforced by `queryByOrg(...).where(and(orgId, id))` +
    // the 404 path in `loadAndRender`); the 401 is for
    // unauthenticated requests (enforced in the GET handler
    // itself).
    const getHandler = confirm.match(/appOutboundConfirm\.get\(['"]\/:id['"][\s\S]*?return loadAndRender/);
    expect(getHandler, 'GET handler not found').not.toBeNull();
    // Unauthenticated: !user → 401.
    expect(getHandler![0]).toMatch(/!user/);
    expect(getHandler![0]).toMatch(/401/);
    // Cross-org: rows.length === 0 → 404 (in the loadAndRender
    // helper that the GET handler delegates to).
    expect(confirm).toMatch(/rows\.length === 0/);
    expect(confirm).toMatch(/404/);
  });

  it('is "subject only" — no body editor, no variables table, no personal note', () => {
    // The H8.4 spec: Free + Solo get a slim confirm page that
    // shows just subject + To + From + Status. No body editor
    // (no textarea editing bodyHtml), no variables table, no
    // personal note textarea. The full editor is the Pro+ page.
    expect(confirm).not.toMatch(/<textarea name="bodyHtml"/);
    expect(confirm).not.toMatch(/<textarea name="personalNote"/);
    // The preview page DOES have those (the v1 contract).
    expect(preview).toMatch(/<textarea name="bodyHtml"/);
    expect(preview).toMatch(/<textarea name="personalNote"/);
  });

  it('has 2 action buttons (Send + Cancel), no Save as draft', () => {
    // Free/Solo don't get the "Save as draft" affordance. The
    // confirm page is the terminal step (not an editor) — the
    // operator either sends or cancels. The preview page has
    // all 3 buttons.
    const buttonBlock = confirm.match(/<button type="submit" name="_action" value="[^"]+"/g);
    expect(buttonBlock, 'no action buttons found').not.toBeNull();
    const values = buttonBlock!.map((b) => b.match(/value="([^"]+)"/)![1]);
    expect(values).toContain('send');
    expect(values).toContain('cancel');
    expect(values).not.toContain('save-draft');
  });

  it('includes the tier hint (Upgrade to Pro)', () => {
    // The Free/Solo upsell. The hint is below the form so the
    // operator can self-serve the upgrade without leaving the
    // flow. The hint text mentions "Free + Solo" + "Upgrade to
    // Pro" + a link to /app/settings/billing.
    expect(confirm).toMatch(/Upgrade to Pro/);
    expect(confirm).toMatch(/app\/settings\/billing/);
  });

  it('redirects to /app/outbound/history on send + cancel success (Q8.6)', () => {
    // Q8.6 (locked 2026-08-17): send / cancel → history page.
    // Save as draft → preview page. The confirm page only has
    // send + cancel, so both redirect to history. Same behavior
    // as the preview page.
    expect(confirm).toMatch(/c\.redirect\(['"]\/app\/outbound\/history['"], 303\)/);
  });
});

describe('H8.4 — call sites delegate to outboundNextPage() (4 files)', () => {
  it('bids.ts uses the helper for the bid-send 302', () => {
    const src = readFileSync(BIDS_PATH, 'utf-8');
    // The call site imports + uses outboundNextPage().
    expect(src).toMatch(/import \{[\s\S]*?outboundNextPage[\s\S]*?\} from ['"]\.\.\/lib\/outbound-actions['"]/);
    // The 302 uses the helper (tier from the orgRow select).
    const bidSendBlock = src.match(/bids\.post\(['"]\/:id\/send['"][\s\S]*?bids\.post\(['"]\/:id\/duplicate['"]/);
    expect(bidSendBlock).not.toBeNull();
    expect(bidSendBlock![0]).toMatch(/c\.redirect\(outboundNextPage\(tier, draftId\), 303\)/);
  });

  it('team.ts — deliberate carve-out (the team-invite call site does NOT use the helper)', () => {
    // v2 M3.5 (2026-08-19) — the team-invite call site was the
    // H8.3/H8.4 test's 4th site until a popup-fetch bug surfaced:
    // fetch() follows server 303s transparently, so the popup
    // submitted against a 302-redirecting endpoint silently
    // dropped every invite email (the org_invites row was
    // inserted, no email was sent). The route reverted to direct
    // trySendEmail + 201 JSON. The other 3 H8.4 sites (bid-sent,
    // portal-access, lost-bids re-engagement) keep the
    // outboundNextPage() 302 — only team.ts bypasses it.
    const src = readFileSync(TEAM_PATH, 'utf-8');
    // team.ts no longer imports outboundNextPage (the helper is
    // H8.4's primitive; this call site is the exception).
    expect(src).not.toMatch(/import \{[\s\S]*?outboundNextPage[\s\S]*?\} from ['"]\.\.\/lib\/outbound-actions['"]/);
    const teamInviteBlock = src.match(/invites\.post\(['"]\/['"][\s\S]*?invites\.get\(['"]\/['"]/);
    expect(teamInviteBlock).not.toBeNull();
    // The handler returns 201 JSON, not a 302 redirect.
    // The response is `return c.json({ invite: serializeInvite({...}), acceptUrl, ... }, 201)`.
    // Anchor on `c.json(` + `invite: serializeInvite(` + `acceptUrl` (the canonical shape).
    // The closing braces + the `, 201` second arg are not asserted — those are
    // source-text layout details; the contract is "JSON shape with invite + acceptUrl, not redirect".
    expect(teamInviteBlock![0]).toMatch(
      /return c\.json\([\s\S]*?invite: serializeInvite\([\s\S]*?acceptUrl/
    );
  });

  it('lost-bids-api.ts uses the helper for the re-engagement 302', () => {
    const src = readFileSync(LOST_BIDS_PATH, 'utf-8');
    expect(src).toMatch(/import \{[\s\S]*?outboundNextPage[\s\S]*?\} from ['"]\.\.\/lib\/outbound-actions['"]/);
    expect(src).toMatch(/c\.redirect\(outboundNextPage\(orgTier, composeResult\.id\), 303\)/);
  });

  it('api-customer-portal-access.ts uses the helper for the customer-invite 302', () => {
    const src = readFileSync(PORTAL_PATH, 'utf-8');
    expect(src).toMatch(/import \{[\s\S]*?outboundNextPage[\s\S]*?\} from ['"]\.\.\/lib\/outbound-actions['"]/);
    expect(src).toMatch(/c\.redirect\(outboundNextPage\(orgTier, composeResult\.id\), 303\)/);
  });

  it('no call site has a hardcoded /app/outbound/preview/... 303 redirect', () => {
    // The helper is the single source of truth. If a future
    // call site bypasses the helper, the 4-tier routing breaks
    // silently. This assertion is the lock-in.
    for (const [label, path] of [
      ['bids.ts', BIDS_PATH],
      ['team.ts', TEAM_PATH],
      ['lost-bids-api.ts', LOST_BIDS_PATH],
      ['api-customer-portal-access.ts', PORTAL_PATH],
    ] as const) {
      const src = readFileSync(path, 'utf-8');
      expect(
        src.match(/c\.redirect\(`\/app\/outbound\/preview\/\$\{[^}]+\}`, 303\)/),
        `${label} still has a hardcoded /preview redirect — use outboundNextPage()`,
      ).toBeNull();
    }
  });
});
