/**
 * lib/maps-handoff.ts — Pure-function Maps deep-link builder (v2 M3.5 §1.7,
 * Task #7 — Maps handoff, shipped 2026-08-20).
 *
 * The driver experience: the crew taps "Start route" on the mobile
 * crew app (or the office clicks it from the dispatch board entry
 * card / entry popup) and the right Maps app opens with the day's
 * jobs as waypoints in the optimized order.
 *
 * Locked decision (M3.5-Q10, 2026-08-19): **Google first, Apple
 * fallback on iOS without Google, web URL on desktop.** Device-
 * detected via UA.
 *
 * URL schemes (the canonical 3):
 *   - Google Maps (mobile + desktop): `https://www.google.com/maps/dir/?api=1&destination=LAT,LNG&waypoints=LAT,LNG|LAT,LNG&travelmode=driving`
 *   - Google Maps native (iOS app): `comgooglemaps://?daddr=LAT,LNG&waypoints=LAT,LNG|LAT,LNG&directionsmode=driving`
 *   - Apple Maps (iOS): `maps://?daddr=LAT,LNG`
 *   - Web fallback (no Google installed): same as Google Maps URL.
 *
 * The Google Maps app URL scheme on iOS requires the app to be
 * installed. The web URL is the universal fallback — it always works,
 * it just opens a browser tab (not the native Maps app).
 *
 * For multi-stop routes:
 *   - Google Maps web URL supports up to ~23 waypoints (the API
 *     caps). We never hit that limit (≤20 stops per crew per day
 *     per the §2 non-goals).
 *   - Apple Maps supports a single daddr (destination); for
 *     multi-stop, the §1.7 spec says "Apple Maps as a fallback",
 *     so we open the FIRST stop as the destination and the crew
 *     navigates to the rest manually. (Multi-stop Apple Maps
 *     routes aren't a 1-URL deep-link on iOS — they need MKMapItem
 *     arrays or `maps://?saddr=&daddr=&+to:LAT,LNG/` chaining,
 *     which we don't ship v1.)
 *
 * Waypoint ordering: the spec says "in the optimized order, not the
 * address." The backend (`/api/schedule/route`) returns stops in
 * the order the schedule_entries rows appear — which is the
 * optimized order if the office clicked Optimize (the optimizer
 * writes back the new order to the DB). The client doesn't reorder
 * here — it just trusts the order it got.
 *
 * PURE FUNCTION — no D1, no env, no fetch. Easy to unit test.
 * Same shape as the optimizer.ts pattern from Task #5.
 */

export type MapsProvider = 'google' | 'apple' | 'web';

/** One stop on the route. lat/lng are required (the deep-link URL
 *  uses them as the source of truth — Maps re-geocodes if you pass
 *  an address, but lat/lng is exact). label is the building name
 *  for display in the dispatch card / popup. */
export interface RouteStop {
  lat: number;
  lng: number;
  label: string;
}

/** The result of `buildMapsHandoff` — the URL to open + the
 *  provider that produced it (so the client can do the right
 *  fall-through dance: try Google → fall back to Apple → fall
 *  back to web). */
export interface MapsHandoff {
  url: string;
  provider: MapsProvider;
  /** How many stops the URL encodes (the count may be < stops.length
   *  on Apple Maps, which only takes a single destination). */
  encodedStops: number;
  /** When the optimizer hasn't been run for this day (or the
   *  schedule_entries were created in the user's preferred order
   *  already), the order matches `stops` verbatim. Always true for
   *  v1 — we trust the server's order. */
  optimized: boolean;
}

/**
 * Build the right Maps URL for the device + stops.
 *
 * @param ua - the user-agent string from `c.req.header('user-agent')`.
 *   Pass `null` if missing (treated as desktop).
 * @param stops - the ordered route stops (lat/lng/label). Must be
 *   ≥1 stop; throws on empty (the route button should not be shown
 *   if there are no stops).
 * @param originLabel - optional label for the starting point
 *   (e.g. the office address). Display only — Google + Apple
 *   don't accept a textual origin in the deep-link format.
 */
export function buildMapsHandoff(
  ua: string | null,
  stops: ReadonlyArray<RouteStop>,
  originLabel?: string
): MapsHandoff {
  if (stops.length === 0) {
    throw new Error('buildMapsHandoff: at least one stop is required');
  }
  // Validate every stop has a real lat/lng. The optimizer /
  // geocoder should have populated these by now; if not, the
  // route is broken upstream and we should NOT silently build a
  // URL that points to (0,0) in the Atlantic.
  for (let i = 0; i < stops.length; i++) {
    const s = stops[i]!;
    if (!Number.isFinite(s.lat) || !Number.isFinite(s.lng)) {
      throw new Error(`buildMapsHandoff: stop[${i}] has invalid coords (lat=${s.lat}, lng=${s.lng})`);
    }
    if (Math.abs(s.lat) > 90 || Math.abs(s.lng) > 180) {
      throw new Error(`buildMapsHandoff: stop[${i}] coords out of range (lat=${s.lat}, lng=${s.lng})`);
    }
  }

  const device = detectDevice(ua);

  // iOS without Google Maps → Apple. (The Q10 fallback chain.)
  // We can't detect "Google Maps installed" from a UA — there's no
  // standard signal for that. The pragmatic v1: try the Google
  // Maps iOS URL scheme; if it fails (no app to handle it), the
  // browser falls through to the web URL. The web URL works on
  // iOS Safari too — it just opens google.com in the browser, not
  // the app. Operators get a slightly worse experience than native
  // Apple Maps on iOS-without-Google, but it's a v2 polish (the
  // GA cookie check is brittle + Safari ITP makes it unreliable).
  //
  // For v1: iOS → Apple Maps, everything else → Google.
  if (device === 'ios') {
    return {
      url: buildAppleMapsUrl(stops),
      provider: 'apple',
      encodedStops: 1, // Apple Maps v1 takes only the first stop
      optimized: true,
    };
  }

  // Android + desktop → Google Maps. The web URL is the universal
  // fallback (no app required).
  return {
    url: buildGoogleMapsUrl(stops, originLabel),
    provider: 'google',
    encodedStops: stops.length,
    optimized: true,
  };
}

/**
 * Detect the device class from a user-agent string. Returns one of:
 *   - 'ios'        — iPhone/iPad/iPod (any iOS device)
 *   - 'android'    — Android phone/tablet
 *   - 'desktop'    — everything else (the default)
 *
 * The check is intentionally simple — we don't try to distinguish
 * "iPad with iPadOS reporting as Mac" (the newer Safari UA) or
 * "Android tablet vs phone" — both go down the same Maps path.
 *
 * Public so the JS client can do its own UA sniff (the same way
 * `lib/schedule-popup.ts::isMobileCapture` works). Server-side
 * UA detection is the source of truth (the API can return the
 * provider in the response, see `route.ts`).
 */
export function detectDevice(ua: string | null): 'ios' | 'android' | 'desktop' {
  if (!ua) return 'desktop';
  // iOS detection (iPad, iPhone, iPod, plus iPadOS 13+ that
  // sometimes reports as Mac — the "Mobile/" + "Safari/" combo
  // is the most reliable signal we have without parsing WebKit
  // version numbers).
  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios';
  // iPadOS 13+ may report as Mac with "Mobile/" + "Safari/" but
  // no "Macintosh" or "Mac OS X" elsewhere in the UA. If we see
  // "Mobile/" + "Safari/" but no "Macintosh" → iPadOS.
  if (/Mobile\/\w+/.test(ua) && /Safari\/\w+/.test(ua) && !/Macintosh|Mac OS X/i.test(ua)) {
    return 'ios';
  }
  if (/Android/i.test(ua)) return 'android';
  return 'desktop';
}

/**
 * Build a Google Maps directions URL.
 *
 * Format: `https://www.google.com/maps/dir/?api=1&destination=LAT,LNG&waypoints=LAT,LNG|LAT,LNG&travelmode=driving`
 *
 * The `api=1` parameter is the documented stable URL scheme
 * (https://developers.google.com/maps/documentation/urls/get-started).
 * `waypoints` is `|`-separated. `travelmode=driving` is the default
 * but we set it explicitly so the operator doesn't get a walking
 * route by mistake.
 *
 * If `originLabel` is provided, we DON'T pass it as the origin
 * (Google's URL scheme takes lat,lng for origin too). We just
 * stash it in the `dir_action` comment for the human — the URL
 * itself doesn't include the origin.
 */
export function buildGoogleMapsUrl(
  stops: ReadonlyArray<RouteStop>,
  _originLabel?: string
): string {
  if (stops.length === 0) {
    throw new Error('buildGoogleMapsUrl: at least one stop is required');
  }
  const last = stops[stops.length - 1]!;
  const params = new URLSearchParams();
  params.set('api', '1');
  params.set('destination', `${last.lat},${last.lng}`);
  // Waypoints include all but the LAST stop (Google treats the
  // last as the destination). If there's only 1 stop, no
  // waypoints param.
  if (stops.length > 1) {
    const wps = stops.slice(0, -1).map((s) => `${s.lat},${s.lng}`).join('|');
    params.set('waypoints', wps);
  }
  params.set('travelmode', 'driving');
  return `https://www.google.com/maps/dir/?${params.toString()}`;
}

/**
 * Build an Apple Maps directions URL.
 *
 * Format: `maps://?daddr=LAT,LNG`
 *
 * Apple Maps' URL scheme takes a single daddr (destination).
 * For multi-stop, we open the FIRST stop as the destination and
 * the crew navigates to the rest manually — same as Apple Maps
 * behavior on tap. (A multi-stop Apple Maps deep-link needs
 * MKMapItem chaining or `+to:LAT,LNG/` which is more invasive
 * than v1 warrants.)
 */
export function buildAppleMapsUrl(stops: ReadonlyArray<RouteStop>): string {
  if (stops.length === 0) {
    throw new Error('buildAppleMapsUrl: at least one stop is required');
  }
  // Per the §1.7 spec, "waypoints in the optimized order, not the
  // address." Apple Maps only takes one daddr; the v1 ships the
  // FIRST stop as the destination. Future polish (v2): chain via
  // `+to:` for multi-stop Apple Maps. Documented as a known limit.
  const first = stops[0]!;
  return `maps://?daddr=${first.lat},${first.lng}`;
}

/**
 * The dispatcher UI button calls this with the list of stops; the
 * helper returns the URL the operator should open. Convenience
 * wrapper that takes the route stops + user-agent and returns
 * just the URL (no provider info). For the dispatcher entry card
 * + the crew app's "Start route" button + the entry popup link.
 */
export function buildMapsUrl(
  ua: string | null,
  stops: ReadonlyArray<RouteStop>,
  originLabel?: string
): string {
  return buildMapsHandoff(ua, stops, originLabel).url;
}