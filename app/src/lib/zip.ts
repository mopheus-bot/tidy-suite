/**
 * Extract a US 5-digit ZIP code from a free-form address string.
 *
 * Returns the normalized 5-digit ZIP, or null if none is found. Tries
 * several common patterns before falling back to a generic "last 5
 * consecutive digits in the string" approach:
 *
 *   1. ZIP+4 (12345-6789) at the end of the string → "12345"
 *   2. 5 digits followed by whitespace + end of string → "10001"
 *   3. 5 digits anywhere → "10001" (last match wins)
 *
 * Examples:
 *   extractZip("1500 Broadway, NYC, NY 10001")      → "10001"
 *   extractZip("1500 Broadway, NYC, NY 10001-1234") → "10001"
 *   extractZip("  10001  ")                        → "10001"
 *   extractZip("Tower B, 5th Avenue")               → null
 *   extractZip(null)                                → null
 */
const ZIP_PLUS_FOUR_RE = /\b(\d{5})-(\d{4})\b/;
const FIVE_DIGIT_RE = /\b(\d{5})\b/g;

export function extractZip(address: string | null | undefined): string | null {
  if (!address) return null;
  const trimmed = String(address).trim();
  if (!trimmed) return null;

  // 1. ZIP+4 anywhere.
  const plus4 = trimmed.match(ZIP_PLUS_FOUR_RE);
  if (plus4) return plus4[1]!;

  // 2 & 3. Last 5-digit run. Use matchAll and grab the last.
  const matches = trimmed.matchAll(FIVE_DIGIT_RE);
  let last: string | null = null;
  for (const m of matches) last = m[1]!;
  return last;
}
