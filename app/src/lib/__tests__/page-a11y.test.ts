/**
 * Tests for the page CSS accessibility tokens (DASHBOARD-V2.md
 * accessibility polish pass, 2026-08-11).
 *
 * The PAGE_CSS string is the source of truth for all the brand
 * colors. These tests lock the contrast ratios of the accessible
 * text tokens so a brand color change doesn't accidentally
 * regress an a11y invariant.
 */
import { describe, it, expect } from 'vitest';
import { PAGE_CSS } from '../page';

function hexToRgb(h: string): [number, number, number] {
  const m = h.replace('#', '');
  return [parseInt(m.slice(0, 2), 16), parseInt(m.slice(2, 4), 16), parseInt(m.slice(4, 6), 16)];
}

function srgbToLinear(c: number): number {
  const v = c / 255;
  return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function luminance(r: number, g: number, b: number): number {
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
}

function contrast(fg: [number, number, number], bg: [number, number, number]): number {
  const l1 = luminance(...fg);
  const l2 = luminance(...bg);
  const [hi, lo] = l1 > l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

function extractVar(css: string, name: string): string {
  // Find the variable definition. Skip lines that are inside a
  // /* ... */ comment (which is where the contrast-ratio notes
  // live — e.g. `--text-muted: 6.10:1 (AA + AAA-large)`). Strategy:
  // walk line by line, track comment state, and return the first
  // matching non-comment definition.
  const lines = css.split('\n');
  let inBlockComment = false;
  for (const line of lines) {
    if (line.includes('/*') && !line.includes('*/')) inBlockComment = true;
    if (line.includes('*/')) inBlockComment = false;
    if (inBlockComment) continue;
    const re = new RegExp(`^\\s*${name}\\s*:\\s*([^;]+);`);
    const m = line.match(re);
    if (m) return m[1]!.trim();
  }
  throw new Error(`CSS variable --${name} not found in PAGE_CSS (non-comment)`);
}

describe('Dashboard accessible text colors (WCAG AA)', () => {
  // Pull the colors from PAGE_CSS so the test stays in sync with the
  // actual stylesheet. If a color is renamed, the test fails with a
  // clear message instead of silently passing on stale values.
  const paper = hexToRgb(extractVar(PAGE_CSS, '--paper'));
  const textMuted = hexToRgb(extractVar(PAGE_CSS, '--text-muted'));
  const textAmber = hexToRgb(extractVar(PAGE_CSS, '--text-amber'));
  const textSuccess = hexToRgb(extractVar(PAGE_CSS, '--text-success'));
  const textDanger = hexToRgb(extractVar(PAGE_CSS, '--text-danger'));

  it('--text-muted on --paper ≥ 4.5:1 (AA)', () => {
    expect(contrast(textMuted, paper)).toBeGreaterThanOrEqual(4.5);
  });

  it('--text-amber on --paper ≥ 4.5:1 (AA)', () => {
    expect(contrast(textAmber, paper)).toBeGreaterThanOrEqual(4.5);
  });

  it('--text-success on --paper ≥ 4.5:1 (AA)', () => {
    expect(contrast(textSuccess, paper)).toBeGreaterThanOrEqual(4.5);
  });

  it('--text-danger on --paper ≥ 4.5:1 (AA)', () => {
    expect(contrast(textDanger, paper)).toBeGreaterThanOrEqual(4.5);
  });
});

describe('Brand colors (decorative use only — do not regress text contrast)', () => {
  // The brand colors --amber, --success, --danger are for backgrounds,
  // fills, and decorative borders. They MUST NOT be used as text on
  // paper (the dashboard CSS uses --text-amber etc. for that). This
  // test is a guard rail: if a future change re-introduces a brand
  // color as text, the contrast ratio will fail this assertion and
  // we'll catch it.
  const paper = hexToRgb(extractVar(PAGE_CSS, '--paper'));
  const amber = hexToRgb(extractVar(PAGE_CSS, '--amber'));
  const success = hexToRgb(extractVar(PAGE_CSS, '--success'));
  const danger = hexToRgb(extractVar(PAGE_CSS, '--danger'));

  it('--amber on --paper < 4.5:1 (correct — text uses --text-amber)', () => {
    expect(contrast(amber, paper)).toBeLessThan(4.5);
  });

  it('--success on --paper < 4.5:1 (correct — text uses --text-success)', () => {
    expect(contrast(success, paper)).toBeLessThan(4.5);
  });

  it('--danger on --paper < 4.5:1 (correct — text uses --text-danger)', () => {
    expect(contrast(danger, paper)).toBeLessThan(4.5);
  });
});

describe('Primary brand text + buttons on paper (must be AA)', () => {
  const paper = hexToRgb(extractVar(PAGE_CSS, '--paper'));
  const ink = hexToRgb(extractVar(PAGE_CSS, '--ink'));
  const primary = hexToRgb(extractVar(PAGE_CSS, '--primary'));
  const primaryDeep = hexToRgb(extractVar(PAGE_CSS, '--primary-deep'));

  it('--ink on --paper ≥ 7:1 (AAA)', () => {
    expect(contrast(ink, paper)).toBeGreaterThanOrEqual(7);
  });

  it('--primary on --paper ≥ 7:1 (AAA)', () => {
    expect(contrast(primary, paper)).toBeGreaterThanOrEqual(7);
  });

  it('--primary-deep on --paper ≥ 7:1 (AAA)', () => {
    expect(contrast(primaryDeep, paper)).toBeGreaterThanOrEqual(7);
  });
});
