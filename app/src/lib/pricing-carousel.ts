/**
 * v4.1 PR-C (PRICING-V4.md §10, locked 2026-08-21) — the free
 * migration carousel.
 *
 * The carousel is a ZenMaid-style "Free migration from [logo]"
 * rotation. Per the prior session's competitor analysis
 * (`competitor-screengrabs/zenmaid/PRICING-ANALYSIS.md` §5),
 * ZenMaid's pricing page has a "Free 1:1 transfer of your contacts
 * and calendar from [logo]" line that rotates between competitor
 * logos. The rotation is a deliberate "we know where you are,
 * we'll meet you there" message that dominates the comparison
 * page mentally.
 *
 * Tidy copies this pattern (with our 7 named competitors —
 * BookingKoala, Service Autopilot, Maid Central, Housecall Pro,
 * Jobber, Maidly, Google Calendar — per PRICING-V4.md §10) and
 * adapts the promise: "we'll work with you to get your data in
 * cleanly. If we don't have an automated importer for your
 * current tool, we'll handle the migration manually — usually
 * within 24 hours — and we'll add your tool to our internal list
 * of supported imports so the next switcher has it automated."
 * The "organic learning loop" is the v1 polish — each successful
 * migration expands the importer library.
 *
 * 2 exports:
 *   1. renderPricingCarousel() — the HTML for the carousel section.
 *      Mounted in renderShell's body via the unconditional append.
 *   2. renderPricingCarouselScript() — the JS IIFE that rotates
 *      the logo. Mounted in renderShell's <script> block.
 *   3. renderPricingCarouselStyles() — the CSS for the carousel
 *      markup. Mounted in renderShell's <style> block.
 *
 * The carousel is intentionally small (~200 LOC including the
 * HTML/CSS/JS) so the bundle hit on every page is negligible. The
 * rotation uses requestAnimationFrame for smooth fade, with a
 * 3-second interval (matches the ZenMaid cadence from the analysis).
 */

import { escape as escapeHtml } from './page';

// =============================================================================
// Constants
// =============================================================================

/**
 * The 7 competitor logos the carousel cycles through, with the
 * "Free migration from {name}" copy for each. Ordered by frequency
 * of mention in our market (BookingKoala + Jobber + Housecall
 * Pro get the most rotation slots because they're the most common
 * competitors a cleaning operator switches from).
 *
 * Each entry has:
 *   - id: stable key for the rotation state
 *   - displayName: the customer-facing text on the page
 *   - logoSvg: an inline SVG path so the carousel has zero external
 *     image dependencies (faster first paint + no CDN miss cost)
 *   - tagline: the "why we named this one" line for the operator
 *     who recognizes the competitor
 */
type CarouselLogo = {
  id: string;
  displayName: string;
  logoSvg: string;
  tagline: string;
};

const LOGOS: readonly CarouselLogo[] = [
  {
    id: 'bookingkoala',
    displayName: 'BookingKoala',
    // Stylized "BK" monogram (the actual BookingKoala brand uses a
    // specific mark; we use a generic monogram for v1 — operator can
    // recognize the brand without us needing to source the exact logo)
    logoSvg: '<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><circle cx="32" cy="32" r="30" fill="#E8B847"/><text x="50%" y="58%" text-anchor="middle" font-family="Inter,Arial,sans-serif" font-size="22" font-weight="800" fill="#241538">BK</text></svg>',
    tagline: 'Switching from BookingKoala? We import your bookings, customers, and pricing.',
  },
  {
    id: 'service-autopilot',
    displayName: 'Service Autopilot',
    logoSvg: '<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><circle cx="32" cy="32" r="30" fill="#5BA0F2"/><text x="50%" y="58%" text-anchor="middle" font-family="Inter,Arial,sans-serif" font-size="22" font-weight="800" fill="#fff">SA</text></svg>',
    tagline: 'Service Autopilot imports supported — routes, customers, payroll exports.',
  },
  {
    id: 'maid-central',
    displayName: 'Maid Central',
    logoSvg: '<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><circle cx="32" cy="32" r="30" fill="#9B6BC9"/><text x="50%" y="58%" text-anchor="middle" font-family="Inter,Arial,sans-serif" font-size="22" font-weight="800" fill="#fff">MC</text></svg>',
    tagline: 'Maid Central data exports import cleanly — we honor your customer tags.',
  },
  {
    id: 'housecall-pro',
    displayName: 'Housecall Pro',
    logoSvg: '<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><circle cx="32" cy="32" r="30" fill="#4F2670"/><text x="50%" y="58%" text-anchor="middle" font-family="Inter,Arial,sans-serif" font-size="22" font-weight="800" fill="#E8B847">HP</text></svg>',
    tagline: 'Housecall Pro data imports in one click — jobs, customers, invoices.',
  },
  {
    id: 'jobber',
    displayName: 'Jobber',
    logoSvg: '<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><circle cx="32" cy="32" r="30" fill="#00A98F"/><text x="50%" y="58%" text-anchor="middle" font-family="Inter,Arial,sans-serif" font-size="22" font-weight="800" fill="#fff">JB</text></svg>',
    tagline: 'Jobber exports work out of the box — clients, properties, quotes.',
  },
  {
    id: 'maidly',
    displayName: 'Maidly',
    logoSvg: '<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><circle cx="32" cy="32" r="30" fill="#F25C66"/><text x="50%" y="58%" text-anchor="middle" font-family="Inter,Arial,sans-serif" font-size="22" font-weight="800" fill="#fff">ML</text></svg>',
    tagline: 'Maidly migration supported — pricing tiers + service catalog carry over.',
  },
  {
    id: 'google-calendar',
    displayName: 'Google Calendar',
    logoSvg: '<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><circle cx="32" cy="32" r="30" fill="#fff" stroke="#4285F4" stroke-width="2"/><text x="50%" y="58%" text-anchor="middle" font-family="Inter,Arial,sans-serif" font-size="20" font-weight="700" fill="#4285F4">G</text></svg>',
    tagline: 'Bring your Google Calendar — your existing schedule imports in one click.',
  },
] as const;

/** Rotation interval in milliseconds (matches the ZenMaid cadence
 *  from `competitor-screengrabs/zenmaid/PRICING-ANALYSIS.md` §5). */
const ROTATION_INTERVAL_MS = 3000;

/**
 * The headline copy above the carousel. Static across all 7 logos —
 * the rotation is in the logo + tagline line, not the headline.
 */
const HEADLINE = 'We\'ll bring your data with you.';
const SUBHEAD = 'Switching from another tool? Email us what you\'re using — we\'ll work with you to import it cleanly.';

// =============================================================================
// HTML rendering
// =============================================================================

/**
 * Render the carousel HTML section. Designed to sit between the
 * pricing cards + the FAQ on the public pricing.html page. The
 * section is `aria-live="polite"` so the rotation announcements
 * are screen-reader-friendly (but not interruptive).
 *
 * Renders all 7 logos stacked in the DOM (CSS `display: none`
 * toggles visibility); the JS IIFE in
 * `renderPricingCarouselScript()` cycles through them via the
 * `data-active` attribute.
 */
export function renderPricingCarousel(): string {
  const logoCards = LOGOS.map((logo, i) => `
    <div class="pricing-carousel-logo${i === 0 ? ' is-active' : ''}" data-carousel-logo="${escapeHtml(logo.id)}" data-carousel-index="${i}" aria-hidden="${i === 0 ? 'false' : 'true'}">
      <div class="pricing-carousel-logo-mark">${logo.logoSvg}</div>
      <div class="pricing-carousel-logo-text">
        <span class="pricing-carousel-logo-name">${escapeHtml(logo.displayName)}</span>
        <span class="pricing-carousel-logo-tagline">${escapeHtml(logo.tagline)}</span>
      </div>
    </div>
  `).join('');
  // The "Start your migration" CTA posts to the migration-request
  // route (mounted in this PR). The route writes to a new
  // `migration_requests` D1 table (migration 0081).
  return `
    <section class="pricing-carousel" aria-label="Free migration from your current tool">
      <div class="wrap">
        <h2 class="pricing-carousel-headline">${escapeHtml(HEADLINE)}</h2>
        <p class="pricing-carousel-subhead">${escapeHtml(SUBHEAD)}</p>
        <div class="pricing-carousel-stage" aria-live="polite">
          ${logoCards}
        </div>
        <form class="pricing-carousel-form" data-migration-request-form>
          <label for="migration-current-tool" class="pricing-carousel-label">I'm switching from</label>
          <select id="migration-current-tool" name="currentTool" class="pricing-carousel-select" required>
            <option value="" disabled selected>Pick a tool…</option>
            ${LOGOS.map((l) => `<option value="${escapeHtml(l.id)}">${escapeHtml(l.displayName)}</option>`).join('')}
            <option value="other">Something else</option>
          </select>
          <input type="email" name="email" class="pricing-carousel-input" placeholder="you@yourcompany.com" required aria-label="Your email" />
          <button type="submit" class="btn btn-primary pricing-carousel-submit">Start your migration →</button>
        </form>
        <p class="pricing-carousel-foot">Usually 24 hours or less. We'll add your tool to our importer library after the first migration.</p>
      </div>
    </section>
  `;
}

// =============================================================================
// Client-side script
// =============================================================================

/**
 * The JS handler that cycles through the logos + handles the
 * "Start your migration" form submit. Mounted in renderShell's
 * <script> block (the same place as the upgrade-prompt-modal
 * script + the topbar pill script).
 *
 * The rotation uses requestAnimationFrame for the fade transition
 * (200ms opacity 1→0→1, no layout shift). The form submit posts
 * to `/api/migration-request` with the operator's email + chosen
 * tool; on success the form swaps to a confirmation message.
 */
export function renderPricingCarouselScript(): string {
  return `
    (function () {
      var stage = document.querySelector('.pricing-carousel-stage');
      if (!stage) return; // carousel not on this page
      var logos = stage.querySelectorAll('[data-carousel-logo]');
      if (logos.length < 2) return; // nothing to rotate
      var idx = 0;
      var interval = ${ROTATION_INTERVAL_MS};
      function rotate() {
        logos[idx].classList.remove('is-active');
        logos[idx].setAttribute('aria-hidden', 'true');
        idx = (idx + 1) % logos.length;
        // requestAnimationFrame for the cross-fade.
        requestAnimationFrame(function () {
          logos[idx].classList.add('is-active');
          logos[idx].setAttribute('aria-hidden', 'false');
        });
      }
      setInterval(rotate, interval);

      // Handle the migration-request form submit.
      var form = document.querySelector('[data-migration-request-form]');
      if (form) {
        form.addEventListener('submit', async function (e) {
          e.preventDefault();
          var submitBtn = form.querySelector('button[type="submit"]');
          if (!submitBtn) return;
          var originalText = submitBtn.textContent;
          submitBtn.disabled = true;
          submitBtn.textContent = 'Sending…';
          try {
            var formData = new FormData(form);
            var body = JSON.stringify({
              currentTool: formData.get('currentTool') || '',
              email: formData.get('email') || ''
            });
            var res = await fetch('/api/migration-request', {
              method: 'POST',
              credentials: 'include',
              headers: { 'content-type': 'application/json' },
              body: body
            });
            var data = await res.json();
            if (!res.ok) {
              submitBtn.disabled = false;
              submitBtn.textContent = originalText;
              alert((data && data.message) ? data.message : 'Failed to submit migration request.');
              return;
            }
            // Success — swap the form for a confirmation message.
            var successMsg = document.createElement('p');
            successMsg.className = 'pricing-carousel-success';
            successMsg.textContent = 'Thanks — we\\'ll be in touch within 24 hours with the import plan.';
            form.parentNode.replaceChild(successMsg, form);
          } catch (err) {
            submitBtn.disabled = false;
            submitBtn.textContent = originalText;
            alert('Network error submitting migration request.');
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
 * Carousel CSS. Mounted in renderShell's <style> block.
 */
export function renderPricingCarouselStyles(): string {
  return `
    .pricing-carousel { padding: 80px 0; background: rgba(36,21,56,0.04); border-top: 1px solid rgba(36,21,56,0.10); border-bottom: 1px solid rgba(36,21,56,0.10); }
    @media (prefers-color-scheme: dark) { .pricing-carousel { background: rgba(255,255,255,0.04); border-color: rgba(255,255,255,0.10); } }
    .pricing-carousel .wrap { max-width: 880px; margin: 0 auto; padding: 0 24px; text-align: center; }
    .pricing-carousel-headline { margin: 0 0 12px; font-family: 'Fraunces', Georgia, serif; font-size: 36px; line-height: 1.2; letter-spacing: -0.02em; }
    @media (max-width: 720px) { .pricing-carousel-headline { font-size: 28px; } }
    .pricing-carousel-subhead { margin: 0 0 36px; font-size: 16px; line-height: 1.6; color: rgba(36,21,56,0.7); }
    @media (prefers-color-scheme: dark) { .pricing-carousel-subhead { color: rgba(248,244,237,0.7); } }
    .pricing-carousel-stage { position: relative; min-height: 92px; margin: 0 0 32px; }
    .pricing-carousel-logo { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; gap: 16px; opacity: 0; transition: opacity 200ms ease-in-out; }
    .pricing-carousel-logo.is-active { opacity: 1; }
    .pricing-carousel-logo-mark { flex: 0 0 auto; width: 72px; height: 72px; border-radius: 50%; overflow: hidden; display: flex; align-items: center; justify-content: center; box-shadow: 0 4px 12px rgba(0,0,0,0.10); }
    .pricing-carousel-logo-mark svg { width: 100%; height: 100%; }
    .pricing-carousel-logo-text { display: flex; flex-direction: column; align-items: flex-start; text-align: left; }
    .pricing-carousel-logo-name { font-family: 'Outfit', 'Inter', sans-serif; font-size: 18px; font-weight: 700; line-height: 1.2; margin-bottom: 4px; }
    .pricing-carousel-logo-tagline { font-size: 14px; line-height: 1.5; color: rgba(36,21,56,0.7); max-width: 520px; }
    @media (prefers-color-scheme: dark) { .pricing-carousel-logo-tagline { color: rgba(248,244,237,0.7); } }
    .pricing-carousel-form { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; justify-content: center; margin-bottom: 12px; max-width: 640px; margin-left: auto; margin-right: auto; }
    .pricing-carousel-label { font-size: 14px; font-weight: 600; }
    .pricing-carousel-select, .pricing-carousel-input { flex: 1 1 200px; min-width: 0; min-height: 44px; padding: 10px 14px; border: 1px solid rgba(36,21,56,0.20); border-radius: 8px; background: var(--paper, #F8F4ED); color: var(--ink, #241538); font-size: 15px; font-family: inherit; }
    @media (prefers-color-scheme: dark) { .pricing-carousel-select, .pricing-carousel-input { background: #2A1A3D; color: #F8F4ED; border-color: rgba(255,255,255,0.20); } }
    .pricing-carousel-submit { flex: 0 0 auto; min-height: 44px; }
    .pricing-carousel-foot { margin: 12px 0 0; font-size: 13px; color: rgba(36,21,56,0.55); }
    @media (prefers-color-scheme: dark) { .pricing-carousel-foot { color: rgba(248,244,237,0.55); } }
    .pricing-carousel-success { padding: 18px; background: rgba(75,167,116,0.15); border: 1px solid rgba(75,167,116,0.40); border-radius: 10px; color: #2D6E48; font-size: 15px; line-height: 1.5; margin: 0 auto; max-width: 480px; }
    @media (prefers-color-scheme: dark) { .pricing-carousel-success { background: rgba(75,167,116,0.20); border-color: rgba(75,167,116,0.40); color: #B5E5C6; } }
  `;
}
