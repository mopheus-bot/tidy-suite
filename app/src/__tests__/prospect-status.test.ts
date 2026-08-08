/**
 * Tests for the prospect status state machine (v0.8, week 8).
 *
 * The transition rules live in src/routes/prospects.ts as a pure export.
 * Pipeline:
 *   new      → contacted | quoted | lost
 *   contacted → quoted | won | lost
 *   quoted   → won | lost
 *   won      → (terminal in v1)
 *   lost     → new (re-engage)
 */
import { describe, it, expect } from 'vitest';
import { PROSPECT_STATUS_TRANSITIONS, canTransitionProspectStatus } from '../routes/prospects';

describe('prospect status state machine', () => {
  it('allows new → contacted | quoted | lost', () => {
    expect(canTransitionProspectStatus('new', 'contacted')).toBe(true);
    expect(canTransitionProspectStatus('new', 'quoted')).toBe(true);
    expect(canTransitionProspectStatus('new', 'lost')).toBe(true);
  });

  it('allows contacted → quoted | won | lost', () => {
    expect(canTransitionProspectStatus('contacted', 'quoted')).toBe(true);
    expect(canTransitionProspectStatus('contacted', 'won')).toBe(true);
    expect(canTransitionProspectStatus('contacted', 'lost')).toBe(true);
  });

  it('allows quoted → won | lost', () => {
    expect(canTransitionProspectStatus('quoted', 'won')).toBe(true);
    expect(canTransitionProspectStatus('quoted', 'lost')).toBe(true);
  });

  it('makes won terminal in v1', () => {
    for (const next of ['new', 'contacted', 'quoted', 'won', 'lost'] as const) {
      expect(canTransitionProspectStatus('won', next)).toBe(false);
    }
  });

  it('allows lost → new (re-engage)', () => {
    expect(canTransitionProspectStatus('lost', 'new')).toBe(true);
  });

  it('blocks all other transitions from lost', () => {
    expect(canTransitionProspectStatus('lost', 'contacted')).toBe(false);
    expect(canTransitionProspectStatus('lost', 'quoted')).toBe(false);
    expect(canTransitionProspectStatus('lost', 'won')).toBe(false);
  });

  it('does not allow backward jumps (new → won, contacted → new, etc.)', () => {
    expect(canTransitionProspectStatus('new', 'won')).toBe(false);
    expect(canTransitionProspectStatus('contacted', 'new')).toBe(false);
    expect(canTransitionProspectStatus('quoted', 'contacted')).toBe(false);
  });

  it('exposes the allowed-next list per status (used in API 409 responses)', () => {
    expect(PROSPECT_STATUS_TRANSITIONS.new).toEqual(['contacted', 'quoted', 'lost']);
    expect(PROSPECT_STATUS_TRANSITIONS.contacted).toEqual(['quoted', 'won', 'lost']);
    expect(PROSPECT_STATUS_TRANSITIONS.quoted).toEqual(['won', 'lost']);
    expect(PROSPECT_STATUS_TRANSITIONS.won).toEqual([]);
    expect(PROSPECT_STATUS_TRANSITIONS.lost).toEqual(['new']);
  });

  it('returns false for unknown statuses (defensive)', () => {
    expect(canTransitionProspectStatus('archived', 'new')).toBe(false);
    expect(canTransitionProspectStatus('new', 'archived')).toBe(false);
  });
});
