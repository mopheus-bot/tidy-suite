/**
 * Shared bid-popup config for the entity-popup pattern.
 *
 * Used by:
 *   - app-bids-pipeline.ts (/app/pipeline — kanban view)
 *   - app-bids.ts (/app/pipeline/bids — list view)
 *   - app-reengagement.ts (/app/prospects/reengagement — re-engage queue;
 *     was /app/prospects/lost pre-v2 M1 PR2 2026-08-14, was
 *     /app/pipeline/lost in V2)
 *
 * M3.5 PR 1 (2026-08-19): bid-state-aware popup matrix. The shared
 * form-footer no longer has the "Send for signature" button (DocuSeal
 * on bids is wrong — bids are bait, signatures belong on contracts
 * and invoices). The new matrix is:
 *   - draft     → Send to customer (the H8.3 compose path → 303 to
 *                /app/outbound/confirm/:id or /preview/:id)
 *   - sent      → Resend (same H8.3 path, no status flip)
 *   - viewed    → Resend (same)
 *   - won       → Move to schedule (M3.5 PR 2 — the bid popup
 *                opens an inline date/time/duration form, the
 *                operator confirms, the popup closes, the kanban
 *                card updates in place)
 *   - lost      → no send (reopen as draft first)
 *   Duplicate is removed (no operator need).
 *
 * The bid detail page (app-bid-detail.ts) is a separate surface — it
 * carries the same matrix but with its own action bar (the page is
 * the dedicated editor; the popup is the quick-view).
 *
 * The popup is view-only (no inline edit on the title because the
 * bid PATCH endpoint refuses non-draft bids with 409 not_editable;
 * a read-only title here is consistent with the re-engagement popup).
 * Operators use the detail page's Quick Edit panel for drafts.
 *
 * v0.12.23 (2026-08-13) — migrated the popup body to the
 * form-parity structure that the profile / customer / prospect /
 * schedule popups use (renderEntityFieldRow + renderEntityNameField
 * helpers). Previously the bid popup used a hand-rolled form-row
 * structure with the form-value as a direct child of form-row,
 * which produced visually inconsistent pills (Status pill was
 * tiny because it lost the form-value styling, the Customer row
 * wrapped the form-value in an extra span, the Pricing section
 * didn't get the same right-aligned pill polish). The new
 * structure wraps every value in a data-form-mode="view" div
 * (matching the form-parity CSS rules), the Status row keeps
 * its per-state bid-card-status pill but the form-value wrapper
 * around it ensures it sits at the right edge of the row with
 * the same visual weight as the other rows, and the Customer
 * row uses the new `as: 'a'` helper option to render the value
 * as a clickable link to the customer detail page.
 *
 * v0.12.14 (2026-08-12) — extracted from app-bids-pipeline.ts so
 * the list view and the lost-bids view can use the same popup
 * body / actions without duplication. v0.12.13 had the popup
 * only on the pipeline view; the list view was a plain `<a
 * href>` to the detail page.
 *
 * The bespoke JS (status transitions, PDF generation, share,
 * invoice creation, etc.) lives in each page's own script
 * because the action handling references per-page context
 * (e.g. the pipeline's `moveCardToColumn` helper, the list's
 * `replaceCardInList` helper). The shared popup infra handles
 * the chrome + open/close; the pages handle the actions.
 */
import {
  renderEntityFieldRow,
  renderEntityNameField,
  renderEntityFormSection,
  type EntityPopupConfig,
} from './entity-popup';

/** The view-mode body of the bid popup. Read-only; the per-status
 *  actions live in the form-footer-right (alongside the "View full
 *  bid →" navigation). v0.12.18 (2026-08-12): the action strip was
 *  a separate `entity-popup-actions` div below the form-footer,
 *  which created a double-divider visual (form-footer border-top
 *  + action strip border-top). The schedule + prospects popups
 *  both keep the popup footer in a single row, so the bid popup
 *  follows suit — every action button lives inside the
 *  form-footer-right, the `entity-popup-actions` div is empty
 *  (omitted via the entity-popup infra's `renderActions` check).
 *  The page-side JS still finds every action via the
 *  `[data-action^="popup-"]` and `[data-popup^="action-"]`
 *  selectors — the move from a separate div into the form-footer
 *  doesn't change how the JS locates them.
 *
 *  v0.12.23 (2026-08-13): migrated to renderEntityFieldRow +
 *  renderEntityNameField + renderEntityFormSection. The view-mode
 *  value for every row is now wrapped in a data-form-mode="view"
 *  div, matching the form-parity CSS rules used by the profile
 *  / customer / prospect / schedule popups. The Customer row
 *  passes `as: 'a'` so the form-value is a clickable link to
 *  the customer detail page (the page-side JS sets the href on
 *  open-hydration). The Status row keeps its per-state
 *  bid-card-status pill inside a form-value wrapper, so the pill
 *  sits at the right edge of the row with the same visual weight
 *  as the other rows (previously the Status pill was a tiny
 *  standalone colored pill with no surrounding gray bg, which
 *  felt visually inconsistent). The PDF row's form-value is
 *  marked with `bid-pdf-missing` initially; the page-side JS
 *  swaps it to `bid-pdf-ready` when the PDF is generated. The
 *  Pricing sub-section uses the form-parity form-row for each
 *  value (Per visit / Monthly / Line items), with the same
 *  right-aligned pill styling as the main form-grid above. */
export const BID_POPUP_BODY = () => `
  <div data-form-mode="view">
    ${renderEntityNameField({ value: '' })}
    <div class="form-grid">
      ${renderEntityFieldRow({ field: 'customerName', label: 'Customer', value: '', as: 'a' })}
      ${renderEntityFieldRow({ field: 'profileName', label: 'Price profile', value: '' })}
      ${renderEntityFieldRow({ field: 'buildingName', label: 'Building', value: '' })}
      <div class="form-row" data-form-field="status">
        <span class="form-label">Status</span>
        <div data-form-mode="view">
          <span class="form-value" data-popup="status-pill">
            <span class="bid-card-status" data-entity-field="status"></span>
          </span>
        </div>
      </div>
      ${renderEntityFieldRow({ field: 'visitsPerMonth', label: 'Visits / month', value: '' })}
      ${renderEntityFieldRow({ field: 'pdfStatus', label: 'PDF', value: '', valueClass: 'bid-pdf-missing' })}
    </div>
    <!-- M3.5 PR 2 (2026-08-19): Move to schedule inline form.
         Rendered on won bids only (the visibility matrix gates the
         button). The form fields are read by handleMoveToSchedule
         via data-entity-field selectors. The default values are
         "today at 9 AM" + 2 hours (the spec default). -->
    <div data-action="popup-move-to-schedule-form" hidden data-form-section="move-to-schedule">
      <div class="form-row" data-entity-field-row="move-to-schedule-heading">
        <span class="form-label">Move to schedule</span>
        <div class="form-value">
          <p class="muted" style="margin:0 0 8px;font-size:12px;">Pick a start + end time. The prospect becomes a customer; the contract auto-creates; the schedule entry lands on the schedule page.</p>
        </div>
      </div>
      <div class="form-grid">
        <div class="form-row" data-entity-field-row="startAt">
          <span class="form-label">Start</span>
          <div class="form-value"><input type="datetime-local" data-entity-field="startAt" autocomplete="off" /></div>
        </div>
        <div class="form-row" data-entity-field-row="endAt">
          <span class="form-label">End</span>
          <div class="form-value"><input type="datetime-local" data-entity-field="endAt" autocomplete="off" /></div>
        </div>
      </div>
      <div class="form-footer" style="border-top: 0; padding-top: 0;">
        <div class="form-footer-right">
          <button type="button" class="btn btn-primary" data-action="popup-move-to-schedule-submit">Move to schedule</button>
        </div>
      </div>
    </div>

    ${renderEntityFormSection({
      label: 'Pricing',
      content: `
        <div class="form-grid">
          ${renderEntityFieldRow({ field: 'totalCents', label: 'Per visit', value: '', valueClass: 'mono' })}
          ${renderEntityFieldRow({ field: 'monthlyCents', label: 'Monthly', value: '', valueClass: 'mono' })}
          ${renderEntityFieldRow({ field: 'subtotalCents', label: 'Subtotal', value: '', valueClass: 'mono' })}
          ${renderEntityFieldRow({ field: 'taxCents', label: 'Tax', value: '', valueClass: 'mono' })}
          ${renderEntityFieldRow({ field: 'lineItemCount', label: 'Line items', value: '' })}
        </div>
      `,
    })}
    <div class="form-footer">
      <div class="form-footer-left" data-popup="updated">Updated —</div>
      <div class="form-footer-right">
        <a class="btn btn-ghost" data-popup="action-view-full" href="#">View full bid →</a>
        <a class="btn" data-popup="action-open-builder" href="#" hidden>Open in builder</a>
        <button type="button" class="btn btn-primary" data-action="popup-mark-sent" hidden>Mark as sent</button>
        <button type="button" class="btn btn-primary" data-action="popup-mark-won" hidden>Mark as won</button>
        <button type="button" class="btn btn-danger" data-action="popup-mark-lost" hidden>Mark as lost</button>
        <button type="button" class="btn btn-primary" data-action="popup-create-invoice" hidden>Create invoice</button>
        <button type="button" class="btn btn-primary" data-action="popup-reopen-draft" hidden>Reopen as draft</button>
        <button type="button" class="btn btn-primary" data-action="popup-generate-pdf" hidden>Generate PDF</button>
        <a class="btn" data-popup="action-download-pdf" href="#" target="_blank" rel="noopener" hidden>Download PDF</a>
        <button type="button" class="btn" data-action="popup-create-share" hidden>Share with customer</button>
        <!-- M3.5 PR 1 (2026-08-19): bid-state-aware popup matrix.
             drafts → Send to customer. sent + viewed → Resend. won → Move to schedule (PR 2). lost → no send. -->
        <button type="button" class="btn btn-primary" data-action="popup-send-to-customer" hidden>Send to customer</button>
        <button type="button" class="btn" data-action="popup-resend" hidden>Resend</button>
        <!-- M3.5 PR 2 (2026-08-19): Move to schedule (won only).
             Opens an inline date/time/duration form; on submit calls
             POST /api/bids/:id/schedule (the prospect-to-customer
             conversion + the contract auto-create + the schedule
             entry insert). The popup closes on success; the kanban
             card stays in 'won' but the schedule page gains a new
             entry. The dropdown is rendered inline; the default
             is "today at 9 AM" + 2 hours. -->
        <button type="button" class="btn btn-primary" data-action="popup-move-to-schedule" hidden>Move to schedule</button>
        <button type="button" class="btn btn-danger" data-action="popup-delete" hidden>Delete</button>
      </div>
    </div>
  </div>
`;

/** The separate action strip is now empty — all action buttons
 *  live inside the form-footer-right of the body. The
 *  entity-popup infra skips the action div entirely when this
 *  returns the empty string, so the popup ends with a single
 *  form-footer (one divider, not two). */
export const BID_POPUP_ACTIONS = () => '';

/** Build the full EntityPopupConfig for the bid entity. The page
 *  passes the config to renderEntityPopup and entityPopupScript. */
export function bidPopupConfig(opts?: {
  /** Extra data-entity-* attrs to set on every bid card. Useful for
   *  per-page context (e.g. the pipeline passes the column status
   *  so the bespoke JS can move the card on status change). */
  cardDataAttrs?: Record<string, string>;
}): EntityPopupConfig {
  return {
    entityName: 'bid',
    queryParam: 'bid',
    apiPrefix: '/api/bids',
    // supportsCreate: false — the bid builder is too complex
    // (line items, profile picker, building picker) to fit in a
    // popup. The "+ New bid" button stays a link to the generator.
    supportsCreate: false,
    renderBody: BID_POPUP_BODY,
    renderActions: BID_POPUP_ACTIONS,
  };
}

/** The full set of data-entity-* attrs that the bid popup body
 *  reads via the shared infra's hydration. Each page's renderer
 *  must produce these on every card (in the order documented here
 *  so future maintainers can see the schema at a glance).
 *
 *  v0.12.23 (2026-08-13) — added 'monthlyCents' for the Pricing
 *  sub-section's "Monthly" row (the previous hand-rolled row
 *  derived the value from totalCents * visitsPerMonth in JS).
 *  The page-side JS now sets this directly from the card attr
 *  OR derives it in rehydrateFromCard. */
export const BID_CARD_ATTRS = [
  'id',
  'name',
  'customerId',
  'customerName',
  'profileId',
  'profileName',
  'buildingId',
  'buildingName',
  'status',
  'totalCents',
  'visitsPerMonth',
  'lineItemCount',
  'hasPdf',
  'updatedAt',
] as const;
