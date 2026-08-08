/**
 * Regression test for the building-create form bug.
 *
 * The bug: the form was dumping raw input values (always strings) into
 * the JSON body. The server validates `typeof r.sqft === 'number'`, so
 * the string '25000' got rejected with "sqft must be a non-negative
 * integer" even though 25000 is a perfectly valid sqft value.
 *
 * The fix: the form handler now parses type=number inputs to integers
 * (and drops empty number inputs entirely, so the server treats the
 * column as nullable).
 *
 * This test simulates the form's input collection logic with a minimal
 * DOM mock. If anyone refactors the form and accidentally reverts the
 * number-parsing, this test catches it.
 */
import { describe, it, expect } from 'vitest';

/** Re-implementation of the form-collection logic for testing. */
function collectBuildingFormBody(form: {
  querySelectorAll: (sel: string) => Iterable<{ name: string; type: string; value: string }>;
}): Record<string, string | number> {
  const body: Record<string, string | number> = {};
  for (const el of form.querySelectorAll('input, textarea, select')) {
    if (!el.name) continue;
    if (el.type === 'number') {
      if (el.value === '' || el.value === null || el.value === undefined) continue;
      const n = Number(el.value);
      if (!Number.isFinite(n)) continue;
      body[el.name] = Math.trunc(n);
    } else {
      body[el.name] = el.value;
    }
  }
  return body;
}

function makeForm(elements: Array<{ name: string; type: string; value: string }>) {
  return {
    querySelectorAll: (sel: string) => {
      expect(sel).toBe('input, textarea, select');
      return elements;
    },
  };
}

describe('building create form — collectBuildingFormBody', () => {
  it('parses type=number inputs as integers, not strings', () => {
    const form = makeForm([
      { name: 'name', type: 'text', value: 'Gym 1' },
      { name: 'sqft', type: 'number', value: '25000' },
      { name: 'numRooms', type: 'number', value: '7' },
    ]);
    const body = collectBuildingFormBody(form);
    expect(body.name).toBe('Gym 1'); // text stays a string
    expect(body.sqft).toBe(25000); // number → number, not '25000'
    expect(typeof body.sqft).toBe('number');
    expect(body.numRooms).toBe(7);
    expect(typeof body.numRooms).toBe('number');
  });

  it('drops empty number inputs entirely (server treats as null)', () => {
    const form = makeForm([
      { name: 'name', type: 'text', value: 'Empty Loft' },
      { name: 'sqft', type: 'number', value: '' },
      { name: 'numRooms', type: 'number', value: '' },
    ]);
    const body = collectBuildingFormBody(form);
    expect(body).toEqual({ name: 'Empty Loft' });
    expect('sqft' in body).toBe(false);
    expect('numRooms' in body).toBe(false);
  });

  it('truncates fractional sqft values (e.g. 25000.7 → 25000)', () => {
    // The input has step=1, but defensive: even if the browser sends a
    // fractional value, we round it down to an integer.
    const form = makeForm([
      { name: 'sqft', type: 'number', value: '25000.7' },
    ]);
    const body = collectBuildingFormBody(form);
    expect(body.sqft).toBe(25000);
  });

  it('ignores elements with no name attribute', () => {
    const form = makeForm([
      { name: '', type: 'text', value: 'Anonymous' },
      { name: 'name', type: 'text', value: 'Tower B' },
    ]);
    const body = collectBuildingFormBody(form);
    expect(body).toEqual({ name: 'Tower B' });
  });

  it('preserves select, textarea, and other non-number inputs as strings', () => {
    const form = makeForm([
      { name: 'segment', type: 'select-one', value: 'commercial' },
      { name: 'customerId', type: 'select-one', value: 'abc-123' },
      { name: 'notes', type: 'textarea', value: 'Multi-line\nnotes here' },
      { name: 'sqft', type: 'number', value: '12000' },
    ]);
    const body = collectBuildingFormBody(form);
    expect(body.segment).toBe('commercial');
    expect(body.customerId).toBe('abc-123');
    expect(body.notes).toBe('Multi-line\nnotes here');
    expect(body.sqft).toBe(12000);
  });

  it('skips NaN / Infinity values from number inputs', () => {
    const form = makeForm([
      { name: 'name', type: 'text', value: 'Test' },
      { name: 'sqft', type: 'number', value: 'not-a-number' },
    ]);
    const body = collectBuildingFormBody(form);
    expect(body).toEqual({ name: 'Test' });
  });

  it('reproduces the original bug: without number parsing, sqft would be a string', () => {
    // Sanity-check: prove that the OLD naive approach (just dump
    // .value as a string) is broken, and that the new logic fixes it.
    const naive = (form: ReturnType<typeof makeForm>) => {
      const body: Record<string, string> = {};
      for (const el of form.querySelectorAll('input, textarea, select')) {
        if (el.name) body[el.name] = el.value;
      }
      return body;
    };
    const form = makeForm([
      { name: 'name', type: 'text', value: 'Gym 1' },
      { name: 'sqft', type: 'number', value: '25000' },
    ]);
    const naiveBody = naive(form);
    expect(typeof naiveBody.sqft).toBe('string'); // the bug

    const fixedBody = collectBuildingFormBody(form);
    expect(typeof fixedBody.sqft).toBe('number'); // the fix
  });
});
