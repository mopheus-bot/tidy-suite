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
  welcomeEmail,
  day7Email,
  day12Email,
  trialExpired,
  conciergeNotification,
  onboardingDay3,
  onboardingDay7,
  trialRecap,
  subscriptionConfirmed,
  whiteGloveSignupInternal,
  whiteGloveCheckin,
  passwordReset,
  bidFollowup,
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
      shareUrl: 'https://tidyhq.app/share/abc123',
      fromOperatorName: 'Mike',
      fromOrgName: 'Acme Cleaning Co',
    });
    expect(t.subject).toContain('Acme Cleaning Co');
    expect(t.html).toContain('Sarah');
    expect(t.html).toContain('Tower 1 — Q4 2026');
    expect(t.html).toContain('$364.32');
    expect(t.html).toContain('5 visits');
    expect(t.html).toContain('https://tidyhq.app/share/abc123');
    expect(t.html).toContain('Open your proposal');
    expect(t.text).toContain('Sarah');
    expect(t.text).toContain('$364.32');
    expect(t.text).toContain('https://tidyhq.app/share/abc123');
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

describe('welcomeEmail template', () => {
  it('contains the first name, org name, trial end date, and the 3-step CTA', () => {
    const t = welcomeEmail({
      firstName: 'Mike',
      orgName: "Mike's Cleaning Co.",
      trialEndsAt: new Date('2026-08-21T00:00:00Z'),
      appUrl: 'https://tidyhq.app/app',
    });
    expect(t.subject).toContain('Welcome');
    expect(t.subject).toContain('14-day');
    expect(t.html).toContain('Welcome, Mike');
    // The apostrophe in "Mike's" is HTML-escaped to "&#39;" by the
    // template's escapeHtml() — assert on a substring without the
    // apostrophe to avoid coupling to the escape representation.
    expect(t.html).toContain('Cleaning Co.');
    expect(t.html).toContain('14-day Business trial');
    expect(t.html).toContain('Aug 21');
    expect(t.html).toContain('Add your first customer');
    expect(t.html).toContain('Build a bid');
    expect(t.html).toContain('Send the PDF');
    expect(t.html).toContain('https://tidyhq.app/app');
    expect(t.html).toContain('Open your dashboard');
    expect(t.text).toContain('Welcome, Mike');
    expect(t.text).toContain('Aug 21');
    expect(t.text).toContain('Open your dashboard: https://tidyhq.app/app');
  });

  it('does not mention the trial expiring mid-text (no day-7 / day-12 cadence)', () => {
    // The welcome email is the day-0 entry point. The day-7 / day-12 /
    // expired emails are separate templates — the welcome should
    // not mention them by name, otherwise the user gets confused
    // about which cadence they're in.
    const t = welcomeEmail({
      firstName: 'A',
      orgName: 'B',
      trialEndsAt: new Date('2026-08-21T00:00:00Z'),
      appUrl: 'https://tidyhq.app/app',
    });
    expect(t.html).not.toContain('day 7');
    expect(t.html).not.toContain('day 12');
    expect(t.html).not.toContain('day-7');
    expect(t.html).not.toContain('day-12');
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
      appUrl: 'https://tidyhq.app/app',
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
      appUrl: 'https://tidyhq.app/app',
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
      appUrl: 'https://tidyhq.app/app',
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
      appUrl: 'https://tidyhq.app/app',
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
      adminUrl: 'https://tidyhq.app/app/admin/concierge',
    });
    expect(t.subject).toContain('PDF cover subtitle');
    expect(t.subject).toContain('Acme Cleaning Co');
    expect(t.html).toContain('Mike');
    expect(t.html).toContain('PDF cover subtitle');
    expect(t.html).toContain('tk_abc123');
    expect(t.html).toContain('https://tidyhq.app/app/admin/concierge/tk_abc123def456');
    expect(t.text).toContain('Mike');
    expect(t.text).toContain('Repro: open any draft');
  });
});

describe('onboardingDay3 template (PR J §22.2)', () => {
  it('branches subject + copy on no_customers state', () => {
    const t = onboardingDay3({
      firstName: 'Mike',
      orgName: 'Acme',
      state: 'no_customers',
      customersCount: 0,
      bidsCount: 0,
      appUrl: 'https://tidyhq.app/app',
    });
    expect(t.subject).toContain('first customer');
    expect(t.html).toContain('No customers yet, Mike');
    expect(t.html).toContain('Add your first customer');
    expect(t.html).toContain('https://tidyhq.app/app');
    expect(t.text).toContain('No customers yet, Mike');
  });

  it('branches subject + copy on no_bids state and shows customer count', () => {
    const t = onboardingDay3({
      firstName: 'Sarah',
      orgName: 'Acme',
      state: 'no_bids',
      customersCount: 3,
      bidsCount: 0,
      appUrl: 'https://tidyhq.app/app',
    });
    expect(t.subject).toContain('math');
    expect(t.html).toContain('Customers are in');
    expect(t.html).toContain('3 customers');
    expect(t.html).toContain('Build your first bid');
    expect(t.text).toContain('3 customers');
  });

  it('branches subject + copy on first_bid_sent state and shows bid count', () => {
    const t = onboardingDay3({
      firstName: 'Alex',
      orgName: 'Acme',
      state: 'first_bid_sent',
      customersCount: 1,
      bidsCount: 1,
      appUrl: 'https://tidyhq.app/app',
    });
    expect(t.subject).toContain('90%');
    expect(t.html).toContain('You sent a bid, Alex');
    expect(t.html).toContain('1 bid sent');
    expect(t.html).toContain('Open your dashboard');
    expect(t.text).toContain('1 bid sent');
  });

  it('pluralizes bid count correctly (2 vs 1)', () => {
    const t = onboardingDay3({
      firstName: 'A',
      orgName: 'B',
      state: 'first_bid_sent',
      customersCount: 2,
      bidsCount: 2,
      appUrl: 'https://tidyhq.app/app',
    });
    expect(t.html).toContain('2 bids sent');
    expect(t.text).toContain('2 bids sent');
  });
});

describe('onboardingDay7 template (PR J §22.2)', () => {
  it('uses free-tier copy (print-and-sign) when tier is free', () => {
    const t = onboardingDay7({
      firstName: 'Mike',
      orgName: 'Acme',
      tier: 'free',
      bidsCount: 2,
      appUrl: 'https://tidyhq.app/app',
    });
    // Subject reframed 2026-08-11: "How to win a bid for free" — no
    // DocuSign mention. See docs/PRICING-DECISION-LOG.md §3.2.
    expect(t.subject).toContain('for free');
    expect(t.html).toContain('free tier');
    expect(t.html).toContain('Print the PDF');
    expect(t.html).toContain('Open your dashboard');
    expect(t.html).not.toContain('DocuSign');
    expect(t.text).toContain('Print the PDF');
  });

  it('uses paid-tier copy (native e-sign + share link) when tier is business', () => {
    const t = onboardingDay7({
      firstName: 'Sarah',
      orgName: 'Acme',
      tier: 'business',
      bidsCount: 4,
      appUrl: 'https://tidyhq.app/app',
    });
    expect(t.subject).toContain('Share your bid');
    // Paid tier now uses native e-sign copy, not DocuSign.
    expect(t.html).toContain('native e-sign');
    expect(t.html).toContain('share link');
    expect(t.html).toContain('Send your next bid');
    expect(t.html).not.toContain('Print the PDF');
    expect(t.html).not.toContain('DocuSign');
    expect(t.text).toContain('native e-sign');
  });

  it('pluralizes bid count', () => {
    const t = onboardingDay7({
      firstName: 'A',
      orgName: 'B',
      tier: 'free',
      bidsCount: 1,
      appUrl: 'https://tidyhq.app/app',
    });
    expect(t.html).toContain('1 bid so far');
  });
});

describe('trialRecap template (PR J §22.2 — Business only, day 14)', () => {
  it('shows bid + customer counts, trial-end framing, and a convert CTA', () => {
    const t = trialRecap({
      firstName: 'Mike',
      orgName: 'Acme Cleaning Co',
      bidsCount: 7,
      customersCount: 4,
      appUrl: 'https://tidyhq.app/app',
    });
    expect(t.subject).toContain('Two weeks');
    expect(t.html).toContain('Two weeks, Mike');
    expect(t.html).toContain('Acme Cleaning Co');
    expect(t.html).toContain('Bids sent');
    expect(t.html).toContain('7');
    expect(t.html).toContain('Customers in the pipeline');
    expect(t.html).toContain('4');
    expect(t.html).toContain('convert to Business');
    expect(t.html).toContain('/admin');
    expect(t.html).toContain('share links, native e-sign');
    expect(t.text).toContain('7');
    expect(t.text).toContain('4');
    expect(t.text).toContain('/admin');
  });

  it('handles zero counts gracefully (no NaN, no awkward plurals)', () => {
    const t = trialRecap({
      firstName: 'New',
      orgName: 'Co',
      bidsCount: 0,
      customersCount: 0,
      appUrl: 'https://tidyhq.app/app',
    });
    expect(t.html).toContain('Bids sent');
    expect(t.html).toContain('Customers in the pipeline');
    expect(t.html).toContain('0');
    // No "1 bid sent" singular copy on count=0.
    expect(t.html).not.toContain('1 bid');
  });
});

describe('subscriptionConfirmed template (PR C §16 — fired on subscription.created)', () => {
  it('confirms the tier, monthly amount, and links to /app/billing', () => {
    const t = subscriptionConfirmed({
      firstName: 'Mike',
      orgName: 'Acme Cleaning Co',
      tier: 'business',
      monthlyAmount: '$99.00/mo',
      appUrl: 'https://tidyhq.app',
    });
    expect(t.subject).toContain("You're on Business");
    expect(t.html).toContain("You're on Business, Mike");
    expect(t.html).toContain('Acme Cleaning Co');
    expect(t.html).toContain('$99.00/mo');
    expect(t.html).toContain('Manage your subscription');
    expect(t.html).toContain('/app/billing');
    expect(t.text).toContain('Mike');
    expect(t.text).toContain('$99.00/mo');
    expect(t.text).toContain('cancel anytime');
  });

  it('uses the right tier label per tier value', () => {
    for (const tier of ['solo', 'pro', 'business'] as const) {
      const t = subscriptionConfirmed({
        firstName: 'A',
        orgName: 'B',
        tier,
        monthlyAmount: '$24.00/mo',
        appUrl: 'https://tidyhq.app',
      });
      const expected = tier === 'solo' ? 'Solo'
        : tier === 'pro' ? 'Pro'
        : 'Business';
      expect(t.subject).toContain(expected);
      expect(t.html).toContain(`You're on ${expected}`);
    }
  });
});

describe('whiteGloveSignupInternal template (PR K, §22.3)', () => {
  it('contains org name, orgId, signup email, and dashboard activity', () => {
    const t = whiteGloveSignupInternal({
      orgId: 'org_abc123',
      orgName: 'Acme Cleaning Co.',
      signupEmail: 'morgan@acmecleaning.com',
      forwardingEmail: 'operator@example.com',
      firstName: 'Morgan',
      dashboardActivity: {
        customersCount: 5,
        bidsCount: 2,
        sentBidsCount: 1,
        customerNames: ['Tower 1', 'Tower 2', 'Tower 3', 'Tower 4', 'Tower 5'],
      },
      trialEndsAt: new Date('2026-08-24T00:00:00.000Z'),
    });
    expect(t.subject).toBe('[Tidy white-glove] new Business signup: Acme Cleaning Co. org_abc123');
    expect(t.html).toContain('Acme Cleaning Co.');
    expect(t.html).toContain('org_abc123');
    expect(t.html).toContain('morgan@acmecleaning.com');
    expect(t.html).toContain('operator@example.com');
    expect(t.html).toContain('Aug 24');
    expect(t.html).toContain('5 customers');
    expect(t.html).toContain('1 sent bid');
    expect(t.html).toContain('Tower 1');
    expect(t.html).toContain('+2 more');
  });

  it('handles zero-activity state without crashing', () => {
    const t = whiteGloveSignupInternal({
      orgId: 'org_xyz',
      orgName: 'New Co.',
      signupEmail: 'a@b.com',
      forwardingEmail: null,
      firstName: 'A',
      dashboardActivity: {
        customersCount: 0,
        bidsCount: 0,
        sentBidsCount: 0,
        customerNames: [],
      },
      trialEndsAt: new Date('2026-08-24T00:00:00.000Z'),
    });
    expect(t.html).toContain('no customers, no sent bids yet');
    expect(t.html).not.toContain('Forwarding:');
    expect(t.html).toContain('org_xyz');
  });

  it('text version includes the same fields', () => {
    const t = whiteGloveSignupInternal({
      orgId: 'org_abc',
      orgName: 'B',
      signupEmail: 'a@b.com',
      forwardingEmail: null,
      firstName: 'A',
      dashboardActivity: { customersCount: 1, bidsCount: 0, sentBidsCount: 0, customerNames: ['X'] },
      trialEndsAt: new Date('2026-08-24T00:00:00.000Z'),
    });
    expect(t.text).toContain('[Tidy white-glove] new Business signup: B org_abc');
    expect(t.text).toContain('a@b.com');
    expect(t.text).toContain('1 customer');
  });
});

describe('whiteGloveCheckin template (PR K, §22.3)', () => {
  it('day-7 version has the "how is it going" headline and Concierge CTA', () => {
    const t = whiteGloveCheckin({
      firstName: 'Morgan',
      orgName: 'Acme',
      whenDays: 7,
      currentTier: 'business',
      appUrl: 'https://tidyhq.app',
    });
    expect(t.subject).toBe("One week in, Morgan. How's it going?");
    expect(t.html).toContain('One week in, Morgan');
    expect(t.html).toContain('signed bid');
    expect(t.html).toContain('/concierge');
    expect(t.text).toContain('Send a Concierge ticket');
  });

  it('day-30 version has the "trial almost over" headline and dashboard CTA', () => {
    const t = whiteGloveCheckin({
      firstName: 'Morgan',
      orgName: 'Acme',
      whenDays: 30,
      currentTier: 'business',
      appUrl: 'https://tidyhq.app',
    });
    expect(t.subject).toContain('trial ends in 4 days');
    expect(t.html).toContain("Trial's almost over");
    expect(t.html).toContain('convert to Business');
    expect(t.text).toContain('Open Tidy');
  });
});

describe('passwordReset template (PR E, §18)', () => {
  it('contains the operator name, reset URL, and expiry line', () => {
    const t = passwordReset({
      firstName: 'Morgan',
      resetUrl: 'https://tidyhq.app/app/reset-password?token=abc123def456',
      expiresInMinutes: 60,
    });
    expect(t.subject).toBe('Reset your TidySuite password');
    expect(t.html).toContain('Morgan');
    expect(t.html).toContain('https://tidyhq.app/app/reset-password?token=abc123def456');
    expect(t.html).toContain('1 hour');
    expect(t.html).toContain('Set a new password');
    expect(t.text).toContain('Morgan');
    expect(t.text).toContain('https://tidyhq.app/app/reset-password?token=abc123def456');
    expect(t.text).toContain('1 hour');
    expect(t.text).toContain('Set a new password');
  });

  it('formats minutes correctly when the expiry is under an hour', () => {
    const t = passwordReset({
      firstName: 'A',
      resetUrl: 'https://tidyhq.app/app/reset-password?token=abc',
      expiresInMinutes: 30,
    });
    expect(t.html).toContain('30 minutes');
    expect(t.html).not.toContain('30 hour');
  });

  it('pluralizes hours correctly when the expiry is more than 1 hour', () => {
    const t = passwordReset({
      firstName: 'A',
      resetUrl: 'https://tidyhq.app/app/reset-password?token=abc',
      expiresInMinutes: 120,
    });
    expect(t.html).toContain('2 hours');
  });

  it('includes the ignore-if-not-you footer', () => {
    const t = passwordReset({
      firstName: 'A',
      resetUrl: 'https://tidyhq.app/app/reset-password?token=abc',
      expiresInMinutes: 60,
    });
    expect(t.html).toContain("If you didn't request this");
    expect(t.text).toContain('safely ignore');
  });
});

describe('bidFollowup template', () => {
  const baseInput = {
    firstName: 'Sarah',
    bidTitle: 'Tower 1 — Q4 2026',
    totalCents: 36432,
    visitsPerMonth: 5,
    shareUrl: 'https://tidyhq.app/share/abc123',
    daysSince: 3,
    fromOperatorName: 'Mike',
    fromOrgName: 'Acme Cleaning Co',
  };

  it('day 3 is a friendly nudge with the right CTA label', () => {
    const t = bidFollowup({ ...baseInput, bucket: '3' });
    expect(t.subject).toContain('Quick follow-up');
    expect(t.subject).toContain('Acme Cleaning Co');
    expect(t.html).toContain('Sarah');
    expect(t.html).toContain('Mike sent you a proposal');
    expect(t.html).toContain('$364.32');
    expect(t.html).toContain('5 visits');
    expect(t.html).toContain('https://tidyhq.app/share/abc123');
    expect(t.html).toContain('Open the proposal');
    expect(t.text).toContain('Mike');
    expect(t.text).toContain('https://tidyhq.app/share/abc123');
  });

  it('day 7 mentions "a week since" and the "Reopen the proposal" CTA', () => {
    const t = bidFollowup({ ...baseInput, bucket: '7', daysSince: 7 });
    expect(t.subject).toContain('Following up');
    expect(t.html).toContain("It's been a week since Mike sent");
    expect(t.html).toContain('Reopen the proposal');
  });

  it('day 14 is the "last note" with view-the-proposal CTA', () => {
    const t = bidFollowup({ ...baseInput, bucket: '14', daysSince: 14 });
    expect(t.subject).toContain('Last note');
    expect(t.html).toContain("don't want to keep nudging");
    // The "View the proposal" label is on day 14.
    expect(t.html).toContain('View the proposal');
  });

  it('says "one-time" not "/ month" when visitsPerMonth is 1', () => {
    const t = bidFollowup({
      ...baseInput,
      bucket: '3',
      visitsPerMonth: 1,
      totalCents: 15000,
    });
    expect(t.html).toContain('one-time');
    expect(t.html).not.toContain('1 visit');
  });
});
