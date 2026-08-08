/**
 * Tests for the late-invoice pure helpers (v0.8, week 10).
 *
 * No I/O. No DB. No Resend. Just the math + the bucket logic.
 * The cron integration is tested in src/__tests__/cron-late-invoices.test.ts
 * (which DOES touch the DB but uses an in-memory SQLite via
 * better-sqlite3 — no Resend mocks because trySendEmail is a no-op
 * without RESEND_API_KEY).
 */
import { describe, it, expect } from 'vitest';
import {
  daysPastDue,
  agingBucket,
  nextReminderBucket,
  buildAgingReport,
  reminderSubject,
  AGING_BUCKETS,
  REMINDER_BUCKETS,
  type ReminderBucket,
} from '../late-invoices';

const DAY_MS = 24 * 60 * 60 * 1000;

// Anchor: 2026-08-08 14:00 UTC (the cron's "day boundary").
const NOW = new Date(Date.UTC(2026, 7, 8, 14, 0, 0));

function daysAgo(n: number): Date {
  return new Date(NOW.getTime() - n * DAY_MS);
}
function daysFromNow(n: number): Date {
  return new Date(NOW.getTime() + n * DAY_MS);
}

describe('daysPastDue', () => {
  it('returns 0 for today', () => {
    const today = new Date(Date.UTC(2026, 7, 8, 23, 59, 59));
    expect(daysPastDue(today, NOW)).toBe(0);
  });

  it('returns positive N for N days past due', () => {
    expect(daysPastDue(daysAgo(1), NOW)).toBe(1);
    expect(daysPastDue(daysAgo(7), NOW)).toBe(7);
    expect(daysPastDue(daysAgo(30), NOW)).toBe(30);
    expect(daysPastDue(daysAgo(60), NOW)).toBe(60);
    expect(daysPastDue(daysAgo(120), NOW)).toBe(120);
  });

  it('returns negative for future due dates', () => {
    expect(daysPastDue(daysFromNow(7), NOW)).toBe(-7);
  });

  it('returns null when dueDate is null', () => {
    expect(daysPastDue(null, NOW)).toBeNull();
  });

  it('floors to UTC midnight (time-of-day does not count)', () => {
    // 2026-08-07 23:59 UTC due, NOW is 2026-08-08 14:00 UTC.
    // Both are "Aug 7" and "Aug 8" in UTC, so 1 day past due.
    const due = new Date(Date.UTC(2026, 7, 7, 23, 59, 0));
    expect(daysPastDue(due, NOW)).toBe(1);
  });
});

describe('agingBucket', () => {
  it('returns "current" for null', () => {
    expect(agingBucket(null)).toBe('current');
  });
  it('returns "current" for 0 or negative', () => {
    expect(agingBucket(0)).toBe('current');
    expect(agingBucket(-7)).toBe('current');
  });
  it('returns "1-30" for 1-30 days overdue', () => {
    expect(agingBucket(1)).toBe('1-30');
    expect(agingBucket(7)).toBe('1-30');
    expect(agingBucket(30)).toBe('1-30');
  });
  it('returns "31-60" for 31-60 days', () => {
    expect(agingBucket(31)).toBe('31-60');
    expect(agingBucket(45)).toBe('31-60');
    expect(agingBucket(60)).toBe('31-60');
  });
  it('returns "90+" for 61+ days', () => {
    // 4-bucket scheme (per AGING_BUCKETS): 1-30, 31-60, 90+.
    // 61+ skips 60-90 and goes straight to 90+ for operator visibility.
    expect(agingBucket(61)).toBe('90+');
    expect(agingBucket(90)).toBe('90+');
    expect(agingBucket(365)).toBe('90+');
  });
  it('exposes AGING_BUCKETS in the canonical order', () => {
    expect(AGING_BUCKETS).toEqual(['current', '1-30', '31-60', '90+']);
  });
});

describe('nextReminderBucket', () => {
  it('returns null for not-yet-due', () => {
    expect(nextReminderBucket(null)).toBeNull();
    expect(nextReminderBucket(0)).toBeNull();
    expect(nextReminderBucket(-7)).toBeNull();
  });
  it('returns "1" for days 1-6 overdue (day-1 reminder window)', () => {
    expect(nextReminderBucket(1)).toBe('1');
    expect(nextReminderBucket(3)).toBe('1');
    expect(nextReminderBucket(6)).toBe('1');
  });
  it('returns "7" for days 7-29', () => {
    expect(nextReminderBucket(7)).toBe('7');
    expect(nextReminderBucket(14)).toBe('7');
    expect(nextReminderBucket(29)).toBe('7');
  });
  it('returns "30" for days 30-59', () => {
    expect(nextReminderBucket(30)).toBe('30');
    expect(nextReminderBucket(45)).toBe('30');
    expect(nextReminderBucket(59)).toBe('30');
  });
  it('returns "60" for days 60-89 (final notice window)', () => {
    expect(nextReminderBucket(60)).toBe('60');
    expect(nextReminderBucket(75)).toBe('60');
    expect(nextReminderBucket(89)).toBe('60');
  });
  it('returns null for 90+ days (give up, no more auto-emails)', () => {
    expect(nextReminderBucket(90)).toBeNull();
    expect(nextReminderBucket(365)).toBeNull();
  });
  it('exposes REMINDER_BUCKETS in the canonical order', () => {
    expect(REMINDER_BUCKETS).toEqual(['1', '7', '30', '60']);
  });
});

describe('reminderSubject', () => {
  it('day-1 uses singular "day"', () => {
    expect(reminderSubject('1', 'INV-001', 1)).toBe('Quick reminder — INV-001 is 1 day past due');
  });
  it('day-7+ uses plural "days"', () => {
    expect(reminderSubject('7', 'INV-001', 7)).toBe('Following up — INV-001 is 7 days past due');
    expect(reminderSubject('30', 'INV-001', 30)).toBe('INV-001 is 30 days past due — please review');
    expect(reminderSubject('60', 'INV-001', 60)).toBe('Final notice — INV-001 is 60 days past due');
  });
});

describe('buildAgingReport', () => {
  it('returns all four buckets with zero counts when no invoices', () => {
    const report = buildAgingReport([], NOW);
    expect(report.buckets).toEqual({
      'current': { count: 0, totalCents: 0 },
      '1-30': { count: 0, totalCents: 0 },
      '31-60': { count: 0, totalCents: 0 },
      '90+': { count: 0, totalCents: 0 },
    });
    expect(report.totalOverdueCents).toBe(0);
    expect(report.totalOverdueCount).toBe(0);
  });

  it('excludes drafts and voids (only sent/overdue count)', () => {
    const report = buildAgingReport([
      { dueDate: daysAgo(7), totalCents: 10000, status: 'draft' },     // ignored
      { dueDate: daysAgo(7), totalCents: 20000, status: 'void' },      // ignored
      { dueDate: daysAgo(7), totalCents: 30000, status: 'sent' },      // 1-30
      { dueDate: daysAgo(45), totalCents: 40000, status: 'overdue' },  // 31-60
      { dueDate: daysAgo(100), totalCents: 50000, status: 'sent' },    // 90+
    ], NOW);
    expect(report.buckets['1-30']).toEqual({ count: 1, totalCents: 30000 });
    expect(report.buckets['31-60']).toEqual({ count: 1, totalCents: 40000 });
    expect(report.buckets['90+']).toEqual({ count: 1, totalCents: 50000 });
    expect(report.buckets['current']).toEqual({ count: 0, totalCents: 0 });
    expect(report.totalOverdueCents).toBe(30000 + 40000 + 50000);
    expect(report.totalOverdueCount).toBe(3);
  });

  it('buckets invoices correctly by days-past-due', () => {
    const report = buildAgingReport([
      { dueDate: daysFromNow(7), totalCents: 100, status: 'sent' },     // current
      { dueDate: NOW, totalCents: 200, status: 'sent' },              // current (due today)
      { dueDate: daysAgo(1), totalCents: 300, status: 'sent' },       // 1-30
      { dueDate: daysAgo(30), totalCents: 400, status: 'sent' },      // 1-30 (boundary)
      { dueDate: daysAgo(31), totalCents: 500, status: 'overdue' },   // 31-60
      { dueDate: daysAgo(60), totalCents: 600, status: 'overdue' },   // 31-60 (boundary)
      { dueDate: daysAgo(61), totalCents: 700, status: 'overdue' },   // 90+
      { dueDate: daysAgo(365), totalCents: 800, status: 'sent' },     // 90+
    ], NOW);
    expect(report.buckets['current'].count).toBe(2);
    expect(report.buckets['1-30'].count).toBe(2);
    expect(report.buckets['31-60'].count).toBe(2);
    expect(report.buckets['90+'].count).toBe(2);
    expect(report.buckets['current'].totalCents).toBe(300); // 100 + 200
    expect(report.buckets['90+'].totalCents).toBe(1500);   // 700 + 800
    expect(report.totalOverdueCents).toBe(300 + 500 + 600 + 700 + 800 + 400);
  });

  it('buckets invoices with null dueDate as "current" (no dueDate = not yet overdue)', () => {
    const report = buildAgingReport([
      { dueDate: null, totalCents: 99999, status: 'sent' },
    ], NOW);
    expect(report.buckets['current'].count).toBe(1);
    expect(report.buckets['current'].totalCents).toBe(99999);
    expect(report.totalOverdueCents).toBe(0);
  });
});
