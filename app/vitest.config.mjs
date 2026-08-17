/**
 * v2 M2+ H5.1 (2026-08-17) — Vitest config.
 *
 * Per DB-HARDEN.md §5.10 (H5.1 spec — Core realtime
 * infrastructure): the OrgRealtimeDO imports from
 * `cloudflare:workers` (a CF runtime virtual module that
 * provides the `DurableObject` base class). Vitest can't
 * resolve this virtual module natively — we alias it to
 * a stub that re-exports `DurableObject` from the
 * `cloudflare:workers` types so the typecheck + tests
 * work without running in the workerd runtime.
 *
 * For full integration tests (real DO + real Workers
 * runtime), use `@cloudflare/vitest-pool-workers` — not
 * implemented yet; the unit tests + the live-verify
 * script cover the critical paths for now.
 *
 * The alias also stubs out a few other CF runtime
 * modules we use (DurableObject, ExecutionContext) so
 * the test runner doesn't trip on them.
 */
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      // Map `cloudflare:workers` to a virtual module that
      // re-exports the DurableObject class. In production,
      // the workerd runtime provides this module. In
      // vitest, we provide a stub that satisfies the
      // type system (DurableObject is a generic base class;
      // the actual methods are overridden in the test
      // setup as needed).
      'cloudflare:workers': new URL('./test-stubs/cloudflare-workers.mjs', import.meta.url)
        .pathname,
    },
  },
  test: {
    // The tests use Node's fetch (not workerd's). The
    // global `fetch` is available in Node 18+.
    environment: 'node',
    // The DurableObject stub is per-test, not shared, so
    // each test gets a fresh instance.
    isolate: true,
  },
});
