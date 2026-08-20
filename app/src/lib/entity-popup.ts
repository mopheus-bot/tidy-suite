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
  /** Optional data-* attrs to render on the popup's root element
   *  (the dialog wrapper). Per-entity flags the popup JS needs
   *  to render (e.g. v2 M3.5 Task #6 — photos_required). Values
   *  are coerced to strings. */
  rootAttrs?: Record<string, string>;
  /** Render the popup body. Called with (mode, entity) where
   *  entity is null in create mode and a record of data-attrs in
   *  view mode. The page's renderer is responsible for the HTML
   *  structure of each field. */
  renderBody: (opts: { mode: 'view' | 'create'; entity: Record<string, string> | null }) => string;
  /** Render the popup action buttons (footer). Called with (mode,
   *  entity). The page's renderer is responsible for the buttons. */
  renderActions?: (opts: { mode: 'view' | 'create'; entity: Record<string, string> | null }) => string;
  /** Field name + transform map for the inline-edit PATCH body.
   *  Maps the form's data-entity-field name to the API's field
   *  name. Without this map, the PATCH body uses the form field
   *  name verbatim (which is correct when the form fields match
   *  the API — e.g. customers/prospects). For entities like
   *  price profiles where the form uses display-friendly names
   *  ("wage") but the API uses technical names
   *  ("wagePerHourCents"), the map is required for the inline
   *  edit to persist anything.
   *
   *  The transform function takes the form-side value (e.g.
   *  "22.50" for wage in dollars) and returns the API-side value
   *  (e.g. 2250 for wagePerHourCents in cents). If the value
   *  can't be parsed, the patch is aborted (returns null) so the
   *  server never receives a half-converted body. */
  fieldMap?: Record<string, { apiField: string; transform?: (formValue: string) => unknown }>;
  /** Optional URL (or URL builder) the shared script fetches when
   *  the popup opens in VIEW mode (NOT in create mode — create
   *  has no entity id yet). The response is JSON-parsed and
   *  stashed on `popup.dataset.customData` as a JSON string +
   *  the shared script dispatches `entity-popup-custom-data` on
   *  the DOCUMENT with `detail = { entityId, data }`. Inline
   *  scripts (e.g. the H7c.3b portal-access toggle) can listen
   *  for the event to populate bespoke UI without doing their
   *  own fetch. The fetch happens in parallel with the popup's
   *  open animation; the bespoke UI should start hidden + unhide
   *  on the event (or on the data being non-empty).
   *
   *  Why a URL (not a callback): the shared script is rendered
   *  as a `<script>` tag — closures can't cross the server-to-
   *  client boundary. A URL is serializable. The page author
   *  hard-codes the URL; the user can't inject one.
   *
   *  Why the function variant: the URL may need the entity id
   *  (e.g. `/api/customers/<id>/portal-access`). The shared
   *  script calls the function with `{ entityId }` to get the
   *  final URL. A static string is allowed for cases where the
   *  data is per-popup (not per-entity).
   *
   *  Failure mode: if the fetch errors or returns non-2xx, the
   *  shared script sets `popup.dataset.customDataError = '1'`
   *  and dispatches `entity-popup-custom-data-error` with
   *  `detail = { entityId, error }`. The bespoke UI stays
   *  hidden (the page author can show an error state if it
   *  wants). */
  customDataUrl?: string | ((opts: { entityId: string }) => string);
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
  // Render the per-entity root attrs (data-popup-feature-* flags).
  // The popup JS reads these via querySelector to know which
  // optional sections to show + how to render them.
  const rootAttrStr = config.rootAttrs
    ? Object.entries(config.rootAttrs)
        .map(([k, v]) => ` ${escape(k)}="${escape(String(v))}"`)
        .join('')
    : '';
  return `
<div class="entity-popup" id="${id}" data-entity-popup="${escape(config.entityName)}" data-entity-query-param="${escape(queryParam)}" aria-hidden="true" role="dialog" aria-modal="true" aria-labelledby="${id}Title" hidden${rootAttrStr}>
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
 * Returns the raw CSS string for the popup (NOT wrapped in a
 * <style> tag). The caller is responsible for putting the output
 * inside a <style> block:
 *
 *   - page.ts includes it in PAGE_CSS, which is wrapped in
 *     <style>${PAGE_CSS}</style> by the page shell. EVERY page
 *     that uses renderShell gets the popup styles for free.
 *   - Do NOT call this from a route's body template literal —
 *     it will render as visible text on the page. (This was the
 *     v0.12.15 bug: four route files were dumping
 *     `${entityPopupCss()}` into the body and the user saw the
 *     CSS as a giant block of text on the pipeline page.)
 *
 * Idempotent — the CSS is the same for every entity type; the
 * per-entity styling is via the data-entity-popup="<name>"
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
  max-width: 720px;
  max-height: calc(100vh - 48px);
  max-height: calc(100dvh - 48px);
  overflow-y: auto;
  background: var(--paper);
  color: var(--ink);
  border-radius: 16px;
  border: 1px solid color-mix(in srgb, var(--primary) 30%, transparent);
  /* v0.12.20 (2026-08-12) — extra bottom padding so the
     form-footer's padding-bottom: 32px has somewhere to land.
     Layout: content -> spacing -> footer -> spacing -> bottom.
     40px on the bottom + 32px inside the form-footer = 72px
     between the last button and the card's bottom edge. */
  padding: 32px 40px 40px;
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
/* v0.12.19 (2026-08-12) — per-entity card widths. The bid
   popup has 9-10 form rows + a Pricing section + a footer with
   4-8 action buttons. At the default 720px max-width the popup
   scrolls vertically on most laptops (1080p) and the rows are
   cramped horizontally. Bumping the bid popup to 960px gives
   the rows breathing room and keeps the popup under a single
   viewport on most desktop screens. Other popups (prospects,
   customers, schedule, etc.) stay at 720px — they have fewer
   rows and look fine at the default width. */
[data-entity-popup="bid"] .entity-popup-card {
  max-width: 960px;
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
  color: #4a4458;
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
  // fieldMap is JSON-serializable, but the transform functions are
  // not (closures). We pre-stringify the data and rehydrate it
  // inside the script so the transformer closures can be defined
  // inline. Each transform is keyed by form-field-name and the
  // function body is serialized as a string + eval'd inside the
  // script. The page never gets to inject arbitrary code here —
  // the fieldMap is hard-coded by the page author, not user input.
  // (We could push the transforms to a shared registry if we end
  // up with more than 2-3 entities that need them; v1 just inlines.)
  const fieldMapSerial: Record<string, { apiField: string; transformSrc: string | null }> = {};
  if (config.fieldMap) {
    for (const formField of Object.keys(config.fieldMap)) {
      const entry = config.fieldMap[formField];
      if (!entry) continue;
      fieldMapSerial[formField] = {
        apiField: entry.apiField,
        transformSrc: entry.transform ? entry.transform.toString() : null,
      };
    }
  }
  // v2 M2+ H7d.1 (2026-08-16) — entity-popup customDataUrl
  // support. The customDataUrl is a string (or a function that
  // returns a string). We can't serialize a closure, so the
  // function variant is serialized as a string + eval'd inside
  // the script (the fieldMap pattern). The page author hard-codes
  // the function; the user can't inject one.
  let customDataUrlSerial: string | { fnSrc: string } | null = null;
  if (config.customDataUrl) {
    if (typeof config.customDataUrl === 'string') {
      customDataUrlSerial = config.customDataUrl;
    } else {
      customDataUrlSerial = { fnSrc: config.customDataUrl.toString() };
    }
  }
  // The JS is wrapped in a <script> tag so the browser executes it.
  // See the comment on the function above.
  return `<script>
(function () {
  var entityName = ${JSON.stringify(entityName)};
  var queryParam = ${JSON.stringify(queryParam)};
  var apiPrefix = ${JSON.stringify(apiPrefix)};
  var updateUrl = ${JSON.stringify(updateUrl)};
  var fieldMapSerial = ${JSON.stringify(fieldMapSerial)};
  // Rehydrate transform functions from their source. The keys are
  // hard-coded by the page author, so the eval'd code is trusted.
  var fieldMap = {};
  Object.keys(fieldMapSerial).forEach(function (k) {
    var e = fieldMapSerial[k];
    fieldMap[k] = { apiField: e.apiField, transform: e.transformSrc ? eval('(' + e.transformSrc + ')') : null };
  });
  // v2 M2+ H7d.1 (2026-08-16) — Rehydrate the customDataUrl
  // function (if it was a function). String variants are used
  // as-is.
  var customDataUrlSerial = ${JSON.stringify(customDataUrlSerial)};
  var customDataUrlFn = null;
  if (customDataUrlSerial) {
    if (typeof customDataUrlSerial === 'string') {
      customDataUrlFn = function () { return customDataUrlSerial; };
    } else if (customDataUrlSerial.fnSrc) {
      try { customDataUrlFn = eval('(' + customDataUrlSerial.fnSrc + ')'); } catch (e) { customDataUrlFn = null; }
    }
  }
  // The fetch + stash logic. Called from openPopup. The fetch
  // is fire-and-forget (the popup opens immediately; the
  // bespoke UI unhides on the event).
  function fetchCustomData(entityId) {
    if (!customDataUrlFn) return;
    var url;
    try { url = customDataUrlFn({ entityId: entityId }); } catch (e) { return; }
    if (!url) return;
    fetch(url, { credentials: 'same-origin', headers: { 'Accept': 'application/json' } })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(function (data) {
        popup.dataset.customData = JSON.stringify(data || {});
        try {
          document.dispatchEvent(new CustomEvent('entity-popup-custom-data', { detail: { entityId: entityId, data: data || {} } }));
        } catch (e) { /* CustomEvent missing; not a real concern. */ }
      })
      .catch(function (err) {
        popup.dataset.customDataError = '1';
        try {
          document.dispatchEvent(new CustomEvent('entity-popup-custom-data-error', { detail: { entityId: entityId, error: String(err) } }));
        } catch (e) { /* ignore */ }
      });
  }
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

  // Read the entity with the FORM's camelCase field names as the
  // keys. HTML attribute names are case-insensitive — the DOM
  // lowercases them — so card.getAttribute on a camelCase data
  // attribute (e.g. "data-entity-buildingId") still returns the
  // value, but the underlying attr.name is lowercased to
  // "data-entity-buildingid". The naive readEntityFromCard above
  // stores the value under the lowercased key, which then fails
  // the lookup entity["buildingId"] (camelCase, used by the
  // form's data-entity-field spans). Fix: walk the form's view-
  // mode body's data-entity-field names (which the renderEntity
  // helpers keep in their original camelCase) and re-key the
  // entity with the camelCase names. This way the page's HTML
  // can use either casing for its data-entity-* attrs and the
  // shared hydration always finds the value.
  function readEntityFromCardWithForm() {
    var card = popup._lastCard;
    if (!card) return {};
    var entity = readEntityFromCard(card);
    var viewBody = popup.querySelector('[data-entity-popup-body="view"]');
    if (!viewBody) return entity;
    var lcToOrig = {};
    viewBody.querySelectorAll('[data-entity-field]').forEach(function (el) {
      var name = el.getAttribute('data-entity-field');
      if (name) lcToOrig[name.toLowerCase()] = name;
    });
    var fixed = { id: entity.id };
    Object.keys(entity).forEach(function (k) {
      var orig = lcToOrig[k.toLowerCase()] || k;
      fixed[orig] = entity[k];
    });
    return fixed;
  }

  // ----- Open / close -----
  function openPopup(card, pushUrl) {
    // Stash the card so the entity-reading helper can find it.
    popup._lastCard = card;
    var entity = readEntityFromCardWithForm();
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
    // v2 M2+ H7d.1 (2026-08-16) — Fire-and-forget the customData
    // fetch (if a customDataUrl is configured). The bespoke UI
    // listens for the 'entity-popup-custom-data' document event
    // (dispatched by fetchCustomData above on success) or the
    // '-error' variant. No 50ms setTimeout dance — the event
    // IS the synchronization point.
    fetchCustomData(entity.id);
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
    // Numeric fields get inputmode=decimal on mobile so the user
    // gets the number pad. The fieldMap carries the wire type, but
    // the inline edit only sees the field name — so we use a
    // hand-rolled heuristic. Add a field here when a new entity
    // gets a numeric field that should be inline-edited.
    var numericFields = {
      wage: 1, overhead: 1, profit: 1, consumables: 1,
      sqft: 1, numRooms: 1, visitsPerMonth: 1, rate: 1, hours: 1,
    };
    var isNumeric = !isTextarea && !isName && numericFields[fieldName] === 1;
    var input;
    if (isTextarea) {
      input = document.createElement('textarea');
      input.rows = 3;
      input.className = 'entity-popup-inline-input entity-popup-inline-textarea form-textarea';
      // Textarea fields (notes, description) have a 2000-char cap
      // matching the create-mode form.
      input.maxLength = 2000;
    } else if (isName) {
      input = document.createElement('input');
      input.type = 'text';
      input.className = 'entity-popup-inline-input form-name';
    } else if (isNumeric) {
      input = document.createElement('input');
      input.type = 'text';
      input.inputMode = 'decimal';
      input.className = 'entity-popup-inline-input form-input';
    } else {
      input = document.createElement('input');
      input.type = 'text';
      input.className = 'entity-popup-inline-input form-input';
    }
    input.value = original;
    input.setAttribute('data-original', original);
    input.setAttribute('data-entity-input-for', fieldName);
    // Match the create-mode maxlength for the common fields so the
    // user can't exceed the API cap. The fieldMap / API returns a
    // 400 if exceeded — a soft client-side cap is friendlier.
    var maxLengthByField = {
      name: 200, contactName: 200, contactEmail: 200, contactPhone: 50,
      address: 500, notes: 2000, description: 2000,
      wage: 8, overhead: 4, profit: 4, consumables: 8,
      sqft: 9, numRooms: 6, visitsPerMonth: 4, rate: 6, hours: 6,
    };
    if (maxLengthByField[fieldName]) input.maxLength = maxLengthByField[fieldName];
    // Apply the right autocomplete hint so password managers and
    // mobile keyboards work correctly.
    if (fieldName === 'contactEmail' || /email/i.test(fieldName)) input.autocomplete = 'email';
    else if (fieldName === 'contactPhone' || /phone/i.test(fieldName)) input.autocomplete = 'tel';
    else if (fieldName === 'name') input.autocomplete = 'name';
    else if (fieldName === 'address') input.autocomplete = 'street-address';
    else input.autocomplete = 'off';
    input.placeholder = isNumeric ? '0' : 'Click to edit';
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
    // Translate the form-side field name + value to the API-side
    // (via the optional fieldMap on the config). For customers /
    // prospects the form fields already match the API, so fieldMap
    // is undefined and we PATCH { <fieldName>: newValue } verbatim.
    // For profiles the form uses "wage" (dollars) but the API uses
    // "wagePerHourCents" (cents) — the fieldMap carries the
    // translate + the transform function.
    var apiField = fieldName;
    var apiValue = newValue;
    if (typeof fieldMap === 'object' && fieldMap && fieldMap[fieldName]) {
      var entry = fieldMap[fieldName];
      apiField = entry.apiField;
      if (typeof entry.transform === 'function') {
        try {
          var transformed = entry.transform(newValue);
          // A return value of null means "abort the PATCH" (the
          // value couldn't be parsed cleanly, e.g. "abc" for a
          // number). Show the error toast and keep the input open
          // so the user can fix it.
          if (transformed === null) {
            input.disabled = false;
            input.focus();
            if (typeof window.tidyToast === 'function') {
              window.tidyToast('Invalid value for ' + (entry.apiField || fieldName), 'error');
            }
            return;
          }
          apiValue = transformed;
        } catch (err) {
          input.disabled = false;
          input.focus();
          if (typeof window.tidyToast === 'function') {
            window.tidyToast('Invalid value for ' + (entry.apiField || fieldName), 'error');
          }
          return;
        }
      }
    }
    input.disabled = true;
    try {
      var res = await fetch(apiPrefix + '/' + encodeURIComponent(entityId), {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify((function () {
          var body = {};
          body[apiField] = apiValue;
          return body;
        })())
      });
      var data = res.ok ? null : (await res.json().catch(function () { return {}; }));
      if (res.ok) {
        span.textContent = newValue;
        span.dataset.editing = '0';
        span.style.display = '';
        // Update the source card so the list reflects the change.
        // Use the FORM-side field name for the card attr (the card
        // stores the display form, not the API wire value).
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
  inputType?: 'text' | 'email' | 'tel' | 'url' | 'number' | 'textarea' | 'datetime-local' | 'date' | 'time';
  /** Placeholder for create mode. */
  placeholder?: string;
  /** Max length for the input. */
  maxLength?: number;
  /** Whether the field is required. Default false. */
  required?: boolean;
  /** Override the auto-derived inputmode. Most callers should let
   *  the helper derive it from `inputType` — this is only for the
   *  cases where the field is text-shaped but the user types
   *  digits (e.g. zip code, employee ID, square footage). */
  inputMode?: 'text' | 'numeric' | 'decimal' | 'tel' | 'email' | 'url' | 'search';
  /** Override the auto-derived autocomplete hint. Most callers
   *  should let the helper derive it. */
  autoComplete?: string;
  /** Min value (number inputs only). */
  min?: number;
  /** Max value (number inputs only). */
  max?: number;
  /** Step (number inputs only). Default 'any' for type=number. */
  step?: number | 'any';
  /** Element to render the view-mode form-value as. Default 'span'.
   *  Use 'a' when the value is clickable to drill into another
   *  entity (e.g. the bid popup's Customer row links to the
   *  customer detail). The form-value still gets the same
   *  right-aligned pill styling — only the tag changes so the
   *  page's bespoke JS can set the href on click-hydration. */
  as?: 'span' | 'a';
  /** Extra class(es) to add to the view-mode form-value. Use when
   *  the field has a per-state visual the JS swaps in (e.g.
   *  the bid popup's PDF row goes "bid-pdf-ready" / "bid-pdf-missing"
   *  based on whether the PDF has been generated). The class is
   *  applied alongside .form-value — it does NOT replace it. */
  valueClass?: string;
};

/** Derive the right `inputmode` from an input type. Returns the
 *  hint that mobile keyboards should use. Falls back to 'text'. */
function deriveInputMode(inputType: FieldRowOpts['inputType']): NonNullable<FieldRowOpts['inputMode']> {
  switch (inputType) {
    case 'email':   return 'email';
    case 'tel':     return 'tel';
    case 'url':     return 'url';
    case 'number':  return 'decimal';
    default:        return 'text';
  }
}

/** Derive a sensible `autocomplete` hint from the field name +
 *  type. Returns the empty string when there's no good hint. */
function deriveAutoComplete(field: string, inputType: FieldRowOpts['inputType']): string {
  const f = field.toLowerCase();
  if (inputType === 'email' || f === 'email' || f.includes('email')) return 'email';
  if (inputType === 'tel' || f === 'phone' || f.includes('phone')) return 'tel';
  if (f === 'name' || f === 'contactname' || f.endsWith('name')) return 'name';
  if (f === 'address' || f.endsWith('address')) return 'street-address';
  if (f === 'city') return 'address-level2';
  if (f === 'state' || f === 'region') return 'address-level1';
  if (f === 'zip' || f === 'zipcode' || f === 'postal') return 'postal-code';
  if (f === 'country') return 'country-name';
  if (f === 'company' || f === 'organization') return 'organization';
  if (f === 'notes' || f === 'description' || f === 'comment') return 'off';
  return 'off';
}

/** One form row. The view-mode span carries data-entity-field so
 *  the shared script's inline-edit handler can find it on click.
 *  v0.12.19 (2026-08-12): the suffix is rendered INSIDE the
 *  form-mode view + create divs (and BEFORE the value), so the
 *  value is the rightmost item in the row. Previously the suffix
 *  was a sibling of the form-mode divs — that placed the value
 *  in the middle of the row with the suffix to its right, which
 *  read as "22.50 $/hr" (suffix after value) and put the data
 *  in the middle instead of fully on the right. With the suffix
 *  inline, the row reads as "Wage: $/hr 22.50" (suffix unit
 *  first, value last) — the user data is fully right-bound,
 *  matching the dashboard / prospects / schedule popups. */
export function renderEntityFieldRow(opts: FieldRowOpts): string {
  const suffix = opts.suffix ? `<span class="form-suffix">${escape(opts.suffix)}</span>` : '';
  const label = opts.label
    ? `<span class="form-label">${escape(opts.label)}</span>`
    : '<span></span>';

  // View-mode element (no input — the shared script swaps it on click
  // for editable rows, or the page's bespoke JS keeps it as a link
  // for clickable rows). data-entity-field matches the convention
  // the shared script reads; the click-to-edit hydration comes for
  // free on text fields. Suffix appears FIRST so the value is the
  // rightmost item in the row.
  //
  // The default tag is <span> (the form-parity standard). Pages
  // that want the value to be a clickable link (e.g. the bid popup's
  // Customer row, which drills into the customer detail page) pass
  // `as: 'a'` so the helper renders <a> instead. The page's JS then
  // sets the href on open-hydration.
  //
  // `valueClass` is appended alongside .form-value for fields whose
  // visual changes per state (the bid popup's PDF row goes
  // `.form-value.bid-pdf-ready` / `.form-value.bid-pdf-missing`
  // depending on whether the PDF has been generated). The class
  // is added to the element, NOT replacing .form-value — the
  // right-aligned pill styling is preserved.
  const viewTag = opts.as === 'a' ? 'a' : 'span';
  const viewValueClass = `form-value${opts.valueClass ? ' ' + escape(opts.valueClass) : ''}`;
  const viewValueAttrs = viewTag === 'a' ? ' href="#"' : '';
  const viewMode = `
    ${suffix}
    <${viewTag} class="${viewValueClass}" data-entity-field="${escape(opts.field)}" data-popup="${escape(opts.field)}"${viewValueAttrs} tabindex="0">${escape(opts.value ?? '')}</${viewTag}>
  `;
  // Create-mode input. Same field name, type from opts. Suffix
  // mirrors the view-mode order so the input keeps its left-side
  // unit label as the value grows.
  const inputType = opts.inputType ?? 'text';
  const inputMode = opts.inputMode ?? deriveInputMode(inputType);
  const autoComplete = opts.autoComplete ?? deriveAutoComplete(opts.field, inputType);
  const acAttr = autoComplete ? ` autocomplete="${autoComplete}"` : ' autocomplete="off"';
  const imAttr = inputMode ? ` inputmode="${inputMode}"` : '';
  const numAttrs = inputType === 'number'
    ? `${opts.min !== undefined ? ` min="${opts.min}"` : ''}${opts.max !== undefined ? ` max="${opts.max}"` : ''}${opts.step !== undefined ? ` step="${opts.step}"` : ` step="any"`}`
    : '';
  const createInput = inputType === 'textarea'
    ? `<textarea class="form-textarea" name="${escape(opts.field)}"${opts.placeholder ? ` placeholder="${escape(opts.placeholder)}"` : ''}${opts.maxLength ? ` maxlength="${opts.maxLength}"` : ''}${opts.required ? ' required' : ''}${acAttr}>${escape(opts.defaultValue ?? '')}</textarea>`
    : `<input class="form-input" type="${inputType}" name="${escape(opts.field)}" value="${escape(opts.defaultValue ?? '')}"${opts.placeholder ? ` placeholder="${escape(opts.placeholder)}"` : ''}${opts.maxLength ? ` maxlength="${opts.maxLength}"` : ''}${opts.required ? ' required' : ''}${acAttr}${imAttr}${numAttrs} />`;

  return `
    <div class="form-row" data-form-field="${escape(opts.field)}">
      ${label}
      <div data-form-mode="view">${viewMode}</div>
      <div data-form-mode="create" hidden>${createInput}${suffix}</div>
    </div>
  `;
}

/** A form-row with a <select> instead of an input. Used for enum
 *  fields like prospect.source ('manual' / 'web_form' / 'referral').
 *  The view-mode span shows the current value (e.g. "web_form");
 *  the create-mode select has the same options with the current
 *  value pre-selected. Inline edit swaps the view span for a
 *  select on click; the user picks; on blur the new value PATCHes.
 *  v1 doesn't support click-to-edit on selects (the user has to
 *  open the dropdown to commit), but the data-entity-field attr
 *  is set so future infra (or the page's bespoke handler) can hook
 *  in. */
export interface SelectRowOption {
  value: string;
  label: string;
}
export function renderEntitySelectRow(opts: { field: string; label: string; options: SelectRowOption[]; value?: string; defaultValue?: string; required?: boolean; }): string {
  const value = opts.value ?? '';
  const viewMode = `<span class="form-value" data-entity-field="${escape(opts.field)}" data-popup="${escape(opts.field)}" tabindex="0">${escape(value)}</span>`;
  const defaultValue = opts.defaultValue ?? value;
  const optionsHtml = opts.options.map((o) => {
    const selected = o.value === defaultValue;
    return `<option value="${escape(o.value)}"${selected ? ' selected' : ''}>${escape(o.label)}</option>`;
  }).join('');
  const createMode = `<select class="form-select" name="${escape(opts.field)}"${opts.required ? ' required' : ''}>${optionsHtml}</select>`;
  return `
    <div class="form-row" data-form-field="${escape(opts.field)}">
      <span class="form-label">${escape(opts.label)}</span>
      <div data-form-mode="view">${viewMode}</div>
      <div data-form-mode="create" hidden>${createMode}</div>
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