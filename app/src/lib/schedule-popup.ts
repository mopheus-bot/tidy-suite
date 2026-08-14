/**
 * Schedule entry popup — shared between Customers > Schedule and
 * Team > Dispatch.
 *
 * Per IA-V3.md §9.5 PR-C (2026-08-14), the V2 `/app/team/schedule`
 * page is split into two V3 surfaces:
 *   - `/app/customers/schedule` (when visits happen, day-grouped)
 *   - `/app/team/dispatch` (which crew is assigned, crew-grouped)
 *
 * Both surfaces render the same data (`schedule_entries` rows) and
 * both open the same entry detail / create popup. This module is
 * the single source of truth for the popup's render + behavior, so
 * the two pages stay in lock-step.
 *
 * The popup uses the V3 popup pattern (per IA-V3.md §3, §7.1):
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
};

/**
 * The popup config used by both V3 schedule pages. Renders the
 * dialog (via `renderEntityPopup`) — the page mounts this in its
 * shell, then mounts the script (via `entityPopupScript`).
 */
export function buildScheduleEntryPopupConfig(opts: SchedulePopupOpts): EntityPopupConfig {
  const { buildings, crewMembers, defaultStartMs } = opts;

  return {
    entityName: 'scheduleEntry',
    queryParam: 'entry',
    apiPrefix: '/api/schedule/entries',
    entityPlural: 'entries',
    supportsCreate: true,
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
        // form POST. On a successful create, reload so the
        // new entry renders in the right day column with
        // server-canonical timestamps (ms-since-epoch).
        // The reload also clears the popup's URL state.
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
            fetch('/api/schedule/entries', {
              method: 'POST', credentials: 'include',
              headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
              body: JSON.stringify(body),
            }).then(function (r) {
              if (!r.ok) return r.text().then(function (t) { throw new Error(t || ('HTTP ' + r.status)); });
              return r.json();
            }).then(function (data) {
              // Reload to pick up server-canonical timestamps +
              // the right day-column placement. The popup will
              // open on the new entry via ?entry=<id>.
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
