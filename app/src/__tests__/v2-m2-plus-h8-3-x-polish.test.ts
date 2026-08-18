/**
 * v2 M2+ H8.3.x polish (2026-08-17) — source-read test for the
 * post-send hook system + the metadata column + the 4th H8.3
 * call site (lost-bid re-engagement).
 *
 * Per DB-HARDEN.md §7.10 (H8.3.x polish — metadata column +
 * post-send hooks):
 *   The H8.3 v1 had 2 limitations:
 *     1. The 4th H8.3 call site (lost-bid re-engagement) was
 *        deferred because it needed BCC + email_log support
 *        that required a `metadata` column on outbound_emails.
 *     2. The downstream effects (bid status flip, audit log,
 *        usage event) fired BEFORE the 302 — if the operator
 *        cancelled on the preview, the effects already fired.
 *
 *   The H8.3.x polish fixes both:
 *     1. Migration 0063 adds a `metadata` column on
 *        outbound_emails. The `compose()` helper accepts a
 *        `metadata` arg. The `sendOutbound()` helper reads
 *        `metadata.bcc` (BCC support) + the preview page's
 *        send handler reads `metadata.__postSend` (post-send
 *        hooks).
 *     2. The preview page's POST handler fires the post-send
 *        hook AFTER `sendOutbound()` succeeds. The hook
 *        flips the bid status / writes the email_log / etc.
 *        The bid-send + lost-bid call sites register their
 *        hooks. The bid status flip is now correctly
 *        deferred to AFTER the email is sent.
 *
 * This test verifies the structure:
 *   1. Migration 0063 exists + adds the `metadata` column.
 *   2. The `compose()` helper accepts a `metadata` arg +
 *      stores it in the `metadata` column.
 *   3. The `sendOutbound()` helper reads `metadata.bcc` +
 *      includes it in the trySendEmail call.
 *   4. The post-send hook registry exists + the preview
 *      page's POST handler calls it after `sendOutbound()`.
 *   5. The `flipBidStatus` hook + the `lostBidReengage` hook
 *      are registered.
 *   6. The bid-send call site uses the new compose() with
 *      `metadata.__postSend` (the status flip is deferred
 *      to the post-send hook).
 *   7. The lost-bid re-engagement call site uses the new
 *      compose() with `metadata.bcc` + `metadata.__postSend`.
 *   8. The Drizzle schema + the migration 0064 extend the
 *      `usageEvents.type` enum with `reengage_sent`.
 *
 * The test is source-read (not a vitest mock-Drizzle test)
 * because the polish is a code-routing change. The runtime
 * behavior is exercised by the H8.1 + H8.2 + H8.3 live-verify
 * scripts (which still pass on prod).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const ACTIONS_PATH = resolve(__dirname, '../lib/outbound-actions.ts');
const POST_SEND_PATH = resolve(__dirname, '../lib/outbound-post-send.ts');
const BID_SEND_HOOK_PATH = resolve(__dirname, '../lib/outbound-hooks-bid-send.ts');
const LOST_BIDS_HOOK_PATH = resolve(__dirname, '../lib/outbound-hooks-lost-bids.ts');
const PREVIEW_PATH = resolve(__dirname, '../routes/app-outbound-preview.ts');
const BIDS_PATH = resolve(__dirname, '../routes/bids.ts');
const LOST_BIDS_PATH = resolve(__dirname, '../routes/lost-bids-api.ts');
const SCHEMA_PATH = resolve(__dirname, '../db/schema.ts');
const USAGE_EVENTS_PATH = resolve(__dirname, '../lib/usage-events.ts');
const MIGRATION_0063_PATH = resolve(
  __dirname,
  '../../migrations/0063_outbound_emails_metadata.sql',
);
const MIGRATION_0064_PATH = resolve(
  __dirname,
  '../../migrations/0064_reengage_sent_usage_event.sql',
);

describe('H8.3.x polish — migration 0063 (outbound_emails.metadata column)', () => {
  it('migration 0063 exists', () => {
    expect(existsSync(MIGRATION_0063_PATH)).toBe(true);
  });

  it('migration 0063 adds a `metadata TEXT` column to outbound_emails', () => {
    const sql = readFileSync(MIGRATION_0063_PATH, 'utf-8');
    expect(sql).toMatch(/ALTER TABLE outbound_emails ADD COLUMN metadata TEXT/);
  });
});

describe('H8.3.x polish — migration 0064 (usage_events enum extension)', () => {
  it('migration 0064 exists', () => {
    expect(existsSync(MIGRATION_0064_PATH)).toBe(true);
  });

  it('migration 0064 adds `reengage_sent` to the usageEvents.type CHECK constraint', () => {
    const sql = readFileSync(MIGRATION_0064_PATH, 'utf-8');
    // The new CHECK constraint should include the new value.
    expect(sql).toMatch(/'reengage_sent'/);
  });
});

describe('H8.3.x polish — schema (db/schema.ts)', () => {
  it('outboundEmails has a `metadata: text("metadata")` column', () => {
    const src = readFileSync(SCHEMA_PATH, 'utf-8');
    // The column is added to the outboundEmails table.
    expect(src).toMatch(/outboundEmails = sqliteTable\(\s*'outbound_emails'[\s\S]*?metadata:\s*text\('metadata'\)/);
  });

  it('usageEvents.type enum includes `reengage_sent`', () => {
    const src = readFileSync(SCHEMA_PATH, 'utf-8');
    // The CHECK constraint includes the new value.
    expect(src).toMatch(/'reengage_sent'/);
  });
});

describe('H8.3.x polish — usageEvents type (lib/usage-events.ts)', () => {
  it('UsageEventType union includes `reengage_sent`', () => {
    const src = readFileSync(USAGE_EVENTS_PATH, 'utf-8');
    expect(src).toMatch(/\|\s*'reengage_sent'/);
  });

  it('POINTS record has a `reengage_sent` entry (20 points — high-intent action)', () => {
    const src = readFileSync(USAGE_EVENTS_PATH, 'utf-8');
    expect(src).toMatch(/reengage_sent:\s*20/);
  });
});

describe('H8.3.x polish — compose() helper accepts `metadata`', () => {
  const actions = readFileSync(ACTIONS_PATH, 'utf-8');

  it('ComposeInput has an optional `metadata` field', () => {
    expect(actions).toMatch(/export type ComposeInput = \{[\s\S]*?metadata\?:\s*Record<string, unknown>/);
  });

  it('compose() stores the metadata as JSON in the metadata column', () => {
    // The insert block writes `metadata: metadata ? JSON.stringify(metadata) : null`.
    const insertBlock = actions.match(/ctx\.db\.insert\(schema\.outboundEmails\)[\s\S]*?\}\)/);
    expect(insertBlock).not.toBeNull();
    expect(insertBlock![0]).toMatch(/metadata:\s*metadata \? JSON\.stringify\(metadata\) : null/);
  });
});

describe('H8.3.x polish — sendOutbound() reads metadata.bcc (BCC support)', () => {
  const actions = readFileSync(ACTIONS_PATH, 'utf-8');

  it('sendOutbound() parses the row.metadata JSON', () => {
    // The sendOutbound function reads the metadata field.
    const sendBlock = actions.match(/export async function sendOutbound\([\s\S]*?\n\}/);
    expect(sendBlock).not.toBeNull();
    expect(sendBlock![0]).toMatch(/row\.metadata\s*\?/);
    expect(sendBlock![0]).toMatch(/JSON\.parse\(row\.metadata\)/);
  });

  it('sendOutbound() includes `metadata.bcc` in the trySendEmail call', () => {
    const sendBlock = actions.match(/export async function sendOutbound\([\s\S]*?\n\}/);
    expect(sendBlock).not.toBeNull();
    expect(sendBlock![0]).toMatch(/bcc:\s*bcc && bcc\.length > 0 \? bcc : undefined/);
  });
});

describe('H8.3.x polish — post-send hook registry (lib/outbound-post-send.ts)', () => {
  it('the registry file exports registerPostSendHook + firePostSendHook', () => {
    const src = readFileSync(POST_SEND_PATH, 'utf-8');
    expect(src).toMatch(/export function registerPostSendHook\(/);
    expect(src).toMatch(/export async function firePostSendHook\(/);
  });

  it('firePostSendHook reads metadata.__postSend.type + dispatches to the registered hook', () => {
    const src = readFileSync(POST_SEND_PATH, 'utf-8');
    expect(src).toMatch(/const hookSpec = metadata\.__postSend/);
    expect(src).toMatch(/POST_SEND_HOOKS\.get\(type\)/);
  });

  it('firePostSendHook logs but does NOT re-throw on hook failure (best effort)', () => {
    const src = readFileSync(POST_SEND_PATH, 'utf-8');
    // The hook errors are logged + swallowed.
    expect(src).toMatch(/console\.error\(['"]outbound-post-send: hook failed/);
  });
});

describe('H8.3.x polish — flipBidStatus hook (lib/outbound-hooks-bid-send.ts)', () => {
  it('the hook is registered at module load time', () => {
    const src = readFileSync(BID_SEND_HOOK_PATH, 'utf-8');
    expect(src).toMatch(/registerPostSendHook\(['"]flipBidStatus['"]/);
  });

  it('the hook flips the bid status to "sent" via updateByOrg + and() pattern', () => {
    const src = readFileSync(BID_SEND_HOOK_PATH, 'utf-8');
    expect(src).toMatch(/status:\s*'sent'/);
    expect(src).toMatch(/updateByOrg\(ctx\.db, schema\.bids, ctx\.orgId\)/);
    // The H8.1.x-safe and() pattern.
    expect(src).toMatch(/and\(eq\(schema\.bids\.orgId, ctx\.orgId\), eq\(schema\.bids\.id, bidId\)\)/);
  });

  it('the hook writes a `bid_sent` usage event with the `viaPostSendHook: true` flag', () => {
    const src = readFileSync(BID_SEND_HOOK_PATH, 'utf-8');
    expect(src).toMatch(/type: 'bid_sent'/);
    expect(src).toMatch(/viaPostSendHook:\s*true/);
  });
});

describe('H8.3.x polish — lostBidReengage hook (lib/outbound-hooks-lost-bids.ts)', () => {
  it('the hook is registered at module load time', () => {
    const src = readFileSync(LOST_BIDS_HOOK_PATH, 'utf-8');
    expect(src).toMatch(/registerPostSendHook\(['"]lostBidReengage['"]/);
  });

  it('the hook writes the email_log row (the v1 inline write is removed from the route)', () => {
    const src = readFileSync(LOST_BIDS_HOOK_PATH, 'utf-8');
    expect(src).toMatch(/ctx\.db\.insert\(schema\.emailLog\)/);
    expect(src).toMatch(/type:\s*'reengage'/);
  });

  it('the hook writes a `reengage_sent` usage event', () => {
    const src = readFileSync(LOST_BIDS_HOOK_PATH, 'utf-8');
    expect(src).toMatch(/type: 'reengage_sent'/);
  });
});

describe('H8.3.x polish — preview page wires firePostSendHook after send', () => {
  it('imports firePostSendHook from the shared lib', () => {
    const src = readFileSync(PREVIEW_PATH, 'utf-8');
    expect(src).toMatch(/import \{ firePostSendHook \} from ['"]\.\.\/lib\/outbound-post-send['"]/);
  });

  it('fires the post-send hook AFTER sendOutbound() returns ok', () => {
    const src = readFileSync(PREVIEW_PATH, 'utf-8');
    // The fire is in the dispatchOutboundAction block, after
    // `result.ok && result.status === 'sent'`.
    const postSendBlock = src.match(/result\.ok && result\.status === 'sent'\) \{[\s\S]*?firePostSendHook\(/);
    expect(postSendBlock).not.toBeNull();
  });
});

describe('H8.3.x polish — bid-send call site uses the post-send hook', () => {
  const src = readFileSync(BIDS_PATH, 'utf-8');

  it('imports the bid-send hook module for its registration side effect', () => {
    expect(src).toMatch(/import ['"]\.\/..\/lib\/outbound-hooks-bid-send['"]/);
  });

  it('compose() includes `metadata.__postSend` with type flipBidStatus', () => {
    // The compose call is multi-line with comments inside. We
    // use a simpler regex: from `await compose(` to the next
    // `if (!composeResult.ok)`.
    const start = src.indexOf('await compose(');
    const end = src.indexOf('if (!composeResult.ok)', start);
    expect(start, 'await compose call not found').toBeGreaterThan(-1);
    expect(end, 'if (!composeResult.ok) not found').toBeGreaterThan(start);
    const composeBlock = src.slice(start, end);
    expect(composeBlock).toMatch(/__postSend:\s*\{[\s\S]*?type:\s*'flipBidStatus'/);
  });

  it('the v1 inline status flip is REMOVED (the hook handles it)', () => {
    // The v1 inline block was:
    //   await updateByOrg(db, schema.bids, org.id).set({ status: 'sent', ... })
    // The polish removes it. The hook does the work.
    const bidSendBlock = src.match(/bids\.post\(['"]\/:id\/send['"][\s\S]*?bids\.post\(['"]\/:id\/duplicate['"]/);
    expect(bidSendBlock).not.toBeNull();
    // The v1 inline status flip is gone.
    expect(bidSendBlock![0]).not.toMatch(/status:\s*'sent',[\s\S]*?updatedAt:[\s\S]*?new Date\(now\)/);
  });
});

describe('H8.3.x polish — lost-bids call site uses compose() with metadata.bcc + post-send hook', () => {
  const src = readFileSync(LOST_BIDS_PATH, 'utf-8');

  it('imports the lost-bids hook module + the compose() helper', () => {
    // v2 M2+ H8.4 (2026-08-18) — the call site now also imports
    // `outboundNextPage` (the tier-aware 302 helper). The compose
    // import is unchanged.
    expect(src).toMatch(/import \{[\s\S]*?compose[\s\S]*?\} from ['"]\.\.\/lib\/outbound-actions['"]/);
    expect(src).toMatch(/import \{[\s\S]*?outboundNextPage[\s\S]*?\} from ['"]\.\.\/lib\/outbound-actions['"]/);
    expect(src).toMatch(/import ['"]\.\/..\/lib\/outbound-hooks-lost-bids['"]/);
  });

  it('uses compose() with the lostBidReengage template', () => {
    expect(src).toMatch(/template: 'lostBidReengage'/);
  });

  it('passes `metadata.bcc` (per-operator forwarding email) + `metadata.__postSend`', () => {
    const start = src.indexOf('await compose(');
    const end = src.indexOf('if (!composeResult.ok)', start);
    expect(start, 'await compose call not found').toBeGreaterThan(-1);
    expect(end, 'if (!composeResult.ok) not found').toBeGreaterThan(start);
    const composeBlock = src.slice(start, end);
    expect(composeBlock).toMatch(/bcc:\s*forwardingEmail \? \[forwardingEmail\] : undefined/);
    expect(composeBlock).toMatch(/__postSend: \{[\s\S]*?type: 'lostBidReengage'/);
  });

  it('the v1 inline Resend send + email_log write is REMOVED', () => {
    // The v1 block was:
    //   const result = await sendEmail(env, {...});
    //   await db.insert(schema.emailLog).values({...});
    // The polish removes both.
    expect(src).not.toMatch(/await sendEmail\(env, \{/);
    expect(src).not.toMatch(/await db\.insert\(schema\.emailLog\)\.values\(\{/);
  });
});
