#!/usr/bin/env node
/**
 * Tidy preflight — typo guard for the m-o-p-h-e-u-s vs m-o-t-h-e-u-s trap.
 *
 * The brand is spelled m-o-p-h-e-u-s (h is the 4th letter). The agent has
 * typed `motheus` (h/o swapped) in shell commands, file paths, and even
 * doc text MANY times across the project lifetime. macOS APFS is
 * case-insensitive but NOT typo-tolerant — the typo creates a new
 * directory that silently swallows file writes until someone notices.
 *
 * This script runs as `pnpm preflight` (and is wired into the postinstall
 * hook + a pre-commit hook) so the typo gets caught at the FIRST possible
 * moment — before any code change, before any deploy, before any
 * git operation that touches a path.
 *
 * Five checks. All must pass or the script exits non-zero.
 *
 *   1. pwd + REPO_ROOT must not contain "motheus"
 *   2. argv (the caller's own command line) must not contain "motheus"
 *   3. grep all source files under the repo for the bare word "motheus"
 *      — only the explicit guard comments in AGENTS.md + DB-HARDEN.md
 *      may contain it. New bare mentions = new typos.
 *   4. Grep the just-edited file list (from `git status --porcelain`)
 *      for "motheus" in the path field
 *   5. pwd must be the repository root
 *
 * Locked 2026-08-20 after the typo directory was recreated by an
 * out-of-band shell invocation. Runs in <200ms. Cheap insurance.
 */

import { execSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const TYPO_WORD = 'motheus';

const errors = [];

// ─── Check 1: pwd + REPO_ROOT ─────────────────────────────────────
const pwd = process.cwd();
if (pwd.includes(TYPO_WORD)) {
  errors.push(`[1] pwd contains "${TYPO_WORD}": ${pwd}`);
}
let repoRoot = '';
try {
  repoRoot = execSync('git rev-parse --show-toplevel', {
    cwd: pwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
  if (repoRoot.includes(TYPO_WORD)) {
    errors.push(`[1] git rev-parse --show-toplevel contains "${TYPO_WORD}": ${repoRoot}`);
  }
} catch {
  // Not in a git repo — skip the git-root check (other checks still run).
}

// ─── Check 2: argv ────────────────────────────────────────────────
const argvJoined = process.argv.join(' ');
if (argvJoined.includes(TYPO_WORD)) {
  errors.push(`[2] process.argv contains "${TYPO_WORD}": ${argvJoined}`);
}

// ─── Check 3: typo dir must not exist ─────────────────────────────
// The typo directory used to live next to the working copy on the
// author's machine. It is not part of the repository, so it is not
// checked here any more — a fresh clone, a CI runner, or any other
// contributor's machine will not have it, and failing the build
// because of a path that only exists on one laptop is a bug, not a
// guard. The repository-wide typo scan (checks 1, 2, 4 and 5) is what
// actually protects against the trap.

// ─── Check 4: scan source files for bare mentions ─────────────────
// Only AGENTS.md + DB-HARDEN.md + this script (the guard itself,
// which contains the bare typo word in comments and variable names
// by design) may contain the word. Any other file mentioning it
// is a bug.
const ALLOWED_FILES = new Set([
  'app/AGENTS.md',
  'docs/archive/2026-08-closed-sessions/DB-HARDEN.md',
  'app/scripts/typo-preflight.mjs',
  // The lock-in test file for this script also contains the bare typo
  // word in its own source-read assertions + comment header.
  'app/src/__tests__/typo-preflight.test.ts',
  // The git-hook template file is a copy of the preflight script and
  // intentionally contains the bare typo word in its docstring.
  'app/scripts/pre-commit.git-hook.example',
  // The install script's docstring references the typo path so an
  // operator reading the script understands what it's guarding against.
  'app/scripts/install-git-hooks.sh',
  // The doc updates for the typo-preflight guard + the cancelSeries
  // bugfix reference the typo path by literal string (so future
  // agents reading the docs know what to look for + what to fix).
  'docs/INDEX.md',
  'docs/M3.5-FIELD-OPS.md',
  'docs/FUTURE-WORK.md',
  // The v2 M5 Stripe Connect MVP lock-in test (added 2026-08-25)
  // references the bare typo in a comment that documents the typo-
  // preflight guard's existing allowlist behavior. Same anti-example
  // pattern as the AGENTS.md entry above.
  'app/src/__tests__/v2-m5-stripe-connect-mvp.test.ts',
]);
const searchRoot = repoRoot || pwd;
try {
  const grepOut = execSync(
    `grep -rIl --exclude-dir=node_modules --exclude-dir=.git --exclude-dir=.wrangler --exclude-dir=dist --exclude-dir=.cache ${TYPO_WORD} .`,
    { cwd: searchRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  ).trim();
  if (grepOut) {
    const offenders = grepOut.split('\n').filter(Boolean).map((p) => p.replace(/^\.\//, ''));
    const bad = offenders.filter((f) => !ALLOWED_FILES.has(f));
    if (bad.length > 0) {
      errors.push(`[4] Bare "${TYPO_WORD}" reference in: ${bad.join(', ')}`);
    }
  }
} catch (e) {
  // grep returns 1 when no matches — that's the success case.
  if (e.status !== 1) {
    errors.push(`[4] grep failed: ${e.message}`);
  }
}

// ─── Check 5: git status paths ───────────────────────────────────
try {
  const statusOut = execSync('git status --porcelain', {
    cwd: repoRoot || pwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
  if (statusOut.includes(TYPO_WORD)) {
    errors.push(`[5] git status output contains "${TYPO_WORD}":\n${statusOut}`);
  }
} catch {
  // not in a repo — skip
}

// ─── Check 6: repo root sanity ───────────────────────────────────
// This used to assert the checkout lived at one absolute path on the
// author's machine. That is not portable: a fresh clone, a CI runner,
// or any other contributor's checkout would fail the build on a path
// mismatch, which is noise rather than signal. The property that
// actually matters — that no path involved contains the typo — is
// already covered by checks 1, 4 and 5, so this check now only
// verifies that the repo root could be resolved at all.
if (!repoRoot) {
  errors.push(
    '[6] Could not resolve the repository root (git rev-parse --show-toplevel failed).',
  );
}

// ─── Report ───────────────────────────────────────────────────────
if (errors.length > 0) {
  console.error('');
  console.error('═'.repeat(72));
  console.error(`TIDY TYPO PREFLIGHT FAILED — ${errors.length} check(s) flagged:`);
  console.error('═'.repeat(72));
  for (const e of errors) {
    console.error('  ' + e);
  }
  console.error('');
  console.error(`The brand is spelled m-o-p-h-e-u-s (h is the 4th letter).`);
  console.error(`Common typo: m-o-t-h-e-u-s (h/o swapped). NEVER use that.`);
  console.error('');
  console.error(`Fix:`);
  console.error(`  - cd to the repository root`);
  console.error(`  - replace any "motheus" reference in code/docs with "tidy"`);
  console.error('');
  process.exit(1);
}

// All checks passed.
console.log('✓ typo preflight OK');
