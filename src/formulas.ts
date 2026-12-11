/**
 * Spreadsheet formulas, calculated. A workbook written by a program may hold
 * formulas without the results a spreadsheet application stores when it
 * saves; this works them out from the cells of the workbook, for the reader
 * of workbooks (src/xlsx.ts).
 *
 * It calculates what it is sure of and nothing else: the operators,
 * references to cells and ranges of any sheet of the workbook, and the
 * functions in FUNCTIONS, each as spreadsheet applications do it (an empty
 * cell counts as zero, text that reads as a number as that number, an error
 * is a value that passes through). Anything else leaves the cell not
 * calculated, and every cell that reads it: a function that is not here, a
 * name, an array, a reference to another workbook, and the cases where
 * applications differ or their rule is not plain (numbers that differ only
 * past their 15th digit, text put in order, a date written as text). A cell
 * left empty and counted is better than a number that may be wrong.
 *
 * Formulas come from files nobody checked. A formula is read up to a length,
 * a depth and a number of parts; cells that read each other in a circle are
 * not calculated; cells are worked out in the order they need each other,
 * without one cell's work nesting inside another's; and all the work for one
 * workbook is counted against a budget of steps.
 */

/** The columns and rows of a sheet. */
export const COLUMNS = 16_384;
export const ROWS = 1_048_576;

/** Characters of a formula read at most: what a spreadsheet application takes. */
const MAX_FORMULA_CHARS = 8192;
/** How deep a formula nests (parentheses, functions inside functions) and how many parts it has at most. */
const MAX_NESTING = 64;
const MAX_PARTS = 1024;
/** Characters of a text at most, as in a cell. */
const MAX_TEXT = 32_767;
/** Characters of a text looked for with SUMIF, VLOOKUP and the like at most. */
const MAX_PATTERN = 255;
/** Steps (parts of formulas worked out, cells read, characters compared) the formulas of one workbook may cost. */
export const MAX_STEPS = 20_000_000;

const ERROR_CODES = ['#NULL!', '#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#NUM!', '#N/A'] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

/** An error as the value of a cell (#DIV/0!, #N/A). */
export class FormulaError {
  constructor(readonly code: ErrorCode) {}
}

const DIV0 = new FormulaError('#DIV/0!');
const VALUE = new FormulaError('#VALUE!');
const REF = new FormulaError('#REF!');
const NUM = new FormulaError('#NUM!');
const NA = new FormulaError('#N/A');

/** The error a cell of a file holds, by its text; undefined for one that is not among the seven of formulas. */
export function errorOf(text: string): FormulaError | undefined {
  const code = ERROR_CODES.find((c) => c === text.trim().toUpperCase());
  return code ? new FormulaError(code) : undefined;
}

/** What a cell holds: a number (a date is a number), text, true or false, an error, or nothing (null). */
export type Scalar = number | string | boolean | FormulaError | null;
export type Filled = Exclude<Scalar, null>;

const WAITING = 0;
const WORKING = 1;
const DONE = 2;

/** A cell whose formula has no result in the file: worked out when the reader, or another formula, asks for it. */
export class Pending {
  state: 0 | 1 | 2 = WAITING;
  result: Filled = 0;
  /** Done, and not calculated. */
  failed = false;
  /** The formula read: undefined until it is, null when it cannot be. */
  parsed: Node | null | undefined;

  /**
   * @param formula Its text; undefined for one that is not calculated (an array formula, a data table).
   * @param rowShift For a cell that shares another cell's formula: how far it is from that cell.
   */
  constructor(
    readonly sheet: number,
    public formula: string | undefined,
    readonly rowShift = 0,
    readonly colShift = 0,
  ) {}

  /** A cell whose value cannot be read: nothing that reads it is calculated. */
  static unreadable(sheet: number): Pending {
    const cell = new Pending(sheet, undefined);
    cell.state = DONE;
    cell.failed = true;
    return cell;
  }
}

export type Cell = Filled | Pending;

export const cellKey = (row: number, col: number) => row * COLUMNS + col;

/** The cells of a sheet that hold something, by cellKey. */
export class SheetCells {
  readonly cells = new Map<number, Cell>();
  /** One past the last row and column with a cell. */
  rows = 0;
  columns = 0;

  set(row: number, col: number, cell: Cell) {
    this.cells.set(cellKey(row, col), cell);
    if (row >= this.rows) this.rows = row + 1;
    if (col >= this.columns) this.columns = col + 1;
  }
}

/** The workbook a calculator reads. */
export interface Grid {
  /** The sheet of a name, whatever its case; -1 when there is none. */
  sheet(name: string): number;
  /** The cells of a sheet, read when first asked for; undefined when they cannot be read, or are too many. */
  cells(sheet: number): SheetCells | undefined;
}

/** Thrown where a formula cannot be calculated for sure: the cell is left as it was. One for all, so throwing it costs nothing. */
const NOT_CALCULATED = new Error('not calculated');
/** Thrown where a formula reads cells not worked out yet (Calculator keeps which): they go first, and it is tried again. */
const NEED = new Error('other cells first');

// ---------------------------------------------------------------- reading a formula

type Operator = '+' | '-' | '*' | '/' | '^' | '&' | '=' | '<>' | '<' | '>' | '<=' | '>=';

type Node =
  | { t: 'value'; v: Filled }
  /** fixed: which of r1, c1, r2 and c2 (bits 1, 2, 4, 8) keep their place when a shared formula moves ($A$1). */
  | { t: 'ref'; sheet: string | undefined; r1: number; c1: number; r2: number; c2: number; fixed: number }
  | { t: 'negative' | 'percent' | 'group'; a: Node }
  | { t: 'binary'; op: Operator; a: Node; b: Node }
  | { t: 'call'; name: string; args: (Node | undefined)[] }
  /** A name, or anything else that is not calculated: it stops the cell only if the formula gets to it. */
  | { t: 'other' };

/** The longer ones first: "<=" is not "<" and then "=". */
const COMPARISONS = ['<=', '>=', '<>', '<', '>', '='] as const;

const SHEET = /(?:'((?:[^']|'')+)'|([\p{L}\p{N}_.]+))!/uy;
const NOT_MORE = String.raw`(?![\p{L}\p{N}_.(!:$])`;
const CELLS = new RegExp(String.raw`(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})(?::(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7}))?${NOT_MORE}`, 'uy');
const WHOLE_COLUMNS = new RegExp(String.raw`(\$?)([A-Za-z]{1,3}):(\$?)([A-Za-z]{1,3})${NOT_MORE}`, 'uy');
const WHOLE_ROWS = new RegExp(String.raw`(\$?)(\d{1,7}):(\$?)(\d{1,7})${NOT_MORE}`, 'uy');
const NUMBER = /(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/y;
const NAME = /[\p{L}_\\][\p{L}\p{N}_.\\?]*/uy;

function columnOf(letters: string): number {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  if (n > COLUMNS) throw NOT_CALCULATED;
  return n - 1;
}

function rowOf(digits: string): number {
  const n = Number(digits);
  if (n < 1 || n > ROWS) throw NOT_CALCULATED;
  return n - 1;
}

/** A formula as a tree, read in one pass from left to right. */
class Parser {
  readonly #s: string;
  #i = 0;
  #depth = 0;
  #parts = 0;

  constructor(text: string) {
    this.#s = text;
  }

  parse(): Node {
    if (this.#s[0] === '=') this.#i = 1;
    const node = this.#expression();
    this.#space();
    if (this.#i < this.#s.length) throw NOT_CALCULATED;
    return node;
  }

  #space() {
    const s = this.#s;
    while (s[this.#i] === ' ' || s[this.#i] === '\n' || s[this.#i] === '\r' || s[this.#i] === '\t') this.#i += 1;
  }

  #take(text: string): boolean {
    this.#space();
    if (!this.#s.startsWith(text, this.#i)) return false;
    this.#i += text.length;
    return true;
  }

  #binary(op: Operator, a: Node, b: Node): Node {
    if (++this.#parts > MAX_PARTS) throw NOT_CALCULATED;
    return { t: 'binary', op, a, b };
  }

  /** Comparisons bind least; then &, + and -, * and /, ^, a sign, and % after a value. */
  #expression(): Node {
    if (++this.#depth > MAX_NESTING) throw NOT_CALCULATED;
    let a = this.#joined();
    for (;;) {
      const op = COMPARISONS.find((o) => this.#take(o));
      if (!op) break;
      a = this.#binary(op, a, this.#joined());
    }
    this.#depth -= 1;
    return a;
  }

  #joined(): Node {
    let a = this.#sum();
    while (this.#take('&')) a = this.#binary('&', a, this.#sum());
    return a;
  }

  #sum(): Node {
    let a = this.#product();
    for (;;) {
      if (this.#take('+')) a = this.#binary('+', a, this.#product());
      else if (this.#take('-')) a = this.#binary('-', a, this.#product());
      else return a;
    }
  }

  #product(): Node {
    let a = this.#power();
    for (;;) {
      if (this.#take('*')) a = this.#binary('*', a, this.#power());
      else if (this.#take('/')) a = this.#binary('/', a, this.#power());
      else return a;
    }
  }

  /** A sign binds before ^: -2^2 is 4, as spreadsheets have it. */
  #power(): Node {
    let a = this.#signed();
    while (this.#take('^')) a = this.#binary('^', a, this.#signed());
    return a;
  }

  #signed(): Node {
    // A plus sign changes nothing, text included.
    let minus = 0;
    for (;;) {
      if (this.#take('-')) minus += 1;
      else if (!this.#take('+')) break;
    }
    let node = this.#operand();
    while (this.#take('%')) node = { t: 'percent', a: node };
    // However many signs, two at most are kept: two make a number of a text and change nothing else.
    for (let n = minus === 0 ? 0 : 2 - (minus % 2); n > 0; n--) node = { t: 'negative', a: node };
    return node;
  }

  #operand(): Node {
    if (++this.#parts > MAX_PARTS) throw NOT_CALCULATED;
    this.#space();
    const s = this.#s;
    const ch = s[this.#i];
    if (ch === undefined) throw NOT_CALCULATED;
    if (ch === '(') {
      this.#i += 1;
      const a = this.#expression();
      if (!this.#take(')')) throw NOT_CALCULATED;
      return { t: 'group', a };
    }
    if (ch === '"') return { t: 'value', v: this.#text() };
    if (ch === '#') {
      const code = ERROR_CODES.find((c) => s.startsWith(c, this.#i));
      if (!code) throw NOT_CALCULATED;
      this.#i += code.length;
      return { t: 'value', v: new FormulaError(code) };
    }
    // A reference before a number (1:3 is three rows) and before a name (A1 is a cell).
    const ref = this.#reference();
    if (ref) return ref;
    NUMBER.lastIndex = this.#i;
    const number = NUMBER.exec(s);
    if (number) {
      this.#i += number[0].length;
      const v = Number(number[0]);
      // A number written with more than 15 digits is cut to them by some applications; one too large or too small is none for them.
      const digits = number[0].replace(/[eE].*$/, '').replace(/\D/g, '').replace(/^0+/, '');
      if (digits.length > 15 || v > LARGEST || (v !== 0 && v < SMALLEST)) throw NOT_CALCULATED;
      return { t: 'value', v };
    }
    NAME.lastIndex = this.#i;
    const name = NAME.exec(s)?.[0];
    if (!name) throw NOT_CALCULATED;
    this.#i += name.length;
    const upper = name.toUpperCase();
    if (s[this.#i] === '(') {
      this.#i += 1;
      return { t: 'call', name: upper, args: this.#arguments() };
    }
    if (upper === 'TRUE') return { t: 'value', v: true };
    if (upper === 'FALSE') return { t: 'value', v: false };
    return { t: 'other' };
  }

  #text(): string {
    const s = this.#s;
    let out = '';
    let from = this.#i + 1;
    for (;;) {
      const quote = s.indexOf('"', from);
      if (quote < 0) throw NOT_CALCULATED;
      out += s.slice(from, quote);
      if (s[quote + 1] !== '"') {
        this.#i = quote + 1;
        return out;
      }
      // Two quotes inside a text are one.
      out += '"';
      from = quote + 2;
    }
  }

  /** The arguments of a function, after its "(". One left out (IF(A1,,2)) is undefined. */
  #arguments(): (Node | undefined)[] {
    const args: (Node | undefined)[] = [];
    if (this.#take(')')) return args;
    for (;;) {
      this.#space();
      const ch = this.#s[this.#i];
      args.push(ch === ',' || ch === ')' ? undefined : this.#expression());
      if (this.#take(')')) return args;
      if (!this.#take(',') || args.length >= 255) throw NOT_CALCULATED;
    }
  }

  /** A1, $A$1, A1:B2, A:C, 1:3, each with a sheet before it or not (Sheet1!A1, 'My sheet'!A1). */
  #reference(): Node | undefined {
    const s = this.#s;
    let i = this.#i;
    let sheet: string | undefined;
    SHEET.lastIndex = i;
    const named = SHEET.exec(s);
    if (named) {
      sheet = named[1] !== undefined ? named[1].replace(/''/g, "'") : named[2]!;
      i += named[0].length;
    }
    const bit = (mark: string | undefined, value: number) => (mark ? value : 0);
    CELLS.lastIndex = i;
    let m = CELLS.exec(s);
    if (m) {
      const one = m[6] === undefined;
      this.#i = i + m[0].length;
      return {
        t: 'ref',
        sheet,
        r1: rowOf(m[4]!),
        c1: columnOf(m[2]!),
        r2: rowOf(one ? m[4]! : m[8]!),
        c2: columnOf(one ? m[2]! : m[6]!),
        fixed: bit(m[3], 1) | bit(m[1], 2) | bit(one ? m[3] : m[7], 4) | bit(one ? m[1] : m[5], 8),
      };
    }
    WHOLE_COLUMNS.lastIndex = i;
    m = WHOLE_COLUMNS.exec(s);
    if (m) {
      this.#i = i + m[0].length;
      return { t: 'ref', sheet, r1: 0, c1: columnOf(m[2]!), r2: ROWS - 1, c2: columnOf(m[4]!), fixed: 1 | 4 | bit(m[1], 2) | bit(m[3], 8) };
    }
    WHOLE_ROWS.lastIndex = i;
    m = WHOLE_ROWS.exec(s);
    if (m) {
      this.#i = i + m[0].length;
      return { t: 'ref', sheet, r1: rowOf(m[2]!), c1: 0, r2: rowOf(m[4]!), c2: COLUMNS - 1, fixed: 2 | 8 | bit(m[1], 1) | bit(m[3], 4) };
    }
    // A sheet with something else after it: a name of that sheet, or a reference that was deleted.
    if (sheet !== undefined) throw NOT_CALCULATED;
    return undefined;
  }
}

/** A formula as a tree, or null when it is not one this calculates. */
function parse(text: string): Node | null {
  if (text.length > MAX_FORMULA_CHARS) return null;
  try {
    return new Parser(text).parse();
  } catch (err) {
    if (err === NOT_CALCULATED) return null;
    throw err;
  }
}

// ---------------------------------------------------------------- values

/** A rectangle of cells of one sheet. */
class Area {
  constructor(
    readonly sheet: number,
    readonly r1: number,
    readonly c1: number,
    readonly r2: number,
    readonly c2: number,
  ) {}

  get rows() {
    return this.r2 - this.r1 + 1;
  }

  get columns() {
    return this.c2 - this.c1 + 1;
  }
}

type Value = Scalar | Area;
type Args = (Node | undefined)[];

/** A cell read before it is worked out. */
const NOT_YET = Symbol('not yet');

const WHOLE_NUMBER = /^\s*[+-]?\d{1,15}\s*$/;
/**
 * Text a spreadsheet application may read as a number in its own way, which
 * depends on the language it runs in: decimals (1.5 is a number in one and a
 * date in another), a date, a time, a percentage, an amount of money.
 */
const MAYBE_NUMBER = /^[\d\s+\-.,/:%$€£¥()eEaApPmM]+$/;

/**
 * The number a text reads as, undefined when it is no number. Only whole
 * numbers read the same everywhere: other text that may be a number is not
 * decided here.
 */
function numberOf(text: string): number | undefined {
  if (text.length <= 64 && WHOLE_NUMBER.test(text)) return Number(text);
  if (/\d/.test(text) && MAYBE_NUMBER.test(text)) throw NOT_CALCULATED;
  return undefined;
}

/**
 * How two numbers compare: -1, 0 or 1. Spreadsheets keep 15 digits, and take
 * numbers that differ only past them for equal in some places and not in
 * others: those are not compared here.
 */
function order(a: number, b: number): number {
  if (a === b) return 0;
  if (Math.abs(a - b) <= Math.max(Math.abs(a), Math.abs(b)) * 1e-14) throw NOT_CALCULATED;
  return a < b ? -1 : 1;
}

/** The largest number a spreadsheet holds, and the smallest above zero. */
const LARGEST = 9.99999999999999e307;
const SMALLEST = 2.2250738585072014e-308;

/** A result as a spreadsheet holds it: past its largest number it is an error. */
function finite(n: number): number | FormulaError {
  const abs = Math.abs(n);
  if (!(abs <= LARGEST)) return NUM;
  // Next to nothing: zero for some applications.
  if (abs !== 0 && abs < SMALLEST) throw NOT_CALCULATED;
  return n;
}

/** A number without what arithmetic in binary adds past its 15th digit: 267.49999999999994 is 267.5. */
const clean = (n: number) => Number(n.toPrecision(15));

/**
 * A number as text, the way a cell with no format shows it. Only whole
 * numbers: the decimal mark of the others is the one of the language the
 * application runs in, which a file does not say.
 */
function numberText(n: number): string {
  if (!Number.isInteger(n) || Math.abs(n) >= 1e15) throw NOT_CALCULATED;
  return String(n === 0 ? 0 : n);
}

function power(x: number, y: number): number | FormulaError {
  if (x === 0 && y === 0) return NUM;
  if (x === 0 && y < 0) return DIV0;
  // A root of a negative number is an error in some applications and a number in others (the cube root of -8).
  if (x < 0 && !Number.isInteger(y)) throw NOT_CALCULATED;
  return finite(x ** y);
}

/** x at a number of decimals (negative: tens, hundreds). half: to the nearest, halves away from zero; up: away from zero; down: toward zero. */
function round(x: number, digits: number, mode: 'half' | 'up' | 'down'): number {
  const d = Math.trunc(digits);
  if (d > 15 || x === 0) return x;
  if (d < -300) return 0;
  const scale = 10 ** Math.abs(d);
  const raw = d >= 0 ? Math.abs(x) * scale : Math.abs(x) / scale;
  // Past 15 digits there is nothing left to round.
  if (raw >= 1e15) return x;
  const tidy = clean(raw);
  const at = (whole: number) => (d >= 0 ? whole / scale : whole * scale);
  let r: number;
  if (mode === 'half') r = at(Math.round(tidy));
  else {
    const below = Math.floor(tidy);
    // 2.9999999999999996 is 3 for some applications and 2 and a bit for others.
    if (below !== Math.floor(raw) || Math.ceil(tidy) !== Math.ceil(raw)) throw NOT_CALCULATED;
    // Up is down plus one unit of the last place, added as numbers are: 0.28 + 0.01, which is not quite 0.29.
    r = mode === 'down' || below === tidy ? at(below) : at(below) + at(1);
  }
  return x < 0 ? -r : r;
}

/** The largest whole number not above x. */
function wholeBelow(x: number): number {
  const r = Math.floor(x);
  if (r !== Math.floor(clean(x))) throw NOT_CALCULATED;
  return r;
}

/**
 * How many arguments each function takes, at least and at most. Its keys are
 * the functions calculated, as a file names them: the ones newer than the
 * file format carry a prefix there (_xlfn.IFS), and written without it they
 * are a name the application that made the format does not know.
 */
const ARITY = new Map<string, readonly [number, number]>(
  Object.entries({
    IF: [2, 3],
    '_XLFN.IFS': [2, 254],
    IFERROR: [2, 2],
    '_XLFN.IFNA': [2, 2],
    AND: [1, 255],
    OR: [1, 255],
    NOT: [1, 1],
    TRUE: [0, 0],
    FALSE: [0, 0],
    ISNUMBER: [1, 1],
    ISTEXT: [1, 1],
    ISNONTEXT: [1, 1],
    ISBLANK: [1, 1],
    ISLOGICAL: [1, 1],
    ISERROR: [1, 1],
    ISERR: [1, 1],
    ISNA: [1, 1],
    N: [1, 1],
    NA: [0, 0],
    SUM: [1, 255],
    AVERAGE: [1, 255],
    MIN: [1, 255],
    MAX: [1, 255],
    PRODUCT: [1, 255],
    COUNT: [1, 255],
    COUNTA: [1, 255],
    COUNTBLANK: [1, 1],
    ABS: [1, 1],
    SIGN: [1, 1],
    SQRT: [1, 1],
    POWER: [2, 2],
    MOD: [2, 2],
    INT: [1, 1],
    TRUNC: [1, 2],
    ROUND: [2, 2],
    ROUNDUP: [2, 2],
    ROUNDDOWN: [2, 2],
    SUMIF: [2, 3],
    COUNTIF: [2, 2],
    AVERAGEIF: [2, 3],
    SUMIFS: [3, 255],
    COUNTIFS: [2, 254],
    AVERAGEIFS: [3, 255],
    VLOOKUP: [3, 4],
    HLOOKUP: [3, 4],
    MATCH: [2, 3],
    INDEX: [2, 3],
    CONCATENATE: [1, 255],
    LEN: [1, 1],
    LEFT: [1, 2],
    RIGHT: [1, 2],
    MID: [3, 3],
    TRIM: [1, 1],
  } satisfies Record<string, readonly [number, number]>),
);

/** The functions this calculates, by the name people know them by, in alphabetical order. */
export const FUNCTIONS: readonly string[] = [...ARITY.keys()].map((name) => name.replace('_XLFN.', '')).sort();

// ---------------------------------------------------------------- working formulas out

/** Formulas a workbook keeps read at once: past these, each cell reads its own. */
const MAX_TREES = 10_000;

/** Works out the formulas of one workbook that have no result. */
export class Calculator {
  readonly #grid: Grid;
  #steps: number;
  /** Cells the formula being worked out read before they were worked out. */
  #needs: Pending[] = [];
  /** Where the formula being worked out is: its sheet, and how far it is from the cell whose formula it shares. */
  #sheet = 0;
  #rowShift = 0;
  #colShift = 0;
  /**
   * Formulas read, by their text: the cells that share one formula hold its one text, and a tree holds no place of
   * its own (a cell's shift moves its references), so the text is read once for all of them.
   */
  readonly #trees = new Map<string, Node | null>();

  constructor(grid: Grid, steps = MAX_STEPS) {
    this.#grid = grid;
    this.#steps = steps;
  }

  /** The result of the formula of a cell, or undefined when it is not calculated. */
  result(sheet: number, row: number, col: number): Filled | undefined {
    const cell = this.#grid.cells(sheet)?.cells.get(cellKey(row, col));
    if (!(cell instanceof Pending)) return undefined;
    if (cell.state !== DONE) this.#workOut(cell);
    return cell.failed ? undefined : cell.result;
  }

  /**
   * Works a cell out, and first the cells it reads that have no result
   * either, and theirs: a list of cells to do instead of one cell's work
   * inside another's, so a column where each cell adds to the one above costs
   * no depth. A cell is tried, and when it reads cells not done yet they go
   * on the list and it is tried again after them.
   */
  #workOut(target: Pending) {
    const todo = [target];
    while (todo.length) {
      const cell = todo[todo.length - 1]!;
      if (cell.state === DONE) {
        todo.pop();
        continue;
      }
      cell.state = WORKING;
      try {
        cell.result = this.#formula(cell);
      } catch (err) {
        if (err === NEED) {
          for (const needed of this.#needs) {
            if (needed.state === WAITING) todo.push(needed);
            else if (needed.state === WORKING) {
              // It waits for this one, which reads it: a circle. Whatever reads it is not calculated.
              needed.failed = true;
              needed.state = DONE;
            }
          }
          continue;
        }
        // RangeError: a formula deeper than the stack, which its limits should not allow.
        if (err !== NOT_CALCULATED && !(err instanceof RangeError)) throw err;
        cell.failed = true;
      }
      cell.state = DONE;
      cell.parsed = null;
      cell.formula = undefined;
      todo.pop();
    }
  }

  #spend(steps = 1) {
    if ((this.#steps -= steps) < 0) throw NOT_CALCULATED;
  }

  /** After reading several cells at once: if some were not worked out yet, they go first. */
  #settle() {
    if (this.#needs.length) throw NEED;
  }

  #formula(cell: Pending): Filled {
    if (cell.parsed === undefined) {
      const text = cell.formula;
      const known = text === undefined ? undefined : this.#trees.get(text);
      if (known !== undefined) {
        this.#spend();
        cell.parsed = known;
      } else {
        this.#spend(1 + ((text?.length ?? 0) >> 4));
        cell.parsed = text === undefined ? null : parse(text);
        if (text !== undefined && this.#trees.size < MAX_TREES) this.#trees.set(text, cell.parsed);
      }
    }
    const tree = cell.parsed;
    if (!tree) throw NOT_CALCULATED;
    this.#needs = [];
    this.#sheet = cell.sheet;
    this.#rowShift = cell.rowShift;
    this.#colShift = cell.colShift;
    // The cells its operators read are noted all at once: one that adds k cells not worked out yet waits for them in
    // one round, instead of starting again after each.
    this.#prefetch(tree);
    this.#settle();
    let v: Scalar;
    if (tree.t === 'binary' && (tree.op === '+' || tree.op === '-')) {
      const a = this.#scalar(tree.a);
      const b = this.#scalar(tree.b);
      v = this.#binary(tree.op, a, b);
      // A sum or a difference that ends a formula and comes out next to nothing (0.1+0.2-0.3) is zero for a
      // spreadsheet in cases it does not spell out.
      if (typeof v === 'number' && v !== 0) {
        const x = this.#number(a);
        const y = this.#number(b);
        if (typeof x === 'number' && typeof y === 'number' && Math.abs(v) <= Math.max(Math.abs(x), Math.abs(y)) * 1e-14) throw NOT_CALCULATED;
      }
    } else v = this.#scalar(tree);
    this.#settle();
    // A formula that ends in an empty cell gives zero.
    return v ?? 0;
  }

  /**
   * Notes the single cells a formula reads whatever their values: the operands of its operators, at any depth, but
   * not what a function takes (IF reads one branch only). Evaluation reads them all the same, in its own order.
   */
  #prefetch(tree: Node) {
    const stack = [tree];
    while (stack.length) {
      const node = stack.pop()!;
      if (node.t === 'binary') stack.push(node.b, node.a);
      else if (node.t === 'group' || node.t === 'negative' || node.t === 'percent') stack.push(node.a);
      else if (node.t === 'ref') {
        const area = this.#area(node);
        if (area instanceof Area && area.rows === 1 && area.columns === 1) this.#peek(area.sheet, area.r1, area.c1);
      }
    }
  }

  // -------------------------------------------------------------- cells

  /** What a cell holds, or NOT_YET for one whose formula is not worked out: it is noted as needed. */
  #peek(sheet: number, row: number, col: number): Scalar | typeof NOT_YET {
    this.#spend();
    const cells = this.#grid.cells(sheet);
    if (!cells) throw NOT_CALCULATED;
    return this.#held(cells.cells.get(cellKey(row, col)));
  }

  #held(cell: Cell | undefined): Scalar | typeof NOT_YET {
    if (cell === undefined) return null;
    if (!(cell instanceof Pending)) return cell;
    if (cell.state === DONE) {
      if (cell.failed) throw NOT_CALCULATED;
      return cell.result;
    }
    this.#needs.push(cell);
    return NOT_YET;
  }

  /** What a cell holds; the formula stops here when it is not worked out yet. */
  #read(sheet: number, row: number, col: number): Scalar {
    const v = this.#peek(sheet, row, col);
    if (v === NOT_YET) throw NEED;
    return v;
  }

  /**
   * The cells of an area that hold something, in the order of the sheet. An
   * area far larger than the sheet (a whole column) costs what the sheet
   * holds, not what the area spans. Cells not worked out yet are noted and
   * skipped: whoever calls settles afterwards.
   */
  #each(area: Area, visit: (v: Filled, row: number, col: number) => void) {
    const cells = this.#grid.cells(area.sheet);
    if (!cells) throw NOT_CALCULATED;
    const r2 = Math.min(area.r2, cells.rows - 1);
    const c2 = Math.min(area.c2, cells.columns - 1);
    if (r2 < area.r1 || c2 < area.c1) return;
    if ((r2 - area.r1 + 1) * (c2 - area.c1 + 1) <= cells.cells.size) {
      for (let r = area.r1; r <= r2; r++) {
        for (let c = area.c1; c <= c2; c++) {
          const v = this.#peek(area.sheet, r, c);
          if (v !== NOT_YET && v !== null) visit(v, r, c);
        }
      }
      return;
    }
    for (const [key, cell] of cells.cells) {
      this.#spend();
      const c = key % COLUMNS;
      const r = (key - c) / COLUMNS;
      if (r < area.r1 || r > r2 || c < area.c1 || c > c2) continue;
      const v = this.#held(cell);
      if (v !== NOT_YET && v !== null) visit(v, r, c);
    }
  }

  // -------------------------------------------------------------- parts of a formula

  #ev(node: Node): Value {
    this.#spend();
    switch (node.t) {
      case 'value':
        return node.v;
      case 'ref':
        return this.#area(node);
      case 'group':
        return this.#ev(node.a);
      case 'negative':
      case 'percent': {
        const n = this.#number(this.#scalar(node.a));
        if (n instanceof FormulaError) return n;
        return node.t === 'negative' ? -n : n / 100;
      }
      case 'binary':
        return this.#binary(node.op, this.#scalar(node.a), this.#scalar(node.b));
      case 'call': {
        const arity = ARITY.get(node.name);
        if (!arity || node.args.length < arity[0] || node.args.length > arity[1]) throw NOT_CALCULATED;
        const value = this.#call(node.name, node.args);
        this.#settle();
        return value;
      }
      default:
        throw NOT_CALCULATED;
    }
  }

  #area(node: Extract<Node, { t: 'ref' }>): Area | FormulaError {
    let sheet = this.#sheet;
    if (node.sheet !== undefined) {
      sheet = this.#grid.sheet(node.sheet);
      if (sheet < 0) throw NOT_CALCULATED;
    }
    const r1 = node.fixed & 1 ? node.r1 : node.r1 + this.#rowShift;
    const c1 = node.fixed & 2 ? node.c1 : node.c1 + this.#colShift;
    const r2 = node.fixed & 4 ? node.r2 : node.r2 + this.#rowShift;
    const c2 = node.fixed & 8 ? node.c2 : node.c2 + this.#colShift;
    if (Math.min(r1, r2) < 0 || Math.max(r1, r2) >= ROWS || Math.min(c1, c2) < 0 || Math.max(c1, c2) >= COLUMNS) return REF;
    return new Area(sheet, Math.min(r1, r2), Math.min(c1, c2), Math.max(r1, r2), Math.max(c1, c2));
  }

  /** One value: of a reference to one cell, what the cell holds. Several cells where one value goes are not decided here. */
  #scalar(node: Node): Scalar {
    const v = this.#ev(node);
    if (!(v instanceof Area)) return v;
    if (v.rows !== 1 || v.columns !== 1) throw NOT_CALCULATED;
    return this.#read(v.sheet, v.r1, v.c1);
  }

  /** An argument as one value; one left out is empty. */
  #at(args: Args, i: number): Scalar {
    const node = args[i];
    return node ? this.#scalar(node) : null;
  }

  /** An argument of a function that takes any number of them: one left out (SUM(1,,2)) counts for some functions and not for others. */
  #given(node: Node | undefined): Node {
    if (!node) throw NOT_CALCULATED;
    return node;
  }

  /** An argument that has to be cells. */
  #cells(args: Args, i: number): Area | FormulaError {
    const node = args[i];
    const v = node ? this.#ev(node) : null;
    if (v instanceof Area || v instanceof FormulaError) return v;
    throw NOT_CALCULATED;
  }

  #numberOf(text: string): number | undefined {
    this.#spend(text.length >> 6);
    return numberOf(text);
  }

  /** A value as a number: nothing is 0, true is 1, text is the number it reads as. */
  #number(v: Scalar): number | FormulaError {
    if (typeof v === 'number') return v;
    if (v === null) return 0;
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (typeof v === 'string') return this.#numberOf(v) ?? VALUE;
    return v;
  }

  #numberAt(args: Args, i: number): number | FormulaError {
    return this.#number(this.#at(args, i));
  }

  /**
   * A value as true or false: a number other than 0 is true. Text is not
   * decided: the words for true and false are those of the language the
   * application runs in, and some functions pass over text.
   */
  #truth(v: Scalar): boolean | FormulaError {
    if (typeof v === 'boolean') return v;
    if (typeof v === 'number') return v !== 0;
    if (v === null) return false;
    if (typeof v === 'string') throw NOT_CALCULATED;
    return v;
  }

  /** A value as text. True and false are not decided: they are written in the language the application runs in. */
  #text(v: Scalar): string | FormulaError {
    if (typeof v === 'string') return v;
    if (v === null) return '';
    if (typeof v === 'number') return numberText(v);
    if (typeof v === 'boolean') throw NOT_CALCULATED;
    return v;
  }

  #textAt(args: Args, i: number): string | FormulaError {
    return this.#text(this.#at(args, i));
  }

  /** Whether two values are the same: text whatever its case, a number never the same as its text, an empty cell the same as 0, "" and FALSE. */
  #same(a: Filled, b: Filled): boolean {
    if (typeof a === 'number' && typeof b === 'number') return order(a, b) === 0;
    if (typeof a === 'string' && typeof b === 'string') {
      this.#spend((a.length + b.length) >> 6);
      return a.toLowerCase() === b.toLowerCase();
    }
    return a === b;
  }

  #binary(op: Operator, a: Scalar, b: Scalar): Scalar {
    if (op === '+' || op === '-' || op === '*' || op === '/' || op === '^') {
      const x = this.#number(a);
      if (x instanceof FormulaError) return x;
      const y = this.#number(b);
      if (y instanceof FormulaError) return y;
      if (op === '+') return finite(x + y);
      if (op === '-') return finite(x - y);
      if (op === '*') return finite(x * y);
      if (op === '/') return y === 0 ? DIV0 : finite(x / y);
      return power(x, y);
    }
    if (op === '&') {
      const x = this.#text(a);
      if (x instanceof FormulaError) return x;
      const y = this.#text(b);
      if (y instanceof FormulaError) return y;
      if (x.length + y.length > MAX_TEXT) return VALUE;
      this.#spend((x.length + y.length) >> 6);
      return x + y;
    }
    if (a instanceof FormulaError) return a;
    if (b instanceof FormulaError) return b;
    // An empty cell compares as the empty value of what it is compared with.
    const empty = (other: Scalar): Filled => (typeof other === 'string' ? '' : typeof other === 'boolean' ? false : 0);
    const x = a ?? empty(b);
    const y = b ?? empty(a);
    if (op === '=') return this.#same(x, y);
    if (op === '<>') return !this.#same(x, y);
    // Numbers come before text, and text before true and false.
    const kind = (v: Filled) => (typeof v === 'number' ? 0 : typeof v === 'string' ? 1 : 2);
    let d: number;
    if (kind(x) !== kind(y)) d = kind(x) - kind(y);
    else if (typeof x === 'number') d = order(x, y as number);
    else if (typeof x === 'string') {
      // Which of two texts comes first depends on the language of the application.
      if (!this.#same(x, y)) throw NOT_CALCULATED;
      d = 0;
    } else d = Number(x) - Number(y);
    return op === '<' ? d < 0 : op === '>' ? d > 0 : op === '<=' ? d <= 0 : d >= 0;
  }

  // -------------------------------------------------------------- functions

  /**
   * The numbers among the arguments of a function such as SUM. Of cells, the
   * numbers they hold (their text and their true and false are left out); of
   * a value written in the formula, the number it reads as. The first error
   * found is returned, unless errors are skipped (COUNT).
   */
  #numbers(args: Args, take: (n: number) => void, skipErrors = false): FormulaError | undefined {
    let error: FormulaError | undefined;
    const fail = (e: FormulaError) => {
      if (!skipErrors) error ??= e;
    };
    for (const arg of args) {
      const v = this.#ev(this.#given(arg));
      if (v instanceof Area) {
        this.#each(v, (x) => {
          if (typeof x === 'number') take(x);
          else if (x instanceof FormulaError) fail(x);
        });
      } else if (typeof v === 'number') take(v);
      else if (typeof v === 'boolean') take(v ? 1 : 0);
      else if (v === null) take(0);
      else if (typeof v === 'string') {
        const n = this.#numberOf(v);
        if (n === undefined) fail(VALUE);
        else take(n);
      } else fail(v);
    }
    return error;
  }

  /** Text with * (any run of characters), ? (any one) and ~ before one of them to mean itself, as a test of a whole text, whatever its case. */
  #wildcard(pattern: string): (text: string) => boolean {
    if (pattern.length > MAX_PATTERN) throw NOT_CALCULATED;
    const ONE = 0;
    const RUN = 1;
    const parts: (string | 0 | 1)[] = [];
    const lower = pattern.toLowerCase();
    let plain = true;
    for (let i = 0; i < lower.length; i++) {
      const ch = lower[i]!;
      if (ch === '~') {
        const next = lower[i + 1];
        if (next !== '*' && next !== '?' && next !== '~') throw NOT_CALCULATED;
        parts.push(next);
        i += 1;
      } else if (ch === '*' || ch === '?') {
        parts.push(ch === '*' ? RUN : ONE);
        plain = false;
      } else parts.push(ch);
    }
    if (plain) {
      const want = parts.join('');
      // Lower case is at most three times as long, or as short.
      return (text) => text.length <= want.length * 3 + 3 && text.toLowerCase() === want;
    }
    return (raw) => {
      this.#spend(raw.length >> 6);
      const text = raw.toLowerCase();
      let t = 0;
      let p = 0;
      let run = -1;
      let mark = 0;
      while (t < text.length) {
        this.#spend();
        const part = parts[p];
        if (part === ONE || (part !== undefined && part === text[t])) {
          t += 1;
          p += 1;
        } else if (part === RUN) {
          run = p++;
          mark = t;
        } else if (run >= 0) {
          p = run + 1;
          t = ++mark;
        } else return false;
      }
      while (parts[p] === RUN) p += 1;
      return p === parts.length;
    };
  }

  /**
   * The test a criterion of SUMIF and the like stands for: a number (that
   * number, also written as text), text (that text, whatever its case, with
   * wildcards), or a comparison written as text (">5", "<>done"). A cell
   * that is empty is tested as null.
   */
  #criterion(c: Scalar): (v: Scalar) => boolean {
    if (c instanceof FormulaError) throw NOT_CALCULATED;
    if (typeof c === 'boolean') return (v) => v === c;
    let op = '=';
    let wanted: number | string = 0;
    if (typeof c === 'number') wanted = c;
    else if (typeof c === 'string') {
      if (c.length > MAX_PATTERN) throw NOT_CALCULATED;
      const m = /^(<=|>=|<>|<|>|=)?([\s\S]*)$/.exec(c)!;
      const bare = m[1] === undefined;
      op = m[1] ?? '=';
      const rest = m[2]!;
      if (rest === '') {
        // Nothing to compare with: empty cells, and for "" alone also cells of empty text. Where the two would tell apart, it is not decided.
        const emptyText = (v: Scalar) => {
          if (v === '' && !bare) throw NOT_CALCULATED;
          return v === '';
        };
        if (op === '=') return (v) => v === null || emptyText(v);
        if (op === '<>') return (v) => v !== null && !emptyText(v);
        throw NOT_CALCULATED;
      }
      const n = this.#numberOf(rest);
      // TRUE and FALSE as text stand for the values in some applications.
      if (n === undefined && /^(true|false)$/i.test(rest)) throw NOT_CALCULATED;
      wanted = n ?? rest;
    }
    // A reference to an empty cell is the number 0.
    if (typeof wanted === 'number') {
      const want = wanted;
      const equal = (v: Scalar) => {
        if (typeof v === 'number') return order(v, want) === 0;
        if (typeof v !== 'string') return false;
        const n = this.#numberOf(v);
        return n !== undefined && order(n, want) === 0;
      };
      if (op === '=') return equal;
      // Text that reads as a number is that number for "equal to"; for "other than" and for an order, not in every application.
      const noNumberAsText = (v: Scalar) => {
        if (typeof v === 'string' && this.#numberOf(v) !== undefined) throw NOT_CALCULATED;
      };
      if (op === '<>') {
        return (v) => {
          noNumberAsText(v);
          return !equal(v);
        };
      }
      return (v) => {
        noNumberAsText(v);
        if (typeof v !== 'number') return false;
        const d = order(v, want);
        return op === '<' ? d < 0 : op === '>' ? d > 0 : op === '<=' ? d <= 0 : d >= 0;
      };
    }
    if (op !== '=' && op !== '<>') throw NOT_CALCULATED;
    const matches = this.#wildcard(wanted);
    return op === '=' ? (v) => typeof v === 'string' && matches(v) : (v) => !(typeof v === 'string' && matches(v));
  }

  /**
   * SUMIFS, COUNTIFS and AVERAGEIFS, and with one criterion SUMIF, COUNTIF and
   * AVERAGEIF: the cells of `values` (for a count, none) at the places where
   * every criterion holds in its own range. Ranges are as large as the first.
   */
  #ifs(kind: 'sum' | 'count' | 'average', values: Area | undefined, tests: { area: Area; test: (v: Scalar) => boolean }[]): Scalar {
    const first = tests[0]!.area;
    for (const { area } of tests) if (area.rows !== first.rows || area.columns !== first.columns) return VALUE;
    if (values && (values.rows !== first.rows || values.columns !== first.columns)) return VALUE;
    let sum = 0;
    let count = 0;
    let error: FormulaError | undefined;
    /** Whether the criteria (but one, already tested) hold at a place; false too while a cell there is not worked out. */
    const hold = (dr: number, dc: number, but: number) =>
      tests.every(({ area, test }, i) => {
        if (i === but) return true;
        const v = this.#peek(area.sheet, area.r1 + dr, area.c1 + dc);
        return v !== NOT_YET && test(v);
      });
    const add = (v: Scalar | typeof NOT_YET) => {
      if (typeof v === 'number') {
        sum += v;
        count += 1;
      } else if (v instanceof FormulaError) error ??= v;
    };
    // A criterion an empty cell does not meet: only the cells of its range that hold something can.
    const driver = tests.findIndex(({ test }) => !test(null));
    if (driver >= 0) {
      const { area, test } = tests[driver]!;
      this.#each(area, (v, r, c) => {
        const dr = r - area.r1;
        const dc = c - area.c1;
        if (!test(v) || !hold(dr, dc, driver)) return;
        if (values) add(this.#peek(values.sheet, values.r1 + dr, values.c1 + dc));
        else count += 1;
      });
    } else if (values) {
      // Empty cells meet every criterion: the cells to add that hold something are tried one by one.
      this.#each(values, (v, r, c) => {
        if ((typeof v === 'number' || v instanceof FormulaError) && hold(r - values.r1, c - values.c1, -1)) add(v);
      });
    } else {
      // A count where empty cells count: every place, less those where a cell that holds something fails its criterion.
      const failed = new Set<number>();
      for (const { area, test } of tests) {
        this.#each(area, (v, r, c) => {
          if (!test(v)) failed.add(cellKey(r - area.r1, c - area.c1));
        });
      }
      count = first.rows * first.columns - failed.size;
    }
    if (kind === 'count') return count;
    if (error) return error;
    if (kind === 'sum') return finite(sum);
    return count ? finite(sum / count) : DIV0;
  }

  /** Criteria in pairs (range, criterion) from an argument on. */
  #tests(args: Args, from: number): { area: Area; test: (v: Scalar) => boolean }[] | FormulaError {
    if ((args.length - from) % 2) throw NOT_CALCULATED;
    const tests: { area: Area; test: (v: Scalar) => boolean }[] = [];
    for (let i = from; i < args.length; i += 2) {
      const area = this.#cells(args, i);
      if (area instanceof FormulaError) return area;
      tests.push({ area, test: this.#criterion(this.#at(args, i + 1)) });
    }
    return tests;
  }

  /** The test of a value looked up: the same number, the same true or false, or the same text whatever its case, with wildcards. */
  #lookedUp(want: Filled): (v: Filled) => boolean {
    if (want instanceof FormulaError) throw NOT_CALCULATED;
    if (typeof want === 'number') return (v) => typeof v === 'number' && order(v, want) === 0;
    if (typeof want === 'boolean') return (v) => v === want;
    const matches = this.#wildcard(want);
    return (v) => typeof v === 'string' && matches(v);
  }

  /** Where in a row or a column of cells the first one that passes a test is, from 0; -1 when none does. */
  #find(area: Area, test: (v: Filled) => boolean): number {
    const cells = this.#grid.cells(area.sheet);
    if (!cells) throw NOT_CALCULATED;
    const down = area.columns === 1;
    const last = down ? Math.min(area.r2, cells.rows - 1) - area.r1 : Math.min(area.c2, cells.columns - 1) - area.c1;
    for (let i = 0; i <= last; i++) {
      const v = down ? this.#peek(area.sheet, area.r1 + i, area.c1) : this.#peek(area.sheet, area.r1, area.c1 + i);
      // Cells after the first match are not read, as a spreadsheet does not: they may well read the cell that looks
      // them up. So a cell not worked out yet is worked out before the ones after it are read.
      if (v === NOT_YET) throw NEED;
      if (v !== null && test(v)) return i;
    }
    return -1;
  }

  #call(name: string, a: Args): Value {
    switch (name) {
      // ---- conditions
      case 'IF': {
        const test = this.#truth(this.#at(a, 0));
        if (test instanceof FormulaError) return test;
        if (test) return a[1] ? this.#ev(a[1]) : 0;
        if (a.length < 3) return false;
        return a[2] ? this.#ev(a[2]) : 0;
      }
      case '_XLFN.IFS': {
        if (a.length % 2) throw NOT_CALCULATED;
        for (let i = 0; i < a.length; i += 2) {
          const test = this.#truth(this.#at(a, i));
          if (test instanceof FormulaError) return test;
          if (test) return a[i + 1] ? this.#ev(a[i + 1]!) : 0;
        }
        return NA;
      }
      case 'IFERROR':
      case '_XLFN.IFNA': {
        const v = this.#at(a, 0);
        if (!(v instanceof FormulaError) || (name !== 'IFERROR' && v.code !== '#N/A')) return v;
        return a[1] ? this.#ev(a[1]) : 0;
      }
      case 'AND':
      case 'OR': {
        let all = true;
        let any = false;
        let seen = false;
        let error: FormulaError | undefined;
        const note = (t: boolean) => {
          seen = true;
          all &&= t;
          any ||= t;
        };
        for (const arg of a) {
          const v = this.#ev(this.#given(arg));
          if (v instanceof Area) {
            this.#each(v, (x) => {
              if (typeof x === 'boolean') note(x);
              else if (typeof x === 'number') note(x !== 0);
              else if (x instanceof FormulaError) error ??= x;
            });
          } else {
            const t = this.#truth(v);
            if (t instanceof FormulaError) error ??= t;
            else note(t);
          }
        }
        if (error) return error;
        if (!seen) return VALUE;
        return name === 'AND' ? all : any;
      }
      case 'NOT': {
        const t = this.#truth(this.#at(a, 0));
        return t instanceof FormulaError ? t : !t;
      }
      case 'TRUE':
        return true;
      case 'FALSE':
        return false;

      // ---- what a value is
      case 'ISNUMBER':
        return typeof this.#at(a, 0) === 'number';
      case 'ISTEXT':
        return typeof this.#at(a, 0) === 'string';
      case 'ISNONTEXT':
        return typeof this.#at(a, 0) !== 'string';
      case 'ISBLANK':
        return this.#at(a, 0) === null;
      case 'ISLOGICAL':
        return typeof this.#at(a, 0) === 'boolean';
      case 'ISERROR':
        return this.#at(a, 0) instanceof FormulaError;
      case 'ISERR': {
        const v = this.#at(a, 0);
        return v instanceof FormulaError && v.code !== '#N/A';
      }
      case 'ISNA': {
        const v = this.#at(a, 0);
        return v instanceof FormulaError && v.code === '#N/A';
      }
      case 'N': {
        const v = this.#at(a, 0);
        if (v instanceof FormulaError || typeof v === 'number') return v;
        return v === true ? 1 : 0;
      }
      case 'NA':
        return NA;

      // ---- numbers of many cells
      case 'SUM': {
        let sum = 0;
        return this.#numbers(a, (n) => (sum += n)) ?? finite(sum);
      }
      case 'AVERAGE': {
        let sum = 0;
        let count = 0;
        const error = this.#numbers(a, (n) => {
          sum += n;
          count += 1;
        });
        return error ?? (count ? finite(sum / count) : DIV0);
      }
      case 'MIN':
      case 'MAX': {
        let best: number | undefined;
        const error = this.#numbers(a, (n) => {
          if (best === undefined || (name === 'MIN' ? n < best : n > best)) best = n;
        });
        return error ?? best ?? 0;
      }
      case 'PRODUCT': {
        let product = 1;
        let count = 0;
        const error = this.#numbers(a, (n) => {
          product *= n;
          count += 1;
        });
        return error ?? (count ? finite(product) : 0);
      }
      case 'COUNT': {
        let count = 0;
        this.#numbers(a, () => (count += 1), true);
        return count;
      }
      case 'COUNTA': {
        let count = 0;
        for (const arg of a) {
          const v = this.#ev(this.#given(arg));
          if (v instanceof Area) this.#each(v, () => (count += 1));
          else count += 1;
        }
        return count;
      }
      case 'COUNTBLANK': {
        const area = this.#cells(a, 0);
        if (area instanceof FormulaError) return area;
        let filled = 0;
        // A cell of empty text counts as empty.
        this.#each(area, (v) => {
          if (v !== '') filled += 1;
        });
        return area.rows * area.columns - filled;
      }

      // ---- arithmetic
      case 'ABS':
      case 'SIGN':
      case 'SQRT':
      case 'INT': {
        const n = this.#numberAt(a, 0);
        if (n instanceof FormulaError) return n;
        if (name === 'ABS') return Math.abs(n);
        if (name === 'SIGN') return Math.sign(n);
        if (name === 'INT') return wholeBelow(n);
        return n < 0 ? NUM : Math.sqrt(n);
      }
      case 'POWER':
      case 'MOD':
      case 'ROUND':
      case 'ROUNDUP':
      case 'ROUNDDOWN':
      case 'TRUNC': {
        const x = this.#numberAt(a, 0);
        if (x instanceof FormulaError) return x;
        const y = this.#numberAt(a, 1);
        if (y instanceof FormulaError) return y;
        if (name === 'POWER') return power(x, y);
        if (name === 'MOD') {
          if (y === 0) return DIV0;
          // Very large quotients are an error in some versions.
          if (Math.abs(x / y) >= 2 ** 27) throw NOT_CALCULATED;
          return finite(x - y * wholeBelow(x / y));
        }
        return round(x, y, name === 'ROUND' ? 'half' : name === 'ROUNDUP' ? 'up' : 'down');
      }

      // ---- cells that meet criteria
      case 'COUNTIF':
      case 'COUNTIFS': {
        const tests = this.#tests(a, 0);
        return tests instanceof FormulaError ? tests : this.#ifs('count', undefined, tests);
      }
      case 'SUMIF':
      case 'AVERAGEIF': {
        const range = this.#cells(a, 0);
        if (range instanceof FormulaError) return range;
        const test = this.#criterion(this.#at(a, 1));
        let values = range;
        if (a[2]) {
          const from = this.#cells(a, 2);
          if (from instanceof FormulaError) return from;
          // The cells to add start where the third argument starts and are as many as the range, whatever its own size.
          if (from.c1 + range.columns > COLUMNS) throw NOT_CALCULATED;
          values = new Area(from.sheet, from.r1, from.c1, from.r1 + range.rows - 1, from.c1 + range.columns - 1);
        }
        return this.#ifs(name === 'SUMIF' ? 'sum' : 'average', values, [{ area: range, test }]);
      }
      case 'SUMIFS':
      case 'AVERAGEIFS': {
        const values = this.#cells(a, 0);
        if (values instanceof FormulaError) return values;
        const tests = this.#tests(a, 1);
        return tests instanceof FormulaError ? tests : this.#ifs(name === 'SUMIFS' ? 'sum' : 'average', values, tests);
      }

      // ---- looking values up
      case 'VLOOKUP':
      case 'HLOOKUP': {
        const want = this.#at(a, 0);
        if (want instanceof FormulaError) return want;
        const table = this.#cells(a, 1);
        if (table instanceof FormulaError) return table;
        const index = this.#numberAt(a, 2);
        if (index instanceof FormulaError) return index;
        const nearest = a.length < 4 ? true : this.#truth(this.#at(a, 3));
        if (nearest instanceof FormulaError) return nearest;
        // The nearest value in a sorted table, and an empty value looked up, are not calculated: only an exact match.
        if (nearest || want === null) throw NOT_CALCULATED;
        const down = name === 'VLOOKUP';
        const nth = Math.trunc(index);
        if (nth < 1) return VALUE;
        if (nth > (down ? table.columns : table.rows)) return REF;
        const keys = down ? new Area(table.sheet, table.r1, table.c1, table.r2, table.c1) : new Area(table.sheet, table.r1, table.c1, table.r1, table.c2);
        const found = this.#find(keys, this.#lookedUp(want));
        if (found < 0) return NA;
        return down ? this.#read(table.sheet, table.r1 + found, table.c1 + nth - 1) : this.#read(table.sheet, table.r1 + nth - 1, table.c1 + found);
      }
      case 'MATCH': {
        const want = this.#at(a, 0);
        if (want instanceof FormulaError) return want;
        const keys = this.#cells(a, 1);
        if (keys instanceof FormulaError) return keys;
        const how = a.length < 3 ? 1 : this.#numberAt(a, 2);
        if (how instanceof FormulaError) return how;
        if (how !== 0 || want === null) throw NOT_CALCULATED;
        if (keys.rows !== 1 && keys.columns !== 1) return NA;
        const found = this.#find(keys, this.#lookedUp(want));
        return found < 0 ? NA : found + 1;
      }
      case 'INDEX': {
        const area = this.#cells(a, 0);
        if (area instanceof FormulaError) return area;
        const first = this.#numberAt(a, 1);
        if (first instanceof FormulaError) return first;
        const second = a.length < 3 ? 0 : this.#numberAt(a, 2);
        if (second instanceof FormulaError) return second;
        let row = Math.trunc(first);
        let col = Math.trunc(second);
        // One number along a single row of cells is a column.
        if (a.length < 3 && area.rows === 1 && area.columns > 1) [row, col] = [0, row];
        if (row < 0 || col < 0) return VALUE;
        if (row > area.rows || col > area.columns) return REF;
        // 0 is the whole row or column.
        return new Area(
          area.sheet,
          row ? area.r1 + row - 1 : area.r1,
          col ? area.c1 + col - 1 : area.c1,
          row ? area.r1 + row - 1 : area.r2,
          col ? area.c1 + col - 1 : area.c2,
        );
      }

      // ---- text
      case 'CONCATENATE': {
        let out = '';
        for (let i = 0; i < a.length; i++) {
          const text = this.#textAt(a, i);
          if (text instanceof FormulaError) return text;
          if (out.length + text.length > MAX_TEXT) return VALUE;
          this.#spend(text.length >> 6);
          out += text;
        }
        return out;
      }
      case 'LEN':
      case 'TRIM': {
        const text = this.#textAt(a, 0);
        if (text instanceof FormulaError) return text;
        if (name === 'LEN') return text.length;
        this.#spend(text.length >> 6);
        // Spaces only: the other blank characters stay.
        return text.replace(/ +/g, ' ').replace(/^ | $/g, '');
      }
      case 'LEFT':
      case 'RIGHT': {
        const text = this.#textAt(a, 0);
        if (text instanceof FormulaError) return text;
        const count = a.length < 2 ? 1 : this.#numberAt(a, 1);
        if (count instanceof FormulaError) return count;
        const n = Math.trunc(count);
        if (n < 0) return VALUE;
        return name === 'LEFT' ? text.slice(0, n) : n === 0 ? '' : text.slice(-n);
      }
      case 'MID': {
        const text = this.#textAt(a, 0);
        if (text instanceof FormulaError) return text;
        const start = this.#numberAt(a, 1);
        if (start instanceof FormulaError) return start;
        const count = this.#numberAt(a, 2);
        if (count instanceof FormulaError) return count;
        if (Math.trunc(start) < 1 || Math.trunc(count) < 0) return VALUE;
        return text.slice(Math.trunc(start) - 1, Math.trunc(start) - 1 + Math.trunc(count));
      }
      default:
        throw NOT_CALCULATED;
    }
  }
}
