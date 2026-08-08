/**
 * Health check + DB ping.
 * Used by monitoring, CI, and the deploy smoke test.
 */
import { Hono } from 'hono';
import type { Env } from '../lib/env';

const health = new Hono<{ Bindings: Env }>();

health.get('/api/health', async (c) => {
  const start = Date.now();
  let dbOk = false;
  let dbError: string | undefined;

  try {
    // Cheap query that exercises the binding.
    const result = await c.env.DB.prepare('SELECT 1 AS ok').first<{ ok: number }>();
    dbOk = result?.ok === 1;
  } catch (err) {
    dbError = err instanceof Error ? err.message : String(err);
  }

  const status = dbOk ? 200 : 503;
  return c.json(
    {
      status: dbOk ? 'ok' : 'degraded',
      service: 'tidy',
      environment: c.env.ENVIRONMENT ?? 'unknown',
      timestamp: new Date().toISOString(),
      uptimeMs: Date.now() - start,
      checks: {
        db: dbOk ? 'ok' : { status: 'fail', error: dbError },
      },
    },
    status
  );
});

health.get('/api/ping', (c) => c.json({ pong: true, ts: Date.now() }));

export default health;
