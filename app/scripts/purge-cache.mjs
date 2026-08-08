#!/usr/bin/env node
/**
 * Purge Cloudflare edge cache for the Tidy marketing surface after a deploy.
 *
 * Without this, users see stale assets for up to the cache TTL after every
 * `wrangler deploy`. The `cfut_` token has `cache:purge` scope (verified 2026-08-08
 * — the token's documented scope list is under-counted in
 * your Cloudflare API token store).
 *
 * Usage:
 *   CFUT_TOKEN=... ZONE_ID=... node scripts/purge-cache.mjs
 *
 * In CI, export both env vars and the postdeploy chain in package.json
 * (`"deploy": "wrangler deploy && node scripts/purge-cache.mjs"`) handles
 * the rest.
 *
 * To purge only specific files, set PURGE_URLS to a comma-separated list
 * of absolute URLs. Default purges every marketing-surface URL.
 */
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(__dirname, '..');

// ---------------------------------------------------------------------------
// 1. Resolve config: env vars first, then .dev.vars (local dev convenience).
// ---------------------------------------------------------------------------
function loadDevVars() {
  const p = resolve(projectRoot, '.dev.vars');
  if (!existsSync(p)) return {};
  const out = {};
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)\s*=\s*"?([^"]*)"?\s*$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

const devVars = loadDevVars();
const TOKEN = process.env.CFUT_TOKEN || devVars.CFUT_TOKEN;
const ZONE_ID = process.env.CFONE_ZONE_ID || process.env.CF_ZONE_ID || devVars.CFONE_ZONE_ID || '9f300065a436e6f73d9d86a13f49607c';

if (!TOKEN) {
  console.error('purge-cache: CFUT_TOKEN is not set. Add it to .dev.vars or export it.');
  process.exit(1);
}

// ---------------------------------------------------------------------------
// 2. Build the URL list. Default: every marketing surface page + the OG image
//    + the 2 newest mockup images.
// ---------------------------------------------------------------------------
const ZONE = 'tidy.tidyhq.app';
const DEFAULT_URLS = [
  `https://${ZONE}/`,
  `https://${ZONE}/index.html`,
  `https://${ZONE}/about`,
  `https://${ZONE}/about.html`,
  `https://${ZONE}/contact`,
  `https://${ZONE}/contact.html`,
  `https://${ZONE}/privacy`,
  `https://${ZONE}/privacy.html`,
  `https://${ZONE}/terms`,
  `https://${ZONE}/terms.html`,
  `https://${ZONE}/imgs/og.png`,
  `https://${ZONE}/imgs/calculator.png`,
  `https://${ZONE}/imgs/invoice.png`,
];

const PURGE_URLS = (process.env.PURGE_URLS || DEFAULT_URLS.join(','))
  .split(',')
  .map((u) => u.trim())
  .filter(Boolean);

// ---------------------------------------------------------------------------
// 3. Hit Cloudflare's purge_cache endpoint.
// ---------------------------------------------------------------------------
const url = `https://api.cloudflare.com/client/v4/zones/${ZONE_ID}/purge_cache`;
const body = JSON.stringify({ files: PURGE_URLS });

console.log(`purge-cache: purging ${PURGE_URLS.length} URL(s) on zone ${ZONE_ID}`);

const res = await fetch(url, {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${TOKEN}`,
    'Content-Type': 'application/json',
  },
  body,
});

const json = await res.json();
if (res.ok && json.success) {
  console.log(`purge-cache: ok (${json.result?.id || 'no-id'})`);
  process.exit(0);
} else {
  console.error(`purge-cache: failed (${res.status})`);
  console.error(JSON.stringify(json, null, 2));
  process.exit(1);
}
