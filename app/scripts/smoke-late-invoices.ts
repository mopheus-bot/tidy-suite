/**
 * Smoke test for the late-invoice cron handler (v0.8, week 10).
 *
 * Runs against the LOCAL D1 (same one `pnpm db:migrate:local` writes
 * to). Seeds two test orgs with customers and invoices at various
 * due dates, invokes the cron handler, and asserts the right rows
 * were created. Re-runs to prove idempotency.
 *
 * Multi-tenant: org A's invoices must NOT generate reminders that
 * show up in org B's bucket. The `byOrg` group-by in
 * processLateInvoices is the unit under test.
 *
 * NO real emails are sent. `trySendEmail` is a no-op without
 * RESEND_API_KEY, so the cron logs the "would-send" intent via
 * `invoice_reminders` rows but the Resend API is never called.
 *
 * UPDATE 2026-08-08 (Path C): Resend account owner is tidy-test-account@proton.me,
 * so the smoke uses tidy-test-account@proton.me as the customer contact email
 * and Resend accepts the send without domain verification. The user keeps
 * test@example.com for the production cut-over domain; for now, sending
 * directly to the Resend account owner proves the wire end-to-end.
 * The `resendMessageId` assertion confirms the Resend API accepted
 * the send. Operator checks the tidy-test-account@proton.me inbox.
 *
 * Usage:
 *   pnpm tsx scripts/smoke-late-invoices.ts
 *
 * Exits 0 on success, 1 on any assertion failure. Prints a human-
 * readable summary so the operator can eyeball the result.
 */
import { getPlatformProxy } from 'wrangler';
import { eq, and, inArray } from 'drizzle-orm';
import type { Env } from '../src/lib/env';
import { handleScheduled } from '../src/cron';
import { getDb } from '../src/db/client';
import * as schema from '../src/db/schema';

const DAY_MS = 24 * 60 * 60 * 1000;

let failures = 0;
function assert(cond: unknown, label: string): void {
  if (cond) {
    console.log(`  ✓ ${label}`);
  } else {
    console.log(`  ✗ FAIL: ${label}`);
    failures += 1;
  }
}

function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

async function main() {
  console.log('Smoke: late-invoice cron (week 10)');
  console.log('=================================\n');

  // Get the local D1 binding via wrangler's platform proxy. This is
  // the same binding `pnpm dev` uses — no D1 mocking, no resend
  // mocking. RESEND_API_KEY is intentionally unset, so trySendEmail
  // is a no-op and no emails go out.
  const proxy = await getPlatformProxy<Env>({
    configPath: './wrangler.toml',
  });
  const env = proxy.env as unknown as Env;
  const db = getDb(env.DB);

  // -------------------------------------------------------------------------
  // Setup: two test orgs, each with one customer and three invoices at
  // different ages. Org A is the "active" org under test. Org B is
  // the multi-tenant guard — its invoices must not pollute org A's
  // reminder log.
  // -------------------------------------------------------------------------
  const suffix = Date.now().toString(36);
  const orgAId = `org_smoke_a_${suffix}`;
  const orgBId = `org_smoke_b_${suffix}`;
  const customerAId = `cust_smoke_a_${suffix}`;
  const customerBId = `cust_smoke_b_${suffix}`;
  const userAId = `user_smoke_a_${suffix}`;
  const userBId = `user_smoke_b_${suffix}`;
  const invoicePrefix = `INV-SMOKE-${suffix.toUpperCase()}`;

  const now = Date.now();
  const todayUtcMidnight = new Date(now);
  todayUtcMidnight.setUTCHours(0, 0, 0, 0);

  // Users (orgs.created_by references user.id)
  await db.insert(schema.user).values([
    { id: userAId, name: 'Smoke User A', email: `smoke-a-${suffix}@example.com` },
    { id: userBId, name: 'Smoke User B', email: `smoke-b-${suffix}@example.com` },
  ]);

  await db.insert(schema.organizations).values([
    { id: orgAId, name: `Smoke A ${suffix}`, tier: 'business', createdBy: userAId },
    { id: orgBId, name: `Smoke B ${suffix}`, tier: 'business', createdBy: userBId },
  ]);
  await db.insert(schema.customers).values([
    { id: customerAId, orgId: orgAId, name: 'Cust A', contactEmail: 'tidy-test-account@proton.me' },
    { id: customerBId, orgId: orgBId, name: 'Cust B', contactEmail: 'tidy-test-account@proton.me' },
  ]);

  // Org A: 3 invoices at different ages (5, 35, 65 days past due).
  // Org B: 1 invoice at 35 days past due (must NOT get a reminder
  // that lands in org A's log).
  const invoiceRows: typeof schema.invoices.$inferInsert[] = [
    { id: newId('inv'), orgId: orgAId, customerId: customerAId, invoiceNumber: `${invoicePrefix}-A1`, status: 'sent', subtotalCents: 10000, totalCents: 10000, dueDate: new Date(todayUtcMidnight.getTime() - 5 * DAY_MS), paidAt: null },
    { id: newId('inv'), orgId: orgAId, customerId: customerAId, invoiceNumber: `${invoicePrefix}-A2`, status: 'sent', subtotalCents: 20000, totalCents: 20000, dueDate: new Date(todayUtcMidnight.getTime() - 35 * DAY_MS), paidAt: null },
    { id: newId('inv'), orgId: orgAId, customerId: customerAId, invoiceNumber: `${invoicePrefix}-A3`, status: 'sent', subtotalCents: 30000, totalCents: 30000, dueDate: new Date(todayUtcMidnight.getTime() - 65 * DAY_MS), paidAt: null },
    { id: newId('inv'), orgId: orgBId, customerId: customerBId, invoiceNumber: `${invoicePrefix}-B1`, status: 'sent', subtotalCents: 99999, totalCents: 99999, dueDate: new Date(todayUtcMidnight.getTime() - 35 * DAY_MS), paidAt: null },
  ];
  await db.insert(schema.invoices).values(invoiceRows);
  const a1 = invoiceRows[0]!.id, a2 = invoiceRows[1]!.id, a3 = invoiceRows[2]!.id, b1 = invoiceRows[3]!.id;

  console.log(`Seeded org A=${orgAId} (3 invoices) and org B=${orgBId} (1 invoice).`);
  console.log(`Org A invoices: A1=5d, A2=35d, A3=65d past due.`);
  console.log(`Org B invoice: B1=35d past due (multi-tenant guard).\n`);

  // -------------------------------------------------------------------------
  // Run 1: process overdue invoices. Try the cron at the actual
  // scheduled-cron signature (`handleScheduled(event, env, ctx)`)
  // so we exercise the same code path that runs in production.
  // -------------------------------------------------------------------------
  console.log('Run 1: handleScheduled()');
  console.log('----------------------');
  // Pass a synthetic ScheduledEvent. The handler doesn't read it
  // beyond the type, but it MUST be present in the signature.
  const fakeEvent = { scheduledTime: now, cron: '0 14 * * *' } as unknown as ScheduledEvent;
  await handleScheduled(fakeEvent, env, {} as unknown as ExecutionContext);

  // Assert: org A's invoices all flipped sent → overdue.
  const aInvoices = await db
    .select()
    .from(schema.invoices)
    .where(inArray(schema.invoices.id, [a1, a2, a3]));
  assert(
    aInvoices.every((i) => i.status === 'overdue'),
    `all 3 org A invoices flipped sent → overdue (actual: ${aInvoices.map((i) => i.status).join(',')})`
  );

  // Assert: org A has 3 reminders in invoice_reminders, one per bucket.
  const aReminders = await db
    .select()
    .from(schema.invoiceReminders)
    .where(eq(schema.invoiceReminders.orgId, orgAId));
  const bucketsByInvoice = new Map<string, string[]>();
  for (const r of aReminders) {
    if (!bucketsByInvoice.has(r.invoiceId)) bucketsByInvoice.set(r.invoiceId, []);
    bucketsByInvoice.get(r.invoiceId)!.push(r.dayBucket);
  }
  assert(
    bucketsByInvoice.get(a1)?.includes('1'),
    `A1 (5d late) got a '1'-day reminder (actual: ${bucketsByInvoice.get(a1)?.join(',') ?? 'none'})`
  );
  assert(
    bucketsByInvoice.get(a2)?.includes('30'),
    `A2 (35d late) got a '30'-day reminder (actual: ${bucketsByInvoice.get(a2)?.join(',') ?? 'none'})`
  );
  assert(
    bucketsByInvoice.get(a3)?.includes('60'),
    `A3 (65d late) got a '60'-day reminder (actual: ${bucketsByInvoice.get(a3)?.join(',') ?? 'none'})`
  );
  assert(
    aReminders.length === 3,
    `org A has exactly 3 reminders (actual: ${aReminders.length})`
  );

  // Assert: org B's invoice is processed in the org B bucket, NOT org A.
  const bReminders = await db
    .select()
    .from(schema.invoiceReminders)
    .where(eq(schema.invoiceReminders.orgId, orgBId));
  assert(
    bReminders.length === 1,
    `org B has exactly 1 reminder (actual: ${bReminders.length})`
  );
  assert(
    bReminders[0]?.invoiceId === b1 && bReminders[0]?.dayBucket === '30',
    `org B reminder is for B1 with bucket '30' (actual: invoiceId=${bReminders[0]?.invoiceId} bucket=${bReminders[0]?.dayBucket})`
  );

  // Assert: org A's reminder log does NOT contain any entry for B1
  // (the unique index is (invoice_id, day_bucket) — cross-org
  // contention on the same invoice id is impossible by construction,
  // but we double-check the org_id is correct on org A's rows).
  const aRowsForWrongOrg = aReminders.filter((r) => r.invoiceId === b1);
  assert(
    aRowsForWrongOrg.length === 0,
    `org A's reminder log has 0 rows for B1 (multi-tenant guard; actual: ${aRowsForWrongOrg.length})`
  );

  // Assert: each reminder also wrote an email_log row (audit trail).
  const aEmailLog = await db
    .select()
    .from(schema.emailLog)
    .where(and(eq(schema.emailLog.orgId, orgAId), eq(schema.emailLog.type, 'invoice_reminder')));
  assert(
    aEmailLog.length === 3,
    `org A has 3 invoice_reminder rows in email_log (actual: ${aEmailLog.length})`
  );

  // Assert: every reminder was actually accepted by Resend (resendMessageId
  // is non-null). This proves the email wasn't a no-op — the Resend API
  // accepted the send. The user can verify the email landed in the
  // tidy-test-account@proton.me inbox (Path C: direct send to Resend account
  // owner; no domain verification required for the smoke).
  const aRemindersWithId = aReminders.filter((r) => r.resendMessageId !== null);
  assert(
    aRemindersWithId.length === 3,
    `all 3 org A reminders have a resendMessageId from Resend (actual: ${aRemindersWithId.length}/3)`
  );
  if (aRemindersWithId.length > 0) {
    console.log(`     sample resend message id: ${aRemindersWithId[0]!.resendMessageId}`);
  }

  // -------------------------------------------------------------------------
  // Run 2: re-run the cron. Idempotency: NO new rows, NO duplicate
  // sends. The unique index on (invoice_id, day_bucket) is the guard.
  // -------------------------------------------------------------------------
  console.log('\nRun 2: handleScheduled() (idempotency check)');
  console.log('------------------------------------------------');
  await handleScheduled(fakeEvent, env, {} as unknown as ExecutionContext);

  const aRemindersAfter = await db
    .select()
    .from(schema.invoiceReminders)
    .where(eq(schema.invoiceReminders.orgId, orgAId));
  assert(
    aRemindersAfter.length === 3,
    `org A still has 3 reminders after re-run (no duplicates; actual: ${aRemindersAfter.length})`
  );

  const aEmailLogAfter = await db
    .select()
    .from(schema.emailLog)
    .where(and(eq(schema.emailLog.orgId, orgAId), eq(schema.emailLog.type, 'invoice_reminder')));
  assert(
    aEmailLogAfter.length === 3,
    `org A email_log still has 3 rows after re-run (no duplicates; actual: ${aEmailLogAfter.length})`
  );

  // -------------------------------------------------------------------------
  // Cleanup: don't leave smoke rows in the local D1.
  // -------------------------------------------------------------------------
  await db.delete(schema.invoiceReminders).where(eq(schema.invoiceReminders.orgId, orgAId));
  await db.delete(schema.invoiceReminders).where(eq(schema.invoiceReminders.orgId, orgBId));
  await db.delete(schema.emailLog).where(eq(schema.emailLog.orgId, orgAId));
  await db.delete(schema.emailLog).where(eq(schema.emailLog.orgId, orgBId));
  await db.delete(schema.invoices).where(inArray(schema.invoices.id, [a1, a2, a3, b1]));
  await db.delete(schema.customers).where(inArray(schema.customers.id, [customerAId, customerBId]));
  await db.delete(schema.organizations).where(inArray(schema.organizations.id, [orgAId, orgBId]));
  await db.delete(schema.user).where(inArray(schema.user.id, [userAId, userBId]));

  console.log(`\n${failures === 0 ? '✓ all assertions passed' : `✗ ${failures} assertion(s) failed`}`);
  console.log('\nPost-run:');
  console.log('  - check the tidy-test-account@proton.me inbox for the test emails');
  console.log('  - 3 invoice_reminder emails should have arrived (one per bucket)');
  console.log('  - subject prefixes: "Quick reminder", "Following up", "Final notice"');
  if (failures > 0) process.exit(1);
  if (failures > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Smoke crashed:', err);
  process.exit(1);
});
