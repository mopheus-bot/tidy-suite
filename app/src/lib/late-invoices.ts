/**
 * Late-invoice aging + reminder cadence logic (v0.8, week 10).
 *
 * Pure functions, no I/O. Tested in src/lib/__tests__/late-invoices.test.ts.
 * The cron handler in src/cron.ts wires these into the daily schedule.
 *
 * **Aging buckets** — standard 30/60/90 reporting, used by the
 * `/app/invoices` summary banner so operators can see at a glance how
 * much money is past due and how stale the worst invoices are.
 *
 * **Reminder cadence** — 1, 7, 30, 60 days past due. The cron only
 * sends a reminder for a given (invoice, bucket) pair ONCE, gated by
 * the `invoice_reminders` idempotency table. So a re-run within the
 * same day is safe, and a re-run on day 2 won't re-send the day-1
 * reminder. The next bucket fires only when the invoice crosses the
 * 7/30/60 threshold.
 *
 * **No real sends from this file.** `handleScheduled` in src/cron.ts
 * is the integration point; it calls these pure functions to decide
 * what to do, then does the actual Resend call via trySendEmail.
 * `RESEND_API_KEY` not being set is non-fatal: the cron logs and
 * moves on (operators won't get reminders until the secret is
 * configured, but the app stays up).
 */
import type { Env } from './env';

export const DAY_MS = 24 * 60 * 60 * 1000;

/** Buckets used by the /app/invoices aging summary. */
export const AGING_BUCKETS = ['current', '1-30', '31-60', '90+'] as const;
export type AgingBucket = (typeof AGING_BUCKETS)[number];

/** Cadence for the late-invoice reminder cron. */
export const REMINDER_BUCKETS = ['1', '7', '30', '60'] as const;
export type ReminderBucket = (typeof REMINDER_BUCKETS)[number];

/**
 * How many days past `dueDate` an invoice is. Negative = not yet due.
 * Floored to whole days using UTC midnight (matches how the cron
 * computes "today"). Null if `dueDate` is null.
 */
export function daysPastDue(dueDate: Date | null | undefined, now: Date): number | null {
  if (!dueDate) return null;
  const todayUtcMidnight = Date.UTC(
    now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()
  );
  const dueUtcMidnight = Date.UTC(
    dueDate.getUTCFullYear(), dueDate.getUTCMonth(), dueDate.getUTCDate()
  );
  return Math.floor((todayUtcMidnight - dueUtcMidnight) / DAY_MS);
}

/**
 * Map an invoice's days-past-due to its aging bucket. Returns 'current'
 * for not-yet-due or null dueDate. Buckets are 30/60/90+.
 */
export function agingBucket(daysPastDue: number | null): AgingBucket {
  if (daysPastDue === null) return 'current';
  if (daysPastDue <= 0) return 'current';
  if (daysPastDue <= 30) return '1-30';
  if (daysPastDue <= 60) return '31-60';
  return '90+';
}

/**
 * Given a days-past-due value, return the highest-priority reminder
 * bucket that should be sent right now. Returns null if no reminder is
 * due (either invoice isn't overdue yet, or we've already passed the
 * 60-day threshold and should stop).
 *
 * Examples:
 *   - 0 days past due → null (not yet)
 *   - 1 day past due → '1' (send day-1)
 *   - 5 days past due → '1' (already past day-1, but the 7-day bucket
 *     hasn't been crossed; if the day-1 reminder was already sent,
 *     nothing to do here — the caller checks the idempotency table)
 *   - 7 days past due → '7' (send day-7; day-1 was sent earlier)
 *   - 30 days past due → '30' (send day-30)
 *   - 60 days past due → '60' (final notice)
 *   - 90 days past due → null (give up, mark collections / write off)
 */
export function nextReminderBucket(daysPastDue: number | null): ReminderBucket | null {
  if (daysPastDue === null || daysPastDue <= 0) return null;
  if (daysPastDue >= 1 && daysPastDue < 7) return '1';
  if (daysPastDue >= 7 && daysPastDue < 30) return '7';
  if (daysPastDue >= 30 && daysPastDue < 60) return '30';
  if (daysPastDue >= 60 && daysPastDue < 90) return '60';
  return null;
}

/** Human-readable label for a reminder bucket. */
export function reminderLabel(bucket: ReminderBucket, daysPast: number): string {
  switch (bucket) {
    case '1': return `${daysPast} day${daysPast === 1 ? '' : 's'} past due`;
    case '7': return `${daysPast} days past due`;
    case '30': return `${daysPast} days past due — please review`;
    case '60': return `${daysPast} days past due — final notice`;
  }
}

/**
 * Build the shape the /app/invoices page consumes for its aging
 * summary banner. Caller passes the org's invoices + today's date.
 * The four buckets are always present (zero counts when empty) so the
 * UI doesn't need to handle missing keys.
 */
export type AgingReport = {
  asOf: number; // ms timestamp
  buckets: Record<AgingBucket, { count: number; totalCents: number }>;
  totalOverdueCents: number;
  totalOverdueCount: number;
};

export function buildAgingReport(
  invoices: Array<{ dueDate: Date | null; totalCents: number; status: string }>,
  now: Date
): AgingReport {
  const buckets: Record<AgingBucket, { count: number; totalCents: number }> = {
    'current': { count: 0, totalCents: 0 },
    '1-30':    { count: 0, totalCents: 0 },
    '31-60':   { count: 0, totalCents: 0 },
    '90+':     { count: 0, totalCents: 0 },
  };
  for (const inv of invoices) {
    // Only sent/overdue invoices count toward aging — drafts and
    // voids are excluded (the operator hasn't asked for payment yet).
    if (inv.status !== 'sent' && inv.status !== 'overdue') continue;
    const dpd = daysPastDue(inv.dueDate, now);
    const bucket = agingBucket(dpd);
    buckets[bucket].count += 1;
    buckets[bucket].totalCents += inv.totalCents;
  }
  const totalOverdueCents = buckets['1-30'].totalCents + buckets['31-60'].totalCents + buckets['90+'].totalCents;
  const totalOverdueCount = buckets['1-30'].count + buckets['31-60'].count + buckets['90+'].count;
  return {
    asOf: now.getTime(),
    buckets,
    totalOverdueCents,
    totalOverdueCount,
  };
}

/** Email template selection by bucket. */
export function reminderSubject(bucket: ReminderBucket, invoiceNumber: string, daysPast: number): string {
  switch (bucket) {
    case '1':  return `Quick reminder — ${invoiceNumber} is ${daysPast} day past due`;
    case '7':  return `Following up — ${invoiceNumber} is ${daysPast} days past due`;
    case '30': return `${invoiceNumber} is ${daysPast} days past due — please review`;
    case '60': return `Final notice — ${invoiceNumber} is ${daysPast} days past due`;
  }
}
