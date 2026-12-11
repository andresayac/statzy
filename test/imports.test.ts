import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DuckDBInstance } from '@duckdb/node-api';
import { authenticate, type Principal } from '../src/auth.js';
import { FileStore, fileConnector, translatePlaceholders } from '../src/connectors/files.js';
import { isUserError } from '../src/errors.js';
import { columnKind, deleteImport, importTable, listImports, parseCsv, readTable } from '../src/imports.js';
import { PluginRegistry } from '../src/plugins.js';
import { loadSample, sampleDashboard } from '../src/sample.js';
import { Workspace } from '../src/workspace.js';
import { excelDate, plainNumber, readFirstSheet } from '../src/xlsx.js';
import { buildWorld, type World, zip } from './helpers.js';

/** Files imported as tables: reading CSV, Excel and JSON, the team's file store, sample data and plugins. */

const text = (s: string) => new TextEncoder().encode(s);

/** A workbook of one sheet, with optional shared strings and styles. */
function workbook(sheet: string, extra: Record<string, string> = {}, workbookXml = '<workbook><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>') {
  return zip({
    'xl/workbook.xml': workbookXml,
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Type="http://x/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': `<worksheet><sheetData>${sheet}</sheetData></worksheet>`,
    ...extra,
  });
}

describe('reading files to import', () => {
  it('reads files near the row limit without running out of stack, and refuses one row more', () => {
    const csv = (rows: number) => text(`a,b\n${'1,2\n'.repeat(rows)}`);
    expect(readTable('big.csv', csv(150_000)).rows).toHaveLength(150_000);
    expect(readTable('big.csv', csv(200_000)).rows).toHaveLength(200_000);
    expect(() => readTable('big.csv', csv(200_001))).toThrow(expect.objectContaining({ code: 'import.too_many_rows' }));
  });

  it('counts every row of a workbook, so a sheet over the limit is refused instead of cut', () => {
    const rows = (n: number) =>
      `<row r="1"><c r="A1" t="inlineStr"><is><t>n</t></is></c></row>` + Array.from({ length: n }, (_, i) => `<row r="${i + 2}"><c r="A${i + 2}"><v>${i}</v></c></row>`).join('');
    expect(readTable('ok.xlsx', workbook(rows(3))).rows).toEqual([['0'], ['1'], ['2']]);
    expect(() => readTable('big.xlsx', workbook(rows(200_001)))).toThrow(expect.objectContaining({ code: 'import.too_many_rows' }));
    const wide = `<row><c r="A1" t="inlineStr"><is><t>a</t></is></c><c r="CW1" t="inlineStr"><is><t>far</t></is></c></row><row><c r="A2"><v>1</v></c></row>`;
    expect(() => readTable('wide.xlsx', workbook(wide))).toThrow(expect.objectContaining({ code: 'import.too_many_columns' }));
  });

  it('turns date cells into ISO dates by their number format, and exponents into decimals', () => {
    const styles = `<styleSheet><numFmts count="2"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd hh:mm"/><numFmt numFmtId="165" formatCode="0.00&quot; days&quot;"/></numFmts>
      <cellXfs count="5"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/><xf numFmtId="165"/><xf numFmtId="20"/></cellXfs></styleSheet>`;
    const strings = '<sst><si><t>day</t></si><si><r><t>Ki</t></r><r><t>wi</t></r><rPh><t>キウイ</t></rPh></si></sst>';
    const sheet = `<x:row><x:c r="A1" t="s"><x:v>0</x:v></x:c><x:c r="B1" t="inlineStr"><x:is><x:t>at</x:t></x:is></x:c><x:c r="C1" t="inlineStr"><x:is><x:t>tiny</x:t></x:is></x:c><x:c r="D1" t="inlineStr"><x:is><x:t>other</x:t></x:is></x:c></x:row>
      <row><c r="A2" s="1"><v>45658</v></c><c r="B2" s="2"><v>45658.5</v></c><c r="C2"><v>1.2E-5</v></c><c r="D2" s="3"><v>3</v></c><c r="E2" s="4"><v>0.75</v></c><c r="F2" t="s"><v>1</v></c><c r="G2" t="e"><v>#N/A</v></c><c r="H2" t="b"><v>1</v></c></row>`;
    const read = readTable('dates.xlsx', workbook(sheet, { 'xl/sharedStrings.xml': strings, 'xl/styles.xml': styles }));
    expect(read.header.slice(0, 4)).toEqual(['day', 'at', 'tiny', 'other']);
    expect(read.rows[0]).toEqual(['2025-01-01', '2025-01-01 12:00:00', '0.000012', '3', '18:00:00', 'Kiwi', '', 'TRUE']);
    expect(excelDate(0, 'date', true)).toBe('1904-01-01');
    expect(excelDate(1, 'date')).toBe('1900-01-01');
    expect(excelDate(61, 'date')).toBe('1900-03-01');
    expect(excelDate(1.25, 'duration')).toBe('30:00:00');
    expect(plainNumber('1.5E+22')).toBe('15000000000000000000000');
    expect(plainNumber('-2.5e-7')).toBe('-0.00000025');
    expect(plainNumber('12.5')).toBe('12.5');
  });

  it('keeps every hour of an elapsed time, as [h]:mm:ss and its kin show it', () => {
    const styles = `<styleSheet><numFmts count="2"><numFmt numFmtId="164" formatCode="[h]:mm"/><numFmt numFmtId="165" formatCode="[mm]:ss"/></numFmts>
      <cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="46"/><xf numFmtId="164"/><xf numFmtId="165"/></cellXfs></styleSheet>`;
    const sheet = `<row r="1"><c r="A1" t="inlineStr"><is><t>talk</t></is></c><c r="B1" t="inlineStr"><is><t>shift</t></is></c><c r="C1" t="inlineStr"><is><t>wait</t></is></c></row>
      <row r="2"><c r="A2" s="1"><v>1.25</v></c><c r="B2" s="2"><v>2.5</v></c><c r="C2" s="3"><v>0.0625</v></c></row>`;
    // 30 hours, 60 hours and an hour and a half: no day dropped, and [h]:mm no longer reads as a fraction of a day.
    expect(readTable('hours.xlsx', workbook(sheet, { 'xl/styles.xml': styles })).rows).toEqual([['30:00:00', '60:00:00', '01:30:00']]);
  });

  it('works out the formulas a workbook holds no result for, and counts the ones it cannot', () => {
    const head = `<row r="1"><c r="A1" t="inlineStr"><is><t>units</t></is></c><c r="B1" t="inlineStr"><is><t>twice</t></is></c><c r="C1" t="inlineStr"><is><t>next</t></is></c><c r="D1" t="inlineStr"><is><t>note</t></is></c><c r="E1" t="inlineStr"><is><t>ratio</t></is></c></row>`;
    // As a program writes them (an empty result, or none) and as a spreadsheet application saves them (a number, empty text, an error).
    // B2:B3 share one formula; TODAY() is not calculated, nor a formula shared with one the file does not hold.
    const sheet = `${head}
      <row r="2"><c r="A2"><v>3</v></c><c r="B2"><f t="shared" ref="B2:B3" si="0">A2*2</f><v></v></c><c r="C2"><f>A2+1</f><v>4</v></c><c r="D2" t="str"><f>IF(A2=0,"none","")</f><v></v></c><c r="E2" t="e"><f>A2/0</f><v>#DIV/0!</v></c></row>
      <row r="3"><c r="A3"><v>5</v></c><c r="B3"><f t="shared" si="0"/></c><c r="C3"><f>TODAY()-A3</f></c><c r="D3" t="str"><f>A3&amp;" units"</f></c><c r="E3"><f t="shared" si="7"/></c></row>`;
    const read = readTable('written.xlsx', workbook(sheet));
    expect(read.rows).toEqual([
      ['3', '6', '4', '', ''],
      ['5', '10', '', '5 units', ''],
    ]);
    expect(read.formulas).toEqual({ calculated: 3, uncalculated: 2 });
    expect(readFirstSheet(workbook(sheet), 1, 10)).toMatchObject({ total: 3, calculated: 3, uncalculated: 2 });
    // A result comes out as its cell's number format says: a date here.
    const styles = '<styleSheet><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>';
    const dated = `<row r="1"><c r="A1" t="inlineStr"><is><t>day</t></is></c><c r="B1" t="inlineStr"><is><t>next day</t></is></c></row><row r="2"><c r="A2" s="1"><v>46000</v></c><c r="B2" s="1"><f>A2+1</f></c></row>`;
    expect(readTable('dated.xlsx', workbook(dated, { 'xl/styles.xml': styles })).rows).toEqual([['2025-12-09', '2025-12-10']]);
    // A workbook saved with its results, and a file that is not a workbook, have none to tell.
    expect(readTable('saved.xlsx', workbook(`${head}<row r="2"><c r="A2"><v>3</v></c><c r="B2"><f>A2*2</f><v>6</v></c></row>`))).not.toHaveProperty('formulas');
    expect(readTable('plain.csv', text('units,twice\n3,6\n'))).not.toHaveProperty('formulas');
    // Nothing but formulas that cannot be worked out is not an empty sheet.
    expect(() => readTable('only.xlsx', workbook('<row r="1"><c r="A1"><f>TODAY()</f></c><c r="B1"><f>A1*2</f><v></v></c></row>'))).toThrow(
      expect.objectContaining({ code: 'import.no_formula_results' }),
    );
    expect(() => readTable('empty.xlsx', workbook('<row r="1"><c r="A1" s="2"/></row>'))).toThrow(expect.objectContaining({ code: 'import.empty_sheet' }));
  });

  it('works out formulas that read other sheets of the workbook, and only those it needs', () => {
    const sheetFile = (rows: string) => `<worksheet><sheetData>${rows}</sheetData></worksheet>`;
    const book = (third: string) =>
      zip({
        'xl/workbook.xml':
          '<workbook><sheets><sheet name="Summary" r:id="rId1"/><sheet name="Sales by store" r:id="rId2"/><sheet name="Unused" r:id="rId3"/></sheets></workbook>',
        'xl/_rels/workbook.xml.rels':
          '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Target="worksheets/sheet3.xml"/></Relationships>',
        'xl/sharedStrings.xml': '<sst><si><t>store</t></si><si><t>North</t></si><si><t>South</t></si></sst>',
        'xl/worksheets/sheet1.xml': sheetFile(
          `<row r="1"><c r="A1" t="inlineStr"><is><t>store</t></is></c><c r="B1" t="inlineStr"><is><t>sales</t></is></c></row>
           <row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"><f>SUMIF('Sales by store'!A:A,A2,'Sales by store'!B:B)</f></c></row>
           <row r="3"><c r="A3" t="s"><v>2</v></c><c r="B3"><f>SUMIF('Sales by store'!A:A,A3,'Sales by store'!B:B)</f></c></row>`,
        ),
        'xl/worksheets/sheet2.xml': sheetFile(
          `<row r="1"><c r="A1" t="s"><v>0</v></c></row>
           <row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"><v>10</v></c></row>
           <row r="3"><c r="A3" t="s"><v>2</v></c><c r="B3"><f>B2*3</f></c></row>
           <row r="4"><c r="A4" t="s"><v>1</v></c><c r="B4"><v>5</v></c></row>`,
        ),
        'xl/worksheets/sheet3.xml': third,
      });
    // A damaged sheet that no formula reads costs nothing.
    expect(readTable('summary.xlsx', book('<worksheet><sheetData><row><c r="A1"'))).toMatchObject({
      rows: [
        ['North', '15'],
        ['South', '30'],
      ],
      formulas: { calculated: 2, uncalculated: 0 },
    });
  });

  it('counts what it unpacks, not what the zip says, and refuses damaged workbooks quickly', () => {
    const bomb = workbook(`<row><c r="A1" t="inlineStr"><is><t>${'x'.repeat(200_000)}</t></is></c></row>`);
    expect(() => readFirstSheet(bomb, 10, 10, 100_000)).toThrow(expect.objectContaining({ code: 'import.workbook_too_large' }));
    const many = zip(Object.fromEntries(Array.from({ length: 5_001 }, (_, i) => [`f${i}.xml`, '<a/>'])));
    expect(() => readTable('many.xlsx', many)).toThrow(expect.objectContaining({ code: 'import.bad_workbook' }));
    // An unclosed tag or quote is found in one pass.
    const started = Date.now();
    expect(() => readTable('bad.xlsx', workbook(`<row><c r="A1" t="${'x'.repeat(2_000_000)}`))).toThrow(expect.objectContaining({ code: 'import.bad_workbook' }));
    expect(() => readTable('bad.xlsx', workbook(`${'<row><c r="A1"'.repeat(200_000)}`))).toThrow(expect.objectContaining({ code: 'import.bad_workbook' }));
    expect(Date.now() - started).toBeLessThan(3_000);
    // An entry whose bytes are not the ones its checksum names is damaged, not read as it comes.
    const good = workbook('<row r="1"><c r="A1" t="inlineStr"><is><t>a</t></is></c></row><row r="2"><c r="A2"><v>1</v></c></row>');
    expect(readTable('good.xlsx', good).rows).toEqual([['1']]);
    const at = good.lastIndexOf(Buffer.from('xl/worksheets/sheet1.xml')) - 46;
    const bad = Buffer.from(good);
    bad.writeUInt32LE((bad.readUInt32LE(at + 16) ^ 1) >>> 0, at + 16);
    expect(() => readTable('bad.xlsx', bad)).toThrow(expect.objectContaining({ code: 'import.bad_workbook' }));
  });

  it('reads thousands separators in files with decimal commas', () => {
    expect(columnKind(['1.234', '2.500', '980'], true)).toBe('BIGINT_GROUPED');
    expect(columnKind(['1.234,50', '1.234', '7'], true)).toBe('DOUBLE_COMMA');
    expect(columnKind(['1.5', '2.25'], true)).toBe('DOUBLE');
    expect(columnKind(['1.234', '2.500'], false)).toBe('DOUBLE');
  });

  it('reads text saved by Excel on Windows, and explains a quote that never closes', () => {
    const latin = Uint8Array.from([...'C\xf3digo;A\xf1o\n1;2\n'].map((c) => c.charCodeAt(0)));
    expect(readTable('ventas.csv', latin).header).toEqual(['Código', 'Año']);
    expect(readTable('ventas.csv', text('Código;Año\n1;2\n')).header).toEqual(['Código', 'Año']);
    expect(() => parseCsv('a,b\n1,2\n"3,4\n5,6\n')).toThrow(expect.objectContaining({ code: 'import.open_quote', params: { p1: 3 } }));
    // A CSV whose header starts with PK is a CSV, not a zip.
    expect(readTable('codes.csv', text('PK;name\n1;a\n')).header).toEqual(['PK', 'name']);
  });

  it('says what a protected or old workbook is, and reads UTF-16 text by its mark', () => {
    const compound = Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, ...new Array(504).fill(0)]);
    expect(() => readTable('locked.xlsx', compound)).toThrow(expect.objectContaining({ code: 'import.protected_or_xls' }));
    expect(() => readTable('old.xls', compound)).toThrow(expect.objectContaining({ code: 'import.protected_or_xls' }));
    // Excel's "Unicode Text": UTF-16, little end first, with its mark.
    const utf16 = Uint8Array.from([0xff, 0xfe, ...Buffer.from('name\tamount\nCafé\t12.5\n', 'utf16le')]);
    expect(readTable('export.txt', utf16)).toMatchObject({ header: ['name', 'amount'], rows: [['Café', '12.5']] });
  });

  it('reads a CSV whose first cell starts with a bracket as a CSV', () => {
    const bracketed = text('[Region];[Sales]\nNorth;10\n');
    expect(readTable('report.csv', bracketed).header).toEqual(['[Region]', '[Sales]']);
    // Named otherwise, it is tried as JSON first and read as CSV when it is not JSON.
    expect(readTable('report', bracketed).header).toEqual(['[Region]', '[Sales]']);
    expect(readTable('rows', text('[{"a":1}]')).header).toEqual(['a']);
    expect(() => readTable('rows', text('{"a":1}'))).toThrow(expect.objectContaining({ code: 'import.json_shape' }));
  });

  it('reads the first sheet people see, past hidden sheets and charts', () => {
    const book = (sheets: string, rels: string) =>
      zip({
        'xl/workbook.xml': `<workbook><sheets>${sheets}</sheets></workbook>`,
        'xl/_rels/workbook.xml.rels': `<Relationships>${rels}</Relationships>`,
        'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>secret</t></is></c></row><row r="2"><c r="A2"><v>1</v></c></row></sheetData></worksheet>',
        'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>shown</t></is></c></row><row r="2"><c r="A2"><v>2</v></c></row></sheetData></worksheet>',
        'xl/chartsheets/sheet1.xml': '<chartsheet/>',
      });
    const W = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet';
    const C = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/chartsheet';
    const hidden = book(
      '<sheet name="Lookup" sheetId="1" state="hidden" r:id="rId1"/><sheet name="Data" sheetId="2" r:id="rId2"/>',
      `<Relationship Id="rId1" Type="${W}" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${W}" Target="worksheets/sheet2.xml"/>`,
    );
    expect(readTable('book.xlsx', hidden)).toMatchObject({ header: ['shown'], rows: [['2']] });
    const chart = book(
      '<sheet name="Chart" sheetId="1" r:id="rId3"/><sheet name="Data" sheetId="2" r:id="rId2"/>',
      `<Relationship Id="rId3" Type="${C}" Target="chartsheets/sheet1.xml"/><Relationship Id="rId2" Type="${W}" Target="worksheets/sheet2.xml"/>`,
    );
    expect(readTable('book.xlsx', chart)).toMatchObject({ header: ['shown'], rows: [['2']] });
    // A formula of the sheet shown still reads the hidden one, by its place among all of them.
    const formula = zip({
      'xl/workbook.xml': '<workbook><sheets><sheet name="Lookup" sheetId="1" state="hidden" r:id="rId1"/><sheet name="Data" sheetId="2" r:id="rId2"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels': `<Relationships><Relationship Id="rId1" Type="${W}" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${W}" Target="worksheets/sheet2.xml"/></Relationships>`,
      'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1"><v>40</v></c></row></sheetData></worksheet>',
      'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>n</t></is></c></row><row r="2"><c r="A2"><f>A3+2</f></c></row><row r="3"><c r="A3"><v>1</v></c></row></sheetData></worksheet>',
    });
    expect(readTable('book.xlsx', formula).rows).toEqual([['3'], ['1']]);
  });

  it('takes the keys of every JSON object as columns', () => {
    const list = Array.from({ length: 1_500 }, (_, i) => (i === 1_200 ? { a: i, late: 'yes' } : { a: i }));
    const read = readTable('rows.json', text(JSON.stringify(list)));
    expect(read.header).toEqual(['a', 'late']);
    expect(read.rows[1_200]).toEqual(['1200', 'yes']);
  });
});

describe('the team file store', () => {
  let world: World;
  let ana: Principal;
  let eva: Principal;

  beforeAll(async () => {
    world = await buildWorld();
    ana = (await authenticate(world.db, world.tokens.anaSpain))!;
    eva = (await authenticate(world.db, world.tokens.evaColombia))!;
  });

  afterAll(async () => {
    await world?.files.closeAll();
    await world?.db.close();
  });

  const files = (teamId: string, maxConcurrent = 2) =>
    fileConnector(world.files, { url: `files:${teamId}`, username: '', timeoutMs: 10_000, maxRows: 1000, maxConcurrent });

  it('says what is wrong with a query instead of an unexpected error', async () => {
    const c = files(ana.teamId);
    for (const [sql, message] of [
      ['SELECT no_such_column FROM (SELECT 1 AS a)', /no_such_column/],
      ['SELECT * FROM no_such_table', /no_such_table/],
      ['SELEC 1', /syntax error/i],
    ] as const) {
      const err = await c.query(sql, { maxRows: 10, timeoutMs: 5_000 }).catch((e: unknown) => e);
      expect(isUserError(err), sql).toBe(true);
      expect((err as Error).message).toMatch(message);
    }
  });

  it('refuses a missing parameter instead of reading it as empty, and leaves struct literals alone', async () => {
    const c = files(ana.teamId);
    await expect(c.query('SELECT 1 WHERE {from:Date} IS NULL', { maxRows: 10, timeoutMs: 5_000 })).rejects.toMatchObject({ code: 'query.missing_param', params: { p1: 'from' } });
    expect((await c.query('SELECT 1 AS one WHERE {from:Date} IS NULL', { params: { from: null }, maxRows: 10, timeoutMs: 5_000 })).rows).toEqual([[1]]);
    expect(translatePlaceholders("SELECT {a: 1} AS s, {'b': x} AS t, {n:Int} AS n")).toBe("SELECT {a: 1} AS s, {'b': x} AS t, CAST($n AS BIGINT) AS n");
    expect((await c.query('SELECT {a: 1}.a AS a', { maxRows: 10, timeoutMs: 5_000 })).rows).toEqual([[1]]);
  });

  it('streams results: a huge result stops at the row and byte limits without being built', async () => {
    const c = files(ana.teamId);
    const started = Date.now();
    const r = await c.query('SELECT range AS n FROM range(200000000)', { maxRows: 10, timeoutMs: 20_000 });
    expect(r.rows).toHaveLength(10);
    expect(r.truncated).toBe(true);
    expect(Date.now() - started).toBeLessThan(5_000);
    const wide = await c.query("SELECT repeat('x', 1000) AS s FROM range(1000)", { maxRows: 1000, maxBytes: 10_000, timeoutMs: 5_000 });
    expect(wide.truncated).toBe(true);
    expect(wide.rows.length).toBeLessThan(11);
    const exact = await c.query('SELECT 9007199254740993::BIGINT AS big, 3::BIGINT AS small, 200.50::DECIMAL(10, 2) AS amount', { maxRows: 10, timeoutMs: 5_000 });
    expect(exact.rows).toEqual([['9007199254740993', 3, 200.5]]);
  });

  it('warns about values that could not be read as their column type', async () => {
    const saved = await importTable(world.db, world.files, world.services.pool, ana, {
      table: 'visits',
      fileName: 'visits.csv',
      header: ['day', 'count'],
      rows: [
        ['2026-02-28', '1'],
        ['2026-02-30', '2'],
        ['2026-03-01', '3'],
      ],
      commaDecimals: false,
      replace: false,
    });
    // The type is in the code, so the web app translates the whole sentence; the params carry no English word.
    expect(saved.warnings).toEqual([
      expect.objectContaining({
        column: 'day',
        type: 'dates',
        count: 1,
        example: '2026-02-30',
        code: 'import.values_left_empty.dates',
        params: { p1: 1, p2: 'day', p4: '2026-02-30' },
        message: expect.stringMatching(/1 value\(s\) of "day" could not be read as dates/),
      }),
    ]);
    const thousands = await importTable(world.db, world.files, world.services.pool, ana, {
      table: 'amounts',
      fileName: 'amounts.csv',
      ...readTable('amounts.csv', text('id;amount;units\n1;1.234,50;1.234\n2;2,5;2.500\n3;980;980\n')),
      replace: false,
    });
    expect(thousands.columns).toEqual([
      { name: 'id', type: 'BIGINT' },
      { name: 'amount', type: 'DOUBLE' },
      { name: 'units', type: 'BIGINT' },
    ]);
    expect(thousands.warnings).toEqual([]);
    expect(thousands).toMatchObject({ formulas_calculated: 0, formulas_without_result: 0 });
    // A workbook's formulas without results: the import says how many it worked out and how many it left empty.
    const written = await importTable(world.db, world.files, world.services.pool, ana, {
      table: 'written',
      fileName: 'written.xlsx',
      ...readTable(
        'written.xlsx',
        workbook(
          '<row r="1"><c r="A1" t="inlineStr"><is><t>units</t></is></c><c r="B1" t="inlineStr"><is><t>twice</t></is></c><c r="C1" t="inlineStr"><is><t>today</t></is></c></row><row r="2"><c r="A2"><v>3</v></c><c r="B2"><f>A2*2</f><v></v></c><c r="C2"><f>TODAY()</f></c></row>',
        ),
      ),
      replace: false,
    });
    expect(written).toMatchObject({ rows: 1, formulas_calculated: 1, formulas_without_result: 1, warnings: [] });
    const ws = new Workspace(world.services, ana);
    expect((await ws.runQuery({ connection: 'files', sql: 'SELECT units, twice, today FROM written' })).rows).toEqual([[3, 6, null]]);
    expect((await ws.runQuery({ connection: 'files', sql: 'SELECT amount, units FROM amounts ORDER BY id' })).rows).toEqual([
      [1234.5, 1234],
      [2.5, 2500],
      [980, 980],
    ]);
  });

  it('keeps a file name with a quote where it is cut', async () => {
    const fileName = `${'x'.repeat(199)}'s file.csv`;
    await importTable(world.db, world.files, world.services.pool, ana, { table: 'quoted', fileName, header: ['a'], rows: [['1']], commaDecimals: false, replace: false });
    const tables = await files(ana.teamId).listTables(['files']);
    expect(tables.find((t) => t.name === 'quoted')?.comment).toBe(fileName.slice(0, 200));
  });

  it('leaves nothing half done: a failed import lists no table, and a table can be deleted whatever is left of it', async () => {
    // The store's folder is a file: the table cannot be made.
    const blocker = join(mkdtempSync(join(tmpdir(), 'platform-blocked-')), 'files');
    writeFileSync(blocker, 'in the way');
    const blocked = new FileStore(blocker);
    await expect(
      importTable(world.db, blocked, world.services.pool, eva, { table: 'never', fileName: 'never.csv', header: ['a'], rows: [['1']], commaDecimals: false, replace: false }),
    ).rejects.toThrow();
    expect((await listImports(world.db, eva.teamId)).map((t) => t.name)).not.toContain('never');
    await blocked.closeAll();

    // A row whose table is gone (a failure between the two stores) can still be deleted.
    await importTable(world.db, world.files, world.services.pool, eva, { table: 'orphan', fileName: 'o.csv', header: ['a'], rows: [['1']], commaDecimals: false, replace: false });
    await world.files.use(eva.teamId, (conn) => conn.run('DROP TABLE orphan'));
    await deleteImport(world.db, world.files, eva, 'orphan');
    expect((await listImports(world.db, eva.teamId)).map((t) => t.name)).not.toContain('orphan');
  });

  it('keeps a table a dataset reads, and deletes one whose name is only a column, an alias or a string there', async () => {
    const make = (table: string, header: string[], row: string[]) =>
      importTable(world.db, world.files, world.services.pool, eva, { table, fileName: `${table}.csv`, header, rows: [row], commaDecimals: false, replace: false });
    await make('orders', ['region', 'total'], ['north', '3']);
    await make('region', ['code'], ['north']);
    await make('note', ['text'], ['x']);
    const ws = new Workspace(world.services, eva);
    await ws.saveDataset({ name: 'orders_by_region', connection: 'files', description: 'Orders by region.', sql: "SELECT region, sum(total) AS note FROM orders /* region */ WHERE region <> 'note' GROUP BY region" });
    await expect(deleteImport(world.db, world.files, eva, 'orders')).rejects.toMatchObject({ code: 'import.in_use' });
    await deleteImport(world.db, world.files, eva, 'region');
    await deleteImport(world.db, world.files, eva, 'note');
    expect((await listImports(world.db, eva.teamId)).map((t) => t.name)).toContain('orders');
  });

  it('drops tables of an import that never finished when a store opens, and closes stores nobody uses', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'platform-left-'));
    const team = '00000000-0000-4000-8000-000000000001';
    const raw = await DuckDBInstance.create(join(dir, `${team}.duckdb`));
    const conn = await raw.connect();
    await conn.run('CREATE TABLE __import_abc (a VARCHAR)');
    await conn.run('CREATE TABLE kept (a VARCHAR)');
    conn.closeSync();
    raw.closeSync();
    const store = new FileStore(dir, { idleMs: 50 });
    const names = await store.use(team, async (c) => (await c.runAndReadAll("SELECT table_name FROM duckdb_tables() ORDER BY 1")).getRowsJson().map((r) => r[0]));
    expect(names).toEqual(['kept']);
    expect(store.openTeams).toEqual([team]);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(store.openTeams).toEqual([]);
    // Opened again on the next use.
    expect(await store.use(team, async (c) => (await c.runAndReadAll('SELECT count(*) FROM kept')).getRowsJson())).toEqual([['0']]);
    await store.closeAll();
  });

  it('loads the sample again without touching the datasets a team changed, with defaults that end today', async () => {
    await loadSample(world.services, eva, new Date('2027-03-10T12:00:00Z'));
    const ws = new Workspace(world.services, eva);
    const byDay = await ws.datasetDetail('sample_sales_by_day');
    expect(byDay.parameters).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'from', default: '2027-02-09' }), expect.objectContaining({ name: 'to', default: '2027-03-10' })]));
    await ws.saveDataset({ ...{ name: 'sample_channels', connection: 'files' }, description: 'Our own channels.', sql: 'SELECT channel FROM sample_orders GROUP BY channel' });
    await loadSample(world.services, eva, new Date('2027-03-11T12:00:00Z'));
    const channels = await ws.datasetDetail('sample_channels');
    expect(channels.description).toBe('Our own channels.');
    // The ones the team left as they were end today again.
    const moved = await ws.datasetDetail('sample_sales_by_day');
    expect(moved.parameters).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'from', default: '2027-02-10' }), expect.objectContaining({ name: 'to', default: '2027-03-11' })]));
    expect(moved.version).toBe(byDay.version + 1);
    // Loaded again the same day, nothing is saved again.
    await loadSample(world.services, eva, new Date('2027-03-11T18:00:00Z'));
    expect((await ws.datasetDetail('sample_sales_by_day')).version).toBe(moved.version);
  });

  it("writes the sample dashboard's words in the language of whoever loads it", () => {
    const es = sampleDashboard('es');
    expect(es.title).toBe('Ventas de la tienda de ejemplo');
    expect(es.filters.map((f) => f.label)).toEqual(['Periodo', 'Canal']);
    expect(es.html).toContain('label="Ingresos"');
    expect(es.html).toContain('headers="Tienda,Canal,Pedidos,Ingresos,Pedido medio,Devoluciones"');
    // The blocks keep their names, the same in every language.
    expect(es.html.match(/data-block="[^"]+"/g)).toEqual(sampleDashboard('en').html.match(/data-block="[^"]+"/g));
  });
});

describe('plugins', () => {
  const manifest = (name: string, tag: string, entry = 'index.js') =>
    JSON.stringify({
      name,
      version: '1.0.0',
      title: name,
      description: `The ${name} plugin.`,
      entry,
      components: [{ tag, title: tag, description: 'A component.', attributes: {}, example: `<${tag}></${tag}>` }],
    });
  const plugin = (dir: string, name: string, tag: string, entry?: string) => {
    mkdirSync(join(dir, name));
    writeFileSync(join(dir, name, 'plugin.json'), manifest(name, tag, entry));
    writeFileSync(join(dir, name, 'index.js'), '');
  };

  it('loads core first, keeps entries inside their folder and skips folders it cannot read', () => {
    const dir = mkdtempSync(join(tmpdir(), 'platform-plugins-'));
    plugin(dir, 'core', 'pt-kpi');
    plugin(dir, 'aaa', 'pt-kpi');
    plugin(dir, 'escape', 'pt-escape', '../core/index.js');
    plugin(dir, 'fine', 'pt-fine');
    let linked = true;
    try {
      symlinkSync(join(dir, 'missing'), join(dir, 'dangling'), 'dir');
    } catch {
      linked = false; // Creating links needs a privilege on some Windows machines.
    }
    const log: string[] = [];
    const registry = PluginRegistry.load(dir, (m) => log.push(m));
    expect(registry.components([]).get('pt-kpi')?.plugin).toBe('core');
    expect(registry.list().map((p) => p.name).sort()).toEqual(['core', 'fine']);
    expect(log.join('\n')).toMatch(/"aaa" skipped: component pt-kpi already defined/);
    expect(log.join('\n')).toMatch(/"escape" skipped: entry file \.\.\/core\/index\.js must be inside/);
    if (linked) expect(log.join('\n')).toMatch(/"dangling" skipped/);
  });
});
