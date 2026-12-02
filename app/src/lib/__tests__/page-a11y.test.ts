/**
 * Tests for the page CSS accessibility tokens (docs/DASHBOARD-WIDGET-DENSITY.md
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

describe('Button text on --primary (must be AA — fixed 2026-08-11)', () => {
  // The "Add New" / "Start →" / "Build your first bid →" buttons all
  // use var(-primary) as background and var(-on-primary) as text.
  // Before the fix, --on-primary was referenced but never defined,
  // so the text fell back to the system default (canvastext ≈ black)
  // and the contrast on --primary (#663399 purple) was only 2.2:1 —
  // a WCAG AA fail for normal text and the user's "dark text on the
  // purple buttons" complaint. The fix defined --on-primary as the
  // paper cream (#F5EFE6), which is 8.41:1 on --primary (AAA).
  const paper = hexToRgb(extractVar(PAGE_CSS, '--paper'));
  const primary = hexToRgb(extractVar(PAGE_CSS, '--primary'));
  const onPrimary = hexToRgb(extractVar(PAGE_CSS, '--on-primary'));

  it('--on-primary is defined (regression: was missing entirely)', () => {
    expect(onPrimary).not.toEqual([0, 0, 0] as [number, number, number]);
  });

  it('--on-primary on --primary ≥ 4.5:1 (AA)', () => {
    expect(contrast(onPrimary, primary)).toBeGreaterThanOrEqual(4.5);
  });

  it('--on-primary on --primary ≥ 7:1 (AAA — preferred for buttons)', () => {
    expect(contrast(onPrimary, primary)).toBeGreaterThanOrEqual(7);
  });

  it('--on-primary reads as the cream OR as white on the purple', () => {
    // The button text on --primary is one of two on-brand choices:
    // --paper (cream) at 8.41:1, or pure white at 7.32:1. Both pass
    // AAA. The footer polish (2026-08-12) preferred white because
    // the cream read muddy on the dark-tinted cream-section auto-flip
    // bg. The contrast test above is the source of truth — this is
    // just a guard that the token is one of the two on-brand picks.
    const white: [number, number, number] = [255, 255, 255];
    const matches = onPrimary[0] === 255 && onPrimary[1] === 255 && onPrimary[2] === 255
      || onPrimary[0] === paper[0] && onPrimary[1] === paper[1] && onPrimary[2] === paper[2];
    expect(matches).toBe(true);
    // Sanity check: one of them must be true (otherwise the token
    // is some other color we don't have a brand reason for).
    const isWhite = onPrimary[0] === white[0] && onPrimary[1] === white[1] && onPrimary[2] === white[2];
    const isPaper = onPrimary[0] === paper[0] && onPrimary[1] === paper[1] && onPrimary[2] === paper[2];
    expect(isWhite || isPaper).toBe(true);
  });
});

describe('Focus ring on any background (must be visible)', () => {
  // The :focus-visible style uses --focus-ring (a dark purple) so
  // it's visible on both paper and dark backgrounds. We don't
  // contrast-test it against paper (it's a ring, not text), but we
  // do test that it's defined and not the same as --paper.
  const paper = hexToRgb(extractVar(PAGE_CSS, '--paper'));
  const focusRing = hexToRgb(extractVar(PAGE_CSS, '--focus-ring'));

  it('--focus-ring is defined', () => {
    expect(focusRing).not.toEqual([0, 0, 0] as [number, number, number]);
  });

  it('--focus-ring is NOT the same as --paper (it must contrast)', () => {
    expect(focusRing).not.toEqual(paper);
  });
});
