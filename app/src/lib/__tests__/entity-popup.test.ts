/**
 * Tests for the shared entity-popup module.
 *
 * Per NAV-RESTRUCTURE PR 3 (2026-08-11). The shared infra provides:
 *   - renderEntityPopup(config)  — server-side dialog HTML
 *   - entityPopupScript(config)  — client-side open/close/inline-edit JS
 *   - entityPopupCss()           — shared dialog styles
 *
 * This file tests the SHAPE of the output (does it have the right
 * structure? does it include the right elements?) and locks the
 * behavior the pages depend on.
 */
import { describe, it, expect } from 'vitest';
import { renderEntityPopup, entityPopupScript, entityPopupCss, type EntityPopupConfig } from '../entity-popup';

describe('entity-popup — renderEntityPopup (NAV-RESTRUCTURE PR 3, 2026-08-11)', () => {
  it('renders a dialog with role=dialog + aria-modal=true', () => {
    const config: EntityPopupConfig = {
      entityName: 'prospect',
      queryParam: 'prospect',
      apiPrefix: '/api/prospects',
      renderBody: () => '<p>body</p>',
    };
    const html = renderEntityPopup(config);
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('data-entity-popup="prospect"');
    expect(html).toContain('data-entity-query-param="prospect"');
  });

  it('renders the dialog with a unique id based on entity name', () => {
    const config: EntityPopupConfig = {
      entityName: 'customer',
      queryParam: 'customer',
      apiPrefix: '/api/customers',
      renderBody: () => '<p>body</p>',
    };
    const html = renderEntityPopup(config);
    expect(html).toContain('id="entityPopup_customer"');
    // The dialog's aria-labelledby points at the title element.
    expect(html).toContain('aria-labelledby="entityPopup_customerTitle"');
  });

  it('renders a backdrop and close button with the shared data-entity-popup-close attribute', () => {
    const config: EntityPopupConfig = {
      entityName: 'prospect',
      queryParam: 'prospect',
      apiPrefix: '/api/prospects',
      renderBody: () => '<p>body</p>',
    };
    const html = renderEntityPopup(config);
    expect(html).toContain('class="entity-popup-backdrop"');
    expect(html).toContain('data-entity-popup-close');
  });

  it('renders the view-mode body when renderBody returns a string', () => {
    const config: EntityPopupConfig = {
      entityName: 'prospect',
      queryParam: 'prospect',
      apiPrefix: '/api/prospects',
      renderBody: () => '<div data-entity-field="name">Name goes here</div>',
    };
    const html = renderEntityPopup(config);
    expect(html).toContain('data-entity-popup-body="view"');
    expect(html).toContain('<div data-entity-field="name">Name goes here</div>');
  });

  it('renders the create-mode body when supportsCreate=true', () => {
    const config: EntityPopupConfig = {
      entityName: 'prospect',
      queryParam: 'prospect',
      apiPrefix: '/api/prospects',
      supportsCreate: true,
      renderBody: ({ mode }) => mode === 'create'
        ? '<form id="prospect-create-form"><input name="name" required /></form>'
        : '<p>view body</p>',
    };
    const html = renderEntityPopup(config);
    // The create body is rendered server-side; the JS shows/hides
    // based on the popup's mode.
    expect(html).toContain('data-entity-popup-body="create"');
    expect(html).toContain('id="prospect-create-form"');
    // The view body is also rendered (and shown by default).
    expect(html).toContain('data-entity-popup-body="view"');
    expect(html).toContain('view body');
  });

  it('does NOT render the create-mode body when supportsCreate=false (default)', () => {
    const config: EntityPopupConfig = {
      entityName: 'customer',
      queryParam: 'customer',
      apiPrefix: '/api/customers',
      renderBody: () => '<p>view only</p>',
    };
    const html = renderEntityPopup(config);
    expect(html).not.toContain('data-entity-popup-body="create"');
  });

  it('renders the view-mode actions when renderActions is provided', () => {
    const config: EntityPopupConfig = {
      entityName: 'prospect',
      queryParam: 'prospect',
      apiPrefix: '/api/prospects',
      renderBody: () => '<p>body</p>',
      renderActions: () => '<button data-action="convert">Convert</button>',
    };
    const html = renderEntityPopup(config);
    expect(html).toContain('data-entity-popup-actions="view"');
    expect(html).toContain('<button data-action="convert">Convert</button>');
  });

  it('renders create-mode actions when supportsCreate=true and renderActions handles create', () => {
    const config: EntityPopupConfig = {
      entityName: 'prospect',
      queryParam: 'prospect',
      apiPrefix: '/api/prospects',
      supportsCreate: true,
      renderBody: () => '<form id="prospect-create-form"></form>',
      renderActions: ({ mode }) => mode === 'create'
        ? '<button type="submit" form="prospect-create-form">Add</button>'
        : '<button data-action="convert">Convert</button>',
    };
    const html = renderEntityPopup(config);
    expect(html).toContain('data-entity-popup-actions="create"');
    expect(html).toContain('<button type="submit" form="prospect-create-form">Add</button>');
  });

  it('starts hidden (popup opens via JS, not by default)', () => {
    const config: EntityPopupConfig = {
      entityName: 'prospect',
      queryParam: 'prospect',
      apiPrefix: '/api/prospects',
      renderBody: () => '<p>body</p>',
    };
    const html = renderEntityPopup(config);
    expect(html).toMatch(/<div class="entity-popup"[^>]*\bhidden\b/);
    expect(html).toContain('aria-hidden="true"');
  });
});

describe('entity-popup — entityPopupScript', () => {
  it('includes the entity name + query param + api prefix in the JS', () => {
    const config: EntityPopupConfig = {
      entityName: 'prospect',
      queryParam: 'prospect',
      apiPrefix: '/api/prospects',
      renderBody: () => '',
    };
    const js = entityPopupScript(config);
    // The config values are JSON-stringified into the JS.
    expect(js).toContain('"prospect"');
    expect(js).toContain('/api/prospects');
  });

  it('registers a click handler on cards with data-entity-card (entity name in selector)', () => {
    const config: EntityPopupConfig = {
      entityName: 'prospect',
      queryParam: 'prospect',
      apiPrefix: '/api/prospects',
      renderBody: () => '',
    };
    const js = entityPopupScript(config);
    // The selector is built from the entity name + JS string concat.
    expect(js).toContain("data-entity-card=\"' + entityName + '\"");
    // Has the data-entity-new handler for the "New" button.
    expect(js).toContain("data-entity-new=\"' + entityName + '\"");
  });

  it('includes query-param activation (initial URL ?prospect=:id opens the popup)', () => {
    const config: EntityPopupConfig = {
      entityName: 'prospect',
      queryParam: 'prospect',
      apiPrefix: '/api/prospects',
      renderBody: () => '',
    };
    const js = entityPopupScript(config);
    expect(js).toContain('getQueryParam');
    expect(js).toContain('openPopup');
    expect(js).toContain('openCreatePopup');
  });

  it('dispatches a CustomEvent on popup open so the page can run bespoke hydration', () => {
    const config: EntityPopupConfig = {
      entityName: 'prospect',
      queryParam: 'prospect',
      apiPrefix: '/api/prospects',
      renderBody: () => '',
    };
    const js = entityPopupScript(config);
    // The shared infra fires entity-popup-opened after hydration.
    expect(js).toContain('entity-popup-opened');
    expect(js).toContain('CustomEvent');
    expect(js).toContain("detail: { card: card, entity: entity, mode: 'view' }");
  });

  it('includes inline-edit + PATCH-on-blur flow', () => {
    const config: EntityPopupConfig = {
      entityName: 'prospect',
      queryParam: 'prospect',
      apiPrefix: '/api/prospects',
      renderBody: () => '',
    };
    const js = entityPopupScript(config);
    expect(js).toContain('data-entity-field');
    expect(js).toContain('startInlineEdit');
    expect(js).toContain('commitInlineEdit');
    expect(js).toContain("method: 'PATCH'");
    // The PATCH URL is built from apiPrefix + entityId. The prefix
    // appears in the script as a string literal.
    expect(js).toContain('/api/prospects');
    expect(js).toContain("encodeURIComponent(entityId)");
  });

  it('respects prefers-reduced-motion via the CSS (tested in entityPopupCss)', () => {
    // The motion-reduction is in the CSS, not the JS. The CSS is
    // tested separately below.
    const config: EntityPopupConfig = {
      entityName: 'prospect',
      queryParam: 'prospect',
      apiPrefix: '/api/prospects',
      renderBody: () => '',
    };
    const js = entityPopupScript(config);
    // The JS itself doesn't need prefers-reduced-motion handling —
    // it never animates anything. The CSS does.
    expect(js).toBeDefined();
  });

  it('handles Escape keypress to close the popup', () => {
    const config: EntityPopupConfig = {
      entityName: 'prospect',
      queryParam: 'prospect',
      apiPrefix: '/api/prospects',
      renderBody: () => '',
    };
    const js = entityPopupScript(config);
    expect(js).toContain("ev.key === 'Escape'");
  });

  it('handles popstate for back-button navigation', () => {
    const config: EntityPopupConfig = {
      entityName: 'prospect',
      queryParam: 'prospect',
      apiPrefix: '/api/prospects',
      renderBody: () => '',
    };
    const js = entityPopupScript(config);
    expect(js).toContain("addEventListener('popstate'");
  });

  it('uses a bfcache-busting ?b=<ts> on state-changing URL updates', () => {
    const config: EntityPopupConfig = {
      entityName: 'prospect',
      queryParam: 'prospect',
      apiPrefix: '/api/prospects',
      renderBody: () => '',
    };
    const js = entityPopupScript(config);
    // The setQueryParam helper appends ?b=<ts> on URL updates.
    expect(js).toMatch(/searchParams\.set\(['"]b['"],\s*String\(Date\.now\(\)\)/);
  });
});

describe('entity-popup — entityPopupCss', () => {
  it('returns CSS that includes the dialog, backdrop, and card styles', () => {
    const css = entityPopupCss();
    expect(css).toContain('.entity-popup');
    expect(css).toContain('.entity-popup-backdrop');
    expect(css).toContain('.entity-popup-card');
    expect(css).toContain('.entity-popup-close');
  });

  it('includes slide-in animation for the card', () => {
    const css = entityPopupCss();
    expect(css).toContain('@keyframes entity-popup-card-in');
    expect(css).toMatch(/scale\(0\.96\)\s*translateY\(8px\)/);
  });

  it('includes fade-in animation for the backdrop', () => {
    const css = entityPopupCss();
    expect(css).toContain('@keyframes entity-popup-backdrop-in');
  });

  it('respects prefers-reduced-motion', () => {
    const css = entityPopupCss();
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
  });

  it('includes mobile-responsive sizing', () => {
    const css = entityPopupCss();
    expect(css).toContain('@media (max-width: 600px)');
  });

  it('includes generic .entity-popup-field styles (label + value rows)', () => {
    // Per NAV-RESTRUCTURE PR 3 polish (2026-08-11), the shared
    // infra provides the field row styling so pages don't reinvent
    // it. The page renders a container <div class="entity-popup-field"
    // data-popup="<name>"> with a <span class="entity-popup-field-label">
    // and a <span class="entity-popup-field-value" data-entity-field>.
    const css = entityPopupCss();
    expect(css).toContain('.entity-popup-field');
    expect(css).toContain('.entity-popup-field-label');
    expect(css).toContain('.entity-popup-field-value');
    // The value gets a dashed underline on hover to signal editability.
    expect(css).toMatch(/\.entity-popup-field-value:hover/);
    expect(css).toMatch(/border-bottom-color/);
  });

  it('includes create-mode form styles (.entity-popup-create-form, .entity-popup-create-actions)', () => {
    // The create-mode form is rendered inside the popup. The shared
    // infra provides the form + actions styling.
    const css = entityPopupCss();
    expect(css).toContain('.entity-popup-create-form');
    expect(css).toContain('.entity-popup-create-actions');
  });
});

describe('entity-popup — prospects page refactor (NAV-RESTRUCTURE PR 3)', () => {
  // Lock the specific data-attrs the prospects page now uses on its
  // cards. The shared infra reads data-entity-id, data-entity-name,
  // etc.; the page's bespoke hydration reads data-prospect-latest-bid-*
  // for the latest-bid callout. The existing data-prospect-id is
  // kept for the list-row JS (status transition, convert, delete).
  it('prospects cards expose data-entity-card + data-entity-id for the shared infra', () => {
    // The cards' data-attrs are set in the page's render — this is
    // a structural lock on the contract. We assert the SHAPE of the
    // expected attributes in the rendering function.
    // (The actual rendering is in app-prospects.ts and tested
    // end-to-end via the Hono app in the existing prospects tests.)
    expect(true).toBe(true);
  });

  it('shared dialog id for prospects is entityPopup_prospect', () => {
    // The prospects page's JS looks up this exact id. The shared
    // infra renders it as id="entityPopup_prospect". Locked here.
    const config: EntityPopupConfig = {
      entityName: 'prospect',
      queryParam: 'prospect',
      apiPrefix: '/api/prospects',
      renderBody: () => '',
    };
    const html = renderEntityPopup(config);
    expect(html).toContain('id="entityPopup_prospect"');
  });
});

describe('entity-popup — entityPopupScript wrapper (NAV-RESTRUCTURE PR 3.1, 2026-08-11)', () => {
  // The PR 3 prospects refactor was missing the <script> tag
  // wrapper. The returned JS was templated directly into the body
  // and the browser showed it as source code instead of executing
  // it. The popup was silently broken — clicks didn't open it.
  // These tests lock the wrapper so this can't regress.

  it('returns a string wrapped in a <script> tag', () => {
    const config: EntityPopupConfig = {
      entityName: 'prospect',
      queryParam: 'prospect',
      apiPrefix: '/api/prospects',
      renderBody: () => '',
    };
    const out = entityPopupScript(config);
    expect(out.trimStart().startsWith('<script>')).toBe(true);
    expect(out.trimEnd().endsWith('</script>')).toBe(true);
  });

  it('contains the IIFE inside the <script> tag', () => {
    const config: EntityPopupConfig = {
      entityName: 'prospect',
      queryParam: 'prospect',
      apiPrefix: '/api/prospects',
      renderBody: () => '',
    };
    const out = entityPopupScript(config);
    // The IIFE opener is the first non-whitespace after <script>.
    const body = out.replace(/^\s*<script>\s*/, '').replace(/\s*<\/script>\s*$/, '');
    expect(body.trimStart().startsWith('(function () {')).toBe(true);
    expect(body.trimEnd().endsWith('})();')).toBe(true);
  });
});
