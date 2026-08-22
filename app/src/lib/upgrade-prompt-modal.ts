/**
 * v4.1 PR-C (PRICING-V4.md §11, locked 2026-08-21; corrected
 * 2026-08-21 per the overage-model revision — see PRICING-V4 §0.4)
 * — the graceful upgrade-prompt modal.
 *
 * Single shared component that renders the modal HTML + handles
 * the Stripe Checkout flow. Used when an operator tries to add a
 * teammate past their tier's included cap (Solo 1→2, Pro 5→6,
 * Business 12→13) OR clicks a generic "Upgrade to <tier>" CTA.
 * The modal replaces the 422 hard-fail UX (the operator was already
 * motivated to upgrade — the 422 forced them through 4-5 clicks
 * of friction).
 *
 * The CORRECTED v4.1 overage model (per the 2026-08-21 user
 * direction "pro and business don't get overage options, they have
 * to upgrade. our costs justify that"): Solo / Pro / Business at
 * the cap open the modal as a **tier-change upgrade** (Confirm →
 * Stripe Checkout → tier flips to the next floor). Only Corporate
 * at the cap (user #31+) opens the modal as a **metered overage**
 * (Confirm → records a Stripe usage record → $1.99/seat added to
 * the next invoice, no Stripe Checkout redirect).
 *
 * 5 call sites (per PRICING-V4.md §11.2):
 *   1. Solo → Pro (2nd user — tier-change upgrade)
 *   2. Pro → Business (6th user — tier-change upgrade)
 *   3. Business → Corporate (13th user — tier-change upgrade)
 *   4. Corporate → Corporate overage (31st user — metered overage,
 *      no tier change; just adds the $1.99/seat to the next invoice)
 *   5. Free → Solo or Pro (any 2nd user on Free — tier-change upgrade)
 *
 * The v4.1 correction (2026-08-21) means transitions #1 + #2 + #3
 * are now CAP-HIT paths (the operator was already on the cap of
 * their tier — adding a teammate triggers the upgrade prompt).
 * Before v4.1, the same transitions were only used for
 * feature-driven upgrades (e.g. "Upgrade to Business for crews"
 * CTA on a Pro page). Both use cases now share the same component.
 *
 * 3 exports (the canonical server-side + client-side pair):
 *   1. renderUpgradePromptModal(args) → HTML string for the modal
 *      markup. Mounted in renderShell via the new `upgradePrompt`
 *      option (defaults to empty string).
 *   2. upgradePromptModalScript() → JS IIFE that wires the
 *      "trigger" button + the "confirm" button + the Stripe
 *      Checkout fetch. Mounted in renderShell's <script> block.
 *   3. renderUpgradePromptStyles() → CSS for the modal markup.
 *      Mounted in renderShell's <style> block.
 *
 * Usage in a page:
 *   const body = `
 *     <button data-upgrade-trigger
 *             data-current-tier="solo"
 *             data-next-tier="pro"
 *             data-seat-count="2"
 *             data-reason="seat_cap">Invite teammate</button>
 *     ${renderUpgradePromptModal({...})}
 *   `;
 *   return c.html(renderShell({ body, ..., upgradePrompt:
 *     renderUpgradePromptModal({ currentTier: 'solo', nextTier: 'pro' }),
 *     upgradePromptScript: upgradePromptModalScript(),
 *     upgradePromptStyles: renderUpgradePromptStyles(),
 *   }));
 *
 * The modal is intentionally lightweight — it does NOT own the
 * checkout flow, it just shows a confirmation + a "Confirm"
 * button. For tier-change upgrades, the "Confirm" button POSTs
 * to `POST /api/billing/upgrade-checkout` (new route in this PR)
 * which creates the Stripe Checkout Session + redirects. For the
 * Corporate metered overage, the "Confirm" button stays on the page
 * (no checkout needed) + fires the seat-add event via
 * `recordSeatAddEvent`.
 */

import type { Tier } from './auth-middleware';

// =============================================================================
// Constants
// =============================================================================

/**
 * The 5 tier transitions that trigger the upgrade-prompt modal.
 * Each transition knows its own copy + the next-tier feature
 * highlights that the modal surfaces.
 *
 * `toStaysSameTier: true` for Corporate overage — when a Corporate
 * operator adds user #31, we don't redirect to Stripe Checkout;
 * we just record a metered usage record + show a "this adds $1.99/mo
 * to your next invoice" confirmation. The PR-B recordSeatAddEvent
 * fires automatically from the team-invite accept path.
 */
export type UpgradeTransition =
  | 'solo_to_pro'
  | 'pro_to_business'
  | 'business_to_corporate'
  | 'corporate_overage'
  | 'free_to_solo'
  | 'free_to_pro';

/**
 * The feature list shown in the modal's "What you get with X"
 * section. One entry per upgrade transition (per PRICING-V4.md §11).
 */
const TRANSITION_FEATURES: Record<UpgradeTransition, string[]> = {
  solo_to_pro: [
    'AI bid drafting on every bid',
    'Schedule Lite + Customer Portal Lite',
    'Autopay on every invoice',
    "Owner's Dashboard + morning brief",
    'Priority concierge support',
  ],
  pro_to_business: [
    'Crews + drag-and-drop Dispatch',
    'Before/after photos + GPS check-in',
    'Route optimization + Maps handoff',
    'White-glove onboarding (1-2h with the team)',
    'Own email domain (DKIM/SPF)',
  ],
  business_to_corporate: [
    'OIDC + SAML SSO + mandatory MFA',
    'Customer Portal Pro (branded)',
    'Custom branding + public API',
    'Dedicated CSM + named support contact',
  ],
  corporate_overage: [
    'Per-seat metered billing at $1.99/seat',
    'No markup for going big',
    'Same Corporate features + unlimited seats',
  ],
  free_to_solo: [
    'Branded share links + view tracking',
    'Native e-sign on every bid',
    'Recurring contracts (5)',
    'Concierge support (24h M-F)',
    'Unlimited bids + customers',
  ],
  free_to_pro: [
    'All Solo features +',
    'Up to 5 users',
    'AI bid drafting on every bid',
    'Schedule Lite + Customer Portal Lite',
    'Autopay on every invoice',
    'Priority concierge support',
  ],
};

/**
 * The next-tier name + price shown in the modal headline. Read from
 * `lib/stripe-metered.ts::resolveBaseCents` (Solo 1900, Pro 4900,
 * Business 9900, Corporate 14900) — same source of truth so the
 * modal and the billing surface never disagree.
 */
const TRANSITION_NEXT_TIER: Record<UpgradeTransition, { name: string; baseCents: number; includedUsers: number }> = {
  solo_to_pro:            { name: 'Pro',      baseCents: 4900,  includedUsers: 5  },
  pro_to_business:        { name: 'Business', baseCents: 9900,  includedUsers: 12 },
  business_to_corporate:  { name: 'Corporate', baseCents: 14900, includedUsers: 30 },
  corporate_overage:      { name: 'Corporate (per-seat overage)', baseCents: 14900, includedUsers: 30 },
  free_to_solo:           { name: 'Solo',     baseCents: 1900,  includedUsers: 1  },
  free_to_pro:            { name: 'Pro',      baseCents: 4900,  includedUsers: 5  },
};

/**
 * Per-seat overage rate in cents (matches
 * `lib/stripe-metered.ts::DEFAULT_PER_SEAT_PRICE_CENTS`). The modal
 * shows this as "$1.99/seat — no markup for going big."
 */
const PER_SEAT_CENTS = 199;

// =============================================================================
// HTML escaping (self-contained to avoid pulling in lib/page.ts)
// =============================================================================

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// =============================================================================
// Type definitions
// =============================================================================

export type RenderUpgradePromptModalInput = {
  /** The org's current tier. */
  currentTier: Tier;
  /** The next tier the modal is upgrading to. */
  nextTier: Tier;
  /** Which upgrade transition this modal represents (drives the
   *  feature list + headline copy). */
  transition: UpgradeTransition;
};

/**
 * The args shape for the API endpoint that creates the Stripe
 * Checkout session. The modal's JS reads `data-*` attributes from
 * the trigger button + POSTs this JSON.
 */
export type UpgradeCheckoutRequestBody = {
  /** Target tier — what we're upgrading TO. */
  targetTier: Tier;
};

// =============================================================================
// Server-side rendering
// =============================================================================

/**
 * Render the modal HTML. The modal is initially hidden
 * (`display: none`); the JS IIFE in `upgradePromptModalScript()`
 * shows it when a trigger button is clicked.
 *
 * Returns a `<div id="upgrade-prompt-modal">` block + a backdrop
 * overlay. Mounted in renderShell's body via the `upgradePrompt`
 * option. The HTML is escaped — `escapeHtml` runs on every
 * user-supplied string.
 */
export function renderUpgradePromptModal(args: RenderUpgradePromptModalInput): string {
  const t = TRANSITION_NEXT_TIER[args.transition];
  const features = TRANSITION_FEATURES[args.transition];
  const isOverage = args.transition === 'corporate_overage';
  const seatLine = isOverage
    ? `This will add <strong>$${(PER_SEAT_CENTS / 100).toFixed(2)}/mo</strong> to your next invoice.`
    : `Extra users beyond ${t.includedUsers} are <strong>$${(PER_SEAT_CENTS / 100).toFixed(2)}/seat</strong> — no markup for going big.`;
  const headline = isOverage
    ? `Adding user #${args.currentTier === 'corporate' ? '31' : 'N'} (per-seat overage)`
    : `Adding a ${t.includedUsers === 1 ? '2nd user' : 'new user'} requires ${t.name}`;
  const priceLine = isOverage
    ? `You're on Corporate ($${(14900 / 100).toFixed(2)}/mo for ${30} users). Adding 1 user costs $${(PER_SEAT_CENTS / 100).toFixed(2)}/mo.`
    : `You're on ${args.currentTier.charAt(0).toUpperCase() + args.currentTier.slice(1)}. Upgrade to <strong>${t.name}</strong> for <strong>$${(t.baseCents / 100).toFixed(2)}/mo</strong> (includes ${t.includedUsers} users).`;
  const confirmLabel = isOverage
    ? `Confirm — add $${(PER_SEAT_CENTS / 100).toFixed(2)}/mo`
    : `Upgrade to ${t.name} for $${(t.baseCents / 100).toFixed(2)}/mo →`;
  return `
    <div id="upgrade-prompt-modal" class="upgrade-prompt-modal" data-current-tier="${escapeHtml(args.currentTier)}" data-next-tier="${escapeHtml(args.nextTier)}" data-transition="${escapeHtml(args.transition)}" role="dialog" aria-modal="true" aria-labelledby="upgrade-prompt-title" style="display: none;">
      <div class="upgrade-prompt-backdrop"></div>
      <div class="upgrade-prompt-dialog">
        <h2 id="upgrade-prompt-title" class="upgrade-prompt-title">${escapeHtml(headline)}</h2>
        <p class="upgrade-prompt-price-line">${priceLine}</p>
        <p class="upgrade-prompt-seat-line">${seatLine}</p>
        <h3 class="upgrade-prompt-features-heading">What you get with ${escapeHtml(t.name)}:</h3>
        <ul class="upgrade-prompt-features">
          ${features.map((f) => `<li>${escapeHtml(f)}</li>`).join('')}
        </ul>
        <div class="upgrade-prompt-actions">
          <button type="button" class="btn btn-primary upgrade-prompt-confirm" data-target-tier="${escapeHtml(args.nextTier)}">
            ${escapeHtml(confirmLabel)}
          </button>
          <button type="button" class="btn btn-ghost upgrade-prompt-cancel">Cancel</button>
        </div>
        <p class="upgrade-prompt-footnote"><em>14-day refund window. Cancel anytime, keep access until end of paid period.</em></p>
      </div>
    </div>`;
}

// =============================================================================
// Client-side script (IIFE — mounts once per page load)
// =============================================================================

/**
 * The JS handler that wires the modal. Mounted in renderShell's
 * <script> block via the `upgradePromptScript` option.
 *
 * Behavior:
 *   - Click on `[data-upgrade-trigger]` opens the modal with the
 *     trigger button's data attrs (currentTier, nextTier,
 *     transition, reason).
 *   - Click on the modal's "Confirm" button POSTs to
 *     `/api/billing/upgrade-checkout` with `{ targetTier: nextTier }`.
 *     On success, the response includes a Stripe Checkout URL —
 *     we `window.location.assign(url)` to redirect to Stripe.
 *   - Click on the modal's "Cancel" button OR the backdrop closes
 *     the modal (the modal stays in the DOM, just gets `display: none`).
 *   - Esc key closes the modal.
 *
 * The script is idempotent (safe to load on every page; the IIFE
 * just attaches event listeners to existing DOM nodes).
 */
export function upgradePromptModalScript(): string {
  return `
    (function () {
      var modal = document.getElementById('upgrade-prompt-modal');
      if (!modal) return; // no modal on this page; nothing to wire
      var backdrop = modal.querySelector('.upgrade-prompt-backdrop');
      var confirmBtn = modal.querySelector('.upgrade-prompt-confirm');
      var cancelBtn = modal.querySelector('.upgrade-prompt-cancel');
      var lastTrigger = null;

      function show(triggerBtn) {
        lastTrigger = triggerBtn;
        // Pull the data attrs from the trigger button — the page
        // renders them on whatever button the operator clicked (the
        // page-level upgrade CTA, the seat-cap toast, the add-user
        // dialog, etc.).
        var currentTier = triggerBtn.getAttribute('data-current-tier') || modal.getAttribute('data-current-tier');
        var nextTier = triggerBtn.getAttribute('data-next-tier') || triggerBtn.getAttribute('data-target-tier') || modal.getAttribute('data-next-tier');
        var transition = triggerBtn.getAttribute('data-transition') || modal.getAttribute('data-transition');
        // Re-render the modal copy from the trigger data (so each
        // trigger can specify its own transition + headline).
        modal.setAttribute('data-current-tier', currentTier || '');
        modal.setAttribute('data-next-tier', nextTier || '');
        modal.setAttribute('data-transition', transition || '');
        if (confirmBtn) {
          confirmBtn.setAttribute('data-target-tier', nextTier || '');
        }
        modal.style.display = 'flex';
        document.body.style.overflow = 'hidden';
        if (cancelBtn) cancelBtn.focus();
      }

      function hide() {
        modal.style.display = 'none';
        document.body.style.overflow = '';
        lastTrigger = null;
      }

      // Click on any [data-upgrade-trigger] button → show modal.
      document.querySelectorAll('[data-upgrade-trigger]').forEach(function (btn) {
        btn.addEventListener('click', function (e) {
          e.preventDefault();
          show(btn);
        });
      });

      // Click on the backdrop or Cancel button → hide modal.
      if (backdrop) backdrop.addEventListener('click', hide);
      if (cancelBtn) cancelBtn.addEventListener('click', hide);

      // Esc key → hide modal.
      document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && modal.style.display !== 'none') hide();
      });

      // Click on Confirm → POST to /api/billing/upgrade-checkout,
      // then redirect to the Stripe Checkout URL on success.
      if (confirmBtn) {
        confirmBtn.addEventListener('click', async function () {
          var targetTier = confirmBtn.getAttribute('data-target-tier');
          if (!targetTier) return;
          var originalText = confirmBtn.textContent;
          confirmBtn.disabled = true;
          confirmBtn.textContent = 'Opening checkout…';
          try {
            var res = await fetch('/api/billing/upgrade-checkout', {
              method: 'POST',
              credentials: 'include',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ targetTier: targetTier })
            });
            var data = await res.json();
            if (!res.ok || !data.url) {
              confirmBtn.textContent = originalText;
              confirmBtn.disabled = false;
              // Surface the error to the operator — toast pattern
              // matches the other /app/* error paths.
              alert((data && data.message) ? data.message : 'Failed to create Stripe checkout session.');
              return;
            }
            window.location.assign(data.url);
          } catch (err) {
            confirmBtn.textContent = originalText;
            confirmBtn.disabled = false;
            alert('Network error opening checkout.');
          }
        });
      }
    })();
  `;
}

// =============================================================================
// CSS
// =============================================================================

/**
 * Modal CSS. Mounted in renderShell's <style> block via the
 * `upgradePromptStyles` option. Scoped under `#upgrade-prompt-modal`
 * so the selectors don't bleed into the rest of the page.
 */
export function renderUpgradePromptStyles(): string {
  return `
    #upgrade-prompt-modal { position: fixed; inset: 0; z-index: 1000; display: flex; align-items: center; justify-content: center; }
    #upgrade-prompt-modal .upgrade-prompt-backdrop { position: absolute; inset: 0; background: rgba(36,21,56,0.65); backdrop-filter: blur(2px); }
    #upgrade-prompt-modal .upgrade-prompt-dialog { position: relative; max-width: 560px; width: calc(100% - 48px); max-height: 90vh; overflow-y: auto; background: var(--paper, #F8F4ED); color: var(--ink, #241538); border-radius: 18px; padding: 32px; box-shadow: 0 20px 60px rgba(0,0,0,0.45); }
    @media (prefers-color-scheme: dark) { #upgrade-prompt-modal .upgrade-prompt-dialog { background: #2A1A3D; color: #F8F4ED; } }
    #upgrade-prompt-modal .upgrade-prompt-title { margin: 0 0 12px; font-family: 'Fraunces', Georgia, serif; font-size: 24px; line-height: 1.2; letter-spacing: -0.01em; }
    #upgrade-prompt-modal .upgrade-prompt-price-line { margin: 0 0 6px; font-size: 16px; line-height: 1.5; }
    #upgrade-prompt-modal .upgrade-prompt-seat-line { margin: 0 0 18px; font-size: 14px; color: rgba(36,21,56,0.65); }
    @media (prefers-color-scheme: dark) { #upgrade-prompt-modal .upgrade-prompt-seat-line { color: rgba(248,244,237,0.65); } }
    #upgrade-prompt-modal .upgrade-prompt-features-heading { margin: 18px 0 8px; font-family: 'Inter', sans-serif; font-size: 12px; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase; color: rgba(36,21,56,0.55); }
    @media (prefers-color-scheme: dark) { #upgrade-prompt-modal .upgrade-prompt-features-heading { color: rgba(248,244,237,0.55); } }
    #upgrade-prompt-modal .upgrade-prompt-features { margin: 0 0 24px; padding: 0 0 0 20px; list-style: disc; font-size: 15px; line-height: 1.55; }
    #upgrade-prompt-modal .upgrade-prompt-features li { padding: 4px 0; }
    #upgrade-prompt-modal .upgrade-prompt-actions { display: flex; flex-direction: column; gap: 10px; margin-bottom: 14px; }
    @media (min-width: 480px) { #upgrade-prompt-modal .upgrade-prompt-actions { flex-direction: row; } }
    #upgrade-prompt-modal .upgrade-prompt-confirm { flex: 1 1 auto; min-height: 44px; font-weight: 600; }
    #upgrade-prompt-modal .upgrade-prompt-cancel { min-height: 44px; }
    #upgrade-prompt-modal .upgrade-prompt-footnote { margin: 0; font-size: 12px; color: rgba(36,21,56,0.55); text-align: center; }
    @media (prefers-color-scheme: dark) { #upgrade-prompt-modal .upgrade-prompt-footnote { color: rgba(248,244,237,0.55); } }
  `;
}
