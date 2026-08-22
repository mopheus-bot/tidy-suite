#!/usr/bin/env node
/**
 * PCI guard — fail loud if any production source ships raw card data.
 *
 * Stripe's "you passed a customer's full credit card number to Stripe's API"
 * notification (received 2026-08-21 against acct_1U333H7Kh4w7v1mj in TEST mode)
 * was triggered by an out-of-band test that bypassed Stripe.js tokenization.
 *
 * Tidy's PCI-compliant path is fixed:
 *   - Customer payments: Stripe Checkout (hosted page) — `pay.ts` redirects to
 *     `checkout.stripe.com`; the card is collected by Stripe, never by Tidy.
 *   - Subscriptions: Stripe Checkout subscription mode (`stripe-subscriptions.ts`).
 *   - Metered billing: Stripe usage_records (no card data at all).
 *
 * This guard defends that invariant. Any future PR that:
 *   - Adds a `<input>` with `name="card"` / `name="cardnumber"` etc.
 *   - POSTs directly to `/v1/charges` / `/v1/payment_methods` (bypassing Checkout)
 *   - Adds `stripe.charges.create` / `stripe.paymentIntents.create` / `stripe.tokens.create`
 *     calls
 *
 * ...fails CI and the git pre-commit hook. The CI guard is the source of truth;
 * the git hook is the local safety net.
 *
 * Allowlist: this script + its test file are the only files that intentionally
 * reference these strings (for the negative assertions).
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';

const REPO_ROOT = execFileSync('git', ['rev-parse', '--show-toplevel'], {
  encoding: 'utf8',
}).trim();
const APP_DIR = join(REPO_ROOT, 'app');
const SRC_DIR = join(APP_DIR, 'src');
const PUBLIC_DIR = join(APP_DIR, 'public');

const checks = [
  {
    name: 'no raw card <input> fields in any production source',
    /**
     * Pattern matches HTML inputs that LOOK like they collect raw card data.
     * The name attribute is the strongest signal (it's what gets POSTed).
     */
    pattern:
      /<(?:input|textarea)[^>]*\b(?:name|id|placeholder|aria-label)\s*=\s*["'][^"']*\b(?:card[_ -]?number|cardnumber|cc[_ -]?number|ccnumber|pan|expir\w*|cvc|cvv|card[_ -]?code)\b/i,
    /** Walk src/ (TypeScript template literals) + public/ (static HTML). */
    dirs: [SRC_DIR, PUBLIC_DIR],
    /** .ts files can carry inline HTML in template literals — still scanned. */
    exts: new Set(['.ts', '.tsx', '.html']),
  },
  {
    name: 'no direct /v1/charges or /v1/payment_methods REST calls',
    /**
     * The only Stripe REST endpoints Tidy's Worker calls are
     * /v1/checkout/sessions, /v1/customers, /v1/subscriptions,
     * /v1/subscription_items/{si}/usage_records. Direct charges or
     * payment_methods calls would mean we're collecting card data
     * on the server instead of using Checkout.
     */
    pattern: /['"`]\/v1\/(?:charges|payment_methods|tokens|sources)(?:\/|\b|`)['"`]/,
    dirs: [SRC_DIR],
    exts: new Set(['.ts', '.tsx']),
  },
  {
    name: 'no stripe.charges.create / paymentIntents.create / tokens.create SDK calls',
    pattern:
      /\bstripe\.(?:charges|paymentIntents|paymentMethods|tokens)\.(?:create|retrieve|update)\s*\(/,
    dirs: [SRC_DIR],
    exts: new Set(['.ts', '.tsx']),
  },
];

const EXCLUDE_DIRS = new Set(['node_modules', '__tests__', 'dist', '.wrangler']);
const EXCLUDE_FILES = new Set(['pci-guard.mjs']);

/** Walk a directory recursively and yield (path, content) for matching files. */
function* walk(dir, exts) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir)) {
    if (EXCLUDE_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      yield* walk(full, exts);
    } else if (st.isFile() && exts.has(extname(full))) {
      if (EXCLUDE_FILES.has(entry)) continue;
      const rel = relative(APP_DIR, full);
      // Skip __tests__ anywhere + .test. files
      if (rel.includes('__tests__') || /\.test\.[mc]?[jt]sx?$/.test(rel)) continue;
      yield [full, readFileSync(full, 'utf8')];
    }
  }
}

let violations = 0;

for (const check of checks) {
  const hits = [];
  for (const dir of check.dirs) {
    if (!existsSync(dir)) continue;
    for (const [filePath, content] of walk(dir, check.exts)) {
      const lines = content.split('\n');
      for (let i = 0; i < lines.length; i++) {
        if (check.pattern.test(lines[i])) {
          hits.push({ file: relative(APP_DIR, filePath), line: i + 1, text: lines[i].trim() });
        }
      }
    }
  }

  if (hits.length === 0) {
    console.log(`✓ ${check.name}`);
  } else {
    violations += 1;
    console.error(`✗ ${check.name}`);
    console.error('');
    for (const hit of hits.slice(0, 20)) {
      console.error(`  ${hit.file}:${hit.line}: ${hit.text.slice(0, 120)}`);
    }
    if (hits.length > 20) {
      console.error(`  ... and ${hits.length - 20} more`);
    }
    console.error('');
    console.error(
      '  Fix: route card collection through Stripe Checkout (https://stripe.com/docs/payments/checkout)' +
        ' — never collect raw card numbers on the server. PCI DSS req. 3.2 forbids it.'
    );
    console.error('');
  }
}

if (violations > 0) {
  console.error(`\nPCI guard FAILED — ${violations} violation(s). See above.`);
  process.exit(1);
}

console.log('\nPCI guard OK — no raw card handling detected.');
