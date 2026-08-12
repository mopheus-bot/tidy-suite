/**
 * Shared button render helper for the SaaS app.
 *
 * v0.10 button system (locked 2026-08-12). The headline system: pill,
 * glassy, slight extrusion, glow. Four variants. Designed to work on
 * both dark and cream surfaces via translucent backgrounds.
 *
 * Use this for ALL new buttons. Existing `<button class="btn-primary">`
 * markup will pick up the new style automatically from PAGE_CSS — this
 * helper exists for the cases where the caller wants programmatic
 * variant/size/disabled selection without hand-rolling the classes.
 *
 *   renderButton({ variant: 'cta', children: 'Start trial', href: '/trial' })
 *   → <a href="/trial" class="btn btn-cta">Start trial</a>
 *
 *   renderButton({ variant: 'primary', type: 'submit', children: 'Save' })
 *   → <button type="submit" class="btn btn-primary">Save</button>
 *
 *   renderButton({ variant: 'primary', size: 'sm', disabled: true, children: 'Locked' })
 *   → <button type="button" class="btn btn-primary btn-sm" disabled aria-disabled="true">Locked</button>
 *
 * Anatomy (visualized for primary):
 *   ┌──────────────────────────────┐ ← top edge highlight
 *   │  ↑ top face (glass + gradient) │  bulge = glass + lit top
 *   │  label + icon                  │
 *   │  ↓ bottom face (darker)      │  underside = inset shadow
 *   └──────────────────────────────┘ ← drop shadow (the weight)
 *   ░░░░ pill glow ░░░░░░░░░░░░░░░  (0 0 Npx variant-glow)
 *
 * On hover: gradient deepens, glow brightens, button lifts -1px.
 * On active: shadow collapses, button flattens, glow dims.
 * On focus-visible: 3px purple ring (consistent with inputs).
 * Disabled: 0.5 opacity, no pointer events.
 */

export type ButtonVariant = 'cta' | 'primary' | 'secondary' | 'alternate';
export type ButtonSize = 'sm' | 'md' | 'lg';

export type ButtonOpts = {
  /** Visual variant. Required. */
  variant: ButtonVariant;
  /** Size. Default 'md'. */
  size?: ButtonSize;
  /** When set, renders an <a href> instead of a <button>. */
  href?: string;
  /** Button type attribute. Default 'button'. Ignored when href is set. */
  type?: 'submit' | 'button' | 'reset';
  /** Disabled state. Sets both `disabled` and `aria-disabled`. */
  disabled?: boolean;
  /** Inner HTML. Use for icon + label combos (e.g. `<svg>...</svg> Save`). */
  children: string;
  /** Additional class names (escape hatch). */
  className?: string;
  /** Element id. */
  id?: string;
  /** Name attribute (form buttons only). */
  name?: string;
  /** Value attribute (form buttons only). */
  value?: string;
  /** Form id (form buttons only — associates with a form by id). */
  form?: string;
  /** ARIA label override. */
  ariaLabel?: string;
  /** Inline onclick handler (escape hatch). */
  onClick?: string;
  /** Data attributes, e.g. { 'entity-new': 'prospect' }. */
  data?: Record<string, string>;
  /** Title attribute (tooltip). */
  title?: string;
};

const VARIANT_CLASS: Record<ButtonVariant, string> = {
  cta: 'btn-cta',
  primary: 'btn-primary',
  secondary: 'btn-secondary',
  alternate: 'btn-alternate',
};

const SIZE_CLASS: Record<ButtonSize, string> = {
  sm: 'btn-sm',
  md: '',
  lg: 'btn-lg',
};

/** Render a button (or anchor when href is set). The `children` HTML
 *  is inserted verbatim — caller is responsible for escaping any
 *  user-controlled text. */
export function renderButton(opts: ButtonOpts): string {
  const variantClass = VARIANT_CLASS[opts.variant];
  const sizeClass = SIZE_CLASS[opts.size ?? 'md'];
  const classes = ['btn', variantClass, sizeClass, opts.className]
    .filter(Boolean)
    .join(' ');
  const classAttr = ` class="${classes}"`;
  const dataAttrs = opts.data
    ? Object.entries(opts.data)
        .map(([k, v]) => ` data-${k}="${escape(v)}"`)
        .join('')
    : '';
  const commonAttrs = [
    opts.id ? ` id="${escape(opts.id)}"` : '',
    opts.name ? ` name="${escape(opts.name)}"` : '',
    opts.value ? ` value="${escape(opts.value)}"` : '',
    opts.form ? ` form="${escape(opts.form)}"` : '',
    opts.ariaLabel ? ` aria-label="${escape(opts.ariaLabel)}"` : '',
    opts.title ? ` title="${escape(opts.title)}"` : '',
    opts.onClick ? ` onclick="${escape(opts.onClick)}"` : '',
    opts.disabled ? ' disabled aria-disabled="true"' : '',
    dataAttrs,
  ].join('');

  if (opts.href !== undefined) {
    return `<a href="${escape(opts.href)}"${classAttr}${commonAttrs}>${opts.children}</a>`;
  }
  const typeAttr = ` type="${opts.type ?? 'button'}"`;
  return `<button${typeAttr}${classAttr}${commonAttrs}>${opts.children}</button>`;
}

// Local escape helper. The page.ts `escape` is not imported here to
// avoid a circular import (page.ts imports from many lib files; the
// button helper is also called by routes that import page.ts). The
// helper is identical to the one in entity-popup.ts and page.ts —
// when we consolidate escapers into a single lib, this can drop the
// duplicate.
function escape(s: string): string {
  return String(s).replace(/[&<>"']/g, function (c) {
    const m: Record<string, string> = {
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    };
    return m[c] || c;
  });
}
