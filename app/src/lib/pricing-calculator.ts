/**
 * v4.1 PR-C (PRICING-V4.md §13, locked 2026-08-21) — pure-function
 * pricing calculator for the public-facing pricing page.
 *
 * The calculator renders the v4.1 PR-A numbers (Free / Solo / Pro /
 * Business / Corporate with caps 1/1/5/12/30) and the universal
 * $1.99/seat overage rate (PR-B). It's pure (no DB, no env, no
 * fetch) so the public pricing.html can include the calculator JS
 * as a static `<script>` without a Worker round-trip.
 *
 * Usage:
 *   const result = calculatePrice({ tier: 'pro', teamSize: 8 });
 *   // → { baseCents: 4900, perSeatCents: 199, overageSeats: 3,
 *   //      overageCents: 597, totalCents: 5497, tier: 'pro',
 *   //      tierName: 'Pro', includedUsers: 5, netSeats: 8 }
 *
 * The PR-C marketing page rebuild uses these values to live-update
 * the 4 tier cards + the calculator slider + the "$X.XX/seat" line
 * + the per-tier "current price at your team size" callout.
 *
 * Three exports:
 *   1. TIER_CATALOG — the canonical tier metadata (name, base
 *      price in cents, included users, tagline, feature list). The
 *      source of truth for the price-card render — same shape as
 *      v4.1 PR-A's TIER_CAPS but with the marketing-side fields.
 *   2. calculatePrice({ tier, teamSize }) — the pure-function
 *      calculator. Per-team-size math: netSeats = max(0,
 *      teamSize − includedUsers), overageCents = netSeats × 199.
 *   3. PRICE_CONSTANTS — the $1.99/seat constant + the
 *      STRIPE_PER_SEAT_PRICE_CENTS-default (matches lib/stripe-metered.ts
 *      so the marketing surface and the billing surface agree).
 *
 * The $1.99/seat number is hardcoded to 199 (cents) per PRICING-V4.md
 * §2.3. If it ever changes, update this constant + the matching one
 * in `lib/stripe-metered.ts::DEFAULT_PER_SEAT_PRICE_CENTS` + the
 * env var `STRIPE_PER_SEAT_PRICE_CENTS` (the env var only affects
 * what the UI shows in the /app/billing page; the public pricing
 * page is static HTML so it doesn't read env vars).
 */

/**
 * The marketing-side tier type. Mirrors `lib/auth-middleware.ts::Tier`
 * (free / solo / pro / business / corporate). Redefined locally
 * to keep this module standalone (no `auth-middleware` import —
 * the static pricing.html <script> can `import { TIER_CATALOG,
 * calculatePrice } from './pricing-calculator'` without pulling
 * in the auth chain). If the Tier enum changes, update this
 * locally + the matching entry in TIER_CATALOG.
 */
export type Tier = 'free' | 'solo' | 'pro' | 'business' | 'corporate';

// =============================================================================
// Constants
// =============================================================================

/**
 * The default per-seat price in cents (matches lib/stripe-metered.ts::
 * DEFAULT_PER_SEAT_PRICE_CENTS). The marketing page reads this
 * constant directly because the page is static HTML — there's no
 * Worker round-trip. The /app/billing page reads the matching env
 * var (STRIPE_PER_SEAT_PRICE_CENTS) instead. Both default to 199.
 */
export const PRICE_CONSTANTS = {
  perSeatCents: 199, // $1.99 per PRICING-V4.md §2.3
} as const;

// =============================================================================
// Tier catalog
// =============================================================================

/**
 * The marketing-side tier metadata. Source of truth for the
 * pricing-page tier-card render + the calculator slider.
 *
 * `baseCents` mirrors `lib/stripe-metered.ts::resolveBaseCents`
 * (Solo 1900, Pro 4900, Business 9900, Corporate 14900). If
 * either side changes, the marketing surface + the billing
 * surface must be updated together.
 *
 * `includedUsers` mirrors `lib/tier-limits.ts::TIER_CAPS[*].usersLifetime`
 * (the v4 caps: 1, 1, 5, 12, 30). Same coupling rule.
 */
export type TierCatalogEntry = {
  /** Tier key — matches `lib/tier-limits.ts::Tier`. */
  tier: Tier;
  /** Display name on the price card. */
  name: string;
  /** Base monthly price in cents (1900 = $19). */
  baseCents: number;
  /** Users included in the base price. Extra users are $1.99/mo
   *  each via Stripe metered billing (v4.1 PR-B). */
  includedUsers: number;
  /** One-line pitch shown under the tier name. */
  tagline: string;
  /** 4-5 features shown in the bullet list. Order matters
   *  (highest-impact first). */
  features: string[];
  /** The category this tier belongs to. Used by the page-level
   *  "Pick a category" framing (Solo category vs Team category). */
  category: 'solo' | 'team';
  /** Sort order in the calculator cards. Pro + Business are the
   *  "popular" picks — they get the "Most popular" badge. */
  sortOrder: number;
  /** Show the "Most popular" badge on the price card. */
  isPopular: boolean;
};

export const TIER_CATALOG: readonly TierCatalogEntry[] = [
  // Free tier (no per-seat math — included for the price card)
  {
    tier: 'free',
    name: 'Free',
    baseCents: 0,
    includedUsers: 1,
    tagline: 'Try every feature on a single user.',
    features: [
      '1 user',
      '10 bids / month',
      '15 customers (lifetime)',
      'Self-serve welcome email',
    ],
    category: 'solo',
    sortOrder: 0,
    isPopular: false,
  },
  // Solo tier ($19/mo, 1 user, the operator alone)
  {
    tier: 'solo',
    name: 'Solo',
    baseCents: 1900, // $19
    includedUsers: 1,
    tagline: 'For the operator who IS the business.',
    features: [
      '1 user (you)',
      'Unlimited bids + customers',
      'Branded share links + view tracking',
      'Native e-sign on every bid',
      'Concierge support (24h M-F)',
    ],
    category: 'solo',
    sortOrder: 1,
    isPopular: false,
  },
  // Pro tier ($49/mo, 5 users, AI drafting + Schedule Lite)
  {
    tier: 'pro',
    name: 'Pro',
    baseCents: 4900, // $49
    includedUsers: 5,
    tagline: 'For the operator with a small team.',
    features: [
      'Up to 5 users',
      'AI drafting on every bid',
      'Schedule Lite + Customer Portal Lite',
      'Autopay on every invoice',
      "Owner's Dashboard + morning brief",
      'Concierge support (priority)',
    ],
    category: 'team',
    sortOrder: 2,
    isPopular: true,
  },
  // Business tier ($99/mo, 12 users, the "small business" tier)
  {
    tier: 'business',
    name: 'Business',
    baseCents: 9900, // $99
    includedUsers: 12,
    tagline: 'For the small business with real crews in the field.',
    features: [
      'Up to 12 users',
      'Crews + drag-and-drop Dispatch',
      'Before/after photos + GPS check-in',
      'Route optimization + Maps handoff',
      'White-glove onboarding (1-2h with the team)',
      'Own email domain (DKIM/SPF)',
    ],
    category: 'team',
    sortOrder: 3,
    isPopular: true,
  },
  // Corporate tier ($149/mo floor, 30 users, the "medium business" tier)
  {
    tier: 'corporate',
    name: 'Corporate',
    baseCents: 14900, // $149
    includedUsers: 30,
    tagline: 'For the medium business with multi-team ops.',
    features: [
      'Up to 30 users included',
      'OIDC + SAML SSO + mandatory MFA',
      'Customer Portal Pro (branded)',
      'Custom branding + public API',
      'Dedicated CSM + named support contact',
    ],
    category: 'team',
    sortOrder: 4,
    isPopular: false,
  },
] as const;

// =============================================================================
// calculatePrice — the per-team-size math
// =============================================================================

export type CalculatePriceInput = {
  /** Tier key. Must match `TIER_CATALOG[*].tier`. */
  tier: TierCatalogEntry['tier'];
  /** The operator's current team size (including the operator). */
  teamSize: number;
};

export type CalculatePriceResult = {
  /** The tier this calculation is for. Echo of input. */
  tier: TierCatalogEntry['tier'];
  /** Display name. */
  tierName: string;
  /** Tier's base monthly price in cents (1900 = $19). */
  baseCents: number;
  /** Users included in the base price. */
  includedUsers: number;
  /** Per-seat overage rate in cents (199 = $1.99). */
  perSeatCents: number;
  /** The operator's team size, clamped to ≥0. Echo of input. */
  teamSize: number;
  /** Number of users beyond the included base. Always ≥0
   *  (a teamSize < includedUsers doesn't reduce the base price). */
  overageSeats: number;
  /** Per-seat overage in cents (overageSeats × perSeatCents). */
  overageCents: number;
  /** Total monthly bill in cents (baseCents + overageCents). */
  totalCents: number;
  /** Same as totalCents but as a human-readable string ($X.YZ). */
  totalDisplay: string;
};

/**
 * Pure function — no side effects, no env, no DB. Computes the
 * monthly bill for the given tier + team size. The formula
 * (PRICING-V4.md §2.1):
 *
 *   overageSeats = max(0, teamSize − includedUsers)
 *   overageCents = overageSeats × perSeatCents
 *   totalCents   = baseCents + overageCents
 *
 * The tier's `baseCents` + `includedUsers` are read from
 * `TIER_CATALOG`. The `perSeatCents` is the v4 universal
 * $1.99/seat rate (PRICE_CONSTANTS.perSeatCents).
 *
 * Edge cases:
 *   - teamSize < includedUsers → overageSeats = 0, totalCents = baseCents
 *     (a team can shrink below the cap without dropping the base price)
 *   - teamSize = includedUsers exactly → overageSeats = 0 (exact fit)
 *   - teamSize < 1 (operator deleted themselves?) → overageSeats = 0
 *     (clamped to ≥0 by max; we don't validate teamSize shape here,
 *     the caller is responsible)
 */
export function calculatePrice(input: CalculatePriceInput): CalculatePriceResult {
  const entry = TIER_CATALOG.find((t) => t.tier === input.tier);
  if (!entry) {
    throw new Error(`calculatePrice: unknown tier "${input.tier}"`);
  }
  const teamSize = Math.max(0, input.teamSize);
  const overageSeats = Math.max(0, teamSize - entry.includedUsers);
  const overageCents = overageSeats * PRICE_CONSTANTS.perSeatCents;
  const totalCents = entry.baseCents + overageCents;
  return {
    tier: entry.tier,
    tierName: entry.name,
    baseCents: entry.baseCents,
    includedUsers: entry.includedUsers,
    perSeatCents: PRICE_CONSTANTS.perSeatCents,
    teamSize,
    overageSeats,
    overageCents,
    totalCents,
    totalDisplay: formatCents(totalCents),
  };
}

/**
 * Format a cents amount as a human-readable dollar string ($X.YZ).
 * Mirrors the helper in `lib/stripe.ts::formatCents` — same shape,
 * no dependency on the Stripe file (the marketing page can include
 * this module without pulling in stripe.ts).
 */
export function formatCents(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const d = Math.floor(abs / 100);
  const c = abs - d * 100;
  return `${sign}$${d.toLocaleString('en-US')}.${(c < 10 ? '0' : '') + c}`;
}
