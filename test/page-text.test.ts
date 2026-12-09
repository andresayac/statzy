import { describe, expect, it } from 'vitest';
import { MAX_TEXT_CHARS, readUpload } from '../src/files.js';
import { MAX_DEPTH, MAX_TABLE_COLUMNS, MAX_TABLE_ROWS, pageText } from '../src/page-text.js';

/** A report that is a web page, read as text for the assistant. */

const read = (html: string, max = 60_000) => pageText(html, max);
const bytes = (text: string) => new TextEncoder().encode(text);

/** A report as mail programs get it: tables inside tables to lay it out, and one table of data. */
const EMAIL = `<!doctype html>
<html><head><meta charset="utf-8"><title>Weekly sales &amp; calls</title><style>td { color: red }</style></head>
<body style="margin:0">
<div style="display:none; max-height:0">Preview line of the email &zwnj;&nbsp;&zwnj;&nbsp;</div>
<table width="100%" role="presentation"><tr><td align="center">
  <table width="600">
    <tr><td><h1>Weekly sales</h1><p>Period: 1&ndash;7 December 2026</p></td></tr>
    <tr><td><table><tr>
      <td><table><tr><td>Sales</td></tr><tr><td><b>120</b></td></tr></table></td>
      <td><table><tr><td>Calls</td></tr><tr><td><b>3,400</b></td></tr></table></td>
      <td><table><tr><td>Rate</td></tr><tr><td><b>3.5 %</b></td></tr></table></td>
    </tr></table></td></tr>
    <tr><td height="12"></td></tr>
    <tr><td><table border="1"><caption>By agent</caption>
      <thead><tr><th>Agent</th><th>Calls</th><th>Sales</th></tr></thead>
      <tbody>
        <tr><td>Ana | North</td><td>120</td><td>8</td></tr>
        <tr><td>Luis<br>South</td><td>95</td><td>5</td></tr>
        <tr><td rowspan="2">Team B</td><td>10</td><td>1</td></tr>
        <tr><td>20</td><td>2</td></tr>
        <tr><td colspan="2"><b>Total</b></td><td>16</td></tr>
      </tbody></table></td></tr>
    <tr><td><ul><li>First note<ul><li>Detail</li></ul></li><li>Second note</ul>
      <script>var data = [1, 2, 3];</script></td></tr>
  </table>
</td></tr></table>
</body></html>`;

describe('a web page as text', () => {
  it('reads an email report: its words in order, the table of data as rows, the tables that lay it out as nothing', () => {
    const page = read(EMAIL);
    expect(page.title).toBe('Weekly sales & calls');
    expect(page.text).toBe(
      [
        '# Weekly sales',
        '',
        'Period: 1–7 December 2026',
        '',
        '| Sales 120 | Calls 3,400 | Rate 3.5 % |',
        '',
        'Table: By agent',
        '| Agent | Calls | Sales |',
        '| --- | --- | --- |',
        '| Ana \\| North | 120 | 8 |',
        '| Luis South | 95 | 5 |',
        '| Team B | 10 | 1 |',
        '|  | 20 | 2 |',
        '| Total |  | 16 |',
        '',
        '- First note',
        '  - Detail',
        '- Second note',
      ].join('\n'),
    );
    expect(page.cut).toBe(false);
    // The preview line is hidden in its tag: left out, and counted.
    expect(page.hidden).toBe('Previewlineoftheemail'.length);
    expect(page.letters).toBeGreaterThan(100);
  });

  it('leaves out scripts, styles, templates and what a tag hides, but never the whole page', () => {
    const page = read(
      `<body style="visibility:hidden"><style>p { margin: 0 }</style><script>document.body.style.visibility = ''</script>
       <p>Shown</p><p hidden>Kept from view</p><div style="color:red;DISPLAY : none"><script>var hidden = 1;</script>Also kept from view</div>
       <template><p>A mould</p></template><noscript>Turn scripts on</noscript><textarea>typed</textarea><!-- a comment --><p style="mso-hide:all">Outlook</p></body>`,
    );
    expect(page.text).toBe('Shown');
    expect(page.hidden).toBe('KeptfromviewAlsokeptfromviewOutlook'.length);
  });

  it('says what a picture, a drawing, a chart on a canvas and a form control stand for', () => {
    const page = read(
      `<p><img src="logo.png" alt="Company logo"><img src="pixel.gif" width="1" height="1"><img src="line.png" alt=""><img src="chart.png"></p>
       <canvas id="chart">Your browser has no canvas</canvas>
       <svg><title>Trend</title><style>text { fill: red }</style><text x="1">Mon</text><text>Tue <tspan>12</tspan></text><path d="M0"/></svg><svg><path d="M1"/></svg>
       <select><option>All</option><option selected>North</option><option>South</option></select>
       <select>${Array.from({ length: 12 }, (_, i) => `<option>Shop ${i + 1}`).join('')}</select>
       <input type="date" value="2026-12-01"><input placeholder="Search a client"><input type="password" value="secret"><input type="hidden" value="token">`,
    );
    expect(page.text).toBe(
      [
        '[image: Company logo] [image]',
        '',
        '[A chart or picture that the page’s code draws: not in this text.] [drawing: Trend Mon Tue 12] [list of choices: All, North, South; chosen: North] ' +
          '[list of choices: Shop 1, Shop 2, Shop 3, Shop 4, Shop 5, Shop 6, Shop 7, Shop 8 and 4 more] [field: 2026-12-01] [field: Search a client]',
      ].join('\n'),
    );
    expect(page.text).not.toContain('secret');
    // Notes are not the page's words.
    expect(page.letters).toBe(0);
  });

  it('keeps the lines of text written as it is, and the space between words written apart', () => {
    expect(read('<pre>a  b\n  c\r\nd</pre>').text).toBe('a  b\n  c\nd');
    expect(read('<p>one\n   two&nbsp;&nbsp;three</p><span>four</span> <b>five</b><div>six</div>seven<br>eight').text).toBe('one two three\n\nfour five\nsix\nseven\neight');
    expect(read('<h2>Title <small>(draft)</small></h2><h3></h3><p>After').text).toBe('## Title (draft)\n\nAfter');
    expect(read('a\u200bb\u00adc\u0007d').text).toBe('abcd');
  });

  it('reads pages written carelessly: tags left open, closed twice or out of place', () => {
    expect(read('<table><tr><td>a<td>b<tr><td>c<td>d</table>after').text).toBe('| a | b |\n| c | d |\n\nafter');
    expect(read('<td>a cell</td><tr><th>without a table</th></tr></table></div><p>and more').text).toBe('a cell\nwithout a table\n\nand more');
    expect(read('<table><tr><td>a<div><tr><td>b</td></tr></div></td><td>c</td></tr></table>').text).toContain('a');
    expect(read('<ul><li>one<li>two</ul></ul><li>three').text).toBe('- one\n- two\n- three');
    expect(read('<table><caption>Only a caption</caption></table><table></table>x').text).toBe('x');
    expect(read('').text).toBe('');
  });

  it('writes a table in one column as lines, and one of figures inside a cell in that cell', () => {
    expect(read('<table><tr><td>First</td></tr><tr><td>Second</td></tr></table>').text).toBe('First\nSecond');
    // The bar of each row is a table: its words stay in the row.
    const bars = read(
      `<table><tr><th>Agent</th><th>Share</th></tr>
       <tr><td>Ana</td><td><table><tr><td bgcolor="green" width="80"></td><td>80 %</td></tr></table></td></tr>
       <tr><td>Luis</td><td><table><tr><td bgcolor="green" width="20"></td><td>20 %</td></tr></table></td></tr></table>`,
    );
    expect(bars.text).toBe('| Agent | Share |\n| --- | --- |\n| Ana | 80 % |\n| Luis | 20 % |');
  });

  it('keeps the first rows and columns of a table and says how many it has', () => {
    const rows = Array.from({ length: MAX_TABLE_ROWS + 25 }, (_, i) => `<tr><td>Row ${i + 1}</td><td>${i}</td></tr>`).join('');
    const page = read(`<table><tr><th>Name</th><th>n</th></tr>${rows}<tr><td></td><td> </td></tr></table><p>After the table</p>`);
    const lines = page.text.split('\n');
    expect(lines[0]).toBe(`Table (first ${MAX_TABLE_ROWS} of ${MAX_TABLE_ROWS + 26} rows)`);
    expect(lines.filter((l) => l.startsWith('| Row '))).toHaveLength(MAX_TABLE_ROWS - 1);
    expect(page.text).not.toContain(`Row ${MAX_TABLE_ROWS} `);
    expect(lines.at(-1)).toBe('After the table');

    const wide = read(`<table><tr>${'<td>x</td>'.repeat(MAX_TABLE_COLUMNS + 5)}</tr><tr><td colspan="5000">y</td><td>z</td></tr></table>`);
    expect(wide.text.split('\n')[0]).toBe(`Table (first ${MAX_TABLE_COLUMNS} columns)`);
    expect(wide.text.split('\n')[1]!.split(' | ')).toHaveLength(MAX_TABLE_COLUMNS);
    expect(wide.text).not.toContain('z');
  });

  it('cuts a long page at the text asked for, at the end of a line', () => {
    const page = read(Array.from({ length: 500 }, (_, i) => `<p>Paragraph number ${i + 1}</p>`).join(''), 1000);
    expect(page.cut).toBe(true);
    expect(page.text.length).toBeLessThanOrEqual(1000);
    expect(page.text.startsWith('Paragraph number 1\n\nParagraph number 2')).toBe(true);
    expect(page.text).toMatch(/Paragraph number \d+$/);
    expect(read('<p>short</p>', 1000).cut).toBe(false);
  });

  it('costs no more than its size when a file is made to be costly', () => {
    const quick = (html: string) => {
      const started = performance.now();
      const page = read(html);
      expect(performance.now() - started).toBeLessThan(5000);
      return page;
    };
    // Nested without end: reading stops where no page nests.
    const deep = quick(`<p>Before</p>${'<div>'.repeat(1_000_000)}never read`);
    expect(deep).toMatchObject({ text: 'Before', cut: true });
    expect(quick(`${'<div>'.repeat(MAX_DEPTH - 1)}<p>deep but read</p>`)).toMatchObject({ text: 'deep but read', cut: false });
    // Cells, tables and rows without end are counted, not kept.
    expect(quick(`<table>${'<tr><td>'.repeat(1_000_000)}`).text).toBe('');
    expect(quick(`${'<table><tr><td>'.repeat(400_000)}x`).cut).toBe(true);
    const many = quick(`<table>${'<tr><td>name</td><td>12</td></tr>'.repeat(300_000)}</table>`);
    expect(many.text.split('\n')[0]).toBe(`Table (first ${MAX_TABLE_ROWS} of 300000 rows)`);
    expect(quick('word '.repeat(2_000_000)).text.length).toBeLessThanOrEqual(60_000);
    expect(quick(`<a ${Array.from({ length: 300_000 }, (_, i) => `a${i}=1`).join(' ')}>x</a>`).text).toBe('x');
  });
});

describe('a web page attached for the assistant', () => {
  it('is kept as text, with its name, its title and what was left out', () => {
    const file = readUpload('C:\\fakepath\\Weekly report.HTML', bytes(EMAIL));
    expect(file).toMatchObject({ name: 'Weekly report.HTML', kind: 'text', media_type: 'text/plain', size: bytes(EMAIL).length });
    const lines = file.data.split('\n');
    expect(lines[0]).toMatch(/^Web page "Weekly report\.HTML", as text: /);
    expect(lines[1]).toBe('Title: Weekly sales & calls');
    expect(lines[2]).toBe('');
    expect(lines[3]).toBe('# Weekly sales');
    expect(file.data).toContain('| Ana \\| North | 120 | 8 |');
    expect(file.data).not.toContain('var data');
    // A preview line is not worth a note; a hidden part of the report is.
    expect(file.data).not.toContain('[Left out');
    const tabs = readUpload('tabs.htm', bytes(`<h1>Report with two tabs</h1><p>The first tab has thirty letters or more.</p><div style="display:none">${'<p>Second tab row</p>'.repeat(40)}</div>`));
    expect(tabs.data.split('\n').at(-1)).toBe('[Left out: about 480 characters of text that the page keeps hidden.]');
    expect(tabs.data).not.toContain('Second tab');
  });

  it('reads the page in its charset: UTF-8 when it is, else what it declares, else Windows-1252', () => {
    const words = '<p>Año: campaña de señales, 30 € por línea y más</p>';
    expect(readUpload('a.html', bytes(`\uFEFF${words}`)).data).toContain('Año: campaña de señales, 30 € por línea y más');
    // Declared as something else, but its bytes are UTF-8.
    expect(readUpload('a.html', bytes(`<meta charset="iso-8859-1">${words}`)).data).toContain('señales, 30 €');
    const win1252 = Buffer.from(`<p>A\xf1o: campa\xf1a de se\xf1ales, 30 \x80 por l\xednea y m\xe1s</p>`, 'latin1');
    expect(readUpload('a.html', win1252).data).toContain('Año: campaña de señales, 30 € por línea y más');
    const latin2 = Buffer.from(`<meta http-equiv="Content-Type" content="text/html; charset=ISO-8859-2"><p>Sprzeda\xbf: \xb3\xb1cznie 30 nowych um\xf3w w tym tygodniu</p>`, 'latin1');
    expect(readUpload('a.html', latin2).data).toContain('Sprzedaż: łącznie 30 nowych umów');
    const unknown = Buffer.from(`<meta charset="x-no-such-charset"><p>A\xf1o: campa\xf1a de se\xf1ales, treinta por l\xednea</p>`, 'latin1');
    expect(readUpload('a.html', unknown).data).toContain('Año: campaña de señales');
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(words, 'utf16le')]);
    expect(readUpload('a.html', utf16).data).toContain('señales, 30 €');
  });

  it('cuts a long page to what the model reads, and says so', () => {
    const file = readUpload('long.html', bytes(`<h1>Long</h1>${'<p>A paragraph of the report, with words.</p>'.repeat(4000)}`));
    expect(file.data.split('\n').at(-1)).toBe('[Cut: the page goes on.]');
    expect(file.data.length).toBeLessThan(MAX_TEXT_CHARS + 400);
  });

  it('refuses a page with no text of its own, and files that are not a page', () => {
    const noText = expect.objectContaining({ code: 'file.page_no_text' });
    // The page of an application: its code draws it when it opens.
    expect(() => readUpload('app.html', bytes('<html><head><title>Sales dashboard for the whole team</title><script src="app.js"></script></head><body><div id="root"></div><noscript>You need to enable JavaScript to run this app.</noscript></body></html>'))).toThrow(noText);
    // All pictures.
    expect(() => readUpload('mail.html', bytes('<table><tr><td><img src="report.png" alt="The weekly report, with its figures and charts"></td></tr></table>'))).toThrow(noText);
    expect(() => readUpload('deep.html', bytes(`${'<div>'.repeat(5000)}Thirty letters or more, too deep to be read`))).toThrow(noText);
    expect(() => readUpload('x.html', Uint8Array.from([0x3c, 0x70, 0x3e, 0, 1, 2]))).toThrow(expect.objectContaining({ code: 'file.unreadable' }));
    expect(() => readUpload('x.html', new Uint8Array())).toThrow(expect.objectContaining({ code: 'file.empty' }));
    // What a file is comes from its bytes first: a PDF named as a page is a PDF.
    expect(readUpload('report.html', bytes('%PDF-1.7 tiny'))).toMatchObject({ kind: 'pdf' });
    expect(() => readUpload('page.mhtml', bytes('<p>Not read as a page by this name, whatever it holds inside</p>'))).toThrow(expect.objectContaining({ code: 'file.unsupported' }));
  });
});
