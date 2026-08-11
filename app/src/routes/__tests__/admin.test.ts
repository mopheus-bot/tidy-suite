/**
 * Tests for the admin operations route (src/routes/admin.ts).
 *
 * PR-admin-cron-trigger — POST /admin/cron/trigger
 *
 * The route is token-authed via the `X-Admin-Token` header. The
 * token value must match `env.CRON_TRIGGER_SECRET`. When the
 * env var is unset, the endpoint refuses ALL requests with 401
 * (safe default — "admin not configured").
 *
 * We mock `handleScheduled` so the test doesn't actually run
 * the cron (it'd be slow and stateful). The unit-level concern
 * is: does the auth gate work, and does a successful trigger
 * call `handleScheduled` exactly once?
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock handleScheduled. vi.hoisted ensures the mock is defined
// before vi.mock (which is hoisted to the top of the file).
const { handleScheduledMock } = vi.hoisted(() => ({
  handleScheduledMock: vi.fn(async () => {
    await Promise.resolve();
  }),
}));
vi.mock('../../cron', () => ({
  handleScheduled: handleScheduledMock,
}));

// Use a sub-app — the full Worker app has middleware that reads
// c.executionCtx, which Hono's app.request doesn't provide in
// unit tests. The admin route doesn't depend on any of that
// middleware, so a sub-app is the right boundary.
import { Hono } from 'hono';
import admin from '../admin';
import type { Env } from '../../lib/env';

const TOKEN = 'test-admin-token-32chars-1234567890';

/** Build a test env. Pass `null` (NOT undefined) to simulate
 *  "CRON_TRIGGER_SECRET is unset" — JavaScript's default-parameter
 *  semantics make `f(undefined)` use the default value, so we use
 *  `null` as the sentinel for "explicitly missing". */
function makeEnv(token: string | null = TOKEN): Env {
  return {
    DB: {} as D1Database,
    AUTH_SECRET: 'test',
    BETTER_AUTH_URL: 'http://localhost:8787',
    ENVIRONMENT: 'test' as const,
    CRON_TRIGGER_SECRET: token === null ? undefined : token,
  } as unknown as Env;
}

beforeEach(() => {
  handleScheduledMock.mockClear();
});

/** A sub-app with only the admin route mounted. Avoids the
 *  full Worker's auth + session middleware (which reads
 *  c.executionCtx). */
const subApp = new Hono<{ Bindings: Env }>();
subApp.route('/admin', admin);

describe('POST /admin/cron/trigger', () => {
  it('returns 401 when the X-Admin-Token header is missing', async () => {
    const res = await subApp.request('/admin/cron/trigger', {
      method: 'POST',
    }, makeEnv() as unknown as { [k: string]: unknown });
    expect(res.status).toBe(401);
    const body = await res.json() as { error: string; message: string };
    expect(body.error).toBe('unauthorized');
    expect(body.message).toContain('X-Admin-Token');
    expect(handleScheduledMock).not.toHaveBeenCalled();
  });

  it('returns 401 when the X-Admin-Token header is wrong', async () => {
    const res = await subApp.request('/admin/cron/trigger', {
      method: 'POST',
      headers: { 'X-Admin-Token': 'wrong-token' },
    }, makeEnv() as unknown as { [k: string]: unknown });
    expect(res.status).toBe(401);
    expect(handleScheduledMock).not.toHaveBeenCalled();
  });

  it('returns 401 when CRON_TRIGGER_SECRET is not configured (safe default)', async () => {
    const res = await subApp.request('/admin/cron/trigger', {
      method: 'POST',
      headers: { 'X-Admin-Token': TOKEN },
    }, makeEnv(null) as unknown as { [k: string]: unknown });
    expect(res.status).toBe(401);
    expect(handleScheduledMock).not.toHaveBeenCalled();
  });

  it('returns 200 and calls handleScheduled when the token matches', async () => {
    const res = await subApp.request('/admin/cron/trigger', {
      method: 'POST',
      headers: { 'X-Admin-Token': TOKEN },
    }, makeEnv() as unknown as { [k: string]: unknown });
    expect(res.status).toBe(200);
    const body = await res.json() as { ok: boolean; triggeredAt: string; elapsedMs: number };
    expect(body.ok).toBe(true);
    expect(typeof body.triggeredAt).toBe('string');
    expect(body.elapsedMs).toBeGreaterThanOrEqual(0);
    expect(handleScheduledMock).toHaveBeenCalledTimes(1);
  });

  it('returns 500 if handleScheduled throws (caller sees the error)', async () => {
    handleScheduledMock.mockImplementationOnce(async () => {
      throw new Error('synthetic cron failure');
    });
    const res = await subApp.request('/admin/cron/trigger', {
      method: 'POST',
      headers: { 'X-Admin-Token': TOKEN },
    }, makeEnv() as unknown as { [k: string]: unknown });
    expect(res.status).toBe(500);
    const body = await res.json() as { error: string; message: string };
    expect(body.error).toBe('internal');
    expect(body.message).toContain('synthetic cron failure');
  });
});
