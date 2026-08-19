/**
 * v2 M2+ H9.3 (2026-08-18) — Notification bell icon client (browser-side).
 *
 * Per DB-HARDEN.md §12 (H9 plan) + UI-UX-ROADMAP.md §9.3:
 *   The bell icon is the topbar's persistent notification
 *   indicator. It shows the unread count + a dropdown with
 *   the 5 most recent unread + a "See all" link. The count
 *   updates live via the H5 Realtime `notification_created`
 *   event (per the H9.1 spec).
 *
 *   The component is split into 2 parts:
 *     1. `renderNotificationBell()` — the HTML for the bell
 *        button + the dropdown (called from renderTopbarV3).
 *     2. `notificationBellScript()` — the inline `<script>`
 *        IIFE that wires up the EventSource + the click
 *        handler + the badge update.
 *
 *   The pattern mirrors the H5.7 `renderTopbarPill` +
 *   `topbarPillScript` pattern. The H5.7 pill is a passive
 *   indicator (it just shows the connection state); the
 *   H9.3 bell is an active widget (it counts notifications
 *   + has a click handler that opens a dropdown).
 *
 *   The v1 dropdown shows the 5 most recent unread (no
 *   per-notification icon — the unread count is the most
 *   important info; clicking the bell + reading the
 *   notification center is the v1 UX). A future H9.x
 *   polish can show per-notification icons in the dropdown.
 *
 *   The live update is via the H5 Realtime publish helper.
 *   The H9.1 `recordNotification()` already publishes the
 *   event after the INSERT. The bell's IIFE subscribes to
 *   the event + increments the unread count + (optionally)
 *   prepends the new notification to the dropdown's "5
 *   most recent" list (v1: just increment the count; the
 *   dropdown reload happens on next page load).
 */
// v2 M2+ H9.3 (2026-08-18) — notification bell client (browser-side).
// Per DB-HARDEN.md §12 (H9 plan) + UI-UX-ROADMAP.md §9.3.

// ============================================================================
// The HTML: renderNotificationBell() — called from renderTopbarV3
// ============================================================================

/**
 * Render the bell button + the dropdown. The button is a
 * `<button>` (not an `<a>`) so the click handler can toggle
 * the dropdown without navigating. The dropdown is a sibling
 * `<div>` that's hidden by default + shown when the button
 * is clicked (the v1 IIFE handles the toggle).
 *
 * The bell icon (a Unicode bell character for v1) is in the
 * button's label. The unread count is rendered as a separate
 * `<span>` (the `.notification-bell-count` class) — hidden
 * when the count is 0. The "See all" link points to
 * `/app/notifications` (the H9.2 page).
 *
 * The dropdown body is empty in v1 — the v1 IIFE populates
 * the "5 most recent" list on dropdown open (a single
 * GET /api/notifications?unread=1&limit=5 call).
 */
export function renderNotificationBell(): string {
  return `
    <div class="notification-bell-wrap" data-bell-wrap>
      <button type="button" class="notification-bell-button" data-bell-button aria-label="Notifications" aria-haspopup="true" aria-expanded="false" title="Notifications">
        <span class="notification-bell-icon" aria-hidden="true">🔔</span>
        <span class="notification-bell-count" data-bell-count hidden>0</span>
      </button>
      <div class="notification-bell-dropdown" data-bell-dropdown role="dialog" aria-label="Notifications" hidden>
        <div class="notification-bell-dropdown-head">
          <span data-bell-dropdown-label>Notifications</span>
        </div>
        <div class="notification-bell-dropdown-body" data-bell-dropdown-body>
          <div class="notification-bell-dropdown-empty">No unread notifications</div>
        </div>
        <a class="notification-bell-dropdown-foot" href="/app/notifications" data-bell-view-all>View all notifications →</a>
      </div>
    </div>
  `.trim();
}

// ============================================================================
// The script: notificationBellScript() — the inline IIFE
// ============================================================================

/**
 * The inline `<script>` for the bell. The IIFE:
 *   1. Queries the bell elements (the button, the count, the
 *      dropdown body, the dropdown itself).
 *   2. If the bell isn't on the page, the IIFE is a no-op
 *      (early return — same pattern as the H5.7 topbar pill).
 *   3. Calls `GET /api/notifications/unread-count` for the
 *      initial count + renders the badge.
 *   4. Subscribes to the H5 Realtime `notification_created`
 *      event. On every event, increments the count + updates
 *      the badge.
 *   5. On click, toggles the dropdown. On dropdown open,
 *      fetches the 5 most recent unread + renders the list.
 *   6. Click outside the bell + Escape close the dropdown
 *      (the standard popover behavior).
 *   7. Closes the EventSource on `pagehide` (bfcache safety
 *      per the H1c bfcache lesson).
 *
 *   The v1 dropdown shows the title + body + relative time
 *   for each notification. Click on a notification → marks
 *   as read via the H9.2 PATCH endpoint + navigates to the
 *   notification's `action_url` (if any). A future H9.x
 *   polish can add a "Mark as read" inline button (the v1
 *   UX is "click to navigate + auto-mark-as-read" — matches
 *   the Q9.4 lock-in).
 *
 *   The IIFE is a self-contained closure (no globals leak).
 *   The `window.__notificationBell` is exposed for testability
 *   (a future H9.x polish can write a Playwright test that
 *   opens the dropdown + asserts the list renders).
 */
// deno-lint-ignore no-explicit-any
export function notificationBellScript(): string {
  return `
    <script>
    (function() {
      var wrap = document.querySelector('[data-bell-wrap]');
      if (!wrap) return;
      var button = wrap.querySelector('[data-bell-button]');
      var countEl = wrap.querySelector('[data-bell-count]');
      var dropdown = wrap.querySelector('[data-bell-dropdown]');
      var body = wrap.querySelector('[data-bell-dropdown-body]');
      if (!button || !countEl || !dropdown || !body) return;

      function setCount(n) {
        if (n > 0) {
          countEl.textContent = String(n);
          countEl.hidden = false;
        } else {
          countEl.hidden = true;
        }
      }

      // 1. Initial count (page load).
      fetch('/api/notifications/unread-count', { credentials: 'same-origin' })
        .then(function(r) { return r.json(); })
        .then(function(d) { if (typeof d.count === 'number') setCount(d.count); })
        .catch(function() { /* ignore — the badge stays hidden */ });

      // 2. Live update via the H5 Realtime stream. We use
      //    the same EventSource pattern as the H5.7 topbar
      //    pill, but filter for the "notification_created"
      //    events that target the current user.
      function isOurUser(payload) {
        // The DO broadcasts to all org members; the client
        // filters by userId (the H9.1 payload includes it).
        // The current user id is the page's <body> data attribute
        // (renderShell writes it from the session).
        var me = document.body.getAttribute('data-user-id');
        return !me || !payload || !payload.userId || payload.userId === me;
      }
      try {
        var source = new EventSource('/api/realtime/stream');
        source.addEventListener('message', function(e) {
          try {
            var event = JSON.parse(e.data);
            if (event && event.type === 'notification_created' && isOurUser(event.payload)) {
              var current = parseInt(countEl.textContent || '0', 10) || 0;
              setCount(current + 1);
            }
          } catch (err) { /* ignore malformed events */ }
        });
        window.addEventListener('pagehide', function() { source.close(); });
      } catch (err) { /* EventSource unavailable — the badge stays at the initial value */ }

      // 3. Dropdown toggle. Click outside + Escape close.
      function close() {
        dropdown.hidden = true;
        button.setAttribute('aria-expanded', 'false');
      }
      function open() {
        // Fetch the 5 most recent unread + render the list.
        body.innerHTML = '<div class="notification-bell-dropdown-empty">Loading…</div>';
        fetch('/api/notifications?unread=1&limit=5', { credentials: 'same-origin' })
          .then(function(r) { return r.json(); })
          .then(function(d) {
            var items = d.items || [];
            if (items.length === 0) {
              body.innerHTML = '<div class="notification-bell-dropdown-empty">No unread notifications</div>';
              return;
            }
            body.innerHTML = items.map(function(it) {
              var link = it.actionUrl
                ? '<a class="notification-bell-dropdown-item" href="' + escapeHtml(it.actionUrl) + '" data-id="' + escapeHtml(it.id) + '">'
                : '<div class="notification-bell-dropdown-item" data-id="' + escapeHtml(it.id) + '">';
              return link +
                '<div class="notification-bell-dropdown-item-title">' + escapeHtml(it.title) + '</div>' +
                '<div class="notification-bell-dropdown-item-body">' + escapeHtml(it.body) + '</div>' +
                '<div class="notification-bell-dropdown-item-time">' + escapeHtml(new Date(it.createdAt).toISOString()) + '</div>' +
                (it.actionUrl ? '</a>' : '</div>');
            }).join('');
            // Mark-as-read on click. The PATCH /:id/read
            // endpoint is fire-and-forget (the navigation
            // happens before the response — we don't await).
            body.querySelectorAll('[data-id]').forEach(function(el) {
              el.addEventListener('click', function() {
                var id = el.getAttribute('data-id');
                fetch('/api/notifications/' + encodeURIComponent(id) + '/read', {
                  method: 'PATCH',
                  credentials: 'same-origin',
                }).catch(function() { /* ignore — the next page load will reflect the correct state */ });
                // Decrement the badge optimistically.
                var current = parseInt(countEl.textContent || '0', 10) || 0;
                setCount(Math.max(0, current - 1));
              });
            });
          })
          .catch(function() {
            body.innerHTML = '<div class="notification-bell-dropdown-empty">Failed to load</div>';
          });
        dropdown.hidden = false;
        button.setAttribute('aria-expanded', 'true');
      }
      function escapeHtml(s) {
        if (s == null) return '';
        return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
      }
      button.addEventListener('click', function(e) {
        e.stopPropagation();
        if (dropdown.hidden) open();
        else close();
      });
      document.addEventListener('click', function(e) {
        if (!wrap.contains(e.target)) close();
      });
      document.addEventListener('keydown', function(e) {
        if (e.key === 'Escape' && !dropdown.hidden) close();
      });

      // Expose the IIFE for testability.
      window.__notificationBell = { setCount: setCount, open: open, close: close };
    })();
    </script>
  `.trim();
}
