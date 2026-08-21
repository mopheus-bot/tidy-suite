/**
 * Geo helpers — M3 (archive/V2-M3-SCHEDULING-TIMEKEEPING.md).
 *
 * Single source of truth for the Haversine distance calculation
 * used by the geofence check on clock-in. Pure functions, no I/O.
 *
 * Why a separate lib: the same logic is used server-side (verifying
 * a clock-in request) and could be used client-side (previewing
 * the distance before submit). Keeping the math in one place avoids
 * drift between the two.
 */

const EARTH_RADIUS_M = 6_371_008.8; // mean Earth radius in meters (IUGG)

/**
 * Great-circle distance between two lat/lng points using the
 * Haversine formula. Returns meters.
 *
 * Inputs are decimal degrees. Returns NaN for invalid inputs
 * (e.g. lat out of range, lng out of range). The route layer
 * should validate inputs before calling.
 */
export function haversineMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  if (!isFinite(lat1) || !isFinite(lng1) || !isFinite(lat2) || !isFinite(lng2)) {
    return NaN;
  }
  if (lat1 < -90 || lat1 > 90 || lat2 < -90 || lat2 > 90) return NaN;
  if (lng1 < -180 || lng1 > 180 || lng2 < -180 || lng2 > 180) return NaN;

  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_M * c;
}

/**
 * Validate a lat/lng pair. Returns true if both are finite numbers
 * in the valid range. The route layer calls this before
 * `haversineMeters` so the distance function can stay simple.
 */
export function isValidLatLng(lat: number, lng: number): boolean {
  return (
    isFinite(lat) && isFinite(lng) &&
    lat >= -90 && lat <= 90 &&
    lng >= -180 && lng <= 180
  );
}

/**
 * Format a distance for the UI. "120 m" for under 1km, "1.4 km"
 * for over. Rounds to nearest 10 m under 1km, nearest 100 m over.
 */
export function formatDistance(meters: number): string {
  if (!isFinite(meters) || meters < 0) return '—';
  if (meters < 1000) {
    const rounded = Math.round(meters / 10) * 10;
    return `${rounded} m`;
  }
  const km = meters / 1000;
  return `${km.toFixed(1)} km`;
}
