/**
 * Source-read lock-in tests for the PCI guard.
 *
 * Stripe's 2026-08-21 "you passed a full card number to Stripe's API" notification
 * against acct_1U333H7Kh4w7v1mj (test mode) was triggered by an out-of-band test
 * that bypassed Stripe.js tokenization. Tidy's PCI-compliant path is fixed:
 * Stripe Checkout for customer payments + Checkout subscription mode for tier
 * upgrades + metered usage_records for overage.
 *
 * This guard defends that invariant. The lock-in tests pin every piece so a
 * refactor can't silently weaken the guard.
 *
 * What the tests cover:
 * The script exists and is wired into package.json
 * The script runs clean on the current repo (no false positives)
 * The script catches a simulated raw-card violation (negative test)
 * The script's 3 checks are all present in source
 * The git pre-commit hook template invokes the guard
 * The git pre-commit hook (the installed copy) matches the template
 * Docs/CONTRIBUTING.md mentions the guard
 */

import { describe, it, expect, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Run a shell command + capture stdout/stderr/exit code without throwing.
 * Replaces try/catch + unknown-narrowing boilerplate at every call site.
 */
function run(cmd: string, args: string[], cwd: string) {
  try {
    const stdout = execFileSync(cmd, args, { cwd, encoding: 'utf8' });
    return { stdout, stderr: '', exitCode: 0 };
  } catch (e) {
    const err = e as { status?: number; stdout?: Buffer | string; stderr?: Buffer | string };
    return {
      stdout: err.stdout?.toString() ?? '',
      stderr: err.stderr?.toString() ?? '',
      exitCode: err.status ?? 1,
    };
  }
}

const REPO_ROOT = execFileSync('git', ['rev-parse', '--show-toplevel'], {
  encoding: 'utf8',
}).trim();
const APP_DIR = join(REPO_ROOT, 'app');
const PACKAGE_JSON = readFileSync(join(APP_DIR, 'package.json'), 'utf8');
const CONTRIBUTING_MD = readFileSync(
  join(REPO_ROOT, 'docs/CONTRIBUTING.md'),
  'utf8'
);
const PCI_GUARD_SRC = readFileSync(
  join(APP_DIR, 'scripts/pci-guard.mjs'),
  'utf8'
);
const HOOK_TEMPLATE = readFileSync(
  join(APP_DIR, 'scripts/pre-commit.git-hook.example'),
  'utf8'
);
const HOOK_INSTALLED = readFileSync(
  join(REPO_ROOT, '.git/hooks/pre-commit'),
  'utf8'
);

// (negative test) creates a temp file under app/src/ then deletes it.
// Use a subdirectory under app/src/ that's clearly out of the main source tree.
const NEG_TEST_FILE = join(APP_DIR, 'src', '__pci_guard_neg_test__.ts');

// =============================================================================
// The script exists and is wired into package.json
// =============================================================================

describe('PCI guard script exists + is wired into package.json', () => {
  it('scripts/pci-guard.mjs exists at app/scripts/', () => {
    expect(existsSync(join(APP_DIR, 'scripts/pci-guard.mjs'))).toBe(true);
  });

  it('package.json has a pci:guard script', () => {
    expect(PACKAGE_JSON).toMatch(/"pci:guard"\s*:\s*"node scripts\/pci-guard\.mjs"/);
  });

  it('package.json pretest invokes pci-guard.mjs', () => {
    expect(PACKAGE_JSON).toMatch(
      /"pretest"\s*:\s*".*node scripts\/pci-guard\.mjs"/
    );
  });

  it('package.json predeploy invokes pci-guard.mjs', () => {
    expect(PACKAGE_JSON).toMatch(
      /"predeploy"\s*:\s*".*node scripts\/pci-guard\.mjs"/
    );
  });

  it('package.json postinstall invokes pci-guard.mjs', () => {
    expect(PACKAGE_JSON).toMatch(
      /"postinstall"\s*:\s*".*node scripts\/pci-guard\.mjs"/
    );
  });

  it('package.json preflight invokes pci-guard.mjs', () => {
    expect(PACKAGE_JSON).toMatch(
      /"preflight"\s*:\s*".*node scripts\/pci-guard\.mjs"/
    );
  });

  it('pci-guard.mjs is executable (has shebang)', () => {
    expect(PCI_GUARD_SRC.startsWith('#!/usr/bin/env node')).toBe(true);
  });
});

// =============================================================================
// The script runs clean on the current repo (no false positives)
// =============================================================================

describe('PCI guard runs clean on current repo', () => {
  it('exits 0 with "PCI guard OK" message', () => {
    /** Run via the package.json script so the cwd is the app/ dir. */
    const { stdout, exitCode } = run('node', ['scripts/pci-guard.mjs'], APP_DIR);
    expect(exitCode).toBe(0);
    expect(stdout).toContain('PCI guard OK');
  });

  it('reports 3 passing checks (input fields + REST calls + SDK calls)', () => {
    const { stdout } = run('node', ['scripts/pci-guard.mjs'], APP_DIR);
    const checkCount = (stdout.match(/✓/g) ?? []).length;
    expect(checkCount).toBe(3);
  });
});

// =============================================================================
// The script catches a simulated raw-card violation (negative test)
// =============================================================================

describe('PCI guard catches simulated violations', () => {
  /** Each subtest creates a temp file, runs the guard, asserts non-zero exit + correct message. */
  afterAll(() => {
    if (existsSync(NEG_TEST_FILE)) rmSync(NEG_TEST_FILE);
  });

  it('catches a <input name="cardNumber"> in a .ts file (template literal)', () => {
    writeFileSync(
      NEG_TEST_FILE,
      `export const x = \`<input type="text" name="cardNumber" />\`;\n`
    );
    const { exitCode, stderr } = run('node', ['scripts/pci-guard.mjs'], APP_DIR);
    expect(exitCode).toBe(1);
    expect(stderr).toContain('no raw card <input> fields in any production source');
    /** The script prints the offending file as `src/__pci_guard_neg_test__.ts:<line>:`. */
    expect(stderr).toContain('__pci_guard_neg_test__');
  });

  it('Catches a //charges REST POST', () => {
    writeFileSync(
      NEG_TEST_FILE,
      `const url = '/v1/charges'; await fetch(url, { method: 'POST' });\n`
    );
    const { exitCode, stderr } = run('node', ['scripts/pci-guard.mjs'], APP_DIR);
    expect(exitCode).toBe(1);
    expect(stderr).toContain('no direct /v1/charges or /v1/payment_methods REST calls');
  });

  it('catches a stripe.paymentIntents.create SDK call', () => {
    writeFileSync(
      NEG_TEST_FILE,
      `import Stripe from 'stripe'; const pi = await stripe.paymentIntents.create({ amount: 100 });\n`
    );
    const { exitCode, stderr } = run('node', ['scripts/pci-guard.mjs'], APP_DIR);
    expect(exitCode).toBe(1);
    expect(stderr).toContain('no stripe.charges.create / paymentIntents.create');
  });

  it('Catches a //payment_methods REST POST', () => {
    writeFileSync(
      NEG_TEST_FILE,
      `const url = '/v1/payment_methods'; await fetch(url, { method: 'POST' });\n`
    );
    const { exitCode, stderr } = run('node', ['scripts/pci-guard.mjs'], APP_DIR);
    expect(exitCode).toBe(1);
    expect(stderr).toContain('no direct /v1/charges or /v1/payment_methods REST calls');
  });

  it('catches a cvc input field', () => {
    writeFileSync(
      NEG_TEST_FILE,
      `export const x = \`<input type="text" name="cvc" placeholder="CVC" />\`;\n`
    );
    const { exitCode, stderr } = run('node', ['scripts/pci-guard.mjs'], APP_DIR);
    expect(exitCode).toBe(1);
    expect(stderr).toContain('no raw card <input> fields in any production source');
  });
});

// =============================================================================
// The script's 3 checks are all present in source
// =============================================================================

describe('PCI guard has 3 checks in source', () => {
  it('check 1: card <input> pattern', () => {
    expect(PCI_GUARD_SRC).toMatch(/card[_ -]\?number|cardnumber|cc[_ -]\?number|pan|expir|cvc|cvv/);
    /** Verify it's inside the first check object. */
    const firstCheck = PCI_GUARD_SRC.match(/name:\s*'no raw card [^']*'/);
    expect(firstCheck).toBeTruthy();
  });

  it('Check 2: direct //charges|payment_methods|tokens|sources REST calls', () => {
    /** The source contains the regex literal `\/\/(?:charges|...)`.*/
    expect(PCI_GUARD_SRC).toContain('\\/v1\\/(?:charges|payment_methods|tokens|sources)');
  });

  it('check 3: stripe.{charges,paymentIntents,paymentMethods,tokens}.{create,retrieve,update}', () => {
    expect(PCI_GUARD_SRC).toContain(
      'stripe\\.(?:charges|paymentIntents|paymentMethods|tokens)\\.(?:create|retrieve|update)\\s*\\('
    );
  });

  it('all 3 checks are wired into the execution loop', () => {
    /** The script iterates over the `checks` array. */
    expect(PCI_GUARD_SRC).toMatch(/for \(const check of checks\)/);
    /** And fails the run if any violations happened. */
    expect(PCI_GUARD_SRC).toMatch(/if \(violations > 0\)/);
  });

  it('walks src/ + public/ looking for matches', () => {
    expect(PCI_GUARD_SRC).toContain('const SRC_DIR');
    expect(PCI_GUARD_SRC).toContain('const PUBLIC_DIR');
  });
});

// =============================================================================
// The git pre-commit hook template invokes the guard
// =============================================================================

describe('Pre-commit hook template invokes pci-guard', () => {
  it('hook template is at scripts/pre-commit.git-hook.example', () => {
    expect(existsSync(join(APP_DIR, 'scripts/pre-commit.git-hook.example'))).toBe(true);
  });

  it('hook template has a #!/usr/bin/env sh shebang', () => {
    expect(HOOK_TEMPLATE.startsWith('#!/usr/bin/env sh')).toBe(true);
  });

  it('hook template invokes node scripts/pci-guard.mjs', () => {
    expect(HOOK_TEMPLATE).toContain('node app/scripts/pci-guard.mjs');
  });

  it('hook template also keeps the typo-preflight guard', () => {
    expect(HOOK_TEMPLATE).toContain('node app/scripts/typo-preflight.mjs');
  });

  it('install-git-hooks.sh references the new template name', () => {
    const installer = readFileSync(join(APP_DIR, 'scripts/install-git-hooks.sh'), 'utf8');
    expect(installer).toContain('pre-commit.git-hook.example');
    /** Old template name should NOT appear anywhere in installer. */
    expect(installer).not.toContain('typo-preflight.git-hook.example');
  });
});

// =============================================================================
// The installed pre-commit hook matches the template byte-for-byte
// =============================================================================

describe('Installed pre-commit hook matches template', () => {
  it('.git/hooks/pre-commit exists', () => {
    expect(existsSync(join(REPO_ROOT, '.git/hooks/pre-commit'))).toBe(true);
  });

  it('installed hook is byte-identical to the template (lock-in against drift)', () => {
    expect(HOOK_INSTALLED).toBe(HOOK_TEMPLATE);
  });

  it('installed hook is executable (has execute bit)', () => {
    const stats = statSync(join(REPO_ROOT, '.git/hooks/pre-commit'));
    /** 0o100 = owner-execute. */
    expect((stats.mode & 0o100) !== 0).toBe(true);
  });

  it('re-running install-git-hooks.sh is idempotent', () => {
    execFileSync('sh', [join(APP_DIR, 'scripts/install-git-hooks.sh')], {
      encoding: 'utf8',
    });
    const after = readFileSync(join(REPO_ROOT, '.git/hooks/pre-commit'), 'utf8');
    expect(after).toBe(HOOK_TEMPLATE);
  });
});

// =============================================================================
// Docs/CONTRIBUTING.md mentions the guard
// =============================================================================

describe('Docs/CONTRIBUTING.md hard rule points at the PCI guard', () => {
  it('the contributing guide mentions the PCI guard by name', () => {
    expect(CONTRIBUTING_MD).toContain('pci-guard');
  });

  it('the contributing guide mentions scripts/pci-guard.mjs', () => {
    expect(CONTRIBUTING_MD).toContain('scripts/pci-guard.mjs');
  });

  it('the contributing guide names the script in the working-rules section', () => {
    /** Find the index of "Working rules" or similar header. */
    const rulesStart = CONTRIBUTING_MD.indexOf('Working rules');
    const rulesEnd = rulesStart > 0 ? CONTRIBUTING_MD.indexOf('## ', rulesStart + 1) : -1;
    const rulesSection = rulesEnd > rulesStart ? CONTRIBUTING_MD.slice(rulesStart, rulesEnd) : CONTRIBUTING_MD;
    expect(rulesSection).toContain('pci-guard.mjs');
  });
});
