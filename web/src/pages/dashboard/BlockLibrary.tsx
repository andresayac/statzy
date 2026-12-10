import { useEffect, useMemo, useRef, useState } from 'react';
import { LayoutGrid, Search } from 'lucide-react';
import { api, type ComponentSpec } from '../../api';
import { t, type MessageKey } from '../../i18n';
import { ErrorText, Icon, OnTop, useDialogFocus } from '../../ui';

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

/** The first sentence of a description: what the component shows. */
const firstSentence = (text: string) => {
  const end = text.search(/\.(\s|$)/);
  return end > 0 ? text.slice(0, end + 1) : text;
};

/**
 * Every component the team's dashboards can use, by purpose, with a search.
 * Choosing one starts a request in the assistant, as the studio's tiles do, to
 * finish with what it should show.
 */
export function BlockLibrary(props: { onPrepare: (text: string) => void; onClose: () => void }) {
  const [specs, setSpecs] = useState<ComponentSpec[] | null>(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const box = useRef<HTMLDivElement>(null);
  useDialogFocus(box, true);
  useEffect(() => {
    api.components().then(
      (r) => setSpecs(r.components),
      (err: unknown) => setError(err instanceof Error ? err.message : String(err)),
    );
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && props.onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [props]);

  const groups = useMemo(() => {
    if (!specs) return [];
    const q = query.trim().toLowerCase();
    const shown = specs.filter((s) => !q || `${s.title} ${s.description} ${s.tag}`.toLowerCase().includes(q));
    const placed = new Set(PURPOSES.flatMap((p) => p.tags));
    const out = PURPOSES.map((p) => ({ id: p.id, label: t(p.label), items: p.tags.map((tag) => shown.find((s) => s.tag === tag)).filter((s): s is ComponentSpec => Boolean(s)) }));
    out.push({ id: 'more', label: t('lib.group.more'), items: shown.filter((s) => !placed.has(s.tag)) });
    return out.filter((g) => g.items.length);
  }, [specs, query]);

  const choose = (spec: ComponentSpec) => {
    props.onPrepare(t('lib.prompt', { title: spec.title, tag: spec.tag }));
    props.onClose();
  };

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
            {specs && !groups.length && <p className="muted">{t('lib.none')}</p>}
            {groups.map((g) => (
              <section key={g.id} className="block-library-group" aria-labelledby={`lib-${g.id}`}>
                <h3 id={`lib-${g.id}`} className="nav-label">
                  {g.label}
                </h3>
                <ul className="block-library-list">
                  {g.items.map((spec) => (
                    <li key={spec.tag}>
                      <button type="button" className="block-library-item" onClick={() => choose(spec)}>
                        <span className="block-library-title">
                          <Icon icon={LayoutGrid} />
                          {spec.title}
                        </span>
                        <span className="muted small block-library-text">{firstSentence(spec.description)}</span>
                        <code className="muted small">{spec.tag}</code>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </div>
      </div>
    </OnTop>
  );
}
