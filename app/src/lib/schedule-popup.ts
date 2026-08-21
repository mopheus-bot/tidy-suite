/**
 * Schedule entry popup — shared between Customers > Schedule and
 * Team > Dispatch.
 *
 * Per archive/IA-V3.md §9.5 PR-C (2026-08-14), the V2 `/app/team/schedule`
 * page is split into two V3 surfaces:
 *   - `/app/customers/schedule` (when visits happen, day-grouped)
 *   - `/app/team/dispatch` (which crew is assigned, crew-grouped)
 *
 * Both surfaces render the same data (`schedule_entries` rows) and
 * both open the same entry detail / create popup. This module is
 * the single source of truth for the popup's render + behavior, so
 * the two pages stay in lock-step.
 *
 * The popup uses the V3 popup pattern (per archive/IA-V3.md §3, §7.1):
 *   - `?entry=<id>` opens the detail popup
 *   - `?new=1` opens the create popup
 *
 * The V2 used `?scheduleEntry=<id>` (the entity name as the query
 * param). The V3 standard is the entity-neutral `entry` per
 * §7.1 — cleaner URLs, consistent with `?customer=:id`,
 * `?bid=:id`, `?invoice=:id`.
 */
import {
  renderEntityFieldRow,
  renderEntitySelectRow,
  entityPopupScript,
  type EntityPopupConfig,
} from './entity-popup';

export type ScheduleStatus =
  | 'scheduled'
  | 'in_progress'
  | 'completed'
  | 'skipped'
  | 'cancelled';

export const SCHEDULE_STATUS_OPTIONS: Array<{ value: ScheduleStatus; label: string }> = [
  { value: 'scheduled', label: 'Scheduled' },
  { value: 'in_progress', label: 'In progress' },
  { value: 'completed', label: 'Completed' },
  { value: 'skipped', label: 'Skipped' },
  { value: 'cancelled', label: 'Cancelled' },
];

export type SchedulePopupOpts = {
  /** Buildings the org can schedule a job at. */
  buildings: Array<{ id: string; name: string }>;
  /** Crew members (members.type = 'crew') the org can assign. */
  crewMembers: Array<{ id: string; name: string }>;
  /** Default start time (ms) for the new-entry form. The new entry
   *  popup seeds the start/end inputs with this. */
  defaultStartMs: number;
  /** v2 M3.5 Task #6 (2026-08-20) — per-org feature flags. The
   *  popup's JS reads these to decide whether to enforce (or
   *  soft-warn) the photo-required policy. The values come
   *  straight from `getOrgFeatures(db, org.id)`. Default: empty
   *  object (no features enforced) so the popup config remains
   *  backwards-compatible if called without the param. */
  orgFeatures?: {
    photos_required?: boolean;
    photos_required_kinds?: 'before' | 'after' | 'both';
  };
};

/**
 * The popup config used by both V3 schedule pages. Renders the
 * dialog (via `renderEntityPopup`) — the page mounts this in its
 * shell, then mounts the script (via `entityPopupScript`).
 */
export function buildScheduleEntryPopupConfig(opts: SchedulePopupOpts): EntityPopupConfig {
  const { buildings, crewMembers, defaultStartMs, orgFeatures } = opts;
  // v2 M3.5 Task #6 (2026-08-20) — encode the per-org feature
  // flags on the popup's root element so the popup JS can read
  // them via querySelector('[data-popup-feature-photos-required]').
  // The values are "1" / "0" (truthy strings — querySelector
  // returns the string, the JS coerces). The kinds flag is
  // 'before' | 'after' | 'both' (the popup JS uses this to know
  // which kinds are required).
  const photosRequired = orgFeatures?.photos_required === true;
  const photosRequiredKinds = orgFeatures?.photos_required_kinds ?? 'both';

  return {
    entityName: 'scheduleEntry',
    queryParam: 'entry',
    apiPrefix: '/api/schedule/entries',
    entityPlural: 'entries',
    supportsCreate: true,
    // The popup root carries the per-org feature flags so the
    // page-side script (schedulePopupPageScript) can read them
    // without a second API call.
    rootAttrs: {
      'data-popup-feature-photos-required': photosRequired ? '1' : '0',
      'data-popup-feature-photos-required-kinds': photosRequiredKinds,
    },
    // Datetime-local form fields produce strings like
    // "2026-08-12T11:20". The API expects ms-since-epoch.
    // Convert in the PATCH/POST body via these transforms.
    // If the conversion throws (unparseable), the shared
    // script returns null from the transform and aborts
    // the patch — the server never gets a half-converted
    // body. This is the same "no half-state" rule the
    // customers / prospects popups use.
    fieldMap: {
      startAt: {
        apiField: 'startAt',
        transform: (v: unknown) => {
          if (typeof v !== 'string' || v === '') return null;
          const t = new Date(v).getTime();
          if (!Number.isFinite(t)) return null;
          return t;
        },
      },
      endAt: {
        apiField: 'endAt',
        transform: (v: unknown) => {
          if (typeof v !== 'string' || v === '') return null;
          const t = new Date(v).getTime();
          if (!Number.isFinite(t)) return null;
          return t;
        },
      },
    },
    renderBody: ({ mode }) => {
      // formatDateTimeLocal in UTC, e.g. "2026-08-12T11:20".
      const fmtLocal = (ms: number): string => {
        const d = new Date(ms);
        const y = d.getUTCFullYear();
        const mo = String(d.getUTCMonth() + 1).padStart(2, '0');
        const da = String(d.getUTCDate()).padStart(2, '0');
        const h = String(d.getUTCHours()).padStart(2, '0');
        const mi = String(d.getUTCMinutes()).padStart(2, '0');
        return `${y}-${mo}-${da}T${h}:${mi}`;
      };

      if (mode === 'create') {
        return `
          <form class="entity-popup-create-form" id="schedule-entry-create-form" data-entity-popup-form>
            <div class="form-section">
              ${renderEntitySelectRow({
                field: 'buildingId',
                label: 'Building',
                defaultValue: buildings[0]?.id ?? '',
                required: true,
                options: buildings.map((b) => ({ value: b.id, label: b.name })),
              })}
              ${renderEntitySelectRow({
                field: 'crewUserId',
                label: 'Crew member',
                defaultValue: crewMembers[0]?.id ?? '',
                required: true,
                options: crewMembers.map((c) => ({ value: c.id, label: c.name })),
              })}
            </div>
            <div class="form-grid">
              ${renderEntityFieldRow({ field: 'startAt', label: 'Start', inputType: 'datetime-local', defaultValue: fmtLocal(defaultStartMs), required: true })}
              ${renderEntityFieldRow({ field: 'endAt', label: 'End', inputType: 'datetime-local', defaultValue: fmtLocal(defaultStartMs + 2 * 60 * 60 * 1000), required: true })}
            </div>
            <div class="form-grid">
              ${renderEntitySelectRow({
                field: 'status',
                label: 'Status',
                defaultValue: 'scheduled',
                required: true,
                options: SCHEDULE_STATUS_OPTIONS,
              })}
            </div>
            <div class="form-section">
              ${renderEntityFieldRow({ field: 'notes', label: 'Notes', inputType: 'textarea', defaultValue: '', maxLength: 2000, placeholder: 'What should the crew know?' })}
            </div>
            <!-- v2 M3.5 §12.3 / Task #12 (shipped 2026-08-20) —
                 Recurrence picker. Hidden by default; toggled by
                 the "Repeat weekly" checkbox. The JS at the bottom
                 of the popup wires the toggle + serializes the
                 picked days + weeks into the create-body via a
                 hidden <input name="recurrence">.

                 The picker's visual is a 7-button day strip
                 (Sun–Sat) + a "Weeks" number input. Defaults: the
                 first occurrence's day-of-week is pre-selected
                 (so "Mon 6am" with the toggle on = "every Mon for
                 the next 4 weeks"). -->
            <div class="form-section">
              <label class="recurring-toggle">
                <input type="checkbox" name="recurring-enabled" value="1" data-popup="recurring-toggle">
                <span class="recurring-toggle-label">Repeat weekly</span>
              </label>
              <div class="recurring-options" data-popup="recurring-options" hidden>
                <div class="recurring-days" role="group" aria-label="Days of week">
                  ${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((label, dow) => `
                    <button type="button" class="recurring-day-btn" data-dow="${dow}" aria-pressed="false">${label}</button>
                  `).join('')}
                </div>
                <div class="recurring-weeks">
                  <label class="form-label">Repeat for</label>
                  <input type="number" name="recurring-weeks" min="1" max="8" value="4" class="form-input recurring-weeks-input" data-popup="recurring-weeks">
                  <span class="form-suffix">weeks</span>
                </div>
                <p class="recurring-help muted" data-popup="recurring-help" style="margin:8px 0 0;font-size:12px;color:#4a4458;">
                  Creates entries for the next <span data-popup="recurring-weeks-preview">4</span> week(s) on the selected days.
                </p>
              </div>
              <input type="hidden" name="recurrence" value="" data-popup="recurrence-hidden">
            </div>
            <div class="form-footer">
              <div class="form-footer-right">
                <button type="button" class="btn btn-ghost" data-entity-popup-close>Cancel</button>
                <button type="submit" class="btn btn-primary" id="schedule-entry-submit">Create entry</button>
              </div>
            </div>
          </form>
        `;
      }

      // View mode. The form-parity helpers render BOTH the
      // view-mode span and the create-mode input/select for
      // each row; the shared script shows the right one based
      // on the popup's mode. For schedule entries the building
      // + crew are display-name spans (the IDs aren't useful
      // to operators), so the popup's JS swaps the ID for
      // the name on open. The data-entity-* attrs on the
      // source card carry the IDs AND the names so the JS has
      // both.
      return `
        <div class="schedule-entry-popup-header">
          <div class="schedule-entry-popup-when" data-popup="when">—</div>
          <div class="schedule-entry-popup-status-wrap">
            <span class="schedule-entry-popup-status" data-popup="status-pill"></span>
            <!-- v2 M3.5 §1.7 Task #7 — Maps handoff (2026-08-20).
                 Link in the popup header. Click → fetch
                 /api/schedule/route?crewUserId=...&date=YYYY-MM-DD
                 and open the URL in a new tab. Hidden until the
                 entry popup JS hydrates it (it needs the entry
                 id + the date — both come from data-popup-* attrs
                 on the source card / the page's __scheduleDate).
                 The text is "🗺️ Start route" on the dispatch view
                 + "Open in Maps" on the customer view (per §1.7
                 the customer's view doesn't have a Start route
                 button — but they DO see the address + can open
                 Maps for a single building from the link). -->
            <a class="schedule-entry-popup-maps-link" href="#" data-popup="maps-link" hidden>🗺️ Start route</a>
          </div>
        </div>
        <div class="form-grid">
          ${renderEntityFieldRow({ field: 'buildingId', label: 'Building', value: '' })}
          ${renderEntityFieldRow({ field: 'crewUserId', label: 'Crew member', value: '' })}
          ${renderEntityFieldRow({ field: 'startAt', label: 'Start', inputType: 'datetime-local', value: '' })}
          ${renderEntityFieldRow({ field: 'endAt', label: 'End', inputType: 'datetime-local', value: '' })}
          ${renderEntitySelectRow({
            field: 'status',
            label: 'Status',
            value: '',
            options: SCHEDULE_STATUS_OPTIONS,
          })}
        </div>
        <div class="form-section">
          ${renderEntityFieldRow({ field: 'notes', label: 'Notes', inputType: 'textarea', value: '' })}
        </div>
        <div class="form-section">
          <label class="form-label">Photos</label>
          <p class="form-help" data-popup="photos-help" style="margin:0 0 8px 0;font-size:12px;color:var(--ink-3);">Capture a "before" + "after" photo for proof-of-work. Photos are optional by default.</p>
          <div class="schedule-entry-photos" data-popup="photos">
            <div class="schedule-entry-photos-section" data-popup-section="before">
              <div class="schedule-entry-photos-row">
                <div class="schedule-entry-photos-label">Before</div>
                <div class="schedule-entry-photos-count" data-popup="photos-count-before">0/1</div>
              </div>
              <div class="schedule-entry-photos-grid" data-popup="photos-grid-before"></div>
              <div class="schedule-entry-photos-actions">
                <button type="button" class="btn btn-ghost btn-sm" data-popup-action="capture" data-photo-kind="before" data-photo-source="camera">📷 Take before</button>
                <button type="button" class="btn btn-ghost btn-sm" data-popup-action="capture" data-photo-kind="before" data-photo-source="file">📁 Upload file</button>
              </div>
            </div>
            <div class="schedule-entry-photos-section" data-popup-section="after">
              <div class="schedule-entry-photos-row">
                <div class="schedule-entry-photos-label">After</div>
                <div class="schedule-entry-photos-count" data-popup="photos-count-after">0/1</div>
              </div>
              <div class="schedule-entry-photos-grid" data-popup="photos-grid-after"></div>
              <div class="schedule-entry-photos-actions">
                <button type="button" class="btn btn-ghost btn-sm" data-popup-action="capture" data-photo-kind="after" data-photo-source="camera">📷 Take after</button>
                <button type="button" class="btn btn-ghost btn-sm" data-popup-action="capture" data-photo-kind="after" data-photo-source="file">📁 Upload file</button>
              </div>
            </div>
            <div class="schedule-entry-photos-warning" data-popup="photos-warning" hidden></div>
            <!-- Hidden file input used by the file picker capture flow. -->
            <input type="file" accept="image/jpeg,image/png,image/heic,image/heif,image/webp" capture="environment" hidden data-popup="file-input">
          </div>
        </div>
        <div class="form-footer">
          <div class="schedule-entry-popup-meta" data-popup="meta"></div>
          <div class="form-footer-right">
            <button class="btn btn-ghost" type="button" data-action="schedule-delete" style="color:var(--danger);">Cancel entry</button>
            <button class="btn btn-ghost" type="button" data-entity-popup-close>Done</button>
          </div>
        </div>
      `;
    },
    renderActions: () => '',
  };
}

/**
 * The shared popup script — the dialog open/close + inline-edit
 * infra. The two V3 pages import this verbatim. Page-side
 * hydration (status pill colors, ID-to-name swap, delete handler)
 * lives in `schedulePopupPageScript` below.
 */
export function schedulePopupScript(): string {
  return entityPopupScript({
    entityName: 'scheduleEntry',
    queryParam: 'entry',
    apiPrefix: '/api/schedule/entries',
    entityPlural: 'entries',
    supportsCreate: true,
    fieldMap: {
      startAt: {
        apiField: 'startAt',
        transform: (v: unknown) => {
          if (typeof v !== 'string' || v === '') return null;
          const t = new Date(v).getTime();
          if (!Number.isFinite(t)) return null;
          return t;
        },
      },
      endAt: {
        apiField: 'endAt',
        transform: (v: unknown) => {
          if (typeof v !== 'string' || v === '') return null;
          const t = new Date(v).getTime();
          if (!Number.isFinite(t)) return null;
          return t;
        },
      },
    },
    // The script only reads entityName/queryParam/apiPrefix/
    // entityPlural/supportsCreate/fieldMap — the render fields
    // are required by EntityPopupConfig but unused here. The
    // dummies satisfy the type without leaking unused closures
    // into the inline script.
    renderBody: () => '',
    renderActions: () => '',
  } as EntityPopupConfig);
}

/**
 * Page-side hydration for the schedule entry popup.
 *
 * The shared entity-popup script handles the open/close, URL
 * state, inline-edit (click [data-entity-field] -> input -> blur
 * -> PATCH /api/schedule/entries/:id), and the create form submit
 * hook. This page-side script hydrates the bespoke bits: the
 * "When" header, the status pill (color + label), the
 * building/crew ID-to-name swap, the meta footer, and the
 * delete action.
 *
 * `targetPath` is the path the create-success and delete-success
 * reloads land on. Both pages are week-views with the same
 * entry-point shape, so this script works for both.
 */
export function schedulePopupPageScript(opts: {
  /** Path the page lives at (e.g. '/app/customers/schedule').
   *  Used in the create-success redirect so the new entry opens
   *  its detail popup on the same page. */
  targetPath: string;
}): string {
  const { targetPath } = opts;
  return `
    <script>
      (function () {
        // ---------------------------------------------------------------
        // Schedule-specific popup bits.
        //
        // The shared entity-popup script handles the open/close,
        // URL state, inline-edit (click [data-entity-field] -> input
        // -> blur -> PATCH /api/schedule/entries/:id), and the
        // create form submit hook. This page-side script hydrates
        // the bespoke bits: the "When" header, the status pill
        // (color + label), the building/crew ID-to-name swap, the
        // meta footer, the create-form success handler (reload to
        // pick up server-canonical timestamps + open the popup
        // on the new entry), and the delete action.
        // ---------------------------------------------------------------
        var popup = document.getElementById('entityPopup_scheduleEntry');
        if (!popup) return;

        var STATUS_LABELS = {
          scheduled: 'Scheduled',
          in_progress: 'In progress',
          completed: 'Completed',
          skipped: 'Skipped',
          cancelled: 'Cancelled',
        };
        var STATUS_BG = {
          scheduled:    'rgba(167, 139, 250, 0.40)',
          in_progress:  'rgba(232, 184, 71, 0.40)',
          completed:    'rgba(111, 191, 115, 0.40)',
          skipped:      'rgba(0, 0, 0, 0.08)',
          cancelled:    'rgba(199, 90, 60, 0.28)',
        };
        var STATUS_FG = {
          scheduled:    '#3d1a7a',
          in_progress:  '#7A5C0F',
          completed:    '#1f5a2a',
          skipped:      'rgba(0, 0, 0, 0.78)',
          cancelled:    '#6b0000',
        };

        // Pretty-print ms-since-epoch as "11:20 AM" in UTC. The
        // week grid uses the same 24h "HH:mm" format for compactness;
        // the popup is wider and benefits from 12h + AM/PM.
        function fmtTime(ms) {
          if (!ms) return '—';
          var d = new Date(Number(ms));
          if (isNaN(d.getTime())) return '—';
          var h = d.getUTCHours();
          var m = d.getUTCMinutes();
          var ampm = h >= 12 ? 'PM' : 'AM';
          var h12 = h % 12;
          if (h12 === 0) h12 = 12;
          return h12 + ':' + (m < 10 ? '0' : '') + m + ' ' + ampm;
        }
        function fmtDayLabel(ms) {
          if (!ms) return '—';
          var d = new Date(Number(ms));
          if (isNaN(d.getTime())) return '—';
          var DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
          var MOS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
          return DAYS[d.getUTCDay()] + ' ' + MOS[d.getUTCMonth()] + ' ' + d.getUTCDate();
        }
        // Local-time datetime-local string from ms (matches
        // <input type="datetime-local"> format).
        function fmtLocal(ms) {
          if (!ms) return '';
          var d = new Date(Number(ms));
          var y = d.getUTCFullYear();
          var mo = (d.getUTCMonth() + 1);
          if (mo < 10) mo = '0' + mo;
          var da = d.getUTCDate();
          if (da < 10) da = '0' + da;
          var h = d.getUTCHours();
          if (h < 10) h = '0' + h;
          var mi = d.getUTCMinutes();
          if (mi < 10) mi = '0' + mi;
          return y + '-' + mo + '-' + da + 'T' + h + ':' + mi;
        }

        // ----- View-mode hydration (called by the shared script
        // when the popup opens for an existing entry) -----
        popup.addEventListener('entity-popup-opened', function (ev) {
          if (!ev.detail || ev.detail.mode !== 'view') return;
          var card = ev.detail.card;
          if (!card) return;
          var status = card.getAttribute('data-entity-status') || 'scheduled';
          var startMs = card.getAttribute('data-entity-startAt') || '';
          var endMs = card.getAttribute('data-entity-endAt') || '';
          var buildingName = card.getAttribute('data-entity-buildingName') || '';
          var crewName = card.getAttribute('data-entity-crewName') || '';
          var notes = card.getAttribute('data-entity-notes') || '';

          // "When" header: "Mon Aug 12 · 11:20 AM – 12:20 PM"
          var when = popup.querySelector('[data-popup="when"]');
          if (when) {
            when.textContent = fmtDayLabel(startMs) + ' · ' + fmtTime(startMs) + ' – ' + fmtTime(endMs);
          }

          // Status pill
          var statusPill = popup.querySelector('[data-popup="status-pill"]');
          if (statusPill) {
            statusPill.textContent = STATUS_LABELS[status] || status;
            statusPill.className = 'schedule-entry-popup-status ' + status;
            statusPill.style.background = STATUS_BG[status] || '';
            statusPill.style.color = STATUS_FG[status] || '';
          }

          // v2 M3.5 §1.7 Task #7 — Maps handoff link.
          // Hydrate the link with the entry's crewUserId + date,
          // then wire the click handler. The link opens the URL
          // returned by GET /api/schedule/route in a new tab.
          // Hidden by default; we reveal it only when both the
          // crewUserId + the date are present (the customer-week
          // view doesn't have a crewUserId on the card, so we
          // bail out + keep the link hidden).
          var mapsLink = popup.querySelector('[data-popup="maps-link"]');
          var crewUserId = card.getAttribute('data-entity-crewUserId') || '';
          var dateIso = (typeof window.__scheduleDate === 'string') ? window.__scheduleDate : '';
          if (mapsLink && crewUserId && dateIso) {
            mapsLink.hidden = false;
            // Re-bind on every open so a previous click's state
            // (e.g. disabled after fetch) doesn't linger.
            mapsLink.onclick = function (e) {
              e.preventDefault();
              if (mapsLink.dataset.working === '1') return;
              mapsLink.dataset.working = '1';
              var origText = mapsLink.textContent;
              mapsLink.textContent = '⏳ Opening Maps…';
              fetch('/api/schedule/route?crewUserId=' + encodeURIComponent(crewUserId) +
                    '&date=' + encodeURIComponent(dateIso), {
                credentials: 'include',
                headers: { Accept: 'application/json' },
              }).then(function (r) {
                if (r.status === 401) return { error: 'sign_in_required' };
                if (r.status === 402) return { error: 'insufficient_tier' };
                if (r.status === 404) return { error: 'no_routes' };
                return r.json().then(function (j) { return { ok: r.ok, body: j }; });
              }).then(function (res) {
                mapsLink.dataset.working = '0';
                mapsLink.textContent = origText;
                if (!res || !res.ok || !res.body || !res.body.url) {
                  if (res && res.body && res.body.hasMissingGeocode) {
                    if (typeof window.tidyToast === 'function') {
                      window.tidyToast('Some addresses are missing coordinates — geocode in progress.', 'error');
                    }
                  } else if (typeof window.tidyToast === 'function') {
                    window.tidyToast('Could not open Maps.', 'error');
                  }
                  return;
                }
                window.open(res.body.url, '_blank', 'noopener,noreferrer');
              }).catch(function () {
                mapsLink.dataset.working = '0';
                mapsLink.textContent = origText;
                if (typeof window.tidyToast === 'function') {
                  window.tidyToast('Network error — could not open Maps.', 'error');
                }
              });
              return false;
            };
          }

          // The form-parity helpers render [data-entity-field]
          // spans; the shared script already sets the textContent
          // to the raw data-entity-* attr value. We need to swap
          // the IDs for human names + format the datetime values
          // + pretty-print the status enum.
          var bId = popup.querySelector('[data-entity-field="buildingId"]');
          if (bId) bId.textContent = buildingName || '—';
          var cId = popup.querySelector('[data-entity-field="crewUserId"]');
          if (cId) cId.textContent = crewName || '—';
          // Start/End: the shared script's hydration sets the view
          // span's textContent to the raw ms. Override with a
          // human-friendly "Aug 13, 11:20 AM" so the popup shows
          // something readable at a glance. The datetime-local
          // input's value (which the inline-edit swap uses) is
          // set below.
          var sSpan = popup.querySelector('[data-entity-field="startAt"]');
          if (sSpan) sSpan.textContent = fmtDayLabel(startMs) + ', ' + fmtTime(startMs);
          var eSpan = popup.querySelector('[data-entity-field="endAt"]');
          if (eSpan) eSpan.textContent = fmtTime(endMs);
          var sInput = popup.querySelector('[data-form-field="startAt"] input');
          if (sInput && !sInput.value) sInput.value = fmtLocal(startMs);
          var eInput = popup.querySelector('[data-form-field="endAt"] input');
          if (eInput && !eInput.value) eInput.value = fmtLocal(endMs);
          // Status: pretty-print the enum (e.g. "in_progress" →
          // "In progress"). The select's current value is already
          // set by the shared script from the card's
          // data-entity-status attr.
          var statusSpan = popup.querySelector('[data-entity-field="status"]');
          if (statusSpan) statusSpan.textContent = STATUS_LABELS[status] || status;

          // Meta footer: notes preview
          var meta = popup.querySelector('[data-popup="meta"]');
          if (meta) {
            meta.textContent = notes
              ? 'Notes: ' + (notes.length > 60 ? notes.slice(0, 60) + '…' : notes)
              : '';
          }
        });

        // ----- Delete action -----
        // The "Cancel entry" button posts DELETE to the API. The
        // shared script doesn't know about this action; we handle
        // it here. After a successful delete, reload the page so
        // the week grid re-renders without the card.
        popup.addEventListener('click', function (ev) {
          var t = ev.target;
          if (!t || !t.getAttribute) return;
          if (t.getAttribute('data-action') !== 'schedule-delete') return;
          if (!confirm('Cancel this scheduled entry?')) return;
          var id = popup.dataset.entityId;
          if (!id) return;
          fetch('/api/schedule/entries/' + encodeURIComponent(id), {
            method: 'DELETE', credentials: 'include',
            headers: { Accept: 'application/json' },
          }).then(function (r) {
            if (!r.ok) return Promise.reject(new Error('HTTP ' + r.status));
            window.location.reload();
          }).catch(function (e) {
            alert('Cancel failed: ' + (e && e.message || 'unknown'));
          });
        });

        // ----- Create form submit -----
        // The shared script handles inline-edit PATCH + create
        // =============================================================================
// v2 M3.5 §12.3 / Task #12 (shipped 2026-08-20) — Recurrence picker
// handler. Wires the "Repeat weekly" toggle + the 7-day button
// strip + the weeks input. On submit, the hidden
// [data-popup="recurrence-hidden"] input carries a JSON-encoded
// {daysOfWeek, weeks} object that the POST handler picks up.
{
  var recurringToggle = popup.querySelector('[data-popup="recurring-toggle"]');
  var recurringOptions = popup.querySelector('[data-popup="recurring-options"]');
  var recurringWeeksInput = popup.querySelector('[data-popup="recurring-weeks"]');
  var recurringWeeksPreview = popup.querySelector('[data-popup="recurring-weeks-preview"]');
  var recurringHidden = popup.querySelector('[data-popup="recurrence-hidden"]');
  var recurringDayBtns = popup.querySelectorAll('[data-dow]');
  var recurringStartInput = popup.querySelector('[data-form-field="startAt"] input');

  function updateRecurrencePreview() {
    if (!recurringWeeksPreview || !recurringWeeksInput) return;
    var w = Number(recurringWeeksInput.value);
    recurringWeeksPreview.textContent = Number.isFinite(w) && w > 0 ? String(w) : '4';
  }
  function syncRecurrenceHidden() {
    if (!recurringHidden) return;
    if (!recurringToggle || !recurringToggle.checked) {
      recurringHidden.value = '';
      return;
    }
    var days = [];
    recurringDayBtns.forEach(function (b) {
      if (b.getAttribute('aria-pressed') === 'true') {
        days.push(Number(b.getAttribute('data-dow')));
      }
    });
    var weeks = Number(recurringWeeksInput && recurringWeeksInput.value) || 4;
    if (days.length === 0) {
      recurringHidden.value = '';
      return;
    }
    recurringHidden.value = JSON.stringify({ daysOfWeek: days, weeks: weeks });
  }

  if (recurringToggle && recurringOptions) {
    // Pre-select the anchor's day-of-week when the picker opens
    // (so "Mon 6am" with the toggle on = "every Mon for 4 weeks").
    var anchorDow = -1;
    if (recurringStartInput && recurringStartInput.value) {
      var parsed = new Date(recurringStartInput.value);
      if (!isNaN(parsed.getTime())) anchorDow = parsed.getUTCDay();
    }
    recurringDayBtns.forEach(function (b) {
      if (Number(b.getAttribute('data-dow')) === anchorDow) {
        b.setAttribute('aria-pressed', 'true');
        b.classList.add('is-on');
      }
    });
    recurringToggle.addEventListener('change', function () {
      if (recurringToggle.checked) {
        recurringOptions.hidden = false;
      } else {
        recurringOptions.hidden = true;
        recurringDayBtns.forEach(function (b) {
          b.setAttribute('aria-pressed', 'false');
          b.classList.remove('is-on');
        });
        syncRecurrenceHidden();
      }
    });
    recurringDayBtns.forEach(function (b) {
      b.addEventListener('click', function () {
        var pressed = b.getAttribute('aria-pressed') === 'true';
        b.setAttribute('aria-pressed', pressed ? 'false' : 'true');
        b.classList.toggle('is-on', !pressed);
        syncRecurrenceHidden();
      });
    });
    if (recurringWeeksInput) {
      recurringWeeksInput.addEventListener('input', function () {
        updateRecurrencePreview();
        syncRecurrenceHidden();
      });
      updateRecurrencePreview();
    }
  }
}

// =============================================================================
// v2 M3.5 §12.3 / Task #12 (shipped 2026-08-20) — Recurrence picker
// submit wiring. The create-form POST handler below reads
// recurringHidden.value + parses the JSON {daysOfWeek, weeks}
// before sending.

        // ----- Create form submit (the v2 M3.5 §12.3 recurrence
        // picker is wired above; this submit handler picks up the
        // hidden [name="recurrence"] JSON value when present) -----
        var createForm = popup.querySelector('#schedule-entry-create-form');
        if (createForm) {
          createForm.addEventListener('submit', function (ev) {
            ev.preventDefault();
            var btn = createForm.querySelector('#schedule-entry-submit');
            if (btn) { btn.disabled = true; btn.textContent = 'Creating…'; }
            var fd = new FormData(createForm);
            var body = {};
            fd.forEach(function (v, k) {
              if (typeof v === 'string') body[k] = v;
            });
            // Datetime-local → ms
            if (body.startAt) {
              var t1 = new Date(body.startAt).getTime();
              if (Number.isFinite(t1)) body.startAt = t1; else delete body.startAt;
            }
            if (body.endAt) {
              var t2 = new Date(body.endAt).getTime();
              if (Number.isFinite(t2)) body.endAt = t2; else delete body.endAt;
            }
            // v2 M3.5 §12.3 — serialize the recurrence picker.
            // The hidden [name="recurrence"] input carries JSON
            // {daysOfWeek, weeks}; we parse + coerce the types
            // here so the backend validator doesn't see a string.
            var recurringHiddenInput = createForm.querySelector('input[name="recurrence"]');
            if (recurringHiddenInput && recurringHiddenInput.value) {
              try {
                var parsed = JSON.parse(recurringHiddenInput.value);
                if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                  body.recurrence = {
                    daysOfWeek: Array.isArray(parsed.daysOfWeek)
                      ? parsed.daysOfWeek.filter(function (n) { return typeof n === 'number' && n >= 0 && n <= 6; })
                      : undefined,
                    weeks: typeof parsed.weeks === 'number' ? parsed.weeks : undefined,
                  };
                  // Strip empties.
                  if (!body.recurrence.daysOfWeek || body.recurrence.daysOfWeek.length === 0) {
                    delete body.recurrence;
                  }
                }
              } catch (e) {
                // malformed JSON → drop the recurrence entirely
                // (the backend defaults to a single entry on no
                // recurrence — safest fallback).
                delete body.recurrence;
              }
            } else {
              delete body.recurrence;
            }
            // The picker also renders its own inputs into the
            // form (recurring-enabled checkbox + recurring-weeks
            // number input + the day-strip buttons). These are
            // not part of the backend body — strip them.
            delete body['recurring-enabled'];
            delete body['recurring-weeks'];
            fetch('/api/schedule/entries', {
              method: 'POST', credentials: 'include',
              headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
              body: JSON.stringify(body),
            }).then(function (r) {
              if (!r.ok) return r.text().then(function (t) { throw new Error(t || ('HTTP ' + r.status)); });
              return r.json();
            }).then(function (data) {
              // Recurring create returns {entryIds, recurringRuleId}
              // (no single id) — fall back to opening the
              // schedule page on the anchor date so the operator
              // sees the new entries in the right column.
              if (data && (data.recurringRuleId || (data.entryIds && data.entryIds.length > 0))) {
                window.location.reload();
                return;
              }
              var newId = data && (data.id || (data.entry && data.entry.id));
              if (newId) {
                window.location.href = ${JSON.stringify(targetPath)} + '?entry=' + encodeURIComponent(newId);
              } else {
                window.location.reload();
              }
            }).catch(function (e) {
              if (btn) { btn.disabled = false; btn.textContent = 'Create entry'; }
              alert('Create failed: ' + (e && e.message || 'unknown'));
            });
          });
        }

        // =============================================================
        // v2 M3.5 Task #6 (2026-08-20) — Photos section.
        //
        // Surface for before/after photos on the entry popup.
        // Capture flow:
        //   1. User clicks "📷 Take before" or "📁 Upload file".
        //      - "Take" (camera) uses navigator.mediaDevices.getUserMedia
        //        with { video: { facingMode: 'environment' } } (back
        //        camera on mobile). On desktop where no camera exists,
        //        the call fails — we fall back to the file picker.
        //      - "Upload" always uses <input type="file">.
        //   2. User takes the photo OR picks a file. We capture
        //      geolocation (best-effort), capturedAt = now, and
        //      POST /api/schedule/entries/:id/photos to get an
        //      upload URL.
        //   3. PUT the raw bytes to the returned URL.
        //   4. The PUT endpoint flips status='uploaded' + publishes
        //      a realtime event. The dispatch board refreshes the
        //      badge via the realtime listener.
        //   5. The popup subscribes to the same realtime event so
        //      the local user's thumbnail grid updates without a
        //      page reload.
        //   6. Click a thumbnail → lightbox (full-size viewer +
        //      delete button).
        // =============================================================

        var photosSection = popup.querySelector('[data-popup="photos"]');
        var photosHelp = popup.querySelector('[data-popup="photos-help"]');
        var photosWarning = popup.querySelector('[data-popup="photos-warning"]');
        var fileInput = popup.querySelector('[data-popup="file-input"]');

        // Per-org feature flags (rendered on the popup root by
        // buildScheduleEntryPopupConfig).
        var photosRequired = popup.getAttribute('data-popup-feature-photos-required') === '1';
        var photosRequiredKinds = popup.getAttribute('data-popup-feature-photos-required-kinds') || 'both';
        if (photosRequired) {
          if (photosHelp) {
            photosHelp.textContent = 'Photos are REQUIRED on this org (kinds: ' + photosRequiredKinds + '). Complete the job without them and the system will show a soft warning.';
            photosHelp.style.color = '#c0392b';
          }
        }

        // Detect mobile (for getUserMedia fallback). The same UA
        // sniffing pattern as the rest of the codebase.
        function isMobileCapture() {
          // Modern way: pointer:coarse is true on phones/tablets.
          if (window.matchMedia && window.matchMedia('(pointer:coarse)').matches) return true;
          // Fallback: navigator.userAgent + maxTouchPoints.
          var ua = navigator.userAgent || '';
          if (/Android|iPhone|iPad|iPod|webOS|BlackBerry|IEMobile|Opera Mini/i.test(ua)) return true;
          if (navigator.maxTouchPoints && navigator.maxTouchPoints > 1) return true;
          return false;
        }

        // The current photo list for the open entry. Refreshed
        // when the popup opens + on every photo-added/removed
        // realtime event for this entry.
        var currentPhotos = [];
        var pendingKind = null;
        var pendingFile = null;

        function getEntryId() {
          return popup.dataset.entityId || '';
        }

        function photoBytesUrl(photoId) {
          var eid = getEntryId();
          if (!eid || !photoId) return '';
          return '/api/schedule/entries/' + encodeURIComponent(eid) + '/photos/' + encodeURIComponent(photoId) + '/bytes';
        }

        function refreshPhotos() {
          var eid = getEntryId();
          if (!eid) return;
          fetch('/api/schedule/entries/' + encodeURIComponent(eid) + '/photos', {
            credentials: 'include',
            headers: { Accept: 'application/json' },
          }).then(function (r) {
            if (!r.ok) return Promise.reject(new Error('HTTP ' + r.status));
            return r.json();
          }).then(function (data) {
            currentPhotos = data.photos || [];
            renderPhotos();
            renderWarning();
          }).catch(function () {
            // silent fail — the section just shows the empty state
          });
        }

        function renderPhotos() {
          var beforeGrid = popup.querySelector('[data-popup="photos-grid-before"]');
          var afterGrid = popup.querySelector('[data-popup="photos-grid-after"]');
          var beforeCount = popup.querySelector('[data-popup="photos-count-before"]');
          var afterCount = popup.querySelector('[data-popup="photos-count-after"]');
          if (!beforeGrid || !afterGrid || !beforeCount || !afterCount) return;

          function renderGrid(grid, photos, kind) {
            grid.innerHTML = '';
            photos.forEach(function (p) {
              var tile = document.createElement('div');
              tile.className = 'schedule-entry-photo-tile' + (p.status === 'pending' ? ' pending' : p.status === 'failed' ? ' failed' : '');
              tile.setAttribute('data-photo-id', p.id);
              tile.setAttribute('data-photo-kind', p.kind);
              if (p.status === 'pending') {
                tile.textContent = 'Uploading…';
              } else if (p.status === 'failed') {
                tile.textContent = 'Failed — click to retry';
                tile.style.cursor = 'pointer';
              } else {
                var img = document.createElement('img');
                img.src = photoBytesUrl(p.id);
                img.alt = p.kind + ' photo';
                img.loading = 'lazy';
                tile.appendChild(img);
                tile.style.cursor = 'pointer';
                tile.addEventListener('click', function () {
                  openLightbox(p, photos);
                });
              }
              // Delete button (small × overlay).
              if (p.status !== 'pending') {
                var del = document.createElement('button');
                del.type = 'button';
                del.className = 'schedule-entry-photo-delete';
                del.setAttribute('aria-label', 'Delete photo');
                del.textContent = '×';
                del.addEventListener('click', function (ev) {
                  ev.stopPropagation();
                  if (!confirm('Delete this photo?')) return;
                  deletePhoto(p.id);
                });
                tile.appendChild(del);
              }
              grid.appendChild(tile);
            });
          }

          var before = currentPhotos.filter(function (p) { return p.kind === 'before'; });
          var after = currentPhotos.filter(function (p) { return p.kind === 'after'; });
          renderGrid(beforeGrid, before, 'before');
          renderGrid(afterGrid, after, 'after');

          var beforeUploaded = before.filter(function (p) { return p.status === 'uploaded'; }).length;
          var afterUploaded = after.filter(function (p) { return p.status === 'uploaded'; }).length;
          beforeCount.textContent = beforeUploaded + '/' + (photosRequired ? 1 : '∞');
          afterCount.textContent = afterUploaded + '/' + (photosRequired ? 1 : '∞');
          beforeCount.className = 'schedule-entry-photos-count' + (photosRequired && beforeUploaded < 1 ? ' required-short' : '');
          afterCount.className = 'schedule-entry-photos-count' + (photosRequired && afterUploaded < 1 ? ' required-short' : '');
        }

        function renderWarning() {
          if (!photosWarning) return;
          if (!photosRequired) {
            photosWarning.hidden = true;
            photosWarning.textContent = '';
            return;
          }
          // Soft warning: show when the entry's status is
          // 'completed' and the required kinds are short.
          var status = popup.querySelector('[data-entity-field="status"]');
          var statusValue = status ? status.textContent : '';
          if (statusValue !== 'Completed') {
            photosWarning.hidden = true;
            photosWarning.textContent = '';
            return;
          }
          var missing = [];
          if ((photosRequiredKinds === 'before' || photosRequiredKinds === 'both') &&
              currentPhotos.filter(function (p) { return p.kind === 'before' && p.status === 'uploaded'; }).length < 1) {
            missing.push('before');
          }
          if ((photosRequiredKinds === 'after' || photosRequiredKinds === 'both') &&
              currentPhotos.filter(function (p) { return p.kind === 'after' && p.status === 'uploaded'; }).length < 1) {
            missing.push('after');
          }
          if (missing.length > 0) {
            photosWarning.hidden = false;
            photosWarning.textContent = '⚠ Job marked Completed. Required photo(s) missing: ' + missing.join(', ') + '. The operator is responsible for the gap — the system logs the soft warning but does not block.';
          } else {
            photosWarning.hidden = true;
            photosWarning.textContent = '';
          }
        }

        function deletePhoto(photoId) {
          var eid = getEntryId();
          fetch('/api/schedule/entries/' + encodeURIComponent(eid) + '/photos/' + encodeURIComponent(photoId), {
            method: 'DELETE', credentials: 'include',
            headers: { Accept: 'application/json' },
          }).then(function (r) {
            if (!r.ok) return Promise.reject(new Error('HTTP ' + r.status));
            return r.json();
          }).then(function () {
            refreshPhotos();
          }).catch(function (e) {
            alert('Delete failed: ' + (e && e.message || 'unknown'));
          });
        }

        // Open the lightbox (full-size viewer). Shows prev/next
        // arrows + delete button + ESC to close.
        var lightboxEl = null;
        function openLightbox(photo, allPhotos) {
          if (lightboxEl) lightboxEl.parentNode.removeChild(lightboxEl);
          lightboxEl = document.createElement('div');
          lightboxEl.className = 'photo-lightbox-wrap';
          lightboxEl.setAttribute('role', 'dialog');
          lightboxEl.setAttribute('aria-modal', 'true');
          var idx = allPhotos.findIndex(function (p) { return p.id === photo.id; });
          lightboxEl.innerHTML =
            '<div class="photo-lightbox">' +
              '<button class="photo-lightbox-close" type="button" aria-label="Close">×</button>' +
              '<button class="photo-lightbox-prev" type="button" aria-label="Previous">�</button>' +
              '<img class="photo-lightbox-img" alt="">' +
              '<button class="photo-lightbox-next" type="button" aria-label="Next">›</button>' +
              '<div class="photo-lightbox-meta">' +
                '<span class="photo-lightbox-kind"></span> · ' +
                '<span class="photo-lightbox-by"></span> · ' +
                '<span class="photo-lightbox-when"></span>' +
              '</div>' +
              '<button class="photo-lightbox-delete btn btn-ghost" type="button" style="color:var(--danger);">Delete</button>' +
            '</div>';
          document.body.appendChild(lightboxEl);
          lightboxEl.addEventListener('click', function (ev) {
            if (ev.target === lightboxEl) closeLightbox();
          });
          lightboxEl.querySelector('.photo-lightbox-close').addEventListener('click', closeLightbox);
          lightboxEl.querySelector('.photo-lightbox-delete').addEventListener('click', function () {
            if (!confirm('Delete this photo?')) return;
            closeLightbox();
            deletePhoto(photo.id);
          });
          lightboxEl.querySelector('.photo-lightbox-prev').addEventListener('click', function () {
            idx = (idx - 1 + allPhotos.length) % allPhotos.length;
            showAt(idx);
          });
          lightboxEl.querySelector('.photo-lightbox-next').addEventListener('click', function () {
            idx = (idx + 1) % allPhotos.length;
            showAt(idx);
          });
          function escapeHtml2(s) {
            return String(s || '')
              .replace(/&/g, '&amp;')
              .replace(/</g, '&lt;')
              .replace(/>/g, '&gt;')
              .replace(/"/g, '&quot;');
          }
          function showAt(i) {
            var p = allPhotos[i];
            if (!p) return;
            lightboxEl.querySelector('.photo-lightbox-img').src = photoBytesUrl(p.id);
            lightboxEl.querySelector('.photo-lightbox-kind').textContent = p.kind;
            lightboxEl.querySelector('.photo-lightbox-by').textContent = (p.capturedBy && p.capturedBy.name) || 'unknown';
            var whenDate = new Date(p.capturedAt);
            lightboxEl.querySelector('.photo-lightbox-when').textContent = whenDate.toUTCString();
          }
          showAt(idx);
        }
        function closeLightbox() {
          if (lightboxEl && lightboxEl.parentNode) lightboxEl.parentNode.removeChild(lightboxEl);
          lightboxEl = null;
        }
        document.addEventListener('keydown', function (e) {
          if (!lightboxEl) return;
          if (e.key === 'Escape') closeLightbox();
          if (e.key === 'ArrowLeft') {
            var btn = lightboxEl.querySelector('.photo-lightbox-prev');
            if (btn) btn.click();
          }
          if (e.key === 'ArrowRight') {
            var btn = lightboxEl.querySelector('.photo-lightbox-next');
            if (btn) btn.click();
          }
        });

        // Capture flow: click "📷 Take before/after" → getUserMedia
        // → snapshot → upload. Click "📁 Upload" → file picker →
        // upload. Mobile uses the camera; desktop falls back to
        // the file picker.
        popup.addEventListener('click', function (ev) {
          var btn = ev.target.closest('[data-popup-action="capture"]');
          if (!btn) return;
          var kind = btn.getAttribute('data-photo-kind');
          var source = btn.getAttribute('data-photo-source');
          pendingKind = kind;
          if (source === 'file' || !isMobileCapture()) {
            // Desktop / file flow: open the hidden file input.
            if (fileInput) {
              fileInput.value = '';
              fileInput.click();
            }
            return;
          }
          // Mobile camera flow: open the rear camera via getUserMedia.
          captureViaGetUserMedia(kind);
        });

        // Hidden file input change handler (shared by file flow
        // + camera flow that produces a Blob).
        if (fileInput) {
          fileInput.addEventListener('change', function () {
            var file = fileInput.files && fileInput.files[0];
            if (!file) return;
            pendingFile = file;
            uploadPending();
          });
        }

        function captureViaGetUserMedia(kind) {
          if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            // No camera API — fall back to file picker.
            if (fileInput) { fileInput.value = ''; fileInput.click(); }
            return;
          }
          navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } })
            .then(function (stream) {
              // Render a minimal capture modal: live preview +
              // shutter button + cancel.
              var cam = document.createElement('div');
              cam.className = 'photo-camera-wrap';
              cam.innerHTML =
                '<div class="photo-camera">' +
                  '<video autoplay playsinline muted></video>' +
                  '<div class="photo-camera-actions">' +
                    '<button type="button" class="btn btn-ghost" data-camera-action="cancel">Cancel</button>' +
                    '<button type="button" class="btn btn-primary" data-camera-action="shutter">📷 Capture</button>' +
                  '</div>' +
                '</div>';
              document.body.appendChild(cam);
              var video = cam.querySelector('video');
              video.srcObject = stream;
              function cleanup() {
                stream.getTracks().forEach(function (t) { t.stop(); });
                if (cam.parentNode) cam.parentNode.removeChild(cam);
              }
              cam.querySelector('[data-camera-action="cancel"]').addEventListener('click', cleanup);
              cam.querySelector('[data-camera-action="shutter"]').addEventListener('click', function () {
                var canvas = document.createElement('canvas');
                canvas.width = video.videoWidth || 1280;
                canvas.height = video.videoHeight || 960;
                var ctx = canvas.getContext('2d');
                ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
                canvas.toBlob(function (blob) {
                  cleanup();
                  if (!blob) {
                    alert('Camera capture failed.');
                    return;
                  }
                  pendingFile = blob;
                  uploadPending();
                }, 'image/jpeg', 0.9);
              });
            })
            .catch(function () {
              // Permission denied or no camera. Fall back to file picker.
              if (fileInput) { fileInput.value = ''; fileInput.click(); }
            });
        }

        function uploadPending() {
          var eid = getEntryId();
          if (!eid || !pendingKind || !pendingFile) return;
          var capturedAt = Date.now();
          // Best-effort GPS.
          var lat = null, lng = null;
          if (navigator.geolocation && navigator.geolocation.getCurrentPosition) {
            // synchronous read — fall back to null if it fails
            // (the API is async; we just don't block on it)
          }
          // 1. Initiate upload (creates the pending row).
          fetch('/api/schedule/entries/' + encodeURIComponent(eid) + '/photos', {
            method: 'POST', credentials: 'include',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({
              kind: pendingKind,
              capturedAt: capturedAt,
              lat: lat,
              lng: lng,
              contentType: pendingFile.type || 'image/jpeg',
              sizeBytes: pendingFile.size,
            }),
          })
            .then(function (r) {
              if (!r.ok) return r.text().then(function (t) { throw new Error(t || ('HTTP ' + r.status)); });
              return r.json();
            })
            .then(function (init) {
              // 2. PUT the bytes.
              return fetch(init.uploadUrl, {
                method: 'PUT', credentials: 'include',
                headers: { 'Content-Type': pendingFile.type || 'image/jpeg' },
                body: pendingFile,
              }).then(function (r) {
                if (!r.ok) return Promise.reject(new Error('PUT failed: HTTP ' + r.status));
                return r.json();
              });
            })
            .then(function () {
              // 3. Refresh the photo grid (the PUT endpoint
              //    already flipped status='uploaded' +
              //    published the realtime event).
              pendingFile = null;
              pendingKind = null;
              refreshPhotos();
            })
            .catch(function (e) {
              pendingFile = null;
              pendingKind = null;
              alert('Upload failed: ' + (e && e.message || 'unknown'));
              refreshPhotos();
            });
        }

        // Best-effort geolocation — populate form fields with
        // the user's current GPS if they grant permission. We
        // don't BLOCK the upload on this; the photo is uploaded
        // either way with lat=null if the user denies.
        function captureGeolocation() {
          if (!navigator.geolocation || !navigator.geolocation.getCurrentPosition) {
            return Promise.resolve(null);
          }
          return new Promise(function (resolve) {
            navigator.geolocation.getCurrentPosition(
              function (pos) {
                resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude });
              },
              function () { resolve(null); },
              { enableHighAccuracy: false, timeout: 4000, maximumAge: 60000 }
            );
          });
        }
        // Wrap uploadPending to fetch GPS first.
        var _origUploadPending = uploadPending;
        uploadPending = function () {
          captureGeolocation().then(function (gps) {
            // Patch the uploadPending's body builder: easiest path
            // is to set globals that uploadPending reads. We just
            // set them here.
            if (gps) {
              pendingLat = gps.lat;
              pendingLng = gps.lng;
            } else {
              pendingLat = null;
              pendingLng = null;
            }
            _origUploadPending();
          });
        };
        var pendingLat = null;
        var pendingLng = null;
        // Patch the initiate body builder: simplest is to wrap
        // fetch with a getter. We do that inline below.
        var _origFetch = window.fetch;
        window.fetch = function (input, init) {
          // For the initiate POST, inject pendingLat/Lng into the body.
          if (init && init.method === 'POST' && typeof input === 'string' && input.indexOf('/photos') !== -1 && init.body) {
            try {
              var body = JSON.parse(init.body);
              body.lat = pendingLat;
              body.lng = pendingLng;
              init.body = JSON.stringify(body);
            } catch (e) { /* leave unchanged */ }
          }
          return _origFetch.apply(this, arguments);
        };

        // Refresh photos when the popup opens for a view-mode entry.
        popup.addEventListener('entity-popup-opened', function (ev) {
          if (!ev.detail || ev.detail.mode !== 'view') return;
          refreshPhotos();
        });
        // Refresh on status change (the warning depends on the status).
        popup.addEventListener('change', function (ev) {
          if (ev.target && ev.target.matches && ev.target.matches('[data-form-field="status"] select, [data-entity-field="status"]')) {
            // The shared script's inline-edit PATCH fires after blur.
            // Re-render the warning after a short delay so the
            // status span is updated.
            setTimeout(function () { renderWarning(); }, 300);
          }
        });
      })();
    </script>
  `;
}

/** Status pill palette (matched between the week-grid card and the
 *  popup).  Used by both V3 schedule pages. */
export const SCHEDULE_STATUS_PILL: Record<string, { label: string; bg: string; fg: string }> = {
  scheduled:    { label: 'Scheduled',   bg: 'rgba(167, 139, 250, 0.40)', fg: '#3d1a7a' },
  in_progress:  { label: 'In progress', bg: 'rgba(232, 184, 71, 0.40)',  fg: '#7A5C0F' },
  completed:    { label: 'Completed',   bg: 'rgba(111, 191, 115, 0.40)', fg: '#1f5a2a' },
  skipped:      { label: 'Skipped',     bg: 'rgba(0, 0, 0, 0.08)',       fg: 'rgba(0, 0, 0, 0.78)' },
  cancelled:    { label: 'Cancelled',   bg: 'rgba(199, 90, 60, 0.28)',   fg: '#6b0000' },
};
