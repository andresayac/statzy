import { useState } from 'react';
import { api } from '../../api';
import { t } from '../../i18n';
import { ErrorText, useLoad } from '../../ui';

/**
 * How often a dashboard was opened lately, and by how many people, for those who may change it: counts only, never
 * names (who reads what across the team is the leads' usage page). A visit counts once in half an hour.
 */
export function ReadsPanel({ name }: { name: string }) {
  const [days, setDays] = useState<30 | 90>(30);
  const { data, error } = useLoad(() => api.usage(name, days), [name, days]);
  const count = (n: number) => n.toLocaleString();
  return (
    <section className="reads-panel stack">
      <h3 className="subhead">{t('reads.title')}</h3>
      <label className="field inline">
        <span>{t('usage.period')}</span>
        <select value={days} onChange={(e) => setDays(Number(e.target.value) as 30 | 90)}>
          {([30, 90] as const).map((n) => (
            <option key={n} value={n}>
              {t('usage.days', { n })}
            </option>
          ))}
        </select>
      </label>
      {error ? (
        <ErrorText small>{error}</ErrorText>
      ) : !data ? (
        <p className="muted small">{t('app.loading')}</p>
      ) : data.opens + data.link_opens === 0 ? (
        <p className="muted small">{t('reads.none')}</p>
      ) : (
        <dl className="sso-facts">
          <dt>{t('usage.col.opens')}</dt>
          <dd>{count(data.opens)}</dd>
          <dt>{t('usage.col.readers')}</dt>
          <dd>{count(data.readers)}</dd>
          <dt>{t('reads.links')}</dt>
          <dd>{count(data.link_opens)}</dd>
        </dl>
      )}
      <p className="muted small">{t('reads.hint')}</p>
    </section>
  );
}
