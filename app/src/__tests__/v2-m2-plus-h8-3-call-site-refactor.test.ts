/**
 * v2 M2+ H8.3 (2026-08-17) — source-read test for the H8.3
 * call site refactor.
 *
 * Per DB-HARDEN.md §7.9 (H8.3 sub-slice spec — Call site refactor):
 *   The H8.3 refactor replaces operator-actionable
 *   `trySendEmail` (or `sendEmail`) calls with `compose()` calls
 *   that create a draft `outbound_emails` row + return a 302
 *   redirect to the H8 preview page. The refactored call sites
 *   are:
 *
 *   1. bids.ts (POST /api/bids/:id/send) — bid-sent email
 *   2. api-customer-portal-access.ts (POST /api/customer/:id/portal-access)
 *      — customer portal invite email
 *   3. lost-bids-api.ts (POST /api/lost-bids/:id/reengage) —
 *      re-engagement email (added in H8.3.x polish)
 *
 *   DELIBERATE EXCLUSION (added 2026-08-19, locked in
 *   migration 0075 + the carve-out block below):
 *     team.ts (POST /api/orgs/:id/invites) — the team-invite
 *     popup on /app/team/roster is the verification surface
 *     itself (email + role + explicit "Send invite" CTA, no
 *     body to edit). The H8.3 compose+303 swap broke the JS
 *     fetch() submit path (fetch can't distinguish a server
 *     303 from the final 200, so every invite reported "Failed"
 *     while silently inserting the org_invites row without
 *     sending the email). The route reverted to direct
 *     trySendEmail + 201 JSON. Do NOT re-apply the H8.3
 *     pattern to this call site without also fixing the popup
 *     submit handler (or migrating the popup to a native
 *     <form method="post"> that handles 303 natively).
 *
 *   The customer magic link (customer.ts:312) is customer-
 *   initiated (not operator-initiated) and stays direct.
 *
 * This test verifies the structure:
 *   1. The refactored call sites use the shared `compose()`
 *      helper.
 *   2. The refactored call sites return 302 to /app/outbound/preview/:id.
 *   3. The refactored call sites no longer call `trySendEmail`.
 *   4. The shared `compose()` helper + the `TEMPLATE_REGISTRY`
 *      live in `lib/outbound-actions.ts` (moved from the
 *      route file in the H8.3 refactor).
 *   5. The team-invite carve-out asserts the reverted shape
 *      (direct trySendEmail + 201 JSON + email_log row +
 *      email_sent event) so future agents don't try to
 *      "re-apply" H8.3 here.
 *
 * The test is source-read (not a vitest mock-Drizzle test)
 * because the refactor is a code-routing change. The runtime
 * behavior is exercised by the H8.1 + H8.2 live-verify scripts
 * (24/24 + 11/11 PASS on prod) + the new team-invite carve-out
 * lock-in test (see `src/__tests__/v2-m3-5-team-invite-direct-send.test.ts`).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const BIDS_PATH = resolve(__dirname, '../routes/bids.ts');
const TEAM_PATH = resolve(__dirname, '../routes/team.ts');
const PORTAL_PATH = resolve(__dirname, '../routes/api-customer-portal-access.ts');
const LOST_BIDS_PATH = resolve(__dirname, '../routes/lost-bids-api.ts');
const CUSTOMER_PATH = resolve(__dirname, '../routes/customer.ts');
const ACTIONS_PATH = resolve(__dirname, '../lib/outbound-actions.ts');
const API_OUTBOUND_PATH = resolve(__dirname, '../routes/api-outbound.ts');

describe('H8.3 — shared compose() helper + registry in lib/outbound-actions.ts (source-read)', () => {
  const actions = readFileSync(ACTIONS_PATH, 'utf-8');
  const apiOutbound = readFileSync(API_OUTBOUND_PATH, 'utf-8');

  it('the shared compose() helper exists + returns a discriminated union', () => {
    // The H8.3 call sites + the /api/outbound/compose endpoint
    // both consume the shared `compose()` helper. The shape is
    // `{ ok: true, id, status: 'draft' } | { ok: false, error: ... }`.
    expect(actions).toMatch(/export type ComposeResult = ComposeOk \| ComposeError/);
    expect(actions).toMatch(/export type ComposeOk = \{[\s\S]*?id: string;[\s\S]*?status: 'draft'[\s\S]*?\}/);
    expect(actions).toMatch(/export type ComposeError/);
  });

  it('the shared compose() helper validates + inserts in one call', () => {
    // The H8.3 call sites call `compose(ctx, input)` and get back
    // a `ComposeResult`. The helper does the template registry
    // lookup + the variable validation + the render + the DB
    // insert in one function call.
    expect(actions).toMatch(/export async function compose\([\s\S]*?ComposeResult/);
    // The helper inserts with `orgId: ctx.orgId` + `userId: ctx.userId`
    // + `status: 'draft'` (the CI guard Pattern 4 invariants).
    const insertBlock = actions.match(/ctx\.db\.insert\(schema\.outboundEmails\)[\s\S]*?\}\)/);
    expect(insertBlock, 'compose INSERT not found in shared lib').not.toBeNull();
    expect(insertBlock![0]).toMatch(/orgId:\s*ctx\.orgId/);
    expect(insertBlock![0]).toMatch(/userId:\s*ctx\.userId/);
    expect(insertBlock![0]).toMatch(/status:\s*['"]draft['"]/);
  });

  it('the shared TEMPLATE_REGISTRY has all 6 templates (H8.3 + H8.1)', () => {
    // The H8.3 polish moved the registry from api-outbound.ts
    // to the shared lib. The registry has 6 entries:
    //   - bidSent, bidFollowup (H8.1)
    //   - invoiceReminder (H8.1)
    //   - teamInvite, crewInvite (H8.1)
    //   - customerInvite, customerMagicLink (H8.3 — new in this sub-slice)
    expect(actions).toMatch(/const TEMPLATE_REGISTRY: Record<string, TemplateEntry> = \{/);
    expect(actions).toMatch(/bidSent:\s*\{/);
    expect(actions).toMatch(/bidFollowup:\s*\{/);
    expect(actions).toMatch(/invoiceReminder:\s*\{/);
    expect(actions).toMatch(/teamInvite:\s*\{/);
    expect(actions).toMatch(/crewInvite:\s*\{/);
    expect(actions).toMatch(/customerInvite:\s*\{/);
    expect(actions).toMatch(/customerMagicLink:\s*\{/);
  });

  it('the api-outbound.ts compose endpoint delegates to the shared compose() helper', () => {
    // The H8.3 polish refactored the API compose endpoint to
    // delegate to the shared helper. The route file is now a
    // thin JSON wrapper — no more inline template rendering
    // or DB insert.
    expect(apiOutbound).toMatch(/import \{[\s\S]*?compose,?[\s\S]*?\} from ['"]\.\.\/lib\/outbound-actions['"]/);
    expect(apiOutbound).toMatch(/await compose\([\s\S]*?result\.ok/);
    // The local TEMPLATE_REGISTRY is gone from the route file.
    expect(apiOutbound).not.toMatch(/^const TEMPLATE_REGISTRY: Record<string, TemplateEntry>/m);
    // The route file no longer imports the email-templates module directly.
    expect(apiOutbound).not.toMatch(/import \* as emailTemplates from ['"]\.\.\/lib\/email-templates['"]/);
  });
});

describe('H8.3 — bid-send call site (bids.ts) refactor (source-read)', () => {
  const src = readFileSync(BIDS_PATH, 'utf-8');

  it('uses the shared compose() helper (replaces trySendEmail)', () => {
    // The H8.3 polish: the bid-send call site calls
    // `compose(ctx, { template: "bidSent", ... })` instead of
    // building the email + calling `trySendEmail`. The shared
    // helper is the single source of truth for "create a draft
    // outbound_emails row from a template + variables."
    expect(src).toMatch(/import \{[\s\S]*?compose[\s\S]*?\} from ['"]\.\.\/lib\/outbound-actions['"]/);
    expect(src).toMatch(/await compose\([\s\S]*?template: 'bidSent'[\s\S]*?customerName:[\s\S]*?shareUrl/);
    // The H8.3 refactored path no longer calls trySendEmail.
    // (The import might still exist for other code paths in
    // the file — we just check that the bid-send flow doesn't
    // use it.)
    const bidSendBlock = src.match(/bids\.post\(['"]\/:id\/send['"][\s\S]*?bids\.post\(['"]\/:id\/duplicate['"]/);
    expect(bidSendBlock, 'bid-send handler not found').not.toBeNull();
    expect(bidSendBlock![0]).not.toMatch(/trySendEmail/);
  });

  it('returns 302 to outboundNextPage(tier, draftId) (replaces 201 JSON)', () => {
    // H8.3: the bid-send call site no longer returns
    // `{ shareUrl, shareTokenId, resendMessageId, bid }`. It
    // 302s via the tier-aware helper where the operator reviews
    // + edits + sends.
    //
    // H8.4 (2026-08-18) — the redirect target is the
    // `outboundNextPage(orgTier, draftId)` helper, not a
    // hardcoded `/app/outbound/preview/...` path. The helper
    // routes Pro+ to /preview and Free + Solo to /confirm
    // (the slim subject-only page).
    const bidSendBlock = src.match(/bids\.post\(['"]\/:id\/send['"][\s\S]*?bids\.post\(['"]\/:id\/duplicate['"]/);
    expect(bidSendBlock).not.toBeNull();
    expect(bidSendBlock![0]).toMatch(/c\.redirect\(outboundNextPage\(tier, draftId\), 303\)/);
    // The H8.3 refactored path no longer returns c.json with
    // the share-link shape.
    expect(bidSendBlock![0]).not.toMatch(/c\.json\(\{[\s\S]*?shareUrl,?[\s\S]*?shareTokenId,?[\s\S]*?resendMessageId,?[\s\S]*?bid:[\s\S]*?\}, 201\)/);
  });
});

describe('H8.3 — team-invite call site (team.ts) — deliberate carve-out (source-read)', () => {
  // CARVE-OUT (2026-08-19): the team-invite call site is the ONE
  // exception to H8.3's "every outbound goes through compose +
  // preview page" pattern. The roster's "Invite a teammate"
  // popup at /app/team/roster renders the email + role + an
  // explicit "Send invite" CTA — there is no body to edit, the
  // popup itself IS the verification surface, so the preview-
  // and-send step adds no value.
  //
  // The H8.3 swap to compose+303 broke this surface: fetch()
  // follows 303 redirects transparently and sees the final 200
  // with no JSON body, so every invite reported "Failed" while
  // silently inserting the org_invites row without sending the
  // email. The fix reverts to the pre-H8.3 direct-send path.
  //
  // Do NOT "re-apply" the H8.3 pattern to this call site
  // without also fixing the popup's submit handler (or moving
  // the popup to a native <form method="post"> that handles
  // 303 natively). Future agents: read the route-level comment
  // in team.ts before touching this carve-out.
  const src = readFileSync(TEAM_PATH, 'utf-8');

  it('uses the direct trySendEmail path (reverts the H8.3 compose swap)', () => {
    // The route renders the teamInvite template + fires
    // trySendEmail directly. No compose(), no draft row.
    expect(src).toMatch(/^import \{ trySendEmail \} from ['"]\.\.\/lib\/email['"]/m);
    expect(src).toMatch(/^import \{ teamInvite \} from ['"]\.\.\/lib\/email-templates['"]/m);
    // No compose() / outboundNextPage import — those are
    // H8.3's preview-flow primitives; this call site bypasses.
    expect(src).not.toMatch(/import \{[\s\S]*?compose[\s\S]*?\} from ['"]\.\.\/lib\/outbound-actions['"]/);
    expect(src).not.toMatch(/import \{[\s\S]*?outboundNextPage[\s\S]*?\} from ['"]\.\.\/lib\/outbound-actions['"]/);
    // The route fires trySendEmail + writes the email_log row
    // + fires the email_sent usage event.
    const teamInviteBlock = src.match(/invites\.post\(['"]\/['"][\s\S]*?invites\.get\(['"]\/['"]/);
    expect(teamInviteBlock, 'team-invite handler not found').not.toBeNull();
    expect(teamInviteBlock![0]).toMatch(/trySendEmail\([\s\S]*?to: body\.email[\s\S]*?subject: tpl\.subject/);
    expect(teamInviteBlock![0]).toMatch(/await db\.insert\(schema\.emailLog\)\.values\(\{[\s\S]*?type: 'team_invite'/);
    expect(teamInviteBlock![0]).toMatch(/recordEvent\([\s\S]*?type: 'email_sent'[\s\S]*?source: 'team_invite'/);
  });

  it('returns 201 JSON with { invite, acceptUrl } (reverts the H8.3 303 redirect)', () => {
    // H8.3 carved-out: the team-invite call site returns the
    // pre-H8.3 201 JSON shape so the popup's JS fetch path
    // works (fetch can't distinguish server 303 from final 200).
    const teamInviteBlock = src.match(/invites\.post\(['"]\/['"][\s\S]*?invites\.get\(['"]\/['"]/);
    expect(teamInviteBlock).not.toBeNull();
    // The c.json 201 response shape (not c.redirect 303).
    // The response is `return c.json({ invite: serializeInvite({...}), acceptUrl, ... }, 201)`.
    // We anchor on `serializeInvite(` to start + `acceptUrl,` (the canonical shape).
    // The closing braces + the `, 201` second arg are not asserted here — those
    // are source-text layout details; the contract we lock in is "the JSON
    // shape contains both invite + acceptUrl, AND it returns from c.json,
    // NOT from c.redirect".
    expect(teamInviteBlock![0]).toMatch(
      /return c\.json\([\s\S]*?invite: serializeInvite\([\s\S]*?acceptUrl/
    );
    // The hard gate: no c.redirect(303) from this handler block.
    expect(teamInviteBlock![0]).not.toMatch(/c\.redirect\(.*303/);
  });
});

describe('H8.3 — customer-portal-access call site (api-customer-portal-access.ts) refactor (source-read)', () => {
  const src = readFileSync(PORTAL_PATH, 'utf-8');

  it('uses the shared compose() helper (replaces trySendEmail + customerInvite)', () => {
    // H8.3: the operator-initiated customer-portal-access
    // endpoint composes a customerInvite draft + 302s to the
    // preview page. The local customerInvite template
    // function + the trySendEmail call are gone.
    expect(src).toMatch(/import \{[\s\S]*?compose[\s\S]*?\} from ['"]\.\.\/lib\/outbound-actions['"]/);
    expect(src).toMatch(/await compose\([\s\S]*?template: 'customerInvite'[\s\S]*?magicLinkUrl/);
    // The H8.3 refactored path no longer calls trySendEmail or
    // customerInvite directly.
    expect(src).not.toMatch(/^import \{ trySendEmail \} from ['"]\.\.\/lib\/email['"]/m);
    expect(src).not.toMatch(/^import \{ customerInvite \} from ['"]\.\.\/lib\/email-templates['"]/m);
  });

  it('returns 302 to outboundNextPage(tier, composeResult.id) on the invite path (replaces 201 JSON)', () => {
    // H8.3: the endpoint 302s via the tier-aware helper (only on
    // the invite path — the disable path still returns JSON).
    // We look for the compose call + the 302 in the file (the
    // exact line anchors are brittle, so we just check that both
    // patterns exist + the compose happens in the right block).
    //
    // H8.4 (2026-08-18) — the redirect target is the
    // `outboundNextPage(orgTier, composeResult.id)` helper, not
    // a hardcoded `/app/outbound/preview/...` path. The helper
    // routes Pro+ to /preview and Free + Solo to /confirm.
    expect(src).toMatch(/await compose\([\s\S]*?return c\.redirect\(outboundNextPage\(orgTier, composeResult\.id\), 303\)/);
  });
});

describe('H8.3 — call sites that stay direct (documented exclusions)', () => {
  it('the lost-bids re-engagement call site was refactored in H8.3.x polish', () => {
    // v2 M2+ H8.3.x polish (2026-08-17) — the lost-bids
    // re-engagement was the 4th H8.3 call site (deferred from
    // H8.3 v1). The polish adds:
    //   1. A new `lostBidReengage` template in email-templates.ts
    //      (registered in the shared TEMPLATE_REGISTRY).
    //   2. The call site uses `compose()` with `metadata.bcc`
    //      (per-operator forwarding email) + `metadata.__postSend`
    //      (the lostBidReengage hook that writes the email_log
    //      row AFTER the email is sent).
    //   3. The H8.3.x polish removes the v1 inline Resend send +
    //      email_log write.
    const lostBidsSrc = readFileSync(LOST_BIDS_PATH, 'utf-8');
    // The call site uses compose() with the lostBidReengage template.
    expect(lostBidsSrc).toMatch(/template: 'lostBidReengage'/);
    // The BCC is now in the compose metadata (not in a direct
    // sendEmail call).
    expect(lostBidsSrc).toMatch(/bcc: forwardingEmail \? \[forwardingEmail\] : undefined/);
    // The post-send hook spec is in the metadata.
    expect(lostBidsSrc).toMatch(/__postSend: \{[\s\S]*?type: 'lostBidReengage'/);
    // The 302 redirects via the tier-aware helper (H8.4). Pro+
    // orgs go to /preview; Free + Solo orgs go to /confirm.
    expect(lostBidsSrc).toMatch(/c\.redirect\(outboundNextPage\(orgTier, composeResult\.id\), 303\)/);
    // The v1 inline email_log write is removed.
    expect(lostBidsSrc).not.toMatch(/await db\.insert\(schema\.emailLog\)\.values\(\{/);
  });

  it('the customer magic link (customer.ts:312) stays direct (customer-initiated)', () => {
    // The /api/customer/magic-link/request endpoint is
    // customer-initiated (the customer requests a sign-in
    // link from the public portal page). The H8 preview is for
    // operator review-before-send; it doesn't apply to
    // customer-initiated flows. The endpoint stays direct.
    const src = readFileSync(CUSTOMER_PATH, 'utf-8');
    expect(src).toMatch(/^import \{ trySendEmail \} from ['"]\.\.\/lib\/email['"]/m);
    expect(src).toMatch(/^import \{ customerMagicLink \} from ['"]\.\.\/lib\/email-templates['"]/m);
  });
});
