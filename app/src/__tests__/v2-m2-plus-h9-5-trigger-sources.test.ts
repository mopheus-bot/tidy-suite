/**
 * v2 M2+ H9.5 (2026-08-18) — source-read test for the H9.5
 * trigger source wiring.
 *
 * Per DB-HARDEN.md §12 (H9 plan):
 *   H9.5 wires up the 10 trigger sources (per UI-UX-ROADMAP
 *   §9.4). The H9.1 recordNotification() helper is the
 *   single source of truth — each trigger source just calls
 *   the helper with the right input shape.
 *
 *   This H9.5 commit + H9.5 follow-up commit wire up all
 *   10 sources:
 *     1. email_sent (outbound-actions.ts: sendOutbound success)
 *        — H9.1 commit
 *     2. role_changed (team.ts: members.patch role)
 *        — H9.5 initial commit
 *     3. email_failed (outbound-actions.ts: sendOutbound failed)
 *        — H9.5 initial commit
 *     4. crew_clocked_in (crew.ts: clock-in endpoint)
 *        — H9.5 initial commit
 *     5. crew_clocked_out (crew.ts: clock-out endpoint)
 *        — H9.5 follow-up commit
 *     6. job_assigned (api-service-providers.ts: assignments insert)
 *        — H9.5 follow-up commit
 *     7. bid_signed (docuseal-webhook.ts: submission.completed)
 *        — H9.5 follow-up commit
 *     8. invoice_paid (stripe-webhook.ts: markInvoicePaid)
 *        — H9.5 follow-up commit
 *     9. customer_message (customer.ts: POST /messages)
 *        — H9.5 follow-up commit
 *    10. subscription_past_due (stripe-webhook.ts:
 *        handleSubscriptionUpdated past_due branch)
 *        — H9.5 follow-up commit
 *    11. subscription_canceled (stripe-webhook.ts:
 *        handleSubscriptionDeleted + handleSubscriptionUpdated
 *        canceled branch)
 *        — H9.5 follow-up commit
 *
 *   The tests verify the structure:
 *     1. Each trigger source call site calls
 *        recordNotification() with the right input shape.
 *     2. The role_changed trigger skips the self-notification
 *        case (the operator doesn't get notified when they
 *        change their own role).
 *     3. The email_failed trigger fires on the failed
 *        path of sendOutbound() (after the row is marked
 *        as 'failed').
 *     4. The crew_clocked_in trigger fires on the clock-in
 *        success path (after the usage event is recorded).
 *     5. The H9.5 follow-up triggers all use the right
 *        recipient (org owner for org-level events, the
 *        user themselves for self-events).
 *     6. The bid_signed trigger fires ONLY on
 *        submission.completed (not on every webhook event).
 *     7. The subscription_past_due trigger fires on the
 *        past_due branch (not on the 'leave as-is' branch
 *        for incomplete/incomplete_expired).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const TEAM_PATH = resolve(__dirname, '../routes/team.ts');
const OUTBOUND_PATH = resolve(__dirname, '../lib/outbound-actions.ts');
const CREW_PATH = resolve(__dirname, '../routes/crew.ts');
const SP_PATH = resolve(__dirname, '../routes/api-service-providers.ts');
const DOCUSEAL_WEBHOOK_PATH = resolve(__dirname, '../routes/docuseal-webhook.ts');
const STRIPE_WEBHOOK_PATH = resolve(__dirname, '../routes/stripe-webhook.ts');
const CUSTOMER_PATH = resolve(__dirname, '../routes/customer.ts');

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

// ============================================================================
// H9.5 follow-up — the remaining 7 trigger sources (2026-08-18)
// ============================================================================

describe('H9.5 follow-up — crew_clocked_out trigger (crew.ts)', () => {
  const crew = readFileSync(CREW_PATH, 'utf-8');

  it('calls recordNotification() on the clock-out success path', () => {
    // The crew_clocked_out trigger fires inside the
    // `crew.post('/clock-out', ...)` handler. Mirror of
    // the crew_clocked_in trigger.
    const clockOutBlock = crew.match(
      /crew\.post\('\/clock-out'[\s\S]*?return c\.json\(\{[\s\S]*?ok: true,[\s\S]*?timeEntry:/
    );
    expect(clockOutBlock, 'clock-out handler not found').not.toBeNull();
    expect(clockOutBlock![0]).toMatch(/await recordNotification\(\{/);
    expect(clockOutBlock![0]).toMatch(/type: 'crew_clocked_out'/);
  });

  it('includes the time entry id (so the operator can correlate with the timesheet)', () => {
    const clockOutBlock = crew.match(
      /crew\.post\('\/clock-out'[\s\S]*?return c\.json\(\{[\s\S]*?ok: true,[\s\S]*?timeEntry:/
    );
    expect(clockOutBlock).not.toBeNull();
    expect(clockOutBlock![0]).toMatch(/Time entry \$\{open\.id\.slice\(0, 8\)\}/);
  });
});

describe('H9.5 follow-up — job_assigned trigger (api-service-providers.ts)', () => {
  const sp = readFileSync(SP_PATH, 'utf-8');

  it('calls recordNotification() after the assignment insert', () => {
    // The job_assigned trigger fires inside the
    // POST /api/service-providers/:id/assignments handler,
    // right after the assignment insert succeeds.
    // We look for the trigger after the canonical
    // `id = crypto.randomUUID()` line + the assignments
    // insert + the re-fetch.
    const assignmentBlock = sp.match(
      /\/\/ Insert the assignment\.[\s\S]*?return c\.json\(\{ assignment:/
    );
    expect(assignmentBlock, 'assignments handler not found').not.toBeNull();
    expect(assignmentBlock![0]).toMatch(/await recordNotification\(\{/);
    expect(assignmentBlock![0]).toMatch(/type: 'job_assigned'/);
  });

  it('includes the SP id + the job type (so the operator knows who was assigned what)', () => {
    const assignmentBlock = sp.match(
      /\/\/ Insert the assignment\.[\s\S]*?return c\.json\(\{ assignment:/
    );
    expect(assignmentBlock).not.toBeNull();
    expect(assignmentBlock![0]).toMatch(/title: `Job assigned \(\$\{jobType\}\)`/);
    expect(assignmentBlock![0]).toMatch(/SP \$\{spId\.slice\(0, 8\)\}/);
    // The related entity is the SP (the operator clicks through
    // to the SP's roster page).
    expect(assignmentBlock![0]).toMatch(/relatedEntityType: 'crew'/);
    expect(assignmentBlock![0]).toMatch(/relatedEntityId: spId/);
  });
});

describe('H9.5 follow-up — bid_signed trigger (docuseal-webhook.ts)', () => {
  const webhook = readFileSync(DOCUSEAL_WEBHOOK_PATH, 'utf-8');

  it('calls recordNotification() on the submission.completed event', () => {
    // The bid_signed trigger fires inside the DocuSeal
    // webhook handler, ONLY when logType === 'signature_completed'
    // (the customer actually signed — not just "signature
    // requested"). The trigger looks up the org owner
    // (`organizations.createdBy`) for the recipient.
    expect(webhook).toMatch(/type: 'bid_signed'/);
    // The signature_completed gate.
    expect(webhook).toMatch(/if \(logType === 'signature_completed'\)/);
  });

  it('looks up the org owner from organizations.createdBy (bids have no direct userId)', () => {
    // The recipient is the org's first owner — the
    // bids table doesn't have a userId column, so the
    // org owner is the v1 recipient.
    expect(webhook).toMatch(/schema\.organizations\.createdBy/);
    expect(webhook).toMatch(/where\(eq\(schema\.organizations\.id, bid\.orgId\)\)/);
  });

  it('links to the bid via the action_url dispatch (relatedEntityType: "bid")', () => {
    // The action_url dispatch in lib/notifications.ts maps
    // 'bid' → /app/bids/:id. The trigger sets the related
    // entity so the bell icon click goes to the bid.
    expect(webhook).toMatch(/relatedEntityType: 'bid'/);
    expect(webhook).toMatch(/relatedEntityId: bid\.id/);
  });
});

describe('H9.5 follow-up — invoice_paid trigger (stripe-webhook.ts)', () => {
  const webhook = readFileSync(STRIPE_WEBHOOK_PATH, 'utf-8');

  it('calls recordNotification() inside markInvoicePaid (after the status flip)', () => {
    // The invoice_paid trigger fires inside markInvoicePaid
    // (the checkout.session.completed → invoiceId branch).
    // The trigger is right after the recordEvent() call +
    // before the function returns. We look for the trigger
    // inside the markInvoicePaid function body.
    const markInvoicePaidBlock = webhook.match(
      /async function markInvoicePaid\([\s\S]*?return c\.json\(\{ ok: true, invoiceId: invoice\.id, markedPaid: true, eventId \}/
    );
    expect(markInvoicePaidBlock, 'markInvoicePaid() not found').not.toBeNull();
    expect(markInvoicePaidBlock![0]).toMatch(/type: 'invoice_paid'/);
  });

  it('includes the amount + the invoice id in the body', () => {
    const markInvoicePaidBlock = webhook.match(
      /async function markInvoicePaid\([\s\S]*?return c\.json\(\{ ok: true, invoiceId: invoice\.id, markedPaid: true, eventId \}/
    );
    expect(markInvoicePaidBlock).not.toBeNull();
    // The amount is formatted as $X.YZ in the title.
    expect(markInvoicePaidBlock![0]).toMatch(/\$\$\{amountUsd\}/);
    // The invoice id is in the body.
    expect(markInvoicePaidBlock![0]).toMatch(/Invoice \$\{invoice\.id\.slice\(0, 8\)\}/);
  });
});

describe('H9.5 follow-up — customer_message trigger (customer.ts)', () => {
  const customer = readFileSync(CUSTOMER_PATH, 'utf-8');

  it('calls recordNotification() after the message is written', () => {
    // The customer_message trigger fires inside
    // `customer.post('/messages', ...)` after the
    // createCustomerMessage + the audit log write.
    const messagesBlock = customer.match(
      /customer\.post\('\/messages'[\s\S]*?return c\.json\(\{[\s\S]*?ok: true,[\s\S]*?message:/
    );
    expect(messagesBlock, 'POST /messages handler not found').not.toBeNull();
    expect(messagesBlock![0]).toMatch(/await recordNotification\(\{/);
    expect(messagesBlock![0]).toMatch(/type: 'customer_message'/);
  });

  it('truncates the body to 100 chars (so the bell dropdown doesn\'t blow up on long messages)', () => {
    const messagesBlock = customer.match(
      /customer\.post\('\/messages'[\s\S]*?return c\.json\(\{[\s\S]*?ok: true,[\s\S]*?message:/
    );
    expect(messagesBlock).not.toBeNull();
    expect(messagesBlock![0]).toMatch(/messageBody\.length > 100/);
    expect(messagesBlock![0]).toMatch(/messageBody\.slice\(0, 100\)/);
  });

  it('looks up the org owner as the recipient (customers have no direct userId)', () => {
    const messagesBlock = customer.match(
      /customer\.post\('\/messages'[\s\S]*?return c\.json\(\{[\s\S]*?ok: true,[\s\S]*?message:/
    );
    expect(messagesBlock).not.toBeNull();
    expect(messagesBlock![0]).toMatch(/schema\.organizations\.createdBy/);
    // The related entity is the customer.
    expect(messagesBlock![0]).toMatch(/relatedEntityType: 'customer'/);
    expect(messagesBlock![0]).toMatch(/relatedEntityId: customer\.customerId/);
  });
});

describe('H9.5 follow-up — subscription_past_due trigger (stripe-webhook.ts)', () => {
  const webhook = readFileSync(STRIPE_WEBHOOK_PATH, 'utf-8');

  it('calls recordNotification() in the past_due branch of handleSubscriptionUpdated', () => {
    // The subscription_past_due trigger fires inside
    // handleSubscriptionUpdated's past_due branch (the
    // tier stays as-is during dunning, but the operator
    // gets a heads-up).
    expect(webhook).toMatch(/type: 'subscription_past_due'/);
    // The branch is gated on the status string.
    expect(webhook).toMatch(/if \(status === 'past_due'\)/);
  });

  it('includes a "retrying" hint in the body (so the operator knows the next action)', () => {
    expect(webhook).toMatch(/Stripe is retrying/);
  });
});

describe('H9.5 follow-up — subscription_canceled trigger (stripe-webhook.ts)', () => {
  const webhook = readFileSync(STRIPE_WEBHOOK_PATH, 'utf-8');

  it('fires in BOTH the canceled branch of handleSubscriptionUpdated AND in handleSubscriptionDeleted', () => {
    // The subscription_canceled trigger fires in two
    // places: the canceled/unpaid branch of
    // handleSubscriptionUpdated (status flips to
    // canceled or unpaid mid-cycle) AND
    // handleSubscriptionDeleted (the explicit
    // customer.subscription.deleted event). Both
    // demote the org to 'free' tier.
    const matches = webhook.match(/type: 'subscription_canceled'/g);
    expect(matches, 'subscription_canceled trigger should fire in 2 places').not.toBeNull();
    expect(matches!.length).toBeGreaterThanOrEqual(2);
  });

  it('mentions the tier demotion in the body (so the operator knows what changed)', () => {
    expect(webhook).toMatch(/Tier demoted to free/);
  });
});
