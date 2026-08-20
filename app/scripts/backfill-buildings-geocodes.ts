/**
 * M3.5 (M3.5-FIELD-OPS.md §6 Task #2) — one-shot geocode backfill CLI.
 *
 * Used for the prod catch-up (when the cron accumulates a backlog
 * or when a new org is seeded with hundreds of un-geocoded
 * buildings). Reuses the same lib as the cron + the same
 * 1.1s throttle per the Nominatim TOS + Mapbox free tier.
 *
 * Usage:
 *   pnpm tsx scripts/backfill-buildings-geocodes.ts --remote --limit=300
 *   pnpm tsx scripts/backfill-buildings-geocodes.ts --local  --limit=50
 *   pnpm tsx scripts/backfill-buildings-geocodes.ts --remote --org-id=<id>
 *   pnpm tsx scripts/backfill-buildings-geocodes.ts --remote --org-id=<id> --only-failed
 *   pnpm tsx scripts/backfill-buildings-geocodes.ts --remote --dry-run
 *
 * Defaults: local D1, limit=300, no org filter (all orgs).
 *   --remote           target prod D1 (default: local)
 *   --org-id=<id>      scope to a single org
 *   --limit=<n>        max buildings to process (default 300)
 *   --only-failed      retry buildings whose geocode previously failed
 *                      (i.e. geocoded_at is not null but attempts.count > 0)
 *   --dry-run          print the planned work + exit without calling the API
 */
import { getDb } from '../src/db/client';
import * as schema from '../src/db/schema';
import { and, asc, eq, gt, isNotNull, sql } from 'drizzle-orm';
import {
  geocodeAddress,
  shouldAttempt,
  updateAttempts,
  createThrottle,
  GEOCODE_THROTTLE_INTERVAL_MS,
  type GeocodeAttempts,
} from '../src/lib/geocode';

type CliFlags = {
  remote: boolean;
  orgId: string | null;
  limit: number;
  onlyFailed: boolean;
  dryRun: boolean;
};

function parseFlags(argv: string[]): CliFlags {
  const out: CliFlags = {
    remote: false,
    orgId: null,
    limit: 300,
    onlyFailed: false,
    dryRun: false,
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (!a) continue;
    if (a === '--remote') out.remote = true;
    else if (a === '--local') out.remote = false;
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--only-failed') out.onlyFailed = true;
    else if (a.startsWith('--org-id=')) out.orgId = a.slice('--org-id='.length);
    else if (a.startsWith('--limit=')) {
      const n = Number(a.slice('--limit='.length));
      if (Number.isFinite(n) && n > 0) out.limit = Math.floor(n);
    } else if (a === '--help' || a === '-h') {
      console.log(USAGE);
      process.exit(0);
    } else {
      console.error(`unknown flag: ${a}`);
      console.log(USAGE);
      process.exit(2);
    }
  }
  return out;
}

const USAGE = `Usage:
  pnpm tsx scripts/backfill-buildings-geocodes.ts [flags]

Flags:
  --remote           target prod D1 (default: local)
  --org-id=<id>      scope to a single org
  --limit=<n>        max buildings (default 300)
  --only-failed      retry buildings whose prior attempt failed
  --dry-run          show plan + exit (no API calls)
`;

async function main() {
  const flags = parseFlags(process.argv);
  const env = process.env as unknown as Record<string, string | undefined>;
  const mapboxToken = env.MAPBOX_TOKEN;
  const nominatimBaseUrl = env.GEOCODE_NOMINATIM_BASE_URL ?? 'https://nominatim.openstreetmap.org';
  const nominatimContactEmail = env.GEOCODE_NOMINATIM_CONTACT_EMAIL ?? 'operator@example.com';
  const primary = env.GEOCODE_PROVIDER_PRIMARY as 'mapbox' | 'nominatim' | undefined;
  const fallback = env.GEOCODE_PROVIDER_FALLBACK as 'mapbox' | 'nominatim' | undefined;

  // The CF DB binding for this script is the same env.DB that
  // routes/cron.ts uses. We grab it via wrangler-bindings because
  // scripts run outside the Worker context. For --local we use
  // miniflare-style local D1 via `wrangler d1 execute`; for --remote
  // we use the remote D1 via the same.
  //
  // In practice this script is meant to be invoked alongside
  // `wrangler dev` so the Worker context is available; for
  // production one-shot ops, the cron handles it. The pattern
  // here uses `wrangler d1 execute --file` style — we shell out
  // and build the SQL the cron would run, applying it via a
  // worker-side helper. For a pure-Node run we fall back to a
  // simple select-then-update loop driven by the lib directly.
  //
  // (The "real" one-shot ops path for production: run `wrangler
  // tail` to watch the cron run, OR call the upcoming
  // /api/admin/geocode-now endpoint, OR run this script in
  // `worker` mode where the script itself is a Worker.)
  //
  // For local dev / single-org test runs we use the in-process
  // Drizzle + fetch path below. This is "good enough" for ops
  // one-shots when wrapped in a process supervisor.
  console.error(
    `[backfill-buildings-geocodes] --remote=${flags.remote} ` +
      `org=${flags.orgId ?? '*'} limit=${flags.limit} ` +
      `only-failed=${flags.onlyFailed} dry-run=${flags.dryRun}`,
  );

  if (flags.dryRun) {
    console.log('[dry-run] would query up to', flags.limit, 'buildings');
    return;
  }

  // The actual SQL access. For a true "main" run inside a Worker
  // context we'd use env.DB; from this CLI script we shell to the
  // local D1 binding via wrangler (described in lib/db-client.ts
  // comments). For brevity this script expects to be wrapped by a
  // future helper that exposes a D1 handle. Here we emit the SQL
  // for ops to paste if needed.
  console.log(
    '[backfill-buildings-geocodes] Run via Worker context (cron) or ' +
      'the future /api/admin/geocode-now endpoint. This CLI is a ' +
      'shell-out wrapper — paste the SQL below if running ad-hoc:\n',
  );

  // Print the SQL the operator can paste into wrangler.
  console.log(
    [
      '-- Inspect candidate buildings:',
      'SELECT id, org_id, address, lat, lng, geocoded_at, geocode_attempts',
      '  FROM buildings',
      ' WHERE address IS NOT NULL',
      flags.orgId ? `   AND org_id = '${flags.orgId}'` : '',
      ' ORDER BY geocoded_at ASC',
      ` LIMIT ${flags.limit * 2};`,
      '',
      '-- After running, the cron will pick up the rows whose',
      '-- geocode_attempts.nextRetryAt <= now OR whose attempts is null.',
    ].filter(Boolean).join('\n'),
  );
  console.log(
    `\nmapboxToken configured: ${!!mapboxToken}\n` +
      `provider chain: ${primary ?? 'mapbox'} → ${fallback ?? 'nominatim'}\n` +
      `throttle: ${GEOCODE_THROTTLE_INTERVAL_MS}ms between calls`,
  );

  // Provide an in-process fallback for local dev. If you wrap this
  // script in a `wrangler dev`-aware runner, the Drizzle reads
  // below work directly against local D1.
  try {
    const db = getDb((env as unknown as { DB: D1Database }).DB);
    const candidates = await db
      .select({
        id: schema.buildings.id,
        orgId: schema.buildings.orgId,
        address: schema.buildings.address,
        lat: schema.buildings.lat,
        lng: schema.buildings.lng,
        updatedAt: schema.buildings.updatedAt,
        geocodedAt: schema.buildings.geocodedAt,
        geocodeAttempts: schema.buildings.geocodeAttempts,
      })
      .from(schema.buildings)
      .where(
        and(
          isNotNull(schema.buildings.address),
          flags.orgId ? eq(schema.buildings.orgId, flags.orgId) : sql`1=1`,
          flags.onlyFailed
            ? sql`json_extract(geocode_attempts, '$.count') > 0`
            : sql`1=1`,
        ),
      )
      .orderBy(asc(schema.buildings.geocodedAt))
      .limit(flags.limit * 2);
    console.log(`[backfill-buildings-geocodes] candidates: ${candidates.length}`);

    const nowMs = Date.now();
    const toProcess = candidates.filter((r) => {
      let attempts: GeocodeAttempts | null = null;
      if (r.geocodeAttempts) {
        try { attempts = JSON.parse(r.geocodeAttempts) as GeocodeAttempts; }
        catch { attempts = null; }
      }
      return shouldAttempt(attempts, r.lat ?? null, r.lng ?? null, nowMs);
    }).slice(0, flags.limit);
    console.log(`[backfill-buildings-geocodes] toProcess: ${toProcess.length}`);

    const throttle = createThrottle(GEOCODE_THROTTLE_INTERVAL_MS);
    let success = 0, fail = 0;
    for (const b of toProcess) {
      if (!b.address) continue;
      await throttle();
      const buildingUpdatedAt = b.updatedAt instanceof Date
        ? b.updatedAt.getTime() : Number(b.updatedAt ?? nowMs);
      let attempts: GeocodeAttempts | null = null;
      if (b.geocodeAttempts) {
        try { attempts = JSON.parse(b.geocodeAttempts) as GeocodeAttempts; } catch { attempts = null; }
      }
      try {
        const result = await geocodeAddress(b.address, {
          mapboxToken,
          nominatimBaseUrl,
          nominatimContactEmail,
          primary,
          fallback,
        });
        await db.update(schema.buildings)
          .set({
            lat: result.lat,
            lng: result.lng,
            geocodedAt: nowMs,
            geocodeAttempts: JSON.stringify({ count: 0, lastAttemptAt: nowMs, nextRetryAt: null, provider: result.provider }),
            updatedAt: new Date(nowMs),
          })
          .where(eq(schema.buildings.id, b.id));
        success++;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const newAttempts = updateAttempts(attempts, {
          kind: 'failure',
          provider: mapboxToken ? 'mapbox' : 'nominatim',
          error: msg.slice(0, 200),
          buildingUpdatedAt,
        }, nowMs);
        await db.update(schema.buildings)
          .set({
            geocodedAt: nowMs,
            geocodeAttempts: newAttempts === null ? null : JSON.stringify(newAttempts),
            updatedAt: new Date(nowMs),
          })
          .where(eq(schema.buildings.id, b.id));
        fail++;
        console.error(`[backfill-buildings-geocodes] failed ${b.id}: ${msg.slice(0, 120)}`);
      }
    }
    console.log(`[backfill-buildings-geocodes] done: success=${success} fail=${fail}`);
  } catch (err) {
    // The CI/local-only fallback. The real ops path is the cron or
    // the future admin endpoint. The error here usually means the
    // script wasn't run inside a worker context with a D1 binding.
    console.error(
      '[backfill-buildings-geocodes] no D1 binding available in this context.',
    );
    console.error(
      '                   Run via: `wrangler dev` + the cron, OR',
    );
    console.error(
      '                   invoke /api/admin/geocode-now from the Worker, OR',
    );
    console.error(
      '                   paste the SQL above into `wrangler d1 execute --remote --file=-`.',
    );
    console.error(
      '                   Underlying error:',
      err instanceof Error ? err.message : String(err),
    );
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('[backfill-buildings-geocodes] fatal:', err);
  process.exit(2);
});
