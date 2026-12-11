import { describe, expect, it } from 'vitest';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readFirstSheet } from '../src/xlsx.js';
import { ZipReader } from '../src/zip.js';

/** The Excel format, a plugin that ships with the platform: a data source as one sheet, each value as what it is. */

const excel = (await import(pathToFileURL(resolve('plugins/excel/server/index.js')).href)) as {
  formats: { xlsx: { write(o: { title: string; columns: { name: string; type?: string }[]; rows: unknown[][]; locale: string }): Uint8Array } };
};

const write = (title: string, columns: { name: string; type?: string }[], rows: unknown[][]) => Buffer.from(excel.formats.xlsx.write({ title, columns, rows, locale: 'en-US' }));

const fail = () => new Error('not a zip');
const sheetXml = (file: Buffer) => new ZipReader(file, { budget: 10 * 1024 * 1024, maxEntries: 20, errors: { damaged: fail, tooLarge: fail, zip64: fail, encrypted: fail } }).get('xl/worksheets/sheet1.xml')!.toString('utf8');
const workbookXml = (file: Buffer) => new ZipReader(file, { budget: 10 * 1024 * 1024, maxEntries: 20, errors: { damaged: fail, tooLarge: fail, zip64: fail, encrypted: fail } }).get('xl/workbook.xml')!.toString('utf8');

describe('an Excel file of a data source', () => {
  const columns = [
    { name: 'day', type: 'Date' },
    { name: 'at', type: 'DateTime' },
    { name: 'leads', type: 'Nullable(Int32)' },
    { name: 'code', type: 'String' },
    { name: 'note', type: 'String' },
    { name: 'won', type: 'Bool' },
  ];
  const rows = [
    ['2026-12-01', '2026-12-01 06:00:00', '12.5', '0042', '=HYPERLINK("http://evil.example")', true],
    [null, '2026-12-01T18:00:00Z', 3, '7', 'a\u0007b <c> & "d"', false],
  ];

  it('writes each value as what it is: numbers, Excel dates, true and false, and text that is never a formula', () => {
    const file = write('Sales', columns, rows);
    const xml = sheetXml(file);
    // A number column's numeric text is a number; the same text elsewhere stays text, leading zeros and all.
    expect(xml).toContain('<c r="C2"><v>12.5</v></c>');
    expect(xml).toContain('<c r="D2" t="inlineStr"><is><t xml:space="preserve">0042</t></is></c>');
    // Days since 30 December 1899, with the time as a fraction.
    expect(xml).toContain('<c r="A2" s="2"><v>46357</v></c>');
    expect(xml).toContain('<c r="B2" s="3"><v>46357.25</v></c>');
    expect(xml).toContain('<c r="B3" s="3"><v>46357.75</v></c>');
    expect(xml).toContain('<c r="F2" t="b"><v>1</v></c>');
    // A formula is written as text; characters XML cannot hold go.
    expect(xml).not.toContain('<f>');
    expect(xml).toContain('<t xml:space="preserve">=HYPERLINK(&quot;http://evil.example&quot;)</t>');
    expect(xml).toContain('<t xml:space="preserve">ab &lt;c&gt; &amp; &quot;d&quot;</t>');
    // An empty cell is left out.
    expect(xml).not.toContain('r="A3"');
    // The platform reads it back as it was.
    const sheet = readFirstSheet(file, 10, 10);
    expect(sheet.rows[0]).toEqual(['day', 'at', 'leads', 'code', 'note', 'won']);
    expect(sheet.rows[1]!.slice(2, 4)).toEqual(['12.5', '0042']);
  });

  it('has a bold header that stays in view, filters on it, and columns wide enough for their text', () => {
    const xml = sheetXml(write('Sales', columns, rows));
    expect(xml).toContain('<c r="A1" t="inlineStr" s="1"><is><t xml:space="preserve">day</t></is></c>');
    expect(xml).toContain('<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>');
    expect(xml).toContain('<autoFilter ref="A1:F3"/>');
    expect(xml).toMatch(/<col min="5" max="5" width="(\d+)" customWidth="1"\/>/);
    expect(Number(/<col min="5" max="5" width="(\d+)"/.exec(xml)![1])).toBeGreaterThan(30);
  });

  it('names its sheet as Excel allows, and cuts a text past what a cell holds', () => {
    const file = write("Sales [Q4]: west/east, 'quoted' and a title far longer than thirty-one characters", [{ name: 'text', type: 'String' }], [['x'.repeat(40_000)]]);
    const name = /<sheet name="([^"]*)"/.exec(workbookXml(file))![1]!;
    expect(name.length).toBeLessThanOrEqual(31);
    expect(name).not.toMatch(/[[\]:*?/\\]/);
    expect(readFirstSheet(file, 10, 10).rows[1]![0]!.length).toBe(32_767);
    expect(/<sheet name="([^"]*)"/.exec(workbookXml(write('', [], [])))![1]).toBe('Data');
    expect(sheetXml(write('', [], []))).not.toContain('autoFilter');
  });
});
