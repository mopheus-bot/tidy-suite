/**
 * Tests for the trial countdown banner (v0.8, week 7).
 *
 * The banner is rendered by `renderTrialBanner(trial)` in src/lib/page.ts.
 * The only piece with non-trivial logic is the human-readable countdown
 * string (e.g. "7 days remaining" vs "ends in 3 hours"). Extracting the
 * pure formatter keeps the renderShell side effect-free and the count
 * message locked-in for design QA.
 */
import { describe, it, expect } from 'vitest';
import { formatTrialCountdownMessage, renderTrialBanner } from '../page';

describe('formatTrialCountdownMessage', () => {
  it('shows N days remaining when daysRemaining >= 2', () => {
    expect(formatTrialCountdownMessage(14, 0)).toBe('14 days remaining');
    expect(formatTrialCountdownMessage(7, 12)).toBe('7 days remaining');
    expect(formatTrialCountdownMessage(2, 23)).toBe('2 days remaining');
  });

  it('shows "1 day remaining" when daysRemaining == 1', () => {
    expect(formatTrialCountdownMessage(1, 23)).toBe('1 day remaining');
    expect(formatTrialCountdownMessage(1, 0)).toBe('1 day remaining');
  });

  it('shows "ends in N hours" when daysRemaining == 0 and hoursRemaining > 1', () => {
    expect(formatTrialCountdownMessage(0, 23)).toBe('ends in 23 hours');
    expect(formatTrialCountdownMessage(0, 2)).toBe('ends in 2 hours');
  });

  it('shows "ends in 1 hour" (singular) when hoursRemaining == 1', () => {
    expect(formatTrialCountdownMessage(0, 1)).toBe('ends in 1 hour');
  });

  it('shows "ends today" when 0 days and 0 hours', () => {
    expect(formatTrialCountdownMessage(0, 0)).toBe('ends today');
  });
});

describe('renderTrialBanner', () => {
  it('renders an amber-bordered banner with the trial pill and message', () => {
    const html = renderTrialBanner({
      isActive: true,
      tier: 'business',
      trialEndsAt: Date.now() + 7 * 24 * 60 * 60 * 1000,
      trialConvertedAt: null,
      daysRemaining: 7,
      hoursRemaining: 0,
    });
    expect(html).toContain('trial-banner');
    expect(html).toContain('TRIAL');
    expect(html).toContain('7 days remaining');
    expect(html).toContain('Business');
  });

  it('includes the trialEndsAt epoch ms in a data attribute (for the future JS countdown)', () => {
    const endsAt = 1_234_567_890_000;
    const html = renderTrialBanner({
      isActive: true,
      tier: 'business',
      trialEndsAt: endsAt,
      trialConvertedAt: null,
      daysRemaining: 1,
      hoursRemaining: 0,
    });
    expect(html).toContain(`data-trial-ends-at="${endsAt}"`);
    expect(html).toContain('data-trial="active"');
  });

  it('omits the "ends today" / hours path when days > 0', () => {
    const html = renderTrialBanner({
      isActive: true,
      tier: 'business',
      trialEndsAt: Date.now() + 3 * 24 * 60 * 60 * 1000,
      trialConvertedAt: null,
      daysRemaining: 3,
      hoursRemaining: 5,
    });
    expect(html).toContain('3 days remaining');
    expect(html).not.toContain('ends in');
  });
});
