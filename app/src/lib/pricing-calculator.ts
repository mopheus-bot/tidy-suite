/**
 * v4.1 PR-C (PRICING-V4.md §13, locked 2026-08-21; corrected
 * 2026-08-21 per the overage-model revision — see PRICING-V4 §0.4)
 * — pure-function pricing calculator for the public-facing pricing
 * page.
 *
 * The calculator renders the v4.1 PR-A tier caps (Free / Solo /
 * Pro / Business / Corporate with caps 1/1/5/12/30). The corrected
 * overage model (per the 2026-08-21 author direction "pro and business
 * don't get overage options, they have to upgrade. our costs justify
 * that"):
 *
 *   - Solo (cap 1):      hard cap. teamSize > 1 → needsUpgradeTo = 'pro'
 *   - Pro  (cap 5):      hard cap. teamSize > 5 → needsUpgradeTo = 'business'
 *   - Business (cap 12): hard cap. teamSize > 12 → needsUpgradeTo = 'corporate'
 *   - Corporate (cap 30): metered $1.99/seat overage. teamSize > 30 →
 *                         overageCents = (teamSize − 30) × 199
 *
 * The metered overage is **Corporate-only** because Pro + Business
 * can't sustain the $1.99/seat margin (per PRICING-V4 §6.3 P95 cost
 * basis — Pro's margin at 6 users drops to 1.6x, below the 2.0x
 * floor every paid tier targets). The static pricing.html calculator
 * enforces the same gate: Solo/Pro/Business above the cap show
 * "Upgrade to <next tier>" instead of the metered math.
 *
 * The module stays pure (no DB, no env, no fetch) so the static
 * pricing.html can include the calculator JS as a static `<script>`
 * without a Worker round-trip. The Stripe metered path
 * (`lib/stripe-metered.ts::recordSeatAddEvent`) is the runtime
 * counterpart — it only fires on Corporate, never on Solo/Pro/
 * Business.
 *
 * Usage:
 *   const result = calculatePrice({ tier: 'corporate', teamSize: 35 });
 *   // → { baseCents: 14900, overageSeats: 5, overageCents: 995,
 *   //      totalCents: 15895, needsUpgradeTo: null, ... }
 *
 *   const result2 = calculatePrice({ tier: 'pro', teamSize: 8 });
 *   // → { baseCents: 4900, overageSeats: 0, overageCents: 0,
 *   //      totalCents: 4900, needsUpgradeTo: 'business', allowOverage: false }
 *
 * Three exports:
 *   1. TIER_CATALOG — the canonical tier metadata (name, base
 *      price in cents, included users, allowOverage flag, the next
 *      tier on cap-hit, tagline, feature list).
 *   2. calculatePrice({ tier, teamSize }) — the pure-function
 *      calculator. Per-team-size math: netSeats = max(0,
 *      teamSize − includedUsers), overageCents = netSeats × 199
 *      (Corporate only — Solo/Pro/Business return
 *      `needsUpgradeTo: '<next tier>'` instead).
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
 * The default per-seat price in cents. Overage only applies on
 * Corporate (per the corrected v4 model). Matches
 * lib/stripe-metered.ts::DEFAULT_PER_SEAT_PRICE_CENTS — the marketing
 * surface and the billing surface MUST stay in sync.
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
 *
 * `allowOverage` (v4.1 correction): whether this tier accepts the
 * metered $1.99/seat overage. Only Corporate does — Solo/Pro/Business
 * hard-cap with upgrade-to-next-tier (per PRICING-V4 §0.4 §2.1).
 *
 * `nextTierOnCap` (v4.1 correction): the tier name the upgrade-prompt
 * modal opens to when the operator hits the cap. Pro→Business,
 * Business→Corporate, Solo→Pro. Corporate is null (the cap path
 * is the metered overage, not an upgrade).
 */
export type TierCatalogEntry = {
  /** Tier key — matches `lib/tier-limits.ts::Tier`. */
  tier: Tier;
  /** Display name on the price card. */
  name: string;
  /** Base monthly price in cents (1900 = $19). */
  baseCents: number;
  /** Users included in the base price. */
  includedUsers: number;
  /**
   * Whether this tier accepts the metered $1.99/seat overage above
   * `includedUsers`. v4.1 correction: only `corporate` is true.
   * Solo/Pro/Business hard-cap at includedUsers and force an
   * upgrade to the tier named in `nextTierOnCap`.
   */
  allowOverage: boolean;
  /**
   * The tier the upgrade-prompt modal opens to when the operator
   * hits the cap on this tier. null for Corporate (the cap path
   * is the metered overage modal, not a tier-change upgrade).
   * null for Free (no upgrade path from Free — operator picks a tier).
   */
  nextTierOnCap: Tier | null;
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
  // Free tier (no overage path; the conversion lever)
  {
    tier: 'free',
    name: 'Free',
    baseCents: 0,
    includedUsers: 1,
    allowOverage: false,
    nextTierOnCap: null, // Free operator picks a tier (Solo or Pro); no auto-prompt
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
  // Solo tier ($19/mo, 1 user, strict)
  {
    tier: 'solo',
    name: 'Solo',
    baseCents: 1900, // $19
    includedUsers: 1,
    allowOverage: false, // v4.1 correction: hard cap at 1 user, no metered path
    nextTierOnCap: 'pro',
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
    allowOverage: false, // v4.1 correction: hard cap at 5 users, must upgrade
    nextTierOnCap: 'business',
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
    allowOverage: false, // v4.1 correction: hard cap at 12 users, must upgrade
    nextTierOnCap: 'corporate',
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
  // Corporate tier ($149/mo, 30 users + $1.99/seat metered overage)
  {
    tier: 'corporate',
    name: 'Corporate',
    baseCents: 14900, // $149
    includedUsers: 30,
    allowOverage: true, // The only tier with the metered $1.99/seat overage
    nextTierOnCap: null, // The cap path is the metered overage modal, not a tier change
    tagline: 'For the medium business with multi-team ops.',
    features: [
      'Up to 30 users included',
      '$1.99/seat metered beyond 30',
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
  /** Per-seat overage rate in cents (199 = $1.99). Only applies if
   *  `allowOverage === true` (Corporate). Echoed for the UI. */
  perSeatCents: number;
  /** The operator's team size, clamped to ≥0. Echo of input. */
  teamSize: number;
  /** Number of users beyond the included base. Always ≥0
   *  (a teamSize < includedUsers doesn't reduce the base price).
   *  On Solo/Pro/Business above the cap, this is `teamSize − includedUsers`
   *  (informational — the operator must upgrade, the overage
   *  cents are 0). On Corporate above 30, this is the billable
   *  overage count. */
  overageSeats: number;
  /**
   * Per-seat overage in cents (overageSeats × perSeatCents).
   * On Solo/Pro/Business above the cap, this is 0 — the operator
   * must upgrade to the tier in `needsUpgradeTo`; the overage path
   * is not available.
   */
  overageCents: number;
  /**
   * Total monthly bill in cents. On Solo/Pro/Business above the cap,
   * the total is the BASE only (no metered path); the operator must
   * upgrade to add more users. On Corporate above 30, the total is
   * base + overage.
   */
  totalCents: number;
  /** Same as totalCents but as a human-readable string ($X.YZ). */
  totalDisplay: string;
  /**
   * The tier the operator must upgrade to in order to add a user
   * past this tier's cap. null when the teamSize is within the
   * cap, OR when the tier accepts the metered overage (Corporate).
   *
   * When non-null, the UI surfaces the upgrade-prompt modal
   * (Confirm opens Stripe Checkout for the next tier). When null,
   * no upgrade is needed.
   */
  needsUpgradeTo: TierCatalogEntry['name'] | null;
};

/**
 * Pure function — no side effects, no env, no DB. Computes the
 * monthly bill for the given tier + team size. The formula
 * (PRICING-V4.md §2.1):
 *
 *   If allowOverage === true (Corporate):
 *     overageSeats = max(0, teamSize − includedUsers)
 *     overageCents = overageSeats × PER_SEAT_CENTS
 *     totalCents   = baseCents + overageCents
 *
 *   If allowOverage === false (Solo/Pro/Business):
 *     If teamSize <= includedUsers:
 *       overageSeats = 0, overageCents = 0, totalCents = baseCents,
 *       needsUpgradeTo = null
 *     If teamSize > includedUsers:
 *       overageSeats = (teamSize − includedUsers)  // informational
 *       overageCents = 0  // operator must upgrade; no metered path
 *       totalCents   = baseCents  // no charge past the cap
 *       needsUpgradeTo = nextTierOnCap (e.g. 'Pro', 'Business', 'Corporate')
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
  const baseCents = entry.baseCents;
  let overageCents = 0;
  let needsUpgradeTo: CalculatePriceResult['needsUpgradeTo'] = null;

  if (entry.allowOverage) {
    // Corporate — apply the metered $1.99/seat overage above 30.
    overageCents = overageSeats * PRICE_CONSTANTS.perSeatCents;
  } else if (overageSeats > 0) {
    // Solo / Pro / Business past the cap — no metered path. The
    // operator must upgrade to the next tier. Show the upgrade
    // prompt in the UI; the overage cents stay 0 (no charge).
    const nextEntry = entry.nextTierOnCap
      ? TIER_CATALOG.find((t) => t.tier === entry.nextTierOnCap)
      : null;
    needsUpgradeTo = nextEntry?.name ?? null;
  }

  const totalCents = baseCents + overageCents;
  return {
    tier: entry.tier,
    tierName: entry.name,
    baseCents,
    includedUsers: entry.includedUsers,
    perSeatCents: PRICE_CONSTANTS.perSeatCents,
    teamSize,
    overageSeats,
    overageCents,
    totalCents,
    totalDisplay: formatCents(totalCents),
    needsUpgradeTo,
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
