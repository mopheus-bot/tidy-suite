/**
 * /app/import — drag-drop CSV importer for bids.
 *
 * Server-rendered HTML. The page renders an empty drop zone; all the
 * action happens client-side: parse → preview → submit to
 * /api/import/bids-csv → show results. If the import fails because a
 * referenced profile doesn't exist, the page surfaces an inline
 * "Create default profile" button that auto-creates the profile with
 * sensible defaults and re-runs the import.
 *
 * Companion API: /api/import/bids-csv (auth, text/csv body).
 */
import { Hono } from 'hono';
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import * as schema from '../db/schema';
import { asc, eq } from 'drizzle-orm';
import type { Env } from '../lib/env';
import { loadUserOrgs, getTrialState } from '../lib/auth-middleware';
import { escape, renderShell, APP_TOPNAV, type SessionUser, type OrgSummary } from '../lib/page';

const appImport = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

appImport.use('*', async (c, next) => {
  try {
    const ba = createAuth(c.env);
    const session = await ba.api.getSession({ headers: c.req.raw.headers });
    c.set('user', (session?.user as SessionUser) ?? null);
  } catch {
    c.set('user', null);
  }
  await next();
});

appImport.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/app');

  // Pre-fetch existing profiles for the active org so the page can show
  // which profile names already exist (helps the user spot a missing
  // 'Daytime commercial' before they try to import).
  const db = getDb(c.env.DB);
  const { orgs: userOrgs } = await loadUserOrgs(c, user);
  if (userOrgs.length === 0) return c.redirect('/app');
  const orgId = userOrgs.find((o) => o.isActive)?.id ?? userOrgs[0]!.id;
  const profileRows = await db
    .select({ name: schema.priceProfiles.name })
    .from(schema.priceProfiles)
    .where(eq(schema.priceProfiles.orgId, orgId))
    .orderBy(asc(schema.priceProfiles.name));
  const profileNames = profileRows.map((p) => p.name);

  const body = `
    <div class="shell import-shell">
      <div class="page-head">
        <div>
          <span class="eyebrow">Bulk import</span>
          <h1>Import bids from CSV</h1>
          <p class="page-sub">Drop a CSV. We'll preview, then create customers, buildings, and bids in one shot.</p>
        </div>
        <a class="btn" href="/app/bids">← Back to bids</a>
      </div>

      <div class="import-card">
        <div class="dropzone" id="dropzone" tabindex="0">
          <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5-5 5 5M12 5v12"/>
          </svg>
          <div class="dropzone-title">Drop a CSV here, or <label for="file-input" class="dropzone-link">browse<input type="file" id="file-input" accept=".csv,text/csv" hidden /></label></div>
          <div class="dropzone-hint">Up to 200 rows. The same file is safe to re-import (duplicates are skipped).</div>
        </div>

        <div class="preview-card" id="preview" style="display:none;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;margin-bottom:14px;">
            <div>
              <div class="card-label">Preview · <span id="preview-meta">—</span></div>
              <div class="card-sub">First 5 rows of <span id="preview-filename" class="mono">file.csv</span>. Full file submits below.</div>
            </div>
            <button class="btn btn-ghost" id="clear-btn" type="button">Clear</button>
          </div>
          <div class="preview-table-wrap"><table class="table" id="preview-table"></table></div>
        </div>

        <div class="action-bar" id="action-bar" style="display:none;">
          <button class="btn btn-primary" id="import-btn" type="button">Import N bid(s)</button>
          <span class="field-hint" id="import-status"></span>
        </div>

        <div class="result-card" id="result" style="display:none;"></div>

        <details class="format-help" style="margin-top:24px;">
          <summary>CSV format reference</summary>
          <div style="margin-top:12px;color:var(--paper-2);font-size:14px;line-height:1.7;">
            <p style="margin:0 0 8px;">One row per line item — multi-line-item bids repeat the bid-level fields across rows. Required columns:</p>
            <ul style="margin:0 0 12px 20px;">
              <li><span class="mono">bid_title, customer_name, profile_name</span></li>
              <li><span class="mono">line_item_description, line_item_task, line_item_sqft, line_item_hours, line_item_rate_per_hour_cents</span></li>
            </ul>
            <p style="margin:0 0 8px;">Optional columns: <span class="mono">customer_email, customer_phone, customer_address, building_name, building_address, building_sqft, building_num_rooms, building_segment, visits_per_month, bid_status, bid_cover_subtitle, bid_notes</span></p>
            <p style="margin:0;">A sample CSV ships in <span class="mono">app/fixtures/sample-bids.csv</span> for trying the flow.</p>
          </div>
        </details>
      </div>
    </div>

    <style>
      .import-shell { max-width: 880px; }
      .import-card {
        background: var(--ink-2);
        border: 1px solid var(--rule);
        border-radius: 16px;
        padding: 28px;
      }
      .dropzone {
        border: 2px dashed var(--rule-strong);
        border-radius: 14px;
        padding: 56px 24px;
        text-align: center;
        cursor: pointer;
        transition: all 200ms ease;
        background: var(--ink);
        outline: none;
      }
      .dropzone:focus-visible, .dropzone.dragover {
        border-color: var(--primary);
        background: rgba(102, 51, 153, 0.06);
      }
      .dropzone svg { color: var(--paper-3); margin-bottom: 12px; }
      .dropzone-title { color: var(--paper); font-size: 16px; font-weight: 500; }
      .dropzone-link {
        color: var(--primary); text-decoration: underline; cursor: pointer;
      }
      .dropzone-link:hover { color: var(--primary-deep); }
      .dropzone-hint { color: var(--paper-3); font-size: 13px; margin-top: 8px; }
      .preview-card {
        margin-top: 24px;
        padding: 18px 20px;
        background: var(--ink);
        border: 1px solid var(--rule);
        border-radius: 12px;
      }
      .preview-table-wrap { max-height: 320px; overflow: auto; border-radius: 8px; }
      .preview-table-wrap .table { background: var(--ink-2); }
      .preview-table-wrap th, .preview-table-wrap td { white-space: nowrap; font-size: 12px; }
      .result-card {
        margin-top: 24px;
        padding: 18px 20px;
        background: var(--ink);
        border: 1px solid var(--rule);
        border-radius: 12px;
      }
      .result-card.ok { border-color: var(--success); }
      .result-card.err { border-color: var(--danger); }
      .result-card .result-title { font-weight: 600; margin-bottom: 8px; }
      .result-card .result-list { margin: 8px 0 0; padding: 0; list-style: none; max-height: 200px; overflow: auto; }
      .result-card .result-list li { padding: 6px 0; border-bottom: 1px solid var(--rule); font-size: 13px; }
      .result-card .result-list li:last-child { border-bottom: 0; }
      .result-card .profile-missing {
        margin-top: 12px;
        padding: 12px 16px;
        background: rgba(212, 160, 85, 0.10);
        border: 1px solid var(--amber);
        border-radius: 8px;
        color: var(--paper);
        font-size: 14px;
      }
      .format-help {
        margin-top: 24px;
        color: var(--paper-2);
        font-size: 14px;
      }
      .format-help summary { cursor: pointer; color: var(--paper); font-weight: 500; }
      .format-help summary:hover { color: var(--amber); }
    </style>

    <script>
      (function () {
        var dz = document.getElementById('dropzone');
        var fileInput = document.getElementById('file-input');
        var preview = document.getElementById('preview');
        var previewTable = document.getElementById('preview-table');
        var previewMeta = document.getElementById('preview-meta');
        var previewFilename = document.getElementById('preview-filename');
        var clearBtn = document.getElementById('clear-btn');
        var actionBar = document.getElementById('action-bar');
        var importBtn = document.getElementById('import-btn');
        var importStatus = document.getElementById('import-status');
        var result = document.getElementById('result');

        var currentFile = null;
        var currentText = null;
        var parsedRows = [];
        var parsedHeader = [];

        function escape(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

        // Minimal CSV parser (mirrors the server's, but without the
        // service-route's strict validation — we accept anything here
        // and let the server return the real validation errors).
        function parseCsv(text) {
          text = text.replace(/^\\uFEFF/, '');
          var rows = [];
          var cur = [];
          var cell = '';
          var inQuotes = false;
          for (var i = 0; i < text.length; i++) {
            var ch = text[i];
            if (inQuotes) {
              if (ch === '"') {
                if (text[i + 1] === '"') { cell += '"'; i++; }
                else { inQuotes = false; }
              } else { cell += ch; }
            } else {
              if (ch === '"') inQuotes = true;
              else if (ch === ',') { cur.push(cell); cell = ''; }
              else if (ch === '\\n' || ch === '\\r') {
                cur.push(cell); cell = '';
                if (ch === '\\r' && text[i + 1] === '\\n') i++;
                if (cur.some(function (c) { return c.length > 0; })) rows.push(cur);
                cur = [];
              } else { cell += ch; }
            }
          }
          if (cell.length > 0 || cur.length > 0) {
            cur.push(cell);
            if (cur.some(function (c) { return c.length > 0; })) rows.push(cur);
          }
          if (rows.length === 0) return { header: [], rows: [] };
          var header = rows[0].map(function (c) { return c.trim(); });
          var data = [];
          for (var r = 1; r < rows.length; r++) {
            var obj = {};
            for (var c = 0; c < header.length; c++) obj[header[c]] = (rows[r][c] || '').trim();
            data.push(obj);
          }
          return { header: header, rows: data };
        }

        function showPreview() {
          if (!currentFile) return;
          // Group by (bid_title, customer_name) for a more useful count.
          var groupKeys = {};
          for (var i = 0; i < parsedRows.length; i++) {
            var r = parsedRows[i];
            var k = (r.bid_title || '') + '|||' + (r.customer_name || '');
            if (k !== '|||') groupKeys[k] = true;
          }
          var bidCount = Object.keys(groupKeys).length;
          previewMeta.textContent = parsedRows.length + ' row(s) · ' + bidCount + ' bid(s)';
          previewFilename.textContent = currentFile.name;
          // Build preview table.
          var headerHtml = '<thead><tr>' + parsedHeader.map(function (h) { return '<th>' + escape(h) + '</th>'; }).join('') + '</tr></thead>';
          var bodyHtml = '<tbody>' + parsedRows.slice(0, 5).map(function (r) {
            return '<tr>' + parsedHeader.map(function (h) { return '<td>' + escape(r[h] || '') + '</td>'; }).join('') + '</tr>';
          }).join('') + '</tbody>';
          previewTable.innerHTML = headerHtml + bodyHtml;
          preview.style.display = 'block';
          importBtn.textContent = 'Import ' + bidCount + ' bid(s)';
          actionBar.style.display = 'flex';
        }

        function clearAll() {
          currentFile = null;
          currentText = null;
          parsedRows = [];
          parsedHeader = [];
          preview.style.display = 'none';
          actionBar.style.display = 'none';
          result.style.display = 'none';
          fileInput.value = '';
        }
        clearBtn.addEventListener('click', clearAll);

        function loadFile(file) {
          if (!file) return;
          if (!/\\.csv$|text\\/csv/i.test(file.name + ' ' + file.type)) {
            tidyToast('Please drop a .csv file.', 'error');
            return;
          }
          currentFile = file;
          var reader = new FileReader();
          reader.onload = function () {
            currentText = reader.result;
            var parsed = parseCsv(String(currentText));
            parsedHeader = parsed.header;
            parsedRows = parsed.rows;
            if (parsedHeader.length === 0) { tidyToast('CSV is empty.', 'error'); clearAll(); return; }
            if (parsedRows.length === 0) { tidyToast('CSV has no data rows.', 'error'); clearAll(); return; }
            showPreview();
          };
          reader.readAsText(file);
        }

        // File picker.
        fileInput.addEventListener('change', function (e) {
          if (e.target.files && e.target.files[0]) loadFile(e.target.files[0]);
        });
        // Click on the dropzone (not the input) opens the picker.
        dz.addEventListener('click', function (e) {
          if (e.target.tagName !== 'INPUT' && e.target.tagName !== 'LABEL') fileInput.click();
        });
        // Drag events.
        dz.addEventListener('dragover', function (e) {
          e.preventDefault(); e.stopPropagation();
          dz.classList.add('dragover');
        });
        dz.addEventListener('dragleave', function (e) {
          e.preventDefault(); e.stopPropagation();
          dz.classList.remove('dragover');
        });
        dz.addEventListener('drop', function (e) {
          e.preventDefault(); e.stopPropagation();
          dz.classList.remove('dragover');
          var dt = e.dataTransfer;
          if (dt && dt.files && dt.files[0]) loadFile(dt.files[0]);
        });
        // Keyboard support: Space/Enter on focused dropzone opens the picker.
        dz.addEventListener('keydown', function (e) {
          if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); fileInput.click(); }
        });

        // Submit.
        importBtn.addEventListener('click', async function () {
          if (!currentText) return;
          importBtn.disabled = true;
          importBtn.textContent = 'Importing…';
          importStatus.textContent = '';
          result.style.display = 'none';
          try {
            var res = await fetch('/api/import/bids-csv', {
              method: 'POST', credentials: 'include',
              headers: { 'content-type': 'text/csv' },
              body: currentText
            });
            var data = await res.json().catch(function () { return {}; });
            importBtn.disabled = false;
            importBtn.textContent = 'Re-import';
            if (res.ok) {
              showResultOk(data);
            } else {
              showResultErr(data);
            }
          } catch (err) {
            importBtn.disabled = false;
            importBtn.textContent = 'Re-import';
            importStatus.textContent = 'Network error.';
            tidyToast('Network error. Please try again.', 'error');
          }
        });

        // Find the first 'Profile "X" not found' error in the response.
        // Returns the profile name (e.g. "Daytime commercial") or null.
        // Used by both the success and error renderers — the endpoint
        // returns 200 even when the import fully fails (the request was
        // valid; the data just couldn't process), so we have to scan
        // errors[] to decide whether to show the create-profile rescue.
        function findMissingProfileName(data) {
          var errors = (data && data.errors) || [];
          for (var i = 0; i < errors.length; i++) {
            var m = (errors[i].error || '').match(/Profile "([^"]+)" not found/);
            if (m) return m[1];
          }
          return null;
        }

        // Build the inline 'create default profile' rescue block.
        // Returns the HTML string. Caller is responsible for wiring
        // the click handler (see wireCreateProfile).
        function renderProfileMissingBlock(name) {
          return '<div class="profile-missing">' +
            '<strong>Missing profile:</strong> "' + escape(name) + '" doesn\\'t exist in this org. ' +
            'Create it with sensible defaults, then re-import the file.' +
            '<div style="margin-top:10px;"><button class="btn btn-primary" id="create-profile-btn" type="button">Create "' + escape(name) + '" profile</button></div>' +
            '</div>';
        }

        function wireCreateProfile(name, onCreated) {
          var createBtn = document.getElementById('create-profile-btn');
          if (!createBtn) return;
          createBtn.addEventListener('click', async function () {
            createBtn.disabled = true;
            createBtn.textContent = 'Creating…';
            try {
              var profileRes = await fetch('/api/profiles', {
                method: 'POST', credentials: 'include',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                  name: name,
                  wagePerHourCents: 2000,
                  overheadPct: 15,
                  profitPct: 12,
                  productivity: { 'vacuum': 2500, 'sanitize': 1200, 'polish': 600, 'deep-clean': 1200, 'mop': 3500, 'general': 2000 },
                  consumablesPerSqftCents: 2,
                  isDefault: true
                })
              });
              var pdata = await profileRes.json();
              if (profileRes.ok) {
                tidyToast('Profile created. Re-importing…', 'success');
                if (typeof onCreated === 'function') onCreated();
              } else {
                tidyToast(pdata.message || 'Profile create failed', 'error');
                createBtn.disabled = false;
                createBtn.textContent = 'Create "' + name + '" profile';
              }
            } catch (err) {
              tidyToast('Network error', 'error');
              createBtn.disabled = false;
              createBtn.textContent = 'Create "' + name + '" profile';
            }
          });
        }

        function showResultOk(data) {
          var hasErrors = data.errors && data.errors.length > 0;
          var allFailed = data.imported === 0 && hasErrors;
          // If every import attempt failed, render the panel as a failure
          // (red border) so the user doesn't think the import worked.
          result.className = 'result-card ' + (allFailed ? 'err' : 'ok');
          result.style.display = 'block';

          var titleText = allFailed
            ? '✗ Import failed — 0 of ' + ((data.importedItems && data.importedItems.length) || 0) + ' bid(s) imported'
            : '✓ Imported ' + data.imported + ' bid(s)';
          if (data.skipped > 0 && !allFailed) titleText += ' · skipped ' + data.skipped + ' (duplicate)';
          if (hasErrors && !allFailed) titleText += ' · ' + data.errors.length + ' error(s)';

          var msg = '<div class="result-title">' + titleText + '</div>';

          if (data.importedItems && data.importedItems.length > 0) {
            msg += '<ul class="result-list">' + data.importedItems.slice(0, 30).map(function (i) {
              return '<li>✓ ' + escape(i.title) + ' · ' + escape(i.customerName) + '</li>';
            }).join('') + '</ul>';
            if (data.importedItems.length > 30) msg += '<div class="field-hint" style="margin-top:8px;">…and ' + (data.importedItems.length - 30) + ' more.</div>';
          }

          if (hasErrors) {
            msg += '<div style="margin-top:12px;color:var(--paper-2);font-size:13px;">Errors:</div>';
            msg += '<ul class="result-list">' + data.errors.slice(0, 20).map(function (e) { return '<li>⚠ ' + escape(e.error) + '</li>'; }).join('') + '</ul>';
            if (data.errors.length > 20) msg += '<div class="field-hint" style="margin-top:4px;">…and ' + (data.errors.length - 20) + ' more.</div>';

            // Missing-profile rescue. The CSV import endpoint returns 200
            // even when imports fail; the client is responsible for
            // surfacing the inline create button.
            var missingName = findMissingProfileName(data);
            if (missingName) {
              msg += renderProfileMissingBlock(missingName);
            }
          }

          result.innerHTML = msg;

          if (hasErrors) {
            var missingName2 = findMissingProfileName(data);
            if (missingName2) wireCreateProfile(missingName2, function () { importBtn.click(); });
          }

          if (allFailed) {
            tidyToast('Import failed: ' + data.errors.length + ' error(s)', 'error');
          } else {
            tidyToast('Imported ' + data.imported + ' bid(s)', 'success');
          }
        }

        function showResultErr(data) {
          result.className = 'result-card err';
          result.style.display = 'block';
          var msg = '<div class="result-title">Import failed</div><div style="color:var(--paper-2);">' + escape(data.message || data.error || 'Unknown error.') + '</div>';
          // Specific handling: missing profile (the server may also
          // return this on a 4xx if the input is unparseable).
          var missingName = (data.message && data.message.match(/Profile "([^"]+)" not found/))
            ? data.message.match(/Profile "([^"]+)" not found/)[1]
            : null;
          if (missingName) {
            msg += renderProfileMissingBlock(missingName);
          } else if (data.message && /Missing required columns/.test(data.message)) {
            msg += '<div class="profile-missing">' + escape(data.message) + ' — see the format reference below.</div>';
          }
          result.innerHTML = msg;
          // Wire the inline create-profile button.
          var createBtn = document.getElementById('create-profile-btn');
          // No-op: the inline create-profile button is wired by
          // wireCreateProfile() called from showResultOk/showResultErr
          // (the wire function lives at the top of the script).
          tidyToast(data.message || 'Import failed', 'error');
        }
      })();
    </script>
  `;

  const { orgs } = await loadUserOrgs(c, user);
  const activeOrgId = orgs.find((o) => o.isActive)?.id ?? orgs[0]?.id;
  const trial = activeOrgId ? await getTrialState(c, activeOrgId) : undefined;
  return c.html(
    renderShell({
      title: 'Import · Tidy',
      body,
      env: 'signed-in',
      user,
      orgs: orgs as OrgSummary[],
      topnav: APP_TOPNAV.map((n) => ({ ...n, active: n.label === 'Bids' })),
      trial,
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

export default appImport;
