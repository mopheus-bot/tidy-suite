/**
 * contract-popup.ts — Shared helper for the contract detail popup
 * (v2 M1 PR4.3, 2026-08-15).
 *
 * Per V2-M1.md §5.5 ("Per-customer detail widget" + "Contract detail
 * popup"): the contract detail popup must be openable from BOTH the
 * contracts page AND the customer popup. PR4.2 inlined the popup on
 * the contracts page only. PR4.3 extracts the HTML shell + the open /
 * save / cancel / generate-renewal / close logic into this helper so
 * the customer popup can mount the same popup without duplicating
 * ~70 lines of HTML + ~150 lines of JS.
 *
 * Exports:
 *   - `renderContractPopup({ idPrefix })` — the HTML shell. The
 *     `idPrefix` lets the same page mount the popup twice (e.g. once
 *     on the contracts page + once on the customer popup) without ID
 *     collisions. Default is 'contract' which gives the historical
 *     IDs ('contractPopup', 'contractPopupTitle', etc.) for back-compat
 *     with the existing contracts page CSS + JS hooks.
 *   - `installContractPopupRenderer({ idPrefix })` — the IIFE that
 *     wires up the close button + the escape key + the open /
 *     save / cancel / generate-renewal logic. Pages call this once
 *     to enable the popup. The functions are exposed as window
 *     globals (`window.openContractPopup(id)`,
 *     `window.closeContractPopup()`) so other scripts can trigger
 *     them (e.g. the customer popup's contract row click).
 *
 * **Event protocol.** The installer dispatches custom events on
 * successful actions so pages can react without coupling to the
 * installer's internals:
 *   - `contract-popup:saved` detail: { contractId }
 *   - `contract-popup:cancelled` detail: { contractId }
 *   - `contract-popup:renewal-generated` detail: { bidId, contractId }
 *
 * The contracts page (the historical caller) doesn't listen for these
 * events — it relies on the default action of `window.location.reload()`
 * to refresh the page after save / cancel, and `window.location.href`
 * to navigate to the new DRAFT bid after renewal. The customer page
 * (the new caller in PR4.3) listens for these events to refresh the
 * customer popup's "Active contracts" widget in place.
 */
import { escape } from './page';

/**
 * HTML shell for the contract detail popup. Uses .entity-popup-card
 * (720px default per the §5.1c form-parity pattern). The body is
 * server-rendered as a "Loading…" placeholder; the JS in
 * `installContractPopupRenderer` fills it on open.
 *
 * The idPrefix parameter is exposed for the rare case of multiple
 * popups on one page. Default is 'contract' (historical) so the
 * existing contracts page's JS IDs (contractPopupTitle, etc.) keep
 * working if the page migrates to this helper.
 */
export function renderContractPopup(opts: { idPrefix?: string } = {}): string {
  const p = opts.idPrefix ?? 'contract';
  return `<div class="entity-popup" id="${p}Popup" data-entity-popup="${escape(p)}" data-entity-query-param="contract" aria-hidden="true" role="dialog" aria-modal="true" aria-labelledby="${p}PopupTitle" hidden>
    <div class="entity-popup-backdrop" data-contract-popup-close></div>
    <div class="entity-popup-card" role="document">
      <button class="entity-popup-close" type="button" data-contract-popup-close aria-label="Close">&times;</button>
      <div id="${p}PopupBody">
        <div class="eyebrow">Contract</div>
        <h2 id="${p}PopupTitle" style="margin: 4px 0 4px; font-family: 'Fraunces', Georgia, serif; font-size: 28px;">Loading…</h2>
        <div id="${p}PopupMeta" class="page-sub" style="margin-bottom: 20px;">&nbsp;</div>
        <div id="${p}PopupContent">Loading contract details…</div>
      </div>
    </div>
  </div>`;
}

/**
 * Install the open / save / cancel / generate-renewal / close logic
 * for the contract popup. Call this once per page (returns a
 * `<script>` block to include in the body). The function exposes
 * `window.openContractPopup(id)` and `window.closeContractPopup()` so
 * other scripts on the page can trigger the popup.
 *
 * **After successful actions**, the installer dispatches custom
 * events on `document`:
 *   - `contract-popup:saved` (detail: { contractId })
 *   - `contract-popup:cancelled` (detail: { contractId })
 *   - `contract-popup:renewal-generated` (detail: { bidId, contractId })
 *
 * If no listener calls `event.preventDefault()`, the installer
 * performs its default action:
 *   - saved / cancelled → `window.location.reload()`
 *   - renewal-generated → `window.location.href = '/app/prospects/bids/' + bidId`
 *
 * Pages that want a different behavior on save / cancel (e.g. the
 * customer popup, which wants to refresh the in-popup contracts
 * list rather than the full page) listen for the events and call
 * `event.preventDefault()` to suppress the default.
 */
export function installContractPopupRenderer(opts: { idPrefix?: string } = {}): string {
  const p = opts.idPrefix ?? 'contract';
  return `
    <script>
      (function() {
        // ---- Close behavior (matches the §5.1c form-parity pattern) ----
        document.addEventListener('click', function(e) {
          var target = e.target;
          if (!(target instanceof Element)) return;
          var closer = target.closest('[data-contract-popup-close]');
          if (!closer) return;
          closeContractPopup();
        });
        document.addEventListener('keydown', function(e) {
          if (e.key === 'Escape') closeContractPopup();
        });
        function closeContractPopup() {
          var popup = document.getElementById('${p}Popup');
          if (!popup) return;
          popup.setAttribute('hidden', '');
          popup.setAttribute('aria-hidden', 'true');
        }
        // Expose close + open as window globals so other scripts
        // (the customer popup's contract row click handler) can
        // call them.
        window.closeContractPopup = closeContractPopup;
        window.openContractPopup = async function(id) {
          var popup = document.getElementById('${p}Popup');
          if (!popup) return;
          popup.removeAttribute('hidden');
          popup.setAttribute('aria-hidden', 'false');
          // Reset the body to a loading state.
          var titleEl = document.getElementById('${p}PopupTitle');
          var metaEl = document.getElementById('${p}PopupMeta');
          var contentEl = document.getElementById('${p}PopupContent');
          if (titleEl) titleEl.textContent = 'Loading…';
          if (metaEl) metaEl.innerHTML = '&nbsp;';
          if (contentEl) contentEl.textContent = 'Loading contract details…';
          try {
            var res = await fetch('/api/contracts/' + encodeURIComponent(id), { credentials: 'same-origin' });
            if (!res.ok) {
              if (contentEl) contentEl.textContent = 'Failed to load contract (HTTP ' + res.status + ').';
              return;
            }
            var data = await res.json();
            renderContractDetail(data.contract);
          } catch (err) {
            if (contentEl) contentEl.textContent = 'Failed to load contract.';
          }
        };
        function fmtDate(d) {
          if (!d) return '—';
          var months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
          return months[d.getMonth()] + ' ' + d.getDate() + ', ' + d.getFullYear();
        }
        function escapeHtml(s) {
          if (s == null) return '';
          return String(s).replace(/[&<>"']/g, function(c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
          });
        }
        function escapeAttr(s) { return escapeHtml(s); }
        function renderContractDetail(c) {
          var titleEl = document.getElementById('${p}PopupTitle');
          var metaEl = document.getElementById('${p}PopupMeta');
          var contentEl = document.getElementById('${p}PopupContent');
          if (titleEl) titleEl.textContent = c.name;
          if (metaEl) {
            var customer = c.customerName || 'Unassigned';
            var dates = (c.startDate ? fmtDate(new Date(c.startDate)) : '—') + ' — ' + (c.endDate ? fmtDate(new Date(c.endDate)) : 'open-ended');
            metaEl.textContent = customer + ' · ' + dates;
          }
          var lineItemsHtml = '';
          if (c.lineItemsParsed && c.lineItemsParsed.length > 0) {
            lineItemsHtml = '<div class="eyebrow" style="margin-top: 16px;">Line items</div>' +
              '<div class="contract-line-items">' +
              c.lineItemsParsed.map(function(li) {
                return '<div class="contract-line-item-row">' +
                  '<div><strong>' + escapeHtml(li.description) + '</strong>' + (li.task ? ' — ' + escapeHtml(li.task) : '') + '</div>' +
                  '<div class="contract-line-item-amount">$' + (li.totalCents / 100).toFixed(2) + '</div>' +
                '</div>';
              }).join('') +
              '</div>';
          } else {
            lineItemsHtml = '<div class="contract-line-items" style="padding: 12px 0; color: var(--text-muted);">No line items on this contract.</div>';
          }
          var renewalFlagChecked = c.renewalFlag ? 'checked' : '';
          var autoRenewChecked = c.autoRenew ? 'checked' : '';
          var isClosed = (c.status === 'cancelled' || c.status === 'renewed');
          contentEl.innerHTML =
            '<div class="form-section">' +
              '<div class="form-section-label">Name</div>' +
              '<input class="form-value" type="text" id="${p}Name" value="' + escapeAttr(c.name) + '" style="width: 100%; padding: 8px 12px; border: 1px solid rgba(0, 0, 0, 0.12); border-radius: 6px; font-family: inherit; font-size: 14px;" />' +
            '</div>' +
            '<div class="form-section">' +
              '<div class="form-section-label">Start date</div>' +
              '<input class="form-value" type="date" id="${p}StartDate" value="' + (c.startDate ? new Date(c.startDate).toISOString().slice(0, 10) : '') + '" style="width: 100%; padding: 8px 12px; border: 1px solid rgba(0, 0, 0, 0.12); border-radius: 6px; font-family: inherit; font-size: 14px;" />' +
            '</div>' +
            '<div class="form-section">' +
              '<div class="form-section-label">End date (leave blank for open-ended)</div>' +
              '<input class="form-value" type="date" id="${p}EndDate" value="' + (c.endDate ? new Date(c.endDate).toISOString().slice(0, 10) : '') + '" style="width: 100%; padding: 8px 12px; border: 1px solid rgba(0, 0, 0, 0.12); border-radius: 6px; font-family: inherit; font-size: 14px;" />' +
            '</div>' +
            '<div class="form-section">' +
              '<div class="form-section-label">Renewal flag</div>' +
              '<label style="display: inline-flex; align-items: center; gap: 8px; cursor: ' + (isClosed ? 'not-allowed' : 'pointer') + ';">' +
                '<input type="checkbox" id="${p}RenewalFlag" ' + renewalFlagChecked + ' ' + (isClosed ? 'disabled' : '') + ' />' +
                '<span>Renew this contract when it expires</span>' +
              '</label>' +
            '</div>' +
            '<div class="form-section">' +
              '<div class="form-section-label">Auto-renew</div>' +
              '<label style="display: inline-flex; align-items: center; gap: 8px; cursor: ' + (isClosed ? 'not-allowed' : 'pointer') + ';">' +
                '<input type="checkbox" id="${p}AutoRenew" ' + autoRenewChecked + ' ' + (isClosed ? 'disabled' : '') + ' />' +
                '<span>Renew automatically without manual approval</span>' +
              '</label>' +
            '</div>' +
            '<div class="form-section">' +
              '<div class="form-section-label">Notes</div>' +
              '<textarea id="${p}Notes" rows="3" style="width: 100%; padding: 8px 12px; border: 1px solid rgba(0, 0, 0, 0.12); border-radius: 6px; font-family: inherit; font-size: 14px;">' + escapeHtml(c.notes || '') + '</textarea>' +
            '</div>' +
            lineItemsHtml +
            '<div class="form-section" style="margin-top: 24px; padding-top: 20px; border-top: 1px solid rgba(0, 0, 0, 0.08); display: flex; flex-wrap: wrap; gap: 8px; justify-content: flex-end;">' +
              (!isClosed ? '<button class="btn btn-cta" data-contract-action="generate-renewal">Generate renewal proposal</button>' : '') +
              (!isClosed ? '<button class="btn" data-contract-action="save">Save</button>' : '') +
              (!isClosed ? '<button class="btn btn-alternate" data-contract-action="cancel">Cancel contract</button>' : '<span class="status-pill ' + (c.status === 'cancelled' ? 'status-pill-cancelled' : 'status-pill-renewed') + '">' + escapeHtml(c.status) + '</span>') +
            '</div>';
          // Wire up the action buttons.
          if (!isClosed) {
            var saveBtn = contentEl.querySelector('[data-contract-action="save"]');
            if (saveBtn) saveBtn.addEventListener('click', function() { saveContract(c.id); });
            var renewBtn = contentEl.querySelector('[data-contract-action="generate-renewal"]');
            if (renewBtn) renewBtn.addEventListener('click', function() { generateRenewal(c.id, c.name); });
            var cancelBtn = contentEl.querySelector('[data-contract-action="cancel"]');
            if (cancelBtn) cancelBtn.addEventListener('click', function() { cancelContract(c.id); });
          }
        }
        function dispatchEvent(name, detail) {
          var ev = new CustomEvent(name, { detail: detail, bubbles: true, cancelable: true });
          document.dispatchEvent(ev);
          return ev;
        }
        async function saveContract(id) {
          var name = document.getElementById('${p}Name').value;
          var startDateInput = document.getElementById('${p}StartDate').value;
          var endDateInput = document.getElementById('${p}EndDate').value;
          var renewalFlag = document.getElementById('${p}RenewalFlag').checked;
          var autoRenew = document.getElementById('${p}AutoRenew').checked;
          var notes = document.getElementById('${p}Notes').value;
          var body = {
            name: name,
            startDate: startDateInput ? new Date(startDateInput).getTime() : null,
            endDate: endDateInput ? new Date(endDateInput).getTime() : null,
            renewalFlag: renewalFlag,
            autoRenew: autoRenew,
            notes: notes,
          };
          var res = await fetch('/api/contracts/' + encodeURIComponent(id), {
            method: 'PATCH',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          });
          if (!res.ok) {
            alert('Failed to save contract (HTTP ' + res.status + ').');
            return;
          }
          var ev = dispatchEvent('contract-popup:saved', { contractId: id });
          if (!ev.defaultPrevented) {
            window.location.reload();
          }
        }
        async function generateRenewal(id, name) {
          if (!confirm('Generate a renewal proposal for ' + name + '? A DRAFT bid will be created from the contract line items.')) return;
          var res = await fetch('/api/contracts/' + encodeURIComponent(id) + '/renewal-proposal', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
          });
          if (!res.ok) {
            var data = await res.json().catch(function() { return {}; });
            alert('Failed to generate renewal: ' + (data.message || ('HTTP ' + res.status)));
            return;
          }
          var data = await res.json();
          var ev = dispatchEvent('contract-popup:renewal-generated', { bidId: data.bidId, contractId: id });
          if (!ev.defaultPrevented) {
            window.location.href = '/app/prospects/bids/' + encodeURIComponent(data.bidId);
          }
        }
        async function cancelContract(id) {
          if (!confirm('Cancel this contract? The status will change to Cancelled and the contract moves to the Cancelled filter group.')) return;
          var res = await fetch('/api/contracts/' + encodeURIComponent(id), {
            method: 'DELETE',
            credentials: 'same-origin',
          });
          if (!res.ok) {
            alert('Failed to cancel contract (HTTP ' + res.status + ').');
            return;
          }
          var ev = dispatchEvent('contract-popup:cancelled', { contractId: id });
          if (!ev.defaultPrevented) {
            window.location.reload();
          }
        }
      })();
    </script>
  `;
}
