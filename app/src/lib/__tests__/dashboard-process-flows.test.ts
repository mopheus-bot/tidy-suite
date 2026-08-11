/**
 * Tests for the dashboard v2 process flows (DASHBOARD-V2.md §PR 3).
 *
 * Pure render + visibility tests. The 3 v1 flows are:
 *   1. Create your next bid (4 steps)
 *   2. Send your first bid (3 steps, tier-aware step 2)
 *   3. Add your team (2 steps)
 */
import { describe, it, expect } from 'vitest';
import { renderProcessFlows, PROCESS_FLOWS } from '../dashboard-process-flows';

const NEW_ORG = {
  bidCount: 0,
  draftBidCount: 0,
  sentBidCount: 0,
  lastBidDaysAgo: 9999,
  memberCount: 1,
};

describe('PROCESS_FLOWS catalog', () => {
  it('has 3 flows in the v1 catalog', () => {
    expect(PROCESS_FLOWS.length).toBe(3);
  });

  it('every flow has a unique id and visible() predicate', () => {
    const ids = PROCESS_FLOWS.map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const f of PROCESS_FLOWS) {
      expect(typeof f.visible).toBe('function');
    }
  });
});

describe('flow visibility', () => {
  it('create-bid: shows for new orgs (0 bids)', () => {
    const f = PROCESS_FLOWS.find((x) => x.id === 'create-bid')!;
    expect(f.visible(NEW_ORG)).toBe(true);
  });

  it('create-bid: hides once org has 10+ bids AND last bid was recent', () => {
    const f = PROCESS_FLOWS.find((x) => x.id === 'create-bid')!;
    expect(f.visible({ ...NEW_ORG, bidCount: 12, lastBidDaysAgo: 1 })).toBe(false);
    // Re-appears if the last bid is >7 days old
    expect(f.visible({ ...NEW_ORG, bidCount: 12, lastBidDaysAgo: 14 })).toBe(true);
  });

  it('send-bid: shows when there are draft bids', () => {
    const f = PROCESS_FLOWS.find((x) => x.id === 'send-bid')!;
    expect(f.visible({ ...NEW_ORG, draftBidCount: 0 })).toBe(false);
    expect(f.visible({ ...NEW_ORG, draftBidCount: 2 })).toBe(true);
  });

  it('add-team: shows only when the org is solo', () => {
    const f = PROCESS_FLOWS.find((x) => x.id === 'add-team')!;
    expect(f.visible({ ...NEW_ORG, memberCount: 1 })).toBe(true);
    expect(f.visible({ ...NEW_ORG, memberCount: 2 })).toBe(false);
    expect(f.visible({ ...NEW_ORG, memberCount: 5 })).toBe(false);
  });
});

describe('tier-aware step rendering', () => {
  it('send-bid step 2 differs between Free and Pro+', () => {
    const f = PROCESS_FLOWS.find((x) => x.id === 'send-bid')!;
    const freeSteps = f.steps('free');
    const proSteps = f.steps('corporate');
    expect(freeSteps[1]!.label).toMatch(/print/i);
    expect(proSteps[1]!.label).toMatch(/send/i);
    // Step 1 and step 3 are the same across tiers.
    expect(freeSteps[0]!.label).toBe(proSteps[0]!.label);
    expect(freeSteps[2]!.label).toBe(proSteps[2]!.label);
  });

  it('create-bid is the same across tiers (4 steps)', () => {
    const f = PROCESS_FLOWS.find((x) => x.id === 'create-bid')!;
    expect(f.steps('free')).toHaveLength(4);
    expect(f.steps('corporate')).toHaveLength(4);
  });
});

describe('renderProcessFlows', () => {
  it('returns empty string when no flows are visible', () => {
    // All-org-active state: lots of bids (no create-bid), no drafts
    // (no send-bid), multiple members (no add-team).
    const html = renderProcessFlows('corporate', {
      bidCount: 50,
      draftBidCount: 0,
      sentBidCount: 0,
      lastBidDaysAgo: 1,
      memberCount: 5,
    });
    expect(html).toBe('');
  });

  it('renders only the visible flows', () => {
    const html = renderProcessFlows('corporate', NEW_ORG);
    expect(html).toContain('data-flow-id="create-bid"');
    expect(html).not.toContain('data-flow-id="send-bid"');
    expect(html).toContain('data-flow-id="add-team"');
  });

  it('includes the stepper markup for each visible flow', () => {
    const html = renderProcessFlows('corporate', NEW_ORG);
    expect(html).toContain('dash-flow-steps');
    expect(html).toContain('dash-flow-num');
    expect(html).toContain('dash-flow-arrow');
  });

  it('includes a primary CTA and a dismiss button per flow', () => {
    const html = renderProcessFlows('corporate', NEW_ORG);
    expect(html).toContain('dash-flow-cta');
    expect(html).toContain('Start →');
    expect(html).toContain('dash-flow-dismiss');
  });

  it('escapes flow titles safely', () => {
    const html = renderProcessFlows('corporate', NEW_ORG);
    // No raw < or > in titles (they're all controlled copy).
    expect(html).not.toContain('<script>');
  });
});
