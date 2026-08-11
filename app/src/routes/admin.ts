/**
 * Admin operations (v0.9.1).
 *
 * Endpoints that need to run outside a user session — currently a
 * single route that forces the daily cron tick. Auth is via a
 * shared secret in the `X-Admin-Token` header, NOT via better-auth
 * session. Reason: a cron might need to run while the TidySuite
 * team is offline (Resend outage at 2am, etc.); tokens are rotatable
 * without code changes; sessions are tied to a specific user.
 *
 * The token is `env.CRON_TRIGGER_SECRET`. When unset, the endpoint
 * refuses ALL requests with 401 — a safe default that means
 * "admin access hasn't been configured yet, nobody can run cron
 * jobs by hand."
 *
 * Mounted at `/admin` in `src/index.ts`. The concierge admin pages
 * at `/app/admin/concierge` are a separate surface (session-gated)
 * and live in `src/routes/concierge.ts`.
 */
import { Hono } from 'hono';
import type { Env } from '../lib/env';
import { handleScheduled } from '../cron';

const admin = new Hono<{ Bindings: Env }>();

/**
 * Helper: validate the `X-Admin-Token` header against the
 * `CRON_TRIGGER_SECRET` env var. Returns true on match, false
 * otherwise. Constant-time compare to avoid timing side channels
 * (paranoid for an admin endpoint, but cheap).
 */
function isValidAdminToken(env: Env, headerValue: string | null | undefined): boolean {
  const expected = env.CRON_TRIGGER_SECRET;
  if (!expected) return false;
  if (!headerValue) return false;
  if (expected.length !== headerValue.length) return false;
  let mismatch = 0;
  for (let i = 0; i < expected.length; i++) {
    mismatch |= expected.charCodeAt(i) ^ headerValue.charCodeAt(i);
  }
  return mismatch === 0;
}

/**
 * POST /admin/cron/trigger — force-run the daily cron tick.
 *
 * Body: none required. Optional `{ passes: ['rollups', 'trials', ...] }`
 * for future filtering (currently all passes run unconditionally,
 * matching the scheduled tick).
 *
 * Auth: `X-Admin-Token: <CRON_TRIGGER_SECRET>` header.
 *
 * Response:
 *   200 — { ok: true, triggeredAt: '<iso8601>', elapsedMs: <n> }
 *   401 — { error: 'unauthorized', message: '...' } (missing or wrong token)
 *   500 — { error: 'internal' } (the cron threw — see Worker logs)
 *
 * The synthetic event matches the shape of a real `ScheduledEvent`
 * but we don't read any of its fields (the cron uses `Date.now()`
 * for "now"). The `ctx` ExecutionContext is omitted because
 * `handleScheduled` only uses `ctx.waitUntil` for fire-and-forget
 * writes, and the admin trigger doesn't need that.
 */
admin.post('/cron/trigger', async (c) => {
  const headerValue = c.req.header('X-Admin-Token');
  if (!isValidAdminToken(c.env, headerValue)) {
    return c.json(
      {
        error: 'unauthorized',
        message: 'X-Admin-Token header missing or does not match CRON_TRIGGER_SECRET.',
      },
      401
    );
  }

  const startedAt = Date.now();
  // Synthetic ScheduledEvent — shape matches the runtime's event
  // payload. cronType '0 14 * * *' matches the production trigger.
  const syntheticEvent = {
    scheduledTime: startedAt,
    cron: '0 14 * * *',
  } as unknown as ScheduledEvent;

  try {
    // c.executionCtx is `ExecutionContext<unknown>` (with the
    // Cloudflare tracing API). handleScheduled takes the base
    // `ExecutionContext` — cast at the boundary.
    //
    // In tests (Hono's app.request without an execCtx), the
    // `c.executionCtx` getter THROWS "This context has no
    // ExecutionContext" rather than returning undefined. Catch
    // that and fall back to an empty stub — handleScheduled
    // ignores the ctx anyway (it uses `_ctx`).
    let ctx: ExecutionContext;
    try {
      ctx = c.executionCtx as unknown as ExecutionContext;
    } catch {
      ctx = {
        waitUntil: () => {},
        passThroughOnException: () => {},
      } as unknown as ExecutionContext;
    }
    await handleScheduled(syntheticEvent, c.env, ctx);
  } catch (err) {
    console.error('[admin] cron trigger threw', err);
    return c.json(
      {
        error: 'internal',
        message: err instanceof Error ? err.message : 'unknown',
      },
      500
    );
  }

  return c.json({
    ok: true,
    triggeredAt: new Date(startedAt).toISOString(),
    elapsedMs: Date.now() - startedAt,
  });
});

export default admin;
