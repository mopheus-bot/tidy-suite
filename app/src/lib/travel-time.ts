/**
 * M3.5 (M3.5-FIELD-OPS.md §1.2) — travel-time estimation.
 *
 * The dispatch dnd + the /api/schedule/entries/:id PATCH route use
 * this helper to validate that a crew's previous job ends + travel
 * time BEFORE the new job starts. The check is a SOFT WARNING
 * (Q8) — the operator can override with the "Assign anyway" flow.
 *
 * Drive time source: Haversine for the MVP (free, in-app, no API
 * key). The upgrade path is Mapbox Matrix API when the operator
 * asks for "real drive time" — the abstraction is the same, the
 * provider is a config swap. The abstraction lives here:
 * `estimateDriveTimeMinutes()` is the only function the rest of
 * the codebase calls.
 *
 * Speed model: 30 km/h urban average. This is the M3.5 default
 * (locked 2026-08-19 per Q10's neighborhood estimate). Both urban
 * and suburban cleaning crews typically travel 15-30 minutes
 * between jobs; 30 km/h is the midpoint. Future polish could
 * detect "long commute" (>30 km) and switch to a longer-distance
 * model (e.g. 50 km/h suburban).
 */
import { haversineMeters, isValidLatLng } from './geo';

/** Average urban driving speed in km/h. Tidy config default. */
export const URBAN_SPEED_KMH = 30;

/**
 * Estimate drive time between two lat/lng points. Returns minutes
 * (rounded UP to the nearest minute — the dispatch check is "would
 * the crew be X minutes late?" and rounding UP makes the check
 * more conservative, which is what the office wants).
 *
 * Inputs are decimal degrees. If either building is missing
 * lat/lng (the geocode backfill cron hasn't reached it yet) or
 * the coordinates are invalid, returns null. The caller treats
 * null as "no travel-time data available, skip the check" — the
 * check is a soft warning, so silence is OK.
 */
export function estimateDriveTimeMinutes(
  lat1: number | null,
  lng1: number | null,
  lat2: number | null,
  lng2: number | null,
  speedKmh: number = URBAN_SPEED_KMH
): number | null {
  if (lat1 == null || lng1 == null || lat2 == null || lng2 == null) return null;
  if (!isValidLatLng(lat1, lng1) || !isValidLatLng(lat2, lng2)) return null;
  if (speedKmh <= 0) return null;

  const meters = haversineMeters(lat1, lng1, lat2, lng2);
  if (!isFinite(meters)) return null;

  // meters / 1000 = km. km / speedKmh = hours. * 60 = minutes.
  // Round UP so the warning is conservative (the warning says "you'd
  // be X min late" — round in the direction that's safer for the
  // operator's schedule).
  const minutes = (meters / 1000) / speedKmh * 60;
  return Math.ceil(minutes);
}

/**
 * The "should I warn?" check. Given the previous job's endAt and
 * the new job's startAt, plus the drive time between them,
 * returns true if the crew would be late.
 *
 * The threshold is "strictly greater than" (>) — if the previous
 * job ends EXACTLY when the new one starts, no warning (the office
 * might be running back-to-back at the same site, which is fine).
 */
export function isTravelTimeConflict(
  previousEndAt: number,
  newStartAt: number,
  driveTimeMinutes: number | null
): boolean {
  if (driveTimeMinutes == null) return false;
  const newStartMs = previousEndAt + driveTimeMinutes * 60 * 1000;
  return newStartMs > newStartAt;
}

/**
 * The "push to next slot" suggestion. Given the previous job's
 * endAt + drive time, returns the earliest startMs that doesn't
 * conflict. Used by the "Push to next slot" button in the dispatch
 * warning UI.
 */
export function suggestedNextSlotStart(
  previousEndAt: number,
  driveTimeMinutes: number | null,
  bufferMinutes: number = 5
): number {
  if (driveTimeMinutes == null) return previousEndAt;
  // + drive time + 5 minute buffer (the office usually wants a
  // couple of minutes for the crew to wrap up + start the next job).
  return previousEndAt + (driveTimeMinutes + bufferMinutes) * 60 * 1000;
}
