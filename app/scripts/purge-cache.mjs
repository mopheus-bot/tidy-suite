#!/usr/bin/env node
/**
 * Purge Cloudflare edge cache for the Tidy marketing surface after a deploy.
 *
 * Without this, users see stale assets for up to the cache TTL after every
 * `wrangler deploy`. The `cfut_` token has `cache:purge` scope.
 *
 * Token sources (tried in order): CFUT_TOKEN, CLOUDFLARE_API_TOKEN. The
 * first valid one wins. If both are missing or 401, this script WARNS
 * and exits 0 — the Worker has already shipped via `wrangler deploy`,
 * and failing the deploy on a dead cache-purge token blocks future
 * deploys (verified 2026-08-11 after the cfut_ token expired).
 *
 * Usage:
 *   CFUT_TOKEN=... node scripts/purge-cache.mjs   # preferred
 *   CLOUDFLARE_API_TOKEN=... node scripts/purge-cache.mjs   # fallback
 *   ZONE_ID=... node scripts/purge-cache.mjs      # optional, default = tidyhq.app zone
 *
 * In CI, export one of the token env vars and the postdeploy chain in
 * package.json (`"deploy": "wrangler deploy && node scripts/purge-cache.mjs"`)
 * handles the rest.
 *
 * To purge only specific files, set PURGE_URLS to a comma-separated list
 * of absolute URLs. Default purges every marketing-surface URL.
 *
 * 401/403 = "token rejected" — try the next, then warn + exit 0.
 * 5xx / network error = "real problem" — exit 1.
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
// PR-2026-08-11 fix: try multiple token sources. CFUT_TOKEN is the
// dedicated cache:purge token; CLOUDFLARE_API_TOKEN is the broader
// account token (often works too if it has cache:purge scope). We
// try both so the user can put either in .dev.vars.
const TOKENS_TO_TRY = [
  process.env.CFUT_TOKEN || devVars.CFUT_TOKEN,
  process.env.CLOUDFLARE_API_TOKEN || devVars.CLOUDFLARE_API_TOKEN,
].filter(Boolean);
const ZONE_ID = process.env.CFONE_ZONE_ID || process.env.CF_ZONE_ID || devVars.CFONE_ZONE_ID || '00000000000000000000000000000000';

if (TOKENS_TO_TRY.length === 0) {
  // PR-2026-08-11 fix: don't fail the deploy on a missing token. The
  // Worker has already shipped via `wrangler deploy`; the cache
  // purge is best-effort. Exit 0 with a clear warning so the user
  // notices but `pnpm deploy` still succeeds.
  console.warn('purge-cache: no token set. Add CFUT_TOKEN (cache:purge scope) to .dev.vars.');
  console.warn('purge-cache: skipping. Marketing surface will serve from cache until TTL expires.');
  process.exit(0);
}

// ---------------------------------------------------------------------------
// 2. Build the URL list. Default: every marketing surface page + the OG image
//    + the 2 newest mockup images.
// ---------------------------------------------------------------------------
const ZONE = 'tidyhq.app';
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
// 3. Hit Cloudflare's purge_cache endpoint. Try each token until one
//    works. PR-2026-08-11 fix: an auth error (401) on ALL tokens is
//    a "warn + exit 0" — the Worker has already shipped via
//    `wrangler deploy`, the cache-purge is best-effort, and failing
//    the deploy on a dead cache-purge token blocks future deploys.
//    A 5xx or network error is still fatal — that's a real problem.
// ---------------------------------------------------------------------------
const url = `https://api.cloudflare.com/client/v4/zones/${ZONE_ID}/purge_cache`;
const body = JSON.stringify({ files: PURGE_URLS });

console.log(`purge-cache: purging ${PURGE_URLS.length} URL(s) on zone ${ZONE_ID} (${TOKENS_TO_TRY.length} token(s) to try)`);

let lastError = null;
for (let i = 0; i < TOKENS_TO_TRY.length; i++) {
  const TOKEN = TOKENS_TO_TRY[i];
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
    console.log(`purge-cache: ok with token #${i + 1} (purge id: ${json.result?.id || 'no-id'})`);
    process.exit(0);
  }
  // 401/403 = auth error. Try the next token. 5xx and network
  // errors are fatal.
  if (res.status === 401 || res.status === 403) {
    lastError = { status: res.status, json, tokenIndex: i + 1 };
    console.warn(`purge-cache: token #${i + 1} rejected (${res.status})`);
    continue;
  }
  // Non-auth error: fatal.
  console.error(`purge-cache: failed (${res.status})`);
  console.error(JSON.stringify(json, null, 2));
  process.exit(1);
}

// All tokens failed with 401/403. Warn and exit 0 so the deploy
// doesn't fail — the Worker has shipped, the marketing surface
// will serve from cache until TTL or a manual purge.
console.error('purge-cache: all tokens rejected. Last error:');
console.error(JSON.stringify(lastError, null, 2));
console.warn('');
console.warn('purge-cache: SKIPPING (deploy will continue).');
console.warn('purge-cache: The Worker shipped successfully — only the marketing-surface cache is stale.');
console.warn('purge-cache: To fix: generate a new API token with cache:purge scope at');
console.warn('  https://dash.cloudflare.com/profile/api-tokens');
console.warn('  and add it as CFUT_TOKEN in app/.dev.vars');
process.exit(0);
