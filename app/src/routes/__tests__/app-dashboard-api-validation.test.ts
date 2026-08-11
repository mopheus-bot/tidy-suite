/**
 * Unit tests for the PUT /layout body validator
 * (`validateLayoutShape` in `app/routes/app-dashboard-api.ts`).
 *
 * PR 4b. The validator is the gatekeeper for what the dashboard
 * edit mode can save to `dashboard_layouts`. These tests lock the
 * shape rules so a future refactor doesn't accidentally widen
 * what's accepted (e.g. unknown widget ids landing in the row).
 */
import { describe, it, expect } from 'vitest';
import { validateLayoutShape } from '../app-dashboard-api';

describe('validateLayoutShape (PR 4b)', () => {
  it('accepts a valid v1 layout with no hidden widgets', () => {
    const result = validateLayoutShape({
      widgets: [
        { id: 'numbers', size: 12, position: 0 },
        { id: 'bidsByStatus', size: 6, position: 1 },
      ],
      hiddenWidgets: [],
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.layout.hiddenWidgets).toEqual([]);
      expect(result.layout.widgets.length).toBe(2);
    }
  });

  it('accepts a layout with hidden widgets', () => {
    const result = validateLayoutShape({
      widgets: [{ id: 'numbers', size: 12, position: 0 }],
      hiddenWidgets: ['aiDrafts', 'invoicesAging'],
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.layout.hiddenWidgets).toEqual(['aiDrafts', 'invoicesAging']);
    }
  });

  it('rejects non-object input', () => {
    expect(validateLayoutShape(null).ok).toBe(false);
    expect(validateLayoutShape(undefined).ok).toBe(false);
    expect(validateLayoutShape('hello').ok).toBe(false);
    expect(validateLayoutShape(42).ok).toBe(false);
  });

  it('rejects missing widgets array', () => {
    const result = validateLayoutShape({ hiddenWidgets: [] });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('widgets');
  });

  it('rejects missing hiddenWidgets array', () => {
    const result = validateLayoutShape({ widgets: [] });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('hiddenWidgets');
  });

  it('rejects unknown widget id in widgets[]', () => {
    const result = validateLayoutShape({
      widgets: [{ id: 'fakeWidget', size: 6, position: 0 }],
      hiddenWidgets: [],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('fakeWidget');
  });

  it('rejects unknown widget id in hiddenWidgets[]', () => {
    const result = validateLayoutShape({
      widgets: [],
      hiddenWidgets: ['numbers', 'madeUpWidget'],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('madeUpWidget');
  });

  it('rejects non-object widget entry in widgets[]', () => {
    const result = validateLayoutShape({
      widgets: ['not an object'],
      hiddenWidgets: [],
    });
    expect(result.ok).toBe(false);
  });

  it('rejects non-string id in widgets[]', () => {
    const result = validateLayoutShape({
      widgets: [{ id: 42, size: 6, position: 0 }],
      hiddenWidgets: [],
    });
    expect(result.ok).toBe(false);
  });

  it('accepts all 7 known widget ids', () => {
    const result = validateLayoutShape({
      widgets: [
        { id: 'numbers',         size: 12, position: 0 },
        { id: 'bidsByStatus',    size: 6,  position: 1 },
        { id: 'todaySchedule',   size: 6,  position: 2 },
        { id: 'recentActivity',  size: 6,  position: 3 },
        { id: 'prospectsByStage', size: 3, position: 4 },
        { id: 'aiDrafts',        size: 3,  position: 5 },
        { id: 'invoicesAging',   size: 6,  position: 6 },
      ],
      hiddenWidgets: [],
    });
    expect(result.ok).toBe(true);
  });
});
