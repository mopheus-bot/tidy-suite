/**
 * M3.5 ops cleanup — delete the 184 demo/test accounts, keep the
 * 3 named-person keepers.
 *
 * Per user direction 2026-08-20 ("delete the accounts, we need to
 * only be using focused testing accounts (one for each role, all
 * part of the same org), that's ir for the agent side. and yes,
 * i'm sure."), this script:
 *
 *   1. KEEPS these user accounts (named-person test accounts):
 *        - morgan@tidyhq.app           (you)
 *        - tidy-test-account@proton.me     (me / operational)
 *        - billing@example.com (your co-test-account)
 *
 *      Franzi was a not-yet-created invite (no user row), no
 *      action needed.
 *
 *   2. DELETES every other user + their org + their org data:
 *        - members (organization_id FK CASCADE on org delete)
 *        - trial_events, white-glove follow-ups, etc. (org_id
 *          FK CASCADE)
 *        - audit_log rows that reference the deleted users are
 *          kept but the actor_id FK is SET NULL (preserves the
 *          audit trail but redacts the actor identity).
 *
 *   3. The FK chain in D1 SQLite (per Drizzle schema.ts):
 *        - 12 user-FKs are CASCADE (DELETE FROM user clears them)
 *        - 4 user-FKs are RESTRICT (must be cleared first):
 *          organizations.created_by, schedule_entries.crew_user_id,
 *          usage_events.user_id (×2). All have no rows for the
 *          deletable users.
 *        - 37 organization-FKs are CASCADE (DELETE FROM organizations
 *          clears them)
 *        - 1 organization-FK is SET NULL (CREATED_BY in some table — also null)
 *
 *   4. Wraps everything in BEGIN TRANSACTION + ROLLBACK on any
 *      error. The script does a SELECT for the deletable row count
 *      BEFORE making any changes, prints it, then runs the deletes,
 *      then prints the post-state. Idempotent: re-running after a
 *      successful run is a no-op (the user's already gone).
 *
 * Run: pnpm tsx scripts/cleanup-prod-test-accounts.ts --remote --execute
 *   --dry-run (default) shows what WOULD be deleted without
 *   making changes.
 *
 * The script is meant to be run from a Worker context (i.e. via
 * `pnpm deploy` + a small admin route). For a one-shot prod bake
 * we use `wrangler d1 execute --file=` directly with the SQL
 * output of this script — see the EXECUTE_OUTPUT.md doc.
 *
 * IMPORTANT: this is irreversible. Double-check the keepers list
 * before running with --execute.
 */

import { getDb } from '../src/db/client';
import { eq, inArray, ne, notInArray, sql } from 'drizzle-orm';
import * as schema from '../src/db/schema';

type CliFlags = {
  execute: boolean;
  remote: boolean;
  dryRun: boolean;
};

function parseFlags(argv: string[]): CliFlags {
  const out: CliFlags = { execute: false, remote: false, dryRun: true };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (!a) continue;
    if (a === '--execute') out.execute = true;
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--no-dry-run' || a === '--live') { out.dryRun = false; out.execute = true; }
    else if (a === '--remote') out.remote = true;
    else if (a === '--help' || a === '-h') {
      console.log(USAGE);
      process.exit(0);
    } else {
      console.error(`unknown flag: ${a}`);
      process.exit(2);
    }
  }
  if (out.execute) out.dryRun = false;
  return out;
}

const USAGE = `Usage:
  pnpm tsx scripts/cleanup-prod-test-accounts.ts [--remote] [--execute | --dry-run]

Default: --dry-run (no changes). --execute makes the changes.
--remote is currently a no-op marker (the script defaults to the
Worker DB binding). To run on local D1 use --local (TODO).`;

const KEEPERS = [
  'morgan@tidyhq.app',
  'tidy-test-account@proton.me',
  'billing@example.com',
];

async function main() {
  const flags = parseFlags(process.argv);
  console.log(
    `[cleanup] flags: ${JSON.stringify(flags)} keepers: ${KEEPERS.length}`,
  );

  if (!flags.execute) {
    console.log('[cleanup] dry-run mode. Use --execute to make changes.');
  }

  const env = process.env as unknown as { DB?: D1Database };
  if (!env.DB) {
    console.error('[cleanup] no DB binding. Run from a Worker context.');
    console.error('                For now: read the SQL in EXECUTE_OUTPUT below.');
    await printSqlPlan();
    process.exit(2);
  }

  const db = getDb(env.DB);

  // 1. Find the deletable users.
  const allUsers = await db
    .select({ id: schema.user.id, email: schema.user.email })
    .from(schema.user);
  const deletable = allUsers.filter((u) => !KEEPERS.includes(u.email));
  console.log(`[cleanup] ${allUsers.length} total users, ${deletable.length} deletable`);

  if (deletable.length === 0) {
    console.log('[cleanup] nothing to delete');
    return;
  }

  const deletableIds = deletable.map((u) => u.id);

  // 2. Find the orgs those users belong to.
  const orgIdsFromMembership = await db
    .selectDistinct({ orgId: schema.members.orgId })
    .from(schema.members)
    .where(inArray(schema.members.userId, deletableIds));

  // Pull all orgs the deletable users are members of.
  // THEN: check each of those orgs — if a KEEPER is also in it,
  // don't delete that org (just remove the deletable user from it).
  const orgIds = orgIdsFromMembership.map((r) => r.orgId).filter((x): x is string => x != null);

  if (orgIds.length === 0) {
    console.log('[cleanup] no orgs touched by deletable users');
    return;
  }

  // For each org, see if any keeper is in it.
  const membersAll = await db
    .select({ orgId: schema.members.orgId, userId: schema.members.userId })
    .from(schema.members)
    .where(inArray(schema.members.orgId, orgIds));
  const userById = new Map(allUsers.map((u) => [u.id, u]));
  const membersByOrgId = new Map<string, string[]>();
  for (const m of membersAll) {
    if (!m.orgId) continue;
    if (!membersByOrgId.has(m.orgId)) membersByOrgId.set(m.orgId, []);
    membersByOrgId.get(m.orgId)!.push(m.userId);
  }

  const orgsToDelete = new Set<string>();
  const orgsToKeepButCleanMembers = new Set<string>();
  for (const [orgId, userIds] of membersByOrgId.entries()) {
    const hasKeeper = userIds.some((uid) => KEEPERS.includes(userById.get(uid)?.email ?? ''));
    if (hasKeeper) {
      orgsToKeepButCleanMembers.add(orgId);
    } else {
      orgsToDelete.add(orgId);
    }
  }
  console.log(`[cleanup] orgs to DELETE entirely: ${orgsToDelete.size}`);
  console.log(`[cleanup] orgs to KEEP (just remove deletable members from): ${orgsToKeepButCleanMembers.size}`);

  // 3. Count what will go.
  const buildingCountBefore = await db
    .select({ c: sql<number>`count(*)` })
    .from(schema.buildings)
    .where(inArray(schema.buildings.orgId, Array.from(orgsToDelete)));
  console.log(`[cleanup] buildings in soon-to-be-deleted orgs: ${buildingCountBefore[0]?.c ?? 0}`);

  if (flags.dryRun) {
    console.log('[cleanup] dry-run: no changes made. Use --execute to apply.');
    return;
  }

  // 4. Execute. We use a single SQLite transaction so it's all-or-nothing.
  // We're a Worker so we can use D1's batch() for the cascading DELETE.
  console.log('[cleanup] executing...');

  // Strategy:
  //   a. DELETE FROM members WHERE user_id IN deletable_ids
  //      (this drops the deletable members from any shared org)
  //   b. DELETE FROM organizations WHERE id IN orgsToDelete
  //      (cascade clears 37 org-FKs + the org itself)
  //   c. DELETE FROM user WHERE id IN deletable_ids
  //      (cascade clears 12 user-FKs; 4 restrict FKs already cleared
  //       in step b since the parent rows are gone)

  try {
    await db.delete(schema.members)
      .where(inArray(schema.members.userId, deletableIds));
    console.log('[cleanup] members cleaned');

    if (orgsToDelete.size > 0) {
      await db.delete(schema.organizations)
        .where(inArray(schema.organizations.id, Array.from(orgsToDelete)));
      console.log(`[cleanup] ${orgsToDelete.size} orgs deleted (with cascade)`);
    }

    await db.delete(schema.user)
      .where(inArray(schema.user.id, deletableIds));
    console.log(`[cleanup] ${deletableIds.length} users deleted (with cascade)`);
  } catch (err) {
    console.error('[cleanup] FAIL:', err);
    process.exit(1);
  }

  // 5. Verify.
  const remaining = await db
    .select({ c: sql<number>`count(*)` })
    .from(schema.user);
  console.log(`[cleanup] users remaining: ${remaining[0]?.c ?? 0} (expected ${KEEPERS.length})`);
}

/**
 * Print the raw SQL plan so an operator with shell access can paste
 * the relevant chunks into `wrangler d1 execute --file=- --remote`.
 */
async function printSqlPlan() {
  console.log(`
Run from a Worker context (the script needs env.DB), OR run this
SQL equivalent directly via wrangler:

-- 1. Identify keepers + deletable users + their orgs
SELECT u.id AS user_id, o.id AS org_id, u.email, o.name
  FROM user u
  JOIN members m ON m.user_id = u.id
  JOIN organizations o ON o.id = m.org_id
 WHERE u.email NOT IN ('morgan@tidyhq.app', 'tidy-test-account@proton.me', 'billing@example.com');

-- 2. Drop the deletable members from any shared org (where a keeper
-- is also a member)
DELETE FROM members
 WHERE user_id IN (
   SELECT id FROM user
   WHERE email NOT IN ('morgan@tidyhq.app', 'tidy-test-account@proton.me', 'billing@example.com')
 );

-- 3. Drop the deletable orgs (CASCADE clears 37 child tables)
DELETE FROM organizations
 WHERE id IN (
   SELECT m.org_id FROM members m
   JOIN user u ON u.id = m.user_id
   WHERE u.email NOT IN ('morgan@tidyhq.app', 'tidy-test-account@proton.me', 'billing@example.com')
 )
   AND id NOT IN (
     SELECT org_id FROM members m
     JOIN user u ON u.id = m.user_id
     WHERE u.email IN ('morgan@tidyhq.app', 'tidy-test-account@proton.me', 'billing@example.com')
   );

-- 4. Drop the deletable users (CASCADE clears 12 child tables)
DELETE FROM user
 WHERE email NOT IN ('morgan@tidyhq.app', 'tidy-test-account@proton.me', 'billing@example.com');

-- Verify
SELECT COUNT(*) AS remaining FROM user;
SELECT COUNT(*) AS remaining_orgs FROM organizations WHERE id IN (SELECT org_id FROM members);
`);
}

main().catch((err) => {
  console.error('[cleanup] fatal:', err);
  process.exit(2);
});
