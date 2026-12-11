import { beforeAll, expect, it } from 'vitest';
import '../../../web/frame/runtime';
import '../../../plugins/core/index.js';
import { fakeEcharts } from './fake-echarts';
import { draw, listen, page, send, sent, source, text } from './harness';

/*
 * The chart library (about a megabyte) is listed apart by the frame's page: the frame asks the parent for it
 * only when a page it draws has a component that draws charts. In a file of its own: it is asked for once.
 */

const sales = source({ campaign: 'String', leads: 'Int32' }, [
  ['A', 3],
  ['B', 5],
]);

beforeAll(() => {
  window.echarts = undefined;
  const boot = document.createElement('script');
  boot.type = 'application/json';
  boot.id = 'pt-boot';
  boot.textContent = JSON.stringify({ scripts: [], charts: { src: '/static/vendor/echarts.min.js', v: 'abc' } });
  document.head.appendChild(boot);
});

it('draws a page without charts at once, and asks for the chart library only for a page that has them', async () => {
  listen();
  draw('<section data-block="a"><pt-kpi data="sales" value="leads" aggregate="sum" label="Leads"></pt-kpi></section>', { data: { sales } });
  expect(sent('rendered')).toHaveLength(1);
  expect(sent('scripts-needed')).toHaveLength(0);
  expect(text(page())).toContain('8');

  draw('<section data-block="a"><h2>First</h2><pt-bar-chart data="sales" x="campaign" y="leads"></pt-bar-chart></section>', { data: { sales } });
  // Nothing is drawn until the library is there; the page sent last is the one that waits.
  draw('<section data-block="a"><h2>Second</h2><pt-bar-chart data="sales" x="campaign" y="leads"></pt-bar-chart></section>', { data: { sales } });
  expect(sent('rendered')).toHaveLength(1);
  expect(sent('scripts-needed')).toEqual([{ type: 'scripts-needed', scripts: [{ src: '/static/vendor/echarts.min.js', v: 'abc' }] }]);

  // The parent posts its text, which the frame runs (here, the library stands ready already).
  window.echarts = fakeEcharts;
  send({ type: 'scripts', texts: [''] });
  await expect.poll(() => sent('rendered')).toHaveLength(2);
  expect(text(page()?.querySelector('h2'))).toBe('Second');
  expect(page()?.querySelector('.pt-error')).toBeNull();
  expect(sent('scripts-needed')).toHaveLength(1);
});
