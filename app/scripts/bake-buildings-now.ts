#!/usr/bin/env node
/**
 * ONE-SHOT: Bake the un-geocoded buildings via Nominatim.
 *
 * Step 1 (this script): read candidate IDs from prod D1, call
 * Nominatim at 1.1s throttle per address, write results to
 * /tmp/bake-results.json + /tmp/bake-apply.sql.
 *
 * Step 2 (manual): `pnpm wrangler d1 execute tidy-prod --remote
 * --file=/tmp/bake-apply.sql` writes the lat/lng back.
 *
 * Why split into 2 steps: D1's `wrangler d1 execute --command=`
 * doesn't easily handle >1000-char values per call, and a single
 * 100-row UPDATE batch can hit D1's response-size cap. Splitting
 * gives us per-row error tolerance + clear progress feedback.
 *
 * Re-run idempotent: any building with non-null lat is skipped on
 * subsequent runs.
 *
 * Usage:
 *   KEEPER_ORGS=<comma-separated-org-ids> pnpm tsx scripts/bake-buildings-now.ts
 */

import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const APP_DIR = process.cwd();

/**
 * The orgs whose buildings this script bakes. Read from the
 * environment so the script carries no hardcoded production
 * identifiers — see the repo's public-release checklist.
 */
const KEEPER_ORGS = (process.env.KEEPER_ORGS ?? '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

const EMAIL = process.env.GEOCODER_CONTACT_EMAIL ?? 'operator@example.com';
const URL = 'https://nominatim.openstreetmap.org/search';
const THROTTLE_MS = 1100;

interface BuildingRow {
  id: string;
  address: string;
}

interface BakeSuccess {
  id: string;
  address: string;
  lat: number;
  lng: number;
}

interface BakeFailure {
  id: string;
  address: string;
  error: string;
}

function sql(cmd: string): string {
  return execFileSync(
    'pnpm',
    ['exec', 'wrangler', 'd1', 'execute', 'tidy-prod', '--remote', '--json', '--command', cmd],
    { encoding: 'utf8', cwd: APP_DIR, maxBuffer: 200 * 1024 * 1024 },
  );
}

function tryParseJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

function parseD1(s: string): BuildingRow[] {
  // wrangler d1 execute (no --json) emits human-readable output like:
  //   ┌──────────────────────┬──────────┐
  //   │ id                   │ address  │
  //   ├──────────────────────┼──────────┤
  //   │ ca40a5ad048...       │ Yessir   │
  //   └──────────────────────┴──────────┘
  // We skip the parsing approach entirely and just shell-exec the
  // query output as JSON via wrangler's --json, then take the
  // last complete JSON value from stdout. (The wrangler --json
  // output wraps the rows in a single array containing one object
  // whose `results` field is the array of row objects.)
  const lines = s.split('\n');
  // Walk backward from the end; wrangler writes a closing `]` last.
  let close = lines.length - 1;
  while (close >= 0 && lines[close]!.trim() !== ']') close--;
  if (close < 0) return [];
  for (let start = close - 1; start >= 0; start--) {
    if (lines[start]!.trim().startsWith('[')) {
      const cand = lines.slice(start, close + 1).join('\n');
      const p = tryParseJson(cand);
      if (
        p &&
        Array.isArray(p) &&
        p[0] &&
        Array.isArray((p[0] as { results?: unknown }).results)
      ) {
        return (p[0] as { results: BuildingRow[] }).results;
      }
    }
  }
  return [];
}

async function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function main(): Promise<void> {
  if (KEEPER_ORGS.length === 0) {
    console.error('KEEPER_ORGS env var is required (comma-separated org ids)');
    process.exit(1);
  }

  const out: { success: BakeSuccess[]; fail: BakeFailure[] } = { success: [], fail: [] };

  console.log('[bake] reading candidates...');
  const inQuotes = KEEPER_ORGS.map((o) => `'${o}'`).join(',');
  const cmd = `SELECT id, address FROM buildings WHERE lat IS NULL AND address IS NOT NULL AND address != '' AND org_id IN (${inQuotes})`;
  const rows = parseD1(sql(cmd));
  console.log(`[bake] ${rows.length} candidates`);

  for (let i = 0; i < rows.length; i++) {
    const id = rows[i]!.id;
    const address = rows[i]!.address;
    if (i > 0) await sleep(THROTTLE_MS);
    process.stdout.write(`[bake] ${i + 1}/${rows.length} ${address} ... `);
    let lat: number | null = null;
    let lng: number | null = null;
    let err: string | null = null;
    try {
      const url = `${URL}?q=${encodeURIComponent(address)}&format=json&limit=1`;
      const resp = await fetch(url, {
        headers: { 'User-Agent': `Tidy/${EMAIL} (+https://tidyhq.app)` },
      });
      if (!resp.ok) {
        err = `HTTP_${resp.status}`;
      } else {
        const arr = (await resp.json()) as Array<{ lat?: string; lon?: string }>;
        if (!Array.isArray(arr) || arr.length === 0) {
          err = 'no_results';
        } else {
          const la = parseFloat(String(arr[0]?.lat ?? ''));
          const ln = parseFloat(String(arr[0]?.lon ?? ''));
          if (
            !Number.isFinite(la) ||
            !Number.isFinite(ln) ||
            la < -90 ||
            la > 90 ||
            ln < -180 ||
            ln > 180
          ) {
            err = 'invalid_coords';
          } else {
            lat = Math.round(la * 1e6) / 1e6;
            lng = Math.round(ln * 1e6) / 1e6;
          }
        }
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      err = message.slice(0, 80);
    }
    if (lat !== null && lng !== null) {
      out.success.push({ id, address, lat, lng });
      console.log(`OK ${lat}, ${lng}`);
    } else {
      out.fail.push({ id, address, error: err ?? 'unknown_error' });
      console.log(`FAIL: ${err}`);
    }
  }

  writeFileSync('/tmp/bake-results.json', JSON.stringify(out, null, 2));
  console.log(
    `[bake] wrote /tmp/bake-results.json (${out.success.length + out.fail.length} buildings)`,
  );
  console.log(`[bake] success: ${out.success.length}, fail: ${out.fail.length}`);

  // Generate the SQL apply file. Each row gets its own UPDATE so
  // a bad row's trigger does not poison the whole batch.
  const now = Date.now();
  let sqlBody =
    '-- Bake apply: written by scripts/bake-buildings-now.ts at ' +
    new Date().toISOString() +
    '\n';
  sqlBody += `-- Successes (lat/lng written + attempts cleared): ${out.success.length}\n`;
  sqlBody += `-- Failures (attempts bumped + nextRetryAt 30d from now): ${out.fail.length}\n\n`;
  for (const r of out.success) {
    const attempts = `{"count":0,"lastAttemptAt":${now},"nextRetryAt":null,"provider":"nominatim"}`;
    sqlBody += `UPDATE buildings SET lat = ${r.lat}, lng = ${r.lng}, geocoded_at = ${now}, geocode_attempts = '${attempts}' WHERE id = '${r.id}';\n`;
  }
  for (const r of out.fail) {
    const nextRetry = now + 30 * 24 * 60 * 60 * 1000;
    const safeErr = r.error.replaceAll("'", "''");
    const attempts = `{"count":1,"lastAttemptAt":${now},"nextRetryAt":${nextRetry},"provider":"nominatim","lastError":"${safeErr}"}`;
    sqlBody += `UPDATE buildings SET geocoded_at = ${now}, geocode_attempts = '${attempts}' WHERE id = '${r.id}';\n`;
  }
  writeFileSync('/tmp/bake-apply.sql', sqlBody);
  console.log(
    `[bake] wrote /tmp/bake-apply.sql (${out.success.length + out.fail.length} UPDATEs)`,
  );
  console.log(
    '[bake] next: pnpm exec wrangler d1 execute tidy-prod --remote --file=/tmp/bake-apply.sql',
  );
}

main().catch((e) => {
  console.error('[bake] fatal:', e);
  process.exit(2);
});
