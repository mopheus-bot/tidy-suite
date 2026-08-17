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
  // Per DB-HARDEN.md §5.11: subscribe to crew_clock_in +
  // crew_clock_out, show a toast for each, update the
  // .realtime-status pill state.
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
    }
  });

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
  // v2 M2+ H5.3.1 (2026-08-17) — adds live row insert
  // (bid_created) + cross-column move (bid_status_changed) via
  // the page's window.__pipelineUpdate helpers.
  // Per DB-HARDEN.md §5.12 + §5.18: subscribe to bid_created +
  // bid_status_changed, show a toast for each, pulse the
  // matching card if present, update the .realtime-status pill.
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
 *   2. On `prospect_created` event, shows a toast "New prospect: {prospectName}".
 *   3. On `prospect_updated` event, shows a toast
 *      "Prospect updated: {prospectName}". If a row with the
 *      same `data-entity-id` is in the current DOM, it gets a
 *      brief `.live-pulse` animation.
 *   4. Updates the FIRST `.realtime-status` element's `data-state`
 *      attribute as the EventSource state changes.
 *   5. Closes the EventSource on `pagehide` (bfcache safety).
 */
export function prospectsRealtimeScript(): string {
  return `
<script>
(function () {
  // v2 M2+ H5.4 (2026-08-17) — prospect list realtime subscription.
  // Per DB-HARDEN.md §5.13: subscribe to prospect_created +
  // prospect_updated, show a toast for each, pulse the
  // matching row if present, update the .realtime-status pill.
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

    // Only handle the H5.4 events (prospect create + update).
    // Other event types (crew_*, bid_*, contract_*) are for
    // H5.2 / H5.3 / H5.5 pages; the prospect list ignores them.
    if (ev.type === 'prospect_created' && ev.payload && ev.payload.prospectName) {
      if (typeof window.tidyToast === 'function') {
        window.tidyToast('New prospect: ' + ev.payload.prospectName, 'success');
      }
    } else if (ev.type === 'prospect_updated' && ev.payload && ev.payload.prospectName) {
      if (typeof window.tidyToast === 'function') {
        window.tidyToast('Prospect updated: ' + ev.payload.prospectName, 'info');
      }
      // If the matching row is in the DOM, pulse it briefly.
      // The list renders one row per visible prospect; the
      // data-entity-id matches the prospectId. The pulse is
      // the same .live-pulse class as the bid pipeline (the
      // §5.3 implementation; reusable for H5.5-N).
      if (ev.payload.prospectId) {
        var row = document.querySelector(
          '[data-entity-card="prospect"][data-entity-id="' + ev.payload.prospectId + '"]'
        );
        if (row && row.classList) {
          row.classList.remove('live-pulse');
          // Force a reflow so the animation restarts even if
          // the class was already on the row.
          void row.offsetWidth;
          row.classList.add('live-pulse');
        }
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
 *      "New contract for {customerName}".
 *   3. On `contract_renewed` event, shows a toast
 *      "Renewal proposed: {customerName}". If a customer row
 *      with the same `data-entity-id` is in the current DOM, it
 *      gets a brief `.live-pulse` animation.
 *   4. Updates the FIRST `.realtime-status` element's `data-state`
 *      attribute as the EventSource state changes.
 *   5. Closes the EventSource on `pagehide` (bfcache safety).
 */
export function customersRealtimeScript(): string {
  return `
<script>
(function () {
  // v2 M2+ H5.5 (2026-08-17) — customer list realtime subscription.
  // Per DB-HARDEN.md §5.14: subscribe to contract_created +
  // contract_renewed, show a toast for each, pulse the
  // matching customer row if present, update the
  // .realtime-status pill.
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

    // Only handle the H5.5 events (contract create + renewal).
    // Other event types (crew_*, bid_*, prospect_*) are for
    // H5.2 / H5.3 / H5.4 pages; the customer list ignores them.
    if (ev.type === 'contract_created' && ev.payload && ev.payload.customerName) {
      if (typeof window.tidyToast === 'function') {
        window.tidyToast('New contract for ' + ev.payload.customerName, 'success');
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
  // Per DB-HARDEN.md §5.15: subscribe to crew_member_added +
  // crew_member_removed, show a toast for each, pulse the
  // matching crew card if present, update the
  // .realtime-status pill.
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
      // Pulse the matching crew card if present.
      if (ev.payload.crewId) {
        pulseCard('[data-entity-card="crew"][data-entity-id="' + ev.payload.crewId + '"]');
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
        pulseCard('[data-entity-card="crew"][data-entity-id="' + ev.payload.crewId + '"]');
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
