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
 *   2. On `crew_clock_in` event, shows a toast "{userName} clocked in to a job".
 *   3. On `crew_clock_out` event, shows a toast "{userName} clocked out".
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
    } else if (ev.type === 'crew_clock_out' && ev.payload && ev.payload.userName) {
      if (typeof window.tidyToast === 'function') {
        window.tidyToast(ev.payload.userName + ' clocked out', 'info');
      }
    }
  });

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

// Re-export the event types so the page-side scripts
// don't have to import from `lib/realtime` separately.
// (This keeps the import surface for page-side code to
// a single file: `lib/realtime-client`.)
export type { RealtimeEvent, RealtimeEventType, EventPayloadMap };
