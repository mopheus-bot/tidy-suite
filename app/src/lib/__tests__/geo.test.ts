/**
 * Tests for the geo helpers used by the M3 geofence check.
 *
 * Pure-function tests — no DB. Reference distances are computed
 * independently (e.g. via the great-circle formula on
 * movable-type.co.uk) to confirm the Haversine implementation.
 */
import { describe, it, expect } from 'vitest';
import { haversineMeters, isValidLatLng, formatDistance } from '../geo';

describe('geo — isValidLatLng', () => {
  it('accepts valid coordinates', () => {
    expect(isValidLatLng(0, 0)).toBe(true);
    expect(isValidLatLng(40.7128, -74.0060)).toBe(true); // NYC
    expect(isValidLatLng(-33.8688, 151.2093)).toBe(true); // Sydney
    expect(isValidLatLng(90, 180)).toBe(true); // poles + antimeridian
    expect(isValidLatLng(-90, -180)).toBe(true);
  });

  it('rejects out-of-range lat', () => {
    expect(isValidLatLng(91, 0)).toBe(false);
    expect(isValidLatLng(-91, 0)).toBe(false);
  });

  it('rejects out-of-range lng', () => {
    expect(isValidLatLng(0, 181)).toBe(false);
    expect(isValidLatLng(0, -181)).toBe(false);
  });

  it('rejects non-finite values', () => {
    expect(isValidLatLng(NaN, 0)).toBe(false);
    expect(isValidLatLng(0, NaN)).toBe(false);
    expect(isValidLatLng(Infinity, 0)).toBe(false);
    expect(isValidLatLng(0, -Infinity)).toBe(false);
  });
});

describe('geo — haversineMeters', () => {
  it('returns 0 for identical points', () => {
    expect(haversineMeters(40.7128, -74.0060, 40.7128, -74.0060)).toBe(0);
  });

  it('computes the NYC → London distance within 1% of the known value', () => {
    // Known great-circle distance: ~5,570 km.
    const d = haversineMeters(40.7128, -74.0060, 51.5074, -0.1278);
    expect(d).toBeGreaterThan(5_500_000);
    expect(d).toBeLessThan(5_600_000);
  });

  it('computes the SF → LA distance within 1% of the known value', () => {
    // Known great-circle distance: ~559 km.
    const d = haversineMeters(37.7749, -122.4194, 34.0522, -118.2437);
    expect(d).toBeGreaterThan(553_000);
    expect(d).toBeLessThan(565_000);
  });

  it('is symmetric: d(A, B) === d(B, A)', () => {
    const a = haversineMeters(40.7128, -74.0060, 51.5074, -0.1278);
    const b = haversineMeters(51.5074, -0.1278, 40.7128, -74.0060);
    expect(a).toBeCloseTo(b, 6);
  });

  it('handles the antimeridian correctly (e.g. Fiji → Hawaii, ~5000 km)', () => {
    // Suva (178°E) to Honolulu (157°W) crosses the antimeridian.
    // Distance: ~5,000 km.
    const d = haversineMeters(-18.1248, 178.4501, 21.3099, -157.8581);
    expect(d).toBeGreaterThan(4_900_000);
    expect(d).toBeLessThan(5_100_000);
  });

  it('returns NaN for invalid inputs', () => {
    expect(Number.isNaN(haversineMeters(91, 0, 0, 0))).toBe(true);
    expect(Number.isNaN(haversineMeters(0, 181, 0, 0))).toBe(true);
    expect(Number.isNaN(haversineMeters(NaN, 0, 0, 0))).toBe(true);
    expect(Number.isNaN(haversineMeters(0, 0, 0, Infinity))).toBe(true);
  });
});

describe('geo — formatDistance', () => {
  it('formats sub-kilometer distances to nearest 10 m', () => {
    expect(formatDistance(0)).toBe('0 m');
    expect(formatDistance(50)).toBe('50 m');
    expect(formatDistance(120)).toBe('120 m');
    expect(formatDistance(250)).toBe('250 m');
    expect(formatDistance(950)).toBe('950 m');
  });

  it('formats over-1km distances to one decimal in km', () => {
    expect(formatDistance(1000)).toBe('1.0 km');
    expect(formatDistance(1400)).toBe('1.4 km');
    expect(formatDistance(12345)).toBe('12.3 km');
  });

  it('handles edge cases', () => {
    expect(formatDistance(NaN)).toBe('—');
    expect(formatDistance(-1)).toBe('—');
  });
});
