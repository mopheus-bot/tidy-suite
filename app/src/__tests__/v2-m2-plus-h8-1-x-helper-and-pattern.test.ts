/**
 * v2 M2+ H8.1.x (2026-08-17) — codebase-wide source-read test
 * for the `queryByOrg / updateByOrg / deleteByOrg` + `and()` pattern.
 *
 * Per DB-HARDEN.md §7.6 (H8.1 deploy + live-verify closeout) +
 * agent memory (the H8.1 cross-org lesson):
 *   Drizzle 0.36.x's chained `.where()` silently drops the
 *   helper's orgId filter. The fix is to use `and(eq(orgId, orgRef),
 *   eq(idField, idVal))` explicitly. This test asserts that every
 *   `queryByOrg/updateByOrg/deleteByOrg(...).where(...)` chain
 *   uses `and()` to combine the orgId + id filters.
 *
 * Why a codebase-wide test: the H8.1 audit found 31 vulnerable
 * call sites across 9 files. Each was a real production bug (the
 * helper's filter was being silently dropped). The fix is
 * mechanical (add `and()` + a redundant `eq(orgId)`), but it's
 * easy to forget for new code. A future refactor that introduces
 * a new `queryByOrg(...).where(...)` chain without `and()` would
 * re-introduce the bug class. This test fails the build if
 * that happens.
 *
 * The test is intentionally lenient on multi-line calls + on
 * comment blocks (JSDoc examples). It only flags code that
 * actually uses the helper + chains a `.where()` without `and()`.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve, join } from 'node:path';

const ROUTES_DIR = resolve(__dirname, '../routes');
const LIB_DIR = resolve(__dirname, '..');

function collectSourceFiles(): string[] {
  const out: string[] = [];
  function walk(dir: string) {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (entry === '__tests__' || entry === '__tests__-app' || entry === 'node_modules') continue;
      if (statSync(full).isDirectory()) {
        walk(full);
      } else if (entry.endsWith('.ts') && !entry.endsWith('.test.ts') && !entry.endsWith('.d.ts')) {
        out.push(full);
      }
    }
  }
  walk(ROUTES_DIR);
  walk(LIB_DIR);
  return out;
}

type Violation = {
  file: string;
  line: number;
  helper: string;
  snippet: string;
};

function findVulnerableHelperChains(file: string): Violation[] {
  const src = readFileSync(file, 'utf-8');
  const lines = src.split('\n');
  const violations: Violation[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    // Skip comment-only lines
    const trimmed = line.trim();
    if (trimmed.startsWith('*') || trimmed.startsWith('//')) continue;
    if (!/\b(queryByOrg|updateByOrg|deleteByOrg)\(/.test(line)) continue;

    // Find the closing paren of the helper() call. Track paren
    // depth across multi-line calls. The closing paren is the
    // first `)` that brings depth back to 0 AFTER the helper's
    // opening `(`.
    let depth = 0;
    let foundOpen = false;
    let j = i;
    while (j < lines.length && j < i + 15) {
      const curLine = lines[j]!;
      for (const ch of curLine) {
        if (ch === '(') { depth++; foundOpen = true; }
        else if (ch === ')') {
          depth--;
          if (foundOpen && depth === 0) break;
        }
      }
      if (foundOpen && depth === 0) break;
      j++;
    }
    if (j >= lines.length) continue;
    // j is the line of the helper's closing paren.

    // The .where() that's attached to this helper call is on
    // the helper's own line (for single-line cases) or on the
    // immediately following line(s) (for multi-line cases).
    // The first `.where(` after the helper's closing paren
    // (excluding the helper's own line, since that's the closing
    // paren line, not a separate statement) is the candidate.
    // We look at the helper's own line + the next 4 lines.
    const searchText = lines.slice(j, j + 5).join('\n');
    // The .where( that belongs to THIS helper is the FIRST
    // .where( in the search text. (A different .where( in a
    // later line that's a separate query is not a violation
    // of THIS helper call.)
    const firstWhereIdx = searchText.indexOf('.where(');
    if (firstWhereIdx < 0) continue; // no .where( chain

    // Walk forward from firstWhereIdx, counting parens, to
    // find the matching close paren. The inner is everything
    // between .where( and its matching ).
    let wDepth = 0;
    let wStart = -1;
    let wEnd = -1;
    for (let k = firstWhereIdx; k < searchText.length; k++) {
      const ch = searchText[k];
      if (ch === '(') {
        wDepth++;
        if (wDepth === 1) wStart = k + 1; // start AFTER the (
      } else if (ch === ')') {
        wDepth--;
        if (wDepth === 0) {
          wEnd = k;
          break;
        }
      }
    }
    if (wStart < 0 || wEnd < 0 || wEnd <= wStart) continue;
    const inner = searchText.slice(wStart, wEnd);
    if (/\band\(/.test(inner)) continue; // already using and()

    const helperMatch = line.match(/\b(queryByOrg|updateByOrg|deleteByOrg)\b/);
    if (!helperMatch) continue;
    violations.push({
      file,
      line: i + 1,
      helper: helperMatch[1]!,
      snippet: line.trim().slice(0, 100),
    });
  }
  return violations;
}

describe('H8.1.x — every queryByOrg/updateByOrg/deleteByOrg(...).where() chain uses and()', () => {
  const files = collectSourceFiles();
  const allViolations: Violation[] = [];

  for (const file of files) {
    allViolations.push(...findVulnerableHelperChains(file));
  }

  it('no vulnerable helper+where chains remain in the codebase', () => {
    if (allViolations.length > 0) {
      const formatted = allViolations
        .map((v) => `  ${v.file}:${v.line} (${v.helper}): ${v.snippet}`)
        .join('\n');
      throw new Error(
        `Found ${allViolations.length} helper(...).where() chain(s) that do NOT use and(). ` +
          `The H8.1 live-verify caught a real cross-org bug from this pattern (Drizzle 0.36.x ` +
          `silently drops the helper's orgId filter when chained). The fix: use ` +
          `and(eq(table.orgId, orgRef), eq(table.idField, idVal)) explicitly. Violations:\n${formatted}`,
      );
    }
    expect(allViolations.length).toBe(0);
  });

  it('the codebase has at least 30 protected helper calls (regression check)', () => {
    // Sanity check: the H8.1.x sweep should have produced a non-zero
    // number of protected calls. If a future refactor accidentally
    // reverts the and() pattern, this number drops to 0 + the
    // above test fails.
    let count = 0;
    for (const file of files) {
      const src = readFileSync(file, 'utf-8');
      count += (src.match(/\.where\(and\(eq\(schema\.\w+\.orgId,/g) ?? []).length;
    }
    expect(count).toBeGreaterThanOrEqual(30);
  });
});
