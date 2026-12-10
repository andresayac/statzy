import { useEffect, useState, useId } from 'react';
import { Mail } from 'lucide-react';
import { api, errorText, isApiError, type Schedule } from '../api';
import { t } from '../i18n';
import { Link } from '../router';
import { ErrorText, Icon } from '../ui';
import { scheduleText } from './dashboard/SchedulePanel';

/**
 * The dashboards the person has sent to themselves ("Send it to me"), in the
 * team they work in, each stopped with one click. Nothing shows when they
 * have none, or no team.
 */
export function MyDeliveries() {
  const uid = useId();
  const [list, setList] = useState<(Schedule & { dashboard: string; title: string })[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = () =>
    api.myDeliveries().then(
      (r) => setList(r.deliveries),
      // Without a team there is nothing of a team to list.
      (err: unknown) => (isApiError(err, 403) ? setList([]) : setError(errorText(err, t('app.error')))),
    );
  useEffect(() => {
    void load();
  }, []);

  if (!error && (!list || list.length === 0)) return null;
  const stop = (id: string) => {
    setBusy(true);
    api
      .deleteSchedule(id)
      .then(load)
      .catch((err: unknown) => setError(errorText(err, t('app.error'))))
      .finally(() => setBusy(false));
  };
  return (
    <section className="panel stack" aria-labelledby={`${uid}-my-deliveries`}>
      <h2 className="row" id={`${uid}-my-deliveries`}>
        <Icon icon={Mail} />
        {t('myDeliveries.title')}
      </h2>
      <p className="muted">{t('myDeliveries.intro')}</p>
      <ErrorText>{error}</ErrorText>
      <ul className="send-to-me-list">
        {(list ?? []).map((d) => (
          <li key={d.id}>
            <span className="grow">
              <Link href={`/d/${encodeURIComponent(d.dashboard)}`}>{d.title}</Link>
              <span className="muted small"> · {scheduleText(d)}</span>
              {d.paused && <span className="tag">{t('schedule.paused')}</span>}
            </span>
            <button type="button" className="btn btn-small btn-ghost" disabled={busy} onClick={() => stop(d.id)} aria-label={t('myDeliveries.stopOf', { title: d.title })}>
              {t('sendToMe.stop')}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
