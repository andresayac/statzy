import { useId, useState, type FormEvent } from 'react';
import { BadgeCheck, Calculator, Pencil, Plus, Sparkles, Trash2 } from 'lucide-react';
import { METRIC_AGGREGATES, metricsApi, type Metric, type MetricAggregate, type MetricCatalog, type MetricInput, type MetricPreview } from '../api';
import { FORMATS, formatValue, parseFormatSpec } from '../../../src/shared/template';
import { currentLanguage, plural, t, type MessageKey } from '../i18n';
import { useLocation } from '../router';
import { metricFigure, MetricStatusTag } from './metric-parts';
import { Dialog, ErrorText, Icon, LoadFailed, PageLoading, SettingsSection, StaleNotice, useAction, useLoad } from '../ui';

const empty = (datasets: MetricCatalog['datasets']): MetricInput => ({
  name: '',
  title: '',
  definition: '',
  dataset: datasets[0]?.name ?? '',
  column: datasets[0]?.columns[0]?.name ?? null,
  aggregate: 'sum',
  where: null,
  format: null,
  better: null,
  synonyms: [],
});

const asInput = (m: Metric): MetricInput => ({
  name: m.name,
  title: m.title,
  definition: m.definition,
  dataset: m.dataset,
  column: m.column,
  aggregate: m.aggregate,
  where: m.where,
  format: m.format,
  better: m.better,
  synonyms: m.synonyms,
});

/** A name for a metric from its title: lowercase letters, digits and underscores. */
const nameOf = (title: string) =>
  title
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/^(\d)/, 'm_$1')
    .slice(0, 63);

/**
 * The team's catalog of metrics: the figures it agreed on, each said once as an aggregate of a column of one of
 * its datasets. Everyone reads it; editors write drafts (the assistant may draft one too); leads certify them,
 * for the version of the dataset they read. Dashboards are warned when a figure named like a metric reads
 * something else, and the assistant works a metric out as it is said here.
 */
export function MetricsPanel() {
  const { query } = useLocation();
  const { data, error, reload } = useLoad(() => metricsApi.list(), []);
  /** The metric open in the form: null for none, '' for a new one. */
  const [open, setOpen] = useState<string | null>(null);
  const action = useAction();
  if (!data) return error ? <LoadFailed error={error} retry={reload} /> : <PageLoading />;
  const asked = query.get('metric');
  const current = open ? data.metrics.find((m) => m.name === open) : undefined;

  return (
    <SettingsSection
      wide
      title={t('metric.title')}
      description={t('metric.intro')}
      action={
        data.can_edit && data.datasets.length > 0 ? (
          <button type="button" className="btn btn-small btn-primary" onClick={() => setOpen('')}>
            <Icon icon={Plus} />
            {t('metric.new')}
          </button>
        ) : undefined
      }
    >
      {error && <StaleNotice error={error} retry={reload} />}
      <ErrorText>{action.error}</ErrorText>
      {data.metrics.length === 0 ? (
        <div className="set-row">
          <p className="muted">{t(data.datasets.length === 0 ? 'metric.noneNoData' : data.can_edit ? 'metric.none' : 'metric.noneViewer')}</p>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="admin-table metric-table">
            <caption className="sr-only">{t('metric.title')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('metric.col.metric')}</th>
                <th scope="col">{t('metric.col.figure')}</th>
                <th scope="col">{t('metric.col.status')}</th>
                {(data.can_edit || data.can_certify) && (
                  <th scope="col">
                    <span className="sr-only">{t('common.actions')}</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {data.metrics.map((m) => (
                <tr key={m.name} aria-current={asked === m.name ? 'true' : undefined}>
                  <td>
                    <span className="metric-name">
                      <strong>{m.title}</strong> <code className="muted small">{m.name}</code>
                    </span>
                    {m.definition && <span className="lt-sub">{m.definition}</span>}
                    {m.synonyms.length > 0 && <span className="lt-sub muted small">{t('metric.alsoCalled', { words: m.synonyms.join(', ') })}</span>}
                  </td>
                  <td className="small">{metricFigure(m)}</td>
                  <td>
                    <span className="row">
                      <MetricStatusTag status={m.status} />
                      {m.by_assistant && m.status === 'draft' && (
                        <span className="tag" title={t('metric.byAssistant.title')}>
                          <Icon icon={Sparkles} />
                          {t('metric.byAssistant')}
                        </span>
                      )}
                    </span>
                    {m.certified_by && m.status !== 'draft' && <span className="lt-sub muted small">{t('metric.certifiedBy', { name: m.certified_by })}</span>}
                  </td>
                  {(data.can_edit || data.can_certify) && (
                    <td className="actions">
                      {data.can_certify && m.status !== 'certified' && (
                        <button
                          type="button"
                          className="btn btn-small"
                          disabled={action.busy}
                          aria-label={t('metric.certify.label', { title: m.title })}
                          onClick={() =>
                            void action.run(async () => {
                              await metricsApi.certify(m.name, true);
                              await reload();
                            })
                          }
                        >
                          <Icon icon={BadgeCheck} />
                          {t('metric.certify')}
                        </button>
                      )}
                      {data.can_certify && m.status === 'certified' && (
                        <button
                          type="button"
                          className="btn btn-small btn-ghost"
                          disabled={action.busy}
                          aria-label={t('metric.uncertify.label', { title: m.title })}
                          onClick={() =>
                            void action.run(async () => {
                              await metricsApi.certify(m.name, false);
                              await reload();
                            })
                          }
                        >
                          {t('metric.uncertify')}
                        </button>
                      )}
                      {data.can_edit && (m.status === 'draft' || data.can_certify) && (
                        <button type="button" className="btn btn-small btn-ghost" disabled={action.busy} aria-label={t('metric.edit.label', { title: m.title })} onClick={() => setOpen(m.name)}>
                          <Icon icon={Pencil} />
                          {t('cal.editGo')}
                        </button>
                      )}
                      {data.can_certify && (
                        <button
                          type="button"
                          className="btn btn-small btn-ghost btn-danger-quiet"
                          disabled={action.busy}
                          aria-label={t('metric.delete.label', { title: m.title })}
                          onClick={() =>
                            void action.confirmRun(t('metric.delete.confirm', { title: m.title }), { danger: true, confirm: t('common.delete') }, async () => {
                              await metricsApi.remove(m.name);
                              await reload();
                            })
                          }
                        >
                          <Icon icon={Trash2} />
                          {t('common.delete')}
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="set-row">
        <p className="muted small">{t('metric.uses')}</p>
      </div>
      {open !== null && (
        <MetricForm
          catalog={data}
          metric={current}
          onClose={() => setOpen(null)}
          onSaved={async () => {
            setOpen(null);
            await reload();
          }}
        />
      )}
    </SettingsSection>
  );
}

/** A metric written or changed: its words, where its figure comes from, and how it is shown; with its value now to check it. */
function MetricForm({ catalog, metric, onClose, onSaved }: { catalog: MetricCatalog; metric: Metric | undefined; onClose: () => void; onSaved: () => Promise<void> }) {
  const uid = useId();
  const [form, setForm] = useState<MetricInput>(() => (metric ? asInput(metric) : empty(catalog.datasets)));
  const [synonyms, setSynonyms] = useState((metric?.synonyms ?? []).join(', '));
  // A new metric's name follows its title until someone types one.
  const [namedByHand, setNamedByHand] = useState(Boolean(metric));
  const [preview, setPreview] = useState<MetricPreview | null>(null);
  const action = useAction();
  const previewAction = useAction();
  const dataset = catalog.datasets.find((d) => d.name === form.dataset);
  const set = (patch: Partial<MetricInput>) => {
    setForm((f) => ({ ...f, ...patch }));
    setPreview(null);
  };
  const input = (): MetricInput => ({
    ...form,
    where: form.where?.trim() || null,
    format: form.format?.trim() || null,
    synonyms: synonyms
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void action.run(async () => {
      await metricsApi.save(input());
      await onSaved();
    });
  };
  const spec = form.format ? parseFormatSpec(form.format) : null;
  const shown = (v: number | null) =>
    formatValue(v, spec?.format, currentLanguage(), spec?.currency && 'code' in spec.currency ? spec.currency.code : undefined);

  return (
    <Dialog onClose={onClose} labelledBy={`${uid}-title`} className="metric-dialog">
      <form onSubmit={submit} className="metric-form">
        <div className="modal-head">
          <div className="stack-tight">
            <h2 id={`${uid}-title`}>{metric ? t('metric.editTitle', { title: metric.title }) : t('metric.new')}</h2>
            {metric?.status === 'certified' && <span className="muted small">{t('metric.editCertified')}</span>}
          </div>
          <button type="button" className="btn" onClick={onClose}>
            {t('drill.close')}
          </button>
        </div>
        <div className="modal-body stack">
          <div className="row metric-fields">
            <label className="field grow">
              <span>{t('metric.field.title')}</span>
              <input
                required
                maxLength={80}
                value={form.title}
                placeholder={t('metric.field.titleHint')}
                onChange={(e) => set({ title: e.target.value, ...(namedByHand ? {} : { name: nameOf(e.target.value) }) })}
              />
            </label>
            <label className="field">
              <span>{t('metric.field.name')}</span>
              <input
                required
                disabled={Boolean(metric)}
                pattern="[a-z][a-z0-9_]{0,62}"
                value={form.name}
                spellCheck={false}
                onChange={(e) => {
                  setNamedByHand(true);
                  set({ name: e.target.value });
                }}
              />
            </label>
          </div>
          <label className="field">
            <span>{t('metric.field.definition')}</span>
            <textarea rows={2} maxLength={1000} value={form.definition} placeholder={t('metric.field.definitionHint')} onChange={(e) => set({ definition: e.target.value })} />
          </label>
          <div className="row metric-fields">
            <label className="field">
              <span>{t('metric.field.aggregate')}</span>
              <select
                value={form.aggregate}
                onChange={(e) => {
                  const aggregate = e.target.value as MetricAggregate;
                  // Only count goes without a column: another aggregate takes the dataset's first one.
                  set({ aggregate, ...(aggregate !== 'count' && !form.column ? { column: dataset?.columns[0]?.name ?? null } : {}) });
                }}
              >
                {METRIC_AGGREGATES.map((a) => (
                  <option key={a} value={a}>
                    {t(`metric.agg.${a}` as MessageKey)}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>{t('metric.field.column')}</span>
              <select value={form.column ?? ''} onChange={(e) => set({ column: e.target.value || null })}>
                {form.aggregate === 'count' && <option value="">{t('metric.field.rows')}</option>}
                {(dataset?.columns ?? []).map((c) => (
                  <option key={c.name} value={c.name}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field grow">
              <span>{t('metric.field.dataset')}</span>
              <select
                value={form.dataset}
                onChange={(e) => {
                  const next = catalog.datasets.find((d) => d.name === e.target.value);
                  set({ dataset: e.target.value, column: next?.columns.some((c) => c.name === form.column) ? form.column : (next?.columns[0]?.name ?? null) });
                }}
              >
                {catalog.datasets.map((d) => (
                  <option key={d.name} value={d.name}>
                    {d.certified ? `${d.name} · ${t('data.certified')}` : d.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="field">
            <span>{t('metric.field.where')}</span>
            <input value={form.where ?? ''} maxLength={200} spellCheck={false} placeholder={t('metric.field.whereHint')} onChange={(e) => set({ where: e.target.value })} />
          </label>
          <div className="row metric-fields">
            <label className="field">
              <span>{t('metric.field.format')}</span>
              <input list={`${uid}-formats`} value={form.format ?? ''} maxLength={40} spellCheck={false} placeholder="num, money:EUR, pct…" onChange={(e) => set({ format: e.target.value })} />
              <datalist id={`${uid}-formats`}>
                {FORMATS.map((f) => (
                  <option key={f} value={f} />
                ))}
              </datalist>
            </label>
            <label className="field">
              <span>{t('metric.field.better')}</span>
              <select value={form.better ?? ''} onChange={(e) => set({ better: (e.target.value || null) as MetricInput['better'] })}>
                <option value="">{t('metric.better.none')}</option>
                <option value="up">{t('metric.better.up')}</option>
                <option value="down">{t('metric.better.down')}</option>
              </select>
            </label>
            <label className="field grow">
              <span>{t('metric.field.synonyms')}</span>
              <input value={synonyms} placeholder={t('metric.field.synonymsHint')} onChange={(e) => setSynonyms(e.target.value)} />
            </label>
          </div>
          <div className="set-row metric-preview stack-tight">
            <div className="row">
              <button type="button" className="btn btn-small" disabled={previewAction.busy || !form.dataset} onClick={() => void previewAction.run(async () => setPreview((await metricsApi.preview(input())).preview))}>
                <Icon icon={Calculator} />
                {previewAction.busy ? t('metric.preview.busy') : t('metric.preview')}
              </button>
              {preview && (
                <span>
                  <strong className="metric-value">{shown(preview.value)}</strong>{' '}
                  <span className="muted small">
                    {form.where ? t('metric.preview.kept', { kept: preview.kept, rows: preview.rows }) : plural(preview.rows, 'metric.preview.rows.one', 'metric.preview.rows.other')}
                  </span>
                </span>
              )}
            </div>
            {preview?.truncated && <span className="muted small">{t('metric.preview.truncated')}</span>}
            <ErrorText small>{previewAction.error}</ErrorText>
            <span className="muted small">{t('metric.preview.hint')}</span>
          </div>
        </div>
        <div className="metric-foot stack-tight">
          <ErrorText>{action.error}</ErrorText>
          <div className="row">
            <button type="submit" className="btn btn-primary" disabled={action.busy || !form.title.trim() || !form.name || !form.dataset}>
              {t(metric ? 'metric.save' : 'metric.create')}
            </button>
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              {t('common.cancel')}
            </button>
          </div>
          <span className="muted small">{t(catalog.can_certify ? 'metric.saveHintLead' : 'metric.saveHint')}</span>
        </div>
      </form>
    </Dialog>
  );
}
