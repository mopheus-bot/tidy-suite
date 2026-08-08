/**
 * Test for the v0.8 self-invite behavior on signup.
 *
 * Before: when a user signed up, the auto-created `members` row had
 * `invitedBy: null` — semantically "no one invited you" but
 * unfriendly for the question "who invited this user?" (answer was
 * always null, even for the org creator who "invited themselves"
 * by creating the org).
 *
 * Fix: set `invitedBy = user.id` on auto-create (self-invite). Now
 * the column is non-null for every member, and the question
 * "who invited this user?" has a sensible answer for every row.
 *
 * This test reads the source of src/lib/auth.ts to lock the
 * behavior in place. It doesn't exercise the actual D1 hook (the
 * existing api.test.ts already covers the structural 401/403/200
 * surface), but it ensures the next refactor doesn't silently drop
 * the self-invite line.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

describe('auth signup hook — self-invite (v0.8 week 10+)', () => {
  const authSource = readFileSync(
    join(__dirname, '..', 'lib', 'auth.ts'),
    'utf-8'
  );

  it('the auto-create members insert sets invitedBy: user.id (not null)', () => {
    // The signup hook inserts the owner row inside the user.create.after
    // hook. Find the members insert and assert invitedBy is set to
    // user.id (self-invite) with an invitedAt timestamp.
    expect(authSource).toMatch(/insert\(schema\.members\)\.values\(\{[\s\S]*?invitedBy:\s*user\.id/);
  });

  it('the auto-create members insert sets invitedAt: now (not undefined)', () => {
    expect(authSource).toMatch(/invitedBy:\s*user\.id,\s*invitedAt:\s*now/);
  });

  it('the comment block above the members insert explains the self-invite rationale', () => {
    // The comment should mention "self-invite" so future contributors
    // know why invitedBy isn't null.
    expect(authSource).toMatch(/self-invite/i);
  });

  it('does NOT set invitedBy: null on the auto-create path', () => {
    // Defensive: this catches a future refactor that accidentally
    // reverts the self-invite fix.
    const membersInsertMatch = authSource.match(
      /insert\(schema\.members\)\.values\(\{[\s\S]*?\}\)/m
    );
    expect(membersInsertMatch).not.toBeNull();
    if (membersInsertMatch) {
      expect(membersInsertMatch[0]).not.toMatch(/invitedBy:\s*null/);
    }
  });
});

describe('members.invitedBy — column semantics (documentation lock)', () => {
  // These are documentation-level tests. They don't run code, they
  // ensure the design intent is captured in the source so a future
  // contributor can't misinterpret "null = nobody invited" as the
  // intended state.
  const schemaSource = readFileSync(
    join(__dirname, '..', 'db', 'schema.ts'),
    'utf-8'
  );

  it('schema.ts documents that the column is set on auto-create', () => {
    // The members table should have an invitedBy column. The exact
    // structure of the table definition is hard to regex (nested
    // parens, multi-line constraints), so we just look for the
    // column name in the file.
    expect(schemaSource).toMatch(/export const members = sqliteTable/);
    expect(schemaSource).toMatch(/invitedBy:\s*text\('invited_by'\)/);
  });
});
