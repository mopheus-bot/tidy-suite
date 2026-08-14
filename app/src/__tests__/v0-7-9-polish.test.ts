/**
 * Tests for the v0.7.9 polish pass (2026-08-14).
 *
 * v0.7.9 closes two IA-V3 §15.2 follow-ups:
 *   1. Dynamic row editor for the + New Building Template popup
 *      (replaces the v0.7.3 JSON textarea — mirrors the bid
 *      templates v1.1 row editor for `areaDefaults`).
 *   2. Inline-edit drawer for bid templates (currently create-only
 *      with per-row delete; click-row-to-edit is a follow-up). The
 *      inline-edit is a ?edit=:id query-param popup, not a true
 *      side drawer — same dialog as the create popup, prefilled
 *      + PATCH on submit.
 *
 * Why source-read tests: both changes are HTML+JS bundles shipped
 * from the server, plus route-handler query-param handling. The
 * shape of the rendered output is the source of truth; these tests
 * lock the contract so a refactor that silently drops the row
 * editor, the prefill, or the PATCH branch fails fast.
 *
 * Scope:
 *   - Building templates form: row editor HTML + IIFE + hidden
 *     JSON field + form submit handler.
 *   - Bid templates form: prefill data-initial-rows, data-mode +
 *     data-template-id attributes, PATCH vs POST logic in the IIFE,
 *     GET handler ?edit=:id detection.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const BUILDING_TPL_ROUTE = join(__dirname, '..', 'routes', 'app-customers-building-templates.ts');
const BID_TPL_ROUTE = join(__dirname, '..', 'routes', 'app-prospects-templates.ts');

function readSrc(p: string): string {
  return readFileSync(p, 'utf8');
}

// =============================================================================
// Building templates row editor
// =============================================================================

describe('v0.7.9 building templates row editor (replaces JSON textarea)', () => {
  const src = readSrc(BUILDING_TPL_ROUTE);

  it('replaces the JSON textarea with a row editor container + Add button + hidden JSON input', () => {
    // The v0.7.3 form had a single <textarea data-entity-field="areaDefaults">.
    // v0.7.9 replaces it with a row editor: a #bta-rows container,
    // a #bta-add-row button, and a hidden #bta-json input that the
    // row editor writes the assembled JSON to.
    expect(src).toMatch(/<div class="bta-rows" id="bta-rows" aria-label="Area defaults"><\/div>/);
    expect(src).toMatch(/<button type="button" class="btn bta-add-row" id="bta-add-row">\+\s*Add area<\/button>/);
    expect(src).toMatch(/<input type="hidden" data-entity-field="areaDefaults" name="areaDefaults" id="bta-json" required \/>/);
    // The old textarea is gone.
    expect(src).not.toMatch(/<textarea class="form-input mono" data-entity-field="areaDefaults" name="areaDefaults" required rows="6"/);
  });

  it('renders a summary footer (total pct + row count) for the row editor', () => {
    // The summary footer is the v1.1 visual recipe: a tinted bar
    // with the live total pct + the row count.
    expect(src).toContain('id="bta-total-pct"');
    expect(src).toContain('id="bta-row-count"');
    expect(src).toMatch(/<div class="bta-summary" id="bta-summary" aria-live="polite">/);
  });

  it('defines the row editor IIFE (buildRow + renumber + recalc + Add button wire)', () => {
    // The IIFE wires the row editor: buildRow(idx, prefill) creates
    // a row, renumber() updates aria-labels, recalc() updates the
    // summary footer + writes the hidden JSON, and the Add button
    // handler creates a new row.
    expect(src).toMatch(/function buildRow\(idx,\s*prefill\)/);
    expect(src).toMatch(/function renumber\(\)/);
    expect(src).toMatch(/function recalc\(\)/);
    expect(src).toMatch(/addBtn\.addEventListener\(['"]click['"],\s*function\s*\(\)\s*{\s*buildRow\(rows\.children\.length\)/);
    // The IIFE builds an initial row so the form isn't empty on
    // first paint.
    expect(src).toMatch(/buildRow\(0,\s*\{ name: '',\s*pct: '',\s*task: '' \}\)/);
  });

  it('recalc writes the assembled JSON array to the hidden #bta-json input', () => {
    // The submit handler reads the hidden input's value (JSON
    // string) and parses it. recalc() is the function that
    // populates it.
    expect(src).toMatch(/jsonInput\.value\s*=\s*JSON\.stringify\(arr\)/);
    // The form submit reads the hidden input (NOT the old textarea).
    expect(src).toMatch(/form\.querySelector\('\[data-entity-field="areaDefaults"\]'\)\.value\.trim\(\)/);
  });

  it('includes the v0.7.9 row editor CSS (bta-row, bta-add-row, bta-summary) in the styles', () => {
    // Visual recipe mirrors the bid templates v1.1 row editor.
    expect(src).toMatch(/\.bta-rows\s*\{\s*display:\s*flex;\s*flex-direction:\s*column/);
    expect(src).toMatch(/\.bta-row\s*\{\s*display:\s*grid;\s*grid-template-columns:\s*1fr\s+80px\s+1fr\s+28px/);
    expect(src).toMatch(/\.bta-add-row\s*\{/);
    expect(src).toMatch(/\.bta-row-remove\s*\{/);
    expect(src).toMatch(/\.bta-summary\s*\{/);
  });
});

// =============================================================================
// Bid templates inline-edit (?edit=:id)
// =============================================================================

describe('v0.7.9 bid templates inline-edit (?edit=:id)', () => {
  const src = readSrc(BID_TPL_ROUTE);

  it('row is now a real link to the edit popup (was a role="button" placeholder)', () => {
    // v0.7.3: the row body was a <div role="button" tabindex="0"
    // aria-label="Open X (coming soon)">. v0.7.9: the row body is
    // an <a href="?edit=:id"> so click + Enter + middle-click all
    // work natively. Keyboard / screen-reader users get the link
    // semantics for free.
    expect(src).toMatch(/<a class="bid-template-row" href="\/app\/prospects\/templates\?edit=/);
    expect(src).toMatch(/data-template-edit="/);
    // The old role="button" placeholder is gone.
    expect(src).not.toMatch(/<div class="bid-template-row" role="button" tabindex="0" aria-label="Open .* coming soon">/);
  });

  it('buildCreateBody accepts a mode + optional template (prefill) and renders the form accordingly', () => {
    // The function signature changed from no-arg to { mode, template? }.
    // In edit mode, the name input is prefilled with the template's
    // name, the submit button says "Save changes", and the form
    // carries data-mode="edit" + data-template-id.
    expect(src).toMatch(/function buildCreateBody\(opts:\s*\{\s*mode:\s*'create'\s*\|\s*'edit';\s*template\?/);
    expect(src).toMatch(/const initialName\s*=\s*isEdit\s*\?\s*escape\(template!\.name\)\s*:\s*''/);
    expect(src).toMatch(/const submitLabel\s*=\s*isEdit\s*\?\s*'Save changes'\s*:\s*'Create template'/);
    // The form carries data-mode + data-template-id in edit mode.
    expect(src).toMatch(/data-mode="edit" data-template-id="/);
    expect(src).toMatch(/data-mode="create"/);
  });

  it('serializes the existing lineItems into data-initial-rows for the edit form', () => {
    // The script reads data-initial-rows to pre-build N rows. The
    // server pre-renders this attribute as a JSON array of
    // { desc, task, hours, rate } objects. hoursX100 → hours
    // (decimal), rateCentsPerHour → rate (decimal $).
    expect(src).toMatch(/data-initial-rows="/);
    expect(src).toMatch(/hours:\s*\(li\.hoursX100\s*\/\s*100\)\.toString\(\)/);
    expect(src).toMatch(/rate:\s*\(li\.rateCentsPerHour\s*\/\s*100\)\.toFixed\(2\)/);
  });

  it('script IIFE reads data-initial-rows + pre-builds rows in edit mode', () => {
    // The script's row editor accepts prefill via buildRow(idx, prefill).
    // In edit mode, it reads data-initial-rows and calls buildRow
    // once per existing line item. In create mode, it falls back
    // to a single empty row.
    expect(src).toMatch(/var initialRows=\[\];/);
    expect(src).toMatch(/initialRows=JSON\.parse\(rows\.getAttribute\("data-initial-rows"\)\|\|"\[\]"\)/);
    expect(src).toMatch(/if\(initialRows\.length>0\)\{[^}]*initialRows\.forEach\(function\(r,i\)\{buildRow\(i,/);
    expect(src).toMatch(/buildRow\(0,\{desc:"",task:"",hours:"",rate:""\}\)/);
  });

  it('script PATCHes vs POSTs based on data-mode', () => {
    // data-mode="edit" + data-template-id → PATCH /api/bid-templates/:id.
    // data-mode="create" → POST /api/bid-templates.
    expect(src).toMatch(/var isFormEdit\s*=\s*f\.getAttribute\("data-mode"\)\s*===\s*"edit"/);
    expect(src).toMatch(/var formTemplateId\s*=\s*f\.getAttribute\("data-template-id"\)\s*\|\|\s*""/);
    expect(src).toMatch(/var url\s*=\s*isFormEdit\s*\?\s*\("\/api\/bid-templates\/"\s*\+\s*encodeURIComponent\(formTemplateId\)\)\s*:\s*"\/api\/bid-templates"/);
    expect(src).toMatch(/var method\s*=\s*isFormEdit\s*\?\s*"PATCH"\s*:\s*"POST"/);
  });

  it('GET handler detects ?edit=:id and fetches the template for the prefilled form', () => {
    // The handler reads the edit query param, looks up the row by
    // id + orgId (so cross-org edits 404), and passes the data to
    // buildCreateBody. If the row is not found, the popup stays
    // closed and the user sees the list.
    expect(src).toMatch(/const editId\s*=\s*c\.req\.query\('edit'\)\s*\?\?\s*''/);
    expect(src).toMatch(/where\(and\(eq\(schema\.bidTemplates\.id,\s*editId\),\s*eq\(schema\.bidTemplates\.orgId,\s*orgId\)\)\)/);
    expect(src).toMatch(/editTemplate\s*=\s*\{\s*id:\s*r\.id,\s*name:\s*r\.name,\s*lineItems:\s*safeItems\s*\}/);
  });
});
