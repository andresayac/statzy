import { useEffect, useState, type FormEvent, useId } from 'react';
import { Mail } from 'lucide-react';
import { api, errorText, views as viewsApi, type Frequency, type PersonalDeliveries, type SavedView } from '../../api';
import { t } from '../../i18n';
import { Dialog, ErrorText, Icon, Notice } from '../../ui';
import { nextText, scheduleText, weekdayName } from './SchedulePanel';

const FREQUENCIES: Exclude<Frequency, 'hourly'>[] = ['daily', 'weekdays', 'weekly', 'monthly'];

/**
 * "Send it to me": anyone who sees the published dashboard has it sent to
 * themselves on a schedule, read as them, with the dashboard's filters or those
 * of a view, and stops it here or in Security. Up to three per dashboard.
 */
export function SendToMe({ name, title, onClose }: { name: string; title: string; onClose: () => void }) {
  const uid = useId();
  const [state, setState] = useState<PersonalDeliveries | null>(null);
  const [views, setViews] = useState<SavedView[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState('');
  const [frequency, setFrequency] = useState<Exclude<Frequency, 'hourly'>>('weekly');
  const [weekday, setWeekday] = useState(1);
  const [monthDay, setMonthDay] = useState(1);
  const [hour, setHour] = useState(8);
  const [view, setView] = useState('');
  const [pdf, setPdf] = useState(false);

  const load = () =>
    api.personalDeliveries(name).then(
      (r) => setState(r),
      (err: unknown) => setError(errorText(err, t('app.error'))),
    );
  useEffect(() => {
    void load();
    viewsApi.list(name).then(
      (r) => setViews(r.views),
      () => setViews([]),
    );
    // Read once for the dashboard the dialog is for.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name]);

  const run = (action: () => Promise<unknown>, said?: string) => {
    setBusy(true);
    setError('');
    setDone('');
    action()
      .then(async () => {
        await load();
        if (said) setDone(said);
      })
      .catch((err: unknown) => setError(errorText(err, t('app.error'))))
      .finally(() => setBusy(false));
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    run(
      () =>
        api.sendToMe(name, {
          frequency,
          hour,
          ...(frequency === 'weekly' ? { weekday } : {}),
          ...(frequency === 'monthly' ? { month_day: monthDay } : {}),
          ...(view ? { view } : {}),
          ...(pdf ? { attach_pdf: true } : {}),
        }),
      t('sendToMe.saved'),
    );
  };

  return (
    <Dialog onClose={onClose} labelledBy={`${uid}-send-to-me-title`} className="send-to-me">
      <div className="modal-head">
        <div className="stack-tight">
          <h2 id={`${uid}-send-to-me-title`}>{t('sendToMe.title')}</h2>
          <span className="muted small">{t('sendToMe.intro', { title })}</span>
        </div>
        <button type="button" className="btn" onClick={onClose}>
          {t('drill.close')}
        </button>
      </div>
      <div className="modal-body stack">
        {!state && !error && <p className="muted small">{t('app.loading')}</p>}
        {state && !state.mail && <Notice tone="warn" live={false}>{t('schedule.noMail')}</Notice>}
        {state && state.deliveries.length > 0 && (
          <ul className="send-to-me-list">
            {state.deliveries.map((d) => (
              <li key={d.id}>
                <Icon icon={Mail} />
                <span className="grow">
                  {scheduleText(d)}
                  {d.next_run_at && !d.paused && <span className="muted small"> · {t('schedule.next', { when: nextText(d.next_run_at, state.time_zone) })}</span>}
                  {d.paused && <span className="tag">{t('schedule.paused')}</span>}
                </span>
                <button type="button" className="btn btn-small btn-ghost" disabled={busy} onClick={() => run(() => api.deleteSchedule(d.id), t('sendToMe.stopped'))}>
                  {t('sendToMe.stop')}
                </button>
              </li>
            ))}
          </ul>
        )}
        {state?.mail && state.can_create && (
          <form className="send-to-me-form" onSubmit={submit}>
            <div className="row">
              <label className="field">
                <span>{t('schedule.form.frequency')}</span>
                <select value={frequency} onChange={(e) => setFrequency(e.target.value as Exclude<Frequency, 'hourly'>)}>
                  {FREQUENCIES.map((f) => (
                    <option key={f} value={f}>
                      {t(`schedule.frequency.${f}`)}
                    </option>
                  ))}
                </select>
              </label>
              {frequency === 'weekly' && (
                <label className="field">
                  <span>{t('schedule.form.weekday')}</span>
                  <select value={weekday} onChange={(e) => setWeekday(Number(e.target.value))}>
                    {[1, 2, 3, 4, 5, 6, 7].map((d) => (
                      <option key={d} value={d}>
                        {weekdayName(d)}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {frequency === 'monthly' && (
                <label className="field">
                  <span>{t('schedule.form.monthDay')}</span>
                  <select value={monthDay} onChange={(e) => setMonthDay(Number(e.target.value))}>
                    {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label className="field">
                <span>{t('schedule.form.hour')}</span>
                <select value={hour} onChange={(e) => setHour(Number(e.target.value))}>
                  {Array.from({ length: 24 }, (_, h) => h).map((h) => (
                    <option key={h} value={h}>
                      {`${String(h).padStart(2, '0')}:00`}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <p className="muted small">{t('schedule.form.timeZone', { zone: state.time_zone })}</p>
            {views.length > 0 && (
              <label className="field">
                <span>{t('sendToMe.view')}</span>
                <select value={view} onChange={(e) => setView(e.target.value)}>
                  <option value="">{t('sendToMe.noView')}</option>
                  {views.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.mine ? v.name : `${v.name} · ${v.owner}`}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {state.pdf && (
              <label className="views-option">
                <input type="checkbox" checked={pdf} onChange={(e) => setPdf(e.target.checked)} />
                {t('schedule.form.pdf')}
              </label>
            )}
            <button type="submit" className="btn btn-primary" disabled={busy}>
              <Icon icon={Mail} />
              {t('sendToMe.save')}
            </button>
          </form>
        )}
        {state?.mail && !state.can_create && state.published && <p className="muted small">{t('sendToMe.enough')}</p>}
        {done && <Notice tone="good">{done}</Notice>}
        <ErrorText>{error}</ErrorText>
      </div>
    </Dialog>
  );
}
