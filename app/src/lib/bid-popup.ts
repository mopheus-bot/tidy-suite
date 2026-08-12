/**
 * Shared bid-popup config for the entity-popup pattern.
 *
 * Used by:
 *   - app-bids-pipeline.ts (/app/pipeline — kanban view)
 *   - app-bids.ts (/app/pipeline/bids — list view)
 *   - app-lost-bids.ts (/app/pipeline/lost-bids — re-engage queue)
 *
 * The popup is view-only (no inline edit on the title because the
 * bid PATCH endpoint refuses non-draft bids with 409 not_editable;
 * a read-only title here is consistent with the lost-bids popup).
 * Operators use the detail page's Quick Edit panel for drafts.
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
import type { EntityPopupConfig } from './entity-popup';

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
 *  doesn't change how the JS locates them. */
export const BID_POPUP_BODY = () => `
  <div data-form-mode="view">
    <div class="form-name-static" data-entity-field="name" data-popup="title"></div>
    <div class="form-grid">
      <div class="form-row" data-form-field="customerName">
        <span class="form-label">Customer</span>
        <span><a class="form-value" data-entity-field="customerName" data-popup="customer-link" href="#"></a></span>
      </div>
      <div class="form-row" data-form-field="profileName">
        <span class="form-label">Price profile</span>
        <span class="form-value" data-entity-field="profileName" data-popup="profile-name"></span>
      </div>
      <div class="form-row" data-form-field="buildingName">
        <span class="form-label">Building</span>
        <span class="form-value" data-entity-field="buildingName" data-popup="building-name"></span>
      </div>
      <div class="form-row" data-form-field="status">
        <span class="form-label">Status</span>
        <span class="form-value" data-entity-field="status" data-popup="status-pill"></span>
      </div>
      <div class="form-row" data-form-field="visitsPerMonth">
        <span class="form-label">Visits / month</span>
        <span class="form-value" data-entity-field="visitsPerMonth" data-popup="visits-per-month"></span>
      </div>
      <div class="form-row" data-form-field="pdfStatus">
        <span class="form-label">PDF</span>
        <span class="form-value" data-entity-field="hasPdf" data-popup="pdf-status"></span>
      </div>
    </div>
    <div class="form-section">
      <div class="form-section-label">Pricing</div>
      <div class="form-grid">
        <div class="form-row">
          <span class="form-label">Per visit</span>
          <span class="form-value mono" data-entity-field="totalCents" data-popup="per-visit"></span>
        </div>
        <div class="form-row">
          <span class="form-label">Monthly</span>
          <span class="form-value mono" data-popup="monthly"></span>
        </div>
        <div class="form-row">
          <span class="form-label">Line items</span>
          <span class="form-value" data-entity-field="lineItemCount" data-popup="line-item-count"></span>
        </div>
      </div>
    </div>
    <div class="form-footer">
      <div class="form-footer-left" data-popup="updated">Updated —</div>
      <div class="form-footer-right">
        <a class="btn btn-ghost" data-popup="action-view-full" href="#">View full bid →</a>
        <a class="btn" data-popup="action-open-builder" href="#" hidden>Open in builder</a>
        <button type="button" class="btn" data-action="popup-duplicate" hidden>Duplicate</button>
        <button type="button" class="btn btn-primary" data-action="popup-mark-sent" hidden>Mark as sent</button>
        <button type="button" class="btn btn-primary" data-action="popup-mark-won" hidden>Mark as won</button>
        <button type="button" class="btn btn-danger" data-action="popup-mark-lost" hidden>Mark as lost</button>
        <button type="button" class="btn btn-primary" data-action="popup-create-invoice" hidden>Create invoice</button>
        <button type="button" class="btn btn-primary" data-action="popup-reopen-draft" hidden>Reopen as draft</button>
        <button type="button" class="btn btn-primary" data-action="popup-generate-pdf" hidden>Generate PDF</button>
        <a class="btn" data-popup="action-download-pdf" href="#" target="_blank" rel="noopener" hidden>Download PDF</a>
        <button type="button" class="btn" data-action="popup-create-share" hidden>Share with customer</button>
        <button type="button" class="btn btn-cta" data-action="popup-send-for-signature" hidden>Send for signature</button>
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
 *  so future maintainers can see the schema at a glance). */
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
