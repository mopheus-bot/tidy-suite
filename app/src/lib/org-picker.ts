/**
 * Org picker — the modal dialog that switches the active org.
 *
 * Per the dashboard refresh scope (2026-08-12), the org switcher
 * moves out of the hamburger's inline list and into a dedicated
 * modal. The hamburger has a single "Switch organization" menu
 * item; clicking it opens the dialog. The shell mounts the SIMPLE
 * version (name + role + active check). The org-settings page
 * mounts the RICH version (name + role + bid/customer/prospect
 * counts + active check).
 *
 * Visual standard: matches the bid-workspace picker dialog
 * (`app-bid-workspace.ts:381-411`). Native `<dialog>` + `showModal()`,
 * search-friendly cream card, click-outside to close, Escape to close.
 *
 * The two versions share the same DOM shape (list of `.org-picker-row`
 * items) and the same click-to-switch action — the only difference
 * is the row content. Simple rows have name + role + check; rich
 * rows have name + role + 3 count sub-stats + check. The script
 * doesn't care which mode it's in.
 *
 * The dialog ID is namespaced so the shell's simple picker and the
 * settings page's rich picker can coexist on the same page (when
 * the user is on /app/org-settings, the shell still renders the
 * simple picker; the settings page adds its own rich picker on top
 * with a different ID).
 */
import type { OrgSummary } from './page';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** A single row in the picker. The `*Count` fields are populated
 *  only in 'rich' mode; in 'simple' mode they're undefined. */
export type OrgPickerRow = OrgSummary & {
  bidCount?: number;
  customerCount?: number;
  prospectCount?: number;
};

export type OrgPickerMode = 'simple' | 'rich';

export type OrgPickerOpts = {
  /** The rows to render. The active org is auto-detected (the one
   *  with `isActive: true`) and gets the active style. */
  orgs: OrgPickerRow[];
  /** Row content. 'simple' = name + role + check. 'rich' = name +
   *  role + bid/customer/prospect counts + check. */
  mode: OrgPickerMode;
  /** Unique DOM id. Defaults to `orgPickerDialog` for the shell's
   *  simple picker; the settings page uses `orgPickerDialogRich`. */
  id?: string;
};

// ---------------------------------------------------------------------------
// Local escape (same pattern as the other lib files; the page.ts
// `escape` is not imported here to avoid a circular import).
// ---------------------------------------------------------------------------

function escape(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => {
    const m: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    return m[c] || c;
  });
}

// ---------------------------------------------------------------------------
// Row template
// ---------------------------------------------------------------------------

function renderOrgPickerRow(org: OrgPickerRow, mode: OrgPickerMode): string {
  const initial = (org.name || '?').trim().charAt(0).toUpperCase();
  const activeClass = org.isActive ? ' active' : '';
  // Sub-stats render only in 'rich' mode. Pluralized helpers keep
  // the row tidy when an org has 0 or 1 of something.
  const stats = mode === 'rich'
    ? `<div class="org-picker-stats">
        <span><strong>${org.bidCount ?? 0}</strong> ${(org.bidCount ?? 0) === 1 ? 'bid' : 'bids'}</span>
        <span><strong>${org.customerCount ?? 0}</strong> ${(org.customerCount ?? 0) === 1 ? 'customer' : 'customers'}</span>
        <span><strong>${org.prospectCount ?? 0}</strong> ${(org.prospectCount ?? 0) === 1 ? 'prospect' : 'prospects'}</span>
      </div>`
    : '';
  return `<li class="org-picker-row${activeClass}" data-org-id="${escape(org.id)}" role="button" tabindex="0" aria-label="Switch to ${escape(org.name)}">
    <span class="org-picker-avatar" aria-hidden="true">${escape(initial)}</span>
    <div class="org-picker-body">
      <div class="org-picker-name">${escape(org.name)}${org.isActive ? ' <span class="org-picker-active-pill">active</span>' : ''}</div>
      <div class="org-picker-role">${escape(org.role)}</div>
      ${stats}
    </div>
    <svg class="org-picker-check" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M3 8l3 3 7-7"/>
    </svg>
  </li>`;
}

// ---------------------------------------------------------------------------
// Dialog HTML
// ---------------------------------------------------------------------------

/**
 * Render the picker dialog. The caller embeds the result anywhere
 * in the body — the dialog is positioned via `showModal()` so it
 * floats above the page content regardless of where the HTML lives
 * in the DOM.
 *
 * Returns the dialog + the script to wire it up. Call both via
 * `${renderOrgPickerDialog({...})} ${orgPickerScript({...})}` in
 * the page's body.
 */
export function renderOrgPickerDialog(opts: OrgPickerOpts): string {
  const id = opts.id ?? 'orgPickerDialog';
  const rowsHtml = opts.orgs.length === 0
    ? `<li class="org-picker-empty">No organizations.</li>`
    : opts.orgs.map((o) => renderOrgPickerRow(o, opts.mode)).join('');
  // The same CSS works for both modes; the rich mode just unlocks
  // the .org-picker-stats sub-row. See page.ts for the rules.
  return `<dialog class="org-picker-dialog" id="${escape(id)}" data-org-picker-mode="${escape(opts.mode)}" aria-label="Switch organization">
    <form method="dialog" class="org-picker-form">
      <div class="org-picker-head">
        <h3>Switch organization</h3>
        <p class="org-picker-hint">Pick the org you want to work in. The dashboard refreshes when you switch.</p>
      </div>
      <ul class="org-picker-list" role="list">
        ${rowsHtml}
      </ul>
      <div class="org-picker-foot">
        <button type="button" class="btn btn-sm btn-ghost" data-action="close-org-picker" data-org-picker="${escape(id)}">Cancel</button>
      </div>
    </form>
  </dialog>`;
}

// ---------------------------------------------------------------------------
// Dialog script
// ---------------------------------------------------------------------------

/**
 * Returns the JS that wires up the picker dialog: click-to-open
 * on `[data-action="open-org-picker"][data-org-picker-target="<id>"]`,
 * click-to-close on the Cancel button + backdrop, click-to-switch
 * on a row, Escape to close, focus management, and the POST to
 * `/api/orgs/switch` followed by a page reload.
 *
 * The script is namespaced by `id` so two pickers (simple + rich)
 * can coexist on the same page without colliding.
 */
export function orgPickerScript(opts: OrgPickerOpts): string {
  const id = opts.id ?? 'orgPickerDialog';
  return `<script>
(function () {
  var dialogId = ${JSON.stringify(id)};
  var dialog = document.getElementById(dialogId);
  if (!dialog) return;
  var lastFocus = null;
  // Click-outside-to-close. The dialog's <form> fills the inner
  // area; the dialog's own padding ring is the click target. We
  // listen on the dialog and check that the click landed on the
  // dialog itself, not a descendant.
  dialog.addEventListener('click', function (ev) {
    if (ev.target === dialog) {
      ev.preventDefault();
      closeDialog();
    }
  });
  // Cancel button
  dialog.querySelectorAll('[data-action="close-org-picker"]').forEach(function (btn) {
    btn.addEventListener('click', function (ev) {
      ev.preventDefault();
      closeDialog();
    });
  });
  // Escape closes + returns focus
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape' && dialog.open) {
      ev.preventDefault();
      closeDialog();
    }
  });
  // Row click -> switch. The row is a <li role="button">; we
  // intercept the click (and Enter/Space on keydown) and POST.
  dialog.querySelectorAll('.org-picker-row').forEach(function (row) {
    row.addEventListener('click', function () { switchOrg(row); });
    row.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        switchOrg(row);
      }
    });
  });
  // External open trigger(s) — anything with [data-action="open-org-picker"]
  // and a [data-org-picker-target] matching our id opens us. The
  // page can also call window.openOrgPicker_<id>() directly.
  document.querySelectorAll('[data-action="open-org-picker"]').forEach(function (trig) {
    if (trig.getAttribute('data-org-picker-target') !== dialogId) return;
    trig.addEventListener('click', function (ev) {
      ev.preventDefault();
      openDialog();
    });
  });
  function openDialog() {
    if (typeof dialog.showModal === 'function') {
      lastFocus = document.activeElement;
      dialog.showModal();
    } else {
      // Old browser fallback — render as a fixed overlay.
      dialog.setAttribute('open', '');
    }
  }
  function closeDialog() {
    if (typeof dialog.close === 'function' && dialog.open) {
      dialog.close();
    } else {
      dialog.removeAttribute('open');
    }
    if (lastFocus && typeof lastFocus.focus === 'function') {
      try { lastFocus.focus(); } catch (_) { /* element may be gone */ }
    }
  }
  async function switchOrg(row) {
    var orgId = row.getAttribute('data-org-id');
    if (!orgId) return;
    // Clicking the active org is a no-op (just close the dialog).
    if (row.classList.contains('active')) {
      closeDialog();
      return;
    }
    // Disable all rows to prevent double-clicks while the POST
    // is in flight.
    dialog.querySelectorAll('.org-picker-row').forEach(function (r) {
      r.setAttribute('aria-disabled', 'true');
      r.style.pointerEvents = 'none';
      r.style.opacity = '0.6';
    });
    try {
      var res = await fetch('/api/orgs/switch', {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ orgId: orgId })
      });
      if (res.ok) {
        // Cache-bust the URL so the bfcache doesn't restore the
        // previous org's state. Matches the bfcache recipe in
        // DESIGN.md §3.5.
        var url = new URL(window.location.href);
        url.searchParams.set('b', String(Date.now()));
        window.location.href = url.toString();
      } else {
        var d = await res.json().catch(function () { return {}; });
        if (typeof window.tidyToast === 'function') {
          window.tidyToast(d.message || d.error || 'Switch failed', 'error');
        }
        // Re-enable rows so the user can retry.
        dialog.querySelectorAll('.org-picker-row').forEach(function (r) {
          r.removeAttribute('aria-disabled');
          r.style.pointerEvents = '';
          r.style.opacity = '';
        });
      }
    } catch (err) {
      if (typeof window.tidyToast === 'function') {
        window.tidyToast('Network error', 'error');
      }
      dialog.querySelectorAll('.org-picker-row').forEach(function (r) {
        r.removeAttribute('aria-disabled');
        r.style.pointerEvents = '';
        r.style.opacity = '';
      });
    }
  }
  // Expose open/close for programmatic callers.
  window['openOrgPicker_' + dialogId] = openDialog;
  window['closeOrgPicker_' + dialogId] = closeDialog;
})();
</script>`;
}

// ---------------------------------------------------------------------------
// CSS — returns the raw stylesheet for the picker (NOT wrapped in
// a <style> tag). The caller is responsible for putting the output
// inside a <style> block. The dashboard scope (2026-08-12) puts it
// into PAGE_CSS in page.ts so every /app/* page gets it for free.
// ---------------------------------------------------------------------------

export function orgPickerCss(): string {
  return `
.org-picker-dialog {
  width: min(560px, 100vw - 32px);
  max-width: 560px;
  max-height: min(640px, 100vh - 64px);
  max-height: min(640px, 100dvh - 64px);
  border: 0;
  border-radius: 18px;
  padding: 0;
  background: var(--paper);
  color: var(--ink);
  box-shadow:
    0 0 60px 12px rgba(167, 139, 250, 0.22),
    0 24px 64px rgba(0, 0, 0, 0.5),
    0 4px 12px rgba(0, 0, 0, 0.3);
}
.org-picker-dialog::backdrop {
  background: rgba(0, 0, 0, 0.55);
  backdrop-filter: blur(4px);
  -webkit-backdrop-filter: blur(4px);
  animation: org-picker-backdrop-in 200ms ease;
}
@keyframes org-picker-backdrop-in {
  from { opacity: 0; }
  to   { opacity: 1; }
}
.org-picker-form {
  display: flex; flex-direction: column;
  max-height: inherit;
  padding: 28px 32px 20px;
}
.org-picker-head h3 {
  font-family: 'Fraunces', Georgia, serif;
  font-size: 22px; font-weight: 600;
  margin: 0 0 4px;
  color: var(--ink);
  letter-spacing: -0.01em;
}
.org-picker-hint {
  font-size: 13px; color: rgba(0, 0, 0, 0.62);
  margin: 0 0 16px;
}
.org-picker-list {
  list-style: none; padding: 0; margin: 0;
  display: flex; flex-direction: column; gap: 6px;
  overflow-y: auto;
  max-height: 420px;
}
.org-picker-row {
  display: grid;
  grid-template-columns: 40px 1fr auto;
  gap: 12px; align-items: center;
  padding: 10px 12px;
  border-radius: 10px;
  cursor: pointer;
  transition: background 150ms ease, transform 100ms ease;
  border: 1px solid transparent;
  background: rgba(0, 0, 0, 0.02);
}
.org-picker-row:hover {
  background: rgba(102, 51, 153, 0.08);
  border-color: color-mix(in srgb, var(--primary) 25%, transparent);
}
.org-picker-row.active {
  background: rgba(102, 51, 153, 0.10);
  border-color: color-mix(in srgb, var(--primary) 35%, transparent);
}
.org-picker-row:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 2px;
}
.org-picker-avatar {
  width: 40px; height: 40px;
  border-radius: 50%;
  background: var(--primary);
  color: var(--on-primary, #fff);
  display: inline-flex; align-items: center; justify-content: center;
  font-family: 'Fraunces', Georgia, serif;
  font-weight: 600; font-size: 18px;
  flex-shrink: 0;
}
.org-picker-body { min-width: 0; }
.org-picker-name {
  font-size: 15px; font-weight: 500;
  color: var(--ink);
  display: flex; align-items: center; gap: 8px;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.org-picker-active-pill {
  display: inline-block;
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 9px; letter-spacing: 0.12em; text-transform: uppercase;
  color: var(--primary);
  background: rgba(102, 51, 153, 0.14);
  padding: 2px 7px;
  border-radius: 999px;
  font-weight: 600;
}
.org-picker-role {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 10px; letter-spacing: 0.12em; text-transform: uppercase;
  color: rgba(0, 0, 0, 0.55);
  margin-top: 2px;
}
.org-picker-stats {
  display: flex; gap: 12px; flex-wrap: wrap;
  margin-top: 6px;
  font-size: 12px;
  color: rgba(0, 0, 0, 0.62);
}
.org-picker-stats strong {
  color: var(--ink);
  font-weight: 600;
}
.org-picker-check {
  width: 18px; height: 18px;
  color: var(--primary);
  flex-shrink: 0;
}
.org-picker-row:not(.active) .org-picker-check {
  visibility: hidden;
}
.org-picker-empty {
  text-align: center;
  padding: 24px;
  color: rgba(0, 0, 0, 0.55);
  font-size: 14px;
}
.org-picker-foot {
  margin-top: 16px;
  padding-top: 12px;
  border-top: 1px solid rgba(0, 0, 0, 0.08);
  display: flex; justify-content: flex-end;
}
@media (max-width: 600px) {
  .org-picker-form { padding: 20px 16px 14px; }
  .org-picker-list { max-height: 60vh; }
}
`;
}
