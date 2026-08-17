/**
 * v2 M2+ H5.7 (2026-08-17) — H5.7 topbar "Live" pill tests.
 *
 * Per DB-HARDEN.md §5.16 (H5.7 spec — Topbar "Live" pill):
 * source-read tests for the topbar pill HTML in renderTopbarV3,
 * the .realtime-topbar-pill CSS in PAGE_CSS, and the IIFE in
 * renderShell's inline <script> that subscribes to the SSE
 * stream + updates the pill.
 *
 * Test categories:
 *   1. renderTopbarV3 (signedIn: true) — source-read assertions
 *      that the .realtime-topbar-pill element renders in
 *      .topbar-right, between the search button and the role
 *      chip, with data-state="connecting" + aria-live="polite".
 *   2. renderTopbarV3 (signedIn: false) — the pill does NOT
 *      render when the user is signed out (the marketing site,
 *      the sign-in form, etc.).
 *   3. CSS (lib/page.ts PAGE_CSS) — the .realtime-topbar-pill
 *      rules have 3 states (open / connecting / closed) with
 *      distinct colors + the realtime-pulse animation on the
 *      connecting state.
 *   4. IIFE in renderShell's inline <script> — the new IIFE
 *      opens an EventSource to /api/realtime/stream, queries
 *      .realtime-topbar-pill, updates data-state on the
 *      open/error events, and closes on pagehide (bfcache
 *      safety per the H1c bfcache lesson).
 *   5. Class-name isolation — the topbar pill uses
 *      .realtime-topbar-pill (NOT .realtime-status) so the
 *      H5.2-H5.6 page-level scripts (which do
 *      document.querySelector('.realtime-status')) don't grab
 *      the topbar pill by mistake. The two pill systems are
 *      independent — the page-level scripts continue to
 *      grab the per-page pill (the only .realtime-status
 *      on the page).
 *
 * Per the §5.16 spec, this file has ~10 tests. Running
 * total: 1947 → 1957 (+10).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');

const PAGE_TS = readFileSync(join(APP_DIR, 'src/lib/page.ts'), 'utf-8');
const REALTIME_CLIENT_TS = readFileSync(
  join(APP_DIR, 'src/lib/realtime-client.ts'),
  'utf-8'
);

// ============================================================================
// §1. renderTopbarV3 (signedIn: true) — pill renders in .topbar-right
// ============================================================================

describe('H5.7 — Topbar pill renders in .topbar-right when signed in', () => {
  it('renders a .realtime-topbar-pill element in the renderTopbarV3 source', () => {
    expect(PAGE_TS).toMatch(
      /renderTopbarV3[\s\S]*?class="realtime-topbar-pill"/
    );
  });

  it('the pill has data-state="connecting" initially', () => {
    expect(PAGE_TS).toMatch(
      /class="realtime-topbar-pill"\s+data-state="connecting"/
    );
  });

  it('the pill has aria-live="polite" (a11y — screen readers announce state change)', () => {
    expect(PAGE_TS).toMatch(
      /class="realtime-topbar-pill"[\s\S]{0,80}?aria-live="polite"/
    );
  });

  it('the pill sits between the search button and the role chip in the DOM (per the §5.16 spec)', () => {
    // Verify the order in renderTopbarV3: search button → topbar pill → role chip.
    // The order in the HTML is preserved by the source read.
    const topbarV3Start = PAGE_TS.indexOf('function renderTopbarV3');
    const topbarV3End = PAGE_TS.indexOf('// ---', topbarV3Start);
    const topbarV3Body = PAGE_TS.substring(topbarV3Start, topbarV3End);
    const searchIdx = topbarV3Body.indexOf('data-search-btn');
    const pillIdx = topbarV3Body.indexOf('realtime-topbar-pill');
    const roleChipIdx = topbarV3Body.indexOf('data-role-chip');
    expect(searchIdx).toBeGreaterThan(0);
    expect(pillIdx).toBeGreaterThan(0);
    expect(roleChipIdx).toBeGreaterThan(0);
    expect(searchIdx).toBeLessThan(pillIdx);
    expect(pillIdx).toBeLessThan(roleChipIdx);
  });
});

// ============================================================================
// §2. renderTopbarV3 (signedIn: false) — pill does NOT render
// ============================================================================

describe('H5.7 — Topbar pill is scoped to signed-in pages', () => {
  it('renderTopbarV3 source contains the pill only inside the signedIn branch', () => {
    // The pill must be inside the `if (signedIn)` branch. The
    // source-level check: the pill element is between the
    // `if (signedIn)` line and the corresponding `else` line.
    const topbarV3Start = PAGE_TS.indexOf('function renderTopbarV3');
    const topbarV3End = PAGE_TS.indexOf('// ---', topbarV3Start);
    const topbarV3Body = PAGE_TS.substring(topbarV3Start, topbarV3End);
    const ifSignedInIdx = topbarV3Body.indexOf('if (signedIn) {');
    const elseIdx = topbarV3Body.indexOf('} else {', ifSignedInIdx);
    const pillIdx = topbarV3Body.indexOf('realtime-topbar-pill');
    expect(ifSignedInIdx).toBeGreaterThan(0);
    expect(elseIdx).toBeGreaterThan(ifSignedInIdx);
    expect(pillIdx).toBeGreaterThan(ifSignedInIdx);
    expect(pillIdx).toBeLessThan(elseIdx);
  });

  it('the signed-out branch renders only a "Back" link (no topbar pill)', () => {
    const topbarV3Start = PAGE_TS.indexOf('function renderTopbarV3');
    const topbarV3End = PAGE_TS.indexOf('// ---', topbarV3Start);
    const topbarV3Body = PAGE_TS.substring(topbarV3Start, topbarV3End);
    const elseIdx = topbarV3Body.indexOf('} else {');
    const returnIdx = topbarV3Body.indexOf('return ', elseIdx);
    const signedOutBody = topbarV3Body.substring(elseIdx, returnIdx);
    expect(signedOutBody).not.toMatch(/realtime-topbar-pill/);
  });
});

// ============================================================================
// §3. CSS — .realtime-topbar-pill rules in PAGE_CSS
// ============================================================================

describe('H5.7 — .realtime-topbar-pill CSS rules in PAGE_CSS', () => {
  it('PAGE_CSS contains the .realtime-topbar-pill base rule', () => {
    expect(PAGE_TS).toMatch(/\.realtime-topbar-pill\s*\{/);
  });

  it('CSS has all 3 states: open, connecting, closed (distinct colors)', () => {
    expect(PAGE_TS).toMatch(
      /\.realtime-topbar-pill\[data-state="open"\]\s*\{[\s\S]*?background:\s*rgba\(34,\s*139,\s*84/
    );
    expect(PAGE_TS).toMatch(
      /\.realtime-topbar-pill\[data-state="connecting"\]\s*\{[\s\S]*?background:\s*rgba\(232,\s*184,\s*71/
    );
    expect(PAGE_TS).toMatch(
      /\.realtime-topbar-pill\[data-state="closed"\]\s*\{[\s\S]*?background:\s*rgba\(0,\s*0,\s*0,\s*0\.08/
    );
  });

  it('the connecting state has the realtime-pulse animation (1.6s ease-in-out infinite)', () => {
    expect(PAGE_TS).toMatch(
      /\.realtime-topbar-pill\[data-state="connecting"\][\s\S]*?animation:\s*realtime-pulse\s+1\.6s\s+ease-in-out\s+infinite/
    );
  });
});

// ============================================================================
// §4. IIFE in renderShell's inline <script>
// ============================================================================

describe('H5.7 — Topbar pill IIFE in renderShell\'s inline <script>', () => {
  // Extract the renderShell inline <script> body (the same body that the
  // AGENTS.md "Topbar JS trap" one-liner parses). The body is between the
  // <script> tag at the start of renderShell's output and the matching
  // </script> after the bfcache pageshow handler.
  function getRenderShellScriptBody(): string {
    const bustToken = 'function bust(url)';
    const bustIdx = PAGE_TS.indexOf(bustToken);
    if (bustIdx < 0) throw new Error('bust token not found in page.ts');
    const beforeScript = PAGE_TS.lastIndexOf('<script>', bustIdx);
    const afterClose = PAGE_TS.indexOf('</script>', bustIdx);
    if (beforeScript < 0 || afterClose < 0) {
      throw new Error('renderShell script tags not found');
    }
    return PAGE_TS.substring(beforeScript + '<script>'.length, afterClose);
  }

  const scriptBody = getRenderShellScriptBody();

  it('the IIFE selects .realtime-topbar-pill via document.querySelector', () => {
    expect(scriptBody).toMatch(
      /querySelector\(\s*['"]\.realtime-topbar-pill['"]\s*\)/
    );
  });

  it('the IIFE is a no-op when the pill is not on the page (signed-out / SP / portal)', () => {
    // The IIFE has an early-return guard: if (!pill) return;
    expect(scriptBody).toMatch(
      /querySelector\(\s*['"]\.realtime-topbar-pill['"]\s*\)[\s\S]{0,80}?if\s*\(\s*!pill\s*\)/
    );
  });

  it('the IIFE opens an EventSource to /api/realtime/stream', () => {
    expect(scriptBody).toMatch(
      /new\s+EventSource\(\s*['"]\/api\/realtime\/stream['"]\s*\)/
    );
  });

  it('the IIFE sets data-state on EventSource open and error', () => {
    expect(scriptBody).toMatch(
      /addEventListener\(\s*['"]open['"][\s\S]{0,80}?setState\(\s*['"]open['"]\s*\)/
    );
    expect(scriptBody).toMatch(
      /addEventListener\(\s*['"]error['"][\s\S]{0,80}?setState\(\s*['"]closed['"]\s*\)/
    );
  });

  it('the IIFE closes the EventSource on pagehide (bfcache safety per the H1c bfcache lesson)', () => {
    expect(scriptBody).toMatch(
      /addEventListener\(\s*['"]pagehide['"][\s\S]{0,200}?es\.close\(\)/
    );
  });
});

// ============================================================================
// §5. Class-name isolation — topbar pill does NOT collide with page-level pills
// ============================================================================

describe('H5.7 — Topbar pill uses a distinct class to avoid DOM-query collision', () => {
  it('topbar pill class is .realtime-topbar-pill (NOT .realtime-status)', () => {
    // The H5.2-H5.6 page-level scripts do
    // document.querySelector('.realtime-status') and grab the
    // first match. If the topbar pill shared the class, the
    // page-level scripts on the dispatch / pipeline / prospect
    // list / customer list / crews pages would grab the topbar
    // pill (which is earlier in the DOM) and the per-page
    // header pill would never update. Distinct class names
    // keep the two pill systems independent.
    expect(PAGE_TS).toMatch(/class="realtime-topbar-pill"/);
    expect(PAGE_TS).not.toMatch(/class="realtime-status realtime-topbar-pill"|class="realtime-topbar-pill realtime-status"/);
  });

  it('the H5.7 IIFE selects .realtime-topbar-pill (not .realtime-status)', () => {
    // The IIFE must query the topbar-specific class, not the
    // page-level class. The page-level pills are still updated
    // by their own per-page scripts.
    const bustToken = 'function bust(url)';
    const bustIdx = PAGE_TS.indexOf(bustToken);
    const beforeScript = PAGE_TS.lastIndexOf('<script>', bustIdx);
    const afterClose = PAGE_TS.indexOf('</script>', bustIdx);
    const body = PAGE_TS.substring(beforeScript + '<script>'.length, afterClose);
    // The H5.7 IIFE queries .realtime-topbar-pill; it does NOT
    // touch .realtime-status (the page-level pills are owned
    // by the per-page dispatchRealtimeScript / bidsRealtimeScript
    // / etc. helpers in lib/realtime-client.ts).
    const pillQueryIdx = body.indexOf("querySelector('.realtime-topbar-pill')");
    expect(pillQueryIdx).toBeGreaterThan(0);
    // The IIFE block does not include a query for the page-level class.
    const pillBlock = body.substring(pillQueryIdx - 200, pillQueryIdx + 800);
    expect(pillBlock).not.toMatch(/querySelector\(\s*['"]\.realtime-status['"]/);
  });

  it('the connectRealtimeStream helper from lib/realtime-client.ts is exported and wraps an EventSource', () => {
    // The H5.7 spec says the topbar pill reuses the
    // connectRealtimeStream helper. The helper is exported from
    // lib/realtime-client.ts and wraps a low-level
    // EventSource + state-tracking lifecycle. The topbar IIFE
    // inlines the same logic (the page is server-rendered HTML
    // with no static asset pipeline, so importing the TS
    // helper from the inlined <script> isn't an option — same
    // pattern as the H5.2-H5.6 page-level scripts).
    expect(REALTIME_CLIENT_TS).toMatch(
      /export\s+function\s+connectRealtimeStream[\s\S]*?: RealtimeHandle/
    );
    expect(REALTIME_CLIENT_TS).toMatch(
      /connectRealtimeStream[\s\S]*?new\s+EventSource\(\s*['"]\/api\/realtime\/stream['"]\s*\)/
    );
  });
});
