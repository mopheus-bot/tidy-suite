/**
 * v2 M3.5 QA-pass fixes (2026-08-21) — lock-in tests for the 3
 * findings from the 2026-08-20 full-site QA pass
 * (/tmp/qa-report.md, 60+ screenshots captured).
 *
 * Three findings, all fixed in this commit:
 *
 *   1. HIGH  A11y — Marketing pages (home, pricing, contact, about,
 *                  trial, terms, privacy, 404) had zero accessibility
 *                  landmarks (no <nav>, no <main>, no <footer>, no
 *                  ARIA roles). The pages already had <main> + <footer>
 *                  + a skip-link; the missing piece was the <nav> wrap
 *                  around the header links. Fix: wrap each <div
 *                  class="nav-actions"> in <nav aria-label="Primary">.
 *
 *   2. LOW  Functional — Visiting /app/ (with trailing slash) returned
 *                  a JSON 404 instead of redirecting to /app. Fix: a
 *                  one-line special-case in the notFound handler that
 *                  checks for path === '/app/' and returns 301 → /app.
 *
 *   3. LOW  Visual/DX — Team Settings page displayed "Tier: corporate"
 *                  for orgs with free_tier_override='corporate' even
 *                  when their natural tier was 'business'. The page
 *                  used the EFFECTIVE tier for the suppression check
 *                  (`tier === 'business' ? '' : …`). Fix: thread the
 *                  NATURAL tier through the render call and use it
 *                  for the suppression check; the displayed text uses
 *                  the effective tier so the operator understands the
 *                  override context.
 *
 * Each fix is locked in by source-read tests below. The behavior is
 * also worth exercising in vitest with a fake DB, but the canonical
 * mechanism on this repo is source-read tests (per the v2-m3-5
 * suite convention).
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const INDEX_TS = readFileSync(
  join(import.meta.dirname, '..', 'index.ts'),
  'utf8'
);
const APP_TEAM_SETTINGS_TS = readFileSync(
  join(import.meta.dirname, '..', 'routes', 'app-team-settings.ts'),
  'utf8'
);

// =============================================================================
// §1. Marketing pages — adequate <nav> landmark on every page
// =============================================================================

const MARKETING_PAGES = [
  'index.html',
  'pricing.html',
  'contact.html',
  'about.html',
  'trial.html',
  'terms.html',
  'privacy.html',
  '404.html',
];

describe('QA-pass find #1 — marketing pages have a <nav> landmark', () => {
  // The user-facing a11y rule: every marketing page must have a
  // <nav> element wrapping the header links so screen readers can
  // landmark-navigate to the primary navigation. The pages already
  // have <main> + <footer> + a skip-link; the nav wrap is the only
  // missing piece.
  for (const page of MARKETING_PAGES) {
    it(`${page} contains <nav aria-label="Primary"> wrapping the nav-actions block`, () => {
      const html = readFileSync(
        join(import.meta.dirname, '..', '..', 'public', page),
        'utf8'
      );
      // The block must wrap <div class="nav-actions"> entirely.
      // This regex requires the <nav aria-label="Primary"> to appear
      // BEFORE the <div class="nav-actions"> and the </nav> to
      // appear AFTER the matching </div>.
      expect(html).toMatch(
        /<nav aria-label="Primary">\s*<div class="nav-actions">[\s\S]*?<\/div>\s*<\/nav>/
      );
    });
  }

  it('every marketing page also has <main> (the canonical main landmark)', () => {
    // Belt-and-suspenders: the QA pass confirmed <main> is already
    // present on every page. This test pins that.
    for (const page of MARKETING_PAGES) {
      const html = readFileSync(
        join(import.meta.dirname, '..', '..', 'public', page),
        'utf8'
      );
      expect(html).toMatch(/<main /);
    }
  });

  it('every marketing page also has <footer class="site-footer">', () => {
    for (const page of MARKETING_PAGES) {
      const html = readFileSync(
        join(import.meta.dirname, '..', '..', 'public', page),
        'utf8'
      );
      expect(html).toMatch(/<footer class="site-footer">/);
    }
  });

  it('every marketing page also has the skip-link <a class="skip" href="#main">', () => {
    for (const page of MARKETING_PAGES) {
      const html = readFileSync(
        join(import.meta.dirname, '..', '..', 'public', page),
        'utf8'
      );
      expect(html).toMatch(/<a class="skip" href="#main">/);
    }
  });
});

// =============================================================================
// §2. /app/ trailing-slash redirect → /app
// =============================================================================

describe('QA-pass find #2 — trailing-slash /app/ redirects to /app', () => {
  it('notFound handler has a special case for path === "/app/"', () => {
    // The handler must check for the exact trailing-slash path
    // BEFORE the catch-all startsWith('/api/') || '/app/' branch.
    // The check must return a 301 redirect (the canonical URL).
    const snippet = INDEX_TS.match(
      /app\.notFound\(async \(c\) => \{[\s\S]*?\}\);/
    )!;
    expect(snippet).toBeTruthy();
    expect(snippet[0]).toMatch(/path === ['"]\/app\/['"]/);
    expect(snippet[0]).toMatch(/return c\.redirect\(['"]\/app['"],\s*301\)/);
  });

  it('the trailing-slash redirect is BEFORE the /api/ + /app/* 404 branch', () => {
    // Order matters: the trailing-slash check must run before the
    // startsWith(/app/) check, otherwise the latter wins and the
    // redirect never happens.
    const snippet = INDEX_TS.match(
      /app\.notFound\(async \(c\) => \{[\s\S]*?\}\);/
    )!;
    const trailingSlashIdx = snippet[0].indexOf('path === \'/app/\'');
    const apiJsonIdx = snippet[0].indexOf('c.json({ error: \'not_found\'');
    expect(trailingSlashIdx).toBeGreaterThan(-1);
    expect(apiJsonIdx).toBeGreaterThan(-1);
    expect(trailingSlashIdx).toBeLessThan(apiJsonIdx);
  });
});

// =============================================================================
// §3. Team Settings page uses NATURAL tier for the suppression check
// =============================================================================

describe('QA-pass find #3 — Team Settings uses natural tier for the suppression', () => {
  it('reads organizations.tier directly (the natural tier)', () => {
    // The route must SELECT the natural tier from organizations.tier
    // (not just call getOrgEffectiveTier which returns the effective
    // tier). The schema is `organizations.tier` per
    // app/src/db/schema.ts.
    expect(APP_TEAM_SETTINGS_TS).toMatch(
      /select\(\s*\{\s*tier:\s*schema\.organizations\.tier/
    );
  });

  it('stores the natural tier in a `naturalTier` variable', () => {
    expect(APP_TEAM_SETTINGS_TS).toMatch(/const naturalTier\s*=/);
  });

  it('the renderTeamSettingsBody signature accepts BOTH naturalTier + effectiveTier', () => {
    // The signature was extended to accept both — naturalTier drives
    // the suppression, effectiveTier drives the displayed text.
    expect(APP_TEAM_SETTINGS_TS).toMatch(
      /function renderTeamSettingsBody\(\s*[\s\S]*?naturalTier:\s*Tier[\s\S]*?effectiveTier:\s*Tier/
    );
  });

  it('the suppression check uses naturalTier (effective tier is only displayed)', () => {
    // The suppression line is `${tier === 'business' ? '' : …}`
    // where `tier` now aliases to naturalTier (the JSDoc + the
    // const tier = naturalTier line make this explicit). The
    // displayed text uses `displayTier` (the effective tier).
    expect(APP_TEAM_SETTINGS_TS).toMatch(/const tier\s*=\s*naturalTier;/);
    expect(APP_TEAM_SETTINGS_TS).toMatch(/const displayTier\s*=\s*effectiveTier;/);
    expect(APP_TEAM_SETTINGS_TS).toMatch(/escape\(displayTier\)/);
  });

  it('the call site passes naturalTier + effectiveTier in the right order', () => {
    expect(APP_TEAM_SETTINGS_TS).toMatch(
      /renderTeamSettingsBody\(features,\s*canEdit,\s*naturalTier,\s*effectiveTier,\s*role\)/
    );
  });
});
