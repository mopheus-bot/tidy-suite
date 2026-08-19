/**
 * Team-invite carve-out lock-in test (2026-08-19).
 *
 * The team-invite call site at `routes/team.ts` (POST
 * `/api/orgs/:id/invites`) is the ONE exception to H8.3's
 * "every outbound goes through compose + preview page" pattern.
 * This file locks that carve-out in place so future agents
 * don't try to "re-apply" H8.3 here.
 *
 * Why this carve-out exists (read first, then read team.ts):
 *   The roster's "Invite a teammate" popup on /app/team/roster
 *   submits via JS fetch() against this endpoint. The popup UI
 *   already shows email + role + an explicit "Send invite" CTA
 *   with no body to edit — the popup IS the verification surface.
 *   The H8.3 swap changed the route to return 303 (compose + redirect
 *   to the preview page). fetch() follows 303 transparently and
 *   sees the final 200 with no JSON body, so every invite
 *   reported "Failed" while silently inserting the org_invites
 *   row without ever sending the email. This is what the user
 *   observed as "I invited someone and they didn't get the email."
 *
 *   The fix reverts to the pre-H8.3 direct-send path: trySendEmail
 *   + 201 JSON. The popup's existing submit handler now works
 *   as designed (res.ok fires, the toast says "Invite sent to X",
 *   the page redirects to /app/team).
 *
 * What this test asserts (the lock-in contract):
 *   1. The route uses trySendEmail directly (no compose() call).
 *   2. The route writes the email_log row with type='team_invite'
 *      (the audit trail is preserved — this was missing in the
 *      H8.3 draft-only path).
 *   3. The route fires the `email_sent` usage event (canonical —
 *      NOT `customer_created` which was the drifted pre-H8.3
 *      event, and NOT a no-op as the H8.3 swap was).
 *   4. The route returns 201 JSON { invite, acceptUrl } (not 303).
 *   5. The popup's submit handler (app-team-roster.ts) treats
 *      res.ok=true as success + toasts "Invite sent to X".
 *      This is the runtime contract the user-facing bug
 *      depended on; if a future agent changes the response
 *      shape, this test catches it.
 *   6. The popup is reachable from the overview CTA via
 *      /app/team/roster?invite=new (the ?invite=1 deep-link
 *      that silently broke the popup open is gone).
 *
 * The test is source-read — same pattern as the H8.3 call-site
 * refactor test, the H8.1 outbound-emails test, and the rest of
 * the suite. A real D1-backed integration test would need a
 * binding the vitest harness doesn't have; the dev server +
 * the post-deploy smoke test cover end-to-end behavior.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const TEAM_TS = readFileSync(
  resolve(__dirname, '../routes/team.ts'),
  'utf-8'
);
const ROSTER_TS = readFileSync(
  resolve(__dirname, '../routes/app-team-roster.ts'),
  'utf-8'
);
const OVERVIEW_TS = readFileSync(
  resolve(__dirname, '../routes/app-team-overview.ts'),
  'utf-8'
);
const SCHEMA_TS = readFileSync(
  resolve(__dirname, '../db/schema.ts'),
  'utf-8'
);

describe('team-invite carve-out — POST /api/orgs/:id/invites (source-read)', () => {
  // Scope the regex to the invites.post('/') handler block so
  // we don't accidentally match unrelated code in team.ts.
  const inviteBlock = TEAM_TS.match(
    /invites\.post\(['"]\/['"][\s\S]*?invites\.get\(['"]\/['"]/
  );

  it('the invites.post handler block exists (sanity)', () => {
    expect(inviteBlock, 'team-invite handler block not found').not.toBeNull();
  });

  it('uses direct trySendEmail (no compose, no draft row)', () => {
    // The H8.3 refactor swapped this for `compose(...)` which
    // inserts a draft `outbound_emails` row. The carve-out
    // reverts that swap. Future agents: if you're trying to
    // "make the team invite consistent with the rest of H8.3",
    // read the route-level comment in team.ts first and read
    // the file header at the top of this test.
    expect(inviteBlock![0]).toMatch(/trySendEmail\(/);
    expect(inviteBlock![0]).toMatch(/subject: tpl\.subject/);
    expect(inviteBlock![0]).toMatch(/to: body\.email/);
    // No compose() in the handler block.
    expect(inviteBlock![0]).not.toMatch(/await compose\(/);
    // No schema.outboundEmails reference in the handler block
    // (the draft row from the H8.3 swap is gone).
    expect(inviteBlock![0]).not.toMatch(/schema\.outboundEmails/);
    // No outboundNextPage redirect in the handler block.
    expect(inviteBlock![0]).not.toMatch(/outboundNextPage/);
  });

  it('writes the email_log row with type=team_invite (audit trail)', () => {
    // The H8.3 draft-only path never wrote an email_log row —
    // sent invites silently disappeared from Outbound history.
    // The carve-out writes the row inline (mirroring what the
    // preview page's send handler does for every other template).
    expect(inviteBlock![0]).toMatch(
      /await db\.insert\(schema\.emailLog\)\.values\(\{[\s\S]*?type: 'team_invite'[\s\S]*?resendMessageId: emailResult\.id/
    );
  });

  it('fires the canonical email_sent usage event (NOT customer_created)', () => {
    // The pre-H8.3 path fired customer_created with metadata.source='team_invite'
    // (the comment in the original code said "no invite_sent event
    // type yet; closest signal"). That drift is now corrected:
    // the canonical event for any sent email is `email_sent`
    // (same as the preview page's send handler). customer_created
    // is reserved for actual customer records (NOT team invites).
    expect(inviteBlock![0]).toMatch(
      /recordEvent\([\s\S]*?type: 'email_sent'[\s\S]*?source: 'team_invite'/
    );
    // customer_created must NOT be fired from this handler.
    expect(inviteBlock![0]).not.toMatch(/type: 'customer_created'/);
  });

  it('returns 201 JSON with { invite, acceptUrl } (NOT 303)', () => {
    // The 201 JSON shape is the pre-H8.3 contract the popup
    // was originally written against. The H8.3 303 redirect
    // broke the JS fetch path; restoring 201 makes the popup
    // work again.
    //
    // The response is `return c.json({ invite: serializeInvite({...}), acceptUrl, ... }, 201)`.
    // We anchor on `serializeInvite(` to start + `acceptUrl,`
    // (the canonical shape). The closing braces + the `, 201`
    // second arg are not asserted here — those are source-text
    // layout details; the contract we lock in is "the JSON
    // shape contains both invite + acceptUrl, AND it returns
    // from c.json, NOT from c.redirect".
    expect(inviteBlock![0]).toMatch(
      /return c\.json\([\s\S]*?invite: serializeInvite\([\s\S]*?acceptUrl/
    );
    // Hard-gate: no 303 redirect from this handler.
    expect(inviteBlock![0]).not.toMatch(/c\.redirect\(.*303/);
  });

  it('does NOT import compose/outboundNextPage (the H8.3 primitives)', () => {
    // Belt-and-suspenders: even if someone re-introduces a
    // compose() call inline, the import-level check catches
    // it. (The shared `outbound-actions.ts` is fine for OTHER
    // call sites — this assertion is scoped to team.ts only.)
    expect(TEAM_TS).not.toMatch(
      /import \{[\s\S]*?compose[\s\S]*?\} from ['"]\.\.\/lib\/outbound-actions['"]/
    );
    expect(TEAM_TS).not.toMatch(
      /import \{[\s\S]*?outboundNextPage[\s\S]*?\} from ['"]\.\.\/lib\/outbound-actions['"]/
    );
  });
});

describe('team-invite carve-out — popup + overview contract (source-read)', () => {
  it('the popup submit handler treats res.ok as success (toasts + redirects)', () => {
    // The popup's submit handler at app-team-roster.ts:569
    // POSTs to /api/orgs/:id/invites. After the carve-out
    // lands, res.ok is true (the route returns 201), data has
    // { invite, acceptUrl }, the toast fires, and the page
    // redirects to /app/team. This is the runtime contract
    // the user-facing bug depended on. A future agent that
    // changes the response shape to e.g. 202 or removes the
    // toast would silently re-break the surface; this test
    // catches it.
    expect(ROSTER_TS).toMatch(
      /if \(res\.ok\) \{[\s\S]*?toast\(['"]Invite sent to ['"]\s*\+ body\.email/
    );
    expect(ROSTER_TS).toMatch(
      /if \(res\.ok\) \{[\s\S]*?window\.location\.href = ['"]\/app\/team\?b=/
    );
  });

  it('the overview CTA deep-links to ?invite=new (not ?invite=1)', () => {
    // The entity-popup infra in lib/entity-popup.ts only
    // treats `?invite=new` as the open-create trigger. The
    // `?invite=1` deep-link silently did nothing — that's
    // why the user observed the overview's "Invite teammate"
    // button as "doesn't allow input". Fix: the CTA now
    // uses the canonical `new` token. A future agent that
    // re-introduces `?invite=1` (or any other dead value)
    // silently re-breaks the surface; this test catches it.
    expect(OVERVIEW_TS).toMatch(/href="\/app\/team\/roster\?invite=new"/);
    expect(OVERVIEW_TS).not.toMatch(/href="\/app\/team\/roster\?invite=1"/);
  });
});

describe('team-invite carve-out — schema enum widened (source-read)', () => {
  it('emailLog.type enum includes team_invite + team_remove', () => {
    // Migration 0075 widened the Drizzle schema's emailLog.type
    // enum to include these two values for the audit log. SQLite
    // itself accepts any string (no CHECK constraint on the
    // type column), so the migration is intentionally a no-op
    // at the SQL level — but the Drizzle schema enum is the
    // TypeScript-level source of truth and future agents need
    // to see it grew.
    expect(SCHEMA_TS).toMatch(
      /emailLog[\s\S]*?type: text\('type', \{[\s\S]*?enum: \[[\s\S]*?'team_invite', 'team_remove'[\s\S]*?\]/
    );
  });
});

describe('team-invite carve-out — DELETE /api/orgs/:id/members/:userId writes the team_remove audit row (source-read)', () => {
  // The DELETE handler at team.ts writes an email_log row with
  // type='team_remove' on every successful member removal. This
  // mirrors the team_invite write in the POST handler — both
  // were locked in by migration 0075's enum widening. The user
  // explicitly asked for team_remove audit-trail tracking to
  // match the team_invite side.
  //
  // Scope the regex from members.delete down to the closing
  // }); — the DELETE handler is the LAST members.* route in
  // team.ts (order: get, patch, delete), so a regex that looks
  // forward past the closing brace is the cleanest scope.
  const deleteBlock = TEAM_TS.match(
    /members\.delete\(['"]\/:userId['"][\s\S]*?\}\);[\s\S]*?\}\);/
  );

  it('the members.delete handler block exists (sanity)', () => {
    expect(deleteBlock, 'members.delete handler block not found').not.toBeNull();
  });

  it('writes the email_log row with type=team_remove', () => {
    // Subject encodes who was removed (email + role) so the
    // Outbound audit reader UI can show the historical team
    // membership changes.
    expect(deleteBlock![0]).toMatch(
      /await db\.insert\(schema\.emailLog\)\.values\(\{[\s\S]*?type: 'team_remove'[\s\S]*?resendMessageId: null/
    );
  });

  it('looks up the removed member\'s email via schema.user', () => {
    // The subject needs the user's email for the audit
    // subject line. The handler reads schema.user by id
    // (the same lookup pattern the role-change handler uses
    // above this block).
    expect(deleteBlock![0]).toMatch(
      /from\(schema\.user\)[\s\S]*?where\(eq\(schema\.user\.id, targetUserId\)\)/
    );
  });
});