import { UserError } from './errors.js';
import { readFirstSheet } from './xlsx.js';

/*
 * Reading an imported file (CSV, Excel or JSON) into its header and rows of text. Nothing here touches the store or
 * the database: a worker thread runs it (file-reader.ts), so a large file or workbook never holds the server.
 */

export const MAX_IMPORT_BYTES = 25 * 1024 * 1024;
export const MAX_IMPORT_ROWS = 200_000;
export const MAX_IMPORT_COLUMNS = 100;

/** A number with a decimal dot (12.5), and one with a decimal comma (12,5 or 1.234,50). */
export const DEC = /^-?\d*\.\d+$/;
export const DEC_COMMA = /^-?\d{1,3}(\.\d{3})*,\d+$|^-?\d+,\d+$/;

const unreadable = (why: string, code: string, params?: Record<string, string | number>) =>
  new UserError(`The file could not be read: ${why}`, 'invalid', code, params);

const utf8 = new TextDecoder('utf-8', { fatal: true });
// What Excel writes when it saves CSV on Windows in Western European languages.
const windows1252 = new TextDecoder('windows-1252');

/**
 * A compound file (D0 CF 11 E0): what Excel writes for a workbook protected with a password, and for the old .xls
 * format. Neither can be read here, and neither is text.
 */
export function isCompoundFile(bytes: Uint8Array): boolean {
  return [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].every((v, i) => bytes[i] === v);
}

export const compoundWorkbook = () =>
  new UserError(
    'The file is a workbook protected with a password, or one in the old Excel format (.xls). Save it as an Excel workbook (.xlsx) without a password and try again.',
    'invalid',
    'import.protected_or_xls',
  );

/**
 * The text of a file: UTF-16 when it starts with its mark (Excel's "Unicode Text"), UTF-8 when it is valid UTF-8,
 * else Windows-1252, never with replacement characters.
 */
export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  if (bytes.includes(0)) throw unreadable('it is not a text file. Import a CSV, an Excel workbook (.xlsx) or a JSON file.', 'import.not_text');
  let text: string;
  try {
    text = utf8.decode(bytes);
  } catch {
    text = windows1252.decode(bytes);
  }
  return text.replace(/^﻿/, '');
}

/** The delimiter of a CSV file: the one that splits the first line most, outside quotes. */
function delimiterOf(text: string): string {
  const firstLine = text.slice(0, text.search(/\r?\n/) < 0 ? text.length : text.search(/\r?\n/));
  let best = ',';
  let most = 0;
  for (const d of [',', ';', '\t', '|']) {
    let n = 0;
    let quoted = false;
    for (const ch of firstLine) {
      if (ch === '"') quoted = !quoted;
      else if (ch === d && !quoted) n += 1;
    }
    if (n > most) {
      most = n;
      best = d;
    }
  }
  return best;
}

/**
 * A CSV file as rows of cells: quoted cells may hold the delimiter, quotes ("")
 * and line breaks. A quote that opens a cell and is never closed is an error:
 * it would take the rest of the file into one cell.
 */
export function parseCsv(text: string): { rows: string[][]; delimiter: string } {
  const delimiter = delimiterOf(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let line = 1;
  let openedAt = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '\n') line += 1;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') quoted = false;
      else cell += ch;
      continue;
    }
    if (ch === '"' && cell === '') {
      quoted = true;
      openedAt = line;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') {
        i += 1;
        line += 1;
      }
      row.push(cell);
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
      cell = '';
      // Past the limit, reading on only costs time: the caller refuses the file.
      if (rows.length > MAX_IMPORT_ROWS + 1) return { rows, delimiter };
    } else cell += ch;
  }
  if (quoted) {
    throw unreadable(`a quote (") opened on line ${openedAt} is never closed. Close it, or remove it.`, 'import.open_quote', { p1: openedAt });
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return { rows, delimiter };
}

/** A JSON array of objects (or {"data": [...]}) as rows, with the keys of all objects as headers. */
function parseJson(text: string): string[][] {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw unreadable('it is not valid JSON.', 'import.bad_json');
  }
  const list = Array.isArray(value) ? value : value && typeof value === 'object' && Array.isArray((value as { data?: unknown }).data) ? (value as { data: unknown[] }).data : null;
  if (!list) throw unreadable('JSON must be a list of objects, or an object with a "data" list.', 'import.json_shape');
  if (list.length > MAX_IMPORT_ROWS) tooManyRows();
  const keys = new Set<string>();
  for (const item of list) {
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      for (const k of Object.keys(item)) {
        keys.add(k);
        if (keys.size > MAX_IMPORT_COLUMNS) tooManyColumns();
      }
    }
  }
  if (!keys.size) throw unreadable('the JSON list has no objects.', 'import.json_shape');
  const header = [...keys];
  const cell = (v: unknown) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
  return [header, ...list.map((item) => header.map((k) => cell(item && typeof item === 'object' ? (item as Record<string, unknown>)[k] : undefined)))];
}

function tooManyRows(): never {
  throw new UserError(`The file has more than ${MAX_IMPORT_ROWS.toLocaleString('en')} rows. Split it, or load it into a database.`, 'invalid', 'import.too_many_rows', { max: MAX_IMPORT_ROWS });
}

function tooManyColumns(): never {
  throw new UserError(`The file has more than ${MAX_IMPORT_COLUMNS} columns.`, 'invalid', 'import.too_many_columns', { max: MAX_IMPORT_COLUMNS });
}

/** Of a workbook's formulas without results in the file: how many were worked out, and how many could not be and were left empty. */
export interface FormulaCounts {
  calculated: number;
  uncalculated: number;
}

/**
 * A file as a header row and rows of text cells, by what its bytes and name
 * say it is. formulas, for a workbook whose first sheet has formulas without
 * results in the file: how many were worked out and how many left empty.
 */
export function readTable(fileName: string, bytes: Uint8Array): { header: string[]; rows: string[][]; commaDecimals: boolean; formulas?: FormulaCounts } {
  if (!bytes.length) throw new UserError('The file is empty.', 'invalid', 'file.empty');
  if (bytes.length > MAX_IMPORT_BYTES) throw new UserError('The file is too large (at most 25 MB).', 'invalid', 'file.too_large', { max: '25 MB' });
  if (isCompoundFile(bytes)) throw compoundWorkbook();
  let all: string[][];
  let commaDecimals = false;
  let formulas: FormulaCounts | undefined;
  if (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
    const sheet = readFirstSheet(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), MAX_IMPORT_ROWS + 1, MAX_IMPORT_COLUMNS);
    if (!sheet.rows.length) {
      // Nothing but formulas that could not be worked out is not an empty sheet: say what to do about it.
      if (sheet.uncalculated) {
        throw unreadable(
          'the formulas of its first sheet have no results stored in the file, and the platform could not work them out. Open the workbook in a spreadsheet application, save it and import it again.',
          'import.no_formula_results',
        );
      }
      throw unreadable('the first sheet of the workbook is empty.', 'import.empty_sheet');
    }
    if (sheet.calculated || sheet.uncalculated) formulas = { calculated: sheet.calculated, uncalculated: sheet.uncalculated };
    // The header is one of the rows the sheet counts.
    if (sheet.total - 1 > MAX_IMPORT_ROWS) tooManyRows();
    if (sheet.width > MAX_IMPORT_COLUMNS) tooManyColumns();
    all = sheet.rows;
  } else {
    const text = decodeText(bytes);
    const csv = () => {
      const parsed = parseCsv(text);
      // In files that separate cells with ";" numbers usually have decimal commas. Tab- or pipe-separated ones may
      // have either: decimal commas only when some number has one and none has a decimal dot.
      commaDecimals = parsed.delimiter === ';' || (parsed.delimiter !== ',' && hasCommaDecimals(parsed.rows.slice(1)));
      return parsed.rows;
    };
    if (/\.json$/i.test(fileName)) all = parseJson(text);
    else if (/\.(csv|tsv|txt)$/i.test(fileName) || !/^\s*[[{]/.test(text)) all = csv();
    else {
      // A file named otherwise that starts like JSON is JSON, unless it does not read as JSON: [Region];[Sales] is a CSV header.
      try {
        all = parseJson(text);
      } catch (err) {
        if (!(err instanceof UserError) || err.code !== 'import.bad_json') throw err;
        all = csv();
      }
    }
  }
  // Only the column names is an empty table, every column text: one people fill in from a page (a dashboard's "edits").
  if (!all.length || !all[0]!.some((name) => name.trim() !== '')) throw unreadable('it needs a first row with the column names.', 'import.no_rows');
  if (all.length - 1 > MAX_IMPORT_ROWS) tooManyRows();
  let width = 0;
  for (const r of all) if (r.length > width) width = r.length;
  if (width > MAX_IMPORT_COLUMNS) tooManyColumns();
  const pad = (r: string[]) => Array.from({ length: width }, (_, i) => (r[i] ?? '').trim());
  return { header: pad(all[0]!), rows: all.slice(1).map(pad), commaDecimals, ...(formulas ? { formulas } : {}) };
}

/** Numbers written with decimal commas (12,5 or 1.234,50) and none with a decimal dot (12.5). */
function hasCommaDecimals(rows: string[][]): boolean {
  let comma = false;
  for (const row of rows) {
    for (const cell of row) {
      const v = cell.trim();
      if (DEC.test(v)) return false;
      if (!comma && DEC_COMMA.test(v)) comma = true;
    }
  }
  return comma;
}
