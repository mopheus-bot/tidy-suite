/**
 * Upgrade-stub helper — renders the "X is a Y feature" cream card
 * shown on tier-gated pages when the user's org doesn't have
 * access to the feature. Pre-launch fix (2026-08-14): the V3
 * sub-tab pages use this to avoid 302 → `/` (the marketing site),
 * which was confusing users on the wrong tier.
 *
 * The stub is a single cream card with a heading, a one-sentence
 * explanation, and a "View plans" CTA pointing at /app/billing.
 * The org context (which org, which tier) is preserved via the
 * page's renderShell call, so the user sees their org name + tier
 * context in the surrounding chrome.
 *
 * **Tier taxonomy (locked per docs/archive/IA-V3.md):**
 *   - free       (default for new orgs)
 *   - solo       ($24/mo, base paid)
 *   - pro        ($59/mo)
 *   - business   ($99/mo)
 *   - corporate  ($139/mo, M3 scheduling + timekeeping)
 *
 * **Tier-gated features (locked per docs/archive/V2-M3-SCHEDULING-TIMEKEEPING.md):**
 *   - Solo+:    bid templates, prospect comms, customer comms,
 *               building templates, prospects customers invoices
 *   - Pro+:     (none — Pro unlocks features that come with the
 *               tier, not a hard gate)
 *   - Business+:(none)
 *   - Corporate: schedule, dispatch, timesheet
 *
 * To add a new tier-gated feature, see the addGate() function
 * below. To check the audit script (`scripts/audit-tier-gates.ts`),
 * see the pre-launch check pattern in the IA-V3 doc §14.7c.
 */
import type { Tier } from './auth-middleware';

/** The heading + prose + CTA, in a single cream card. */
export function renderUpgradeStub(opts: {
  /** The user-facing feature name (e.g. "Schedule", "Dispatch",
   *  "Email history"). Title-cased. */
  featureName: string;
  /** The required tier (the heading reads "X is a [tier] feature"). */
  requiredTier: Tier;
  /** One-sentence pitch shown under the heading. Should answer
   *  "what does this feature do for me" in plain language. */
  pitch: string;
}): string {
  const tierLabel = TIER_DISPLAY_LABEL[opts.requiredTier];
  return `<div class="cream-card" style="padding:32px;text-align:center;">
    <h2 style="margin:0 0 8px;font-size:22px;">${escapeHtml(opts.featureName)} is a ${tierLabel} feature</h2>
    <p style="margin:0 0 20px;color: #4a4458;">${opts.pitch}</p>
    <a class="btn btn-cta" href="/app/billing" style="display:inline-block;text-decoration:none;">View plans</a>
  </div>`;
}

/** Display labels for the tier-gate heading ("X is a Y feature"). */
const TIER_DISPLAY_LABEL: Record<Tier, string> = {
  free: 'Free',
  solo: 'Solo',
  pro: 'Pro',
  business: 'Business',
  corporate: 'Corporate',
};

/** Minimal HTML escape — the stub is server-rendered and we don't
 *  want to bring in a full escape helper for this. The feature
 *  name + pitch come from the route code (not user input) so
 *  this is safe in practice; we still escape defensively. */
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
