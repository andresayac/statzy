import { useMemo, useState } from 'react';
import { admin, type DashboardReadership } from '../api';
import { plural, relativeTime, t, type MessageKey } from '../i18n';
import { Link } from '../router';
import { ErrorText, ListTable, LoadFailed, Notice, PageLoading, SectionIntro, SettingsSection, StaleNotice, useAction, useLoad, type ListColumn } from '../ui';

/**
 * Who reads what in the team (a lead's view): each dashboard's opens and readers over the last 30 or 90 days, those
 * nobody opened and old drafts, archived several at once; the datasets no dashboard reads; the members who no
 * longer sign in. Readers' names only when the organization shows them.
 */

type Filter = 'all' | 'unread' | 'drafts';
const FILTERS: Filter[] = ['all', 'unread', 'drafts'];
const DRAFT_DAYS = 60;

const unread = (d: DashboardReadership) => d.opens + d.link_opens === 0;
const oldDraft = (d: DashboardReadership) => !d.published && Date.now() - Date.parse(d.updated_at) > DRAFT_DAYS * 86_400_000;

export function Readership({ team }: { team: string }) {
  const [days, setDays] = useState<30 | 90>(30);
  const { data, error, reload } = useLoad(() => admin.readership(team, days), [team, days]);
  const [filter, setFilter] = useState<Filter>('all');
  const [picked, setPicked] = useState<string[]>([]);
  const [done, setDone] = useState('');
  const action = useAction();

  const shown = useMemo(
    () => (data?.dashboards ?? []).filter((d) => !d.archived && (filter === 'all' || (filter === 'unread' ? unread(d) : oldDraft(d)))),
    [data, filter],
  );
  if (!data) return error ? <LoadFailed error={error} retry={reload} compact /> : <PageLoading />;

  const allShown = shown.length > 0 && shown.every((d) => picked.includes(d.name));
  // Another period or filter shows other rows: what was picked is let go, so Archive acts only on rows in view.
  const showOther = (change: () => void) => {
    change();
    setPicked([]);
  };
  const toggle = (name: string) => setPicked((p) => (p.includes(name) ? p.filter((x) => x !== name) : [...p, name]));
  const archive = () =>
    void action.confirmRun(t('usage.archiveConfirm', { n: picked.length }), { danger: true, confirm: plural(picked.length, 'usage.archive.one', 'usage.archive.other') }, async () => {
      const failed: string[] = [];
      for (const name of picked) {
        await admin.archiveDashboard(team, name).catch(() => failed.push(data.dashboards.find((d) => d.name === name)?.title ?? name));
      }
      const archived = picked.length - failed.length;
      setPicked([]);
      setDone([archived ? plural(archived, 'usage.archived.one', 'usage.archived.other') : '', failed.length ? t('usage.archiveFailed', { list: failed.join('; ') }) : ''].filter(Boolean).join(' '));
      await reload();
    });

  const count = (n: number) => (n ? n.toLocaleString() : '—');
  const columns: ListColumn<DashboardReadership>[] = [
    {
      key: 'select',
      kind: 'select',
      width: 'max-content',
      title: <input type="checkbox" aria-label={t('usage.selectShown')} checked={allShown} disabled={!shown.length} onChange={() => setPicked(allShown ? [] : shown.map((d) => d.name))} />,
      cell: (d) => <input type="checkbox" aria-label={t('usage.select', { title: d.title })} checked={picked.includes(d.name)} onChange={() => toggle(d.name)} />,
    },
    {
      key: 'dashboard',
      kind: 'name',
      width: 'minmax(200px, 2fr)',
      title: t('usage.col.dashboard'),
      cell: (d) => (
        <>
          <Link className="lt-title" href={`/d/${encodeURIComponent(d.name)}${d.published ? '' : '?version=draft'}`}>
            {d.title}
          </Link>
          <span className="lt-sub">
            {[d.published ? null : t('usage.draft'), d.owner].filter(Boolean).join(' · ')}
            {d.reader_names?.length ? ` · ${t('usage.readBy', { names: d.reader_names.join(', ') })}` : ''}
          </span>
        </>
      ),
    },
    {
      key: 'opens',
      kind: 'text',
      width: 'max-content',
      title: t('usage.col.opens'),
      // Through share links, under the members' visits.
      cell: (d) => (
        <span>
          {count(d.opens)}
          {d.link_opens > 0 && <span className="muted small"> · {t('usage.viaLinks', { n: d.link_opens.toLocaleString() })}</span>}
        </span>
      ),
    },
    { key: 'readers', kind: 'text', width: 'max-content', title: t('usage.col.readers'), cell: (d) => count(d.readers) },
    {
      key: 'last',
      kind: 'text',
      width: 'max-content',
      title: t('usage.col.last'),
      cell: (d) => (d.last_opened_at ? relativeTime(d.last_opened_at) : <span className="muted">{t('usage.notInPeriod')}</span>),
    },
    { key: 'deliveries', kind: 'text', width: 'max-content', title: t('usage.col.deliveries'), cell: (d) => count(d.deliveries) },
  ];

  return (
    <>
      <SectionIntro text={t('usage.intro')} />
      {error && <StaleNotice error={error} retry={reload} />}
      <SettingsSection
        title={t('usage.dashboards')}
        wide
        action={
          <div className="row">
            <label className="field inline">
              <span>{t('usage.period')}</span>
              <select value={days} onChange={(e) => showOther(() => setDays(Number(e.target.value) as 30 | 90))}>
                {([30, 90] as const).map((n) => (
                  <option key={n} value={n}>
                    {t('usage.days', { n })}
                  </option>
                ))}
              </select>
            </label>
            <label className="field inline">
              <span>{t('usage.filter')}</span>
              <select value={filter} onChange={(e) => showOther(() => setFilter(e.target.value as Filter))}>
                {FILTERS.map((f) => (
                  <option key={f} value={f}>
                    {t(`usage.filter.${f}` as MessageKey)}
                  </option>
                ))}
              </select>
            </label>
          </div>
        }
      >
        <div className="set-row">
          {!data.names && <p className="muted small">{t('usage.namesOff')}</p>}
          {done && <Notice tone="good">{done}</Notice>}
          <ErrorText>{action.error}</ErrorText>
          {picked.length > 0 && (
            <div className="row">
              <button type="button" className="btn btn-danger btn-small" disabled={action.busy} onClick={archive}>
                {plural(picked.length, 'usage.archive.one', 'usage.archive.other')}
              </button>
            </div>
          )}
          {!shown.length && <p className="muted">{t('usage.none')}</p>}
        </div>
        {shown.length > 0 && <ListTable label={t('usage.dashboards')} columns={columns} rows={shown} rowKey={(d) => d.name} stackBelow={680} />}
      </SettingsSection>
      <SettingsSection title={t('usage.datasets')} wide>
        {data.unread_datasets.length ? (
          <ListTable
            label={t('usage.datasets')}
            rows={data.unread_datasets}
            rowKey={(d) => d.name}
            columns={[
              {
                key: 'name',
                kind: 'name',
                title: t('usage.col.dataset'),
                quietTitle: true,
                cell: (d) => (
                  <>
                    <Link className="lt-title" href={`/data/dataset/${encodeURIComponent(d.name)}`}>
                      {d.name}
                    </Link>
                    {d.description && <span className="lt-sub">{d.description}</span>}
                  </>
                ),
              },
            ]}
          />
        ) : (
          <div className="set-row">
            <p className="muted">{t('usage.datasets.none')}</p>
          </div>
        )}
      </SettingsSection>
      <SettingsSection title={t('usage.members', { n: data.days })} wide>
        {data.absent_members.length ? (
          <ListTable
            label={t('usage.members', { n: data.days })}
            rows={data.absent_members}
            rowKey={(m) => m.email}
            columns={[
              {
                key: 'person',
                kind: 'name',
                width: 'minmax(200px, 2fr)',
                title: t('admin.people.person'),
                cell: (m) => (
                  <>
                    <span className="lt-title">{m.name}</span>
                    <span className="lt-sub">{m.email}</span>
                  </>
                ),
              },
              { key: 'last', kind: 'text', width: 'max-content', title: t('usage.members.last'), cell: (m) => (m.signed_in_at ? relativeTime(m.signed_in_at) : t('usage.members.never')) },
            ]}
          />
        ) : (
          <div className="set-row">
            <p className="muted">{t('usage.members.none')}</p>
          </div>
        )}
      </SettingsSection>
    </>
  );
}
