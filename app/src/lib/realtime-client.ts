/**
 * v2 M2+ H5.1 (2026-08-17) — Realtime client-side EventSource wrapper.
 *
 * Per DB-HARDEN.md §5.10 (H5.1 spec — Core realtime
 * infrastructure): the page-side wrapper around the
 * EventSource API. The H5.2-N slices use this to subscribe
 * to specific event types + update the page in place.
 *
 * Usage in a page-side script (non-React, vanilla JS):
 *
 *   const handle = useRealtime('bid_status_changed', (event) => {
 *     updateBidInUI(event.payload.bidId, event.payload.newStatus);
 *   });
 *
 *   // On page unload:
 *   handle.close();
 *
 * The wrapper handles:
 *   1. Connection state tracking ('connecting' | 'open' | 'closed')
 *   2. Auto-reconnect (EventSource does this by default; we
 *      just expose the state for the UI to render)
 *   3. Type-safe event dispatch (only events matching the
 *      requested type are delivered to the handler)
 *   4. JSON parsing (the DO sends `data: {json}\n\n`; we
 *      parse the JSON + match the type)
 *   5. Heartbeat handling (`:keepalive` SSE comments are
 *      ignored by EventSource natively, so no work here)
 *
 * The wrapper is intentionally minimal (~50 lines) — it
 * exposes a single `useRealtime` function that returns a
 * `RealtimeHandle`. The full EventSource lifecycle is
 * managed inside the wrapper.
 */

import type { RealtimeEvent, RealtimeEventType, EventPayloadMap } from './realtime';

/** The state of the SSE connection. */
export type RealtimeState = 'connecting' | 'open' | 'closed';

/**
 * The handle returned by `useRealtime`. Call `close()` to
 * tear down the EventSource + clear the state listener.
 */
export type RealtimeHandle = {
  /** Tear down the EventSource + clear all listeners. */
  close: () => void;
  /** The current state of the connection. */
  getState: () => RealtimeState;
};

/**
 * Subscribe to a realtime event type. The handler is
 * called for every event of the requested type that the
 * DO broadcasts. Other event types are ignored.
 *
 * @param eventType - the event type to subscribe to
 * @param handler - the function called for matching events
 * @param onStateChange - optional callback fired when the
 *   EventSource state changes ('connecting' / 'open' / 'closed').
 *   Used by the .realtime-status pill.
 * @returns a handle to close the subscription
 */
export function useRealtime<T extends RealtimeEventType>(
  eventType: T,
  handler: (event: RealtimeEvent<T>) => void,
  onStateChange?: (state: RealtimeState) => void
): RealtimeHandle {
  // The EventSource auto-reconnects on disconnect.
  // Per the §5.5 spec, we don't persist missed events —
  // a page reload shows the current state via the regular
  // REST endpoints. (The §5 Q5.3 trade-off.)
  const source = new EventSource('/api/realtime/stream');
  let state: RealtimeState = 'connecting';
  onStateChange?.(state);

  source.addEventListener('open', () => {
    state = 'open';
    onStateChange?.(state);
  });

  source.addEventListener('error', () => {
    // EventSource fires 'error' both on transient
    // disconnects (in which case it's about to auto-
    // reconnect) and on permanent failures (in which
    // case the readyState is CLOSED). We track both
    // as 'closed' for the UI — the auto-reconnect
    // reopens the stream, which fires 'open' again
    // and the UI flips back to 'open'.
    state = 'closed';
    onStateChange?.(state);
  });

  // The 'message' event fires for every `data:` line the
  // server sends. We JSON.parse + check the type + dispatch.
  source.addEventListener('message', (e: Event) => {
    const data = (e as MessageEvent).data;
    if (typeof data !== 'string') return;
    try {
      const event = JSON.parse(data) as RealtimeEvent;
      if (event.type === eventType) {
        handler(event as RealtimeEvent<T>);
      }
    } catch {
      // Malformed JSON — ignore. The DO always sends
      // valid JSON (the publish helper JSON.stringifies
      // the event before sending), so this only fires
      // on a bug or a tampered response.
    }
  });

  return {
    close: () => {
      source.close();
      state = 'closed';
      onStateChange?.(state);
    },
    getState: () => state,
  };
}

/**
 * Low-level: connect to the realtime stream and dispatch
 * ALL events to the handler (no type filter). Used by
 * the topbar's .realtime-status pill (which wants to
 * know when ANY event arrives to flip the pill from
 * "Live" to "Reconnecting" briefly).
 *
 * Most pages should use `useRealtime(type, handler)`
 * instead. This is for the page-shell-level subscription.
 */
export function connectRealtimeStream(
  onStateChange: (state: RealtimeState) => void
): RealtimeHandle {
  const source = new EventSource('/api/realtime/stream');
  let state: RealtimeState = 'connecting';
  onStateChange(state);

  source.addEventListener('open', () => {
    state = 'open';
    onStateChange(state);
  });
  source.addEventListener('error', () => {
    state = 'closed';
    onStateChange(state);
  });

  return {
    close: () => {
      source.close();
      state = 'closed';
      onStateChange(state);
    },
    getState: () => state,
  };
}

// -----------------------------------------------------------------------------
// v2 M2+ H5.7 (2026-08-17) — Topbar "Live" pill inline script
// -----------------------------------------------------------------------------
//
// Per DB-HARDEN.md §5.16 (H5.7 spec) + §5.22 (H5.7.4) + §5.24
// (H5.7.1) + §5.25 (H5.7.3): the topbar "Live" pill renders in
// the V3 topbar on every signed-in /app/* page. The H5.7 IIFE
// subscribes to the SSE stream and updates the pill on state
// change. The H5.7.3 work extends this to the SP portal
// (`/app/sp*`, uses .sp-topbar) + the customer portal
// (`/portal/*`, uses .topbar). The IIFE is the same in all
// three render paths — the only difference is which render
// shell inlines the IIFE. The SP portal goes through
// `renderShell` (env: 'signed-out'), so it inherits the IIFE
// automatically once the pill HTML is added. The customer
// portal uses a separate `renderPortalShell` and needs the
// IIFE inlined explicitly.

/**
 * Render the "Live" pill + the events popover HTML. Used by:
 *   - `renderTopbarV3` (page.ts) — office topbar on every signed-in /app/* page
 *   - `app-sp.ts` — SP portal topbar
 *   - `renderPortalShell` (portal-render.ts) — customer portal topbar
 *
 * The pill is a `<button>` that toggles a small popover
 * (anchored below the pill) when clicked. The popover shows
 * the count of events in the last hour + the most recent
 * event (type + actor + relative time) + a "View all
 * activity →" link. The IIFE in `topbarPillScript()` wires up
 * the click handler + the event tracking + the click-outside
 * close.
 *
 * v2 M2+ H5.7.2 (2026-08-17) — extends the H5.7 passive
 * connection-state indicator with a click handler that shows
 * recent activity. Per DB-HARDEN.md §5.26.
 *
 * The activityHref option lets each render site link to the
 * appropriate activity page for its audience:
 *   - office → /app/team/activity (the H3 activity page)
 *   - SP → /app/sp (the SP dashboard)
 *   - customer → /portal/dashboard (the customer dashboard)
 */
export function renderTopbarPill(opts?: { activityHref?: string }): string {
  const activityHref = opts?.activityHref ?? '/app/team/activity';
  return `
    <div class="realtime-topbar-pill-wrap" data-events-wrap>
      <button type="button" class="realtime-topbar-pill" data-state="connecting" data-events-toggle aria-live="polite" aria-haspopup="true" aria-expanded="false" title="Realtime events">
        <span class="realtime-topbar-pill-label" data-events-label>\\u25CB Connecting\\u2026</span>
        <span class="realtime-topbar-pill-count" data-events-count hidden>0</span>
      </button>
      <div class="realtime-topbar-pill-popover" data-events-popover role="dialog" aria-label="Realtime events" hidden>
        <div class="realtime-topbar-pill-popover-head">
          <span data-events-count-label>0 events in the last hour</span>
        </div>
        <div class="realtime-topbar-pill-popover-body" data-events-last>
          <div class="realtime-topbar-pill-popover-empty">No events yet</div>
        </div>
        <a class="realtime-topbar-pill-popover-foot" href="${activityHref}" data-events-view-all>View all activity \\u2192</a>
      </div>
    </div>
  `.trim();
}

/**
 * Render the inline `<script>` for the topbar "Live" pill.
 * The script is a self-contained IIFE that:
 *   1. Queries `.realtime-topbar-pill` (the topbar pill button).
 *   2. If the pill is not on the page, the IIFE is a no-op
 *      (early return — the H5.7 spec).
 *   3. Connects to `/api/realtime/stream` via EventSource.
 *   4. Updates the pill's `data-state` on `open` / `error`.
 *   5. H5.7.4 — shows "Reconnecting…" (the 'connecting' state)
 *      for 5s on transient disconnect, then "Offline" (the
 *      'closed' state) if reconnect fails.
 *   6. H5.7.1 — fans out a `tidyToast` for every recognized
 *      event type, unless the current page sets
 *      `window.__realtimePageHandled = true` (the H5.2-H5.6
 *      pages do this to avoid duplicate toasts).
 *   7. H5.7.2 — tracks a rolling 1h window of events in memory,
 *      updates a count badge on the pill, and shows a popover
 *      with the most recent event on click. Click-outside
 *      + Escape close the popover.
 *   8. Closes the EventSource on `pagehide` (bfcache safety
 *      per the H1c bfcache lesson).
 *
 * Used by:
 *   - `renderShell` (page.ts) — office topbar on every signed-in /app/* page
 *   - `renderPortalShell` (portal-render.ts) — customer portal topbar
 *
 * The SP topbar (`.sp-topbar` in app-sp.ts) uses `renderShell`
 * with `env: 'signed-out'`, so it inherits the IIFE
 * automatically once the pill HTML is added.
 */
export function topbarPillScript(): string {
  return `
<script>
(function () {
  // v2 M2+ H5.7 (2026-08-17) — Topbar "Live" pill wiring.
  // v2 M2+ H5.7.1 (2026-08-17) — topbar toast fan-out.
  // v2 M2+ H5.7.2 (2026-08-17) — click handler + events
  //   popover. The popover shows the count of events in the
  //   last hour + the most recent event. The H5.7 IIFE was
  //   extracted to topbarPillScript() in H5.7.3 (single
  //   source of truth for office + SP + customer portal).
  //
  // Per DB-HARDEN.md §5.16: the topbar pill is a passive
  // system-health indicator that shows the SSE connection state
  // on every signed-in /app/* page + the SP portal + the
  // customer portal (H5.7.3). The pill is rendered as
  // <button class="realtime-topbar-pill"> in the topbar. This
  // IIFE subscribes to the same SSE stream that the H5.2-H5.6
  // page-level subscriptions use, but it does NOT filter by
  // event type — it tracks the EventSource connection state
  // (connecting / open / closed), fans out toasts (H5.7.1), and
  // shows recent activity on click (H5.7.2).
  //
  // The class is .realtime-topbar-pill (NOT .realtime-status)
  // so the page-level scripts (which do
  // document.querySelector('.realtime-status')) don't grab the
  // topbar pill by mistake. Distinct class names keep the two
  // pill systems independent.
  //
  // bfcache safety (the H1c bfcache lesson): the EventSource
  // is closed on pagehide so the runtime can GC the connection.
  // When the page is restored from bfcache, the 'pageshow'
  // handler forces a reload, which re-runs this IIFE and
  // opens a fresh EventSource.
  var wrap = document.querySelector('[data-events-wrap]');
  var pill = document.querySelector('.realtime-topbar-pill');
  if (!wrap || !pill) {
    return;
  }
  var label = document.querySelector('[data-events-label]');
  var countBadge = document.querySelector('[data-events-count]');
  var popover = document.querySelector('[data-events-popover]');
  var countLabel = document.querySelector('[data-events-count-label]');
  var lastEl = document.querySelector('[data-events-last]');
  var RECONNECT_GRACE_MS = 5000;
  var EVENT_WINDOW_MS = 60 * 60 * 1000;  // 1 hour rolling window
  var reconnectTimer = null;
  function setState(s) {
    pill.setAttribute('data-state', s);
    if (label) {
      if (s === 'open') label.textContent = '\\u25CF Live';
      else if (s === 'connecting') label.textContent = '\\u25CB Reconnecting\\u2026';
      else label.textContent = '\\u25CB Offline';
    }
  }
  setState('connecting');
  function fanoutToast(ev) {
    try {
      if (!ev || typeof ev !== 'object' || !ev.type || !ev.payload) return;
      if (window.__realtimePageHandled === true) return;
      if (typeof window.tidyToast !== 'function') return;
      var p = ev.payload;
      var msg = null;
      var kind = 'info';
      switch (ev.type) {
        case 'crew_clock_in': msg = (p.userName || 'Someone') + ' clocked in'; kind = 'success'; break;
        case 'crew_clock_out': msg = (p.userName || 'Someone') + ' clocked out'; break;
        case 'bid_created': msg = 'New bid: ' + (p.bidName || 'untitled'); kind = 'success'; break;
        case 'bid_status_changed': msg = (p.bidName || 'bid') + ': ' + (p.oldStatus || '?') + ' \\u2192 ' + (p.newStatus || '?'); break;
        case 'prospect_created': msg = 'New prospect: ' + (p.prospectName || 'untitled'); kind = 'success'; break;
        case 'prospect_updated': msg = 'Prospect updated: ' + (p.prospectName || 'untitled'); break;
        case 'contract_created': msg = 'New contract: ' + (p.contractName || 'untitled'); kind = 'success'; break;
        case 'contract_renewed': msg = 'Contract renewed: ' + (p.contractName || 'untitled'); kind = 'success'; break;
        case 'crew_member_added': msg = (p.userName || 'Someone') + ' added to ' + (p.crewName || 'a crew'); break;
        case 'crew_member_removed': msg = (p.userName || 'Someone') + ' removed from ' + (p.crewName || 'a crew'); break;
        default: return;
      }
      if (msg) window.tidyToast(msg, kind);
    } catch (_) { /* noop */ }
  }
  // v2 M2+ H5.7.2 (2026-08-17) — event tracking for the
  // popover. Track a rolling 1h window of events in memory
  // + the most recent event. Prune entries older than 1h
  // on every new event + every minute via setInterval.
  // The events are summarized for the popover: each entry
  // is { ts, type, label, kind } where label is a short
  // human-readable string + kind is the toast kind
  // (success / info).
  function summarizeEvent(ev) {
    var p = (ev && ev.payload) || {};
    switch (ev.type) {
      case 'crew_clock_in': return { label: (p.userName || 'Someone') + ' clocked in', kind: 'success' };
      case 'crew_clock_out': return { label: (p.userName || 'Someone') + ' clocked out', kind: 'info' };
      case 'bid_created': return { label: 'New bid: ' + (p.bidName || 'untitled'), kind: 'success' };
      case 'bid_status_changed': return { label: (p.bidName || 'bid') + ': ' + (p.oldStatus || '?') + ' \\u2192 ' + (p.newStatus || '?'), kind: 'info' };
      case 'prospect_created': return { label: 'New prospect: ' + (p.prospectName || 'untitled'), kind: 'success' };
      case 'prospect_updated': return { label: 'Prospect updated: ' + (p.prospectName || 'untitled'), kind: 'info' };
      case 'contract_created': return { label: 'New contract: ' + (p.contractName || 'untitled'), kind: 'success' };
      case 'contract_renewed': return { label: 'Contract renewed: ' + (p.contractName || 'untitled'), kind: 'success' };
      case 'crew_member_added': return { label: (p.userName || 'Someone') + ' added to ' + (p.crewName || 'a crew'), kind: 'info' };
      case 'crew_member_removed': return { label: (p.userName || 'Someone') + ' removed from ' + (p.crewName || 'a crew'), kind: 'info' };
      default: return null;
    }
  }
  function relativeTime(ms) {
    var diff = Date.now() - ms;
    if (diff < 60 * 1000) return 'just now';
    if (diff < 60 * 60 * 1000) {
      var mins = Math.floor(diff / (60 * 1000));
      return mins + 'm ago';
    }
    var hours = Math.floor(diff / (60 * 60 * 1000));
    return hours + 'h ago';
  }
  function escHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }
  var events = [];
  function pruneEvents() {
    var cutoff = Date.now() - EVENT_WINDOW_MS;
    while (events.length > 0 && events[0].ts < cutoff) {
      events.shift();
    }
  }
  function trackEvent(ev) {
    var summary = summarizeEvent(ev);
    if (!summary) return;
    events.push({ ts: Date.now(), type: ev.type, label: summary.label, kind: summary.kind });
    pruneEvents();
    renderCount();
    renderLast();
  }
  function renderCount() {
    var n = events.length;
    if (countLabel) {
      countLabel.textContent = n + ' event' + (n === 1 ? '' : 's') + ' in the last hour';
    }
    if (countBadge) {
      if (n > 0) {
        countBadge.textContent = n > 99 ? '99+' : String(n);
        countBadge.hidden = false;
      } else {
        countBadge.hidden = true;
      }
    }
  }
  function renderLast() {
    if (!lastEl) return;
    if (events.length === 0) {
      lastEl.innerHTML = '<div class="realtime-topbar-pill-popover-empty">No events yet</div>';
      return;
    }
    var e = events[events.length - 1];
    lastEl.innerHTML = '<div class="realtime-topbar-pill-popover-last" data-kind="' + escHtml(e.kind) + '">'
      + '<div class="realtime-topbar-pill-popover-last-label">' + escHtml(e.label) + '</div>'
      + '<div class="realtime-topbar-pill-popover-last-time">' + escHtml(relativeTime(e.ts)) + '</div>'
      + '</div>';
  }
  // v2 M2+ H5.7.2 — click handler. Toggles the popover.
  // Click-outside + Escape close the popover.
  // v2 M2+ H5.7.2 polish (2026-08-17) — focus management:
  // when the popover opens, focus moves to the first
  // focusable element inside (the "View all activity" link
  // or the popover itself if no focusable child). When the
  // popover closes, focus returns to the pill (the trigger).
  // This makes the popover keyboard-navigable + screen-
  // reader-friendly. The H1c bfcache lesson is honored: the
  // pagehide handler below closes the EventSource + clears
  // the prune interval.
  function getPopoverFocusable() {
    if (!popover) return null;
    // Prefer the first focusable child (a link, button, or
    // input). If none, fall back to the popover element
    // itself (the popover has tabindex=-1 so it can be
    // focused programmatically).
    var focusable = popover.querySelector('a, button, input, [tabindex]');
    if (focusable) return focusable;
    // Make the popover focusable as a fallback (so the
    // focus ring is visible + screen readers announce the
    // popover content).
    popover.setAttribute('tabindex', '-1');
    return popover;
  }
  function openPopover() {
    if (!popover) return;
    popover.hidden = false;
    pill.setAttribute('aria-expanded', 'true');
    renderCount();
    renderLast();
    // H5.7.2 polish — move focus to the first focusable
    // element inside the popover. Use a microtask so the
    // popover is visible + has its dimensions before we
    // focus (avoids a "scroll-into-view" jank on some
    // browsers).
    var focusTarget = getPopoverFocusable();
    if (focusTarget) {
      Promise.resolve().then(function () { try { focusTarget.focus(); } catch (_) { /* noop */ } });
    }
  }
  function closePopover() {
    if (!popover) return;
    // H5.7.2 polish — return focus to the pill (the
    // trigger), so keyboard users don't lose their place
    // when the popover closes. Skip if focus is already
    // elsewhere (e.g., the user clicked outside, the
    // focus is on the click target — no need to yank it
    // back).
    if (popover.hidden) return;
    var wasFocused = document.activeElement;
    var focusWillReturnToPill = wasFocused && popover.contains(wasFocused);
    popover.hidden = true;
    pill.setAttribute('aria-expanded', 'false');
    if (focusWillReturnToPill) {
      try { pill.focus(); } catch (_) { /* noop */ }
    }
  }
  function togglePopover() {
    if (!popover) return;
    if (popover.hidden) openPopover();
    else closePopover();
  }
  pill.addEventListener('click', function (ev) {
    ev.stopPropagation();
    togglePopover();
  });
  // Click-outside: any click on document that isn't inside
  // the wrap closes the popover. Use mousedown so the
  // close happens before any other handler.
  document.addEventListener('mousedown', function (ev) {
    if (!popover || popover.hidden) return;
    if (wrap && !wrap.contains(ev.target)) closePopover();
  });
  // Escape closes the popover.
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape' && popover && !popover.hidden) {
      closePopover();
      ev.stopPropagation();
    }
  });
  // Prune the events window every minute (defensive — the
  // on-event prune handles the hot path; the interval
  // covers the "no events arrive for a while" case).
  var pruneInterval = setInterval(function () {
    var before = events.length;
    pruneEvents();
    if (events.length !== before) {
      renderCount();
      renderLast();
    }
  }, 60 * 1000);
  var es = new EventSource('/api/realtime/stream');
  es.addEventListener('open', function () {
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    setState('open');
  });
  es.addEventListener('error', function () {
    setState('connecting');
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(function () {
      setState('closed');
      reconnectTimer = null;
    }, RECONNECT_GRACE_MS);
  });
  es.addEventListener('message', function (e) {
    var data = e.data;
    if (typeof data !== 'string') return;
    var ev;
    try { ev = JSON.parse(data); } catch (_) { return; }
    fanoutToast(ev);
    trackEvent(ev);
  });
  window.addEventListener('pagehide', function () {
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    if (pruneInterval) { clearInterval(pruneInterval); pruneInterval = null; }
    try { es.close(); } catch (_) { /* noop */ }
  });
})();
</script>
  `.trim();
}

// -----------------------------------------------------------------------------
// v2 M2+ H5.2 (2026-08-17) — Dispatch board realtime script
// -----------------------------------------------------------------------------
//
// Per DB-HARDEN.md §5.11 (H5.2 spec): the dispatch board page
// (`/app/team/dispatch`) subscribes to `crew_clock_in` +
// `crew_clock_out` events and shows a toast for each. The
// page also renders a `.realtime-status` pill in the header
// (3 states: open / connecting / closed).
//
// The pattern: a string of inline JS that the page handler
// inlines into the rendered HTML. Same approach as
// `entityPopupScript` in `lib/entity-popup.ts` — a small
// IIFE that wires the EventSource + the handlers, then
// returns a cleanup hook for `pagehide` (bfcache safety per
// the H1c bfcache lesson).
//
// Why a STRING, not a separate .js file:
//   - The page is server-rendered HTML (no React/JSX). The
//     existing popup pattern uses inline `<script>` blocks
//     (e.g. `schedulePopupScript()` in the dispatch page).
//     Adding a separate static asset requires wrangler
//     asset config + a cache-bust strategy. The inline
//     string keeps the page self-contained.
//   - The script is tiny (~50 lines). The maintenance cost
//     of inlining is low.
//
// Usage in a page handler:
//   const body = `
//     ...
//     <span class="realtime-status" data-state="connecting">○ Reconnecting…</span>
//     ...
//     ${dispatchRealtimeScript()}
//   `;

/**
 * Render the inline `<script>` for the dispatch board's
 * realtime subscription. The script:
 *   1. Connects to `/api/realtime/stream` via EventSource.
 *   2. On crew_clock_in event, shows a toast "{userName} clocked in to a job".
 *   3. On crew_clock_out event, shows a toast "{userName} clocked out".
 *   4. Updates the FIRST `.realtime-status` element's `data-state`
 *      attribute as the EventSource state changes.
 *   5. Closes the EventSource on `pagehide` (bfcache safety — the
 *      H1c bfcache lesson).
 *
 * The script is a single IIFE — no globals leak into the
 * page's other scripts.
 */
export function dispatchRealtimeScript(): string {
  return `
<script>
(function () {
  // v2 M2+ H5.2 (2026-08-17) — dispatch board realtime subscription.
  // v2 M2+ H5.7.1 (2026-08-17) — set the
  //   window.__realtimePageHandled flag so the topbar pill
  //   toast fan-out (H5.7.1) skips events on this page
  //   (avoids duplicate toasts on the 5 H5.2-H5.6 pages).
  // Per DB-HARDEN.md §5.11: subscribe to crew_clock_in +
  // crew_clock_out, show a toast for each, update the
  // .realtime-status pill state.
  window.__realtimePageHandled = true;
  var pill = document.querySelector('.realtime-status');
  function setState(s) {
    if (!pill) return;
    pill.setAttribute('data-state', s);
    if (s === 'open') pill.textContent = '\\u25CF Live';
    else if (s === 'connecting') pill.textContent = '\\u25CB Connecting…';
    else pill.textContent = '\\u25CB Reconnecting…';
  }
  setState('connecting');

  // The EventSource auto-reconnects on transient disconnect.
  // Per §5.5 + the §5 Q5.3 trade-off, we don't persist missed
  // events — a page reload shows the current state via the
  // regular REST endpoints.
  var es = new EventSource('/api/realtime/stream');

  es.addEventListener('open', function () { setState('open'); });
  es.addEventListener('error', function () { setState('closed'); });

  es.addEventListener('message', function (e) {
    var data = e.data;
    if (typeof data !== 'string') return;
    var ev;
    try { ev = JSON.parse(data); } catch (_) { return; }
    if (!ev || typeof ev !== 'object') return;

    // Only handle the H5.2 events (clock in/out). Other event
    // types (bid_*, prospect_*, contract_*, crew_member_*) are
    // for H5.3-N pages; the dispatch page ignores them.
    if (ev.type === 'crew_clock_in' && ev.payload && ev.payload.userName) {
      if (typeof window.tidyToast === 'function') {
        window.tidyToast(ev.payload.userName + ' clocked in to a job', 'success');
      }
      // v2 M2+ H5.2.1 (2026-08-17) — dispatch row update.
      // Flip the matching entry card's status pill to
      // 'in_progress' on clock-in. The card uses
      // data-entity-id="<scheduleEntry.id>" and the event's
      // payload.jobId now carries the schedule entry ID
      // (a.jobId — the H5.2.1 publish-payload fix). If the
      // card isn't in the current DOM (e.g. the user is
      // looking at a different week), the row update is a
      // no-op; the toast is the affordance. Per DB-HARDEN.md
      // §5.17 (H5.2.1 spec).
      if (ev.payload.jobId) {
        flipEntryCardStatus(ev.payload.jobId, 'in_progress');
      }
    } else if (ev.type === 'crew_clock_out' && ev.payload && ev.payload.userName) {
      if (typeof window.tidyToast === 'function') {
        window.tidyToast(ev.payload.userName + ' clocked out', 'info');
      }
      // v2 M2+ H5.2.1 (2026-08-17) — dispatch row update.
      // Flip the matching entry card's status pill to
      // 'completed' on clock-out. Same H5.2.1 pattern as
      // the clock-in row update above.
      if (ev.payload.jobId) {
        flipEntryCardStatus(ev.payload.jobId, 'completed');
      }
    } else if (ev.type === 'schedule_entry_updated' && ev.payload && ev.payload.entryId) {
      // v2 M3.5 (2026-08-19) — dispatch drag-and-drop live update.
      // Another dispatch viewer just reassigned or time-shifted
      // a job. The card's position (column + Y) is server-rendered,
      // so the live update is a quick reload (the D1 query is
      // cheap). The debounce ensures multiple rapid edits don't
      // thrash the page — they batch into one reload.
      // Per DB-HARDEN.md §5.11 + M3.5 §1.1.
      if (window.__dispatchDebounceTimer) clearTimeout(window.__dispatchDebounceTimer);
      window.__dispatchDebounceTimer = setTimeout(function () {
        window.location.reload();
      }, 400);
    } else if (ev.type === 'schedule_entry_photo_added' && ev.payload && ev.payload.entryId) {
      // v2 M3.5 Task #6 (2026-08-20) — photo uploaded for an
      // entry. Refresh the photo-count badge for the card.
      // We don't reload the page (the photo tiles are in the
      // popup, not the dispatch board); we just bump the badge.
      bumpPhotoBadge(ev.payload.entryId, +1);
    } else if (ev.type === 'schedule_entry_photo_removed' && ev.payload && ev.payload.entryId) {
      bumpPhotoBadge(ev.payload.entryId, -1);
    } else if (ev.type === 'crew_clock_in' && ev.payload && ev.payload.timeEntryId) {
      // v2 M3.5 Task #7 (2026-08-20) — a crew member just clocked
      // in. Show the green/yellow/red GPS badge on the entry card.
      // We don't reload — the badge DOM is in place; we just
      // show it + set the right color based on geofencePass.
      setClockBadge(ev.payload, 'in');
    } else if (ev.type === 'crew_clock_out' && ev.payload && ev.payload.timeEntryId) {
      setClockBadge(ev.payload, 'out');
    }
  });

  // v2 M3.5 Task #6 (2026-08-20) — bumpPhotoBadge helper.
  // Reads the badge text (e.g. "📷 2/2"), adjusts the count by
  // delta, and updates the badge class. If the new count is 0,
  // hides the badge. The page reload is a fallback — this is the
  // primary live path for the OTHER dispatch viewers in the
  // same org (so their badge updates without a reload).
  function bumpPhotoBadge(entryId, delta) {
    try {
      var badge = document.querySelector(
        '[data-photo-badge-for="' + entryId + '"]'
      );
      if (!badge) return;
      var m = badge.textContent.match(/(\d+)\/(\d+|\u221e)/);
      if (!m) return;
      var cur = parseInt(m[1], 10);
      var target = m[2] === '\u221e' ? Infinity : parseInt(m[2], 10);
      var next = Math.max(0, cur + delta);
      badge.textContent = '\ud83d\udcf7 ' + next + '/' + (target === Infinity ? '\u221e' : target);
      if (next === 0) {
        badge.style.display = 'none';
        badge.classList.add('zero');
      } else if (target !== Infinity && next < target) {
        badge.style.display = '';
        badge.classList.remove('zero');
        badge.classList.add('short');
      } else if (target !== Infinity && next >= target) {
        badge.style.display = '';
        badge.classList.remove('zero');
        badge.classList.remove('short');
      } else {
        badge.style.display = '';
        badge.classList.remove('zero');
        badge.classList.remove('short');
      }
    } catch (_) { /* silent fail */ }
  }

  // v2 M3.5 Task #7 (2026-08-20) — setClockBadge helper.
  // Updates the entry card's GPS badge based on the realtime
  // crew_clock_in / crew_clock_out event.
  //   mode='in'  → show the badge (green/yellow/red based on
  //                 geofencePass: 1=pass, 0=soft fail, null=denied).
  //   mode='out' → hide the badge (the crew is no longer clocked
  //                 in; the timesheet row updates via the realtime
  //                 listener on the timesheet page if the user has
  //                 it open).
  function setClockBadge(payload, mode) {
    try {
      // The payload has timeEntryId (the time entry id), userId
      // (the crew member), buildingId, geofencePass, userName.
      // The badge is keyed by entry id (schedule entry id), NOT
      // time entry id — but the schedule entry id isn't in the
      // payload. For v1 we look up via the scheduleEntryId
      // query param on the URL if present (the user just opened
      // the entry). For multi-entry cases, we fall back to a
      // page reload.
      //
      // The author direction was "soft warning with one-click
      // override" for the GPS-fail case, so the badge is always
      // visible after a successful clock-in. A future polish can
      // pass scheduleEntryId in the payload to enable per-entry
      // updates.
      if (mode === 'in') {
        // We don't know the schedule_entry_id from the payload,
        // so reload the page (the office is on the dispatch page
        // already; a reload pulls the fresh clock-in state from
        // the GET handler). Cheap — 1 round-trip.
        window.location.reload();
      } else if (mode === 'out') {
        // Same — reload so the badge hides + the timesheet
        // reflects the clock-out.
        window.location.reload();
      }
    } catch (_) { /* silent fail */ }
  }

  // v2 M2+ H5.2.1 (2026-08-17) — flipEntryCardStatus helper.
  // Updates the .entry-card[data-entity-id=<jobId>]'s
  //   - data-entity-status attribute
  //   - status-* class on the card (removes all other status-*
  //     classes, adds the new one)
  //   - .entry-pill's text + inline style (label + bg + fg from
  //     the page's window.__scheduleStatusPill global)
  //   - .live-pulse class (the H5.3 keyframe, already in
  //     lib/page.ts) with a reflow trick to restart the
  //     animation
  // If the card isn't in the current DOM (e.g. the user is
  // looking at a different week), the helper is a no-op.
  // Per DB-HARDEN.md §5.17 (H5.2.1 spec).
  function flipEntryCardStatus(jobId, newStatus) {
    try {
      var card = document.querySelector(
        '[data-entity-card="scheduleEntry"][data-entity-id="' + jobId + '"]'
      );
      if (!card) return;
      var pill = card.querySelector('.entry-pill');
      var palette = window.__scheduleStatusPill || {};
      var newPill = palette[newStatus];
      // Update the card's status class. Remove all existing
      // status-* classes, then add the new one. The status
      // values are 'scheduled' | 'in_progress' | 'completed'
      // | 'skipped' | 'cancelled' — the in_progress value
      // has an underscore, not a hyphen.
      ['scheduled', 'in_progress', 'completed', 'skipped', 'cancelled'].forEach(function (cls) {
        card.classList.remove('status-' + cls);
      });
      card.classList.add('status-' + newStatus);
      // Update the data-entity-status attribute so the popup
      // (when it opens) reads the right value.
      card.setAttribute('data-entity-status', newStatus);
      // Update the pill's text + inline style. The pill's
      // initial render uses inline styles, so we use the
      // same pattern for the live update (overrides any
      // future CSS-class-based pill color rule).
      if (pill && newPill) {
        pill.textContent = newPill.label;
        pill.style.background = newPill.bg;
        pill.style.color = newPill.fg;
      }
      // Add the .live-pulse class. Force a reflow so the
      // animation restarts even if the class was already on
      // the card. The H5.3 + H5.4 + H5.5 + H5.6 page-level
      // scripts use the same reflow trick (the H5.3 §5.12
      // spec comment explains why).
      card.classList.remove('live-pulse');
      void card.offsetWidth;
      card.classList.add('live-pulse');
    } catch (_) { /* noop */ }
  }

  // bfcache safety — the H1c bfcache lesson. When the page is
  // hidden (pagehide fires on bfcache store, tab close, nav
  // away), close the EventSource so the runtime can GC the
  // connection. EventSource auto-reconnects on show, but the
  // explicit close is cleaner + reduces D1/DO churn.
  window.addEventListener('pagehide', function () {
    try { es.close(); } catch (_) { /* noop */ }
  });
})();
</script>
`.trim();
}

// -----------------------------------------------------------------------------
// v2 M2+ H5.3 (2026-08-17) — Bid pipeline realtime script
// -----------------------------------------------------------------------------
//
// Per DB-HARDEN.md §5.12 (H5.3 spec): the bid pipeline page
// (`/app/prospects/pipeline`) subscribes to `bid_created` +
// `bid_status_changed` events. On each event, a `tidyToast`
// announces the change; if the bid card is currently in the
// DOM (same `data-entity-id`), a brief `.live-pulse`
// animation highlights the card.
//
// The v1 scope is: toast + status pill. Cross-operator live
// row insertion (adding a new card to the "drafts" column on
// `bid_created`) + cross-column card moves (on
// `bid_status_changed`) are deferred to H5.3.1 — they require
// the same DOM-diffing infra as the dispatch board's row
// updates (the §5.10 §5.7 polish pattern). The toast + pulse
// covers the operational use case (an operator in another tab
// sees the change happened, can refresh to see the latest).
//
// Usage:
//   const body = `
//     ...
//     <span class="realtime-status" data-state="connecting">○ Connecting…</span>
//     ...
//     ${bidsRealtimeScript()}
//   `;

/**
 * Render the inline `<script>` for the bid pipeline's realtime
 * subscription. The script:
 *   1. Connects to `/api/realtime/stream` via EventSource.
 *   2. On `bid_created` event, shows a toast "New bid: {bidName}"
 *      + fetches the full bid via `GET /api/bids/:id` + inserts
 *      a new card into the Drafts column via the page's
 *      `window.__pipelineUpdate.insertNewCard` (H5.3.1).
 *   3. On `bid_status_changed` event, shows a toast
 *      "{bidName}: {oldStatus} → {newStatus}" + moves the
 *      matching card to the new status column via
 *      `window.__pipelineUpdate.moveCardToColumn` (H5.3.1) +
 *      pulses the card.
 *   4. Updates the FIRST `.realtime-status` element's `data-state`
 *      attribute as the EventSource state changes.
 *   5. Closes the EventSource on `pagehide` (bfcache safety).
 */
export function bidsRealtimeScript(): string {
  return `
<script>
(function () {
  // v2 M2+ H5.3 (2026-08-17) — bid pipeline realtime subscription.
  // v2 M2+ H5.7.1 (2026-08-17) — set the
  //   window.__realtimePageHandled flag so the topbar pill
  //   toast fan-out (H5.7.1) skips events on this page.
  // v2 M2+ H5.3.1 (2026-08-17) — adds live row insert
  // (bid_created) + cross-column move (bid_status_changed) via
  // the page's window.__pipelineUpdate helpers.
  // Per DB-HARDEN.md §5.12 + §5.18: subscribe to bid_created +
  // bid_status_changed, show a toast for each, pulse the
  // matching card if present, update the .realtime-status pill.
  window.__realtimePageHandled = true;
  var pill = document.querySelector('.realtime-status');
  function setState(s) {
    if (!pill) return;
    pill.setAttribute('data-state', s);
    if (s === 'open') pill.textContent = '\\u25CF Live';
    else if (s === 'connecting') pill.textContent = '\\u25CB Connecting…';
    else pill.textContent = '\\u25CB Reconnecting…';
  }
  setState('connecting');

  // The EventSource auto-reconnects on transient disconnect.
  // Per §5.5 + the §5 Q5.3 trade-off, we don't persist missed
  // events — a page reload shows the current state via the
  // regular REST endpoints.
  var es = new EventSource('/api/realtime/stream');

  es.addEventListener('open', function () { setState('open'); });
  es.addEventListener('error', function () { setState('closed'); });

  es.addEventListener('message', function (e) {
    var data = e.data;
    if (typeof data !== 'string') return;
    var ev;
    try { ev = JSON.parse(data); } catch (_) { return; }
    if (!ev || typeof ev !== 'object') return;

    // Only handle the H5.3 events (bid create + status change).
    // Other event types (crew_*, prospect_*, contract_*) are for
    // H5.2 / H5.4-N pages; the bid pipeline ignores them.
    if (ev.type === 'bid_created' && ev.payload && ev.payload.bidName) {
      if (typeof window.tidyToast === 'function') {
        window.tidyToast('New bid: ' + ev.payload.bidName, 'success');
      }
      // v2 M2+ H5.3.1 (2026-08-17) — live row insert. The
      // SSE event payload only has { bidId, bidName }, not
      // the full bid data. The JS fetches the full bid via
      // GET /api/bids/:id, then calls the page's
      // window.__pipelineUpdate.insertNewCard(bid) to render
      // + insert into the Drafts column. The fetch is
      // conditional on the user being on the pipeline page
      // (this IIFE only loads there). Per DB-HARDEN.md §5.18.
      //
      // De-dupe check: if a card with the same
      // data-entity-id is already in the DOM (e.g. the user
      // just refreshed, or the SSE delivered a stale
      // event), skip the insert to prevent duplicates.
      if (ev.payload.bidId && !document.querySelector(
        '[data-entity-card="bid"][data-entity-id="' + ev.payload.bidId + '"]'
      )) {
        fetchBidAndInsert(ev.payload.bidId);
      }
    } else if (
      ev.type === 'bid_status_changed' &&
      ev.payload &&
      ev.payload.bidName &&
      ev.payload.oldStatus &&
      ev.payload.newStatus
    ) {
      if (typeof window.tidyToast === 'function') {
        window.tidyToast(
          ev.payload.bidName + ': ' + ev.payload.oldStatus + ' \\u2192 ' + ev.payload.newStatus,
          'info'
        );
      }
      // If the matching card is in the DOM, pulse it briefly.
      // The pipeline renders one card per visible bid; the
      // data-entity-id matches the bidId. The pulse is a
      // 1.6s scale+opacity animation (the same .live-pulse
      // class as the §5.7 polish items).
      //
      // v2 M2+ H5.3.1 (2026-08-17) — cross-column move.
      // After the pulse, call the page's
      // window.__pipelineUpdate.moveCardToColumn(card, newStatus)
      // to physically move the card from its current column
      // to the new status column. The function handles the
      // bar-color update, the column dots + empty-state
      // bookkeeping, and the "lost" special case (fade
      // out + detach). If the card isn't in the DOM, the
      // move is a no-op; the toast is the affordance. Per
      // DB-HARDEN.md §5.18.
      if (ev.payload.bidId) {
        var card = document.querySelector(
          '[data-entity-card="bid"][data-entity-id="' + ev.payload.bidId + '"]'
        );
        if (card && card.classList) {
          card.classList.remove('live-pulse');
          // Force a reflow so the animation restarts even if
          // the class was already on the card.
          void card.offsetWidth;
          card.classList.add('live-pulse');
        }
        if (card && window.__pipelineUpdate && window.__pipelineUpdate.moveCardToColumn) {
          try { window.__pipelineUpdate.moveCardToColumn(card, ev.payload.newStatus); } catch (_) { /* noop */ }
        }
      }
    }
  });

  // v2 M2+ H5.3.1 (2026-08-17) — fetchBidAndInsert helper.
  // Called on bid_created events. Fetches the full bid
  // via GET /api/bids/:id + calls the page's
  // window.__pipelineUpdate.insertNewCard(bid) to render +
  // insert into the Drafts column.
  //
  // The fetch is best-effort: 404 / network errors are
  // logged to console.warn + the insert is skipped. The
  // v1 toast (fired by the caller) is the immediate user
  // signal; the user reloads to see the new card.
  //
  // The insert is a no-op if window.__pipelineUpdate is
  // not present (e.g. the user is on a different page that
  // doesn't load the popup IIFE — shouldn't happen since
  // this IIFE is only loaded on the pipeline page, but
  // the guard is cheap).
  function fetchBidAndInsert(bidId) {
    if (!bidId) return;
    if (!window.__pipelineUpdate || !window.__pipelineUpdate.insertNewCard) return;
    fetch('/api/bids/' + encodeURIComponent(bidId), {
      headers: { 'accept': 'application/json' },
      credentials: 'include',
    })
      .then(function (res) {
        if (!res.ok) {
          console.warn('[H5.3.1] GET /api/bids/' + bidId + ' returned ' + res.status);
          return null;
        }
        return res.json();
      })
      .then(function (data) {
        if (!data || !data.bid) return;
        try { window.__pipelineUpdate.insertNewCard(data.bid); } catch (_) { /* noop */ }
      })
      .catch(function (err) {
        console.warn('[H5.3.1] fetch bid ' + bidId + ' failed:', err && err.message);
      });
  }

  // bfcache safety — the H1c bfcache lesson. Close the
  // EventSource on pagehide so the runtime can GC the connection.
  window.addEventListener('pagehide', function () {
    try { es.close(); } catch (_) { /* noop */ }
  });
})();
</script>
`.trim();
}

// -----------------------------------------------------------------------------
// v2 M2+ H5.4 (2026-08-17) — Prospect list realtime script
// -----------------------------------------------------------------------------
//
// Per DB-HARDEN.md §5.13 (H5.4 spec): the prospect list page
// (`/app/prospects/list`) subscribes to `prospect_created` +
// `prospect_updated` events. On each event, a `tidyToast`
// announces the change; if the matching row is currently in
// the DOM (same `data-entity-id`), a brief `.live-pulse`
// animation highlights the row.
//
// The v1 scope is: toast + status pill + row pulse. Cross-
// operator live row insertion (adding a new row on
// `prospect_created`) + cross-row updates (on
// `prospect_updated`) are deferred to H5.4.1 — same DOM-diffing
// infra as the bid pipeline's row updates.
//
// Usage:
//   const body = `
//     ...
//     <span class="realtime-status" data-state="connecting">○ Connecting…</span>
//     ...
//     ${prospectsRealtimeScript()}
//   `;

/**
 * Render the inline `<script>` for the prospect list's realtime
 * subscription. The script:
 *   1. Connects to `/api/realtime/stream` via EventSource.
 *   2. On `prospect_created` event, shows a toast
 *      "New prospect: {prospectName}" + fetches the full prospect
 *      via `GET /api/prospects/:id` + inserts a new card at the
 *      right position (gated on `window.__prospectsListContext`).
 *   3. On `prospect_updated` event, shows a toast
 *      "Prospect updated: {prospectName}" + fetches the full
 *      prospect + updates the matching row's all visible attrs
 *      (name + status pill + contact line + updated timestamp).
 *   4. On `bid_created` + `bid_status_changed` events (for bids
 *      that have a `prospectId`), fetches the full bid via
 *      `GET /api/bids/:id` + updates the matching prospect
 *      card's `data-prospect-latest-bid-*` attrs (the popup's
 *      "Last bid" callout).
 *   5. Updates the FIRST `.realtime-status` element's `data-state`
 *      attribute as the EventSource state changes.
 *   6. Closes the EventSource on `pagehide` (bfcache safety).
 *
 * v2 M2+ H5.4.1 (2026-08-17) — expanded from the v1 H5.4
 * scope (toast + pulse) to: row insert (gated on filter /
 * search / sort, with binary-search insert for non-newest-first
 * sorts) + full row update (fetch-on-demand, updates all
 * visible attrs) + "Last bid" callout update (subscribes to
 * bid_* events too). Per DB-HARDEN.md §5.19 (H5.4.1 spec).
 */
export function prospectsRealtimeScript(): string {
  return `
<script>
(function () {
  // v2 M2+ H5.4 (2026-08-17) — prospect list realtime subscription.
  // v2 M2+ H5.7.1 (2026-08-17) — set the
  //   window.__realtimePageHandled flag so the topbar pill
  //   toast fan-out (H5.7.1) skips events on this page.
  // v2 M2+ H5.4.1 (2026-08-17) — adds row insert (gated on
  // window.__prospectsListContext) + full row update (fetch
  // GET /api/prospects/:id) + "Last bid" callout update
  // (subscribe to bid_* events + fetch GET /api/bids/:id).
  // Per DB-HARDEN.md §5.13 + §5.19.
  window.__realtimePageHandled = true;
  var pill = document.querySelector('.realtime-status');
  function setState(s) {
    if (!pill) return;
    pill.setAttribute('data-state', s);
    if (s === 'open') pill.textContent = '\\u25CF Live';
    else if (s === 'connecting') pill.textContent = '\\u25CB Connecting…';
    else pill.textContent = '\\u25CB Reconnecting…';
  }
  setState('connecting');

  // v2 M2+ H5.4.1 (2026-08-17) — read the prospects list
  // context (filter / search / sort state) from the page.
  // The page inlines window.__prospectsListContext with
  // { hasStatusFilter, hasSearch, sort } BEFORE this IIFE.
  // We use it to decide whether to insert a new row
  // (gated on !hasStatusFilter && !hasSearch) + where to
  // insert (top vs sorted position via 'sort').
  var ctx = window.__prospectsListContext || { hasStatusFilter: false, hasSearch: false, sort: 'updated-desc' };

  // The EventSource auto-reconnects on transient disconnect.
  // Per §5.5 + the §5 Q5.3 trade-off, we don't persist missed
  // events — a page reload shows the current state via the
  // regular REST endpoints.
  var es = new EventSource('/api/realtime/stream');

  es.addEventListener('open', function () { setState('open'); });
  es.addEventListener('error', function () { setState('closed'); });

  // v2 M2+ H5.4.1 (2026-08-17) — escapeHtml helper for
  // buildRowHtml. The page-side script mirrors the server-side
  // render at app-prospects.ts:226-258 (the <li class=
  // "prospect-card"> template). All user-controlled values
  // must be HTML-escaped to prevent XSS via the SSE event
  // payload (the prospect name + contact fields are
  // user-controlled).
  function escapeHtml(s) {
    if (s == null) return '';
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // v2 M2+ H5.4.1 (2026-08-17) — formatContactLine helper.
  // Mirrors the server-side contactLine computation at
  // app-prospects.ts:217-219: email > phone > contactName > '—'.
  function formatContactLine(p) {
    if (p.contactEmail) return escapeHtml(p.contactEmail);
    if (p.contactPhone) return escapeHtml(p.contactPhone);
    if (p.contactName) return escapeHtml(p.contactName);
    return '\\u2014';
  }

  // v2 M2+ H5.4.1 (2026-08-17) — buildRowHtml helper. Mirrors
  // the server-side render at app-prospects.ts:226-258. The
  // popup's "Last bid" callout (data-prospect-latest-bid-*)
  // starts empty — the callout is populated by the bid event
  // handlers below (or by a full page reload).
  function buildRowHtml(p) {
    var initial = ((p.name || '?').trim().charAt(0) || '?').toUpperCase();
    var statusLabel = ((p.status || 'new').charAt(0).toUpperCase() + (p.status || 'new').slice(1));
    var contactLine = formatContactLine(p);
    // We don't have a "latestBid" object from the publish
    // payload (the row insert is from a prospect_created
    // event with payload { prospectId, prospectName }). The
    // "Last bid" attrs start empty — the popup's JS treats
    // empty as "hide the callout" (per the existing
    // server-side comment at app-prospects.ts:222-225).
    // The bid event handlers below populate these attrs
    // when a bid_created / bid_status_changed event lands
    // for a bid whose prospectId matches this card.
    return '<li class="prospect-card" data-entity-card="prospect" data-entity-id="' + escapeHtml(p.id) + '"'
      + ' data-entity-name="' + escapeHtml(p.name) + '"'
      + ' data-entity-contactName="' + escapeHtml(p.contactName || '') + '"'
      + ' data-entity-contactEmail="' + escapeHtml(p.contactEmail || '') + '"'
      + ' data-entity-contactPhone="' + escapeHtml(p.contactPhone || '') + '"'
      + ' data-entity-status="' + escapeHtml(p.status) + '"'
      + ' data-entity-source="' + escapeHtml(p.source) + '"'
      + ' data-entity-notes="' + escapeHtml(p.notes || '') + '"'
      + ' data-entity-updated="' + escapeHtml(p.updatedAt) + '"'
      + ' data-prospect-latest-bid-id=""'
      + ' data-prospect-latest-bid-status=""'
      + ' data-prospect-latest-bid-amount=""'
      + ' data-prospect-latest-bid-updated="">'
      + ' <span class="prospect-avatar" aria-hidden="true">' + escapeHtml(initial) + '</span>'
      + ' <div class="prospect-info">'
      + '   <div class="prospect-name">' + escapeHtml(p.name) + '</div>'
      + '   <div class="prospect-contact">' + contactLine + '</div>'
      + ' </div>'
      + ' <div style="position:relative;display:inline-block;" data-status-wrap>'
      + '   <button class="prospect-status-pill prospect-status-' + escapeHtml(p.status) + '" data-action="open-status-menu" data-entity-stop aria-haspopup="menu" aria-expanded="false">' + escapeHtml(statusLabel) + '</button>'
      + ' </div>'
      + ' <div class="prospect-actions" data-entity-stop>'
      + '   <button type="button" class="prospect-action" data-action="convert" aria-label="Convert ' + escapeHtml(p.name) + ' to customer">Convert</button>'
      + '   <button type="button" class="prospect-action prospect-action-danger" data-action="delete" aria-label="Delete ' + escapeHtml(p.name) + '">\\u00D7</button>'
      + ' </div>'
      + ' <button type="button" class="prospect-card-link" aria-label="View ' + escapeHtml(p.name) + '"></button>'
      + '</li>';
  }

  // v2 M2+ H5.4.1 (2026-08-17) — prependNewRow helper. Used
  // for the "newest first" sorts (updated-desc + created-desc).
  // The new card goes at the TOP of the list. Uses DOMParser
  // to parse the HTML string (a <template> element's content
  // is a DocumentFragment, not a single <li>).
  function prependNewRow(p) {
    try {
      var listEl = document.getElementById('prospect-list');
      if (!listEl) return;
      var html = buildRowHtml(p);
      var doc = new DOMParser().parseFromString(html, 'text/html');
      var newCard = doc.body.firstChild;
      if (!newCard) return;
      // Insert as the first child of the <ul>.
      listEl.insertBefore(newCard, listEl.firstChild);
      // Pulse the new card (reflow trick to restart the
      // animation if the class is already on the card).
      newCard.classList.remove('live-pulse');
      void newCard.offsetWidth;
      newCard.classList.add('live-pulse');
    } catch (_) { /* noop */ }
  }

  // v2 M2+ H5.4.1 (2026-08-17) — insertNewRowSorted helper.
  // Used for non-newest-first sorts (name-asc / name-desc /
  // updated-asc / status-asc). The new card is inserted at
  // the correct position via a binary-search-style compare.
  // Ties on sort key are handled by inserting AFTER the last
  // equal element (stable sort, like the server-side render).
  function insertNewRowSorted(p, sortKey) {
    try {
      var listEl = document.getElementById('prospect-list');
      if (!listEl) return;
      var newKey;
      // Compute the sort key for the new prospect.
      if (sortKey === 'name-asc' || sortKey === 'name-desc') {
        newKey = (p.name || '').toLowerCase();
      } else if (sortKey === 'updated-asc' || sortKey === 'updated-asc') {
        // ISO timestamps sort correctly lexicographically.
        newKey = String(p.updatedAt || '');
      } else if (sortKey === 'status-asc') {
        newKey = String(p.status || '');
      } else {
        // Unknown sort key — prepend (safe default).
        prependNewRow(p);
        return;
      }
      var isDesc = sortKey === 'name-desc';
      var html = buildRowHtml(p);
      var doc = new DOMParser().parseFromString(html, 'text/html');
      var newCard = doc.body.firstChild;
      if (!newCard) return;
      // Find the insertion point. Iterate the existing
      // children + compare each card's sort key. For ties,
      // skip past (insert after the last equal element).
      var beforeCard = null;
      var children = listEl.querySelectorAll('li.prospect-card');
      for (var i = 0; i < children.length; i++) {
        var child = children[i];
        var childKey;
        if (sortKey === 'name-asc' || sortKey === 'name-desc') {
          childKey = (child.getAttribute('data-entity-name') || '').toLowerCase();
        } else if (sortKey === 'updated-asc') {
          childKey = child.getAttribute('data-entity-updated') || '';
        } else if (sortKey === 'status-asc') {
          childKey = child.getAttribute('data-entity-status') || '';
        } else {
          break;
        }
        // Compare new vs child. For 'asc', insert before
        // the first child where newKey < childKey. For
        // 'desc', insert before the first child where
        // newKey > childKey. Ties (newKey === childKey)
        // skip past (insert after the last equal).
        var cmp;
        if (isDesc) {
          cmp = newKey > childKey ? -1 : (newKey < childKey ? 1 : 0);
        } else {
          cmp = newKey < childKey ? -1 : (newKey > childKey ? 1 : 0);
        }
        if (cmp < 0) {
          beforeCard = child;
          break;
        }
        // cmp === 0 (tie): skip past — keep looking.
        // cmp > 0: keep looking.
      }
      if (beforeCard) {
        listEl.insertBefore(newCard, beforeCard);
      } else {
        listEl.appendChild(newCard);
      }
      // Pulse the new card.
      newCard.classList.remove('live-pulse');
      void newCard.offsetWidth;
      newCard.classList.add('live-pulse');
    } catch (_) { /* noop */ }
  }

  // v2 M2+ H5.4.1 (2026-08-17) — updateExistingRow helper.
  // Updates the matching card's all visible attrs (name,
  // status pill text + class, contact line, updated
  // timestamp, source, notes) from the full prospect data.
  // If the card isn't in the current DOM, the helper is a
  // no-op (the toast is the affordance).
  function updateExistingRow(prospectId, p) {
    try {
      var card = document.querySelector(
        '[data-entity-card="prospect"][data-entity-id="' + prospectId + '"]'
      );
      if (!card) return;
      // Update the data-entity-* attrs.
      card.setAttribute('data-entity-name', p.name || '');
      card.setAttribute('data-entity-contactName', p.contactName || '');
      card.setAttribute('data-entity-contactEmail', p.contactEmail || '');
      card.setAttribute('data-entity-contactPhone', p.contactPhone || '');
      card.setAttribute('data-entity-status', p.status || '');
      card.setAttribute('data-entity-source', p.source || '');
      card.setAttribute('data-entity-notes', p.notes || '');
      card.setAttribute('data-entity-updated', p.updatedAt || '');
      // Update the visible text.
      var nameEl = card.querySelector('.prospect-name');
      if (nameEl) nameEl.textContent = p.name || '';
      var contactEl = card.querySelector('.prospect-contact');
      if (contactEl) contactEl.textContent = (function () {
        if (p.contactEmail) return p.contactEmail;
        if (p.contactPhone) return p.contactPhone;
        if (p.contactName) return p.contactName;
        return '\\u2014';
      })();
      // Update the status pill text + class.
      var pillEl = card.querySelector('.prospect-status-pill');
      if (pillEl) {
        var newStatus = p.status || 'new';
        // Remove all existing prospect-status-* classes.
        var statusClasses = ['new', 'contacted', 'quoted', 'won', 'lost'];
        for (var i = 0; i < statusClasses.length; i++) {
          pillEl.classList.remove('prospect-status-' + statusClasses[i]);
        }
        pillEl.classList.add('prospect-status-' + newStatus);
        pillEl.textContent = newStatus.charAt(0).toUpperCase() + newStatus.slice(1);
        pillEl.setAttribute('aria-label', 'Change status of ' + (p.name || ''));
      }
      // Pulse the card.
      card.classList.remove('live-pulse');
      void card.offsetWidth;
      card.classList.add('live-pulse');
    } catch (_) { /* noop */ }
  }

  // v2 M2+ H5.4.1 (2026-08-17) — updateLatestBidForProspect
  // helper. Updates the matching prospect card's
  // data-prospect-latest-bid-* attrs from a bid object.
  // If no matching card is in the DOM, the helper is a
  // no-op.
  function updateLatestBidForProspect(prospectId, bid) {
    try {
      if (!prospectId || !bid) return;
      var card = document.querySelector(
        '[data-entity-card="prospect"][data-entity-id="' + prospectId + '"]'
      );
      if (!card) return;
      card.setAttribute('data-prospect-latest-bid-id', bid.id || '');
      card.setAttribute('data-prospect-latest-bid-status', bid.status || '');
      card.setAttribute('data-prospect-latest-bid-amount', bid.totalCents != null ? String(bid.totalCents) : '');
      card.setAttribute('data-prospect-latest-bid-updated', bid.updatedAt || '');
      // Pulse the card so the user sees the "Last bid"
      // callout update visually.
      card.classList.remove('live-pulse');
      void card.offsetWidth;
      card.classList.add('live-pulse');
    } catch (_) { /* noop */ }
  }

  // v2 M2+ H5.4.1 (2026-08-17) — fetchProspectAndUpdate
  // helper. Fetches GET /api/prospects/:id + calls
  // updateExistingRow with the full prospect. Best-effort:
  // if the fetch fails, the helper is a no-op (the publish
  // payload's name is the fallback; the toast is the
  // immediate user feedback).
  function fetchProspectAndUpdate(prospectId, fallbackName) {
    if (!prospectId) return;
    fetch('/api/prospects/' + encodeURIComponent(prospectId), {
      headers: { 'accept': 'application/json' },
      credentials: 'include',
    })
      .then(function (res) {
        if (!res.ok) {
          console.warn('[H5.4.1] GET /api/prospects/' + prospectId + ' returned ' + res.status);
          return null;
        }
        return res.json();
      })
      .then(function (data) {
        if (!data || !data.prospect) return;
        // Normalize the prospect: the GET endpoint returns
        // updatedAt as an ISO string; the JS expects a
        // string (we pass it through to data-entity-updated
        // which is what the popup reads).
        try { updateExistingRow(prospectId, data.prospect); } catch (_) { /* noop */ }
      })
      .catch(function (err) {
        console.warn('[H5.4.1] fetch prospect ' + prospectId + ' failed:', err && err.message);
      });
  }

  // v2 M2+ H5.4.1 (2026-08-17) — fetchBidAndUpdateLatest
  // helper. Fetches GET /api/bids/:id + extracts the
  // prospectId + status + totalCents + updatedAt + calls
  // updateLatestBidForProspect. Best-effort: if the fetch
  // fails or the bid has no prospectId, the helper is a
  // no-op.
  function fetchBidAndUpdateLatest(bidId) {
    if (!bidId) return;
    fetch('/api/bids/' + encodeURIComponent(bidId), {
      headers: { 'accept': 'application/json' },
      credentials: 'include',
    })
      .then(function (res) {
        if (!res.ok) {
          console.warn('[H5.4.1] GET /api/bids/' + bidId + ' returned ' + res.status);
          return null;
        }
        return res.json();
      })
      .then(function (data) {
        if (!data || !data.bid) return;
        var bid = data.bid;
        // Only update if the bid has a prospectId.
        if (!bid.prospectId) return;
        try { updateLatestBidForProspect(bid.prospectId, bid); } catch (_) { /* noop */ }
      })
      .catch(function (err) {
        console.warn('[H5.4.1] fetch bid ' + bidId + ' failed:', err && err.message);
      });
  }

  es.addEventListener('message', function (e) {
    var data = e.data;
    if (typeof data !== 'string') return;
    var ev;
    try { ev = JSON.parse(data); } catch (_) { return; }
    if (!ev || typeof ev !== 'object') return;

    // Only handle the H5.4 + H5.4.1 events (prospect create
    // + update + bid create + bid status change). Other
    // event types (crew_*, contract_*) are for H5.2 / H5.5
    // pages; the prospect list ignores them.
    if (ev.type === 'prospect_created' && ev.payload && ev.payload.prospectName && ev.payload.prospectId) {
      if (typeof window.tidyToast === 'function') {
        window.tidyToast('New prospect: ' + ev.payload.prospectName, 'success');
      }
      // v2 M2+ H5.4.1 (2026-08-17) — row insert. Gated on
      // !hasStatusFilter && !hasSearch (the new card
      // doesn't belong in a filtered view). The sort
      // chooses the insertion path: top for newest-first
      // sorts, sorted position for the rest.
      if (ctx.hasStatusFilter || ctx.hasSearch) return;
      // De-dupe check: if a card with the same ID is
      // already in the DOM, skip the insert.
      if (document.querySelector(
        '[data-entity-card="prospect"][data-entity-id="' + ev.payload.prospectId + '"]'
      )) return;
      // Fetch the full prospect + insert.
      fetch('/api/prospects/' + encodeURIComponent(ev.payload.prospectId), {
        headers: { 'accept': 'application/json' },
        credentials: 'include',
      })
        .then(function (res) {
          if (!res.ok) {
            console.warn('[H5.4.1] GET /api/prospects/' + ev.payload.prospectId + ' returned ' + res.status);
            return null;
          }
          return res.json();
        })
        .then(function (data) {
          if (!data || !data.prospect) return;
          var p = data.prospect;
          // Normalize: convert updatedAt Date to ISO string
          // if needed (the GET endpoint returns ISO strings,
          // but the row insert's buildRowHtml uses the raw
          // value as a data-attr).
          if (p.updatedAt && p.updatedAt instanceof Date) {
            p.updatedAt = p.updatedAt.toISOString();
          } else if (p.updatedAt && typeof p.updatedAt === 'number') {
            p.updatedAt = new Date(p.updatedAt).toISOString();
          }
          if (ctx.sort === 'updated-desc' || ctx.sort === 'created-desc') {
            prependNewRow(p);
          } else {
            insertNewRowSorted(p, ctx.sort);
          }
        })
        .catch(function (err) {
          console.warn('[H5.4.1] fetch prospect ' + ev.payload.prospectId + ' failed:', err && err.message);
        });
    } else if (ev.type === 'prospect_updated' && ev.payload && ev.payload.prospectName && ev.payload.prospectId) {
      if (typeof window.tidyToast === 'function') {
        window.tidyToast('Prospect updated: ' + ev.payload.prospectName, 'info');
      }
      // v2 M2+ H5.4.1 (2026-08-17) — full row update. Fetch
      // the full prospect + update the matching card's all
      // visible attrs (name + status pill + contact line +
      // updated timestamp + source + notes).
      fetchProspectAndUpdate(ev.payload.prospectId, ev.payload.prospectName);
    } else if (ev.type === 'bid_created' && ev.payload && ev.payload.bidId) {
      // v2 M2+ H5.4.1 (2026-08-17) — "Last bid" callout
      // update. Fetch the full bid + update the matching
      // prospect card's data-prospect-latest-bid-* attrs.
      // The bid_created event is shared with the bid
      // pipeline (H5.3); the prospect list subscribes
      // here as well (the H5.1 SSE endpoint broadcasts
      // to all subscribers in the same org).
      fetchBidAndUpdateLatest(ev.payload.bidId);
    } else if (ev.type === 'bid_status_changed' && ev.payload && ev.payload.bidId) {
      // v2 M2+ H5.4.1 (2026-08-17) — "Last bid" callout
      // update on bid status change. The bid's status +
      // amount + updatedAt may have changed.
      fetchBidAndUpdateLatest(ev.payload.bidId);
    }
  });

  // bfcache safety — the H1c bfcache lesson. Close the
  // EventSource on pagehide so the runtime can GC the connection.
  window.addEventListener('pagehide', function () {
    try { es.close(); } catch (_) { /* noop */ }
  });
})();
</script>
`.trim();
}

// -----------------------------------------------------------------------------
// v2 M2+ H5.4.1 (2026-08-17) — Prospects Overview realtime script
// -----------------------------------------------------------------------------
//
// Per DB-HARDEN.md §5.19 (H5.4.1 spec — Prospect list live row
// insert + row update + "Last bid" callout + overview
// dashboard): the prospects overview page (`/app/prospects`,
// `appProspectsOverview`) subscribes to `bid_created` +
// `bid_status_changed` events. On each event, the script
// updates the funnel counts + the active-bids list + the
// recent-activity list in real time — no page reload, no
// manual refetch.
//
// The overview shows BIDS (not prospects), so the helper
// reuses the H5.3.1 fetch-on-demand pattern (fetch the full
// bid via GET /api/bids/:id + update the matching DOM
// element). The helper is from-scratch (the overview
// doesn't have a popup IIFE to expose).
//
// Usage:
//   const body = `
//     ...
//     <span class="realtime-status" data-state="connecting">○ Connecting…</span>
//     ...
//     <script>window.__prospectsOverviewContext = ${JSON.stringify({
//       funnelCounts: { draft, sent, viewed, won, lost },
//       activeBidIds,
//       recentBidIds,
//     })};</script>
//     ${prospectsOverviewRealtimeScript()}
//   `;

/**
 * Render the inline `<script>` for the prospects overview's
 * realtime subscription. The script:
 *   1. Connects to `/api/realtime/stream` via EventSource.
 *   2. On `bid_created` event, fetches the full bid via
 *      `GET /api/bids/:id` + updates the matching element in
 *      the active-bids list (or the recent-activity list) +
 *      increments the matching funnel count.
 *   3. On `bid_status_changed` event, decrements the old
 *      status's funnel count + increments the new status's +
 *      updates the matching element in the active-bids list
 *      (or the recent-activity list).
 *   4. Updates the FIRST `.realtime-status` element's
 *      `data-state` attribute as the EventSource state
 *      changes.
 *   5. Closes the EventSource on `pagehide` (bfcache
 *      safety).
 */
export function prospectsOverviewRealtimeScript(): string {
  return `
<script>
(function () {
  // v2 M2+ H5.4.1 (2026-08-17) — prospects overview realtime
  // subscription. Per DB-HARDEN.md §5.19 (H5.4.1 spec):
  // subscribe to bid_created + bid_status_changed, update
  // the funnel counts + the active-bids + recent-activity
  // lists, update the .realtime-status pill.
  var pill = document.querySelector('.realtime-status');
  function setState(s) {
    if (!pill) return;
    pill.setAttribute('data-state', s);
    if (s === 'open') pill.textContent = '\\u25CF Live';
    else if (s === 'connecting') pill.textContent = '\\u25CB Connecting…';
    else pill.textContent = '\\u25CB Reconnecting…';
  }
  setState('connecting');

  // Read the overview context (initial funnel counts +
  // active/recent bid IDs). The page inlines this BEFORE
  // the IIFE.
  var ctx = window.__prospectsOverviewContext || { funnelCounts: { draft: 0, sent: 0, viewed: 0, won: 0, lost: 0 }, activeBidIds: [], recentBidIds: [] };

  var es = new EventSource('/api/realtime/stream');

  es.addEventListener('open', function () { setState('open'); });
  es.addEventListener('error', function () { setState('closed'); });

  // Helper: update the funnel count for a given status.
  // The funnel is rendered as 5 segments + 5 legend
  // counts. Each status has a .funnel-legend-item with a
  // .funnel-legend-label (the status text) and a
  // .funnel-legend-count (the count). We find the
  // matching item by label text.
  function updateFunnelCount(status, delta) {
    try {
      var items = document.querySelectorAll('.funnel-legend-item');
      for (var i = 0; i < items.length; i++) {
        var item = items[i];
        var label = item.querySelector('.funnel-legend-label');
        if (label && label.textContent && label.textContent.trim() === status) {
          var countEl = item.querySelector('.funnel-legend-count');
          if (countEl) {
            var current = parseInt(countEl.textContent || '0', 10) || 0;
            countEl.textContent = String(Math.max(0, current + delta));
          }
          return;
        }
      }
    } catch (_) { /* noop */ }
  }

  // Helper: find an overview-row element by bid ID. The
  // overview's bid rows are <a class="overview-row"
  // href="/app/prospects/bids?bid=<id>"> elements. We
  // extract the bid ID from the href.
  function findOverviewRow(bidId) {
    if (!bidId) return null;
    var rows = document.querySelectorAll('a.overview-row[href*="bid="]');
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var href = row.getAttribute('href') || '';
      // Match ?bid=<id> or &bid=<id> in the href.
      var m = href.match(/[?&]bid=([^&]+)/);
      if (m && decodeURIComponent(m[1]) === bidId) {
        return row;
      }
    }
    return null;
  }

  // Helper: update an overview row's status pill + meta text.
  // The row has: .overview-row-title (bid title),
  // .overview-row-meta (prospect + total), .status-pill
  // (status). We update the status pill class + text.
  function updateOverviewRow(row, bid) {
    try {
      if (!row || !bid) return;
      var pillEl = row.querySelector('.status-pill');
      if (pillEl) {
        // Remove all status-* classes, add the new one.
        var statusClasses = ['draft', 'sent', 'viewed', 'won', 'lost'];
        for (var i = 0; i < statusClasses.length; i++) {
          pillEl.classList.remove('status-' + statusClasses[i]);
        }
        pillEl.classList.add('status-' + bid.status);
        pillEl.textContent = bid.status;
      }
    } catch (_) { /* noop */ }
  }

  // Fetch the full bid + update the overview.
  function fetchBidAndUpdate(bidId, oldStatus) {
    if (!bidId) return;
    fetch('/api/bids/' + encodeURIComponent(bidId), {
      headers: { 'accept': 'application/json' },
      credentials: 'include',
    })
      .then(function (res) {
        if (!res.ok) {
          console.warn('[H5.4.1 overview] GET /api/bids/' + bidId + ' returned ' + res.status);
          return null;
        }
        return res.json();
      })
      .then(function (data) {
        if (!data || !data.bid) return;
        var bid = data.bid;
        // Update the funnel count.
        if (oldStatus && ctx.funnelCounts[oldStatus] != null) {
          updateFunnelCount(oldStatus, -1);
        }
        if (bid.status && ctx.funnelCounts[bid.status] != null) {
          updateFunnelCount(bid.status, 1);
        }
        // Update the matching overview row (if it's in the
        // active-bids or recent-activity list).
        var row = findOverviewRow(bid.id);
        if (row) {
          updateOverviewRow(row, bid);
          row.classList.remove('live-pulse');
          void row.offsetWidth;
          row.classList.add('live-pulse');
        }
      })
      .catch(function (err) {
        console.warn('[H5.4.1 overview] fetch bid ' + bidId + ' failed:', err && err.message);
      });
  }

  es.addEventListener('message', function (e) {
    var data = e.data;
    if (typeof data !== 'string') return;
    var ev;
    try { ev = JSON.parse(data); } catch (_) { return; }
    if (!ev || typeof ev !== 'object') return;

    // Only handle the bid events. Other event types
    // (crew_*, prospect_*, contract_*) are for other
    // pages; the prospects overview ignores them.
    if (ev.type === 'bid_created' && ev.payload && ev.payload.bidId) {
      // The bid's status defaults to 'draft' on create.
      // Increment the 'draft' funnel count + update the
      // matching overview row (if it's in the
      // active-bids or recent-activity list).
      fetchBidAndUpdate(ev.payload.bidId, null);
    } else if (ev.type === 'bid_status_changed' && ev.payload && ev.payload.bidId && ev.payload.oldStatus && ev.payload.newStatus) {
      // Decrement the old status's count + increment the
      // new status's count + update the matching
      // overview row.
      fetchBidAndUpdate(ev.payload.bidId, ev.payload.oldStatus);
    }
  });

  // bfcache safety — the H1c bfcache lesson.
  window.addEventListener('pagehide', function () {
    try { es.close(); } catch (_) { /* noop */ }
  });
})();
</script>
`.trim();
}

// -----------------------------------------------------------------------------
// v2 M2+ H5.5 (2026-08-17) — Customer list realtime script
// -----------------------------------------------------------------------------
//
// Per DB-HARDEN.md §5.14 (H5.5 spec): the customer list page
// (`/app/customers/list`) subscribes to `contract_created` +
// `contract_renewed` events. On each event, a `tidyToast`
// announces the change; if the matching customer row is
// currently in the DOM (same `data-entity-id`), a brief
// `.live-pulse` animation highlights the row.
//
// The v1 scope is: toast + status pill + row pulse. The
// customer popup (opened via `?customer=:id`) doesn't auto-
// update in v1 (a contract is a sub-record on the customer
// popup, not a top-level entity); the toast is the affordance.
//
// Usage:
//   const body = `
//     ...
//     <span class="realtime-status" data-state="connecting">○ Connecting…</span>
//     ...
//     ${customersRealtimeScript()}
//   `;

/**
 * Render the inline `<script>` for the customer list's realtime
 * subscription. The script:
 *   1. Connects to `/api/realtime/stream` via EventSource.
 *   2. On `contract_created` event, shows a toast
 *      "New contract for {customerName}" + fetches the full
 *      contract via `GET /api/contracts/:id` + calls the
 *      customer popup's `window.__customerPopup.prependContractItem(contract)`
 *      (gated on the matching customer popup being open +
 *      the matching contract not already in the DOM).
 *   3. On `contract_renewed` event, shows a toast
 *      "Renewal proposed: {customerName}" + fetches the full
 *      contract + calls the customer popup's
 *      `window.__customerPopup.updateContractItem(contractId, contract)`
 *      (gated on the matching contract row being in the DOM).
 *   4. Updates the FIRST `.realtime-status` element's `data-state`
 *      attribute as the EventSource state changes.
 *   5. Closes the EventSource on `pagehide` (bfcache safety).
 *
 * v2 M2+ H5.5.1 (2026-08-17) — expanded from the v1 H5.5
 * scope (toast + customer row pulse) to: live contract row
 * insert (gated on customer popup being open for the
 * matching customer) + live contract row update (gated on the
 * matching contract being in the current "Active contracts"
 * list) + contract count badge update. Per DB-HARDEN.md
 * §5.14 + §5.20.
 */
export function customersRealtimeScript(): string {
  return `
<script>
(function () {
  // v2 M2+ H5.5 (2026-08-17) — customer list realtime subscription.
  // v2 M2+ H5.7.1 (2026-08-17) — set the
  //   window.__realtimePageHandled flag so the topbar pill
  //   toast fan-out (H5.7.1) skips events on this page.
  // v2 M2+ H5.5.1 (2026-08-17) — adds live contract row insert
  // (contract_created) + live contract row update + count badge
  // update (contract_renewed) via the customer popup's
  // window.__customerPopup helpers.
  // Per DB-HARDEN.md §5.14 + §5.20.
  window.__realtimePageHandled = true;
  var pill = document.querySelector('.realtime-status');
  function setState(s) {
    if (!pill) return;
    pill.setAttribute('data-state', s);
    if (s === 'open') pill.textContent = '\\u25CF Live';
    else if (s === 'connecting') pill.textContent = '\\u25CB Connecting…';
    else pill.textContent = '\\u25CB Reconnecting…';
  }
  setState('connecting');

  // v2 M2+ H5.5.1 (2026-08-17) — fetch wrapper for
  // contract_created. Fetches GET /api/contracts/<id> + calls
  // the customer popup's window.__customerPopup.prependContractItem.
  // Best-effort: 404 / network errors are logged + the
  // insert is skipped. The v1 toast (fired by the caller) is
  // the immediate user signal.
  function fetchContractAndPrepend(contractId, customerId) {
    if (!contractId) return;
    if (!customerId) return;
    // Gate: the customer popup must be open + match the
    // customerId. The popup is open when the
    // [data-entity-popup="customer"] element exists with
    // aria-hidden="false".
    var popup = document.querySelector('[data-entity-popup="customer"][aria-hidden="false"]');
    if (!popup) return;
    if (popup.getAttribute('data-entity-id') !== customerId) return;
    // De-dupe check: if a contract with the same ID is
    // already in the DOM, skip the insert.
    if (document.querySelector(
      '[data-action="open-customer-contract"][data-contract-id="' + contractId + '"]'
    )) return;
    // The customer popup helpers must be exposed.
    if (!window.__customerPopup || !window.__customerPopup.prependContractItem) return;
    fetch('/api/contracts/' + encodeURIComponent(contractId), {
      headers: { 'accept': 'application/json' },
      credentials: 'include',
    })
      .then(function (res) {
        if (!res.ok) {
          console.warn('[H5.5.1] GET /api/contracts/' + contractId + ' returned ' + res.status);
          return null;
        }
        return res.json();
      })
      .then(function (data) {
        if (!data || !data.contract) return;
        try { window.__customerPopup.prependContractItem(data.contract); } catch (_) { /* noop */ }
      })
      .catch(function (err) {
        console.warn('[H5.5.1] fetch contract ' + contractId + ' failed:', err && err.message);
      });
  }

  // v2 M2+ H5.5.1 (2026-08-17) — fetch wrapper for
  // contract_renewed. Fetches GET /api/contracts/<id> + calls
  // the customer popup's window.__customerPopup.updateContractItem.
  // Best-effort.
  function fetchContractAndUpdate(contractId, customerId) {
    if (!contractId) return;
    var popup = document.querySelector('[data-entity-popup="customer"][aria-hidden="false"]');
    if (!popup) return;
    if (customerId && popup.getAttribute('data-entity-id') !== customerId) return;
    if (!window.__customerPopup || !window.__customerPopup.updateContractItem) return;
    fetch('/api/contracts/' + encodeURIComponent(contractId), {
      headers: { 'accept': 'application/json' },
      credentials: 'include',
    })
      .then(function (res) {
        if (!res.ok) {
          console.warn('[H5.5.1] GET /api/contracts/' + contractId + ' returned ' + res.status);
          return null;
        }
        return res.json();
      })
      .then(function (data) {
        if (!data || !data.contract) return;
        try { window.__customerPopup.updateContractItem(contractId, data.contract); } catch (_) { /* noop */ }
      })
      .catch(function (err) {
        console.warn('[H5.5.1] fetch contract ' + contractId + ' failed:', err && err.message);
      });
  }

  // The EventSource auto-reconnects on transient disconnect.
  // Per §5.5 + the §5 Q5.3 trade-off, we don't persist missed
  // events — a page reload shows the current state via the
  // regular REST endpoints.
  var es = new EventSource('/api/realtime/stream');

  es.addEventListener('open', function () { setState('open'); });
  es.addEventListener('error', function () { setState('closed'); });

  es.addEventListener('message', function (e) {
    var data = e.data;
    if (typeof data !== 'string') return;
    var ev;
    try { ev = JSON.parse(data); } catch (_) { return; }
    if (!ev || typeof ev !== 'object') return;

    // Only handle the H5.5 events (contract create + renewal).
    // Other event types (crew_*, bid_*, prospect_*) are for
    // H5.2 / H5.3 / H5.4 pages; the customer list ignores them.
    if (ev.type === 'contract_created' && ev.payload && ev.payload.customerName) {
      if (typeof window.tidyToast === 'function') {
        window.tidyToast('New contract for ' + ev.payload.customerName, 'success');
      }
      // v2 M2+ H5.5.1 (2026-08-17) — live contract row insert.
      // Gated on the matching customer popup being open.
      if (ev.payload.contractId && ev.payload.customerId) {
        fetchContractAndPrepend(ev.payload.contractId, ev.payload.customerId);
      }
    } else if (ev.type === 'contract_renewed' && ev.payload && ev.payload.customerName) {
      if (typeof window.tidyToast === 'function') {
        window.tidyToast('Renewal proposed: ' + ev.payload.customerName, 'info');
      }
      // If the matching customer row is in the DOM, pulse it
      // briefly. The list renders one card per visible customer;
      // the data-entity-id matches the customerId. The pulse is
      // the same .live-pulse class as the bid pipeline (the
      // §5.3 implementation; reusable for H5.6).
      if (ev.payload.customerId) {
        var row = document.querySelector(
          '[data-entity-card="customer"][data-entity-id="' + ev.payload.customerId + '"]'
        );
        if (row && row.classList) {
          row.classList.remove('live-pulse');
          // Force a reflow so the animation restarts even if
          // the class was already on the row.
          void row.offsetWidth;
          row.classList.add('live-pulse');
        }
      }
      // v2 M2+ H5.5.1 (2026-08-17) — live contract row update.
      // Gated on the matching contract row being in the
      // current "Active contracts" list (the list is capped
      // at 3, so renewals for contracts beyond the top 3 are
      // no-ops — the toast is the affordance).
      if (ev.payload.contractId) {
        fetchContractAndUpdate(ev.payload.contractId, ev.payload.customerId);
      }
    }
  });

  // bfcache safety — the H1c bfcache lesson. Close the
  // EventSource on pagehide so the runtime can GC the connection.
  window.addEventListener('pagehide', function () {
    try { es.close(); } catch (_) { /* noop */ }
  });
})();
</script>
`.trim();
}

// -----------------------------------------------------------------------------
// v2 M2+ H5.6 (2026-08-17) — Crews page realtime script
// -----------------------------------------------------------------------------
//
// Per DB-HARDEN.md §5.15 (H5.6 spec): the crews page
// (`/app/team/crews`) subscribes to `crew_member_added` +
// `crew_member_removed` events. On each event, a `tidyToast`
// announces the change; if the matching crew card is
// currently in the DOM (same `data-entity-id`), a brief
// `.live-pulse` animation highlights the card.
//
// The v1 scope is: toast + status pill + row pulse. Cross-
// operator live row insert (adding a new crew card on
// `crew_member_added`) + cross-row updates (on
// `crew_member_removed`) are deferred to H5.6.1 — same
// DOM-diffing infra as the bid pipeline's row updates.
//
// Usage:
//   const body = `
//     ...
//     <span class="realtime-status" data-state="connecting">○ Connecting…</span>
//     ...
//     ${crewsRealtimeScript()}
//   `;

/**
 * Render the inline `<script>` for the crews page's realtime
 * subscription. The script:
 *   1. Connects to `/api/realtime/stream` via EventSource.
 *   2. On `crew_member_added` event, shows a toast
 *      "{userName} added to {crewName}".
 *   3. On `crew_member_removed` event, shows a toast
 *      "{userName} removed from {crewName}". If a crew card
 *      with the same `data-entity-id` is in the current DOM, it
 *      gets a brief `.live-pulse` animation.
 *   4. Updates the FIRST `.realtime-status` element's `data-state`
 *      attribute as the EventSource state changes.
 *   5. Closes the EventSource on `pagehide` (bfcache safety).
 */
export function crewsRealtimeScript(): string {
  return `
<script>
(function () {
  // v2 M2+ H5.6 (2026-08-17) — crews page realtime subscription.
  // v2 M2+ H5.7.1 (2026-08-17) — set the
  //   window.__realtimePageHandled flag so the topbar pill
  //   toast fan-out (H5.7.1) skips events on this page.
  // v2 M2+ H5.6.1 (2026-08-17) — adds live member row insert
  // (crew_member_added) + live member row remove +
  // member count update (crew_member_removed) via the crew
  // detail popup's window.__crewPopup helpers. Also fixes
  // the H5.6 selector bug (the v1 pulseCard used a
  // selector that didn't match the actual [data-crew-card]
  // attribute — the pulse was a no-op).
  // Per DB-HARDEN.md §5.15 + §5.21.
  window.__realtimePageHandled = true;
  var pill = document.querySelector('.realtime-status');
  function setState(s) {
    if (!pill) return;
    pill.setAttribute('data-state', s);
    if (s === 'open') pill.textContent = '\\u25CF Live';
    else if (s === 'connecting') pill.textContent = '\\u25CB Connecting…';
    else pill.textContent = '\\u25CB Reconnecting…';
  }
  setState('connecting');

  // The EventSource auto-reconnects on transient disconnect.
  // Per §5.5 + the §5 Q5.3 trade-off, we don't persist missed
  // events — a page reload shows the current state via the
  // regular REST endpoints.
  var es = new EventSource('/api/realtime/stream');

  es.addEventListener('open', function () { setState('open'); });
  es.addEventListener('error', function () { setState('closed'); });

  es.addEventListener('message', function (e) {
    var data = e.data;
    if (typeof data !== 'string') return;
    var ev;
    try { ev = JSON.parse(data); } catch (_) { return; }
    if (!ev || typeof ev !== 'object') return;

    // Only handle the H5.6 events (crew member add + remove).
    // Other event types (crew_clock_*, bid_*, prospect_*,
    // contract_*) are for H5.2 / H5.3 / H5.4 / H5.5 pages;
    // the crews page ignores them.
    if (
      ev.type === 'crew_member_added' &&
      ev.payload &&
      ev.payload.userName &&
      ev.payload.crewName
    ) {
      if (typeof window.tidyToast === 'function') {
        window.tidyToast(
          ev.payload.userName + ' added to ' + ev.payload.crewName,
          'success'
        );
      }
      // v2 M2+ H5.6.1 (2026-08-17) — pulse the matching crew
      // card on the main page. The selector was BROKEN in
      // H5.6 v1 (used a selector that didn't match the
      // actual [data-crew-card] attribute) — H5.6.1 fixes
      // it to [data-crew-card][data-crew-id="<crewId>"].
      if (ev.payload.crewId) {
        pulseCard('[data-crew-card][data-crew-id="' + ev.payload.crewId + '"]');
      }
      // v2 M2+ H5.6.1 (2026-08-17) — live member row insert
      // + count update. The H5.6.1 helper is a no-op if the
      // crew detail popup isn't open for the matching crew.
      if (
        ev.payload.crewId &&
        ev.payload.userId &&
        window.__crewPopup &&
        window.__crewPopup.appendMemberRow
      ) {
        try {
          window.__crewPopup.appendMemberRow({
            id: ev.payload.userId,
            name: ev.payload.userName,
            crewId: ev.payload.crewId,
          });
        } catch (_) { /* noop */ }
      }
    } else if (
      ev.type === 'crew_member_removed' &&
      ev.payload &&
      ev.payload.userName &&
      ev.payload.crewName
    ) {
      if (typeof window.tidyToast === 'function') {
        window.tidyToast(
          ev.payload.userName + ' removed from ' + ev.payload.crewName,
          'info'
        );
      }
      if (ev.payload.crewId) {
        pulseCard('[data-crew-card][data-crew-id="' + ev.payload.crewId + '"]');
      }
      // v2 M2+ H5.6.1 (2026-08-17) — live member row remove
      // + count update. The helper is a no-op if the crew
      // detail popup isn't open for the matching crew.
      if (
        ev.payload.crewId &&
        ev.payload.userId &&
        window.__crewPopup &&
        window.__crewPopup.removeMemberRow
      ) {
        try {
          window.__crewPopup.removeMemberRow(ev.payload.crewId, ev.payload.userId);
        } catch (_) { /* noop */ }
      }
    }
  });

  // The .live-pulse class is the same animation as H5.3 +
  // H5.4 + H5.5 (defined in lib/page.ts). The pattern:
  // remove the class, force a reflow, re-add the class so
  // the animation restarts even if the class was already on
  // the card.
  function pulseCard(selector) {
    var card = document.querySelector(selector);
    if (card && card.classList) {
      card.classList.remove('live-pulse');
      void card.offsetWidth;
      card.classList.add('live-pulse');
    }
  }

  // bfcache safety — the H1c bfcache lesson. Close the
  // EventSource on pagehide so the runtime can GC the connection.
  window.addEventListener('pagehide', function () {
    try { es.close(); } catch (_) { /* noop */ }
  });
})();
</script>
`.trim();
}

// Re-export the event types so the page-side scripts
// don't have to import from `lib/realtime` separately.
// (This keeps the import surface for page-side code to
// a single file: `lib/realtime-client`.)
export type { RealtimeEvent, RealtimeEventType, EventPayloadMap };
