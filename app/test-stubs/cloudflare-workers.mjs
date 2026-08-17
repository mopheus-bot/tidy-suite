/**
 * v2 M2+ H5.1 (2026-08-17) — Cloudflare runtime stub for vitest.
 *
 * Per DB-HARDEN.md §5.10 (H5.1 spec — Core realtime
 * infrastructure): the OrgRealtimeDO class extends
 * `DurableObject` from `cloudflare:workers`. In production,
 * the workerd runtime provides this module. In vitest
 * (which runs in plain Node), we provide a minimal stub
 * that satisfies the type system + the few methods our
 * DO uses (`ctx.storage.setAlarm`, `ctx.storage.getAlarm`,
 * `ctx.storage.deleteAlarm`, `ctx.blockConcurrencyWhile`).
 *
 * This stub is NOT a full DurableObject implementation —
 * it only handles the methods our code calls. Tests that
 * exercise the DO logic directly should mock the ctx +
 * env (the test-stubs pattern is small enough that we
 * don't need a full DO runtime for H5.1's unit tests).
 */
export class DurableObject {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    // Stub the storage methods. Tests can override
    // ctx.storage before constructing the DO.
    if (!ctx.storage) {
      ctx.storage = {
        sql: { exec: () => ({ toArray: () => [], one: () => null }) },
        getAlarm: async () => null,
        setAlarm: async () => undefined,
        deleteAlarm: async () => undefined,
        put: async () => undefined,
        get: async () => null,
        delete: async () => true,
      };
    }
  }
  async fetch(_request) {
    throw new Error('DurableObject.fetch not stubbed');
  }
  async alarm() {
    throw new Error('DurableObject.alarm not stubbed');
  }
}
