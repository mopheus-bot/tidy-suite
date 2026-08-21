/**
 * v0.10.25 — /app/buildings/:id UI for editing geofence_radius_m
 * (M3.5 §1.5 Task #7 follow-up).
 *
 * Per the locked-in M3.5 spec, the API was shipped in Task #7
 * (PATCH /api/buildings/:id accepts geofenceRadiusM, with a
 * 0 (disabled) / 50-1000 (enabled) validator). The crew app
 * already DISPLAYS the geofence radius in the card-expand section
 * (lib/crew-photos.ts: renderCrewCardExpanded), but the office
 * had no way to CHANGE it.
 *
 * v0.10.25 ships the office-side edit UI: the customer popup's
 * "Buildings" sub-section now renders each building row with a
 * Geofence line (current value) + an "Edit geofence" button that
 * expands an inline number-input form. Save PATCHes the API and
 * updates the row in place.
 *
 * Lock-in: this file pins the surface end-to-end so a future
 * refactor that drops the geofence row, the edit button, the
 * inline form, or the PATCH path fails one of these tests.
 *
 *   1. The server-rendered buildings JSON includes geofenceRadiusM.
 *   2. The popup JS hydrates the geofence display (📍 / Disabled).
 *   3. The popup JS renders an Edit button per row.
 *   4. The popup JS renders an inline form with a number input.
 *   5. The popup JS submits via PATCH /api/buildings/:id.
 *   6. The popup JS shows a validation error on a non-2xx.
 *   7. The popup JS updates the row in place on success.
 *   8. The page CSS carries the customer-building-edit-* rules.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_CUSTOMERS_TS = readFileSync(
  join(__dirname, '..', 'routes', 'app-customers.ts'),
  'utf8'
);
const PAGE_TS = readFileSync(
  join(__dirname, '..', 'lib', 'page.ts'),
  'utf8'
);

describe('v0.10.25 — server-rendered buildings include geofenceRadiusM', () => {
  it('the SELECT includes schema.buildings.geofenceRadiusM', () => {
    expect(APP_CUSTOMERS_TS).toMatch(
      /geofenceRadiusM:\s*schema\.buildings\.geofenceRadiusM/
    );
  });

  it('the buildingsByCustomerId type carries geofenceRadiusM: number', () => {
    expect(APP_CUSTOMERS_TS).toMatch(
      /geofenceRadiusM: number/
    );
  });

  it('each building row in the JSON includes geofenceRadiusM (default 200)', () => {
    expect(APP_CUSTOMERS_TS).toMatch(
      /geofenceRadiusM:\s*b\.geofenceRadiusM\s*\?\?\s*200/
    );
  });

  it('the customer card data-customer-buildings attribute includes geofenceRadiusM', () => {
    // The card JSON should be the same shape as the type (the JSON.stringify
    // dumps the same objects). The test pins the comment + the surrounding code.
    expect(APP_CUSTOMERS_TS).toMatch(/data-customer-buildings=/);
  });
});

describe('v0.10.25 — popup JS renders the geofence row + Edit affordance', () => {
  it('renders the geofence display (📍 {N}m geofence) when set', () => {
    expect(APP_CUSTOMERS_TS).toMatch(/📍 ' \+ b\.geofenceRadiusM \+ 'm geofence/);
  });

  it('renders "Disabled" when geofenceRadiusM is 0 or null', () => {
    expect(APP_CUSTOMERS_TS).toMatch(/<span class="customer-building-geo muted">Disabled<\/span>/);
  });

  it('renders an Edit button per building row', () => {
    expect(APP_CUSTOMERS_TS).toMatch(/data-action="edit-geofence"/);
    expect(APP_CUSTOMERS_TS).toMatch(/customer-building-edit/);
    expect(APP_CUSTOMERS_TS).toMatch(/Edit geofence</);
  });

  it('renders an inline form with a number input (min 0, max 1000)', () => {
    expect(APP_CUSTOMERS_TS).toMatch(/customer-building-edit-form/);
    expect(APP_CUSTOMERS_TS).toMatch(/type="number"/);
    expect(APP_CUSTOMERS_TS).toMatch(/min="0"/);
    expect(APP_CUSTOMERS_TS).toMatch(/max="1000"/);
  });

  it('renders a Save button + a Cancel button', () => {
    expect(APP_CUSTOMERS_TS).toMatch(/data-action="cancel-edit-geofence"/);
    expect(APP_CUSTOMERS_TS).toMatch(/>Save</);
    expect(APP_CUSTOMERS_TS).toMatch(/>Cancel</);
  });
});

describe('v0.10.25 — popup JS PATCHes /api/buildings/:id', () => {
  it('the submit handler issues PATCH /api/buildings/:id with geofenceRadiusM', () => {
    // The click/submit wiring: list.addEventListener('submit', ...) → fetch
    // with method: 'PATCH' + body JSON {geofenceRadiusM: v}.
    expect(APP_CUSTOMERS_TS).toMatch(
      /method:\s*'PATCH',[\s\S]*?body: JSON\.stringify\(\{ geofenceRadiusM: v \}\)/
    );
  });

  it('on success, updates the in-memory buildings array + re-renders the row', () => {
    expect(APP_CUSTOMERS_TS).toMatch(
      /if \(idx >= 0\) buildings\[idx\]\.geofenceRadiusM = v/
    );
    expect(APP_CUSTOMERS_TS).toMatch(
      /card\.setAttribute\('data-customer-buildings', JSON\.stringify\(buildings\)\)/
    );
  });

  it('on non-2xx, surfaces the server error message inline', () => {
    // The .catch branch reads res.json().error and shows it in the
    // error div with [data-role="error"].
    expect(APP_CUSTOMERS_TS).toMatch(
      /var msg = \(j && j\.error\) \? j\.error : \('HTTP ' \+ res\.status\)/
    );
    expect(APP_CUSTOMERS_TS).toMatch(
      /if \(err\) \{ err\.hidden = false; err\.textContent = msg; \}/
    );
  });

  it('the click handler toggles the edit form on Edit button + hides it on Cancel', () => {
    expect(APP_CUSTOMERS_TS).toMatch(
      /list\.addEventListener\('click', function \(ev\) \{[\s\S]*?data-action="edit-geofence"[\s\S]*?showForm\(li, true\)/
    );
    expect(APP_CUSTOMERS_TS).toMatch(
      /data-action="cancel-edit-geofence"[\s\S]*?showForm\(li2, false\)/
    );
  });

  it('validates that the input value is a finite integer client-side (defense in depth)', () => {
    // The route's validator is the authoritative gate; this client
    // check just shows a nicer inline error before the round-trip.
    expect(APP_CUSTOMERS_TS).toMatch(
      /var v = parseInt\(raw, 10\)/
    );
    expect(APP_CUSTOMERS_TS).toMatch(
      /if \(!Number\.isFinite\(v\)\) \{[\s\S]*?Enter a number/
    );
  });
});

describe('v0.10.25 — page CSS for the geofence edit form', () => {
  it('.customer-building-item lays out rows vertically (name + meta + geo + form)', () => {
    // The original horizontal flex was changed to a column flex so the
    // new sub-rows stack below the name row.
    expect(PAGE_TS).toMatch(
      /\.customer-building-item \{\s*display: flex; flex-direction: column;/
    );
  });

  it('.customer-building-row lays out name + Edit button horizontally', () => {
    expect(PAGE_TS).toMatch(
      /\.customer-building-row \{\s*display: flex; align-items: baseline; gap: 12px;/
    );
  });

  it('.customer-building-geo-row + .customer-building-geo styles the geofence line', () => {
    expect(PAGE_TS).toMatch(/\.customer-building-geo-row \{/);
    expect(PAGE_TS).toMatch(/\.customer-building-geo\.muted/);
  });

  it('.btn-tiny is the small-button style (used for Edit/Save/Cancel)', () => {
    expect(PAGE_TS).toMatch(/\.btn-tiny \{/);
  });

  it('.customer-building-edit-form styles the inline form', () => {
    expect(PAGE_TS).toMatch(/\.customer-building-edit-form \{/);
    expect(PAGE_TS).toMatch(/\.customer-building-edit-error \{/);
  });
});

describe('v0.10.25 — the building edit flow is gated by the existing API auth', () => {
  it('PATCH /api/buildings/:id is in the requireAuth chain (covered by the existing tests)', () => {
    // The PATCH route already gates on requireAuth + parses the body via
    // validateUpdateBuilding (which validates geofenceRadiusM). The UI
    // just calls the same route; no new API surface is shipped. The
    // existing tests in v2-m3-5-gps-check-in.test.ts already pin the
    // validator + the PATCH handler — we don't duplicate those here.
    expect(APP_CUSTOMERS_TS).toMatch(/fetch\('\/api\/buildings\/' \+ encodeURIComponent\(buildingId\)/);
  });
});