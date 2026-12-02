/**
 * M3.5 (M3.5-FIELD-OPS.md §1.6 / §3.3 / §6 Task #2) — Geocode provider
 * chain for the buildings backfill cron.
 *
 * What this does:
 *   1. Given a US street address (the `buildings.address` column),
 *      turn it into (lat, lng) so the M3.5 dispatch optimize
 *      (Task #5, shipped 2026-08-20) + the travel-time check (PR 4,
 *      shipped 2026-08-19) can fire.
 *   2. Provider chain: Mapbox primary, Nominatim (OpenStreetMap)
 *      fallback. The chain is configurable via env vars
 *      (GEOCODE_PROVIDER_PRIMARY + GEOCODE_PROVIDER_FALLBACK) so
 *      ops can swap order without a code change.
 *   3. Backoff math: per-row retry cadence per attempt number
 *      (30d, 60d, 120d, 240d, 365d, then stop). The cadence resets
 *      if the operator edits the building (buildings.updatedAt
 *      advances past attempts.lastAttemptAt).
 *   4. Throttling: 1 req/sec to Nominatim (their free-tier TOS).
 *      Mapbox's free tier allows more; we throttle to the same
 *      rate as a safety net against the cron's batch size.
 *
 * Why a provider chain:
 *   Mapbox has better US address coverage but requires an API key
 *   as a `wrangler secret`. Nominatim is free, no API key, but
 *   less accurate on edge cases. Either alone is a single point of
 *   failure. Either failing → fall through to the other → if both
 *   fail → record the failure + backoff for 30d per the cadence.
 *
 * Why backoff math here (not in cron.ts):
 *   The same function is called by the cron AND by the one-shot
 *   CLI script `scripts/backfill-buildings-geocodes.ts`. Keeping
 *   the math in one place avoids drift.
 *
 * PURE-FUNCTION design (no D1 imports, no fetch imports at module
 * top — both are passed in / called lazily). This keeps the lib
 * testable in isolation (no global mocks for D1 or fetch needed).
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const PROVIDER_TIMEOUT_MS = 5000;

/**
 * The retry cadence, indexed by attempt number (0-based).
 *   attempt 0 = first attempt (no prior state)
 *   attempt 1 = 1st retry (30d after first attempt)
 *   attempt 2 = 2nd retry (60d after)
 *   ... doubling each time, capped at 365d (1 year)
 *   attempt 5+ = stop retrying
 *
 * Returns the delay in ms (positive integer, or null = "stop
 * retrying"). The user-facing description: "30 months ++, up to
 * a year, then stop." Per author direction 2026-08-20, the
 * cadence doubles from a 30-day starting point until the cap.
 */
export function nextRetryDelayMs(attempt: number): number | null {
  if (attempt < 1) return 30 * DAY_MS; // first retry wait
  if (attempt >= 5) return null; // stop after 5 retries (~2.25y)
  const baseDays = 30;
  const days = Math.min(baseDays * Math.pow(2, attempt - 1), 365);
  return days * DAY_MS;
}

/**
 * The shape stored in `buildings.geocode_attempts` (JSON column).
 * `count` is the number of FAILED attempts so far. `nextRetryAt`
 * is the unix-ms timestamp at which the cron should retry.
 * `provider` records which provider made the most recent attempt
 * (for ops debugging).
 */
export interface GeocodeAttempts {
  count: number;
  lastAttemptAt: number; // unix ms
  nextRetryAt: number | null; // unix ms, or null = "stopped, won't retry"
  provider: 'mapbox' | 'nominatim' | null;
  lastError?: string;
}

export const MAX_ATTEMPTS_BEFORE_STOP = 5;

/**
 * Given the current attempts state + the latest error outcome,
 * return the new attempts state.
 *
 *   - success → null (clear the attempts; the row is geocoded now)
 *   - failure → bump count, set lastAttemptAt, compute nextRetryAt
 *               per the cadence
 *   - if building was updated since lastAttemptAt, reset count to 0
 *     (operator fixed the address → fresh start)
 */
export function updateAttempts(
  current: GeocodeAttempts | null,
  outcome:
    | { kind: 'success'; provider: 'mapbox' | 'nominatim'; buildingUpdatedAt: number }
    | { kind: 'failure'; provider: 'mapbox' | 'nominatim'; error: string; buildingUpdatedAt: number },
  nowMs: number = Date.now()
): GeocodeAttempts | null {
  // "If the user hasn't updated" — the author direction 2026-08-20.
  // If buildings.updatedAt is newer than the last attempt timestamp,
  // treat it as a fresh start (operator edited the address).
  if (current && outcome.buildingUpdatedAt > current.lastAttemptAt) {
    current = null;
  }

  if (outcome.kind === 'success') {
    return null;
  }

  const count = (current?.count ?? 0) + 1;
  if (count > MAX_ATTEMPTS_BEFORE_STOP) {
    return {
      count,
      lastAttemptAt: nowMs,
      nextRetryAt: null, // give up
      provider: outcome.provider,
      lastError: outcome.error,
    };
  }
  const delay = nextRetryDelayMs(count);
  return {
    count,
    lastAttemptAt: nowMs,
    nextRetryAt: delay === null ? null : nowMs + delay,
    provider: outcome.provider,
    lastError: outcome.error,
  };
}

/**
 * Should the cron retry this building at this moment?
 *   - null attempts + null lat → yes (never attempted)
 *   - null attempts + non-null lat → no (already geocoded)
 *   - non-null attempts + nextRetryAt null → no (gave up)
 *   - non-null attempts + nextRetryAt > now → no (too soon)
 *   - non-null attempts + nextRetryAt <= now → yes
 *
 * The "user updated" reset is handled by updateAttempts above.
 */
export function shouldAttempt(
  attempts: GeocodeAttempts | null,
  lat: number | null,
  lng: number | null,
  nowMs: number = Date.now()
): boolean {
  if (lat == null || lng == null) {
    if (!attempts) return true; // never tried
    if (attempts.nextRetryAt == null) return false; // gave up
    return attempts.nextRetryAt <= nowMs;
  }
  return false; // already geocoded
}

// =============================================================================
// Provider chain
// =============================================================================

export type ProviderName = 'mapbox' | 'nominatim';

export interface GeocodeResult {
  lat: number;
  lng: number;
  provider: ProviderName;
}

export class GeocodeError extends Error {
  constructor(public provider: ProviderName, message: string, public details?: unknown) {
    super(`${provider}: ${message}`);
    this.name = 'GeocodeError';
  }
}

/**
 * Fetch wrapper with a timeout. Honors the standard AbortController
 * pattern. Centralized so the two providers share the timeout shape.
 */
async function fetchWithTimeout(
  url: string,
  options: RequestInit,
  timeoutMs: number = PROVIDER_TIMEOUT_MS
): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Mapbox provider — https://docs.mapbox.com/api/search/geocoding/
 * Returns { lat, lng } on the first matching result, or throws
 * GeocodeError. The free tier is 100k req/month (well under Tidy
 * scale). Mapbox requires an API token in the `?access_token=`
 * query param.
 */
export async function geocodeViaMapbox(
  address: string,
  mapboxToken: string
): Promise<{ lat: number; lng: number }> {
  const url =
    'https://api.mapbox.com/geocoding/v5/mapbox.places/' +
    encodeURIComponent(address) +
    '.json?limit=1&types=address&access_token=' +
    encodeURIComponent(mapboxToken);
  let resp: Response;
  try {
    resp = await fetchWithTimeout(url, {
      method: 'GET',
      headers: { 'Accept': 'application/json' },
    });
  } catch (err) {
    throw new GeocodeError('mapbox', 'network error', err);
  }
  if (!resp.ok) {
    throw new GeocodeError('mapbox', `HTTP ${resp.status}`);
  }
  let body: unknown;
  try {
    body = await resp.json();
  } catch (err) {
    throw new GeocodeError('mapbox', 'invalid JSON', err);
  }
  const features = (body as { features?: Array<{ geometry?: { coordinates?: [number, number] } }> }).features;
  if (!features || features.length === 0) {
    throw new GeocodeError('mapbox', 'no results');
  }
  const coords = features[0]?.geometry?.coordinates;
  if (!coords || coords.length < 2) {
    throw new GeocodeError('mapbox', 'malformed result');
  }
  // Mapbox returns [lng, lat], not [lat, lng]. The Mapbox docs
  // are explicit on this. Don't get caught.
  const lng = coords[0];
  const lat = coords[1];
  if (typeof lat !== 'number' || typeof lng !== 'number') {
    throw new GeocodeError('mapbox', 'non-numeric coords');
  }
  return { lat, lng };
}

/**
 * Nominatim (OpenStreetMap) provider — https://nominatim.org/release-docs/develop/api/Overview/
 * The TOS requires:
 *   1. Max 1 req/sec (we enforce this with the throttle())
 *   2. A descriptive User-Agent (we set it to the env-var-provided
 *      contact email + the app URL)
 * Returns { lat, lng } on the first result, or throws.
 */
export async function geocodeViaNominatim(
  address: string,
  baseUrl: string,
  contactEmail: string
): Promise<{ lat: number; lng: number }> {
  const url = baseUrl.replace(/\/+$/, '') +
    '/search?q=' + encodeURIComponent(address) + '&format=json&limit=1';
  let resp: Response;
  try {
    resp = await fetchWithTimeout(url, {
      method: 'GET',
      headers: {
        'Accept': 'application/json',
        // Nominatim TOS requirement: a descriptive User-Agent that
        // identifies the app + a contact. They actively block requests
        // with default UAs.
        'User-Agent': `Tidy/${contactEmail} (+https://tidyhq.app)`,
      },
    });
  } catch (err) {
    throw new GeocodeError('nominatim', 'network error', err);
  }
  if (!resp.ok) {
    throw new GeocodeError('nominatim', `HTTP ${resp.status}`);
  }
  let body: unknown;
  try {
    body = await resp.json();
  } catch (err) {
    throw new GeocodeError('nominatim', 'invalid JSON', err);
  }
  const arr = body as Array<{ lat?: string | number; lon?: string | number }>;
  if (!arr || arr.length === 0) {
    throw new GeocodeError('nominatim', 'no results');
  }
  // Nominatim returns lat/lng as STRINGS ("40.7589..."), not numbers.
  // Parse explicitly so we don't get a NaN surprise downstream.
  const latStr = String(arr[0]?.lat ?? '');
  const lngStr = String(arr[0]?.lon ?? '');
  const lat = parseFloat(latStr);
  const lng = parseFloat(lngStr);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    throw new GeocodeError('nominatim', `non-numeric coords (${latStr}, ${lngStr})`);
  }
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    throw new GeocodeError('nominatim', `out-of-range coords (${lat}, ${lng})`);
  }
  return { lat, lng };
}

/**
 * The provider-chain resolver. Mapbox first (if token configured),
 * Nominatim second (always — Nominatim is the safety net even
 * without a Mapbox token).
 *
 * Returns the result + the provider that succeeded. Throws
 * GeocodeError if BOTH providers fail (the cron records this as
 * a failure and the backoff math kicks in).
 */
export async function geocodeAddress(
  address: string,
  config: {
    mapboxToken?: string;
    nominatimBaseUrl?: string;
    nominatimContactEmail?: string;
    primary?: ProviderName;
    fallback?: ProviderName;
  }
): Promise<GeocodeResult> {
  const primary = config.primary ?? 'mapbox';
  const fallback = config.fallback ?? 'nominatim';
  const nominatimBaseUrl = config.nominatimBaseUrl ?? 'https://nominatim.openstreetmap.org';
  const nominatimContactEmail = config.nominatimContactEmail ?? 'operator@example.com';

  const order: ProviderName[] = [primary, fallback];

  let lastError: GeocodeError | null = null;
  for (const provider of order) {
    if (provider === 'mapbox') {
      if (!config.mapboxToken) continue; // skip if no token
      try {
        const r = await geocodeViaMapbox(address, config.mapboxToken);
        return { ...r, provider: 'mapbox' };
      } catch (err) {
        lastError = err instanceof GeocodeError ? err : new GeocodeError('mapbox', 'unknown', err);
        // fall through to Nominatim
      }
    } else if (provider === 'nominatim') {
      try {
        const r = await geocodeViaNominatim(address, nominatimBaseUrl, nominatimContactEmail);
        return { ...r, provider: 'nominatim' };
      } catch (err) {
        lastError = err instanceof GeocodeError ? err : new GeocodeError('nominatim', 'unknown', err);
        // fall through (or exit if no fallback)
      }
    }
  }
  // Both providers failed.
  throw lastError ?? new Error('all providers failed (no error captured)');
}

// =============================================================================
// Throttle
// =============================================================================

/**
 * Ensures >= 1 second between successive calls. Centralized so the
 * cron and the one-shot script share the same throttle (no point
 * running both at once — they'd slam Nominatim).
 *
 * Use:
 *   const throttle = createThrottle(1100); // 1.1s for headroom
 *   for (const building of batch) {
 *     await throttle();
 *     await geocodeAddress(...);
 *   }
 *
 * Note: the 1 req/sec limit is a Nominatim-specific constraint.
 * Mapbox allows much more (the free tier is 100k req/month). When
 * the chain runs on Mapbox, the 1.1s throttle still works but is
 * conservative — it keeps the cron's batch run time bounded.
 */
export function createThrottle(intervalMs: number = 1100) {
  let lastCall = 0;
  return async function throttle(): Promise<void> {
    const now = Date.now();
    const elapsed = now - lastCall;
    if (elapsed < intervalMs) {
      await new Promise<void>((r) => setTimeout(r, intervalMs - elapsed));
    }
    lastCall = Date.now();
  };
}

export const GEOCODE_THROTTLE_INTERVAL_MS = 1100;

/**
 * Re-export DAY_MS for the cron module so it doesn't have to know
 * about the calendar math. Constant + obvious name.
 */
export const GEOCODE_DAY_MS = DAY_MS;
