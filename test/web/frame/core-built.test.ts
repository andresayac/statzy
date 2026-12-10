import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import '../../../web/frame/runtime';
// The script as it is shipped (built from web/core, minified): read as text, run as the frame runs a plugin's script.
import built from '../../../plugins/core/index.js?raw';
import coreManifest from '../../../plugins/core/plugin.json';
import coreSample from '../../../plugins/core/sample-data.json';
import { charts, fakeEcharts } from './fake-echarts';
import { draw, listen, page, text } from './harness';

/*
 * The other frame tests run the core plugin's sources. This one runs what ships: the built script draws every
 * example with the sample data, as the sources do (core-examples.test.ts).
 */

const manifest = coreManifest as unknown as { components: { tag: string; example: string }[] };
const sample = coreSample as unknown as Record<string, { columns: { name: string; type: string }[]; rows: unknown[][] }>;
const data = Object.fromEntries(Object.entries(sample).map(([name, s]) => [name, { ...s, truncated: false }]));

beforeAll(() => {
  new Function(built)();
});

beforeEach(() => {
  listen();
  charts.length = 0;
  window.echarts = fakeEcharts;
});

describe('the core plugin’s built script', () => {
  it.each(manifest.components.map((c) => [c.tag, c] as const))('%s draws its example', (_tag, c) => {
    draw(`<section data-block="b">${c.example}</section>`, { data });
    const el = page()!.querySelector<HTMLElement>('.pt-component')!;
    expect(text(el.querySelector('.pt-error'))).toBe('');
    expect(el.querySelector('.pt-missing')).toBeNull();
    expect(el.querySelector('.pt-empty')).toBeNull();
    // Drawn, not left as the bare element.
    expect(el.childElementCount).toBeGreaterThan(0);
  });
});
