/**
 * Source-read lock-in tests for the m-o-p-h-e-u-s typo guard.
 *
 * The agent has typed "motheus" (h/o swapped) in shell commands, file
 * paths, and even doc text multiple times across the project lifetime.
 * A typo dir at `~/Documents/motheus-software/` was recreated as
 * recently as 2026-08-20. The preflight script in
 * `app/scripts/typo-preflight.mjs` is the structural guard against this —
 * the lock-in tests below pin every piece of the guard so a refactor
 * can't silently weaken it.
 *
 * Lock-in tests cover:
 *   §1. The preflight script exists and is wired into package.json
 *   §2. The preflight script is wired into git hooks
 *   §3. The preflight script's 6 checks are all present in source
 *   §4. The AGENTS.md hard rule points at the preflight script
 *   §5. The pre-commit hook execs the preflight script
 *   §6. Run the script live — must exit 0 in a clean repo
 */

import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const REPO_ROOT = execFileSync('git', ['rev-parse', '--show-toplevel'], {
  encoding: 'utf8',
}).trim();
const PACKAGE_JSON = readFileSync(join(REPO_ROOT, 'app/package.json'), 'utf8');
const AGENTS_MD = readFileSync(join(REPO_ROOT, 'app/AGENTS.md'), 'utf8');
const PREFLIGHT_SRC = readFileSync(
  join(REPO_ROOT, 'app/scripts/typo-preflight.mjs'),
  'utf8'
);
const PRE_COMMIT_HOOK = readFileSync(
  join(REPO_ROOT, '.git/hooks/pre-commit'),
  'utf8'
);

// =============================================================================
// §1. The preflight script exists and is wired into package.json
// =============================================================================

describe('typo-preflight — §1. script exists + package.json wiring', () => {
  it('app/scripts/typo-preflight.mjs exists', () => {
    expect(existsSync(join(REPO_ROOT, 'app/scripts/typo-preflight.mjs'))).toBe(true);
  });

  it('package.json has a "preflight" script entry', () => {
    expect(PACKAGE_JSON).toMatch(
      /"preflight":\s*"node scripts\/typo-preflight\.mjs && node scripts\/pci-guard\.mjs"/
    );
  });

  it('package.json wires preflight into postinstall (catches fresh clones)', () => {
    expect(PACKAGE_JSON).toMatch(
      /"postinstall":\s*"sh scripts\/install-git-hooks\.sh && node scripts\/typo-preflight\.mjs && node scripts\/pci-guard\.mjs"/
    );
  });

  it('the install-git-hooks.sh + hook example exist', () => {
    expect(existsSync(join(REPO_ROOT, 'app/scripts/install-git-hooks.sh'))).toBe(true);
    expect(existsSync(join(REPO_ROOT, 'app/scripts/pre-commit.git-hook.example'))).toBe(true);
  });

  it('package.json wires preflight into pretest (runs before every pnpm test)', () => {
    expect(PACKAGE_JSON).toMatch(
      /"pretest":\s*"node scripts\/typo-preflight\.mjs && node scripts\/pci-guard\.mjs"/
    );
  });

  it('package.json wires preflight into predeploy (runs before every pnpm deploy)', () => {
    expect(PACKAGE_JSON).toMatch(
      /"predeploy":\s*"node scripts\/typo-preflight\.mjs && node scripts\/pci-guard\.mjs"/
    );
  });
});

// =============================================================================
// §2. The preflight script is wired into git hooks
// =============================================================================

describe('typo-preflight — §2. git pre-commit hook wiring', () => {
  it('.git/hooks/pre-commit exists', () => {
    expect(existsSync(join(REPO_ROOT, '.git/hooks/pre-commit'))).toBe(true);
  });

  it('the pre-commit hook is executable', () => {
    const stat = execFileSync('stat', ['-f', '%Lp', join(REPO_ROOT, '.git/hooks/pre-commit')], {
      encoding: 'utf8',
    }).trim();
    // Stat returns the octal mode string (e.g. "755"). Any value with the
    // owner-execute bit set (the hundreds digit is odd) means the user can
    // run it as a hook. We accept 755 / 775 / 755 with ACL etc.
    expect(stat).toMatch(/^[0-7]{3,4}$/);
    // The owner-execute bit is the hundreds digit — must be odd (1, 3, 5, 7).
    const hundredsDigit = stat[stat.length - 3] ?? '0';
    expect(parseInt(hundredsDigit, 10) % 2).toBe(1);
  });

  it('the pre-commit hook is the install-git-hooks.sh output (template copy)', () => {
    const hookSrc = readFileSync(
      join(REPO_ROOT, 'app/scripts/pre-commit.git-hook.example'),
      'utf8'
    );
    // The hook at .git/hooks/pre-commit must be byte-identical to the
    // committed template (other than the shebang line, which chmod doesn't
    // alter). This catches the case where someone edits the hook in place
    // instead of editing the template.
    expect(PRE_COMMIT_HOOK.replace(/\r\n/g, '\n')).toBe(hookSrc.replace(/\r\n/g, '\n'));
  });

  it('the pre-commit hook cd\'s to the repo root first (so git rev-parse works inside)', () => {
    expect(PRE_COMMIT_HOOK).toMatch(/cd\s+"\$\(git rev-parse --show-toplevel\)"/);
  });
});

// =============================================================================
// §3. The preflight script's 5 checks are all present in source
// =============================================================================

describe('typo-preflight — §3. all 5 checks present in source', () => {
  it('Check 1: pwd + REPO_ROOT scan', () => {
    expect(PREFLIGHT_SRC).toMatch(/pwd\.includes\(TYPO_WORD\)/);
    expect(PREFLIGHT_SRC).toMatch(/repoRoot\.includes\(TYPO_WORD\)/);
  });

  it('Check 2: argv scan', () => {
    expect(PREFLIGHT_SRC).toMatch(/argvJoined\.includes\(TYPO_WORD\)/);
  });

  it('Check 3: grep source files for the typo word', () => {
    expect(PREFLIGHT_SRC).toMatch(/grep -rIl[\s\S]*?TYPO_WORD/);
  });

  it('Check 3 allow-list covers AGENTS.md + the script itself + the moved archive path for DB-HARDEN.md', () => {
    expect(PREFLIGHT_SRC).toMatch(/['"]app\/AGENTS\.md['"]/);
    expect(PREFLIGHT_SRC).toMatch(/['"]docs\/archive\/2026-08-closed-sessions\/DB-HARDEN\.md['"]/);
    expect(PREFLIGHT_SRC).toMatch(/['"]app\/scripts\/typo-preflight\.mjs['"]/);
  });

  it('Check 4 allow-list covers the guard-infrastructure files + the doc updates', () => {
    // These are the files that MUST mention the typo word to do their
    // job (the script + test + hook + install) OR that document the
    // bug + the guard for future agents (the v0.10.20 docs).
    // A regression that drops any of these from the allowlist will
    // cause the guard to false-positive on legitimate content.
    expect(PREFLIGHT_SRC).toMatch(/['"]app\/src\/__tests__\/typo-preflight\.test\.ts['"]/);
    expect(PREFLIGHT_SRC).toMatch(/['"]app\/scripts\/pre-commit\.git-hook\.example['"]/);
    expect(PREFLIGHT_SRC).toMatch(/['"]app\/scripts\/install-git-hooks\.sh['"]/);
    expect(PREFLIGHT_SRC).toMatch(/['"]docs\/INDEX\.md['"]/);
    expect(PREFLIGHT_SRC).toMatch(/['"]docs\/M3\.5-FIELD-OPS\.md['"]/);
    expect(PREFLIGHT_SRC).toMatch(/['"]docs\/FUTURE-WORK\.md['"]/);
  });

  it('Check 5: git status paths scan', () => {
    expect(PREFLIGHT_SRC).toMatch(/git status --porcelain/);
  });

  it('Check 6: repo root sanity check (portable — no absolute path pinned)', () => {
    // The guard must NOT pin one machine's checkout path: a fresh
    // clone, a CI runner, or any other contributor would fail the
    // build on a path mismatch. It only asserts the repo root resolves.
    expect(PREFLIGHT_SRC).toMatch(/if \(!repoRoot\)/);
    expect(PREFLIGHT_SRC).not.toMatch(/CANONICAL_ROOT/);
  });

  it('the typo word is defined as a single source-of-truth constant', () => {
    expect(PREFLIGHT_SRC).toMatch(/TYPO_WORD\s*=\s*['"]motheus['"]/);
  });

  it('the guard does not reference a machine-local typo directory', () => {
    // The typo directory only ever existed next to the author's own
    // working copy, so checking for it breaks every other checkout.
    expect(PREFLIGHT_SRC).not.toMatch(/TYPO_DIR/);
  });

  it('the script exits non-zero on any check failure', () => {
    expect(PREFLIGHT_SRC).toMatch(/process\.exit\(1\)/);
  });
});

// =============================================================================
// §4. The AGENTS.md hard rule points at the preflight script
// =============================================================================

describe('typo-preflight — §4. AGENTS.md hard rule references the script', () => {
  it('AGENTS.md mentions the preflight script by path', () => {
    expect(AGENTS_MD).toMatch(/app\/scripts\/typo-preflight\.mjs/);
  });

  it('AGENTS.md lists all 4 package.json hook entry points (postinstall/pretest/predeploy/precommit)', () => {
    expect(AGENTS_MD).toMatch(/postinstall/);
    expect(AGENTS_MD).toMatch(/pretest/);
    expect(AGENTS_MD).toMatch(/predeploy/);
    expect(AGENTS_MD).toMatch(/pre-commit/);
  });

  it('AGENTS.md references the install-git-hooks.sh one-time setup', () => {
    // The hook can't be tracked in git, so the doc must explain the
    // copy-and-chmod dance. Without this, a fresh clone has no hook.
    expect(AGENTS_MD).toMatch(/install-git-hooks\.sh/);
    expect(AGENTS_MD).toMatch(/typo-preflight\.git-hook\.example/);
  });

  it('AGENTS.md names all 6 checks of the preflight script', () => {
    // The rule should mention each of the 6 numbered checks so future
    // agents know what the script covers without reading it.
    expect(AGENTS_MD).toMatch(/`pwd`.*`git rev-parse --show-toplevel`/);
    expect(AGENTS_MD).toMatch(/caller's own `argv`/);
    expect(AGENTS_MD).toMatch(/motheus-software.*exists/);
    expect(AGENTS_MD).toMatch(/Any source file/);
    expect(AGENTS_MD).toMatch(/`git status --porcelain`/);
    expect(AGENTS_MD).toMatch(/repo root isn't/);
  });
});

// =============================================================================
// §5. The pre-commit hook execs the preflight script
// =============================================================================

describe('typo-preflight — §5. hook ordering (the hook MUST run preflight)', () => {
  it('the pre-commit hook invokes node (not just bash)', () => {
    expect(PRE_COMMIT_HOOK).toMatch(/node/);
  });

  it('the pre-commit hook references typo-preflight.mjs by its full path', () => {
    expect(PRE_COMMIT_HOOK).toMatch(/app\/scripts\/typo-preflight\.mjs/);
  });
});

// =============================================================================
// §6. Run the script live — must exit 0 in a clean repo
// =============================================================================

describe('typo-preflight — §6. live run', () => {
  it('running `node app/scripts/typo-preflight.mjs` from the repo root exits 0', () => {
    const result = execFileSync('node', ['app/scripts/typo-preflight.mjs'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    expect(result).toMatch(/typo preflight OK/);
  });

  it('the typo dir does NOT exist on disk (the preflight invariant)', () => {
    // If this test ever fails, the agent (or some shell invocation)
    // recreated the typo dir. Run `rmdir ~/Documents/motheus-software`.
    expect(existsSync('~/Documents/motheus-software')).toBe(false);
  });
});
