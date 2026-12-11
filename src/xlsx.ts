import { UserError } from './errors.js';
import { Calculator, COLUMNS, errorOf, FormulaError, Pending, ROWS, SheetCells, type Cell, type Filled, type Grid } from './formulas.js';
import { ZipReader, type ZipErrors } from './zip.js';

/**
 * Excel workbooks (.xlsx) as rows of text cells: the first sheet for files
 * imported as tables, the first few sheets for files attached for the
 * assistant. It trusts nothing the file declares: it counts the bytes it
 * really unpacks against a budget, reads a bounded number of zip entries,
 * unpacks only the entries it needs (the workbook, its links, the sheets
 * asked for, the shared strings and the styles) and scans the XML in one pass
 * with indexOf, so a damaged or hostile file costs at most the budget. Dates
 * come out as ISO text (2026-11-30, 2026-11-30 14:05:00) from the number
 * formats in the styles; numbers in exponent notation as decimals.
 *
 * A formula is read as the result the file holds for it. A workbook written
 * by a program, not saved from a spreadsheet application, may hold formulas
 * with no result: those are worked out here (src/formulas.ts) from the cells
 * of the workbook, whatever sheet they are in, within limits of their own.
 * The ones that cannot be worked out for sure read as empty. Both are
 * counted, so whoever shows the sheet can say so.
 */

/** Bytes unpacked at most from one workbook: a 25 MB file of 200,000 rows unpacks to about this much. */
export const MAX_XLSX_UNPACKED = 320 * 1024 * 1024;
/** Zip entries read at most: a workbook has tens; thousands mean something else. */
const MAX_ENTRIES = 5_000;
/** Sheets of a workbook known by name at most, for the formulas that read other sheets. */
const MAX_LISTED_SHEETS = 500;
/** Cells kept at most to work formulas out, over all the sheets they read: a workbook with more keeps its formulas without results empty. */
const MAX_CALCULATION_CELLS = 1_000_000;

const damaged = () => new UserError('The file could not be read: the Excel workbook is damaged. Save it again and try once more.', 'invalid', 'import.bad_workbook');
const tooLarge = () =>
  new UserError(
    `The workbook unpacks to more than ${Math.round(MAX_XLSX_UNPACKED / 1024 / 1024)} MB. Save the sheet as CSV, or split it.`,
    'invalid',
    'import.workbook_too_large',
    { max: `${Math.round(MAX_XLSX_UNPACKED / 1024 / 1024)} MB` },
  );

/** How a workbook that cannot be read is told. */
const WORKBOOK_ERRORS: ZipErrors = {
  damaged,
  tooLarge,
  zip64: () =>
    new UserError('This workbook uses a zip format (ZIP64) the platform does not read. Save it again from Excel, or as CSV.', 'invalid', 'import.workbook_zip64'),
  encrypted: () => new UserError('The workbook is protected with a password. Save it without one and try again.', 'invalid', 'import.encrypted_workbook'),
};

// ---------------------------------------------------------------- XML, one pass

interface Tag {
  /** The name without its namespace prefix (x:row is row). */
  name: string;
  closing: boolean;
  empty: boolean;
  /** The text of the tag, for its attributes. */
  text: string;
  /** Where the tag starts and where the text after it starts. */
  start: number;
  end: number;
  /** Its attributes, read the first time one is asked for. */
  attrs?: Map<string, string>;
}

const LT = 0x3c;
const GT = 0x3e;

/** The tags of an XML document in order, found with indexOf. Comments, CDATA and declarations are skipped. */
function* tags(xml: Buffer): Generator<Tag> {
  let pos = 0;
  for (;;) {
    const lt = xml.indexOf(LT, pos);
    if (lt < 0) return;
    const next = xml[lt + 1];
    if (next === 0x21 /* ! */) {
      const isComment = xml[lt + 2] === 0x2d && xml[lt + 3] === 0x2d;
      const isData = xml.toString('latin1', lt, lt + 9) === '<![CDATA[';
      const close = xml.indexOf(isComment ? '-->' : isData ? ']]>' : '>', lt + 2);
      if (close < 0) throw damaged();
      pos = close + (isComment || isData ? 3 : 1);
      continue;
    }
    if (next === 0x3f /* ? */) {
      const close = xml.indexOf('?>', lt + 2);
      if (close < 0) throw damaged();
      pos = close + 2;
      continue;
    }
    // The end of the tag: the first ">" outside quoted attribute values.
    let gt = -1;
    let quote = 0;
    for (let i = lt + 1; i < xml.length; i++) {
      const c = xml[i]!;
      if (quote) {
        if (c === quote) quote = 0;
      } else if (c === 0x22 || c === 0x27) quote = c;
      else if (c === GT) {
        gt = i;
        break;
      } else if (c === LT) throw damaged();
    }
    if (gt < 0) throw damaged();
    const text = xml.toString('utf8', lt + 1, gt);
    const closing = text.startsWith('/');
    const raw = /^\/?([^\s/>]+)/.exec(text)?.[1] ?? '';
    const colon = raw.indexOf(':');
    yield { name: colon >= 0 ? raw.slice(colon + 1) : raw, closing, empty: text.endsWith('/'), text, start: lt, end: gt + 1 };
    pos = gt + 1;
  }
}

/** An attribute of a tag, by its name without namespace prefix (r:id is id). */
function attribute(tag: Tag, name: string): string | undefined {
  if (!tag.attrs) {
    // The attributes of one tag, which is short: no pattern runs across the document.
    tag.attrs = new Map();
    for (const m of tag.text.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      const key = m[1]!;
      const colon = key.indexOf(':');
      const local = colon >= 0 && !key.startsWith('xmlns') ? key.slice(colon + 1) : key;
      if (!tag.attrs.has(local)) tag.attrs.set(local, unescape(m[2] ?? m[3] ?? ''));
    }
  }
  return tag.attrs.get(name);
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function unescape(text: string): string {
  if (!text.includes('&') && !text.includes('_x')) return text;
  return text
    .replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,4});/gi, (whole, code: string) => {
      if (code[0] === '#') {
        const n = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
        return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : '';
      }
      return ENTITIES[code] ?? whole;
    })
    .replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

/** The text between a tag and the next tag. */
function textAfter(xml: Buffer, tag: Tag): string {
  const lt = xml.indexOf(LT, tag.end);
  return unescape(xml.toString('utf8', tag.end, lt < 0 ? xml.length : lt));
}

// ---------------------------------------------------------------- numbers and dates

/** Built-in number formats that are dates (14-17, 22, 27-36, 50-58), times (18-21, 45, 47) or a duration (46, [h]:mm:ss). */
const BUILTIN_DATE = new Set([14, 15, 16, 17, 22, 27, 28, 29, 30, 31, 34, 35, 36, 50, 51, 52, 53, 54, 57, 58]);
const BUILTIN_TIME = new Set([18, 19, 20, 21, 32, 33, 45, 47, 55, 56]);
const BUILTIN_DURATION = 46;

/** duration: elapsed time ([h]:mm:ss), whose hours go past 24. */
type CellFormat = 'date' | 'datetime' | 'time' | 'duration' | undefined;

/** Whether a custom number format shows a date, a date and time, a time, or a duration. */
function formatKind(code: string): CellFormat {
  const unquoted = code.replace(/"[^"]*"/g, '').replace(/\\./g, '');
  // [h], [mm] or [ss]: hours, minutes or seconds counted past the day, not a time of day.
  if (/\[(h+|m+|s+)\]/i.test(unquoted)) return 'duration';
  const bare = unquoted.replace(/\[[^\]]*\]/g, '').toLowerCase();
  const date = /[yd]/.test(bare) || /(^|[^h:])m{3,}/.test(bare);
  const time = /[hs]/.test(bare);
  if (date) return time ? 'datetime' : 'date';
  return time ? 'time' : undefined;
}

/** The format of each cell style (the s attribute of a cell), from styles.xml. */
function cellFormats(xml: Buffer | undefined): CellFormat[] {
  if (!xml) return [];
  const custom = new Map<number, CellFormat>();
  const out: CellFormat[] = [];
  let inXfs = false;
  for (const tag of tags(xml)) {
    if (tag.name === 'numFmt' && !tag.closing) {
      const id = Number(attribute(tag, 'numFmtId'));
      custom.set(id, formatKind(attribute(tag, 'formatCode') ?? ''));
    } else if (tag.name === 'cellXfs') inXfs = !tag.closing && !tag.empty;
    else if (inXfs && tag.name === 'xf' && !tag.closing) {
      const id = Number(attribute(tag, 'numFmtId') ?? 0);
      out.push(custom.has(id) ? custom.get(id) : BUILTIN_DATE.has(id) ? (id === 22 ? 'datetime' : 'date') : BUILTIN_TIME.has(id) ? 'time' : id === BUILTIN_DURATION ? 'duration' : undefined);
    }
  }
  return out;
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

/** An Excel date serial as ISO text. Days count from 1899-12-30 (1900 system, with its 29 February 1900) or 1904-01-01. */
export function excelDate(serial: number, kind: Exclude<CellFormat, undefined>, date1904 = false): string | undefined {
  if (!Number.isFinite(serial) || serial < 0 || serial > 2_958_465) return undefined;
  if (kind === 'duration') {
    // 1.25 is 30 hours: written 30:00:00, every hour kept.
    const seconds = Math.round(serial * 86_400);
    return `${pad(Math.floor(seconds / 3600))}:${pad(Math.floor((seconds % 3600) / 60))}:${pad(seconds % 60)}`;
  }
  if (kind === 'time') {
    const seconds = Math.round((serial % 1) * 86_400) % 86_400;
    return `${pad(Math.floor(seconds / 3600))}:${pad(Math.floor((seconds % 3600) / 60))}:${pad(seconds % 60)}`;
  }
  const days = date1904 ? serial + 1462 : serial < 61 ? serial + 1 : serial;
  const d = new Date(Date.UTC(1899, 11, 30) + Math.round(days * 86_400) * 1000);
  const day = `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  const clock = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
  if (kind === 'date' && clock === '00:00:00') return day;
  return `${day} ${clock}`;
}

/** A number as Excel stores it, written without an exponent (1.2E-5 is 0.000012). */
export function plainNumber(text: string): string {
  if (!/e/i.test(text)) return text;
  const n = Number(text);
  if (!Number.isFinite(n)) return text;
  const s = String(n);
  if (!/e/i.test(s)) return s;
  const [mantissa, exponent] = s.split('e') as [string, string];
  const e = Number(exponent);
  if (e < 0) return n.toFixed(Math.min(100, (mantissa.split('.')[1]?.length ?? 0) - e));
  return BigInt(n).toString();
}

function columnIndex(ref: string): number {
  let n = 0;
  for (let i = 0; i < ref.length; i++) {
    const c = ref.charCodeAt(i);
    if (c < 65 || c > 90) break;
    n = n * 26 + (c - 64);
    if (n > 20_000) return -1;
  }
  return n - 1;
}

// ---------------------------------------------------------------- the workbook

/** Text of a shared string or an inline string: its <t> runs, without phonetic guides (<rPh>). */
function sharedStrings(xml: Buffer | undefined): string[] {
  if (!xml) return [];
  const out: string[] = [];
  let current: string[] | undefined;
  let phonetic = 0;
  for (const tag of tags(xml)) {
    if (tag.name === 'si') {
      if (tag.closing) {
        out.push((current ?? []).join(''));
        current = undefined;
      } else if (tag.empty) out.push('');
      else current = [];
    } else if (tag.name === 'rPh') {
      if (!tag.empty) phonetic += tag.closing ? -1 : 1;
    } else if (tag.name === 't' && !tag.closing && !tag.empty && current && phonetic === 0) {
      current.push(textAfter(xml, tag));
    }
  }
  return out;
}

export interface Sheet {
  name: string;
  /** Rows with a value, up to the maximum asked for. */
  rows: string[][];
  /** All rows with a value in the sheet. */
  total: number;
  /** Columns up to the last one with a value. */
  width: number;
  /** Cells of the whole sheet with a formula whose result the file does not hold, worked out here. */
  calculated: number;
  /** The same, for the formulas that could not be worked out: they read as empty. */
  uncalculated: number;
}

function resolveTarget(target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const parts = ['xl'];
  for (const p of target.split('/')) {
    if (p === '..') parts.pop();
    else if (p && p !== '.') parts.push(p);
  }
  return parts.join('/');
}

/** A workbook opened for reading: its sheets and where each one is, and where its strings and styles are. */
interface Workbook {
  zip: ZipReader;
  /** The sheets to read: the first ones people see that hold cells (not hidden, not charts), up to the number asked for. */
  sheets: { name: string; path: string }[];
  /** Every sheet the workbook lists: a formula may read any of them. */
  all: { name: string; path: string }[];
  date1904: boolean;
  stringsPath: string;
  stylesPath: string;
}

/** Reads the workbook's list of sheets and its links, unpacking only those two entries. */
function openWorkbook(file: Buffer, maxSheets: number, maxUnpacked: number): Workbook {
  const zip = new ZipReader(file, { budget: maxUnpacked, maxEntries: MAX_ENTRIES, errors: WORKBOOK_ERRORS });
  const workbook = zip.get('xl/workbook.xml');
  if (!workbook) throw new UserError('The file is not an Excel workbook (.xlsx). Import a CSV, an Excel workbook or a JSON file.', 'invalid', 'import.not_workbook');
  const listed: { name: string; rel: string; hidden: boolean }[] = [];
  let date1904 = false;
  for (const tag of tags(workbook)) {
    if (tag.name === 'workbookPr' && !tag.closing) date1904 = ['1', 'true'].includes(attribute(tag, 'date1904') ?? '');
    if (tag.name === 'sheet' && !tag.closing && listed.length < MAX_LISTED_SHEETS) {
      const state = attribute(tag, 'state') ?? '';
      listed.push({ name: attribute(tag, 'name') ?? 'Sheet', rel: attribute(tag, 'id') ?? '', hidden: state === 'hidden' || state === 'veryHidden' });
    }
  }
  if (!listed.length) throw new UserError('The file could not be read: the workbook has no sheets.', 'invalid', 'import.empty_sheet');
  const paths = new Map<string, string>();
  /** Links to something other than a worksheet: a chart sheet, a dialog or a macro sheet. */
  const notCells = new Set<string>();
  let stringsPath = 'xl/sharedStrings.xml';
  let stylesPath = 'xl/styles.xml';
  const rels = zip.get('xl/_rels/workbook.xml.rels');
  if (rels) {
    const wanted = new Set(listed.map((s) => s.rel));
    for (const tag of tags(rels)) {
      if (tag.name !== 'Relationship' || tag.closing) continue;
      const target = attribute(tag, 'Target');
      const type = attribute(tag, 'Type') ?? '';
      const id = attribute(tag, 'Id') ?? '';
      if (!target) continue;
      if (wanted.has(id)) {
        if (!paths.has(id)) paths.set(id, resolveTarget(target));
        if (type && !type.endsWith('/worksheet')) notCells.add(id);
      } else if (type.endsWith('/sharedStrings')) stringsPath = resolveTarget(target);
      else if (type.endsWith('/styles')) stylesPath = resolveTarget(target);
    }
  }
  // Without links, sheets are where Excel puts them.
  const all = listed.map((s, i) => ({ name: s.name, path: paths.get(s.rel) ?? `xl/worksheets/sheet${i + 1}.xml` }));
  const shown = all.filter((_, i) => !listed[i]!.hidden && !notCells.has(listed[i]!.rel));
  return { zip, sheets: (shown.length ? shown : all).slice(0, maxSheets), all, date1904, stringsPath, stylesPath };
}

/** The first sheet of a workbook people see (not hidden, not a chart). Rows past maxRows are counted, not kept; columns past maxColumns only widen `width`. */
export function readFirstSheet(file: Buffer, maxRows: number, maxColumns: number, maxUnpacked = MAX_XLSX_UNPACKED): Sheet {
  const book = openWorkbook(file, 1, maxUnpacked);
  const first = book.sheets[0]!;
  const sheet = book.zip.get(first.path);
  if (!sheet) throw damaged();
  const strings = sharedStrings(book.zip.get(book.stringsPath));
  const formats = cellFormats(book.zip.get(book.stylesPath));
  const calculate = calculatorOf(book, strings, new Map([[first.path, sheet]]));
  // Formulas name sheets by their place among all of them, hidden ones too.
  return { name: first.name, ...sheetRows(sheet, strings, formats, book.date1904, maxRows, maxColumns, calculate(book.all.indexOf(first))) };
}

/**
 * The first sheets of a workbook people see, up to maxSheets, each read like
 * the first one in readFirstSheet. All of them share one budget of unpacked bytes.
 * A sheet the workbook lists but does not hold is left out.
 */
export function readSheets(file: Buffer, options: { maxSheets: number; maxRows: number; maxColumns: number; maxUnpacked?: number }): Sheet[] {
  const book = openWorkbook(file, Math.max(1, options.maxSheets), options.maxUnpacked ?? MAX_XLSX_UNPACKED);
  const strings = sharedStrings(book.zip.get(book.stringsPath));
  const formats = cellFormats(book.zip.get(book.stylesPath));
  // Every sheet asked for is unpacked before any formula is worked out: what formulas read besides comes after, from what the budget has left.
  const held = new Map<string, Buffer>();
  for (const s of book.sheets) {
    const xml = book.zip.get(s.path);
    if (xml) held.set(s.path, xml);
  }
  const calculate = calculatorOf(book, strings, held);
  const out: Sheet[] = [];
  for (const s of book.sheets) {
    const xml = held.get(s.path);
    if (xml) out.push({ name: s.name, ...sheetRows(xml, strings, formats, book.date1904, options.maxRows, options.maxColumns, calculate(book.all.indexOf(s))) });
  }
  return out;
}

// ---------------------------------------------------------------- the cells of a sheet

/** A cell as the sheet's XML has it. */
interface RawCell {
  /** Where it is, from 0. */
  row: number;
  col: number;
  /** Its t attribute: n (a number, also when it has none), s, inlineStr, str, b, e or d. */
  type: string;
  style: number;
  /** The text of its <v>; undefined when it has none. */
  value: string | undefined;
  inline: string[];
  /** Its <f>, when it has a formula: also the empty tag of a cell that shares another cell's formula. */
  formula: Tag | undefined;
}

/** The row of a cell reference (B12 is 11), or -1 when it names none. */
function rowIndex(ref: string): number {
  let i = 0;
  while (i < ref.length && ref.charCodeAt(i) >= 65 && ref.charCodeAt(i) <= 90) i += 1;
  if (i === ref.length) return -1;
  const n = Number(ref.slice(i));
  return Number.isInteger(n) && n >= 1 && n <= ROWS ? n - 1 : -1;
}

/** The cells of a sheet in the order of its XML, and where each row starts and ends. Cells with nothing in them (<c/>) are skipped. */
function scanCells(sheet: Buffer, onCell: (cell: RawCell) => void, onRow?: (starts: boolean) => void): void {
  let cell: RawCell | undefined;
  let row = -1;
  let previousCol = -1;
  let phonetic = 0;
  for (const tag of tags(sheet)) {
    switch (tag.name) {
      case 'row':
        if (tag.closing) onRow?.(false);
        else {
          const r = Number(attribute(tag, 'r'));
          row = Number.isInteger(r) && r >= 1 && r <= ROWS ? r - 1 : row + 1;
          previousCol = -1;
          onRow?.(true);
          if (tag.empty) onRow?.(false);
        }
        break;
      case 'c': {
        if (tag.closing) {
          if (cell) onCell(cell);
          cell = undefined;
          break;
        }
        const ref = attribute(tag, 'r');
        const col = ref ? columnIndex(ref) : previousCol + 1;
        previousCol = col;
        if (col < 0 || tag.empty) {
          cell = undefined;
          break;
        }
        const named = ref ? rowIndex(ref) : -1;
        cell = {
          row: named >= 0 ? named : Math.max(row, 0),
          col,
          type: attribute(tag, 't') ?? 'n',
          style: Number(attribute(tag, 's') ?? 0),
          value: undefined,
          inline: [],
          formula: undefined,
        };
        break;
      }
      case 'v':
        if (cell && !tag.closing && !tag.empty) cell.value = textAfter(sheet, tag);
        break;
      case 'f':
        if (cell && !tag.closing) cell.formula = tag;
        break;
      case 'rPh':
        if (!tag.empty) phonetic += tag.closing ? -1 : 1;
        break;
      case 't':
        if (cell && !tag.closing && !tag.empty && phonetic === 0) cell.inline.push(textAfter(sheet, tag));
        break;
    }
  }
}

/**
 * Whether a cell has a formula and no result for it. A formula that gives a
 * number always has the number stored; one that gives empty text is a text
 * cell (t="str") with an empty value, which is its result.
 */
function lacksResult(cell: RawCell): boolean {
  if (!cell.formula) return false;
  if (cell.value === undefined) return cell.type === 'n' || cell.type === 'str';
  return cell.type === 'n' && cell.value.trim() === '';
}

/** The rows of one sheet's XML. calculate works out the formula of a cell that has no result, when it can. */
function sheetRows(
  sheet: Buffer,
  strings: string[],
  formats: CellFormat[],
  date1904: boolean,
  maxRows: number,
  maxColumns: number,
  calculate: (row: number, col: number) => Filled | undefined,
): Omit<Sheet, 'name'> {
  const rows: string[][] = [];
  let total = 0;
  let width = 0;
  let calculated = 0;
  let uncalculated = 0;
  let cells: string[] | undefined;
  scanCells(
    sheet,
    (cell) => {
      if (!cells) return;
      let value = cellValue(cell, strings, formats, date1904);
      if (lacksResult(cell)) {
        const result = calculate(cell.row, cell.col);
        if (result === undefined) uncalculated += 1;
        else {
          calculated += 1;
          value = resultText(result, formats[cell.style], date1904);
        }
      }
      if (value === '') return;
      width = Math.max(width, cell.col + 1);
      if (cell.col < maxColumns) {
        while (cells.length < cell.col) cells.push('');
        cells[cell.col] = value;
      }
    },
    (starts) => {
      if (starts) cells = [];
      else {
        if (cells && cells.some((c) => c.trim() !== '')) {
          total += 1;
          if (rows.length < maxRows) rows.push(cells);
        }
        cells = undefined;
      }
    },
  );
  return { rows, total, width, calculated, uncalculated };
}

/** The result of a formula as the text of its cell: like a value of the file, an error is an empty value. */
function resultText(v: Filled, kind: CellFormat, date1904: boolean): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (v instanceof FormulaError) return '';
  if (kind) {
    const date = excelDate(v, kind, date1904);
    if (date !== undefined) return date;
  }
  return plainNumber(String(v === 0 ? 0 : v));
}

// ---------------------------------------------------------------- formulas without results

/** Thrown to stop reading a sheet that holds more cells than there is room for. */
const TOO_MANY_CELLS = new Error('too many cells');

/**
 * The cells of a sheet as formulas read them: what each one holds, and for
 * the ones whose formula has no result, the formula. undefined when the
 * sheet holds more cells than there is room for.
 */
function calculationCells(xml: Buffer, strings: string[], sheet: number, room: number): SheetCells | undefined {
  const out = new SheetCells();
  /** Formulas that several cells share, by their number: the text, and the cell it was written for. */
  const shared = new Map<string, { text: string; row: number; col: number }>();
  const pending = (cell: RawCell, f: Tag, kind: string | undefined, si: string | undefined): Pending => {
    if (kind === 'shared') {
      // The cells that share a formula read it as if it were written in them: its references move with them.
      const first = si === undefined ? undefined : shared.get(si);
      return first ? new Pending(sheet, first.text, cell.row - first.row, cell.col - first.col) : Pending.unreadable(sheet);
    }
    // An array formula, or a data table: not calculated.
    if ((kind !== undefined && kind !== 'normal') || f.empty) return Pending.unreadable(sheet);
    return new Pending(sheet, textAfter(xml, f));
  };
  try {
    scanCells(xml, (cell) => {
      if (cell.col >= COLUMNS) return;
      const f = cell.formula;
      const kind = f ? attribute(f, 't') : undefined;
      const si = f && kind === 'shared' ? attribute(f, 'si') : undefined;
      if (f && si !== undefined && !f.empty && !shared.has(si)) {
        const text = textAfter(xml, f);
        if (text) shared.set(si, { text, row: cell.row, col: cell.col });
      }
      const held = f && lacksResult(cell) ? pending(cell, f, kind, si) : heldValue(cell, strings, sheet);
      if (held === undefined) return;
      if (out.cells.size >= room) throw TOO_MANY_CELLS;
      out.set(cell.row, cell.col, held);
    });
  } catch (err) {
    if (err === TOO_MANY_CELLS) return undefined;
    throw err;
  }
  return out;
}

/** What a cell of the file holds, for a formula that reads it; undefined for an empty cell. */
function heldValue(cell: RawCell, strings: string[], sheet: number): Cell | undefined {
  const raw = cell.value;
  switch (cell.type) {
    case 's':
      return raw === undefined ? undefined : (strings[Number(raw)] ?? '');
    case 'inlineStr':
      return cell.inline.join('');
    case 'str':
      return raw ?? '';
    case 'b':
      return raw === '1' ? true : raw === '0' ? false : undefined;
    case 'e':
      // An error the calculator does not know (of a newer function) is not read as another one.
      return (raw === undefined ? undefined : errorOf(raw)) ?? Pending.unreadable(sheet);
    case 'd':
      // A date written as text: read as a date by some applications only.
      return Pending.unreadable(sheet);
    default: {
      if (raw === undefined || raw.trim() === '') return undefined;
      const n = Number(raw);
      return Number.isFinite(n) ? n : Pending.unreadable(sheet);
    }
  }
}

/** A workbook as the calculator reads it: each sheet's cells are read the first time a formula asks for them. */
class WorkbookGrid implements Grid {
  readonly #book: Workbook;
  readonly #strings: string[];
  readonly #held: Map<string, Buffer>;
  readonly #names = new Map<string, number>();
  readonly #sheets = new Map<number, SheetCells | undefined>();
  #room = MAX_CALCULATION_CELLS;

  /** @param held The sheets already unpacked, by their path. */
  constructor(book: Workbook, strings: string[], held: Map<string, Buffer>) {
    this.#book = book;
    this.#strings = strings;
    this.#held = held;
    book.all.forEach((s, i) => {
      const key = s.name.toLowerCase();
      if (!this.#names.has(key)) this.#names.set(key, i);
    });
  }

  sheet(name: string): number {
    return this.#names.get(name.toLowerCase()) ?? -1;
  }

  cells(sheet: number): SheetCells | undefined {
    if (this.#sheets.has(sheet)) return this.#sheets.get(sheet);
    const entry = this.#book.all[sheet];
    let cells: SheetCells | undefined;
    if (entry) {
      try {
        const xml = this.#held.get(entry.path) ?? this.#book.zip.get(entry.path);
        if (xml) cells = calculationCells(xml, this.#strings, sheet, this.#room);
      } catch (err) {
        // A sheet that is damaged, or does not fit in what the budget has left, is one formulas cannot read: nothing more.
        if (!(err instanceof UserError)) throw err;
      }
    }
    if (cells) this.#room -= cells.cells.size;
    this.#sheets.set(sheet, cells);
    return cells;
  }
}

/**
 * What works out the formulas of a workbook that have no result, for each of
 * its sheets by its place in the workbook. Nothing is read or kept until the
 * first such formula is found: a workbook saved with its results costs none.
 */
function calculatorOf(book: Workbook, strings: string[], held: Map<string, Buffer>) {
  let calculator: Calculator | undefined;
  return (sheet: number) => (row: number, col: number) => (calculator ??= new Calculator(new WorkbookGrid(book, strings, held))).result(sheet, row, col);
}

function cellValue(cell: RawCell, strings: string[], formats: CellFormat[], date1904: boolean): string {
  const raw = cell.value;
  switch (cell.type) {
    case 's':
      return strings[Number(raw)] ?? '';
    case 'inlineStr':
      return cell.inline.join('');
    case 'b':
      return raw === '1' ? 'TRUE' : raw === '0' ? 'FALSE' : '';
    case 'e':
      // #N/A, #DIV/0!: an error in the sheet is an empty value.
      return '';
    case 'str':
      return raw ?? '';
    case 'd':
      // ISO 8601 date cells (rare): kept as they are written.
      return raw ?? '';
    default: {
      if (raw === undefined || raw.trim() === '') return '';
      const kind = formats[cell.style];
      if (kind) {
        const date = excelDate(Number(raw), kind, date1904);
        if (date !== undefined) return date;
      }
      return plainNumber(raw.trim());
    }
  }
}
