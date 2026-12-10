import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { LayoutGrid, Plus, Search, Sparkles } from 'lucide-react';
import { api, datasets, errorText, type ComponentExample, type FrameComponents } from '../../api';
import { answerScriptRequest } from '../../frameScripts';
import { currentLanguage, t, type MessageKey } from '../../i18n';
import { matches } from '../../lib/text';
import { ErrorText, Icon, OnTop, useDialogFocus } from '../../ui';
import { frameAddress } from './frame';
import { blockContent, freeName, sourceName, widthFor } from './insert';

/**
 * What a component is for, so people find one by what they want to show rather
 * than by its name. The platform's own components; any other (a plugin's, the
 * team's own) goes under "More".
 */
const PURPOSES: { id: string; label: MessageKey; tags: string[] }[] = [
  { id: 'figures', label: 'lib.group.figures', tags: ['pt-kpi', 'pt-sparkline', 'pt-metric-list', 'pt-progress', 'pt-pace'] },
  { id: 'compare', label: 'lib.group.compare', tags: ['pt-bar-chart', 'pt-combo-chart', 'pt-leaderboard', 'pt-dumbbell', 'pt-diverging', 'pt-waterfall', 'pt-abtest'] },
  { id: 'trend', label: 'lib.group.trend', tags: ['pt-line-chart', 'pt-calendar', 'pt-month', 'pt-status', 'pt-cohort'] },
  { id: 'share', label: 'lib.group.share', tags: ['pt-breakdown', 'pt-treemap', 'pt-funnel'] },
  { id: 'spread', label: 'lib.group.spread', tags: ['pt-histogram', 'pt-boxplot', 'pt-scatter', 'pt-heatmap'] },
  { id: 'flow', label: 'lib.group.flow', tags: ['pt-sankey'] },
  { id: 'detail', label: 'lib.group.detail', tags: ['pt-table', 'pt-pivot', 'pt-tree', 'pt-feed', 'pt-board', 'pt-profile', 'pt-timeline'] },
  { id: 'place', label: 'lib.group.place', tags: ['pt-map'] },
];

const WIDTHS = ['full', 'two-thirds', 'half', 'third', 'quarter'] as const;
type Width = (typeof WIDTHS)[number];

/** The first sentence of a description: what the component shows. */
const firstSentence = (text: string) => {
  const end = text.search(/\.(\s|$)/);
  return end > 0 ? text.slice(0, end + 1) : text;
};

/** A block to add: its name, width and content, and the data source it reads when it is new to the page. */
export interface BlockInsert {
  block: string;
  width: Width;
  html: string;
  source?: { name: string; dataset: string } | undefined;
}

/**
 * Every component the team's dashboards can use, by purpose, with a search.
 * The one in focus is drawn with its sample data; it is added to the page on
 * the data chosen (a source of the page, or a dataset of the team), its
 * columns fitted to that data, and its settings open beside it. With the
 * assistant on, it can be asked for instead, to say what it should show.
 */
export function BlockLibrary(props: {
  /** The component in focus when it opens (a tile of the studio). */
  start?: string | undefined;
  /** The page's data sources, with the dataset each reads. */
  sources: Record<string, { dataset: string }>;
  /** The names of the page's blocks: a new one takes another. */
  blocks: string[];
  plugins: string[];
  components?: FrameComponents | null | undefined;
  locale: string;
  canAsk: boolean;
  onPrepare: (text: string) => void;
  onInsert: (insert: BlockInsert) => void;
  onClose: () => void;
}) {
  const [specs, setSpecs] = useState<ComponentExample[] | null>(null);
  const [teamDatasets, setTeamDatasets] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [focus, setFocus] = useState<string | null>(props.start ?? null);
  const box = useRef<HTMLDivElement>(null);
  useDialogFocus(box, true);
  useEffect(() => {
    api.componentExamples().then(
      (r) => setSpecs(r.components),
      (err: unknown) => setError(errorText(err, t('app.error'))),
    );
    api.teamData().then(
      (r) => setTeamDatasets(r.datasets.map((d) => d.name)),
      () => setTeamDatasets([]),
    );
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && props.onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [props]);

  const groups = useMemo(() => {
    if (!specs) return [];
    const shown = specs.filter((s) => matches(`${s.title} ${s.description} ${s.tag}`, query));
    const placed = new Set(PURPOSES.flatMap((p) => p.tags));
    const out = PURPOSES.map((p) => ({ id: p.id, label: t(p.label), items: p.tags.map((tag) => shown.find((s) => s.tag === tag)).filter((s): s is ComponentExample => Boolean(s)) }));
    out.push({ id: 'more', label: t('lib.group.more'), items: shown.filter((s) => !placed.has(s.tag)) });
    return out.filter((g) => g.items.length);
  }, [specs, query]);

  // The first one shown is in focus until another is chosen.
  const focused = specs?.find((s) => s.tag === focus) ?? groups[0]?.items[0] ?? null;

  return (
    <OnTop>
      <div className="modal-backdrop" onClick={(e) => e.target === e.currentTarget && props.onClose()}>
        <div className="modal block-library" role="dialog" aria-modal="true" aria-labelledby="block-library-title" ref={box}>
          <div className="modal-head">
            <div className="stack-tight">
              <h2 id="block-library-title">{t('lib.title')}</h2>
              <span className="muted small">{t('lib.intro')}</span>
            </div>
            <button type="button" className="btn" onClick={props.onClose}>
              {t('drill.close')}
            </button>
          </div>
          <label className="search-field">
            <Icon icon={Search} />
            <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('lib.search')} aria-label={t('lib.search')} data-autofocus />
          </label>
          <ErrorText>{error}</ErrorText>
          <div className="modal-body block-library-body">
            <div className="block-library-index">
              {specs && !groups.length && <p className="muted">{t('lib.none')}</p>}
              {groups.map((g) => (
                <section key={g.id} className="block-library-group" aria-labelledby={`lib-${g.id}`}>
                  <h3 id={`lib-${g.id}`} className="nav-label">
                    {g.label}
                  </h3>
                  <ul className="block-library-list">
                    {g.items.map((spec) => (
                      <li key={spec.tag}>
                        <button type="button" className="block-library-item" aria-pressed={focused?.tag === spec.tag} onClick={() => setFocus(spec.tag)}>
                          <span className="block-library-title">
                            <Icon icon={LayoutGrid} />
                            {spec.title}
                          </span>
                          <span className="muted small block-library-text">{firstSentence(spec.description)}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
            {focused && (
              <LibraryEntry
                key={focused.tag}
                spec={focused}
                sources={props.sources}
                teamDatasets={teamDatasets}
                blocks={props.blocks}
                plugins={props.plugins}
                components={props.components}
                locale={props.locale}
                canAsk={props.canAsk}
                onAsk={() => {
                  props.onPrepare(t('lib.prompt', { title: focused.title, tag: focused.tag }));
                  props.onClose();
                }}
                onInsert={(insert) => {
                  props.onInsert(insert);
                  props.onClose();
                }}
              />
            )}
          </div>
        </div>
      </div>
    </OnTop>
  );
}

/** The component in focus: drawn with its sample data, and the choices to add it to the page. */
function LibraryEntry(props: {
  spec: ComponentExample;
  sources: Record<string, { dataset: string }>;
  teamDatasets: string[];
  blocks: string[];
  plugins: string[];
  components?: FrameComponents | null | undefined;
  locale: string;
  canAsk: boolean;
  onAsk: () => void;
  onInsert: (insert: BlockInsert) => void;
}) {
  const { spec } = props;
  const pageSources = Object.entries(props.sources);
  // A dataset the page reads already is chosen through its source.
  const read = new Set(pageSources.map(([, s]) => s.dataset));
  const others = props.teamDatasets.filter((d) => !read.has(d));
  const [name, setName] = useState(() => freeName(spec.title, props.blocks));
  const [width, setWidth] = useState<Width>(() => widthFor(spec.tag));
  const [data, setData] = useState(() => (pageSources[0] ? `source:${pageSources[0][0]}` : others[0] ? `dataset:${others[0]}` : ''));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // The team's datasets arrive after the page's sources: the first one is chosen when nothing else could be.
  useEffect(() => {
    if (!data && others[0]) setData(`dataset:${others[0]}`);
  }, [data, others]);

  const add = (e: FormEvent) => {
    e.preventDefault();
    if (!data) return;
    const [kind, value] = [data.slice(0, data.indexOf(':')), data.slice(data.indexOf(':') + 1)];
    const dataset = kind === 'source' ? props.sources[value]!.dataset : value;
    const source = kind === 'source' ? value : sourceName(dataset, props.sources);
    setBusy(true);
    setError('');
    datasets.get(dataset).then(
      (detail) => {
        setBusy(false);
        const html = blockContent(spec, source, detail.columns, name.trim() || spec.title);
        if (!html) {
          setError(t('lib.noExample'));
          return;
        }
        props.onInsert({ block: name.trim() || spec.title, width, html, ...(kind === 'dataset' ? { source: { name: source, dataset } } : {}) });
      },
      (err: unknown) => {
        setBusy(false);
        setError(errorText(err, t('app.error')));
      },
    );
  };

  const nothing = !pageSources.length && !others.length;
  return (
    <div className="block-library-entry">
      <ExampleFrame spec={spec} plugins={props.plugins} components={props.components} locale={props.locale} />
      <div className="stack-tight">
        <strong>{spec.title}</strong>
        <span className="muted small">{spec.description}</span>
      </div>
      {nothing ? (
        <p className="muted small">{t('lib.noData')}</p>
      ) : (
        <form className="block-library-form" onSubmit={add}>
          <label className="field">
            <span>{t('lib.name')}</span>
            <input value={name} maxLength={60} required onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="field">
            <span>{t('lib.data')}</span>
            <select value={data} onChange={(e) => setData(e.target.value)}>
              {pageSources.length > 0 && (
                <optgroup label={t('lib.sources')}>
                  {pageSources.map(([source, s]) => (
                    <option key={source} value={`source:${source}`}>
                      {source === s.dataset ? source : `${source} · ${s.dataset}`}
                    </option>
                  ))}
                </optgroup>
              )}
              {others.length > 0 && (
                <optgroup label={t('lib.datasets')}>
                  {others.map((d) => (
                    <option key={d} value={`dataset:${d}`}>
                      {d}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          </label>
          <label className="field">
            <span>{t('studio.width')}</span>
            <select value={width} onChange={(e) => setWidth(e.target.value as Width)}>
              {WIDTHS.map((w) => (
                <option key={w} value={w}>
                  {t(`studio.width.${w}` as MessageKey)}
                </option>
              ))}
            </select>
          </label>
          <div className="row">
            <button type="submit" className="btn btn-primary" disabled={busy || !data || !name.trim()}>
              <Icon icon={Plus} />
              {t('lib.add')}
            </button>
            {props.canAsk && (
              <button type="button" className="btn btn-ghost" onClick={props.onAsk}>
                <Icon icon={Sparkles} />
                {t('lib.ask')}
              </button>
            )}
          </div>
          <ErrorText>{error}</ErrorText>
        </form>
      )}
      {nothing && props.canAsk && (
        <button type="button" className="btn btn-ghost" onClick={props.onAsk}>
          <Icon icon={Sparkles} />
          {t('lib.ask')}
        </button>
      )}
    </div>
  );
}

/** A component's example drawn with its sample data, in the dashboard's isolated frame. */
function ExampleFrame({ spec, plugins, components, locale }: { spec: ComponentExample; plugins: string[]; components?: FrameComponents | null | undefined; locale: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const [height, setHeight] = useState(220);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!ref.current || event.source !== ref.current.contentWindow) return;
      const msg = event.data as { type?: string; height?: unknown } | null;
      if (answerScriptRequest(msg, ref.current.contentWindow!)) return;
      if (msg?.type === 'ready') setReady(true);
      if (msg?.type === 'height' && typeof msg.height === 'number') setHeight(Math.min(Math.max(msg.height, 80), 520));
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  useEffect(() => {
    if (!ready || !spec.example) return;
    ref.current?.contentWindow?.postMessage(
      {
        type: 'render',
        html: `<section data-block="${spec.title.replace(/"/g, '&quot;')}">${spec.example}</section>`,
        data: Object.fromEntries(Object.entries(spec.sample).map(([k, v]) => [k, { ...v, truncated: false }])),
        filters: {},
        theme: document.documentElement.dataset['theme'] === 'dark' ? 'dark' : 'light',
        locale,
        language: currentLanguage(),
        maxHeight: 520,
      },
      '*',
    );
  }, [ready, spec, locale]);

  if (!spec.example) return <p className="muted small">{t('lib.noExample')}</p>;
  return (
    <iframe
      ref={ref}
      className="block-library-preview"
      title={t('lib.preview', { title: spec.title })}
      sandbox="allow-scripts"
      src={frameAddress(plugins, components ?? null)}
      style={{ height }}
    />
  );
}
