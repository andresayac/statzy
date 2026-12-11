import { useId, useState, type FormEvent } from 'react';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { EVENT_KINDS, EVENT_LABEL_MAX, events as eventsApi, type CalendarEvent, type EventInput, type EventKind } from '../api';
import { t, type MessageKey } from '../i18n';
import { ErrorText, formatDay, Icon, LoadFailed, PageLoading, SettingsSection, StaleNotice, useAction, useLoad } from '../ui';

/** Days the calendar lists back from today, and ahead of it. */
const BACK_DAYS = 365;
const AHEAD_DAYS = 365;

const dayOffset = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

/** An event's days as people read them: one day, or the first and the last. */
function daysText(e: { day: string; end_day: string | null }): string {
  return e.end_day ? t('cal.range', { from: formatDay(e.day), to: formatDay(e.end_day) }) : formatDay(e.day);
}

const empty = (): EventInput => ({ day: dayOffset(0), end_day: null, label: '', kind: 'launch' });

/**
 * The team's calendar: what happened on a day, or over some days, written once by an editor or a lead. Time charts
 * with events="on" mark these days for the team's members, and the assistant reads them before it explains a change.
 * Everyone in the team reads it.
 */
export function CalendarPanel() {
  const from = dayOffset(-BACK_DAYS);
  const to = dayOffset(AHEAD_DAYS);
  const { data, error, reload } = useLoad(() => eventsApi.list(from, to), [from, to]);
  // The event being changed, or null for a new one.
  const [editing, setEditing] = useState<string | null>(null);
  const [form, setForm] = useState<EventInput>(empty);
  const action = useAction();
  if (!data) return error ? <LoadFailed error={error} retry={reload} /> : <PageLoading />;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void action.run(async () => {
      const input = { ...form, label: form.label.trim(), end_day: form.end_day || null };
      if (editing) await eventsApi.update(editing, input);
      else await eventsApi.create(input);
      setEditing(null);
      setForm(empty());
      await reload();
    });
  };
  const edit = (e: CalendarEvent) => {
    setEditing(e.id);
    setForm({ day: e.day, end_day: e.end_day, label: e.label, kind: e.kind });
    action.setError('');
  };
  const list = [...data.events].reverse();

  return (
    <SettingsSection wide title={t('cal.title')} description={t('cal.intro')}>
      {error && <StaleNotice error={error} retry={reload} />}
      {data.can_edit && <EventForm form={form} setForm={setForm} editing={editing !== null} busy={action.busy} onSubmit={submit} onCancel={() => { setEditing(null); setForm(empty()); }} />}
      <ErrorText>{action.error}</ErrorText>
      {list.length === 0 ? (
        <div className="set-row">
          <p className="muted">{t(data.can_edit ? 'cal.none' : 'cal.noneViewer')}</p>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="admin-table cal-table">
            <caption className="sr-only">{t('cal.title')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('cal.col.days')}</th>
                <th scope="col">{t('cal.col.event')}</th>
                <th scope="col">{t('cal.col.by')}</th>
                {data.can_edit && (
                  <th scope="col">
                    <span className="sr-only">{t('common.actions')}</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {list.map((e) => (
                <tr key={e.id} aria-current={editing === e.id ? 'true' : undefined}>
                  <td className="small cal-days">{daysText(e)}</td>
                  <td>
                    <span className={`tag cal-kind cal-${e.kind}`}>{t(`cal.kind.${e.kind}` as MessageKey)}</span> {e.label}
                  </td>
                  <td className="small muted">{e.created_by ?? '—'}</td>
                  {data.can_edit && (
                    <td className="actions">
                      <button type="button" className="btn btn-small btn-ghost" disabled={action.busy} aria-label={t('cal.edit', { label: e.label })} onClick={() => edit(e)}>
                        <Icon icon={Pencil} />
                        {t('cal.editGo')}
                      </button>
                      <button
                        type="button"
                        className="btn btn-small btn-ghost btn-danger-quiet"
                        disabled={action.busy}
                        aria-label={t('cal.delete', { label: e.label })}
                        onClick={() =>
                          void action.confirmRun(t('cal.confirmDelete', { label: e.label }), { danger: true, confirm: t('common.delete') }, async () => {
                            await eventsApi.remove(e.id);
                            if (editing === e.id) {
                              setEditing(null);
                              setForm(empty());
                            }
                            await reload();
                          })
                        }
                      >
                        <Icon icon={Trash2} />
                        {t('common.delete')}
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="set-row">
        <p className="muted small">{t('cal.charts')}</p>
      </div>
    </SettingsSection>
  );
}

function EventForm(props: {
  form: EventInput;
  setForm: (f: EventInput) => void;
  editing: boolean;
  busy: boolean;
  onSubmit: (e: FormEvent) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const { form, setForm } = props;
  return (
    <form className="set-row stack-tight cal-form" onSubmit={props.onSubmit} aria-labelledby={`${id}-title`}>
      <h3 id={`${id}-title`} className="small">
        {t(props.editing ? 'cal.editTitle' : 'cal.add')}
      </h3>
      <div className="row cal-fields">
        <label className="field">
          <span>{t('cal.day')}</span>
          <input type="date" required value={form.day} onChange={(e) => setForm({ ...form, day: e.target.value })} />
        </label>
        <label className="field">
          <span>{t('cal.endDay')}</span>
          <input type="date" value={form.end_day ?? ''} min={form.day} onChange={(e) => setForm({ ...form, end_day: e.target.value || null })} />
        </label>
        <label className="field">
          <span>{t('cal.kind')}</span>
          <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as EventKind })}>
            {EVENT_KINDS.map((k) => (
              <option key={k} value={k}>
                {t(`cal.kind.${k}` as MessageKey)}
              </option>
            ))}
          </select>
        </label>
        <label className="field grow">
          <span>{t('cal.label')}</span>
          <input required maxLength={EVENT_LABEL_MAX} value={form.label} placeholder={t('cal.labelHint')} onChange={(e) => setForm({ ...form, label: e.target.value })} />
        </label>
      </div>
      <div className="row">
        <button type="submit" className="btn btn-small btn-primary" disabled={props.busy || !form.label.trim() || !form.day}>
          {!props.editing && <Icon icon={Plus} />}
          {t(props.editing ? 'cal.save' : 'cal.addGo')}
        </button>
        {props.editing && (
          <button type="button" className="btn btn-small btn-ghost" onClick={props.onCancel}>
            {t('common.cancel')}
          </button>
        )}
      </div>
    </form>
  );
}
