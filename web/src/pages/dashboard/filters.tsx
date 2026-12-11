import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Check, ChevronDown, RefreshCw, Search, SlidersHorizontal } from 'lucide-react';
import type { DashboardData, DashboardFilter, FilterValues } from '../../api';
import { DATE_PRESETS, isReservedQueryName } from '../../../../src/shared/template';
import { numberRange, parameterValue, stepDecimals } from '../../../../src/shared/parameter';
import { t, type MessageKey } from '../../i18n';
import { matches } from '../../lib/text';
import { Icon, Popover } from '../../ui';
import { ExportMenu } from '../exportPage';
import { own } from './payload';

const PRESETS = DATE_PRESETS;

type DateFilter = Extract<DashboardFilter, { type: 'date_range' }>;
type ListFilterDef = Extract<DashboardFilter, { type: 'list' }>;
type SearchFilterDef = Extract<DashboardFilter, { type: 'search' }>;
type ParameterFilterDef = Extract<DashboardFilter, { type: 'parameter' }>;
type NumberRangeDef = Extract<DashboardFilter, { type: 'number_range' }>;

/** How long a search waits for typing to pause before asking for data. */
const SEARCH_DELAY = 400;
/** How long a what-if parameter waits for the slider to rest before the page is drawn again with it. */
const PARAMETER_DELAY = 120;

/**
 * The values a data request sends: the page's filters but its what-if parameters, which never reach a query. Moving
 * one draws the page again with the data it has.
 */
export function dataValues(values: FilterValues, filters: readonly DashboardFilter[] | undefined): FilterValues {
  const parameters = (filters ?? []).filter((f) => f.type === 'parameter');
  if (!parameters.length) return values;
  const out = { ...values };
  for (const f of parameters) delete out[f.name];
  return out;
}

/** Each what-if parameter of the page at the value the address gives it (or its default), for the frame. */
export function parameterValues(values: FilterValues, filters: readonly DashboardFilter[] | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  for (const f of filters ?? []) if (f.type === 'parameter') out[f.name] = parameterValue(f, Object.hasOwn(values, f.name) ? values[f.name] : undefined);
  return out;
}

/**
 * The filters that follow a changed one, and those that follow them: their
 * choices were read for the old value, so they are cleared with it.
 */
export function followers(changed: string[], deps: Record<string, string[]> | undefined): Set<string> {
  const out = new Set<string>();
  if (!deps) return out;
  const queue = [...changed];
  while (queue.length) {
    const name = queue.shift()!;
    for (const [child, parents] of Object.entries(deps)) {
      if (parents.includes(name) && !out.has(child)) {
        out.add(child);
        queue.push(child);
      }
    }
  }
  return out;
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const many = (v: string | string[] | undefined) => (Array.isArray(v) ? v : v ? [v] : []);

/** The filters an address carries: every parameter but the page's own (version, tab, conversation, an embed's options…). */
export function filterValuesFrom(query: URLSearchParams): FilterValues {
  const out: FilterValues = {};
  for (const [k, v] of query) {
    if (isReservedQueryName(k)) continue;
    const prev = out[k];
    out[k] = prev === undefined ? v : [...many(prev), v];
  }
  return out;
}

export function toParams(values: FilterValues): URLSearchParams {
  const params = new URLSearchParams();
  // An empty value stays in the address: a list with a default reads it as "all", picked on purpose.
  for (const [k, v] of Object.entries(values)) for (const item of v === '' ? [''] : many(v)) params.append(k, item);
  return params;
}

/**
 * The filter values a click in the page asks for, in each filter's own form: a list gets that one choice, a search
 * that text, a date range that day. Filters the page does not have, and a date range given something else, are left out.
 */
export function clickedFilters(filters: readonly DashboardFilter[] | undefined, asked: Record<string, string>): FilterValues {
  const out: FilterValues = {};
  for (const [name, value] of Object.entries(asked)) {
    const f = (filters ?? []).find((x) => x.name === name);
    if (!f) continue;
    if (f.type === 'list') out[name] = [value];
    else if (f.type === 'search') out[name] = value;
    else if (f.type === 'parameter') {
      if (value.trim() !== '' && Number.isFinite(Number(value))) out[name] = String(parameterValue(f, value));
    }
    else if (f.type === 'date_range' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
      out[name] = 'custom';
      out[`${name}.from`] = value;
      out[`${name}.to`] = value;
    }
  }
  return out;
}

/** When the data on screen was read, as the bar above the page says it. */
export function updatedText(data: DashboardData, locale: string): string {
  const time = new Date(data.loaded_at).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', ...(data.refresh_seconds ? { second: '2-digit' } : {}) });
  // Live data says how often it is read again.
  return data.refresh_seconds ? t('dash.updatedLive', { time, n: data.refresh_seconds }) : t('dash.updated', { time });
}

/**
 * What the filters are set to, in a line ("Last 30 days · Channel: All"): said where the filters themselves do not
 * fit (a phone), so what the page shows is never a guess.
 */
export function filterSummary(filters: readonly DashboardFilter[], values: FilterValues, data: DashboardData | null, locale: string): string {
  const fmt = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' });
  const day = (d: string | undefined) => (d ? fmt.format(new Date(`${d}T00:00:00Z`)) : '…');
  return filters
    .map((f) => {
      const label = f.label ?? f.name;
      if (f.type === 'date_range') {
        const preset = one(values[f.name]) ?? f.default ?? 'last_30_days';
        if (preset !== 'custom') return t(`filter.${preset}` as MessageKey);
        const resolved = data?.filters[f.name];
        const range = resolved && typeof resolved === 'object' && !Array.isArray(resolved) && 'preset' in resolved ? resolved : undefined;
        return t('filter.range', { from: day(one(values[`${f.name}.from`]) ?? range?.from), to: day(one(values[`${f.name}.to`]) ?? range?.to) });
      }
      if (f.type === 'search') {
        const text = one(values[f.name])?.trim();
        return text ? `${label}: «${text}»` : '';
      }
      if (f.type === 'parameter') return `${label}: ${parameterText(f, parameterValue(f, values[f.name]), locale)}`;
      if (f.type === 'number_range') {
        const range = numberRange(f, values[`${f.name}.from`], values[`${f.name}.to`]);
        const num = (n: number) => new Intl.NumberFormat(locale, { maximumFractionDigits: 6 }).format(n);
        const unit = f.unit ? `${f.unit === '%' ? '' : '\u00a0'}${f.unit}` : '';
        if (range.from !== null && range.to !== null) return `${label}: ${num(range.from)}–${num(range.to)}${unit}`;
        if (range.from !== null) return `${label}: ≥ ${num(range.from)}${unit}`;
        if (range.to !== null) return `${label}: ≤ ${num(range.to)}${unit}`;
        return '';
      }
      const given = Object.hasOwn(values, f.name) ? values[f.name] : undefined;
      const selected = given === undefined ? (f.default ?? []) : many(given);
      const chosen = selected.length === 0 ? t('filter.all') : selected.length <= 2 ? selected.join(', ') : t('filter.picked', { n: selected.length });
      return `${label}: ${chosen}`;
    })
    .filter(Boolean)
    .join(' · ');
}

/** Past this many choices a list is a menu with a search box, not rows of chips (19 queues took five rows). */
export const CHIPS_AT_MOST = 8;

/** Multi-select chips, or a menu when there are many choices. The choices come from a data source of the dashboard. */
export function ListFilter(props: {
  filter: ListFilterDef;
  values: FilterValues;
  data: DashboardData | null;
  locale: string;
  onChange: (next: FilterValues) => void;
  follows?: boolean | undefined;
}) {
  const { filter, values, data, locale, onChange } = props;
  const given = Object.hasOwn(values, filter.name) ? values[filter.name] : undefined;
  // Not chosen yet: the page's default choices (none: all). Chosen empty: all, on purpose.
  const selected = given === undefined ? (filter.default ?? []) : many(given);
  const hasDefault = Boolean(filter.default?.length);
  const choose = (next: string[]) => {
    const out = { ...values };
    if (next.length) out[filter.name] = next;
    // With a default, all is written down: left out, the page would go back to the default.
    else if (hasDefault) out[filter.name] = '';
    else delete out[filter.name];
    onChange(out);
  };
  /** Its choices follow other filters: a choice made earlier may no longer be one. */
  const follows = props.follows ?? false;
  // Choices seen while nothing was selected, so they stay visible after choosing one
  // (the source may be filtered by this same filter, and then shows only what is chosen).
  const remembered = useRef<{ value: string; count?: number }[]>([]);
  const source = own(data?.data, filter.options.data);
  let read: { value: string; count?: number }[] = [];
  if (source && !('error' in source)) {
    const vi = source.columns.findIndex((c) => c.name === filter.options.column);
    const ci = filter.options.count ? source.columns.findIndex((c) => c.name === filter.options.count) : -1;
    const seen = new Map<string, number | undefined>();
    for (const row of source.rows) {
      const v = row[vi];
      if (v === null || v === undefined || v === '') continue;
      const key = String(v);
      const n = ci >= 0 ? Number(row[ci]) : undefined;
      seen.set(key, n === undefined || Number.isNaN(n) ? seen.get(key) : (seen.get(key) ?? 0) + n);
    }
    read = [...seen.entries()].map(([value, count]) => (count === undefined ? { value } : { value, count }));
    // Choices that follow other filters change with them: what was seen before is not kept.
    if (selected.length === 0 || follows) remembered.current = read;
  }
  // A page opened with a choice made (from a link, a restored tab) has not seen the whole list yet: it shows what
  // the data has now, and whatever is chosen is always there to be unchosen.
  const known = remembered.current.length ? remembered.current : read;
  // A choice no longer among them (the country it was in is no longer chosen) is left out by the server.
  const complete = Boolean(source && !('error' in source) && !source.truncated);
  const stale = (value: string) => follows && complete && !read.some((o) => o.value === value);
  const choices = [...known, ...selected.filter((v) => !known.some((o) => o.value === v)).map((value) => ({ value }))];
  const fmt = new Intl.NumberFormat(locale);
  // Unique in the document: dashboards kept open in other tabs have filters of the same name.
  const labelId = useId();
  /** One choice at a time (multiple: false): picking another replaces it; picking it again goes back to all. */
  const single = filter.multiple === false;
  const toggle = (value: string) =>
    choose(selected.includes(value) ? selected.filter((v) => v !== value) : single ? [value] : [...selected, value]);
  if (choices.length > CHIPS_AT_MOST) {
    return (
      <div className="filter list-filter">
        <span className="filter-label" id={labelId}>
          {filter.label ?? filter.name}
        </span>
        <ListMenu
          labelId={labelId}
          name={filter.label ?? filter.name}
          choices={choices}
          selected={selected}
          stale={stale}
          format={(n) => fmt.format(n)}
          onToggle={toggle}
          onAll={() => choose([])}
          single={single}
        />
      </div>
    );
  }
  return (
    <div className="filter list-filter">
      <span className="filter-label" id={labelId}>
        {filter.label ?? filter.name}
      </span>
      {/* The chips are one group named by the filter, so a screen reader says "Channel" before "All, pressed". */}
      <div className="chips" role="group" aria-labelledby={labelId}>
        <button
          type="button"
          className={`chip-btn${selected.length === 0 ? ' on' : ''}`}
          aria-pressed={selected.length === 0}
          onClick={() => choose([])}
        >
          {t('filter.all')}
        </button>
        {choices.map((o: { value: string; count?: number }) => (
          <button
            key={o.value}
            type="button"
            className={`chip-btn${selected.includes(o.value) ? ' on' : ''}${stale(o.value) ? ' stale' : ''}`}
            aria-pressed={selected.includes(o.value)}
            title={stale(o.value) ? t('filter.stale') : undefined}
            onClick={() => toggle(o.value)}
          >
            {o.value}
            {o.count !== undefined && selected.length === 0 && <span className="chip-count">{fmt.format(o.count)}</span>}
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * A list of many choices: a button that says what is chosen ("All", the one value, "3 chosen") and opens
 * a panel with a box to find a choice, All, and a check box for each, with its count.
 */
function ListMenu(props: {
  labelId: string;
  name: string;
  choices: { value: string; count?: number }[];
  selected: string[];
  stale: (value: string) => boolean;
  format: (n: number) => string;
  onToggle: (value: string) => void;
  onAll: () => void;
  /** One choice at a time: the panel closes on it. */
  single?: boolean | undefined;
}) {
  const { choices, selected } = props;
  const [find, setFind] = useState('');
  // Accents and case aside, as every search of the app: "bogota" finds Bogotá.
  const shown = useMemo(() => (find.trim() ? choices.filter((o) => matches(o.value, find)) : choices), [choices, find]);
  const summary = selected.length === 0 ? t('filter.all') : selected.length === 1 ? selected[0]! : t('filter.picked', { n: selected.length });
  return (
    <Popover
      role="dialog"
      align="start"
      className={`chip-btn list-menu-btn${selected.length ? ' on' : ''}`}
      ariaLabel={`${props.name}: ${summary}`}
      panelClass="list-menu"
      label={
        <>
          <span className="list-menu-summary">{summary}</span>
          <Icon icon={ChevronDown} />
        </>
      }
    >
      {(close) => (
        <>
          <label className="search-field list-menu-find">
            <Icon icon={Search} />
            <span className="sr-only">{t('filter.find')}</span>
            <input type="search" value={find} placeholder={t('filter.find')} onChange={(e) => setFind(e.target.value)} />
          </label>
          <div className="list-menu-items" role="group" aria-labelledby={props.labelId}>
            <button type="button" className="list-menu-item" aria-pressed={selected.length === 0} onClick={props.onAll}>
              <span className="list-menu-check">{selected.length === 0 && <Icon icon={Check} />}</span>
              <span className="list-menu-value">{t('filter.all')}</span>
            </button>
            {shown.map((o) => {
              const on = selected.includes(o.value);
              const stale = props.stale(o.value);
              return (
                <button
                  key={o.value}
                  type="button"
                  className={`list-menu-item${stale ? ' stale' : ''}`}
                  aria-pressed={on}
                  title={stale ? t('filter.stale') : undefined}
                  onClick={() => {
                    props.onToggle(o.value);
                    if (props.single) close();
                  }}
                >
                  <span className="list-menu-check">{on && <Icon icon={Check} />}</span>
                  <span className="list-menu-value">{o.value}</span>
                  {/* Counts are of the whole list: hidden while something is chosen, as on chips. */}
                  {o.count !== undefined && selected.length === 0 && <span className="chip-count tnum">{props.format(o.count)}</span>}
                </button>
              );
            })}
            {!shown.length && <p className="muted small list-menu-none">{t('filter.noMatch')}</p>}
          </div>
        </>
      )}
    </Popover>
  );
}

/** A box to search the data: what is typed goes to the datasets once typing pauses. */
export function SearchFilter(props: { filter: SearchFilterDef; values: FilterValues; onChange: (next: FilterValues) => void }) {
  const { filter, values, onChange } = props;
  const current = one(values[filter.name]) ?? '';
  const [text, setText] = useState(current);
  const latest = useRef({ values, onChange });
  latest.current = { values, onChange };
  // Cleared or set from outside (a filter it follows, a link): the box shows it.
  const sent = useRef(current);
  useEffect(() => {
    if (current !== sent.current) {
      sent.current = current;
      setText(current);
    }
  }, [current]);
  useEffect(() => {
    const value = text.trim();
    if (value === sent.current) return;
    const timer = setTimeout(() => {
      sent.current = value;
      const next = { ...latest.current.values };
      if (value) next[filter.name] = value;
      else delete next[filter.name];
      latest.current.onChange(next);
    }, SEARCH_DELAY);
    return () => clearTimeout(timer);
  }, [text, filter.name]);
  const label = filter.label ?? filter.name;
  return (
    <div className="filter search-filter">
      <label className="field inline">
        <span>{label}</span>
        <span className="search-box">
          <Icon icon={Search} />
          <input type="search" value={text} maxLength={200} placeholder={filter.placeholder ?? t('filter.searchPlaceholder')} onChange={(e) => setText(e.target.value)} />
        </span>
      </label>
    </div>
  );
}

/** A parameter's value as the bar writes it: in the viewer's numbers, with its unit. */
function parameterText(filter: ParameterFilterDef, value: number, locale: string): string {
  const digits = Math.max(stepDecimals(filter.step), stepDecimals(value));
  const text = new Intl.NumberFormat(locale, { maximumFractionDigits: Math.min(digits, 6) }).format(value);
  return filter.unit ? `${text}${filter.unit === '%' ? '' : '\u00a0'}${filter.unit}` : text;
}

/**
 * A what-if number the viewer sets (a growth rate, a price): a box for the number and, between a min and a max, a
 * slider. The page is drawn again with it once the slider rests; the data is not read again.
 */
export function ParameterFilter(props: { filter: ParameterFilterDef; values: FilterValues; locale: string; onChange: (next: FilterValues) => void }) {
  const { filter, values, locale, onChange } = props;
  const current = parameterValue(filter, Object.hasOwn(values, filter.name) ? values[filter.name] : undefined);
  const [text, setText] = useState(String(current));
  const latest = useRef({ values, onChange });
  latest.current = { values, onChange };
  // Set from outside (a link in the page, a saved view, going back): the box shows it.
  const sent = useRef(current);
  useEffect(() => {
    if (current !== sent.current) {
      sent.current = current;
      setText(String(current));
    }
  }, [current]);
  useEffect(() => {
    if (text.trim() === '' || !Number.isFinite(Number(text))) return;
    const value = parameterValue(filter, text);
    if (value === sent.current) return;
    const timer = setTimeout(() => {
      sent.current = value;
      const next = { ...latest.current.values };
      // At its default it leaves the address, as a filter nobody touched.
      if (value === filter.default) delete next[filter.name];
      else next[filter.name] = String(value);
      latest.current.onChange(next);
    }, PARAMETER_DELAY);
    return () => clearTimeout(timer);
  }, [text, filter]);
  const label = filter.label ?? filter.name;
  const slider = filter.min !== undefined && filter.max !== undefined;
  const step = filter.step ?? 1;
  const decimals = stepDecimals(step);
  const shown = Number.isFinite(Number(text)) && text.trim() !== '' ? parameterValue(filter, text) : current;
  return (
    <div className="filter parameter-filter">
      <label className="field inline">
        <span>{label}</span>
        {slider && (
          <input
            type="range"
            min={filter.min}
            max={filter.max}
            step={step}
            value={shown}
            aria-valuetext={parameterText(filter, shown, locale)}
            onChange={(e) => setText(Number(e.target.value).toFixed(decimals).replace(/\.0+$/, ''))}
          />
        )}
      </label>
      <span className="parameter-box">
        <input
          type="number"
          inputMode="decimal"
          aria-label={label}
          value={text}
          min={filter.min}
          max={filter.max}
          step={step}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => setText(String(sent.current))}
        />
        {filter.unit && <span className="muted small">{filter.unit}</span>}
      </span>
    </div>
  );
}

/**
 * A range of numbers (an amount, a duration): a box for each end, either left empty for no limit. What is typed goes
 * to the datasets once typing pauses, each end kept between the filter's min and max.
 */
export function NumberRangeFilter(props: { filter: NumberRangeDef; values: FilterValues; onChange: (next: FilterValues) => void }) {
  const { filter, values, onChange } = props;
  const keys = { from: `${filter.name}.from`, to: `${filter.name}.to` } as const;
  const current = numberRange(filter, values[keys.from], values[keys.to]);
  const show = (n: number | null) => (n === null ? '' : String(n));
  const [text, setText] = useState({ from: show(current.from), to: show(current.to) });
  const latest = useRef({ values, onChange });
  latest.current = { values, onChange };
  // Set from outside (a saved view, a link, going back): the boxes show it.
  const currentKey = `${show(current.from)}|${show(current.to)}`;
  const sent = useRef(currentKey);
  useEffect(() => {
    if (currentKey !== sent.current) {
      sent.current = currentKey;
      const [from = '', to = ''] = currentKey.split('|');
      setText({ from, to });
    }
  }, [currentKey]);
  /** Sends what the boxes say, each end kept within the limits; half typed ("-", "1e"), nothing. Returns what was read. */
  const commit = (typed: { from: string; to: string }) => {
    const number = (v: string) => v.trim() === '' || Number.isFinite(Number(v));
    if (!number(typed.from) || !number(typed.to)) return null;
    const range = numberRange(filter, typed.from, typed.to);
    const key = `${show(range.from)}|${show(range.to)}`;
    if (key !== sent.current) {
      sent.current = key;
      const next = { ...latest.current.values };
      for (const end of ['from', 'to'] as const) {
        if (range[end] === null) delete next[keys[end]];
        else next[keys[end]] = String(range[end]);
      }
      latest.current.onChange(next);
    }
    return range;
  };
  const commitLater = useRef(commit);
  commitLater.current = commit;
  useEffect(() => {
    const timer = setTimeout(() => commitLater.current(text), SEARCH_DELAY);
    return () => clearTimeout(timer);
  }, [text]);
  const label = filter.label ?? filter.name;
  const labelId = useId();
  const box = (end: 'from' | 'to') => (
    <input
      type="number"
      inputMode="decimal"
      aria-label={`${label}: ${t(end === 'from' ? 'filter.from' : 'filter.to')}`}
      placeholder={end === 'from' ? (filter.min !== undefined ? String(filter.min) : t('filter.from')) : filter.max !== undefined ? String(filter.max) : t('filter.to')}
      value={text[end]}
      min={filter.min}
      max={filter.max}
      step={filter.step ?? 'any'}
      onChange={(e) => {
        // A half-typed number ("-", "1e") reads as empty in a number box: it is not an open end yet.
        if (e.target.validity?.badInput) return;
        const value = e.target.value;
        setText((now) => ({ ...now, [end]: value }));
      }}
      // Leaving the box sends it at once, and shows the ends as sent: within the limits, the last number for a half-typed one.
      onBlur={() => {
        const range = commit(text);
        const [from = '', to = ''] = sent.current.split('|');
        setText(range ? { from: show(range.from), to: show(range.to) } : { from, to });
      }}
    />
  );
  return (
    <div className="filter number-range-filter" role="group" aria-labelledby={labelId}>
      <div className="field inline">
        <span id={labelId}>{label}</span>
        <span className="number-range-boxes">
          {box('from')}
          <span aria-hidden="true">–</span>
          {box('to')}
          {filter.unit && <span className="muted small">{filter.unit}</span>}
        </span>
      </div>
    </div>
  );
}

export function DateRangeFilter(props: {
  filter: DateFilter;
  values: FilterValues;
  resolved?: { from: string; to: string };
  locale: string;
  onChange: (next: FilterValues) => void;
}) {
  const { filter, values, resolved, locale, onChange } = props;
  const preset = one(values[filter.name]) ?? filter.default ?? 'last_30_days';
  const label = filter.label ?? filter.name;
  const fmt = useMemo(() => new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }), [locale]);
  const show = (d: string) => fmt.format(new Date(`${d}T00:00:00Z`));

  const set = (patch: Record<string, string | undefined>) => {
    const next = { ...values };
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined || v === '') delete next[k];
      else next[k] = v;
    }
    onChange(next);
  };

  return (
    <div className="filter">
      <label className="field inline">
        <span>{label}</span>
        <select
          value={preset}
          onChange={(e) => {
            const p = e.target.value;
            if (p === 'custom') {
              set({ [filter.name]: 'custom', [`${filter.name}.from`]: resolved?.from, [`${filter.name}.to`]: resolved?.to });
            } else {
              set({ [filter.name]: p, [`${filter.name}.from`]: undefined, [`${filter.name}.to`]: undefined });
            }
          }}
        >
          {PRESETS.map((p) => (
            <option key={p} value={p}>
              {t(`filter.${p}` as MessageKey)}
            </option>
          ))}
        </select>
      </label>
      {preset === 'custom' ? (
        <>
          <label className="field inline">
            <span>{t('filter.from')}</span>
            <input
              type="date"
              value={one(values[`${filter.name}.from`]) ?? resolved?.from ?? ''}
              onChange={(e) => set({ [`${filter.name}.from`]: e.target.value })}
            />
          </label>
          <label className="field inline">
            <span>{t('filter.to')}</span>
            <input
              type="date"
              value={one(values[`${filter.name}.to`]) ?? resolved?.to ?? ''}
              onChange={(e) => set({ [`${filter.name}.to`]: e.target.value })}
            />
          </label>
        </>
      ) : (
        resolved && <span className="muted small">{t('filter.range', { from: show(resolved.from), to: show(resolved.to) })}</span>
      )}
    </div>
  );
}

/**
 * The bar above a dashboard: its filters, what the data line says (loading, or
 * when the data was read), a refresh for those who may skip the cache, and the
 * downloads (the page as an image, each data source as CSV).
 */
export function FilterBar(props: {
  /** The filters of the tab on screen. */
  filters: DashboardFilter[];
  values: FilterValues;
  data: DashboardData | null;
  locale: string;
  onChange: (next: FilterValues) => void;
  /** The page's data sources with their labels, for the downloads. */
  sources: Record<string, { label?: string | undefined }> | undefined;
  status: string;
  loading: boolean;
  /** Reads the data again, skipping the cache. Without it, no refresh button. */
  onRefresh?: (() => void) | undefined;
  onCsv: (source: string) => void;
  /** Every row of a source the page read only part of (the app's dashboard only). */
  onAllRows?: ((source: string) => void) | undefined;
  /** The page as a PDF from the server; left out, the browser prints it. */
  onPdf?: (() => void) | undefined;
  pdfBusy?: boolean | undefined;
  onImage?: (() => void) | undefined;
  imageBusy: boolean;
  /** List filters whose choices follow other filters, and which (filter_deps of the page). */
  deps?: Record<string, string[]> | undefined;
  /** The page's saved views, beside its filters (the app's dashboard only). */
  views?: ReactNode;
  /** Opens "Send it to me" (the app's published dashboard only). */
  onSubscribe?: (() => void) | undefined;
}) {
  const { data, values, locale, deps } = props;
  // A filter that changes clears the choices that follow it, and those that follow them.
  const onChange = (next: FilterValues) => {
    // Going from a list's default (left out) to all ('') or back is a change too, though neither lists a choice.
    const norm = (v: string | string[] | undefined) => (v === undefined ? null : v === '' ? '' : many(v));
    const changed = Object.keys({ ...values, ...next }).filter((k) => JSON.stringify(norm(values[k])) !== JSON.stringify(norm(next[k])));
    const out = { ...next };
    for (const name of followers(changed, deps)) if (!changed.includes(name)) delete out[name];
    props.onChange(out);
  };
  const loaded = Object.keys(data?.data ?? {}).filter((s) => !('error' in (data?.data[s] ?? {})));
  // On a phone the filters fold behind a line that says what they are set to; opened, they show as always.
  const [open, setOpen] = useState(false);
  const listId = useId();
  // The bar stays at the top while the page scrolls (sticky, under the dashboard's bar): stuck there, it gets a
  // ground and a line under it. Stuck is its top at the bar's foot, where a line above the root's edge cuts it.
  const bar = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    const el = bar.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    // Sticky only inside the app's dashboard (its top is a length then); the page scrolls in .content.
    const top = parseFloat(getComputedStyle(el).top);
    if (getComputedStyle(el).position !== 'sticky' || Number.isNaN(top)) return;
    const observer = new IntersectionObserver(
      ([entry]) => setStuck(Boolean(entry?.rootBounds) && entry!.boundingClientRect.top < entry!.rootBounds!.top),
      { root: el.closest('.content'), rootMargin: `-${top + 1}px 0px 0px 0px`, threshold: [1] },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const summary = filterSummary(props.filters, values, data, locale);
  return (
    <div ref={bar} className={`dash-filters${stuck ? ' is-stuck' : ''}${open ? ' is-open' : ''}`}>
      {props.filters.length > 0 && (
        <button type="button" className="dash-filters-toggle" aria-expanded={open} aria-controls={listId} onClick={() => setOpen((o) => !o)}>
          <Icon icon={SlidersHorizontal} />
          <span className="dash-filters-summary">{summary || t('filter.title')}</span>
          <Icon icon={ChevronDown} />
        </button>
      )}
      <div className="dash-filter-list" id={listId}>
        {props.filters.map((f) => {
          if (f.type === 'list') return <ListFilter key={f.name} filter={f} values={values} data={data} locale={locale} onChange={onChange} follows={Boolean(deps?.[f.name])} />;
          if (f.type === 'search') return <SearchFilter key={f.name} filter={f} values={values} onChange={onChange} />;
          if (f.type === 'parameter') return <ParameterFilter key={f.name} filter={f} values={values} locale={locale} onChange={onChange} />;
          if (f.type === 'number_range') return <NumberRangeFilter key={f.name} filter={f} values={values} onChange={onChange} />;
          const resolved = data?.filters[f.name];
          return (
            <DateRangeFilter
              key={f.name}
              filter={f}
              values={values}
              {...(resolved && typeof resolved === 'object' && !Array.isArray(resolved) && 'preset' in resolved ? { resolved } : {})}
              locale={locale}
              onChange={onChange}
            />
          );
        })}
      </div>
      <div className="dash-data">
        {props.views}
        <span className="muted small" role="status">
          {props.status}
        </span>
        {props.onRefresh && (
          <button type="button" className="btn btn-icon btn-ghost" title={t('dash.refresh')} aria-label={t('dash.refresh')} onClick={props.onRefresh} disabled={props.loading}>
            <Icon icon={RefreshCw} {...(props.loading ? { className: 'spin' } : {})} />
          </button>
        )}
        <ExportMenu
          sources={loaded.map((s) => {
            const got = data?.data[s];
            return { id: s, label: own(props.sources, s)?.label ?? s, truncated: Boolean(got && 'truncated' in got && got.truncated) };
          })}
          onCsv={props.onCsv}
          onAll={props.onAllRows}
          onPdf={props.onPdf}
          pdfBusy={props.pdfBusy}
          onImage={props.onImage}
          imageBusy={props.imageBusy}
          onSubscribe={props.onSubscribe}
          disabled={!data}
        />
      </div>
    </div>
  );
}
