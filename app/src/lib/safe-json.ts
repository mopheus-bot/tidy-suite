/**
 * Shared JSON helpers for parsing TEXT columns out of D1.
 *
 * D1 stores JSON-encoded values (e.g. `building_templates.area_defaults`,
 * hidden `areasJson` form fields, the `RESEND_FROM` value in some
 * older rows) as TEXT. The TypeScript boundary needs a safe parse —
 * never `JSON.parse` raw input directly, because a malformed value
 * would 500 the route.
 *
 * Two flavors:
 *
 *   - `safeJsonParse<T>(s, fallback)` — server-side. Strict types.
 *     Use when you have a known shape (e.g. an array of area defaults)
 *     and want TypeScript to enforce it.
 *
 *   - `safeJson(s, fallback = [])` — both client- and server-side.
 *     Returns `unknown` cast as `T`. Use in the rendered HTML/JS where
 *     you can't import server modules and just want a defensive
 *     default of `[]` (the most common case for "JSON text that
 *     should be a list").
 *
 * Both are total: they never throw. Malformed input returns the
 * fallback. Empty / null / undefined inputs return the fallback.
 */

/**
 * Server-side strict parse. `fallback` is required so callers can't
 * accidentally propagate `null` / `undefined` into a downstream type
 * that doesn't accept it.
 */
export function safeJsonParse<T>(s: string | null | undefined, fallback: T): T {
  if (!s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}

/**
 * Browser-safe parse. The second arg is optional and defaults to `[]`
 * because the most common use case is "this should be a list, give
 * me an empty list if it isn't." Pass a different fallback when you
 * need a different shape.
 */
export function safeJson<T = unknown>(s: string | null | undefined, fallback?: T): T {
  if (!s) return (fallback ?? []) as T;
  try {
    return JSON.parse(s) as T;
  } catch {
    return (fallback ?? []) as T;
  }
}
