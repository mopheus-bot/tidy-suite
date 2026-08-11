/**
 * Tidy marketing-site behavior.
 *
 * Single source of truth for client-side interactivity across the
 * marketing pages (/, /about, /contact, /pricing, /trial, /privacy,
 * /terms, /404).
 *
 * Currently responsible for:
 *   1. The "Start a 14-day trial" navbar CTA — intercepts the click,
 *      checks the visitor's trial eligibility via
 *      /api/eligibility/trial, and routes accordingly:
 *        - eligible (guest or never-trial) → /trial
 *        - trial active                    → /app
 *        - trial used / converted          → /pricing?ineligible=1
 *   2. The in-page ineligible toast on /pricing when the page is
 *      reached via the eligibility redirect. Reads ?ineligible=1 and
 *      renders a dismissable banner with the reason.
 *
 * No dependencies. No build step. Loaded as a deferred module from
 * every marketing page.
 */

(function () {
  'use strict';

  // -------------------------------------------------------------------------
  // 1. Trial CTA eligibility router
  // -------------------------------------------------------------------------
  // Wait for DOM. Document is parsed by the time the deferred module
  // runs, so the navbar is already in the DOM.
  function initTrialCta() {
    var cta = document.querySelector('.btn-trial-header');
    if (!cta) return;

    cta.addEventListener('click', function (event) {
      // Honor cmd/ctrl/middle-click — let the user open in a new tab
      // without triggering the eligibility check.
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.button === 1) {
        return;
      }
      // Only intercept for same-tab navigations.
      event.preventDefault();
      checkEligibilityAndRoute();
    });
  }

  function checkEligibilityAndRoute() {
    fetch('/api/eligibility/trial', {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    })
      .then(function (res) {
        if (!res.ok) {
          // API failure (5xx, network error, etc.) → default to /trial.
          // The trial page itself works without an API call; this is
          // a safe fallback.
          return { eligible: true, reason: 'guest', redirect: '/trial' };
        }
        return res.json();
      })
      .then(function (data) {
        if (data && typeof data.redirect === 'string' && data.redirect.length > 0) {
          window.location.href = data.redirect;
        } else {
          window.location.href = '/trial';
        }
      })
      .catch(function () {
        // Network error → default to /trial. Same fallback as above.
        window.location.href = '/trial';
      });
  }

  // -------------------------------------------------------------------------
  // 2. /pricing ineligibility toast
  // -------------------------------------------------------------------------
  // Reads ?ineligible=1 (and optional ?reason=...) and renders a toast.
  // The toast is dismissable; once closed, it stays closed for the
  // session (we don't re-show on the same URL).
  function initIneligibleToast() {
    var params = new URLSearchParams(window.location.search);
    if (params.get('ineligible') !== '1') return;

    var reason = params.get('reason') || 'trial_used';
    var message = TOAST_COPY[reason] || TOAST_COPY.trial_used;

    // Don't double-render if a toast already exists (e.g. SPA nav).
    if (document.querySelector('.toast-banner')) return;

    var banner = document.createElement('div');
    banner.className = 'toast-banner';
    banner.setAttribute('role', 'status');
    banner.setAttribute('aria-live', 'polite');
    banner.innerHTML =
      '<div class="toast-body">' +
      '  <span class="toast-title">' + escapeHtml(message.title) + '</span>' +
      '  <span class="toast-text">' + message.body + '</span>' +
      '</div>' +
      '<button class="toast-close" type="button" aria-label="Dismiss">&times;</button>';
    document.body.appendChild(banner);

    var closeBtn = banner.querySelector('.toast-close');
    if (closeBtn) {
      closeBtn.addEventListener('click', function () {
        banner.remove();
        // Clean up the URL so a page refresh doesn't re-show the toast.
        var url = new URL(window.location.href);
        url.searchParams.delete('ineligible');
        url.searchParams.delete('reason');
        window.history.replaceState({}, document.title, url.toString());
      });
    }

    // Auto-dismiss after 12s. Long enough to read, short enough to
    // not get in the way of the page content.
    setTimeout(function () {
      if (banner && banner.parentNode) {
        banner.remove();
        var url = new URL(window.location.href);
        url.searchParams.delete('ineligible');
        url.searchParams.delete('reason');
        window.history.replaceState({}, document.title, url.toString());
      }
    }, 12000);
  }

  // -------------------------------------------------------------------------
  // Copy for the toast, by reason. Keep the wording honest and brief;
  // the user just wants to know what's going on and what to do next.
  // -------------------------------------------------------------------------
  var TOAST_COPY = {
    trial_used: {
      title: "You've already used your trial",
      body:
        "Your account is on the Free tier. " +
        "Upgrade to Solo, Pro, Business, or Corporate anytime from " +
        '<a href="/app/billing">/app/billing</a>.',
    },
    converted: {
      title: "You're on a paid plan",
      body:
        "Your 14-day trial already converted. " +
        "Manage your plan from <a href=\"/app/billing\">/app/billing</a>.",
    },
    trial_active: {
      title: "Your trial is active",
      body:
        "Head to your <a href=\"/app\">dashboard</a> to keep building.",
    },
  };

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // -------------------------------------------------------------------------
  // Bootstrap
  // -------------------------------------------------------------------------
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      initTrialCta();
      initIneligibleToast();
    });
  } else {
    initTrialCta();
    initIneligibleToast();
  }
})();
