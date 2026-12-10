import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../../../web/frame/runtime';
import '../../../plugins/core/index.js';
import coreManifest from '../../../plugins/core/plugin.json';
import coreSample from '../../../plugins/core/sample-data.json';
import { charts, fakeEcharts } from './fake-echarts';
import { draw, listen, page, send, text } from './harness';

/*
 * Every example of the core plugin, drawn with the plugin's own sample data
 * (plugins/core/sample-data.json, the data `plugin preview` and `plugin check`
 * draw it with), and what a component does when its data is not what the page
 * says: a source that is not loaded, or a column the data does not have.
 */

interface Attribute {
  type: string;
  of?: string;
}
interface Component {
  tag: string;
  example: string;
  attributes: Record<string, Attribute>;
}

const manifest = coreManifest as unknown as { components: Component[] };
const sample = coreSample as unknown as Record<string, { columns: { name: string; type: string }[]; rows: unknown[][] }>;
const data = Object.fromEntries(Object.entries(sample).map(([name, s]) => [name, { ...s, truncated: false }]));

beforeEach(() => {
  listen();
  charts.length = 0;
  window.echarts = fakeEcharts;
});

afterEach(() => {
  send({ type: 'select-mode', on: false });
  vi.restoreAllMocks();
});

/** The example's component element, drawn on a page. */
function show(html: string, sources: Record<string, unknown> = data) {
  draw(`<section data-block="b">${html}</section>`, { data: sources });
  return page()!.querySelector<HTMLElement>('.pt-component')!;
}

/** The example's own component element (the sparkline's sits in a row of figures). */
function component(example: string, tag: string) {
  const doc = new DOMParser().parseFromString(example, 'text/html');
  return { doc, el: doc.querySelector(tag)! };
}

/** Columns-typed attributes of a component that read its main data source. */
const columnAttributes = (c: Component) =>
  Object.entries(c.attributes)
    .filter(([, a]) => (a.type === 'column' || a.type === 'columns') && (!a.of || a.of === 'data'))
    .map(([name]) => name);

describe('the core plugin’s examples', () => {
  it.each(manifest.components.map((c) => [c.tag, c] as const))('%s draws its example with the sample data', (_tag, c) => {
    const el = show(c.example);
    expect(text(el.querySelector('.pt-error'))).toBe('');
    expect(el.querySelector('.pt-missing')).toBeNull();
    expect(el.querySelector('.pt-empty')).toBeNull();
  });

  it('has sample data for every source an example names, and no source no example uses', () => {
    // An image reads no data: it shows an image uploaded to the dashboard.
    const named = new Set(manifest.components.flatMap((c) => component(c.example, c.tag).el.getAttribute('data') ?? []));
    expect([...named].sort()).toEqual(Object.keys(sample).sort());
  });
});

describe('a component whose data is not what the page says', () => {
  it('says quietly, under its title, that a data source is not loaded', () => {
    const el = show('<pt-bar-chart data="nope" x="campaign" y="sales" title="Sales by campaign"></pt-bar-chart>');
    expect(text(el.querySelector('.pt-component-title'))).toBe('Sales by campaign');
    const box = el.querySelector('.pt-missing');
    expect(box?.getAttribute('role')).toBe('status');
    expect(text(box)).toBe('No data source named “nope” is loaded.');
    expect(el.querySelector('.pt-error')).toBeNull();
  });

  it('says it in the page’s language', () => {
    draw('<section data-block="b"><pt-kpi label="Ventas" data="nope" value="sales"></pt-kpi></section>', { data, locale: 'es-ES' });
    expect(text(page()!.querySelector('.pt-missing'))).toBe('No hay ninguna fuente de datos «nope» cargada.');
  });

  // pt-table's columns may name ratios it computes from others: it checks its own (core-plugin.test.ts).
  const checked = manifest.components.filter((c) => c.tag !== 'pt-table');
  it.each(checked.flatMap((c) => columnAttributes(c).map((a) => [c.tag, a, c] as const)))(
    '%s names its %s attribute when it is not a column of the data',
    (tag, attribute, c) => {
      const { doc, el } = component(c.example, tag);
      el.setAttribute(attribute, 'no_such_column');
      const drawn = show(doc.body.innerHTML);
      expect(text(drawn.querySelector('.pt-error'))).toContain(`${attribute}: "no_such_column" is not a column of the data source.`);
    },
  );
});
