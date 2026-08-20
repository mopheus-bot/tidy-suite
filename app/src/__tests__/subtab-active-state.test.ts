/**
 * Tests for topbar subtab active-state matching (locked 2026-08-15).
 *
 * Bug 2026-08-15: on `/app/prospects/bids/chat` (the chat-based bid
 * builder), the topbar's Prospects popup highlighted "All Bids" as
 * the active subtab instead of "Bid Generator". Root cause: the
 * active-subtab match is a longest-prefix pass over each subtab's
 * href (or `matchesPrefix` override). The existing "Bid Generator"
 * entry pointed only at `/app/prospects/bids/generator` (the chooser);
 * `/app/prospects/bids/chat` was a deeper URL that matched the
 * existing "All Bids" entry (`/app/prospects/bids`) which won the
 * longest-prefix contest.
 *
 * Fix:
 *   1. `SubtabItem.matchesPrefix` now accepts `string | string[]`.
 *   2. The matching loop iterates over the array; longest match wins.
 *   3. The "Bid Generator" entry is updated to declare BOTH
 *      `/bids/generator` and `/bids/chat` as prefix matches.
 *
 * Why source-read tests: the active-state computation lives inside
 * a TypeScript template-literal function body (`renderShell` in
 * `app/src/lib/page.ts`). The TS compiler does not exercise the
 * runtime matching — a typo in the loop logic would only surface
 * visually in the deployed UI. These tests pin the matching
 * behavior to the source so a refactor can't silently regress.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const PAGE_TS = join(__dirname, '..', 'lib', 'page.ts');

function readSrc(): string {
  return readFileSync(PAGE_TS, 'utf8');
}

describe('SubtabItem.matchesPrefix supports string[] (active-state fix, 2026-08-15)', () => {
  it('type annotation is `string | string[]`', () => {
    const src = readSrc();
    // The locked fix widens matchesPrefix to support multiple paths.
    // A refactor that reverts to `string` only would fail this test.
    expect(src).toMatch(/matchesPrefix\?:\s*string\s*\|\s*string\[\];/);
  });

  it('matching loop normalizes string[] and tracks longest match', () => {
    const src = readSrc();
    // The loop must use Array.isArray to pick the right branch.
    expect(src).toMatch(/Array\.isArray\(st\.matchesPrefix\)/);
    // The loop must iterate over matchOnArr and pick the longest match.
    expect(src).toMatch(/for \(const matchOn of matchOnArr\)/);
    // 2026-08-20 (per the schedule/dispatch rebuild): the matching
    // loop uses a `score` variable (start at `matchOn.length`, then
    // a +100 boost when ?view=day lights Team > Dispatch over
    // Customers > Schedule on /app/schedule). The test was updated
    // to look for the score-based comparison instead of the raw
    // length. The original longest-prefix-wins invariant is
    // preserved (score is initialized to matchOn.length, which IS
    // the longest-prefix value).
    expect(src).toMatch(/let score = matchOn\.length/);
    expect(src).toMatch(/score > bestLen/);
  });
});

describe('"Bid Generator" subtab matches BOTH /bids/generator AND /bids/chat', () => {
  it('PROSPECTS_SUBTABS Bid Generator entry uses matchesPrefix array', () => {
    const src = readSrc();
    // The entry must reference both URLs in a matchesPrefix array.
    // The single-quoted form is the page.ts convention.
    expect(src).toMatch(
      /\{ label: 'Bid Generator',\s+href: '\/app\/prospects\/bids\/generator',\s+matchesPrefix: \['\/app\/prospects\/bids\/generator', '\/app\/prospects\/bids\/chat'\],/
    );
  });
});
