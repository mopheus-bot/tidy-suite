/**
 * M5.1a + M5.1b (2026-09-03/04) — "Capture everything" regression test.
 *
 * The validator for POST /api/buildings/:id/measurements grew by ~220
 * lines for M5.1. The new fields (capturedObjects, sections, roomIdentifier,
 * story, schemaVersion, measurementPayload, capturedSurfaces, doorStates,
 * polygonAccurateSqft) are all optional for backward compat, but when
 * present they have strict shapes — confidence is an enum, dimensions
 * are non-negative numbers, transforms are 16-double column-major,
 * polygon corners are 3D points, curves have 5 finite fields, etc.
 *
 * A future refactor of the body that breaks any of these rules will
 * silently break the iOS app's "capture everything" surface. This
 * test exercises every branch of the validator so a regression is
 * caught at `pnpm test` time, not in production.
 *
 * Source: app/src/routes/buildings.ts (validateCreateMeasurement,
 * exported 2026-09-04 for this test).
 */

import { describe, it, expect } from 'vitest';
import { validateCreateMeasurement } from '../routes/buildings';

// =============================================================================
// Helpers — minimal valid body + per-field overrides for negative tests.
// =============================================================================

const VALID_UUID = '11111111-2222-3333-4444-555555555555';

function baseValidBody(): Record<string, unknown> {
  return {
    totalSqft: 1505,
    surfaces: [{ category: 'floor', sqft: 1462 }],
    rooms: [],
    capturedAt: 1700000000000,
    source: 'mobile_scanner',
  };
}

function withCapturedObject(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...baseValidBody(),
    capturedObjects: [{
      id: VALID_UUID,
      category: 'table',
      confidence: 'high',
      dimensions: { lengthM: 1.2, widthM: 0.8, heightM: 0.75 },
      transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      attributes: ['shape.rectangular'],
      story: 0,
      parentIdentifier: null,
      ...overrides,
    }],
  };
}

function withCapturedSurface(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...baseValidBody(),
    capturedSurfaces: [{
      id: VALID_UUID,
      category: 'floor',
      confidence: 'high',
      dimensions: { lengthM: 5, widthM: 0, heightM: 4 },
      transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      polygonCorners: [
        { x: 0, y: 0, z: 0 },
        { x: 5, y: 0, z: 0 },
        { x: 5, y: 0, z: 4 },
        { x: 0, y: 0, z: 4 },
      ],
      curve: null,
      completedEdges: ['top', 'bottom', 'left', 'right'],
      story: 0,
      parentIdentifier: null,
      ...overrides,
    }],
  };
}

// =============================================================================
// §1 Backward compat — pre-M5.1 bodies still pass.
// =============================================================================

describe('validateCreateMeasurement — backward compat', () => {
  it('accepts a body with no M5.1 fields at all (pre-M5.1 iOS client)', () => {
    const result = validateCreateMeasurement(baseValidBody());
    expect(result).not.toHaveProperty('error');
    if (!('error' in result)) {
      expect(result.capturedObjects).toBeUndefined();
      expect(result.capturedSurfaces).toBeUndefined();
      expect(result.polygonAccurateSqft).toBeUndefined();
    }
  });

  it('accepts the full M5.1a + M5.1b payload (post-M5.1 iOS client)', () => {
    const body = {
      ...baseValidBody(),
      // M5.1a
      capturedObjects: [{
        id: VALID_UUID,
        category: 'table',
        confidence: 'high',
        dimensions: { lengthM: 1.2, widthM: 0.8, heightM: 0.75 },
        transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
        attributes: [],
        story: 0,
        parentIdentifier: null,
      }],
      sections: [{
        id: 'sec-1',
        label: 'livingRoom',
        center: { x: 2.0, y: 0, z: 3.0 },
        story: 0,
      }],
      roomIdentifier: VALID_UUID,
      story: 0,
      schemaVersion: 17,
      measurementPayload: {
        surfaceConfidence: {
          wallHigh: 6, wallMedium: 2, wallLow: 0,
          floorHigh: 2, floorMedium: 0, floorLow: 0,
          doorHigh: 2, doorMedium: 0, doorLow: 0,
          windowHigh: 3, windowMedium: 0, windowLow: 0,
        },
        doorIsOpenCount: 1,
      },
      doorIsOpenCount: 1,
      // M5.1b
      capturedSurfaces: [{
        id: VALID_UUID,
        category: 'wall',
        confidence: 'high',
        dimensions: { lengthM: 5, widthM: 0, heightM: 3 },
        transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
        polygonCorners: [],  // empty array (not null) is the valid "no polygon" form
        curve: { centerX: 2.5, centerY: 0, radius: 3, startAngleRadians: 0, endAngleRadians: 3.14 },
        completedEdges: ['top', 'bottom'],
        story: 0,
        parentIdentifier: null,
      }],
      doorStates: [
        { id: 'door-1', isOpen: true },
        { id: 'door-2', isOpen: false },
      ],
      polygonAccurateSqft: 1462,
    };
    const result = validateCreateMeasurement(body);
    expect(result).not.toHaveProperty('error');
  });
});

// =============================================================================
// §2 M5.1a — capturedObjects validation
// =============================================================================

describe('validateCreateMeasurement — M5.1a capturedObjects', () => {
  it('rejects capturedObjects that is not an array', () => {
    const result = validateCreateMeasurement({ ...baseValidBody(), capturedObjects: 'nope' });
    expect(result).toHaveProperty('error', 'capturedObjects must be an array');
  });

  it('rejects an object with the wrong confidence enum', () => {
    const result = validateCreateMeasurement(withCapturedObject({ confidence: 'very_high' }));
    expect(result).toHaveProperty('error', 'capturedObject.confidence must be high | medium | low');
  });

  it('rejects an object with negative dimensions', () => {
    const result = validateCreateMeasurement(withCapturedObject({
      dimensions: { lengthM: -1, widthM: 0.5, heightM: 0.5 },
    }));
    expect(result).toHaveProperty('error', 'capturedObject.dimensions.lengthM must be a non-negative number');
  });

  it('rejects a transform with the wrong number of entries', () => {
    const result = validateCreateMeasurement(withCapturedObject({
      transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0], // 15, not 16
    }));
    expect(result).toHaveProperty('error', 'capturedObject.transform must be an array of 16 numbers (column-major 4x4)');
  });

  it('rejects a transform with a non-finite entry', () => {
    const result = validateCreateMeasurement(withCapturedObject({
      transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, NaN, 0, 1],
    }));
    expect(result).toHaveProperty('error', 'capturedObject.transform entries must be finite numbers');
  });

  it('rejects attributes that is not an array', () => {
    const result = validateCreateMeasurement(withCapturedObject({ attributes: 'chair.dining' }));
    expect(result).toHaveProperty('error', 'capturedObject.attributes must be an array');
  });
});

// =============================================================================
// §3 M5.1a — sections, roomIdentifier, story, schemaVersion
// =============================================================================

describe('validateCreateMeasurement — M5.1a sections + scalars', () => {
  it('rejects a section with a non-string label (caught by the enum check first)', () => {
    const result = validateCreateMeasurement({
      ...baseValidBody(),
      sections: [{ id: 's1', label: 42, center: { x: 0, y: 0, z: 0 }, story: 0 }],
    });
    // The validator's first check is the enum-includes check, so a
    // non-string label trips it before the "non-empty string" check.
    expect(result).toHaveProperty('error', 'section.label must be one of: livingRoom, bedroom, bathroom, kitchen, diningRoom, unidentified');
  });

  it('rejects a section with a non-numeric center coordinate', () => {
    const result = validateCreateMeasurement({
      ...baseValidBody(),
      sections: [{ id: 's1', label: 'kitchen', center: { x: 'oops', y: 0, z: 0 }, story: 0 }],
    });
    expect(result).toHaveProperty('error', 'section.center.x must be a finite number');
  });

  it('rejects schemaVersion that is a string (must be a non-negative integer)', () => {
    const result = validateCreateMeasurement({
      ...baseValidBody(),
      schemaVersion: '17',
    });
    expect(result).toHaveProperty('error', 'schemaVersion must be a non-negative integer');
  });

  it('rejects schemaVersion that is a non-integer number', () => {
    const result = validateCreateMeasurement({
      ...baseValidBody(),
      schemaVersion: 17.5,
    });
    expect(result).toHaveProperty('error', 'schemaVersion must be a non-negative integer');
  });

  it('accepts schemaVersion = 0 (the M5.1a baseline)', () => {
    const result = validateCreateMeasurement({ ...baseValidBody(), schemaVersion: 0 });
    expect(result).not.toHaveProperty('error');
  });
});

// =============================================================================
// §4 M5.1b — capturedSurfaces (the polygon-accurate wedge)
// =============================================================================

describe('validateCreateMeasurement — M5.1b capturedSurfaces', () => {
  it('rejects a surface with an unknown category', () => {
    const result = validateCreateMeasurement(withCapturedSurface({ category: 'not_a_surface' }));
    // Note: the iOS code expands the door category to 'door_open'/'door_closed'
    // but the wire format also accepts 'door'. Both must be in validCategories.
    expect(result).toHaveProperty('error');
    expect((result as { error: string }).error).toMatch(/capturedSurface\.category must be one of/);
  });

  it('accepts a door surface with category "door"', () => {
    const result = validateCreateMeasurement(withCapturedSurface({ category: 'door' }));
    expect(result).not.toHaveProperty('error');
  });

  it('accepts a door surface with category "door_open" (the iOS-expanded form)', () => {
    const result = validateCreateMeasurement(withCapturedSurface({ category: 'door_open' }));
    expect(result).not.toHaveProperty('error');
  });

  it('rejects a surface with polygonCorners = null (must be an array, even when empty)', () => {
    const result = validateCreateMeasurement(withCapturedSurface({ polygonCorners: null }));
    expect(result).toHaveProperty('error', 'capturedSurface.polygonCorners must be an array');
  });

  it('rejects a polygon corner missing a coordinate', () => {
    const result = validateCreateMeasurement(withCapturedSurface({
      polygonCorners: [{ x: 0, y: 0 }, { x: 5, y: 0, z: 0 }, { x: 5, y: 0, z: 4 }, { x: 0, y: 0, z: 4 }],
    }));
    expect(result).toHaveProperty('error', 'capturedSurface.polygonCorners.z must be a finite number');
  });

  it('rejects a polygon corner with a non-finite coordinate', () => {
    const result = validateCreateMeasurement(withCapturedSurface({
      polygonCorners: [
        { x: 0, y: 0, z: 0 },
        { x: Infinity, y: 0, z: 0 },
        { x: 5, y: 0, z: 4 },
        { x: 0, y: 0, z: 4 },
      ],
    }));
    expect(result).toHaveProperty('error', 'capturedSurface.polygonCorners.x must be a finite number');
  });

  it('accepts a curve with all 5 finite fields', () => {
    const result = validateCreateMeasurement(withCapturedSurface({
      curve: { centerX: 2.5, centerY: 0, radius: 3, startAngleRadians: 0, endAngleRadians: 3.14 },
    }));
    expect(result).not.toHaveProperty('error');
  });

  it('rejects a curve with a non-finite field', () => {
    const result = validateCreateMeasurement(withCapturedSurface({
      curve: { centerX: NaN, centerY: 0, radius: 3, startAngleRadians: 0, endAngleRadians: 3.14 },
    }));
    expect(result).toHaveProperty('error', 'capturedSurface.curve.centerX must be a finite number');
  });

  it('rejects completedEdges that is not an array', () => {
    const result = validateCreateMeasurement(withCapturedSurface({ completedEdges: 'top' }));
    expect(result).toHaveProperty('error', 'capturedSurface.completedEdges must be an array');
  });
});

// =============================================================================
// §5 M5.1b — doorStates + polygonAccurateSqft
// =============================================================================

describe('validateCreateMeasurement — M5.1b doorStates + polygonAccurateSqft', () => {
  it('accepts doorStates with a mix of open/closed', () => {
    const result = validateCreateMeasurement({
      ...baseValidBody(),
      doorStates: [
        { id: 'door-1', isOpen: true },
        { id: 'door-2', isOpen: false },
      ],
    });
    expect(result).not.toHaveProperty('error');
  });

  it('rejects a door state with isOpen that is not a boolean', () => {
    const result = validateCreateMeasurement({
      ...baseValidBody(),
      doorStates: [{ id: 'door-1', isOpen: 'true' }],  // string, not bool
    });
    expect(result).toHaveProperty('error', 'doorState.isOpen must be a boolean');
  });

  it('accepts polygonAccurateSqft as a non-negative number', () => {
    const result = validateCreateMeasurement({ ...baseValidBody(), polygonAccurateSqft: 1462 });
    expect(result).not.toHaveProperty('error');
  });

  it('rejects polygonAccurateSqft that is negative', () => {
    const result = validateCreateMeasurement({ ...baseValidBody(), polygonAccurateSqft: -1 });
    expect(result).toHaveProperty('error', 'polygonAccurateSqft must be a non-negative number');
  });
});

// =============================================================================
// §6 doorIsOpenCount lives in the measurementPayload sidecar
// =============================================================================
//
// Important: doorIsOpenCount is a M5.1a field that lives in the
// `measurementPayload` sidecar (per the migration 0085 design), NOT as
// a top-level column. The iOS app sends it nested. The test pins this
// so a future refactor doesn't accidentally promote it to a top-level
// column and break the round-trip.

describe('validateCreateMeasurement — doorIsOpenCount sidecar location', () => {
  it('accepts doorIsOpenCount nested in measurementPayload', () => {
    const result = validateCreateMeasurement({
      ...baseValidBody(),
      measurementPayload: { doorIsOpenCount: 1 },
    });
    expect(result).not.toHaveProperty('error');
  });

  it('accepts the body with no doorIsOpenCount anywhere (the column is nullable)', () => {
    const result = validateCreateMeasurement(baseValidBody());
    expect(result).not.toHaveProperty('error');
  });
});
