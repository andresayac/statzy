import { BadgeCheck, Database, FileSpreadsheet, Plug } from 'lucide-react';
import { api } from '../api';
import { CONNECTION_KIND_NAMES, type ConnectionKind } from '../../../src/shared/connection-kind';
import { t, type MessageKey } from '../i18n';
import { Link, useLocation } from '../router';
import { useTabTitle } from '../tabs';
import { ErrorText, Icon, PageLoading, useLoad } from '../ui';
import { FilesPanel } from './FilesPanel';

const TABS = ['datasets', 'connections', 'files'] as const;
type Tab = (typeof TABS)[number];
const ICONS = { datasets: Database, connections: Plug, files: FileSpreadsheet } as const;

/**
 * Where the team's data comes from, in one place for everyone in it: its
 * datasets (certified first), the connections they read, and the files the team
 * imported. Changing connections and datasets stays in the team's settings,
 * for its leads, who get a link to each.
 */
export function DataPage() {
  const { query } = useLocation();
  const tab: Tab = (TABS as readonly string[]).includes(query.get('tab') ?? '') ? (query.get('tab') as Tab) : 'datasets';
  // The page is drawn again for another team (its key), so it reads once.
  const { data, error } = useLoad(() => api.teamData(), []);
  useTabTitle(`${t('nav.data')} · ${t(`data.tab.${tab}` as MessageKey)}`);

  return (
    <section className="page">
      <div className="page-head">
        <div>
          <h1>{t('nav.data')}</h1>
          <p className="muted">{t('data.subtitle')}</p>
        </div>
      </div>
      <nav className="tabs data-tabs" aria-label={t('nav.data')}>
        {TABS.map((key) => (
          <Link key={key} href={key === 'datasets' ? '/data' : `/data?tab=${key}`} className="tab-link" aria-current={tab === key ? 'page' : undefined}>
            <Icon icon={ICONS[key]} />
            {t(`data.tab.${key}` as MessageKey)}
          </Link>
        ))}
      </nav>
      <ErrorText>{error}</ErrorText>
      {tab === 'files' ? (
        <div className="panel">
          <FilesPanel sample />
        </div>
      ) : !data ? (
        !error && <PageLoading />
      ) : tab === 'datasets' ? (
        <div className="panel stack">
          <div className="section-head">
            <p className="muted">{t('data.datasets.intro')}</p>
            {data.can_manage && (
              <Link href={`/admin/t/${data.team}?tab=datasets`} className="btn btn-small">
                {t('data.manage')}
              </Link>
            )}
          </div>
          {data.datasets.length === 0 ? (
            <p className="muted">{t('data.datasets.none')}</p>
          ) : (
            <ul className="data-list">
              {data.datasets.map((d) => (
                <li key={d.name}>
                  <span className="data-name">
                    <code>{d.name}</code>
                    {d.certified && (
                      <span className="tag good">
                        <Icon icon={BadgeCheck} />
                        {t('data.certified')}
                      </span>
                    )}
                  </span>
                  {d.description && <span className="muted small">{d.description}</span>}
                  <span className="muted small">
                    {t('data.datasets.from', { connection: d.connection })}
                    {d.parameters.length ? ` · ${t('data.datasets.params', { list: d.parameters.join(', ') })}` : ''}
                    {d.built_on?.length ? ` · ${t('data.datasets.builtOn', { list: d.built_on.join(', ') })}` : ''}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <div className="panel stack">
          <div className="section-head">
            <p className="muted">{t('data.connections.intro')}</p>
            {data.can_manage && (
              <Link href={`/admin/t/${data.team}?tab=connections`} className="btn btn-small">
                {t('data.manage')}
              </Link>
            )}
          </div>
          {data.connections.length === 0 ? (
            <p className="muted">{t('data.connections.none')}</p>
          ) : (
            <ul className="data-list">
              {data.connections.map((c) => {
                const kind = (CONNECTION_KIND_NAMES as Record<string, string | undefined>)[c.kind as ConnectionKind] ?? c.kind;
                return (
                  <li key={c.name}>
                    <span className="data-name">
                      <strong>{c.name}</strong>
                      <span className="tag">{kind}</span>
                    </span>
                    {c.databases.length > 0 && <span className="muted small">{t('data.connections.databases', { list: c.databases.join(', ') })}</span>}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
