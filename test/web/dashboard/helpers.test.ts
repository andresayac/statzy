import { describe, expect, it } from 'vitest';
import { cleanLook } from '../../../src/shared/template';
import { lookWithoutDefaults } from '../../../src/dashboards/touch';
import type { DashboardFilter } from '../../../web/src/api';
import { t } from '../../../web/src/i18n';
import { filterSummary, filterValuesFrom, toParams, updatedText } from '../../../web/src/pages/dashboard/filters';
import { outlineOf } from '../../../web/src/pages/dashboard/outline';
import { frameWrapClass, own, skeletonPayload } from '../../../web/src/pages/dashboard/payload';
import { shownVersionOf, versionQuery } from '../../../web/src/pages/dashboard/useDashboardData';
import { areaColor, areasOf, forgetDashboard, moduleOf, recentDashboards, rememberDashboard, typing, userKey, setStorageUser, forgetStoredWork } from '../../../web/src/shell';
import { tabKey } from '../../../web/src/tabs';
import { selectionLabel } from '../../../web/src/pages/SelectionCard';
import { dashboard, pageData } from './fixtures';
import type { DashboardSummary } from '../../../web/src/api';

/** Small helpers of the dashboard page and the shell around it. */

describe('filters in the address', () => {
  it('reads the filters of an address, leaving out the page own parameters', () => {
    const values = filterValuesFrom(new URLSearchParams('period=last_7_days&brand=A&brand=B&version=draft&tab=t2&chat=c1&fresh=1&period.from=2026-11-01'));
    expect(values).toEqual({ period: 'last_7_days', brand: ['A', 'B'], 'period.from': '2026-11-01' });
    expect(filterValuesFrom(new URLSearchParams('brand=A&brand=B&brand=C'))).toEqual({ brand: ['A', 'B', 'C'] });
  });

  it('writes them back in the same shape', () => {
    expect(toParams({ period: 'this_month', brand: ['A', 'B'], empty: [] }).toString()).toBe('period=this_month&brand=A&brand=B');
    const round = new URLSearchParams('period=custom&period.from=2026-11-01&period.to=2026-11-30&brand=A%20%26%20B');
    expect(toParams(filterValuesFrom(round)).toString()).toBe(round.toString());
  });

  it('says when the data on screen was read', () => {
    expect(updatedText(pageData({ loaded_at: '2026-12-04T15:07:00Z' }), 'en-US')).toMatch(/^Data as of \d{2}:07/);
  });
});

describe('the outline of a page', () => {
  it('lists the blocks in order, named by their heading, with what they show, their width, tab and description', () => {
    const blocks = outlineOf(`
      <section data-block="intro"><h2>  Weekly
        sales </h2><p>Text</p></section>
      <section data-block="chart" data-width="half" data-tab="t2" data-description=" Sales per day. "><pt-bar-chart data="s"></pt-bar-chart></section>
      <section data-block="list" data-width="giant"><ul><li>a</li></ul></section>
      <section data-block="grid"><table><tr><td>1</td></tr></table></section>
      <section data-block="custom"><pt-funnel></pt-funnel></section>
      <div data-block="not-a-section"></div>
      <section><h2>No name</h2></section>`);
    expect(blocks).toEqual([
      { name: 'intro', label: 'Weekly sales', kind: 'Text', width: 'full', tab: null, description: null },
      { name: 'chart', label: 'chart', kind: 'Bar chart', width: 'half', tab: 't2', description: 'Sales per day.' },
      { name: 'list', label: 'list', kind: 'List', width: 'full', tab: null, description: null },
      { name: 'grid', label: 'grid', kind: 'Table', width: 'full', tab: null, description: null },
      { name: 'custom', label: 'custom', kind: 'Component', width: 'full', tab: null, description: null },
    ]);
  });

  it('names a block without a heading as the page shows it: its chart’s title, else its figures’ labels, not its id', () => {
    const blocks = outlineOf(`
      <section data-block="Revenue by day"><pt-line-chart data="d" title="Ingresos por día"></pt-line-chart></section>
      <section data-block="Summary"><div class="kpis"><pt-kpi label="Ingresos"></pt-kpi><pt-kpi label="Pedidos"></pt-kpi><pt-kpi label="Pedido medio"></pt-kpi><pt-kpi label="Devoluciones"></pt-kpi></div></section>`);
    expect(blocks.map((b) => b.label)).toEqual(['Ingresos por día', 'Ingresos, Pedidos, Pedido medio…']);
  });

  it('runs nothing in the markup it reads', () => {
    expect(outlineOf('<section data-block="x"><img src="nope" onerror="window.__ran = true"></section>')).toHaveLength(1);
    expect((window as { __ran?: boolean }).__ran).toBeUndefined();
  });
});

describe('what the frame is given', () => {
  it('draws placeholders from the page alone while the first data loads', () => {
    expect(skeletonPayload(dashboard({ doc: { look: { accent: 'blue' } } }), 'dark', 't2')).toEqual({
      html: dashboard().frame_html,
      data: {},
      filters: {},
      theme: 'dark',
      locale: 'en-US',
      language: 'en',
      tab: 't2',
      look: { accent: 'blue' },
      currency: 'USD',
      skeleton: true,
    });
    expect(skeletonPayload(dashboard(), 'light')).not.toHaveProperty('tab');
  });

  it('softens the page while data loads, and says when there is none', () => {
    expect(frameWrapClass(true, false)).toBe('frame-wrap is-waiting');
    expect(frameWrapClass(true, true)).toBe('frame-wrap is-refreshing');
    expect(frameWrapClass(false, true)).toBe('frame-wrap');
    expect(frameWrapClass(false, false)).toBe('frame-wrap is-empty');
  });

  it('reads a record the page wrote by its own names only', () => {
    expect(own({ sales: 1 }, 'sales')).toBe(1);
    expect(own({ sales: 1 }, 'constructor')).toBeUndefined();
    expect(own(undefined, 'sales')).toBeUndefined();
  });

  it('names the version a data request is for', () => {
    expect(versionQuery(dashboard())).toBe('draft');
    expect(versionQuery(dashboard({ version: { kind: 'published', number: 4 } }))).toBe('published');
    expect(versionQuery(dashboard({ version: { kind: 'history', number: 3 } }))).toBe('3');
    expect(shownVersionOf(dashboard({ version: { kind: 'draft', number: 7 } }))).toBe('draft:7');
    expect(shownVersionOf(null)).toBe('');
  });

  it('names a selection by what it is and what it shows', () => {
    const base = { node: 1, block: 'Totals', rows: [], sources: [], attributes: {}, path: [] };
    expect(selectionLabel({ ...base, tag: 'td', text: 'Beta' })).toBe('Cell «Beta»');
    expect(selectionLabel({ ...base, tag: 'pt-bar-chart', text: '' })).toBe('Bar chart · Totals');
    expect(selectionLabel({ ...base, tag: 'pt-bar-chart', text: '', point: { label: 'Mar' } })).toBe('Data point · Mar');
    expect(selectionLabel({ ...base, tag: 'constructor', text: 'x'.repeat(41) })).toBe('Element · Totals');
  });
});

describe('the shell', () => {
  it('keeps the dashboards opened lately per person and team, newest first, eight at most', () => {
    setStorageUser('ana@demo.com');
    for (let i = 0; i < 10; i++) rememberDashboard('demo/spain', `d${i}`, `Dashboard ${i}`);
    rememberDashboard('demo/spain', 'd3', 'Renamed');
    const recent = recentDashboards('demo/spain');
    expect(recent.map((r) => r.name)).toEqual(['d3', 'd9', 'd8', 'd7', 'd6', 'd5', 'd4', 'd2']);
    expect(recent[0]!.title).toBe('Renamed');
    expect(localStorage.getItem(userKey('recent', 'demo/spain'))).toContain('Renamed');
    // Another person on this browser sees their own.
    setStorageUser('eva@demo.com');
    expect(recentDashboards('demo/spain')).toEqual([]);
    setStorageUser('ana@demo.com');
    forgetDashboard('demo/spain', 'd3');
    expect(recentDashboards('demo/spain').map((r) => r.name)).not.toContain('d3');
    // Anything odd in storage is skipped.
    localStorage.setItem(userKey('recent', 'demo/odd'), JSON.stringify([{ name: 1 }, null, { name: 'ok', title: 'Ok', at: 'now' }]));
    expect(recentDashboards('demo/odd')).toEqual([{ name: 'ok', title: 'Ok', at: 'now' }]);
    localStorage.setItem(userKey('recent', 'demo/bad'), '{not json');
    expect(recentDashboards('demo/bad')).toEqual([]);
  });

  it('forgets what earlier versions kept for anyone, and the wizard drafts on signing out', () => {
    localStorage.setItem('recent:demo/spain', '[]');
    localStorage.setItem('workspace-tabs:demo/spain', '{}');
    localStorage.setItem(userKey('recent', 'demo/spain'), '[]');
    sessionStorage.setItem('create-wizard:1', '{}');
    forgetStoredWork(false);
    expect(localStorage.getItem('recent:demo/spain')).toBeNull();
    expect(localStorage.getItem('workspace-tabs:demo/spain')).toBeNull();
    expect(localStorage.getItem(userKey('recent', 'demo/spain'))).toBe('[]');
    expect(sessionStorage.getItem('create-wizard:1')).toBe('{}');
    forgetStoredWork(true);
    expect(sessionStorage.getItem('create-wizard:1')).toBeNull();
  });

  it('lists the areas that have dashboards, by name, with how many', () => {
    const d = (area: { id: string; name: string } | null) => ({ area }) as DashboardSummary;
    expect(areasOf([d({ id: 'b', name: 'Sales' }), d(null), d({ id: 'a', name: 'Marketing' }), d({ id: 'b', name: 'Sales' })])).toEqual([
      { id: 'a', name: 'Marketing', count: 1 },
      { id: 'b', name: 'Sales', count: 2 },
    ]);
    // The palette without its orange and red: an area is not a warning.
    expect([0, 1, 5, 6].map(areaColor)).toEqual(['var(--chart-1)', 'var(--chart-3)', 'var(--chart-7)', 'var(--chart-1)']);
  });

  it('gives each part of the app its tab and its look', () => {
    expect(['/d/sales%20board', '/d/100%', '/admin/team', '/new', '/analysis', '/files', '/security', '/', '/?area=ops', '/nope'].map(tabKey)).toEqual([
      'd:sales board',
      'd:100%',
      'admin',
      'new',
      'analysis',
      'files',
      'security',
      'home',
      'home',
      // An address that is no page has a tab of its own: it never takes over the library's.
      'page:/nope',
    ]);
    expect(moduleOf('/d/x').hue).toBe('var(--hue-dashboard)');
    expect(moduleOf('/admin/x').hue).toBe('var(--hue-settings)');
    expect(moduleOf('/').hue).toBe('var(--hue-home)');
    expect(moduleOf('/security').icon).not.toBe(moduleOf('/').icon);
    expect(moduleOf('/whatever').icon).not.toBe(moduleOf('/').icon);
  });

  it('leaves shortcuts alone while someone types', () => {
    const on = (el: HTMLElement) => typing({ target: el } as unknown as KeyboardEvent);
    expect(on(document.createElement('input'))).toBe(true);
    expect(on(document.createElement('textarea'))).toBe(true);
    expect(on(document.createElement('div'))).toBe(false);
  });
});

describe('what the filters are set to, in a line', () => {
  const filters = [
    { name: 'period', type: 'date_range', label: 'Period', default: 'last_30_days' },
    { name: 'channel', type: 'list', label: 'Channel', options: { data: 'channels', column: 'channel' } },
    { name: 'store', type: 'list', label: 'Store', default: ['North'], options: { data: 'stores', column: 'store' } },
    { name: 'q', type: 'search', label: 'Customer' },
  ] as unknown as DashboardFilter[];

  it('says each one: the period, the choices (all, a few, or how many) and a search only when there is one', () => {
    expect(filterSummary(filters, {}, null, 'en-US')).toBe(`${t('filter.last_30_days')} · Channel: ${t('filter.all')} · Store: North`);
    expect(filterSummary(filters, { period: 'custom', 'period.from': '2026-12-01', 'period.to': '2026-12-07', channel: ['App', 'Web', 'Shop'], store: '', q: 'acme' }, null, 'en-US')).toBe(
      `${t('filter.range', { from: 'Dec 1', to: 'Dec 7' })} · Channel: ${t('filter.picked', { n: 3 })} · Store: ${t('filter.all')} · Customer: «acme»`,
    );
  });
});

describe('the width of a dashboard', () => {
  it('is the whole window unless it says fixed, and the default is not written down', () => {
    expect(cleanLook({ width: 'fixed' })).toEqual({ width: 'fixed' });
    expect(cleanLook({ width: 'huge' })).toEqual({});
    expect(lookWithoutDefaults({ width: 'full' })).toBeUndefined();
    expect(lookWithoutDefaults({ width: 'fixed', density: 'compact' })).toEqual({ density: 'compact', width: 'fixed' });
  });
});
