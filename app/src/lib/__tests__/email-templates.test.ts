/**
 * Unit tests for the email templates.
 *
 * We verify the structural shape of each template (subject, html, text)
 * and check for required content. We don't snapshot the full HTML
 * (those can drift with palette tweaks); we assert the substantive
 * content like the user's name, totals, and CTAs.
 */
import { describe, it, expect } from 'vitest';
import {
  bidSent,
  day7Email,
  day12Email,
  trialExpired,
  conciergeNotification,
} from '../email-templates';
import type { TrialHealth } from '../usage-events';

function makeHealth(overrides: Partial<TrialHealth> = {}): TrialHealth {
  return {
    score: 50,
    bucket: 'engaged',
    counts: { bid_created: 2, bid_pdf_generated: 1, login_returned: 1 },
    activeUserCount: 1,
    ...overrides,
  };
}

describe('bidSent template', () => {
  it('contains the customer name, bid title, total, and CTA', () => {
    const t = bidSent({
      customerName: 'Sarah',
      bidTitle: 'Tower 1 — Q4 2026',
      totalCents: 36432,
      visitsPerMonth: 5,
      shareUrl: 'https://tidy.tidyhq.app/share/abc123',
      fromOperatorName: 'Mike',
      fromOrgName: 'Acme Cleaning Co',
    });
    expect(t.subject).toContain('Acme Cleaning Co');
    expect(t.html).toContain('Sarah');
    expect(t.html).toContain('Tower 1 — Q4 2026');
    expect(t.html).toContain('$364.32');
    expect(t.html).toContain('5 visits');
    expect(t.html).toContain('https://tidy.tidyhq.app/share/abc123');
    expect(t.html).toContain('Open your proposal');
    expect(t.text).toContain('Sarah');
    expect(t.text).toContain('$364.32');
    expect(t.text).toContain('https://tidy.tidyhq.app/share/abc123');
    expect(t.text).toContain('Mike');
  });

  it('says "one-time" not "/ month" when visitsPerMonth is 1', () => {
    const t = bidSent({
      customerName: 'Bob',
      bidTitle: 'Single clean',
      totalCents: 15000,
      visitsPerMonth: 1,
      shareUrl: 'https://example.com/s/1',
      fromOperatorName: 'Alice',
      fromOrgName: 'Co',
    });
    expect(t.html).toContain('one-time');
    expect(t.html).not.toContain('1 visit');
  });
});

describe('day7Email template', () => {
  it('shows the health score, trial end date, and CTA', () => {
    const t = day7Email({
      firstName: 'Mike',
      orgName: 'Acme Cleaning Co',
      health: makeHealth({ score: 35, bucket: 'engaged' }),
      trialEndsAt: new Date('2026-08-21T00:00:00Z'),
      daysRemaining: 7,
      appUrl: 'https://tidy.tidyhq.app/app',
    });
    expect(t.subject).toContain('1 week');
    expect(t.html).toContain('Mike');
    expect(t.html).toContain('35/100');
    expect(t.html).toContain('Aug 21');
    expect(t.html).toContain('7 days');
    expect(t.html).toContain('Open Tidy');
    expect(t.text).toContain('Mike');
    expect(t.text).toContain('35/100');
  });

  it('handles empty usage counts gracefully', () => {
    const t = day7Email({
      firstName: 'New',
      orgName: 'Co',
      health: makeHealth({ score: 0, bucket: 'at_risk', counts: {} }),
      trialEndsAt: new Date('2026-08-21T00:00:00Z'),
      daysRemaining: 7,
      appUrl: 'https://tidy.tidyhq.app/app',
    });
    expect(t.html).toContain('Nothing yet');
    expect(t.text).toContain('Nothing yet');
  });
});

describe('day12Email template', () => {
  it('shows 2 days left and the org drop', () => {
    const t = day12Email({
      firstName: 'Mike',
      orgName: 'Acme',
      health: makeHealth({ score: 80, bucket: 'convert_ready' }),
      trialEndsAt: new Date('2026-08-21T00:00:00Z'),
      daysRemaining: 2,
      appUrl: 'https://tidy.tidyhq.app/app',
    });
    expect(t.subject).toContain('2 days left');
    expect(t.html).toContain('2 days left');
    expect(t.html).toContain('Acme');
    expect(t.html).toContain('80/100');
    expect(t.html).toContain('Aug 21');
  });
});

describe('trialExpired template', () => {
  it('explains the drop to free tier and offers upgrade path', () => {
    const t = trialExpired({
      firstName: 'Mike',
      orgName: 'Acme',
      appUrl: 'https://tidy.tidyhq.app/app',
    });
    expect(t.html).toContain('Mike');
    expect(t.html).toContain('Acme');
    expect(t.html).toContain('free tier');
    expect(t.html).toContain('upgrade to Business');
    expect(t.text).toContain('free tier');
  });
});

describe('conciergeNotification template', () => {
  it('shows the ticket subject, body, and a link to the admin', () => {
    const t = conciergeNotification({
      orgName: 'Acme Cleaning Co',
      firstName: 'Mike',
      ticketSubject: 'PDF cover subtitle won\'t save',
      ticketBody: 'When I edit the cover subtitle on a draft bid and save, it resets to empty. Repro: open any draft → edit subtitle → save → reload → empty.',
      ticketId: 'tk_abc123def456',
      adminUrl: 'https://tidy.tidyhq.app/app/admin/concierge',
    });
    expect(t.subject).toContain('PDF cover subtitle');
    expect(t.subject).toContain('Acme Cleaning Co');
    expect(t.html).toContain('Mike');
    expect(t.html).toContain('PDF cover subtitle');
    expect(t.html).toContain('tk_abc123');
    expect(t.html).toContain('https://tidy.tidyhq.app/app/admin/concierge/tk_abc123def456');
    expect(t.text).toContain('Mike');
    expect(t.text).toContain('Repro: open any draft');
  });
});
