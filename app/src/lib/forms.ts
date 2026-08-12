/**
 * Shared form input render helpers for the SaaS app.
 *
 * v0.10 input system (locked 2026-08-12). The headline system: pill,
 * glassy, slight extrusion, purple focus. The new prospects popup
 * form is the gold standard — see the .form-input / .form-textarea
 * classes in PAGE_CSS.
 *
 *   renderInput({ name: 'email', type: 'email', placeholder: 'you@biz.com' })
 *   → <input class="form-input" type="email" id="email" name="email" placeholder="you@biz.com" autocomplete="email" inputmode="email">
 *
 *   renderTextarea({ name: 'notes', placeholder: 'Anything else?' })
 *   → <textarea class="form-textarea" id="notes" name="notes" placeholder="Anything else?"></textarea>
 *
 * Use these for ALL new form fields. Existing raw `<input class="form-input">`
 * markup will pick up the new style from PAGE_CSS — these helpers
 * exist for the cases where the caller wants programmatic attrs
 * (autocomplete, maxLength, inputmode, etc.) without hand-rolling them.
 *
 *   renderInput({
 *     name: 'wage', type: 'number', value: 2250,
 *     autoComplete: 'off', inputMode: 'decimal', maxLength: 8
 *   })
 *
 * The .form-name / .form-name-static classes (the purple pill) are
 * not wrapped here — they have their own renderer in entity-popup.ts
 * (renderEntityNameField) and are entity-popup-specific. New code
 * that needs the purple pill should use that renderer or copy its
 * pattern. Inputs and textareas are the generic primitives — those
 * live here.
 */

export type InputType = 'text' | 'email' | 'tel' | 'url' | 'number' | 'search' | 'password';

export type InputOpts = {
  /** Field name (also used as id base). */
  name: string;
  /** Input type. Default 'text'. */
  type?: InputType;
  /** Default value (for create forms or pre-filled edits). */
  value?: string | number;
  /** Placeholder. */
  placeholder?: string;
  /** Max length. */
  maxLength?: number;
  /** Required. Adds the `required` attribute. */
  required?: boolean;
  /** Disabled. */
  disabled?: boolean;
  /** Read-only. */
  readOnly?: boolean;
  /** inputmode hint for mobile keyboards. Auto-derived from type if unset. */
  inputMode?: 'text' | 'numeric' | 'decimal' | 'tel' | 'email' | 'url' | 'search';
  /** autocomplete hint. Auto-derived from name + type if unset. */
  autoComplete?: string;
  /** Min value (number inputs). */
  min?: number;
  /** Max value (number inputs). */
  max?: number;
  /** Step (number inputs). Default 'any'. */
  step?: number | 'any';
  /** ARIA label override. */
  ariaLabel?: string;
  /** Title attribute. */
  title?: string;
  /** Id (defaults to the name). */
  id?: string;
  /** Additional class names (escape hatch). */
  className?: string;
  /** Data attributes. */
  data?: Record<string, string>;
};

export type TextareaOpts = {
  name: string;
  value?: string;
  placeholder?: string;
  maxLength?: number;
  required?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  rows?: number;
  ariaLabel?: string;
  title?: string;
  id?: string;
  className?: string;
  data?: Record<string, string>;
};

/** Derive the right `inputmode` from an input type. Returns the
 *  hint that mobile keyboards should use. Falls back to 'text'. */
function deriveInputMode(type: InputType | undefined): NonNullable<InputOpts['inputMode']> {
  switch (type) {
    case 'email':   return 'email';
    case 'tel':     return 'tel';
    case 'url':     return 'url';
    case 'number':  return 'decimal';
    case 'search':  return 'search';
    default:        return 'text';
  }
}

/** Derive a sensible `autocomplete` hint from the field name +
 *  type. Returns the empty string when there's no good hint. */
function deriveAutoComplete(name: string, type: InputType | undefined): string {
  const n = name.toLowerCase();
  if (type === 'email' || n === 'email' || n.includes('email')) return 'email';
  if (type === 'tel' || n === 'phone' || n.includes('phone')) return 'tel';
  if (n === 'name' || n === 'contactname' || n.endsWith('name')) return 'name';
  if (n === 'address' || n.endsWith('address')) return 'street-address';
  if (n === 'city') return 'address-level2';
  if (n === 'state' || n === 'region') return 'address-level1';
  if (n === 'zip' || n === 'zipcode' || n === 'postal') return 'postal-code';
  if (n === 'company' || n === 'organization') return 'organization';
  if (n === 'notes' || n === 'description' || n === 'comment') return 'off';
  return 'off';
}

/** Render a pill input. The `name` is required and is also used as
 *  the id base (override with `id` if you need a different id for
 *  label-for wiring). All user-controlled text in `value` is
 *  escaped. */
export function renderInput(opts: InputOpts): string {
  const id = opts.id ?? opts.name;
  const type = opts.type ?? 'text';
  const inputMode = opts.inputMode ?? deriveInputMode(type);
  const autoComplete = opts.autoComplete ?? deriveAutoComplete(opts.name, type);
  const acAttr = autoComplete ? ` autocomplete="${autoComplete}"` : ' autocomplete="off"';
  const imAttr = inputMode ? ` inputmode="${inputMode}"` : '';
  const numAttrs = type === 'number'
    ? `${opts.min !== undefined ? ` min="${opts.min}"` : ''}${opts.max !== undefined ? ` max="${opts.max}"` : ''}${opts.step !== undefined ? ` step="${opts.step}"` : ` step="any"`}`
    : '';
  const valAttr = opts.value !== undefined ? ` value="${escape(String(opts.value))}"` : '';
  const classes = ['form-input', opts.className].filter(Boolean).join(' ');
  const dataAttrs = opts.data
    ? Object.entries(opts.data).map(([k, v]) => ` data-${k}="${escape(v)}"`).join('')
    : '';
  return `<input class="${classes}" type="${type}" id="${escape(id)}" name="${escape(opts.name)}"${valAttr}${opts.placeholder ? ` placeholder="${escape(opts.placeholder)}"` : ''}${opts.maxLength ? ` maxlength="${opts.maxLength}"` : ''}${opts.required ? ' required' : ''}${opts.disabled ? ' disabled' : ''}${opts.readOnly ? ' readonly' : ''}${acAttr}${imAttr}${numAttrs}${opts.ariaLabel ? ` aria-label="${escape(opts.ariaLabel)}"` : ''}${opts.title ? ` title="${escape(opts.title)}"` : ''}${dataAttrs} />`;
}

/** Render a pill textarea. Multi-line. Resize is allowed vertically
 *  by default; pass `data: { 'no-resize': '1' }` if you need to
 *  suppress it. */
export function renderTextarea(opts: TextareaOpts): string {
  const id = opts.id ?? opts.name;
  const classes = ['form-textarea', opts.className].filter(Boolean).join(' ');
  const dataAttrs = opts.data
    ? Object.entries(opts.data).map(([k, v]) => ` data-${k}="${escape(v)}"`).join('')
    : '';
  return `<textarea class="${classes}" id="${escape(id)}" name="${escape(opts.name)}"${opts.placeholder ? ` placeholder="${escape(opts.placeholder)}"` : ''}${opts.maxLength ? ` maxlength="${opts.maxLength}"` : ''}${opts.rows ? ` rows="${opts.rows}"` : ''}${opts.required ? ' required' : ''}${opts.disabled ? ' disabled' : ''}${opts.readOnly ? ' readonly' : ''}${opts.ariaLabel ? ` aria-label="${escape(opts.ariaLabel)}"` : ''}${opts.title ? ` title="${escape(opts.title)}"` : ''}${dataAttrs}>${escape(opts.value ?? '')}</textarea>`;
}

// Local escape helper. Same rationale as buttons.ts — keep the lib
// dependency-free for now, consolidate later.
function escape(s: string): string {
  return String(s).replace(/[&<>"']/g, function (c) {
    const m: Record<string, string> = {
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    };
    return m[c] || c;
  });
}
