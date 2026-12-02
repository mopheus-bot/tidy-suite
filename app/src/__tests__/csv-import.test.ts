/**
 * Tests for the CSV parser used by /api/import/bids-csv.
 *
 * The parser is the foundation of the bulk-import flow. It needs to
 * handle the realistic edge cases of CSV files exported from Excel
 * and Google Sheets: quoted fields with embedded commas, escaped
 * quotes (""), CRLF line endings, BOMs, and trailing blank lines.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseCsv } from '../routes/import';

const SAMPLE_BIDS_CSV = resolve(__dirname, '../../fixtures/sample-bids.csv');

describe('CSV parser (import.ts)', () => {
  it('parses a simple 2-row CSV with header', () => {
    const text = 'name,age\n"Alice",30\n"Bob",25\n';
    const { header, rows } = parseCsv(text);
    expect(header).toEqual(['name', 'age']);
    expect(rows).toEqual([
      { name: 'Alice', age: '30' },
      { name: 'Bob', age: '25' },
    ]);
  });

  it('strips a leading BOM (Excel exports)', () => {
    const text = '\uFEFFname,age\n"Alice",30\n';
    const { header, rows } = parseCsv(text);
    expect(header).toEqual(['name', 'age']);
    expect(rows).toEqual([{ name: 'Alice', age: '30' }]);
  });

  it('handles quoted fields with embedded commas', () => {
    const text = 'name,address\n"Alice","100 Main St, Apt 5"\n';
    const { rows } = parseCsv(text);
    expect(rows[0]?.address).toBe('100 Main St, Apt 5');
  });

  it('handles escaped double-quotes ("")', () => {
    const text = 'name,note\n"Alice","She said ""hi"""\n';
    const { rows } = parseCsv(text);
    expect(rows[0]?.note).toBe('She said "hi"');
  });

  it('handles CRLF line endings', () => {
    const text = 'a,b\r\n"1","2"\r\n"3","4"\r\n';
    const { header, rows } = parseCsv(text);
    expect(header).toEqual(['a', 'b']);
    expect(rows).toEqual([
      { a: '1', b: '2' },
      { a: '3', b: '4' },
    ]);
  });

  it('handles a mix of LF and CRLF', () => {
    const text = 'a,b\n"1","2"\r\n"3","4"\n';
    const { rows } = parseCsv(text);
    expect(rows).toEqual([
      { a: '1', b: '2' },
      { a: '3', b: '4' },
    ]);
  });

  it('skips trailing blank lines', () => {
    const text = 'a,b\n"1","2"\n\n\n';
    const { rows } = parseCsv(text);
    expect(rows).toEqual([{ a: '1', b: '2' }]);
  });

  it('returns empty for an empty string', () => {
    const { header, rows } = parseCsv('');
    expect(header).toEqual([]);
    expect(rows).toEqual([]);
  });

  it('trims whitespace from each cell', () => {
    const text = 'a,b\n  1  ,  2  \n';
    const { rows } = parseCsv(text);
    expect(rows[0]).toEqual({ a: '1', b: '2' });
  });

  it('parses a 20-column cleaning-bid CSV', () => {
    const text = [
      'bid_title,customer_name,customer_email,customer_phone,customer_address,building_name,building_address,building_sqft,building_num_rooms,building_segment,profile_name,visits_per_month,line_item_description,line_item_task,line_item_sqft,line_item_hours,line_item_rate_per_hour_cents,bid_status,bid_cover_subtitle,bid_notes',
      '"Tower Office Group","Tower Office Group","facilities@toweroffice.example","(212) 555-0101","1500 Broadway New York NY 10036","Tower Lobby","1500 Broadway New York NY 10036",8500,42,commercial,"Daytime commercial",22,"Lobby + common floors vacuum","vacuum",8500,3.5,2200,draft,"Proposal in preparation","Net 30"',
      '"Tower Office Group","Tower Office Group","facilities@toweroffice.example","(212) 555-0101","1500 Broadway New York NY 10036","Tower Lobby","1500 Broadway New York NY 10036",8500,42,commercial,"Daytime commercial",22,"Restroom sanitization","sanitize",1800,2.0,2200,draft,"Proposal in preparation","Net 30"',
    ].join('\n');
    const { header, rows } = parseCsv(text);
    expect(header).toHaveLength(20);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.bid_title).toBe('Tower Office Group');
    expect(rows[0]?.profile_name).toBe('Daytime commercial');
    expect(rows[1]?.line_item_task).toBe('sanitize');
  });

  it('parses the sample bids CSV that ships with the repo', () => {
    // The import screen tells the customer that a sample CSV is in the
    // repository, so the file has to parse under the same rules as any
    // other import -- and it has to carry every status the pipeline
    // shows, or the demo lands on an empty board.
    const text = readFileSync(SAMPLE_BIDS_CSV, 'utf-8');
    const { header, rows } = parseCsv(text);
    expect(header).toHaveLength(20);
    expect(rows).toHaveLength(49);
    expect(new Set(rows.map((row) => row.bid_status))).toEqual(
      new Set(['draft', 'sent', 'viewed', 'won', 'lost']),
    );
    expect(rows.every((row) => row.customer_email?.endsWith('.example'))).toBe(true);
    expect(rows.every((row) => row.customer_phone?.includes('555-'))).toBe(true);
  });
});
