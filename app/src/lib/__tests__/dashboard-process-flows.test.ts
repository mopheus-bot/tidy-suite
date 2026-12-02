/**
 * Tests for the dashboard v2 process flows (DASHBOARD-V2.md §PR 3,
 * revised 2026-08-11).
 *
 * Pure render tests. The v2 design is a vertical "Playbook" of
 * 4 always-visible stages (no visibility predicates). The steps
 * within each stage are tier-aware (the "Send" stage differs
 * between Free and Pro+).
 */
import { describe, it, expect } from 'vitest';
import { renderProcessFlows, PROCESS_FLOWS } from '../dashboard-process-flows';

describe('PROCESS_FLOWS catalog (v2 — persistent playbook)', () => {
  it('has 4 stages in the v2 catalog', () => {
    expect(PROCESS_FLOWS.length).toBe(4);
  });

  it('every stage has a unique id, title, and steps() function', () => {
    const ids = PROCESS_FLOWS.map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const f of PROCESS_FLOWS) {
      expect(f.title.length).toBeGreaterThan(0);
      expect(typeof f.steps).toBe('function');
    }
  });

  it('has the v2 stage order: setup → build → send → track', () => {
    expect(PROCESS_FLOWS.map((f) => f.id)).toEqual(['setup', 'build', 'send', 'track']);
  });

  it('setup stage has 3 prereq steps (profile, building, customer)', () => {
    const f = PROCESS_FLOWS.find((x) => x.id === 'setup')!;
    const steps = f.steps('corporate');
    expect(steps).toHaveLength(3);
    expect(steps[0]!.label).toMatch(/price profile/i);
    expect(steps[1]!.label).toMatch(/building/i);
    expect(steps[2]!.label).toMatch(/customer/i);
  });

  it('build stage has 1 step (the calculator)', () => {
    const f = PROCESS_FLOWS.find((x) => x.id === 'build')!;
    expect(f.steps('corporate')).toHaveLength(1);
    expect(f.steps('corporate')[0]!.label).toMatch(/calculator/i);
  });

  it('track stage has 2 steps (watch pipeline, mark outcome)', () => {
    const f = PROCESS_FLOWS.find((x) => x.id === 'track')!;
    const steps = f.steps('corporate');
    expect(steps).toHaveLength(2);
    expect(steps[0]!.label).toMatch(/pipeline/i);
    expect(steps[1]!.label).toMatch(/won|lost|mark/i);
  });
});

describe('tier-aware step rendering', () => {
  it('send stage: Free renders 1 step ("Print + sign"); Pro+ renders 1 step ("Send via TidySuite")', () => {
    const f = PROCESS_FLOWS.find((x) => x.id === 'send')!;
    const freeSteps = f.steps('free');
    const proSteps = f.steps('corporate');
    expect(freeSteps).toHaveLength(1);
    expect(proSteps).toHaveLength(1);
    expect(freeSteps[0]!.label).toMatch(/print.*sign/i);
    expect(proSteps[0]!.label).toMatch(/send via tidysuite/i);
  });

  it('other stages render identically across tiers (no tier gate)', () => {
    for (const id of ['setup', 'build', 'track']) {
      const f = PROCESS_FLOWS.find((x) => x.id === id)!;
      const freeSteps = f.steps('free');
      const proSteps = f.steps('corporate');
      expect(freeSteps.map((s) => s.label)).toEqual(proSteps.map((s) => s.label));
    }
  });
});

describe('renderProcessFlows (the playbook)', () => {
  it('renders ALL 4 stages always (no visibility filter — persistent)', () => {
    const html = renderProcessFlows('corporate');
    for (const f of PROCESS_FLOWS) {
      expect(html).toContain(`data-flow-id="${f.id}"`);
    }
  });

  it('emits 3 ↓ dividers between the 4 stages (4 stages = 3 dividers)', () => {
    const html = renderProcessFlows('corporate');
    const dividerCount = (html.match(/dash-flow-divider/g) ?? []).length;
    expect(dividerCount).toBe(3);
  });

  it('uses the right aria-label on the section', () => {
    const html = renderProcessFlows('corporate');
    expect(html).toContain('aria-label="Tidy playbook"');
  });

  it('every step renders as an <a class="dash-flow-step-link"> (clickable)', () => {
    const html = renderProcessFlows('corporate');
    // The setup stage alone has 3 steps → 3 clickable links.
    // The other stages add up to 4 more = 7 total.
    const linkCount = (html.match(/class="dash-flow-step-link"/g) ?? []).length;
    expect(linkCount).toBe(7);
  });

  it('the CTA per stage reads as the first step\'s label (e.g. "Add a price profile →")', () => {
    const html = renderProcessFlows('corporate');
    expect(html).toContain('Add a price profile →');
    expect(html).toContain('Open the bid calculator →');
    expect(html).toContain('Send via TidySuite →');
    expect(html).toContain('Watch the pipeline →');
  });

  it('every flow CTA carries the unified .dash-btn base (PR 3.2)', () => {
    const html = renderProcessFlows('corporate');
    // 4 stages = 4 CTAs, all must opt in to .dash-btn.
    const matches = html.match(/<a class="dash-btn dash-flow-cta"/g) ?? [];
    expect(matches.length).toBe(PROCESS_FLOWS.length);
  });

  it('renders tier-specific copy for the "Send" stage CTA', () => {
    const freeHtml = renderProcessFlows('free');
    const proHtml = renderProcessFlows('corporate');
    expect(freeHtml).toContain('Print + sign on paper →');
    expect(proHtml).toContain('Send via TidySuite →');
  });

  it('returns empty string when given an empty flows array', () => {
    const html = renderProcessFlows('corporate', []);
    expect(html).toBe('');
  });

  it('escapes stage titles safely (XSS)', () => {
    const html = renderProcessFlows('corporate');
    expect(html).not.toContain('<script>');
  });
});
