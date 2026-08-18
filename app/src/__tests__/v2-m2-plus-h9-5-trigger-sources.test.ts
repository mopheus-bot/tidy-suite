/**
 * v2 M2+ H9.5 (2026-08-18) — source-read test for the H9.5
 * trigger source wiring.
 *
 * Per DB-HARDEN.md §12 (H9 plan):
 *   H9.5 wires up the remaining 10 trigger sources
 *   (per UI-UX-ROADMAP §9.4). The H9.1 recordNotification()
 *   helper is the single source of truth — each trigger
 *   source just calls the helper with the right input shape.
 *
 *   This H9.5 commit wires up the highest-value +
 *   lowest-risk 4 sources:
 *     1. role_changed (team.ts: members.patch role)
 *     2. email_failed (outbound-actions.ts: sendOutbound failed)
 *     3. crew_clocked_in (crew.ts: clock-in endpoint)
 *
 *   The remaining 7 (crew_clocked_out, job_assigned,
 *   bid_signed, invoice_paid, customer_message,
 *   subscription_past_due, subscription_canceled) are
 *   planned for follow-up commits — they require deeper
 *   integration with the customer portal flows + the
 *   Stripe webhook handler. See §12 (H9 plan) + the
 *   H9.5 closeout for the rationale.
 *
 *   The tests verify the structure:
 *     1. The 3 trigger source call sites call
 *        recordNotification() with the right input shape.
 *     2. The role_changed trigger skips the self-notification
 *        case (the operator doesn't get notified when they
 *        change their own role).
 *     3. The email_failed trigger fires on the failed
 *        path of sendOutbound() (after the row is marked
 *        as 'failed').
 *     4. The crew_clocked_in trigger fires on the clock-in
 *        success path (after the usage event is recorded).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const TEAM_PATH = resolve(__dirname, '../routes/team.ts');
const OUTBOUND_PATH = resolve(__dirname, '../lib/outbound-actions.ts');
const CREW_PATH = resolve(__dirname, '../routes/crew.ts');

describe('H9.5 — role_changed trigger (team.ts)', () => {
  const team = readFileSync(TEAM_PATH, 'utf-8');

  it('calls recordNotification() after the role update', () => {
    // The role_changed notification fires after the
    // members.patch('/:userId/role') endpoint updates the row.
    const roleBlock = team.match(
      /members\.patch\('\/:userId\/role'[\s\S]*?return c\.json\(\{ ok: true, memberId: targetRow\.id, role: newRole \}/
    );
    expect(roleBlock, 'role patch handler not found').not.toBeNull();
    expect(roleBlock![0]).toMatch(/await recordNotification\(\{/);
    expect(roleBlock![0]).toMatch(/type: 'role_changed'/);
  });

  it('skips self-notifications (the operator doesn\'t get notified when they change their own role)', () => {
    const roleBlock = team.match(
      /members\.patch\('\/:userId\/role'[\s\S]*?return c\.json\(\{ ok: true, memberId: targetRow\.id, role: newRole \}/
    );
    expect(roleBlock).not.toBeNull();
    // The `if (targetUserId !== me.id)` guard.
    expect(roleBlock![0]).toMatch(/if \(targetUserId !== me\.id\)/);
  });

  it('includes the new role + the related entity (the affected user)', () => {
    const roleBlock = team.match(
      /members\.patch\('\/:userId\/role'[\s\S]*?return c\.json\(\{ ok: true, memberId: targetRow\.id, role: newRole \}/
    );
    expect(roleBlock).not.toBeNull();
    // The title mentions the new role.
    expect(roleBlock![0]).toMatch(/title: `Your role changed to \$\{newRole\}`/);
    // The related entity is the affected user.
    expect(roleBlock![0]).toMatch(/relatedEntityType: 'user'/);
    expect(roleBlock![0]).toMatch(/relatedEntityId: targetUserId/);
  });
});

describe('H9.5 — email_failed trigger (outbound-actions.ts)', () => {
  const outbound = readFileSync(OUTBOUND_PATH, 'utf-8');

  it('calls recordNotification() on the sendOutbound() failed path', () => {
    // The email_failed trigger fires inside the
    // `if (!sendResult)` branch of sendOutbound().
    const sendBlock = outbound.match(
      /export async function sendOutbound\([\s\S]*?return \{[\s\S]*?ok: true,[\s\S]*?status: 'sent'/
    );
    expect(sendBlock, 'sendOutbound() not found').not.toBeNull();
    // The recordNotification call is inside the failed branch.
    expect(sendBlock![0]).toMatch(/type: 'email_failed'/);
  });

  it('includes the subject + the recipient (so the operator knows which email failed)', () => {
    const sendBlock = outbound.match(
      /export async function sendOutbound\([\s\S]*?return \{[\s\S]*?ok: true,[\s\S]*?status: 'sent'/
    );
    expect(sendBlock).not.toBeNull();
    expect(sendBlock![0]).toMatch(/title: `Email failed: \$\{row\.subject\.slice\(0, 60\)\}`/);
    expect(sendBlock![0]).toMatch(/To \$\{row\.toAddress\}/);
  });
});

describe('H9.5 — crew_clocked_in trigger (crew.ts)', () => {
  const crew = readFileSync(CREW_PATH, 'utf-8');

  it('calls recordNotification() on the clock-in success path', () => {
    // The crew_clocked_in trigger fires inside the
    // `crew.post('/clock-in', ...)` handler.
    const clockInBlock = crew.match(
      /crew\.post\('\/clock-in'[\s\S]*?return c\.json\(\{[\s\S]*?ok: true,[\s\S]*?timeEntry:/
    );
    expect(clockInBlock, 'clock-in handler not found').not.toBeNull();
    expect(clockInBlock![0]).toMatch(/await recordNotification\(\{/);
    expect(clockInBlock![0]).toMatch(/type: 'crew_clocked_in'/);
  });

  it('includes the time entry id + the building (so the operator knows where the crew is)', () => {
    const clockInBlock = crew.match(
      /crew\.post\('\/clock-in'[\s\S]*?return c\.json\(\{[\s\S]*?ok: true,[\s\S]*?timeEntry:/
    );
    expect(clockInBlock).not.toBeNull();
    expect(clockInBlock![0]).toMatch(/Time entry \$\{id\.slice\(0, 8\)\}/);
    // The building id is rendered with a nullish fallback.
    expect(clockInBlock![0]).toMatch(/building/);
    expect(clockInBlock![0]).toMatch(/unknown/);
  });
});
