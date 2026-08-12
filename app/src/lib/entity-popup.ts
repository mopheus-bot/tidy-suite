/**
 * Shared entity-popup infrastructure.
 *
 * Per NAV-RESTRUCTURE.md §3 (2026-08-11), every list page surfaces
 * detail and create through a modal popup (not a separate URL). This
 * module provides the shared parts:
 *
 *   - The dialog wrapper HTML (backdrop + cream card + close button)
 *   - The CSS for the dialog (sliding animation, depth shadow,
 *     responsive sizing)
 *   - The client-side JS: click-to-open, query-param activation,
 *     inline edit on blur, Escape / backdrop / close-button to
 *     dismiss, focus management
 *   - The "create" mode (empty fields, "Create" CTA instead of
 *     "Save")
 *
 * Each page (e.g. `appProspects`, `appCustomers`) provides:
 *
 *   - The data-attribute-encoded cards (so the popup can read the
 *     data without a separate fetch)
 *   - The popup's BODY HTML (rendered server-side, then hydrated
 *     client-side when the card is clicked)
 *   - The popup's ACTION HTML (footer buttons: convert, re-engage,
 *     save, etc.)
 *   - A `saveField` callback (how to PATCH a single field on the
 *     entity when the user blurs an inline-edit input)
 *   - A `createEntity` callback (how to POST a new entity when
 *     the user submits the create form)
 *
 * The shared infra is intentionally simple. It does NOT manage the
 * full form state for create mode (the page renders the form, the
 * page reads the form values on submit). It DOES manage the open /
 * close / dismiss / focus / query-param-activation.
 *
 * @example
 *   // In the page route:
 *   const config: EntityPopupConfig = {
 *     entityName: 'prospect',
 *     queryParam: 'prospect',
 *     apiPrefix: '/api/prospects',
 *     supportsCreate: true,
 *     renderBody: ({ mode, entity }) => renderProspectBody(mode, entity),
 *     renderActions: ({ mode, entity }) => renderProspectActions(mode, entity),
 *   };
 *   // In the rendered HTML:
 *   // - the cards have data-entity-card="prospect" + data-entity-id="<id>" + data-prospect-name="..." etc.
 *   // - the popup is rendered with renderEntityPopup(config)
 *   // - the script is rendered with entityPopupScript(config)
 */
// Local escape helper. The page.ts `escape` is not imported here to
// avoid a circular import (entity-popup.ts is imported by page.ts
// for the shared CSS).
function escape(s: string): string {
  return String(s).replace(/[&<>"']/g, function (c) {
    const m: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    return m[c] || c;
  });
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type EntityPopupConfig = {
  /** Singular entity name. Used in CSS classes, data attrs, query param.
   *  E.g. 'prospect', 'customer', 'building'. */
  entityName: string;
  /** Query param that activates the popup. Default: entityName. */
  queryParam?: string;
  /** API endpoint prefix. Default: `/api/${entityPlural}`.
   *  E.g. '/api/prospects' -> PATCH /api/prospects/:id for inline save. */
  apiPrefix: string;
  /** Plural entity name (used for the API POST when creating).
   *  Default: entityName + 's'. Override for irregular plurals. */
  entityPlural?: string;
  /** Whether the popup supports creating new entities. When true, the
   *  page renders a form in the body for the "create" mode (the
   *  popup's body and actions render differently in create mode). */
  supportsCreate?: boolean;
  /** Whether to update the URL query string when the popup opens /
   *  closes. Default: true. When false, the popup is purely a
   *  click-driven transient surface (no back-button / refresh
   *  interaction). */
  updateUrl?: boolean;
  /** Render the popup body. Called with (mode, entity) where
   *  entity is null in create mode and a record of data-attrs in
   *  view mode. The page's renderer is responsible for the HTML
   *  structure of each field. */
  renderBody: (opts: { mode: 'view' | 'create'; entity: Record<string, string> | null }) => string;
  /** Render the popup action buttons (footer). Called with (mode,
   *  entity). The page's renderer is responsible for the buttons. */
  renderActions?: (opts: { mode: 'view' | 'create'; entity: Record<string, string> | null }) => string;
};

// ---------------------------------------------------------------------------
// Server-side: render the dialog HTML
// ---------------------------------------------------------------------------

/**
 * Render the popup's dialog HTML. The popup is a <div
 * data-entity-popup="<entityName>"> with a backdrop, a cream card,
 * a close button, and slots for the body and actions.
 *
 * The page's `renderBody` and `renderActions` are called twice
 * (once for view, once for create) — the JS shows the right one
 * based on the popup's mode.
 */
export function renderEntityPopup(config: EntityPopupConfig): string {
  const queryParam = config.queryParam ?? config.entityName;
  const id = `entityPopup_${config.entityName}`;
  const viewBody = config.renderBody({ mode: 'view', entity: null });
  const createBody = config.supportsCreate
    ? config.renderBody({ mode: 'create', entity: null })
    : '';
  const viewActions = config.renderActions
    ? config.renderActions({ mode: 'view', entity: null })
    : '';
  const createActions = config.renderActions && config.supportsCreate
    ? config.renderActions({ mode: 'create', entity: null })
    : '';
  return `
<div class="entity-popup" id="${id}" data-entity-popup="${escape(config.entityName)}" data-entity-query-param="${escape(queryParam)}" aria-hidden="true" role="dialog" aria-modal="true" aria-labelledby="${id}Title" hidden>
  <div class="entity-popup-backdrop" data-entity-popup-close></div>
  <div class="entity-popup-card" role="document">
    <button class="entity-popup-close" type="button" data-entity-popup-close aria-label="Close">&times;</button>
    <div class="entity-popup-body entity-popup-body-view" data-entity-popup-body="view">
      ${viewBody}
    </div>
    ${viewActions ? `<div class="entity-popup-actions entity-popup-actions-view" data-entity-popup-actions="view">${viewActions}</div>` : ''}
    ${config.supportsCreate ? `
    <div class="entity-popup-body entity-popup-body-create" data-entity-popup-body="create" hidden>
      ${createBody}
    </div>
    ${createActions ? `<div class="entity-popup-actions entity-popup-actions-create" data-entity-popup-actions="create" hidden>${createActions}</div>` : ''}
    ` : ''}
  </div>
</div>
`;
}

// ---------------------------------------------------------------------------
// Server-side: render the popup's CSS
// ---------------------------------------------------------------------------

/**
 * Returns the CSS string for the popup. Called once in the page
 * render. Idempotent — the CSS is the same for every entity type;
 * the per-entity styling is via the data-entity-popup="<name>"
 * attribute.
 */
export function entityPopupCss(): string {
  return `
.entity-popup {
  position: fixed;
  inset: 0;
  z-index: 200;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}
.entity-popup[hidden] { display: none; }
.entity-popup-backdrop {
  position: absolute;
  inset: 0;
  background: rgba(0, 0, 0, 0.55);
  backdrop-filter: blur(4px);
  -webkit-backdrop-filter: blur(4px);
  animation: entity-popup-backdrop-in 200ms ease;
}
@keyframes entity-popup-backdrop-in {
  from { opacity: 0; }
  to   { opacity: 1; }
}
.entity-popup-card {
  position: relative;
  z-index: 1;
  width: 100%;
  max-width: 540px;
  max-height: calc(100vh - 48px);
  max-height: calc(100dvh - 48px);
  overflow-y: auto;
  background: var(--paper);
  color: var(--ink);
  border-radius: 16px;
  border: 1px solid color-mix(in srgb, var(--primary) 30%, transparent);
  padding: 32px 36px 28px;
  box-shadow:
    0 0 60px 12px rgba(167, 139, 250, 0.22),
    0 24px 64px rgba(0, 0, 0, 0.5),
    0 4px 12px rgba(0, 0, 0, 0.3);
  animation: entity-popup-card-in 240ms cubic-bezier(0.2, 0.8, 0.2, 1);
}
@keyframes entity-popup-card-in {
  from { opacity: 0; transform: scale(0.96) translateY(8px); }
  to   { opacity: 1; transform: scale(1) translateY(0); }
}
@media (prefers-reduced-motion: reduce) {
  .entity-popup-backdrop,
  .entity-popup-card { animation: none; }
}
.entity-popup-close {
  position: absolute;
  top: 12px;
  right: 12px;
  width: 32px; height: 32px;
  border: 0;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.06);
  color: var(--ink);
  font-size: 22px;
  line-height: 1;
  cursor: pointer;
  transition: background 150ms ease;
}
.entity-popup-close:hover { background: rgba(0, 0, 0, 0.12); }
.entity-popup-close:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 2px;
}
.entity-popup-body { margin-top: 8px; }
.entity-popup-body-create[hidden] { display: none; }
.entity-popup-actions {
  margin-top: 24px;
  padding-top: 16px;
  border-top: 1px solid rgba(0, 0, 0, 0.1);
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.entity-popup-actions[hidden] { display: none; }
@media (max-width: 600px) {
  .entity-popup { padding: 12px; }
  .entity-popup-card { padding: 24px 20px 20px; }
}
/* Generic field row inside the popup body. The page renders a
 * container <div data-popup="<name>" class="entity-popup-field"> with
 * a <span class="entity-popup-field-label">Label</span> and a
 * <span class="entity-popup-field-value" data-entity-field="<name>">.
 * The value span is inline-editable (the shared infra handles the
 * click-to-edit + blur-to-save). */
.entity-popup-field {
  display: flex; gap: 8px;
  margin: 0 0 6px;
  align-items: baseline;
}
.entity-popup-field-label {
  display: inline-block;
  min-width: 80px;
  color: rgba(0, 0, 0, 0.65);
  font-size: 12px; font-weight: 500;
  letter-spacing: 0.04em; text-transform: uppercase;
  flex-shrink: 0;
}
.entity-popup-field-value {
  color: var(--ink);
  font-size: 16px;
  cursor: text;
  border-bottom: 1px dashed transparent;
  padding: 1px 2px;
  margin: -1px -2px;
  border-radius: 3px;
  transition: border-color 150ms ease, background 150ms ease;
}
.entity-popup-field-value:hover {
  border-bottom-color: rgba(102, 51, 153, 0.5);
}
.entity-popup-field-value:focus {
  outline: none;
  background: rgba(102, 51, 153, 0.08);
}
.entity-popup-field-input {
  font-family: inherit;
  font-size: 16px;
  color: var(--ink);
  background: var(--paper);
  border: 1px solid color-mix(in srgb, var(--primary) 50%, transparent);
  border-radius: 4px;
  padding: 2px 6px;
  width: 100%;
}
.entity-popup-field-input:focus {
  outline: none;
  border-color: var(--primary);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--primary) 20%, transparent);
}
/* The create-mode form: a vertical stack of fields with a
 * create-actions row at the bottom. */
.entity-popup-create-form .field {
  margin-bottom: 12px;
}
.entity-popup-create-actions {
  margin-top: 20px;
  display: flex; gap: 8px;
  padding-top: 16px;
  border-top: 1px solid rgba(0, 0, 0, 0.1);
}
.entity-popup-create-title {
  font-family: 'Fraunces', Georgia, serif;
  font-size: 22px; font-weight: 600;
  margin: 0 0 16px;
  color: var(--ink);
}
`;
}

// ---------------------------------------------------------------------------
// Client-side: render the popup's JS
// ---------------------------------------------------------------------------

/**
 * Returns the JS that wires up the popup: click-to-open on
 * data-entity-card, query-param activation (e.g. ?prospect=123
 * opens the popup on load), Escape / backdrop / close button to
 * dismiss, focus management, the data hydration from card
 * data-attrs, and the inline-edit + save flow.
 *
 * The page's renderer is responsible for the data attrs on the
 * cards AND for what happens when the user saves (the JS here
 * fires a PATCH to the API prefix + /:id; the page can also wire
 * its own save handler via `data-entity-save-url` on the field).
 *
 * Returns a <script>-wrapped string. The page templates it into
 * the body and the browser executes it. Without the wrapper the
 * string is HTML text and the browser shows it as source code
 * instead of running it. (NAV-RESTRUCTURE PR 3.1, 2026-08-11 —
 * fixed in the same pass that refactored app-customers to the
 * popup pattern. The PR 3 prospects refactor was missing the
 * <script> wrapper and the popup was silently broken — clicks
 * didn't open it.)
 */
export function entityPopupScript(config: EntityPopupConfig): string {
  const entityName = config.entityName;
  const queryParam = config.queryParam ?? config.entityName;
  const apiPrefix = config.apiPrefix;
  const updateUrl = config.updateUrl !== false; // default true
  const id = `entityPopup_${entityName}`;
  // The JS is wrapped in a <script> tag so the browser executes it.
  // See the comment on the function above.
  return `<script>
(function () {
  var entityName = ${JSON.stringify(entityName)};
  var queryParam = ${JSON.stringify(queryParam)};
  var apiPrefix = ${JSON.stringify(apiPrefix)};
  var updateUrl = ${JSON.stringify(updateUrl)};
  var popup = document.getElementById(${JSON.stringify(id)});
  if (!popup) return;
  var lastFocus = null;

  // ----- URL <-> popup state -----
  function getQueryParam() {
    var params = new URLSearchParams(window.location.search);
    return params.get(queryParam);
  }
  function setQueryParam(value) {
    if (!updateUrl) return;
    var url = new URL(window.location.href);
    if (value) {
      url.searchParams.set(queryParam, value);
    } else {
      url.searchParams.delete(queryParam);
    }
    // bfcache bypass: append ?b=<ts> to state-changing navigations
    // (per dashboard v1 PR 4 deploy recipe).
    if (url.toString() !== window.location.href) {
      url.searchParams.set('b', String(Date.now()));
    }
    window.history.pushState({}, '', url.toString());
  }
  // On bfcache restore, reload so we don't render stale state.
  window.addEventListener('pageshow', function (e) {
    if (e.persisted) window.location.reload();
  });
  window.addEventListener('popstate', function () {
    var v = getQueryParam();
    if (v) {
      var card = document.querySelector('[data-entity-card="' + entityName + '"][data-entity-id="' + v.replace(/"/g, '\\\\"') + '"]');
      if (card) openPopup(card, false);
    } else {
      closePopup(false);
    }
  });

  // ----- Read entity data from a card's data-attrs -----
  function readEntityFromCard(card) {
    var entity = { id: card.getAttribute('data-entity-id') || '' };
    for (var i = 0; i < card.attributes.length; i++) {
      var attr = card.attributes[i];
      var m = attr.name.match(/^data-entity-(.+)$/);
      if (m) entity[m[1]] = attr.value;
    }
    return entity;
  }

  // ----- Open / close -----
  function openPopup(card, pushUrl) {
    var entity = readEntityFromCard(card);
    // Stash the entity id on the popup so inline-edit handlers
    // (and bespoke page-side handlers) know what to PATCH.
    popup.dataset.entityId = entity.id;
    // The form-parity helpers (renderEntityFieldRow /
    // renderEntityNameField) render BOTH the view-mode span and
    // the create-mode input inside each form-row, with a
    // data-form-mode attribute on each. We need to flip the
    // visibility per popup body: in the view body, only the
    // view-mode spans should be visible; in the create body,
    // only the create-mode inputs. The per-field hidden attr
    // is the source of truth; we toggle it here when the body
    // mode changes.
    function setMode(body, mode) {
      if (!body) return;
      body.querySelectorAll('[data-form-mode]').forEach(function (el) {
        if (el.getAttribute('data-form-mode') === mode) {
          el.removeAttribute('hidden');
        } else {
          el.setAttribute('hidden', '');
        }
      });
    }
    // Hydrate the view-mode body with the entity's data. Each
    // [data-entity-field="<name>"] span gets its textContent set
    // to the value of data-entity-<name> on the source card.
    var body = popup.querySelector('[data-entity-popup-body="view"]');
    if (body) {
      setMode(body, 'view');
      body.querySelectorAll('[data-entity-field]').forEach(function (el) {
        var name = el.getAttribute('data-entity-field');
        var value = entity[name] || '';
        if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
          el.value = value;
        } else {
          el.textContent = value;
        }
      });
    }
    // Show view, hide create.
    var viewBody = popup.querySelector('[data-entity-popup-body="view"]');
    var createBody = popup.querySelector('[data-entity-popup-body="create"]');
    var viewActions = popup.querySelector('[data-entity-popup-actions="view"]');
    var createActions = popup.querySelector('[data-entity-popup-actions="create"]');
    if (viewBody) viewBody.hidden = false;
    if (createBody) createBody.hidden = true;
    if (viewActions) viewActions.hidden = false;
    if (createActions) createActions.hidden = true;
    popup.hidden = false;
    popup.setAttribute('aria-hidden', 'false');
    lastFocus = document.activeElement;
    // Focus the first focusable element inside the popup.
    var first = popup.querySelector('button, [href], input, textarea, select, [tabindex]:not([tabindex="-1"])');
    if (first && typeof first.focus === 'function') first.focus();
    if (pushUrl !== false) setQueryParam(entity.id);
    // Fire a custom event so the page can run bespoke hydration
    // (avatar, status pill, latest-bid callout, etc.) after the
    // shared infra has populated the simple fields. The event
    // bubbles so multiple listeners (e.g. multiple pages / scripts)
    // can react. detail: { card, entity, mode: 'view' }.
    try {
      popup.dispatchEvent(new CustomEvent('entity-popup-opened', { bubbles: true, detail: { card: card, entity: entity, mode: 'view' } }));
    } catch (err) { /* CustomEvent may not exist on very old browsers; not a real concern on CF Workers. */ }
  }
  function closePopup(returnFocus) {
    if (popup.hidden) return;
    popup.hidden = true;
    popup.setAttribute('aria-hidden', 'true');
    if (returnFocus !== false && lastFocus && typeof lastFocus.focus === 'function') {
      lastFocus.focus();
    }
    if (updateUrl) {
      var url = new URL(window.location.href);
      if (url.searchParams.has(queryParam)) {
        url.searchParams.delete(queryParam);
        url.searchParams.set('b', String(Date.now()));
        window.history.pushState({}, '', url.toString());
      }
    }
  }
  function openCreatePopup() {
    var createBody = popup.querySelector('[data-entity-popup-body="create"]');
    var viewBody = popup.querySelector('[data-entity-popup-body="view"]');
    var viewActions = popup.querySelector('[data-entity-popup-actions="view"]');
    var createActions = popup.querySelector('[data-entity-popup-actions="create"]');
    // Flip the per-field view/create visibility inside the
    // create body. Without this, the form renders with the
    // view-mode spans showing (so users see "Click to edit"
    // placeholders instead of the real inputs). Mirror of
    // setMode(body, 'view') in openPopup above.
    if (createBody) {
      createBody.querySelectorAll('[data-form-mode]').forEach(function (el) {
        if (el.getAttribute('data-form-mode') === 'create') {
          el.removeAttribute('hidden');
        } else {
          el.setAttribute('hidden', '');
        }
      });
    }
    if (viewBody) viewBody.hidden = true;
    if (createBody) createBody.hidden = false;
    if (viewActions) viewActions.hidden = true;
    if (createActions) createActions.hidden = false;
    popup.hidden = false;
    popup.setAttribute('aria-hidden', 'false');
    lastFocus = document.activeElement;
    var first = popup.querySelector('[data-entity-popup-body="create"] input, textarea, select');
    if (first && typeof first.focus === 'function') first.focus();
    if (updateUrl) {
      var url = new URL(window.location.href);
      url.searchParams.set(queryParam, 'new');
      url.searchParams.set('b', String(Date.now()));
      window.history.pushState({}, '', url.toString());
    }
    // Fire a custom event so the page can run bespoke create-mode
    // setup (e.g. bind form-submit handlers, focus the first
    // field, pre-fill defaults). detail: { mode: 'create' }.
    try {
      popup.dispatchEvent(new CustomEvent('entity-popup-opened', { bubbles: true, detail: { mode: 'create' } }));
    } catch (err) { /* CustomEvent may not exist on very old browsers; not a real concern on CF Workers. */ }
  }

  // ----- Card click -> open popup -----
  document.addEventListener('click', function (ev) {
    var card = ev.target.closest('[data-entity-card="' + entityName + '"]');
    if (!card) return;
    // Allow inner controls (status pills, action buttons) to
    // handle their own clicks first.
    if (ev.target.closest('[data-entity-stop]')) return;
    ev.preventDefault();
    openPopup(card, true);
  });

  // ----- "New" button click -> open create popup -----
  document.addEventListener('click', function (ev) {
    var btn = ev.target.closest('[data-entity-new="' + entityName + '"]');
    if (!btn) return;
    ev.preventDefault();
    openCreatePopup();
  });

  // ----- Close button / backdrop / Escape -----
  popup.addEventListener('click', function (ev) {
    if (ev.target.closest('[data-entity-popup-close]')) {
      ev.preventDefault();
      closePopup(true);
    }
  });
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape' && !popup.hidden) {
      ev.preventDefault();
      closePopup(true);
    }
  });

  // ----- Inline edit: click on [data-entity-field] -> input -> blur saves -----
  //
  // The click → input → blur → PATCH flow. The view-mode span has
  // data-entity-field="<name>"; the shared infra swaps it for a
  // real <input>/<textarea> on click, then saves on blur. Escape
  // cancels (revert the value), Enter saves (single-line only).
  //
  // Style note (PR polish, 2026-08-12): the input picks up the
  // .form-input / .form-name / .form-textarea class so it visually
  // matches the create-mode form fields. The view-mode span uses
  // a dashed purple underline on hover so the "click to edit"
  // affordance is obvious without the input being an eyesore.
  function startInlineEdit(span) {
    if (span.dataset.editing === '1') return;
    var fieldName = span.getAttribute('data-entity-field');
    if (!fieldName) return;
    var entityId = popup.dataset.entityId;
    if (!entityId) return;
    var original = span.textContent || '';
    // Decide input type + classes based on which view-mode span
    // this is. The name field uses .form-name-static (purple pill,
    // Fraunces serif). Regular fields use .form-value (cream
    // rounded, Inter). The notes field renders as a textarea via
    // inputType="textarea" — we detect it by the source span
    // being a <div> with data-entity-field, but a more reliable
    // signal is the data-popup attribute (set on every form-parity
    // helper) plus a class match. We pick textarea when the
    // source span class is .form-value AND the field name is
    // 'notes' (the only multi-line view-mode field in v1). v2 can
    // add a data-form-type attribute if we get more textareas.
    var isName = span.classList.contains('form-name-static');
    var isTextarea = !isName && (fieldName === 'notes' || fieldName === 'description');
    var input;
    if (isTextarea) {
      input = document.createElement('textarea');
      input.rows = 3;
      input.className = 'entity-popup-inline-input entity-popup-inline-textarea form-textarea';
    } else if (isName) {
      input = document.createElement('input');
      input.type = 'text';
      input.className = 'entity-popup-inline-input form-name';
    } else {
      input = document.createElement('input');
      input.type = 'text';
      input.className = 'entity-popup-inline-input form-input';
    }
    input.value = original;
    input.setAttribute('data-original', original);
    input.setAttribute('data-entity-input-for', fieldName);
    input.placeholder = 'Click to edit';
    span.dataset.editing = '1';
    span.style.display = 'none';
    span.parentNode.insertBefore(input, span.nextSibling);
    input.focus();
    input.select();
  }
  async function commitInlineEdit(input) {
    // If cancelInlineEdit flagged this input, the typed value
    // is being thrown away — don't PATCH, just remove the input.
    if (input.dataset && input.dataset.cancelled === '1') {
      input.remove();
      return;
    }
    // The view-mode span is the input's previousElementSibling in
    // the DOM (startInlineEdit inserts the input directly after
    // the span). The original code checked span.classList.contains
    // ('entity-popup-field') which never matched because the
    // form-parity helpers use .form-value / .form-name-static —
    // so EVERY blur silently destroyed the input without saving.
    // Check by data-entity-field instead (universal across both
    // legacy .entity-popup-field and form-parity .form-value
    // spans). This is the production fix.
    var span = input.previousElementSibling;
    if (!span || !span.hasAttribute('data-entity-field')) {
      // Defensive: remove the orphan input, restore the span if
      // we can find it (the previousElementSibling might have
      // been the wrong node if the DOM was mutated by another
      // handler between blur events).
      var fallback = popup.querySelector('[data-entity-field="' + (input.getAttribute('data-entity-input-for') || '') + '"]');
      input.remove();
      if (fallback) {
        fallback.style.display = '';
        fallback.dataset.editing = '0';
      }
      return;
    }
    var fieldName = span.getAttribute('data-entity-field');
    var entityId = popup.dataset.entityId;
    var newValue = input.value;
    var original = input.getAttribute('data-original') || '';
    // No-op: same value, no PATCH. Still close the input cleanly.
    if (newValue === original) {
      span.textContent = original;
      span.dataset.editing = '0';
      span.style.display = '';
      input.remove();
      return;
    }
    input.disabled = true;
    try {
      var res = await fetch(apiPrefix + '/' + encodeURIComponent(entityId), {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify((function () {
          var body = {};
          body[fieldName] = newValue;
          return body;
        })())
      });
      var data = res.ok ? null : (await res.json().catch(function () { return {}; }));
      if (res.ok) {
        span.textContent = newValue;
        span.dataset.editing = '0';
        span.style.display = '';
        // Update the source card so the list reflects the change.
        var card = document.querySelector('[data-entity-card="' + entityName + '"][data-entity-id="' + entityId.replace(/"/g, '\\\\"') + '"]');
        if (card) {
          var cardAttrName = 'data-entity-' + fieldName;
          card.setAttribute(cardAttrName, newValue);
        }
        input.remove();
        if (typeof window.tidyToast === 'function') {
          window.tidyToast('Saved', 'success');
        }
      } else {
        if (typeof window.tidyToast === 'function') {
          window.tidyToast((data && (data.message || data.error)) || 'Save failed', 'error');
        }
        input.disabled = false;
        input.focus();
      }
    } catch (err) {
      if (typeof window.tidyToast === 'function') {
        window.tidyToast('Network error', 'error');
      }
      input.disabled = false;
      input.focus();
    }
  }
  function cancelInlineEdit(input) {
    // Mark the input as cancelled BEFORE removing it. The blur
    // handler fires when we remove the input from the DOM (the
    // input loses focus), and the blur handler would otherwise
    // commit the typed value. Setting a flag tells commitInlineEdit
    // to bail.
    input.dataset.cancelled = '1';
    var span = input.previousElementSibling;
    if (span && span.hasAttribute('data-entity-field')) {
      span.dataset.editing = '0';
      span.style.display = '';
    }
    input.remove();
  }
  document.addEventListener('click', function (ev) {
    var span = ev.target.closest('[data-entity-field]');
    if (span && !span.querySelector('input, textarea')) {
      startInlineEdit(span);
    }
  });
  document.addEventListener('blur', function (ev) {
    if (ev.target.classList && ev.target.classList.contains('entity-popup-inline-input')) {
      commitInlineEdit(ev.target);
    }
  }, true);
  document.addEventListener('keydown', function (ev) {
    if (ev.target.classList && ev.target.classList.contains('entity-popup-inline-input')) {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        cancelInlineEdit(ev.target);
      } else if (ev.key === 'Enter' && ev.target.tagName !== 'TEXTAREA') {
        ev.preventDefault();
        ev.target.blur();
      }
    }
  });

  // ----- Activate on initial URL query param -----
  var initial = getQueryParam();
  if (initial) {
    if (initial === 'new') {
      openCreatePopup();
    } else {
      var initialCard = document.querySelector('[data-entity-card="' + entityName + '"][data-entity-id="' + initial.replace(/"/g, '\\\\"') + '"]');
      if (initialCard) {
        openPopup(initialCard, false);
      } else {
        // The card isn't on this page (e.g. opened from a deep link
        // in a different filter view). Fall back to a generic
        // "unknown entity" view in the popup. The page can
        // override this by listening for the data-entity-popup-open
        // event.
        var viewBody = popup.querySelector('[data-entity-popup-body="view"]');
        if (viewBody) viewBody.hidden = false;
        popup.hidden = false;
        popup.setAttribute('aria-hidden', 'false');
      }
    }
  }

  // Expose open/close on the popup element so the page can call
  // them from its own handlers (e.g. after creating a new entity
  // and getting the ID back, open the popup for the new entity).
  popup.openPopup = openPopup;
  popup.openCreatePopup = openCreatePopup;
  popup.closePopup = closePopup;
})();
</script>`;
}

// ---------------------------------------------------------------------------
// Form-parity helpers (NAV-RESTRUCTURE PR 3, 2026-08-12).
//
// The "new profile" form is the canonical form layout. The user wants
// every popup (create + view, customers + profiles + buildings + bids +
// invoices) to use the same structure: a purple-pill name at the top,
// label + value + optional suffix rows separated by hairlines, an
// optional sub-section (with its own border-top), and a footer with
// the action buttons.
//
// These helpers produce HTML that uses the .form-grid / .form-row /
// .form-name CSS that lives in page.ts. Locked here so the
// structural contract is consistent across all subsequent popup
// refactors.
// ---------------------------------------------------------------------------

export type FieldRowOpts = {
  /** Field id (e.g. "name", "email"). Becomes data-entity-field on the
   *  value span + the form input's name. */
  field: string;
  /** Display label (e.g. "Name", "Email"). Empty string hides the label. */
  label: string;
  /** Display value for view mode. Ignored in create mode. */
  value?: string;
  /** Default value for create mode (placeholder if no value). */
  defaultValue?: string;
  /** Trailing suffix (e.g. "$/hr", "%", "¢/sqft"). */
  suffix?: string;
  /** Input type for create mode. Default 'text'. */
  inputType?: 'text' | 'email' | 'tel' | 'url' | 'number' | 'textarea';
  /** Placeholder for create mode. */
  placeholder?: string;
  /** Max length for the input. */
  maxLength?: number;
  /** Whether the field is required. Default false. */
  required?: boolean;
};

/** One form row. The view-mode span carries data-entity-field so
 *  the shared script's inline-edit handler can find it on click. */
export function renderEntityFieldRow(opts: FieldRowOpts): string {
  const suffix = opts.suffix ? `<span class="form-suffix">${escape(opts.suffix)}</span>` : '';
  const label = opts.label
    ? `<span class="form-label">${escape(opts.label)}</span>`
    : '<span></span>';

  // View-mode span (no input — the shared script swaps it on click).
  // data-entity-field matches the convention the shared script
  // reads; the click-to-edit hydration comes for free.
  const viewMode = `
    <span class="form-value" data-entity-field="${escape(opts.field)}" data-popup="${escape(opts.field)}" tabindex="0">${escape(opts.value ?? '')}</span>
  `;
  // Create-mode input. Same field name, type from opts.
  const inputType = opts.inputType ?? 'text';
  const createMode = inputType === 'textarea'
    ? `<textarea class="form-textarea" name="${escape(opts.field)}"${opts.placeholder ? ` placeholder="${escape(opts.placeholder)}"` : ''}${opts.maxLength ? ` maxlength="${opts.maxLength}"` : ''}${opts.required ? ' required' : ''}>${escape(opts.defaultValue ?? '')}</textarea>`
    : `<input class="form-input" type="${inputType}" name="${escape(opts.field)}" value="${escape(opts.defaultValue ?? '')}"${opts.placeholder ? ` placeholder="${escape(opts.placeholder)}"` : ''}${opts.maxLength ? ` maxlength="${opts.maxLength}"` : ''}${opts.required ? ' required' : ''} />`;

  return `
    <div class="form-row" data-form-field="${escape(opts.field)}">
      ${label}
      <div data-form-mode="view">${viewMode}</div>
      <div data-form-mode="create" hidden>${createMode}</div>
      ${suffix}
    </div>
  `;
}

/** The purple-pill name/title at the top of a form. In view mode
 *  it's a static div; in create mode it's an input. The form
 *  name in view mode is also the popup title (data-popup="name"
 *  matches the legacy data-entity-field="name" slot). */
export function renderEntityNameField(opts: { value?: string; defaultValue?: string; placeholder?: string; maxLength?: number; required?: boolean; }): string {
  const viewMode = `<div class="form-name-static" data-entity-field="name" data-popup="name">${escape(opts.value ?? '')}</div>`;
  const createMode = `<input class="form-name" type="text" name="name" value="${escape(opts.defaultValue ?? '')}"${opts.placeholder ? ` placeholder="${escape(opts.placeholder)}"` : ''}${opts.maxLength ? ` maxlength="${opts.maxLength}"` : ''}${opts.required ? ' required' : ''} />`;
  return `
    <div data-form-mode="view">${viewMode}</div>
    <div data-form-mode="create" hidden>${createMode}</div>
  `;
}

/** A form-section block (sub-block with its own border-top, label,
 *  hint, and content). Used for things like the productivity
 *  sub-grid on the profile form. */
export function renderEntityFormSection(opts: { label?: string; hint?: string; content: string; }): string {
  const label = opts.label ? `<div class="form-section-label">${escape(opts.label)}</div>` : '';
  const hint = opts.hint ? `<div class="form-section-hint">${escape(opts.hint)}</div>` : '';
  return `
    <div class="form-section">
      ${label}
      ${hint}
      ${opts.content}
    </div>
  `;
}