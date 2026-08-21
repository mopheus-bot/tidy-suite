/**
 * v4.1 PR-C (PRICING-V4.md §10, locked 2026-08-21) — POST
 * /api/migration-request — the free-migration carousel form
 * handler.
 *
 * The pricing page's carousel has a form ("I'm switching from
 * [tool]" + email). This route:
 *   1. Validates the request body (currentTool + email).
 *   2. Writes a row to the `migration_requests` D1 table
 *      (migration 0081).
 *   3. Sends a CRM email to tidy-test-account@proton.me so the team
 *      knows to follow up.
 *
 * The route is intentionally unauthenticated — a prospect who
 * hasn't signed up yet might want to ask about migration. The
 * form rate-limits via Cloudflare's edge (the pricing page is on
 * Cloudflare Pages, so we get edge protection for free).
 *
 * The 8 valid `currentTool` values match the D1 CHECK constraint
 * (bookingkoala, service-autopilot, maid-central, housecall-pro,
 * jobber, maidly, google-calendar, other).
 */
import { Hono } from 'hono';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { generateId } from '../lib/auth-middleware';
import { trySendEmail } from '../lib/email';
import type { AppContext } from '../lib/auth-middleware';
import type { Env } from '../lib/env';

// =============================================================================
// Validation
// =============================================================================

const VALID_TOOLS = new Set<string>([
  'bookingkoala',
  'service-autopilot',
  'maid-central',
  'housecall-pro',
  'jobber',
  'maidly',
  'google-calendar',
  'other',
]);

type MigrationRequestBody = {
  currentTool: string;
  email: string;
};

function validateMigrationRequestBody(raw: unknown): MigrationRequestBody | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Body must be a JSON object' };
  const r = raw as Record<string, unknown>;
  if (typeof r.currentTool !== 'string' || !VALID_TOOLS.has(r.currentTool)) {
    return { error: 'currentTool must be one of: ' + Array.from(VALID_TOOLS).join(', ') };
  }
  if (typeof r.email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.email)) {
    return { error: 'email must be a valid email address' };
  }
  return { currentTool: r.currentTool, email: r.email };
}

// =============================================================================
// Route
// =============================================================================

const apiMigrationRequest = new Hono<{ Bindings: Env }>();

apiMigrationRequest.post('/', async (c) => {
  let parsed: MigrationRequestBody | { error: string };
  try {
    const raw = await c.req.json();
    parsed = validateMigrationRequestBody(raw);
  } catch {
    return c.json({ error: 'invalid_body', message: 'Body must be valid JSON.' }, 400);
  }
  if ('error' in parsed) {
    return c.json({ error: 'invalid_body', message: parsed.error }, 400);
  }

  const db = getDb(c.env.DB);
  const id = generateId();
  const now = new Date();
  // migration_requests is NOT an org-scoped table — prospects who
  // haven't signed up yet can submit (per the pricing-page
  // carousel's "I'm switching from [tool]" form). The route validates
  // the email + tool via VALID_TOOLS + regex; the D1 row is the
  // audit trail for the TidySuite team's CRM. The CRM team filters
  // on status='pending' to find work to do.
  /* @allow-raw — migration_requests is a public-form audit trail, not an org-scoped table */
  await db.insert(schema.migrationRequests).values({
    id,
    currentTool: parsed.currentTool,
    email: parsed.email,
    status: 'pending',
  });

  // Fire a CRM email so the TidySuite team knows to follow up.
  // Best-effort: if the email fails, the row is still recorded and
  // the TidySuite team sees it on the CRM dashboard via the
  // status='pending' filter.
  try {
    const emailBody = `
      New migration request
      ─────────────────
      Tool: ${parsed.currentTool}
      Email: ${parsed.email}
      Request ID: ${id}
      Submitted: ${now.toISOString()}
      ─────────────────
      Follow up within 24 hours per the v4.1 PR-C promise
      ("we'll work with you to get your data in cleanly").
    `;
    await trySendEmail(c.env, {
      to: 'tidy-test-account@proton.me',
      subject: `[Migration request] ${parsed.currentTool} — ${parsed.email}`,
      text: emailBody,
      html: `<pre style="font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 13px; line-height: 1.6;">${emailBody.replace(/</g, '&lt;')}</pre>`,
    });
  } catch {
    // The D1 row is the source of truth; the email is best-effort.
  }

  return c.json({
    ok: true,
    id,
    message: 'Migration request received — we\'ll be in touch within 24 hours.',
  }, 201);
});

export default apiMigrationRequest;
