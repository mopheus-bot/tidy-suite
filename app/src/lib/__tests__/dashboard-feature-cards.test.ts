/**
 * Tests for the dashboard v2 feature cards row (DASHBOARD-V2.md §PR 3).
 *
 * Pure render tests. The 11 v1 cards are the default catalog and
 * each has a stable id, title, and 2 CTAs. Custom catalogs can
 * be passed in for tests.
 */
import { describe, it, expect } from 'vitest';
import { renderFeatureCards, FEATURE_CARDS } from '../dashboard-feature-cards';

describe('FEATURE_CARDS catalog', () => {
  it('has 11 cards in the v1 catalog', () => {
    expect(FEATURE_CARDS.length).toBe(11);
  });

  it('has unique stable ids for every card', () => {
    const ids = FEATURE_CARDS.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('every card has a title + both CTA buttons', () => {
    for (const c of FEATURE_CARDS) {
      expect(c.title.length).toBeGreaterThan(0);
      expect(c.cta.primaryLabel.length).toBeGreaterThan(0);
      expect(c.cta.primaryHref.length).toBeGreaterThan(0);
      expect(c.cta.secondaryLabel.length).toBeGreaterThan(0);
      expect(c.cta.secondaryHref.length).toBeGreaterThan(0);
      // CTAs point somewhere reasonable (all under /app/).
      expect(c.cta.primaryHref).toMatch(/^\/app\//);
      expect(c.cta.secondaryHref).toMatch(/^\/app\//);
    }
  });

  it('includes the v1 catalog cards', () => {
    const ids = FEATURE_CARDS.map((c) => c.id);
    for (const expected of [
      'customers', 'buildings', 'profiles', 'prospects', 'bids',
      'invoices', 'schedule', 'timesheet', 'team', 'pipeline', 'lost',
    ]) {
      expect(ids).toContain(expected);
    }
  });
});

describe('renderFeatureCards', () => {
  it('wraps the cards in a section with the right aria-label', () => {
    const html = renderFeatureCards();
    expect(html).toContain('aria-label="Feature navigation"');
  });

  it('renders all 11 cards with data-feature-id attributes', () => {
    const html = renderFeatureCards();
    for (const c of FEATURE_CARDS) {
      expect(html).toContain(`data-feature-id="${c.id}"`);
    }
  });

  it('uses <a> elements for the buttons (not <span>) so the links work', () => {
    const html = renderFeatureCards();
    // The first card has a primary "Add New" and a secondary "See All".
    // Both should be rendered as <a href> tags. PR 3.2 added the
    // .dash-btn base class to all 4 dashboard button variants.
    // Per NAV-RESTRUCTURE PR 2 (2026-08-11), the canonical URLs are
    // now /app/pipeline/* and /app/money/*. The "Add New" CTA for
    // customers is the list page with ?new=1 to open the inline form.
    expect(html).toMatch(/<a class="dash-btn dash-feat-btn dash-feat-btn-primary"\s+href="\/app\/pipeline\/customers\?new=1">/);
    expect(html).toMatch(/<a class="dash-btn dash-feat-btn dash-feat-btn-secondary"\s+href="\/app\/pipeline\/customers">/);
  });

  it('every feature card button carries the .dash-btn base (PR 3.2 button system)', () => {
    const html = renderFeatureCards();
    // Both primary and secondary CTAs on every card must opt in
    // to the unified base. If a future variant forgets to add
    // .dash-btn, this test will catch it.
    const primaryMatches = html.match(/class="dash-btn dash-feat-btn dash-feat-btn-primary"/g) ?? [];
    const secondaryMatches = html.match(/class="dash-btn dash-feat-btn dash-feat-btn-secondary"/g) ?? [];
    expect(primaryMatches.length).toBe(FEATURE_CARDS.length);
    expect(secondaryMatches.length).toBe(FEATURE_CARDS.length);
  });

  it('escapes card titles safely', () => {
    const evil = [{
      id: 'x', title: '<script>alert(1)</script>', subStat: '',
      cta: { primaryLabel: 'P', primaryHref: '/app/x', secondaryLabel: 'S', secondaryHref: '/app/x' },
    }];
    const html = renderFeatureCards(evil);
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });

  it('omits subStat block when subStat is empty', () => {
    const html = renderFeatureCards();
    // No .dash-feat-sub divs should render since the v1 catalog
    // has empty subStats.
    expect(html).not.toContain('dash-feat-sub');
  });
});
