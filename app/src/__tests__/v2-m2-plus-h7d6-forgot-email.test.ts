/**
 * Tests for v2 M2+ H7d.6 (2026-08-16) — "I forgot my email"
 * recovery on /portal/login.
 *
 * Per DB-HARDEN.md §7.13 (H7d plan) + §7.12 gap #7:
 *   H7d.6 adds a small "I forgot my email" disclosure
 *   below the email input. The disclosure explains that
 *   the email the customer signs in with is the one
 *   their operator has on file — the customer should
 *   reach out to their operator directly. The operator
 *   can reset the email from the customer popup (per the
 *   H7b design that excluded a customer-facing recovery
 *   flow).
 *
 * H7d.6 test scope (~3 new tests, target 1412 -> 1415):
 *   - 1 source-read on portal.ts: the "I forgot my email"
 *     disclosure renders below the email input
 *   - 1 source-read on portal-render.ts: the .forgot-email
 *     CSS exists
 *   - 1 source-read on DB-HARDEN.md: §7.13.6 H7d.6 closeout
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');
const PORTAL_TS = readFileSync(join(APP_DIR, 'src/routes/portal.ts'), 'utf-8');
const PORTAL_RENDER_TS = readFileSync(
  join(APP_DIR, 'src/lib/portal-render.ts'),
  'utf-8'
);
const DB_HARDEN_MD = readFileSync(
  join(APP_DIR, '..', 'docs/archive/2026-08-closed-sessions/DB-HARDEN.md'),
  'utf-8'
);

describe('v2 M2+ H7d.6 — "I forgot my email" recovery on /portal/login (2026-08-16)', () => {
  // ------------------------------------------------------------------
  // §1. portal.ts — the "I forgot my email" disclosure renders
  // ------------------------------------------------------------------
  describe('portal.ts — the "I forgot my email" disclosure renders', () => {
    it('renderLoginPage renders a <details> with "I forgot my email" + the operator-contact body', () => {
      // The disclosure.
      expect(PORTAL_TS).toMatch(/<div class="forgot-email">/);
      expect(PORTAL_TS).toMatch(/<summary>I forgot my email<\/summary>/);
      // The body explains the customer should reach out
      // to the operator (the operator has the email on
      // file + can reset it from the customer popup).
      expect(PORTAL_TS).toMatch(
        /The email you sign in with is the one your operator has on file for you/
      );
      expect(PORTAL_TS).toMatch(
        /Reach out to your operator directly/
      );
    });
  });

  // ------------------------------------------------------------------
  // §2. portal-render.ts — the .forgot-email CSS
  // ------------------------------------------------------------------
  describe('portal-render.ts — the .forgot-email CSS', () => {
    it('exports the .forgot-email + .forgot-email summary + .forgot-email details[open] styles', () => {
      // The class.
      expect(PORTAL_RENDER_TS).toMatch(/\.forgot-email\s*\{/);
      // The summary cursor.
      expect(PORTAL_RENDER_TS).toMatch(/\.forgot-email summary\s*\{/);
      // The open state (the arrow rotates when expanded).
      expect(PORTAL_RENDER_TS).toMatch(/\.forgot-email details\[open\]/);
    });
  });

  // ------------------------------------------------------------------
  // §3. DB-HARDEN.md — the §7.13.6 H7d.6 closeout
  // ------------------------------------------------------------------
  describe('DB-HARDEN.md — the §7.13.6 H7d.6 closeout', () => {
    it('has the §7.13.6 H7d.6 closeout + mentions the forgot-email disclosure + the operator-contact flow', () => {
      // The closeout section header.
      expect(DB_HARDEN_MD).toMatch(
        /### 7\.13\.6 H7d\.6[\s\S]*?SHIPPED 2026-08-16/,
      );
      // The closeout mentions the disclosure.
      expect(DB_HARDEN_MD).toMatch(/forgot.{0,20}email|forgotEmail/i);
      // The closeout mentions the operator-contact flow.
      expect(DB_HARDEN_MD).toMatch(/operator.{0,40}contact|contact.{0,40}operator/i);
    });
  });
});
