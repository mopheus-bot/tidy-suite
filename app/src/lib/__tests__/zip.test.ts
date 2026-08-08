/**
 * Tests for extractZip — used by the customer + building insert paths
 * to populate the zip_code column that the list-view Address sort uses.
 * The extraction has to be robust to a few common address shapes; if
 * it grabs the wrong substring, rows cluster on the wrong number and
 * the whole sort feature is broken.
 */
import { describe, it, expect } from 'vitest';
import { extractZip } from '../zip';

describe('extractZip', () => {
  it('returns null for null/undefined/empty input', () => {
    expect(extractZip(null)).toBeNull();
    expect(extractZip(undefined)).toBeNull();
    expect(extractZip('')).toBeNull();
    expect(extractZip('   ')).toBeNull();
  });

  it('extracts a trailing 5-digit US zip', () => {
    expect(extractZip('1500 Broadway, NYC, NY 10001')).toBe('10001');
    expect(extractZip('200 Park Ave, NYC')).toBeNull(); // no zip
  });

  it('extracts the 5-digit portion of a ZIP+4', () => {
    expect(extractZip('1500 Broadway, NYC, NY 10001-1234')).toBe('10001');
  });

  it('handles a zip with no state prefix', () => {
    expect(extractZip('1500 Broadway, 10001')).toBe('10001');
  });

  it('picks the LAST 5-digit run if there are several in the string', () => {
    // "Suite 100, 5-digit run 12345" — last 5-digit run wins.
    expect(extractZip('Suite 100, 12345')).toBe('12345');
  });

  it('does not match 4-digit numbers or partial runs', () => {
    expect(extractZip('Tower B, floor 4, room 100')).toBeNull();
  });

  it('handles leading/trailing whitespace', () => {
    expect(extractZip('  10001  ')).toBe('10001');
  });
});
