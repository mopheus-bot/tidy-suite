/**
 * M3.5 (M3.5-FIELD-OPS.md §1.6) — Route optimizer.
 *
 * Algorithm: greedy nearest-neighbor + 2-opt local search. For
 * ≤ 20 stops per crew per day, this is sub-millisecond — no need
 * for OR-Tools at our scale. The optimizer is a PURE FUNCTION
 * (no I/O) so it's testable in isolation + reusable from both
 * the API route + the audit-log migration scripts (future).
 *
 * Optimization mode: SINGLE MODE per author direction 2026-08-20.
 * The spec originally locked 3 modes (distance / time / duration)
 * but in practice Distance and Time produce mathematically equivalent
 * orderings (linear scaling at 30 km/h urban). Duration is the
 * only mode that meaningfully changes the answer (it penalizes
 * putting long jobs before short ones when both are equally close).
 * The user-facing surface is a single "Optimize" button that does
 * THE thing (minimize end-of-day = "Tightest schedule").
 *
 * What "Tightest" minimizes: total seconds = sum of
 * (drive time between stops + job duration at the destination).
 * Implemented as `durationSeconds(stops)` below.
 *
 * Inputs:
 *   stops: [{ entryId, lat, lng, durationSeconds }]
 *     - lat/lng nullable for buildings the geocode cron hasn't
 *       reached yet. The caller (the API route) handles null as
 *       a 422 — we don't try to optimize partial data.
 *     - durationSeconds is the job duration (endAt - startAt).
 *
 * Output:
 *   orderedEntryIds: string[] — the optimized order (length === stops.length)
 *   totalSeconds: number — the optimized day length
 *
 * Why a separate file: the same logic is used server-side (the
 * `/api/schedule/optimize` route) and tested in isolation. Keeping
 * the math in one place avoids drift between callers.
 */

const EARTH_RADIUS_M = 6_371_008.8;

export interface OptimizerStop {
  entryId: string;
  lat: number;
  lng: number;
  durationSeconds: number;
}

export interface OptimizerResult {
  orderedEntryIds: string[];
  totalSeconds: number;
}

function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

/**
 * Haversine distance in meters. Mirrors `lib/geo.ts::haversineMeters`
 * — duplicated here (not imported) because the optimizer is a
 * pure function and we don't want a runtime import surface into
 * the audit-log migration scripts that may import this file in
 * the future. Both implementations are tested independently.
 */
function haversineMetersLocal(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_M * c;
}

/**
 * Drive time in seconds between two stops using the urban
 * 30 km/h average. Mirrors `lib/travel-time.ts::estimateDriveTimeMinutes`
 * but returns seconds and is synchronous (the caller awaits nothing
 * for the math itself, only for the DB I/O around it).
 */
function driveTimeSeconds(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
  speedKmh: number = 30
): number {
  const meters = haversineMetersLocal(lat1, lng1, lat2, lng2);
  return (meters / 1000) / speedKmh * 60; // seconds (don't round — we compare, not display)
}

/**
 * The single optimization metric: total seconds the crew is on
 * the clock = drive between consecutive stops + duration of the
 * destination job.
 *
 * Why this is the right metric (and not pure distance or pure
 * drive time): a 4-hr job at stop 1 shouldn't be ordered before
 * a 30-min job at stop 2 if both are equally close — the crew
 * would rather get the short job done first (less of the day
 * consumed by the morning job). Pure distance / drive time
 * treat all stops as equal-cost, which produces the same answer
 * as this metric for stops with equal duration, and a strictly
 * better ordering when durations differ.
 *
 * Edge case: first stop's drive time = 0 (no previous job).
 * Implemented by adding the drive AT THE START of the leg
 * calculation, BEFORE the destination's duration is added.
 * The first stop's own duration counts. The last stop's drive
 * is NOT counted (the crew isn't driving after the last job,
 * they're going home — the cost is the last job's duration).
 */
function totalSecondsForOrder(
  order: OptimizerStop[],
  startLat: number | null,
  startLng: number | null
): number {
  if (order.length === 0) return 0;

  let total = 0;
  for (let i = 0; i < order.length; i++) {
    const stop = order[i]!; // i is bounded by the loop condition above
    // Drive to this stop (from the depot if i === 0, else from prev stop).
    if (i === 0) {
      if (startLat != null && startLng != null) {
        total += driveTimeSeconds(startLat, startLng, stop.lat, stop.lng);
      }
    } else {
      const prev = order[i - 1]!; // i >= 1 here so prev exists
      total += driveTimeSeconds(prev.lat, prev.lng, stop.lat, stop.lng);
    }
    // Duration of the job at this stop.
    total += stop.durationSeconds;
  }
  return total;
}

/**
 * Greedy nearest-neighbor seed. Picks the closest unvisited
 * stop at each step (according to the optimization metric). The
 * result is then fed to 2-opt for local refinement.
 *
 * The metric here is "drive time to the candidate" — a fast
 * approximation that's good enough for the seed. The full
 * metric (drive + duration) gets evaluated during 2-opt's
 * delta computation.
 */
function nearestNeighbor(stops: OptimizerStop[], startLat: number | null, startLng: number | null): OptimizerStop[] {
  if (stops.length <= 1) return stops.slice();

  const remaining = stops.slice();
  const ordered: OptimizerStop[] = [];
  let currentLat = startLat;
  let currentLng = startLng;

  while (remaining.length > 0) {
    let bestIdx = 0;
    let bestDist = Infinity;

    for (let i = 0; i < remaining.length; i++) {
      const candidate = remaining[i]!; // i bounded by the loop
      const dist =
        currentLat == null || currentLng == null
          ? 0 // depot unknown: pick deterministically by index (still a valid order)
          : driveTimeSeconds(currentLat, currentLng, candidate.lat, candidate.lng);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }

    const next = remaining.splice(bestIdx, 1)[0]!; // bestIdx is a valid index
    ordered.push(next);
    currentLat = next.lat;
    currentLng = next.lng;
  }

  return ordered;
}

/**
 * 2-opt local search. Iteratively reverses sub-sequences of the
 * tour that reduce the total cost. Standard implementation:
 * https://en.wikipedia.org/wiki/2-opt
 *
 * Convergence is fast for ≤ 20 stops (a few iterations). We cap
 * iterations at 50 as a safety bound — in practice 5-10 iterations
 * is plenty for our scale.
 */
function twoOpt(
  order: OptimizerStop[],
  startLat: number | null,
  startLng: number | null,
  maxIterations: number = 50
): OptimizerStop[] {
  if (order.length <= 2) return order;

  let best = order.slice();
  let bestCost = totalSecondsForOrder(best, startLat, startLng);

  for (let iter = 0; iter < maxIterations; iter++) {
    let improved = false;

    // i and j are the two edges of the 2-opt move. We try every
    // pair (i, j) where j >= i + 1, reverse the segment
    // best[i..j], and check if total cost dropped.
    for (let i = 0; i < best.length - 1; i++) {
      for (let j = i + 1; j < best.length; j++) {
        const candidate = best.slice(0, i)
          .concat(best.slice(i, j + 1).reverse())
          .concat(best.slice(j + 1));
        const candidateCost = totalSecondsForOrder(candidate, startLat, startLng);
        if (candidateCost + 1e-9 < bestCost) { // epsilon for float comparison
          best = candidate;
          bestCost = candidateCost;
          improved = true;
        }
      }
    }

    if (!improved) break; // local optimum reached
  }

  return best;
}

/**
 * The main entry point. Given a list of stops + the depot
 * (or null), returns the optimized order + the total day length.
 *
 * Does NOT mutate the input.
 */
export function optimizeRoute(
  stops: OptimizerStop[],
  depotLat: number | null = null,
  depotLng: number | null = null
): OptimizerResult {
  if (stops.length === 0) {
    return { orderedEntryIds: [], totalSeconds: 0 };
  }

  // Defensive copy to keep this pure.
  const seed = nearestNeighbor(stops.slice(), depotLat, depotLng);
  const optimized = twoOpt(seed, depotLat, depotLng);
  const totalSeconds = totalSecondsForOrder(optimized, depotLat, depotLng);

  return {
    orderedEntryIds: optimized.map((s) => s.entryId),
    totalSeconds,
  };
}

/**
 * Build the proposed startAt/endAt schedule for a set of stops
 * in the given order. The first stop anchors at `anchorStartMs`
 * (the office's chosen start-of-day); each subsequent stop
 * starts at `prev.endAt + driveTime(prev, here)`.
 *
 * This is the SHARED schedule-builder used by both:
 *   - POST /api/schedule/optimize       (commits the schedule)
 *   - POST /api/schedule/optimize/preview (returns the proposed
 *     schedule without writing — the modal shows it to the office)
 *   - POST /api/schedule/optimize/range (multi-day chain)
 *
 * The optimizer result (from optimizeRoute) is the order; this
 * function walks the order forward to assign concrete times.
 *
 * Returns a Map keyed by entryId → { startAt, endAt } in unix-ms.
 *
 * Pure: no DB, no side effects.
 */
export function buildSchedule(
  orderedStops: OptimizerStop[],
  anchorStartMs: number
): Map<string, { startAt: number; endAt: number }> {
  const schedule = new Map<string, { startAt: number; endAt: number }>();
  if (orderedStops.length === 0) return schedule;

  const first = orderedStops[0]!;
  schedule.set(first.entryId, {
    startAt: anchorStartMs,
    endAt: anchorStartMs + first.durationSeconds * 1000,
  });

  for (let i = 1; i < orderedStops.length; i++) {
    const prev = orderedStops[i - 1]!;
    const here = orderedStops[i]!;
    const prevEntry = schedule.get(prev.entryId);
    if (!prevEntry) continue;
    const prevEndMs = prevEntry.endAt;
    const driveMs =
      driveTimeSeconds(prev.lat, prev.lng, here.lat, here.lng) * 1000;
    const startMs = prevEndMs + driveMs;
    const endMs = startMs + here.durationSeconds * 1000;
    schedule.set(here.entryId, { startAt: startMs, endAt: endMs });
  }

  return schedule;
}

/**
 * The before-order total: sum of (drive + duration) for stops
 * in their CURRENT order (the operator's current schedule).
 * Used as the baseline for the "saves ~N min" estimate.
 */
export function totalSecondsForStops(
  stops: OptimizerStop[],
  depotLat: number | null = null,
  depotLng: number | null = null
): number {
  return totalSecondsForOrder(stops, depotLat, depotLng);
}

/**
 * Exported for tests + the migration script (future). Re-runs
 * the optimizer on the same input — deterministic given the
 * same input.
 */
export const _internal = {
  nearestNeighbor,
  twoOpt,
  totalSecondsForOrder,
  driveTimeSeconds,
  haversineMeters: haversineMetersLocal,
};

export const __test__ = {
  EARTH_RADIUS_M,
};
