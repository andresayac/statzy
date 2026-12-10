import { describe, expect, it } from 'vitest';
import { validateDashboard } from '../src/dashboards/validate.js';
import { markdownToHtml } from '../src/shared/markdown-html.js';

/** Text written by hand in the studio: Markdown turned into the elements a page may use, which the validator accepts. */

const check = (content: string) =>
  validateDashboard(
    { title: 'Notes', data: { sales: { dataset: 'sales' } }, html: `<section data-block="Notes" data-width="full">\n  ${content}\n</section>` },
    {
      datasets: new Map([['sales', { columns: [{ name: 'revenue', type: 'Float64' }, { name: 'lead_id', type: 'String' }], parameters: [] }]]),
      components: new Map(),
    },
  );

describe('text written by hand', () => {
  it('becomes headings, paragraphs, lists, tables, quotes, rules and code a page may hold', () => {
    const html = markdownToHtml(
      [
        '# Summary',
        '',
        'Revenue was **{{sales.revenue|money0}}**, see [the CRM](https://crm.example.com/leads/{{sales.lead_id}}).',
        '',
        '## Next steps',
        '',
        '- call *back*',
        '  1. first',
        '- send `the offer`',
        '',
        '| Who | Amount |',
        '|---|---:|',
        '| Ana | 10 |',
        '',
        '> A note',
        '',
        '---',
        '',
        '```',
        'a  b',
        '```',
      ].join('\n'),
    );
    expect(html).toBe(
      [
        '<h2 class="title">Summary</h2>',
        '  <p>Revenue was <strong>{{sales.revenue|money0}}</strong>, see <a href="https://crm.example.com/leads/{{sales.lead_id}}">the CRM</a>.</p>',
        '  <h3>Next steps</h3>',
        '  <ul>',
        '    <li>call <em>back</em>',
        '      <ol>',
        '        <li>first</li>',
        '      </ol>',
        '    </li>',
        '    <li>send <code>the offer</code></li>',
        '  </ul>',
        '  <table class="table">',
        '    <thead><tr><th>Who</th><th style="text-align: right">Amount</th></tr></thead>',
        '    <tbody>',
        '      <tr><td>Ana</td><td style="text-align: right">10</td></tr>',
        '    </tbody>',
        '  </table>',
        '  <blockquote>',
        '    <p>A note</p>',
        '  </blockquote>',
        '  <hr>',
        '  <p style="white-space: pre-wrap"><code>a  b</code></p>',
      ].join('\n'),
    );
    expect(check(html).errors).toEqual([]);
  });

  it('escapes what is typed, and keeps only links a page may have', () => {
    const html = markdownToHtml('<script>alert(1)</script> & [plain](http://example.com) [js](javascript:alert(1)) ![img](https://example.com/a.png) [ok](https://example.com/a?b=1&c="2")');
    expect(html).toBe(
      '<p>&lt;script&gt;alert(1)&lt;/script&gt; &amp; plain js img <a href="https://example.com/a?b=1&amp;c=&quot;2&quot;">ok</a></p>',
    );
    expect(check(html).errors).toEqual([]);
  });

  it('never reads a * or _ inside a binding as a mark', () => {
    expect(markdownToHtml('{{sales.revenue*sales.revenue}} and _{{sales.lead_id}}_ *x*')).toBe('<p>{{sales.revenue*sales.revenue}} and <em>{{sales.lead_id}}</em> <em>x</em></p>');
    // A binding the page cannot read is the validator's to refuse, as in any page.
    expect(check(markdownToHtml('{{sales.nope}}')).errors.join(' ')).toMatch(/Column "nope" is not in data source "sales"/);
  });
});
