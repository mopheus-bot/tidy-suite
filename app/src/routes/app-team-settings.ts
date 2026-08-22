/**
 * /app/team/settings — Team Settings page (M3.5 §5.3, Task #9.5,
 * shipped 2026-08-20).
 *
 * The per-org admin surface for every strict-policy toggle.
 * The greyed-out UX pattern (locked 2026-08-19): every toggle is
 * VISIBLE to every tier; Solo/Pro/Free see them rendered with
 * `data-locked="true"` + the .team-setting-row.locked CSS class
 * (opacity 0.5, cursor: not-allowed, pointer-events: none on the
 * inner <input>). A click triggers the upgrade stub modal.
 *
 * Tier gate for the page itself (per M3.5-FIELD-OPS.md §5.3 +
 * TIER-AUDIT.md Row 21):
 *   - business / corporate → render the full toggle list + form.
 *   - solo / pro / free → render `renderUpgradeStub({ featureName:
 *     'Team settings', requiredTier: 'business', pitch: '...' })`
 *     — the same upsell card used elsewhere.
 *
 * Capability gate (per `lib/permissions.ts`):
 *   - owner + admin see the form (PATCH is wired to
 *     `team.settings.update`).
 *   - manager + below see a read-only view (the toggles are shown
 *     but disabled — they can't flip strict policies, even on
 *     Business+).
 *
 * The form is a single JS fetch() POST (well — PATCH; the form's
 * submit handler does `fetch('/api/team/settings', {method:'PATCH', body})`)
 * so the page doesn't reload on save. On success the page rerenders
 * the form with the new state + a tidyToast("Settings saved").
 * On error the inline .form-error <p> shows the message.
 *
 * Sub-toggle: photos_required_kinds is a <select> enabled only
 * when photos_required=true. The select is part of the same
 * form + PATCH payload.
 */
import { Hono } from 'hono';
import { and, eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { createAuth } from '../lib/auth';
import {
  escape,
  renderShell,
  type SessionUser,
  type OrgSummary,
} from '../lib/page';
import {
  loadUserOrgs,
  getTrialState,
  getOrgEffectiveTier,
  type AppContext,
  type Tier,
} from '../lib/auth-middleware';
import { getOrgFeatures, type OrgFeatures } from '../lib/org-features';
import { renderUpgradeStub } from '../lib/upgrade-stub';

const appTeamSettings = new Hono<{
  Bindings: AppContext['Bindings'];
  Variables: { user: SessionUser | null };
}>();

appTeamSettings.use('*', async (c, next) => {
  try {
    const ba = createAuth(c.env);
    const session = await ba.api.getSession({ headers: c.req.raw.headers });
    c.set('user', (session?.user as SessionUser) ?? null);
  } catch {
    c.set('user', null);
  }
  await next();
});

appTeamSettings.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/app');
  const { orgs } = await loadUserOrgs(c, user);
  const activeOrg = orgs.find((o) => o.isActive) ?? orgs[0];
  if (!activeOrg) return c.redirect('/app');
  const trial = await getTrialState(c, activeOrg.id);

  // 1. Tier gate. The page itself is Business+; lower tiers render
  //    the upgrade-stub (per M3.5-FIELD-OPS.md §5.3).
  const db = getDb(c.env.DB);
  const orgRow = await db
    .select({ tier: schema.organizations.tier, freeTierOverride: schema.organizations.freeTierOverride })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, activeOrg.id))
    .limit(1);
  const naturalTier = (orgRow[0]?.tier ?? 'free') as Tier;
  const effectiveTier: Tier = await getOrgEffectiveTier(db, activeOrg.id);
  const isBusinessOrHigher = effectiveTier === 'business' || effectiveTier === 'corporate';

  // 2. Capability gate. The form submit requires
  //    team.settings.update (owner + admin). Manager + below see a
  //    read-only view (the toggles are shown but locked).
  const memberRows = await db
    .select({ role: schema.members.role })
    .from(schema.members)
    .where(and(eq(schema.members.orgId, activeOrg.id), eq(schema.members.userId, user.id)))
    .limit(1);
  const role = memberRows[0]?.role ?? 'member';
  const canEdit = role === 'owner' || role === 'admin';

  // 3. Current features. The page renders the existing values
  //    inline so the operator sees what's set before they touch
  //    anything. Source of truth: organizations.features (JSON).
  const features: OrgFeatures = await getOrgFeatures(db, activeOrg.id);

  const body = isBusinessOrHigher
    ? renderTeamSettingsBody(features, canEdit, naturalTier, effectiveTier, role)
    : renderUpgradeStub({
        featureName: 'Team settings',
        requiredTier: 'business',
        pitch:
          'Toggle strict policies for your crew: require photos before clock-out, require GPS for clock-in, restrict clock-in to crew leads. Available on Business.',
      });

  return c.html(
    renderShell({
      title: 'Team settings · Tidy',
      body,
      env: 'signed-in',
      user,
      currentPath: c.req.path,
      orgs: orgs as OrgSummary[],
      trial,
    }),
    200,
    { 'Cache-Control': 'no-store' },
  );
});

/**
 * The full Business+ Team Settings page body. The greyed-out
 * pattern (TIER-AUDIT.md §2.4): every toggle is rendered in the
 * DOM, with `data-locked="true"` + .locked CSS for tiers below
 * Business. We don't render the upgrade-stub here — the stub is
 * its own page-level render; on Business+ we render the full UI.
 *
 * Capability lock: when the user is manager-or-below (role-gated,
 * not tier-gated), each toggle is `disabled` + .locked so the
 * operator sees the current state but can't change it.
 *
 * The form posts via fetch() to /api/team/settings (PATCH). No
 * page reload — on success we update the DOM in place + show a
 * toast. On failure we show the error inline.
 */
function renderTeamSettingsBody(
  features: OrgFeatures,
  canEdit: boolean,
  naturalTier: Tier,
  effectiveTier: Tier,
  role: string,
): string {
  // The suppression check uses the NATURAL tier (organizations.tier
  // directly) so orgs with a free_tier_override backdoor don't see
  // the "Tier: corporate" warning when their natural tier is
  // already Business+. The display below shows the effective tier
  // so the operator understands the override context.
  const tier = naturalTier;
  const displayTier = effectiveTier;
  const locked = !canEdit;
  const photosRequired = features.photos_required === true;
  const photosRequiredKinds = features.photos_required_kinds ?? 'both';
  const gpsRequired = features.gps_required === true;
  const clockInLeadOnly = features.clock_in_lead_only === true;

  // Build the form rows. Each row has:
  //   - <input type=checkbox> (or <select> for the kinds sub-toggle)
  //   - <label> for the human description
  //   - hidden data-* attrs so the JS submit handler can read the
  //     current state without round-tripping
  // When locked (no edit permission), the inner <input> is disabled
  // and the row gets .locked CSS (opacity 0.5, cursor not-allowed).
  // A11Y-014 (Pass 14, 2026-08-22): wrap the page title in <h1>
  // (was <h2>). The page is a top-level destination under the Team
  // subtab; every top-level destination needs an <h1> for screen
  // readers + axe (the Pass 6 work established this rule for /app).
  // The <h2> heading hierarchy inside the form rows is unchanged.
  return `<div class="cream-card" style="max-width:680px;">
    <h1 style="margin:0 0 4px;font-size:20px;">Team settings</h1>
    <p style="margin:0 0 20px;color:#4a4458;">
      Toggle strict policies for your crew. Changes apply immediately across the org.
      ${locked ? `<br><strong style="color:#7a5b00;">Read-only:</strong> your role (${escape(role)}) can view but not change these settings.` : ''}
      ${tier === 'business' ? '' : `<br><strong style="color:#7a5b00;">Tier:</strong> ${escape(displayTier)} — every setting here is gated to Business+ in the API.`}
    </p>

    <form id="team-settings-form" data-can-edit="${canEdit ? 'true' : 'false'}" autocomplete="off">

      <div class="team-setting-row${locked ? ' locked' : ''}" data-setting="photos_required">
        <label class="team-setting-label">
          <input type="checkbox" name="photos_required" value="1" ${photosRequired ? 'checked' : ''} ${locked ? 'disabled' : ''} data-team-setting-input>
          <span class="team-setting-name">Photos required</span>
        </label>
        <p class="team-setting-desc">Block clock-out + job-completion until required photos are uploaded.</p>

        <div class="team-setting-sub${photosRequired ? '' : ' is-disabled'}" data-sub="photos_required_kinds">
          <label class="team-setting-sub-label">
            Required kinds
            <select name="photos_required_kinds" ${locked || !photosRequired ? 'disabled' : ''} data-team-setting-input>
              <option value="before" ${photosRequiredKinds === 'before' ? 'selected' : ''}>Before only</option>
              <option value="after" ${photosRequiredKinds === 'after' ? 'selected' : ''}>After only</option>
              <option value="both" ${photosRequiredKinds === 'both' ? 'selected' : ''}>Before + After</option>
            </select>
          </label>
        </div>
      </div>

      <div class="team-setting-row${locked ? ' locked' : ''}" data-setting="gps_required">
        <label class="team-setting-label">
          <input type="checkbox" name="gps_required" value="1" ${gpsRequired ? 'checked' : ''} ${locked ? 'disabled' : ''} data-team-setting-input>
          <span class="team-setting-name">GPS required</span>
        </label>
        <p class="team-setting-desc">Block clock-in when the crew member is outside the building's geofence. (A soft-override button still appears so the operator can acknowledge an exception.)</p>
      </div>

      <div class="team-setting-row${locked ? ' locked' : ''}" data-setting="clock_in_lead_only">
        <label class="team-setting-label">
          <input type="checkbox" name="clock_in_lead_only" value="1" ${clockInLeadOnly ? 'checked' : ''} ${locked ? 'disabled' : ''} data-team-setting-input>
          <span class="team-setting-name">Clock-in: lead only</span>
        </label>
        <p class="team-setting-desc">Only crew members with role 'lead' can clock in. Use this when you want strict accountability for who started the clock.</p>
      </div>

      <div class="team-setting-actions">
        <button type="submit" class="btn btn-cta" ${locked ? 'disabled' : ''} data-team-settings-save>Save settings</button>
        <p class="team-setting-error" data-team-settings-error hidden></p>
      </div>
    </form>
  </div>

  <style>
    .team-setting-row {
      border: 1px solid #e7e1ec;
      border-radius: 10px;
      padding: 14px 16px;
      margin-bottom: 14px;
      background: #fbf9fc;
    }
    .team-setting-row .team-setting-label {
      display: flex;
      align-items: center;
      gap: 10px;
      font-size: 15px;
      font-weight: 600;
      color: #1f1530;
      cursor: pointer;
    }
    .team-setting-row .team-setting-name { color: #1f1530; }
    .team-setting-row .team-setting-desc {
      margin: 6px 0 0 26px;
      font-size: 13px;
      color: #4a4458;
    }
    .team-setting-row .team-setting-sub {
      margin: 10px 0 0 26px;
      padding: 10px 12px;
      border-left: 2px solid #e7e1ec;
      border-radius: 0 6px 6px 0;
      background: #ffffff;
    }
    .team-setting-row .team-setting-sub.is-disabled {
      opacity: 0.5;
      pointer-events: none;
    }
    .team-setting-row .team-setting-sub-label {
      display: flex;
      align-items: center;
      gap: 10px;
      font-size: 13px;
      color: #4a4458;
    }
    .team-setting-row .team-setting-sub select {
      padding: 4px 8px;
      border: 1px solid #c8c1d6;
      border-radius: 6px;
      background: #ffffff;
      font-size: 13px;
    }
    .team-setting-row.locked {
      opacity: 0.5;
      cursor: not-allowed;
    }
    .team-setting-row.locked .team-setting-label {
      cursor: not-allowed;
    }
    .team-setting-row.locked .team-setting-name { color: #4a4458; }
    .team-setting-row.locked .team-setting-desc { color: #6a607a; }
    .team-setting-actions {
      display: flex;
      align-items: center;
      gap: 12px;
      margin-top: 18px;
    }
    .team-setting-actions .btn-cta[disabled] {
      opacity: 0.5;
      cursor: not-allowed;
    }
    .team-setting-error {
      margin: 0;
      color: #a32a2a;
      font-size: 13px;
    }
  </style>

  <script>
    (function() {
      // The form's submit handler. Single fetch() PATCH to the
      // backend; on success we update the DOM in place + show a
      // toast. On failure we show the error inline. The JS is
      // tight: no framework, no rebuild — just the dispatch.
      var form = document.getElementById('team-settings-form');
      if (!form) return;
      var saveBtn = form.querySelector('[data-team-settings-save]');
      var errEl = form.querySelector('[data-team-settings-error]');
      var canEdit = form.getAttribute('data-can-edit') === 'true';
      if (!canEdit) return;

      // The kinds sub-toggle is disabled until photos_required is
      // checked. We toggle the disabled attribute on change so the
      // operator sees the sub-toggle "light up" when they enable
      // the parent.
      var photosRow = form.querySelector('[data-setting="photos_required"]');
      var photosInput = photosRow && photosRow.querySelector('input[name="photos_required"]');
      var kindsSub = photosRow && photosRow.querySelector('[data-sub="photos_required_kinds"]');
      var kindsSelect = kindsSub && kindsSub.querySelector('select[name="photos_required_kinds"]');
      if (photosInput && kindsSub && kindsSelect) {
        photosInput.addEventListener('change', function() {
          if (photosInput.checked) {
            kindsSub.classList.remove('is-disabled');
            kindsSelect.disabled = false;
          } else {
            kindsSub.classList.add('is-disabled');
            kindsSelect.disabled = true;
          }
        });
      }

      function showError(msg) {
        if (!errEl) return;
        errEl.textContent = msg;
        errEl.hidden = false;
      }
      function clearError() {
        if (!errEl) return;
        errEl.textContent = '';
        errEl.hidden = true;
      }

      form.addEventListener('submit', function(ev) {
        ev.preventDefault();
        clearError();
        if (saveBtn) saveBtn.disabled = true;

        // Build the PATCH body: only the keys that changed.
        var fd = new FormData(form);
        var body = {};
        var keys = ['photos_required', 'photos_required_kinds', 'gps_required', 'clock_in_lead_only'];
        for (var i = 0; i < keys.length; i++) {
          var k = keys[i];
          if (k === 'photos_required' || k === 'gps_required' || k === 'clock_in_lead_only') {
            var el = form.querySelector('input[name="' + k + '"]');
            body[k] = !!(el && el.checked);
          } else if (k === 'photos_required_kinds') {
            var sel = form.querySelector('select[name="' + k + '"]');
            var v = sel ? sel.value : 'both';
            // Only send kinds if photos_required is true; if
            // photos_required is false the kinds sub-toggle is
            // disabled + the value is meaningless. The backend
            // validator accepts any subset.
            if (body.photos_required) {
              if (v !== 'before' && v !== 'after' && v !== 'both') v = 'both';
              body[k] = v;
            }
          }
        }

        fetch('/api/team/settings', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }).then(function(r) { return r.json().then(function(j) { return { ok: r.ok, status: r.status, body: j }; }); })
          .then(function(res) {
            if (saveBtn) saveBtn.disabled = false;
            if (res.ok && res.body && res.body.ok) {
              if (window.tidyToast) window.tidyToast('Settings saved');
            } else {
              var msg = (res.body && res.body.message) ? res.body.message : ('Save failed (' + res.status + ')');
              showError(msg);
            }
          })
          .catch(function(err) {
            if (saveBtn) saveBtn.disabled = false;
            showError(err && err.message ? err.message : 'Save failed');
          });
      });
    })();
  </script>`;
}

export default appTeamSettings;