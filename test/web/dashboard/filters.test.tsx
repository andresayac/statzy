import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { DashboardData, DashboardFilter, FilterValues } from '../../../web/src/api';
import { t } from '../../../web/src/i18n';
import {
  clickedFilters,
  dataValues,
  DateRangeFilter,
  FilterBar,
  filterSummary,
  filterValuesFrom,
  followers,
  ListFilter,
  NumberRangeFilter,
  ParameterFilter,
  parameterValues,
  SearchFilter,
  toParams,
} from '../../../web/src/pages/dashboard/filters';
import { pageData } from './fixtures';

/** The filters above a dashboard: chips from a data source, and date ranges. */

type ListDef = Extract<DashboardFilter, { type: 'list' }>;
const brand: ListDef = { name: 'brand', type: 'list', label: 'Brand', options: { data: 'brands', column: 'brand', count: 'n' } };

const brands = (rows: unknown[][]): DashboardData =>
  pageData({
    data: {
      brands: {
        columns: [
          { name: 'brand', type: 'String' },
          { name: 'n', type: 'UInt64' },
        ],
        rows,
        truncated: false,
      },
    },
  });

function list(values: FilterValues, data: DashboardData | null, filter: ListDef = brand) {
  const onChange = vi.fn<(next: FilterValues) => void>();
  const view = render(<ListFilter filter={filter} values={values} data={data} locale="en-US" onChange={onChange} />);
  const chips = () => Array.from(view.container.querySelectorAll('button')).map((b) => [b.textContent, b.getAttribute('aria-pressed')]);
  const rerender = (v: FilterValues, d: DashboardData | null) => view.rerender(<ListFilter filter={filter} values={v} data={d} locale="en-US" onChange={onChange} />);
  return { onChange, chips, rerender };
}

describe('ListFilter', () => {
  it('of one choice (multiple: false), replaces the choice instead of adding to it', () => {
    const single: ListDef = { ...brand, multiple: false };
    const { onChange } = list({ brand: ['North'] }, brands([['North', 3], ['South', 2]]), single);
    fireEvent.click(screen.getByRole('button', { name: /South/ }));
    expect(onChange).toHaveBeenLastCalledWith({ brand: ['South'] });
    // The one chosen, clicked again: all again.
    fireEvent.click(screen.getByRole('button', { name: /North/ }));
    expect(onChange).toHaveBeenLastCalledWith({});
  });

  it('of one choice among many, closes its panel on the choice', () => {
    const single: ListDef = { ...brand, multiple: false };
    const { onChange } = list({}, brands(Array.from({ length: 19 }, (_, i) => [`Queue ${i + 1}`, 100 - i])), single);
    fireEvent.click(screen.getByRole('button', { name: `Brand: ${t('filter.all')}` }));
    fireEvent.click(screen.getByRole('button', { name: /Queue 7/ }));
    expect(onChange).toHaveBeenLastCalledWith({ brand: ['Queue 7'] });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('with many choices, is a button that says what is chosen and opens a panel to find and check them', () => {
    const many = brands(Array.from({ length: 19 }, (_, i) => [`Queue ${i + 1}`, 100 - i]));
    const { onChange, rerender } = list({}, many);
    // No rows of chips: one button, named by the filter and what is chosen.
    expect(screen.queryByRole('button', { name: 'Queue 1' })).toBeNull();
    const button = screen.getByRole('button', { name: `Brand: ${t('filter.all')}` });
    fireEvent.click(button);
    const panel = screen.getByRole('dialog');
    expect(panel.querySelectorAll('.list-menu-item')).toHaveLength(20);
    // Finding narrows the choices; checking one chooses it.
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'queue 1' } });
    expect(Array.from(panel.querySelectorAll('.list-menu-value')).map((e) => e.textContent)).toEqual([
      t('filter.all'),
      'Queue 1',
      'Queue 10',
      'Queue 11',
      'Queue 12',
      'Queue 13',
      'Queue 14',
      'Queue 15',
      'Queue 16',
      'Queue 17',
      'Queue 18',
      'Queue 19',
    ]);
    fireEvent.click(screen.getByRole('button', { name: /^Queue 12/ }));
    expect(onChange).toHaveBeenLastCalledWith({ brand: ['Queue 12'] });
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'nothing like it' } });
    expect(screen.getByText(t('filter.noMatch'))).toBeTruthy();
    // The button says the one chosen, or how many.
    rerender({ brand: ['Queue 2'] }, many);
    expect(screen.getByRole('button', { name: 'Brand: Queue 2' })).toBeTruthy();
    rerender({ brand: ['Queue 2', 'Queue 3'] }, many);
    expect(screen.getByRole('button', { name: `Brand: ${t('filter.picked', { n: 2 })}` })).toBeTruthy();
  });

  it('finds a choice whatever its accents or case', () => {
    const cities = brands([...Array.from({ length: 17 }, (_, i) => [`Town ${i + 1}`, 1]), ['Bogotá', 9], ['Medellín', 8]]);
    list({}, cities);
    fireEvent.click(screen.getByRole('button', { name: `Brand: ${t('filter.all')}` }));
    const panel = screen.getByRole('dialog');
    const shown = () => Array.from(panel.querySelectorAll('.list-menu-value')).map((e) => e.textContent);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'bogota' } });
    expect(shown()).toEqual([t('filter.all'), 'Bogotá']);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'MEDELLIN' } });
    expect(shown()).toEqual([t('filter.all'), 'Medellín']);
  });

  it('offers each value of its source once, with how many it counts', () => {
    const { chips } = list({}, brands([['Acme', 1200], ['Beta', 3], ['Acme', 34], [null, 5], ['', 1], ['Gamma', 'n/a']]));
    expect(chips()).toEqual([
      [t('filter.all'), 'true'],
      ['Acme1,234', 'false'],
      ['Beta3', 'false'],
      ['Gamma', 'false'],
    ]);
  });

  it('picks and drops values, and All drops them all', () => {
    const { onChange } = list({ period: 'this_month', brand: ['Beta'] }, brands([['Acme', 1], ['Beta', 2]]));
    fireEvent.click(screen.getByRole('button', { name: 'Acme' }));
    expect(onChange).toHaveBeenLastCalledWith({ period: 'this_month', brand: ['Beta', 'Acme'] });
    fireEvent.click(screen.getByRole('button', { name: 'Beta' }));
    expect(onChange).toHaveBeenLastCalledWith({ period: 'this_month' });
    fireEvent.click(screen.getByRole('button', { name: t('filter.all') }));
    expect(onChange).toHaveBeenLastCalledWith({ period: 'this_month' });
  });

  it('opens on its default choices; All is then written down, so the page does not go back to the default', () => {
    const withDefault: ListDef = { ...brand, default: ['Acme'] };
    const { onChange, chips, rerender } = list({ period: 'this_month' }, brands([['Acme', 1], ['Beta', 2]]), withDefault);
    expect(chips()).toEqual([
      [t('filter.all'), 'false'],
      ['Acme', 'true'],
      ['Beta', 'false'],
    ]);
    fireEvent.click(screen.getByRole('button', { name: t('filter.all') }));
    expect(onChange).toHaveBeenLastCalledWith({ period: 'this_month', brand: '' });
    // All, picked on purpose: nothing pressed but All.
    rerender({ period: 'this_month', brand: '' }, brands([['Acme', 1], ['Beta', 2]]));
    expect(chips()).toEqual([
      [t('filter.all'), 'true'],
      ['Acme1', 'false'],
      ['Beta2', 'false'],
    ]);
    // Dropping the last choice is All too, not the default again.
    rerender({ brand: ['Beta'] }, brands([['Acme', 1], ['Beta', 2]]));
    fireEvent.click(screen.getByRole('button', { name: 'Beta' }));
    expect(onChange).toHaveBeenLastCalledWith({ brand: '' });
  });

  it('keeps "all, on purpose" in the address, and reads it back', () => {
    const params = toParams({ brand: '', region: ['North', 'South'], period: 'this_month' });
    expect(params.toString()).toBe('brand=&region=North&region=South&period=this_month');
    expect(filterValuesFrom(params)).toEqual({ brand: '', region: ['North', 'South'], period: 'this_month' });
  });

  it('leaves the page’s own options out of the filters: version, tab, an embed’s theme and language…', () => {
    const params = new URLSearchParams('version=draft&tab=google&chat=c1&comments=t1&theme=dark&lang=es&title=0&filters=0&brand=Acme');
    expect(filterValuesFrom(params)).toEqual({ brand: 'Acme' });
  });

  it('keeps offering every value after one is picked, though the source then shows only that one', () => {
    const { chips, rerender } = list({}, brands([['Acme', 1], ['Beta', 2]]));
    rerender({ brand: 'Beta' }, brands([['Beta', 2]]));
    // Counts are of the whole list: they are hidden while a value is picked.
    expect(chips()).toEqual([
      [t('filter.all'), 'false'],
      ['Acme', 'false'],
      ['Beta', 'true'],
    ]);
  });

  it('shows a value picked from a link even when the data does not have it', () => {
    const { chips } = list({ brand: ['Zeta'] }, brands([['Acme', 1]]));
    expect(chips().map((c) => c[0])).toEqual([t('filter.all'), 'Acme', 'Zeta']);
    const broken = list({ brand: ['Zeta'] }, pageData({ data: { brands: { error: 'Query failed' } } }), { ...brand, options: { data: 'constructor', column: 'brand' } });
    expect(broken.chips().map((c) => c[0])).toEqual([t('filter.all'), 'Zeta']);
  });
});

describe('DateRangeFilter', () => {
  const period: Extract<DashboardFilter, { type: 'date_range' }> = { name: 'period', type: 'date_range', label: 'Period', default: 'last_7_days' };
  const resolved = { from: '2026-11-01', to: '2026-11-30' };

  function range(values: FilterValues, filter = period) {
    const onChange = vi.fn<(next: FilterValues) => void>();
    render(<DateRangeFilter filter={filter} values={values} resolved={resolved} locale="en-US" onChange={onChange} />);
    return onChange;
  }
  const preset = () => (screen.getByRole('combobox') as HTMLSelectElement).value;

  it('starts from the address, else the filter default, else the last 30 days, and shows the dates it covers', () => {
    range({ period: 'this_month' });
    expect(preset()).toBe('this_month');
    expect(screen.getByText(t('filter.range', { from: 'Nov 1, 2026', to: 'Nov 30, 2026' }))).toBeTruthy();
  });

  it('defaults as the page says', () => {
    range({});
    expect(preset()).toBe('last_7_days');
  });

  it('defaults to the last 30 days when the page says nothing', () => {
    range({}, { name: 'period', type: 'date_range' });
    expect(preset()).toBe('last_30_days');
  });

  it('turns a preset into custom dates that start from the range on screen, and back', () => {
    const onChange = range({ period: 'this_month', brand: 'A' });
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'custom' } });
    expect(onChange).toHaveBeenLastCalledWith({ period: 'custom', 'period.from': '2026-11-01', 'period.to': '2026-11-30', brand: 'A' });
  });

  it('changes one end of custom dates, and drops them for a preset', () => {
    const onChange = range({ period: 'custom', 'period.from': '2026-10-01', 'period.to': '2026-10-31' });
    const [from, to] = Array.from(document.querySelectorAll<HTMLInputElement>('input[type="date"]'));
    expect([from!.value, to!.value]).toEqual(['2026-10-01', '2026-10-31']);
    fireEvent.change(to!, { target: { value: '2026-10-15' } });
    expect(onChange).toHaveBeenLastCalledWith({ period: 'custom', 'period.from': '2026-10-01', 'period.to': '2026-10-15' });
    fireEvent.change(from!, { target: { value: '' } });
    expect(onChange).toHaveBeenLastCalledWith({ period: 'custom', 'period.to': '2026-10-31' });
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'yesterday' } });
    expect(onChange).toHaveBeenLastCalledWith({ period: 'yesterday' });
  });
});

describe('filters that follow others', () => {
  const city: ListDef = { name: 'city', type: 'list', label: 'City', options: { data: 'cities', column: 'brand' } };
  const cities = (rows: unknown[][]): DashboardData =>
    pageData({ data: { cities: { columns: [{ name: 'brand', type: 'String' }], rows, truncated: false } } });

  it('follow the choices they have now, and mark a choice that no longer is one', () => {
    const onChange = vi.fn<(next: FilterValues) => void>();
    const view = render(<ListFilter filter={city} values={{ city: ['Madrid'] }} data={cities([['Madrid'], ['Bilbao']])} locale="en-US" onChange={onChange} follows />);
    // Another country is chosen: Madrid is not among its cities.
    view.rerender(<ListFilter filter={city} values={{ city: ['Madrid'] }} data={cities([['Bogotá'], ['Cali']])} locale="en-US" onChange={onChange} follows />);
    const names = Array.from(view.container.querySelectorAll('button')).map((b) => b.textContent);
    expect(names).toEqual([t('filter.all'), 'Bogotá', 'Cali', 'Madrid']);
    const madrid = screen.getByRole('button', { name: 'Madrid' });
    expect(madrid.classList.contains('stale')).toBe(true);
    expect(madrid.title).toBe(t('filter.stale'));
  });

  it('are cleared when a filter they follow changes, and those that follow them too', () => {
    expect([...followers(['country'], { city: ['country'], district: ['city'], store: ['brand'] })]).toEqual(['city', 'district']);
    const onChange = vi.fn<(next: FilterValues) => void>();
    const filters: DashboardFilter[] = [
      { name: 'country', type: 'list', label: 'Country', options: { data: 'cities', column: 'brand' } },
      city,
    ];
    render(
      <FilterBar
        filters={filters}
        values={{ country: ['ES'], city: ['Madrid'], period: 'this_month' }}
        data={cities([['ES'], ['CO']])}
        locale="en-US"
        onChange={onChange}
        sources={{}}
        status=""
        loading={false}
        onCsv={() => undefined}
        onImage={() => undefined}
        imageBusy={false}
        deps={{ city: ['country'] }}
      />,
    );
    fireEvent.click(screen.getAllByRole('button', { name: 'CO' })[0]!);
    expect(onChange).toHaveBeenLastCalledWith({ country: ['ES', 'CO'], period: 'this_month' });
  });
});

describe('SearchFilter', () => {
  const q: Extract<DashboardFilter, { type: 'search' }> = { name: 'q', type: 'search', label: 'Customer', placeholder: 'Name or order' };

  it('sends what is typed once typing pauses, and clears it when emptied', () => {
    vi.useFakeTimers();
    try {
      const onChange = vi.fn<(next: FilterValues) => void>();
      const view = render(<SearchFilter filter={q} values={{ period: 'this_month' }} onChange={onChange} />);
      const box = screen.getByRole('searchbox', { name: 'Customer' }) as HTMLInputElement;
      expect(box.placeholder).toBe('Name or order');
      fireEvent.change(box, { target: { value: 'fib' } });
      fireEvent.change(box, { target: { value: 'fiber ' } });
      expect(onChange).not.toHaveBeenCalled();
      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onChange).toHaveBeenLastCalledWith({ period: 'this_month', q: 'fiber' });
      view.rerender(<SearchFilter filter={q} values={{ period: 'this_month', q: 'fiber' }} onChange={onChange} />);
      fireEvent.change(box, { target: { value: '' } });
      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(onChange).toHaveBeenLastCalledWith({ period: 'this_month' });
      // Set from outside (a link), the box shows it.
      view.rerender(<SearchFilter filter={q} values={{ q: 'acme' }} onChange={onChange} />);
      expect(box.value).toBe('acme');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('ParameterFilter', () => {
  const growth: Extract<DashboardFilter, { type: 'parameter' }> = { name: 'growth', type: 'parameter', label: 'Growth', default: 5, min: 0, max: 30, step: 0.5, unit: '%' };

  it('moves with a slider or a typed number, kept between min and max, and leaves the address at its default', () => {
    vi.useFakeTimers();
    try {
      const onChange = vi.fn<(next: FilterValues) => void>();
      const view = render(<ParameterFilter filter={growth} values={{ period: 'this_month' }} locale="en-US" onChange={onChange} />);
      const slider = screen.getByRole('slider', { name: 'Growth' }) as HTMLInputElement;
      const box = screen.getByRole('spinbutton', { name: 'Growth' }) as HTMLInputElement;
      expect(box.value).toBe('5');
      expect(slider.value).toBe('5');
      fireEvent.change(slider, { target: { value: '7.5' } });
      fireEvent.change(slider, { target: { value: '8' } });
      expect(box.value).toBe('8');
      expect(onChange).not.toHaveBeenCalled();
      act(() => {
        vi.advanceTimersByTime(200);
      });
      // Once the slider rests: one change.
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onChange).toHaveBeenLastCalledWith({ period: 'this_month', growth: '8' });
      view.rerender(<ParameterFilter filter={growth} values={{ period: 'this_month', growth: '8' }} locale="en-US" onChange={onChange} />);
      fireEvent.change(box, { target: { value: '90' } });
      act(() => {
        vi.advanceTimersByTime(200);
      });
      expect(onChange).toHaveBeenLastCalledWith({ period: 'this_month', growth: '30' });
      view.rerender(<ParameterFilter filter={growth} values={{ period: 'this_month', growth: '30' }} locale="en-US" onChange={onChange} />);
      // Half typed (empty), nothing is sent; leaving the box puts the value back.
      fireEvent.change(box, { target: { value: '' } });
      act(() => {
        vi.advanceTimersByTime(200);
      });
      expect(onChange).toHaveBeenCalledTimes(2);
      fireEvent.blur(box);
      expect(box.value).toBe('30');
      fireEvent.change(box, { target: { value: '5' } });
      act(() => {
        vi.advanceTimersByTime(200);
      });
      expect(onChange).toHaveBeenLastCalledWith({ period: 'this_month' });
      // Set from outside (a link, a saved view), it shows it.
      view.rerender(<ParameterFilter filter={growth} values={{ growth: '12.5' }} locale="en-US" onChange={onChange} />);
      expect(box.value).toBe('12.5');
    } finally {
      vi.useRealTimers();
    }
  });

  it('is a box alone without both a min and a max', () => {
    render(<ParameterFilter filter={{ name: 'price', type: 'parameter', label: 'Price', default: 20 }} values={{}} locale="en-US" onChange={() => undefined} />);
    expect(screen.queryByRole('slider')).toBeNull();
    expect((screen.getByRole('spinbutton', { name: 'Price' }) as HTMLInputElement).value).toBe('20');
  });

  it('stays out of data requests, and goes to the frame as numbers', () => {
    const filters: DashboardFilter[] = [growth, { name: 'q', type: 'search' }];
    expect(dataValues({ growth: '8', q: 'acme' }, filters)).toEqual({ q: 'acme' });
    expect(dataValues({ q: 'acme' }, [{ name: 'q', type: 'search' }])).toEqual({ q: 'acme' });
    expect(parameterValues({ growth: '8', q: 'acme' }, filters)).toEqual({ growth: 8 });
    expect(parameterValues({}, filters)).toEqual({ growth: 5 });
    expect(parameterValues({ growth: 'many' }, filters)).toEqual({ growth: 5 });
  });

  it('is set by a click in the page to a number, and said in the line of filters', () => {
    expect(clickedFilters([growth], { growth: '12' })).toEqual({ growth: '12' });
    expect(clickedFilters([growth], { growth: '400' })).toEqual({ growth: '30' });
    expect(clickedFilters([growth], { growth: 'Acme' })).toEqual({});
    expect(filterSummary([growth], { growth: '12.5' }, null, 'es-ES')).toBe('Growth: 12,5%');
    expect(filterSummary([{ ...growth, unit: 'agents' }], {}, null, 'en-US')).toBe('Growth: 5\u00a0agents');
  });
});

describe('NumberRangeFilter', () => {
  const amount: Extract<DashboardFilter, { type: 'number_range' }> = { name: 'amount', type: 'number_range', label: 'Amount', min: 0, max: 5000, unit: '€' };

  it('sends each end once typing pauses, kept within its limits, and leaves an empty end open', () => {
    vi.useFakeTimers();
    try {
      const onChange = vi.fn<(next: FilterValues) => void>();
      const view = render(<NumberRangeFilter filter={amount} values={{ period: 'this_month' }} onChange={onChange} />);
      expect(screen.getByRole('group', { name: 'Amount' })).toBeTruthy();
      const from = screen.getByRole('spinbutton', { name: 'Amount: From' }) as HTMLInputElement;
      const to = screen.getByRole('spinbutton', { name: 'Amount: To' }) as HTMLInputElement;
      expect([from.placeholder, to.placeholder]).toEqual(['0', '5000']);
      fireEvent.change(from, { target: { value: '10' } });
      fireEvent.change(to, { target: { value: '9000' } });
      expect(onChange).not.toHaveBeenCalled();
      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onChange).toHaveBeenLastCalledWith({ period: 'this_month', 'amount.from': '10', 'amount.to': '5000' });
      view.rerender(<NumberRangeFilter filter={amount} values={{ period: 'this_month', 'amount.from': '10', 'amount.to': '5000' }} onChange={onChange} />);
      // Leaving the box shows the end as it was sent.
      fireEvent.blur(to);
      expect(to.value).toBe('5000');
      expect(onChange).toHaveBeenCalledTimes(1);
      // Emptied, that end is open.
      fireEvent.change(from, { target: { value: '' } });
      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(onChange).toHaveBeenLastCalledWith({ period: 'this_month', 'amount.to': '5000' });
      // Set from outside (a saved view), the boxes show it.
      view.rerender(<NumberRangeFilter filter={amount} values={{ 'amount.from': '25' }} onChange={onChange} />);
      expect([from.value, to.value]).toEqual(['25', '']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('is said in the line of filters, and a click in the page never sets it', () => {
    expect(filterSummary([amount], { 'amount.from': '10', 'amount.to': '20' }, null, 'en-US')).toBe('Amount: 10–20\u00a0€');
    expect(filterSummary([amount], { 'amount.from': '1500' }, null, 'es-ES')).toBe('Amount: ≥ 1500\u00a0€');
    expect(filterSummary([{ ...amount, unit: '%' }], { 'amount.to': '7' }, null, 'en-US')).toBe('Amount: ≤ 7%');
    expect(filterSummary([amount], {}, null, 'en-US')).toBe('');
    expect(clickedFilters([amount], { amount: '2026-12-01' })).toEqual({});
  });
});
