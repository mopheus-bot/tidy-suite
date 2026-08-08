/**
 * Unit tests for the HubSpot wrapper's pure logic.
 * Network calls are not tested here — those are integration-tested via
 * `pnpm dev` smoke tests against the real HubSpot API.
 */
import { describe, it, expect } from 'vitest';
import { healthScoreToStage } from '../hubspot';

describe('healthScoreToStage', () => {
  it('returns Closed-Won when isConverted', () => {
    expect(healthScoreToStage(0, true)).toBe('closedwon');
    expect(healthScoreToStage(50, true)).toBe('closedwon');
    expect(healthScoreToStage(100, true)).toBe('closedwon');
  });

  it('returns Trial for score < 30', () => {
    expect(healthScoreToStage(0, false)).toBe('appointmentscheduled');
    expect(healthScoreToStage(15, false)).toBe('appointmentscheduled');
    expect(healthScoreToStage(29, false)).toBe('appointmentscheduled');
  });

  it('returns Engaged for 30–49', () => {
    expect(healthScoreToStage(30, false)).toBe('qualifiedtobuy');
    expect(healthScoreToStage(45, false)).toBe('qualifiedtobuy');
    expect(healthScoreToStage(49, false)).toBe('qualifiedtobuy');
  });

  it('returns Active for 50–69', () => {
    expect(healthScoreToStage(50, false)).toBe('presentationscheduled');
    expect(healthScoreToStage(60, false)).toBe('presentationscheduled');
    expect(healthScoreToStage(69, false)).toBe('presentationscheduled');
  });

  it('returns Convert-Ready for ≥ 70', () => {
    expect(healthScoreToStage(70, false)).toBe('decisionmakerboughtin');
    expect(healthScoreToStage(85, false)).toBe('decisionmakerboughtin');
    expect(healthScoreToStage(100, false)).toBe('decisionmakerboughtin');
  });
});
