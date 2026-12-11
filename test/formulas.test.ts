import { describe, expect, it } from 'vitest';
import { Calculator, FormulaError, FUNCTIONS, Pending, SheetCells, type Filled, type Grid } from '../src/formulas.js';
import { CASES, DATA, MORE } from './formula-cases.js';

/** Formulas worked out for workbooks that hold them without results (src/formulas.ts). */

type Rows = (Filled | null)[][];

/** A sheet from rows of cells: a value, nothing (null), or text that starts with "=": a formula without a result. */
function sheet(index: number, rows: Rows): SheetCells {
  const cells = new SheetCells();
  rows.forEach((row, r) =>
    row.forEach((v, c) => {
      if (v !== null) cells.set(r, c, typeof v === 'string' && v.startsWith('=') ? new Pending(index, v.slice(1)) : v);
    }),
  );
  return cells;
}

/** A workbook of sheets by name, and what a cell comes to, by sheet, row and column from 0: undefined when it is not calculated. */
function workbook(sheets: Record<string, Rows | SheetCells>, steps?: number) {
  const names = Object.keys(sheets).map((n) => n.toLowerCase());
  const cells = Object.values(sheets).map((rows, i) => (rows instanceof SheetCells ? rows : sheet(i, rows)));
  const grid: Grid = { sheet: (name) => names.indexOf(name.toLowerCase()), cells: (i) => cells[i] };
  const calculator = new Calculator(grid, steps);
  return (sheetIndex: number, row: number, col: number) => calculator.result(sheetIndex, row, col);
}

/** One formula, on a sheet next to the shop's two. */
const one = (formula: string) => workbook({ Data: DATA, 'Más datos': MORE, Calc: [[`=${formula}`]] })(2, 0, 0);

/** The cells of one sheet: what each formula comes to (undefined when it is not calculated), and the other cells as they are. */
const solved = (rows: Rows, steps?: number) => {
  const at = workbook({ Sheet1: rows }, steps);
  return rows.map((row, r) => row.map((v, c) => (typeof v === 'string' && v.startsWith('=') ? at(0, r, c) : v)));
};

const same = (a: Filled | undefined, b: Filled | undefined) => (a instanceof FormulaError && b instanceof FormulaError ? a.code === b.code : a === b);

describe('formulas without results', () => {
  it('come to what a spreadsheet application gives, or are left alone', () => {
    // Every formula of test/formula-cases.ts in one workbook, as in the one a spreadsheet application calculated.
    const at = workbook({ Data: DATA, 'Más datos': MORE, Calc: CASES.map(([formula]) => [`=${formula}`]) });
    const wrong = CASES.flatMap(([formula, expected], row) => {
      const got = at(2, row, 0);
      return same(got, expected) ? [] : [{ formula, got, expected }];
    });
    expect(wrong).toEqual([]);
    expect(CASES.filter(([, expected]) => expected !== undefined).length).toBeGreaterThan(500);
  });

  it('calculates these functions', () => {
    expect(FUNCTIONS.join(' ')).toBe(
      'ABS AND AVERAGE AVERAGEIF AVERAGEIFS CONCATENATE COUNT COUNTA COUNTBLANK COUNTIF COUNTIFS FALSE HLOOKUP IF IFERROR IFNA IFS INDEX INT ISBLANK ISERR ISERROR ISLOGICAL ISNA ISNONTEXT ISNUMBER ISTEXT LEFT LEN MATCH MAX MID MIN MOD N NA NOT OR POWER PRODUCT RIGHT ROUND ROUNDDOWN ROUNDUP SIGN SQRT SUM SUMIF SUMIFS TRIM TRUE TRUNC VLOOKUP',
    );
  });

  it('leaves a cell alone rather than give a number that may be wrong', () => {
    for (const formula of [
      // What it does not calculate.
      'TODAY()',
      'SUMPRODUCT(Data!C2:C4,Data!D2:D4)',
      'TaxRate*2',
      'SUM({1,2,3})',
      '[1]Sheet1!A1',
      'Sheet1:Sheet3!A1',
      'NoSuchSheet!A1',
      'Data!#REF!',
      'Data!C2:C4',
      'VLOOKUP("pear",Data!A2:D11,3)',
      'MATCH(4,Data!C2:C11)',
      'SUM(1,,2)',
      // A function newer than the file format, written without the prefix it has in a file.
      'IFS(TRUE,1)',
      // What depends on the language the application runs in.
      '1.5&""',
      'TRUE&""',
      '"1.5"+1',
      '"1/2"+1',
      'IF("TRUE",1,2)',
      '"a"<"b"',
      'COUNTIF(Data!C2:C11,">3.5")',
      // Where applications differ.
      '0.1+0.2=0.3',
      '0.1+0.2-0.3',
      'INT(4.35*100)',
      '(-8)^(1/3)',
      '1.23456789012345678+0',
      '1E308',
      // Not a formula.
      '1+',
      '(1+2',
      '"open',
      '1 2',
      '',
    ]) {
      expect(one(formula), formula).toBeUndefined();
    }
    // Only where the formula gets to: the branch not taken does not matter, as in a spreadsheet.
    expect(one('IF(TRUE,1,TODAY())')).toBe(1);
    expect(one('IF(FALSE,1,TODAY())')).toBeUndefined();
    expect(one('IFERROR(1/0,TODAY())')).toBeUndefined();
    expect(one('IFERROR(TODAY(),0)')).toBeUndefined();
    // And every cell that reads one left alone.
    expect(
      solved([
        ['=TODAY()', '=A1+1', '=IFERROR(A1,0)', '=SUM(A1:B1)', '=ISERROR(A1)'],
        [1, '=A2+1', '=IF(A2=1,"one",A1)', '=COUNT(A2:B2)'],
      ]),
    ).toEqual([
      [undefined, undefined, undefined, undefined, undefined],
      [1, 2, 'one', 2],
    ]);
  });

  it('reads a formula several cells share as written in each of them', () => {
    // As a file has them: the formula once, in its first cell, and how far each other cell is from it.
    const cells = sheet(0, [[1], [2], [3], [4]]);
    for (let r = 0; r < 4; r++) {
      cells.set(r, 1, new Pending(0, 'A1*2', r, 0));
      cells.set(r, 2, new Pending(0, '$A$1+A1', r, 0));
      cells.set(r, 3, new Pending(0, 'SUM(A$1:A1)', r, 0));
      cells.set(r, 4, new Pending(0, 'SUM($A1:C1)', r, 0));
    }
    // To the right, columns move; above the first row there is nothing to read.
    cells.set(0, 6, new Pending(0, 'A1+$B1', 0, 1));
    cells.set(1, 6, new Pending(0, 'A2', -2, 0));
    const at = workbook({ Sheet1: cells });
    expect([0, 1, 2, 3].map((r) => [1, 2, 3, 4].map((c) => at(0, r, c)))).toEqual([
      [2, 2, 1, 5],
      [4, 3, 3, 9],
      [6, 4, 6, 13],
      [8, 5, 10, 17],
    ]);
    expect(at(0, 0, 6)).toBe(4);
    expect(at(0, 1, 6)).toEqual(new FormulaError('#REF!'));
  });

  it('works cells out in the order they need each other, however long the chain', () => {
    // Each cell adds to the one above: 200,000 deep, asked from the last one.
    const down: Rows = [[1]];
    for (let r = 1; r < 200_000; r++) down.push([`=A${r}+1`]);
    const started = Date.now();
    expect(workbook({ Sheet1: down })(0, 199_999, 0)).toBe(200_000);
    // And the other way: the first cell needs all the others.
    const up: Rows = [];
    for (let r = 1; r < 50_000; r++) up.push([`=A${r + 1}+1`]);
    up.push([1]);
    expect(workbook({ Sheet1: up })(0, 0, 0)).toBe(50_000);
    expect(Date.now() - started).toBeLessThan(5_000);
    // Cells read together are all worked out first.
    expect(solved([['=SUM(B1:D1)', '=C1*2', '=D1+1', '=4'], ['=COUNTIF(A1:D1,">8")', '=SUMIF(B1:D1,">4",C2:E2)', '=10', '=20']])).toEqual([
      [19, 10, 5, 4],
      [2, 30, 10, 20],
    ]);
    // A sum whose cells include its own is a circle.
    expect(solved([['=SUMIF(A2:B2,">0",A1:B1)', 3], [1, 1]])).toEqual([
      [undefined, 3],
      [1, 1],
    ]);
  });

  it('looks a value up without reading the cells after the one it finds', () => {
    // C3 reads the cell that looks C1:C3 up. A spreadsheet stops at the match in C2, so there is no circle.
    expect(solved([['=MATCH("b",C1:C3,0)', '=VLOOKUP("b",C1:D3,2,FALSE)', '="a"', 1], [null, null, '="b"', 2], [null, null, '=IF(A1=2,"c","d")', 3]])).toEqual([
      [2, 2, 'a', 1],
      [null, null, 'b', 2],
      [null, null, 'c', 3],
    ]);
    // A count reads every cell of its range: there the same thing is a circle, as it is for a spreadsheet.
    expect(solved([['=COUNTIF(B1:B2,2)', 2, '=MATCH(2,B1:B2,0)'], [null, '=IF(A1=1,5,6)', '=IF(C1=1,5,6)']])).toEqual([
      [undefined, 2, 1],
      [null, undefined, 5],
    ]);
  });

  it('does not calculate cells that read each other in a circle, nor what reads them', () => {
    expect(
      solved([
        ['=B1', '=A1', '=A1+1', '=IFERROR(A1,0)', '=E1', '=SUM(D1:F1)'],
        // A circle only through a branch that is not taken is none.
        ['=IF(TRUE,1,A2)', '=IF(TRUE,5,C2)', '=B2+1', '=IF(FALSE,D2,7)'],
      ]),
    ).toEqual([
      [undefined, undefined, undefined, undefined, undefined, undefined],
      [1, 5, 6, 7],
    ]);
  });

  it('stops at its budget of steps, and a whole column costs what the sheet holds', () => {
    const numbers: Rows = Array.from({ length: 1000 }, (_, i) => [i + 1]);
    numbers[0]!.push('=SUM(A1:A1000)', '=1+1');
    expect(solved(numbers)[0]!.slice(1)).toEqual([500_500, 2]);
    // Out of steps in the middle of the first formula: that one, and every one after it.
    expect(solved(numbers, 500)[0]!.slice(1)).toEqual([undefined, undefined]);
    // A million rows of a column with ten cells in it: ten cells' worth of steps.
    const few: Rows = Array.from({ length: 10 }, (_, i) => [i + 1]);
    few[0]!.push('=SUM(A:A)', '=COUNTIF(A:A,">5")', '=COUNTBLANK(A:A)', '=SUMIF(A:A,"<>3",A:A)');
    expect(solved(few, 400)[0]!.slice(1)).toEqual([55, 5, 1_048_566, 52]);
  });

  it('keeps texts, patterns and arguments within a cell\'s limits', () => {
    const long = 'x'.repeat(20_000);
    const [row] = solved([[long, '=A1&A1', '=CONCATENATE(A1,A1)', '=LEN(A1&"y")']]);
    expect((row![1] as FormulaError).code).toBe('#VALUE!');
    expect((row![2] as FormulaError).code).toBe('#VALUE!');
    expect(row![3]).toBe(20_001);
    // A pattern of 255 characters is looked for; a longer one is not calculated.
    expect(one(`COUNTIF(Data!A1:A1,"${'a'.repeat(254)}*")`)).toBe(0);
    expect(one(`COUNTIF(Data!A1:A1,"${'a'.repeat(255)}*")`)).toBeUndefined();
    // 255 arguments at most.
    expect(one(`SUM(${Array(255).fill(1).join(',')})`)).toBe(255);
    expect(one(`SUM(${Array(256).fill(1).join(',')})`)).toBeUndefined();
  });

  it('reads a formula many cells share once', () => {
    // 2,000 cells share a long formula whose result takes a few steps: reading its text once leaves the budget for them.
    const text = `IF(TRUE,$A$1,${'A1+'.repeat(300)}A1)`;
    const shared = new SheetCells();
    shared.set(0, 0, 7);
    for (let r = 0; r < 2_000; r++) shared.set(r, 1, new Pending(0, text, r, 0));
    const at = workbook({ Sheet1: shared }, 50_000);
    expect(Array.from({ length: 2_000 }, (_, r) => at(0, r, 1)).every((v) => v === 7)).toBe(true);
  });

  it('waits for all the cells an operator reads in one round', () => {
    // A sum of 200 cells whose formulas have no result yet: about 200 rounds of work, not 200²/2.
    const rows: Rows = Array.from({ length: 200 }, (_, r) => [`=${r + 1}`, null]);
    rows[0]![1] = `=${Array.from({ length: 200 }, (_, r) => `A${r + 1}`).join('+')}`;
    expect(solved(rows, 5_000)[0]![1]).toBe(20_100);
  });

  it('reads a formula up to a length, a depth and a number of parts', () => {
    expect(one(`${'('.repeat(60)}1${')'.repeat(60)}`)).toBe(1);
    expect(one(`${'('.repeat(70)}1${')'.repeat(70)}`)).toBeUndefined();
    expect(one(`${'IF(TRUE,'.repeat(70)}1${')'.repeat(70)}`)).toBeUndefined();
    expect(one(Array.from({ length: 500 }, () => '1').join('+'))).toBe(500);
    expect(one(Array.from({ length: 1100 }, () => '1').join('+'))).toBeUndefined();
    expect(one(`${' '.repeat(8200)}1`)).toBeUndefined();
    // Signs cost no depth: any number of them is one or none.
    expect(one(`${'-'.repeat(2001)}3`)).toBe(-3);
    expect(one(`${'-+'.repeat(1000)}"4"`)).toBe(4);
    // Text with quotes in it, and sheets, cells and functions whatever their case.
    expect(one('"say ""hi"""&"!"')).toBe('say "hi"!');
    expect(one("'más DATOS'!b2*data!$c$2")).toBe(20);
    expect(one('sum(Data!C2:C4)')).toBe(16);
  });
});
