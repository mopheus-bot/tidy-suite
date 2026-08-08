/**
 * Tests for the bid status state machine (v0.8, week 7).
 *
 * The transition rules live in src/routes/bids.ts as a pure export. These
 * tests lock the state machine in place so the operator UX doesn't silently
 * regress (e.g. if someone "helpfully" lets a won bid flip back to sent).
 */
import { describe, it, expect } from 'vitest';
import { BID_STATUS_TRANSITIONS, canTransitionBidStatus } from '../routes/bids';

describe('bid status state machine', () => {
  it('allows draft → sent', () => {
    expect(canTransitionBidStatus('draft', 'sent')).toBe(true);
  });

  it('allows sent → viewed | won | lost', () => {
    expect(canTransitionBidStatus('sent', 'viewed')).toBe(true);
    expect(canTransitionBidStatus('sent', 'won')).toBe(true);
    expect(canTransitionBidStatus('sent', 'lost')).toBe(true);
  });

  it('allows viewed → won | lost (but not back to viewed/sent)', () => {
    expect(canTransitionBidStatus('viewed', 'won')).toBe(true);
    expect(canTransitionBidStatus('viewed', 'lost')).toBe(true);
    expect(canTransitionBidStatus('viewed', 'sent')).toBe(false);
    expect(canTransitionBidStatus('viewed', 'viewed')).toBe(false);
  });

  it('makes won and lost terminal in v1', () => {
    for (const next of ['sent', 'viewed', 'won', 'lost'] as const) {
      expect(canTransitionBidStatus('won', next)).toBe(false);
      expect(canTransitionBidStatus('lost', next)).toBe(false);
    }
  });

  it('does not allow backward jumps (draft → viewed, sent → draft, etc.)', () => {
    expect(canTransitionBidStatus('draft', 'viewed')).toBe(false);
    expect(canTransitionBidStatus('draft', 'won')).toBe(false);
    expect(canTransitionBidStatus('draft', 'lost')).toBe(false);
    expect(canTransitionBidStatus('sent', 'draft')).toBe(false);
  });

  it('exposes the allowed-next list per status (used in API 409 responses)', () => {
    expect(BID_STATUS_TRANSITIONS.draft).toEqual(['sent']);
    expect(BID_STATUS_TRANSITIONS.sent).toEqual(['viewed', 'won', 'lost']);
    expect(BID_STATUS_TRANSITIONS.viewed).toEqual(['won', 'lost']);
    expect(BID_STATUS_TRANSITIONS.won).toEqual([]);
    expect(BID_STATUS_TRANSITIONS.lost).toEqual([]);
  });

  it('returns false for unknown statuses (defensive)', () => {
    expect(canTransitionBidStatus('archived', 'sent')).toBe(false);
    expect(canTransitionBidStatus('draft', 'archived')).toBe(false);
  });
});
