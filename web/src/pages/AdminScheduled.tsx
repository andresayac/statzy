import { CalendarClock, Mail, Sparkles, TriangleAlert } from 'lucide-react';
import { admin, type TeamScheduled } from '../api';
import { hasMessage, plural, relativeTime, t, type MessageKey } from '../i18n';
import { Link } from '../router';
import { confirmAction, ErrorText, Icon, ListTable, LoadFailed, PageLoading, SettingsSection, useAction, useLoad } from '../ui';
import { scheduleText } from './dashboard/SchedulePanel';

type Delivery = TeamScheduled['deliveries'][number];
type Investigation = TeamScheduled['investigations'][number];

/** How a scheduled thing last went, in words: its error by its code, or that it ran. */
function lastText(prefix: 'schedule' | 'inv', row: { last_status: string | null; last_error: string | null; last_run_at: string | null; failures: number }) {
  if (row.last_error) {
    const key = `${prefix}.error.${row.last_error}`;
    const said = hasMessage(key) ? t(key as MessageKey) : row.last_error;
    return row.failures > 1 ? `${said} ${t('scheduled.failures', { n: row.failures })}` : said;
  }
  return row.last_run_at ? t('scheduled.lastRan', { when: relativeTime(row.last_run_at) }) : t('scheduled.notYet');
}

/**
 * Everything a team has scheduled, for its leads: the deliveries and alerts of
 * its dashboards (to whom, how often, how the last went), the questions
 * scheduled for the analysis assistant (the question, never its answers) and
 * the extracts. A lead pauses, resumes or deletes any delivery or question.
 */
export function Scheduled({ team }: { team: string }) {
  const { data, error, reload } = useLoad(() => admin.scheduled(team), [team]);
  const action = useAction();
  if (!data) return error ? <LoadFailed error={error} retry={reload} /> : <PageLoading />;

  const pause = (kind: 'deliveries' | 'investigations', id: string, paused: boolean) =>
    void action.run(async () => {
      await admin.pauseScheduled(team, kind, id, paused);
      await reload();
    });
  const remove = async (kind: 'deliveries' | 'investigations', id: string, what: string) => {
    if (!(await confirmAction(t('scheduled.deleteConfirm', { what }), { danger: true, confirm: t('common.delete') }))) return;
    void action.run(async () => {
      await admin.deleteScheduled(team, kind, id);
      await reload();
    });
  };
  const state = (row: { paused: boolean; last_error: string | null; failures: number }) =>
    row.paused ? (
      <span className="tag">{t('schedule.paused')}</span>
    ) : row.last_error && row.failures > 0 ? (
      <span className="small warn-text">
        <Icon icon={TriangleAlert} />
        {t('scheduled.failing')}
      </span>
    ) : null;
  const buttons = (kind: 'deliveries' | 'investigations', row: { id: string; paused: boolean }, what: string) => (
    <>
      <button type="button" className="btn btn-small btn-ghost" disabled={action.busy} onClick={() => pause(kind, row.id, !row.paused)}>
        {row.paused ? t('schedule.resume') : t('schedule.pause')}
      </button>
      <button type="button" className="btn btn-small btn-ghost btn-danger-quiet" disabled={action.busy} onClick={() => void remove(kind, row.id, what)}>
        {t('common.delete')}
      </button>
    </>
  );

  return (
    <>
      <ErrorText>{action.error}</ErrorText>
      <SettingsSection wide title={plural(data.deliveries.length, 'scheduled.deliveries.one', 'scheduled.deliveries.other')} description={t('scheduled.deliveries.intro')}>
        {data.deliveries.length === 0 ? (
          <div className="set-row">
            <p className="muted">{t('scheduled.deliveries.none')}</p>
          </div>
        ) : (
          <ListTable
            label={t('scheduled.deliveries.title')}
            rows={data.deliveries}
            rowKey={(d: Delivery) => d.id}
            stackBelow={1000}
            columns={[
              {
                key: 'what',
                kind: 'name',
                width: 'minmax(200px, 1.4fr)',
                title: t('scheduled.col.what'),
                cell: (d: Delivery) => (
                  <>
                    <span className="lt-title">
                      <Icon icon={Mail} />
                      <Link href={`/d/${encodeURIComponent(d.dashboard)}`}>{d.title}</Link>
                      {d.kind === 'alert' && <span className="tag">{t('scheduled.alert')}</span>}
                      {state(d)}
                    </span>
                    <span className="lt-sub">
                      {d.personal ? t('scheduled.toThemselves', { name: d.by }) : t('scheduled.by', { name: d.by, n: d.recipients + d.outside })}
                    </span>
                  </>
                ),
              },
              { key: 'when', kind: 'text', width: 'minmax(0, 1fr)', title: t('scheduled.col.when'), cell: (d: Delivery) => scheduleText(d) },
              { key: 'last', kind: 'text', width: 'minmax(0, 1.3fr)', title: t('scheduled.col.last'), cell: (d: Delivery) => lastText('schedule', d) },
              { key: 'actions', kind: 'controls', width: 'max-content', title: t('common.actions'), quietTitle: true, cell: (d: Delivery) => buttons('deliveries', d, d.title) },
            ]}
          />
        )}
      </SettingsSection>

      <SettingsSection wide title={plural(data.investigations.length, 'scheduled.investigations.one', 'scheduled.investigations.other')} description={t('scheduled.investigations.intro')}>
        {data.investigations.length === 0 ? (
          <div className="set-row">
            <p className="muted">{t('scheduled.investigations.none')}</p>
          </div>
        ) : (
          <ListTable
            label={t('scheduled.investigations.title')}
            rows={data.investigations}
            rowKey={(i: Investigation) => i.id}
            stackBelow={1000}
            columns={[
              {
                key: 'what',
                kind: 'name',
                width: 'minmax(200px, 1.6fr)',
                title: t('scheduled.col.what'),
                cell: (i: Investigation) => (
                  <>
                    <span className="lt-title">
                      <Icon icon={Sparkles} />
                      <span className="ellipsis">{i.question}</span>
                      {state(i)}
                    </span>
                    <span className="lt-sub">{t('scheduled.by', { name: i.by, n: i.recipients })}</span>
                  </>
                ),
              },
              { key: 'when', kind: 'text', width: 'minmax(0, 1fr)', title: t('scheduled.col.when'), cell: (i: Investigation) => scheduleText(i) },
              { key: 'last', kind: 'text', width: 'minmax(0, 1.3fr)', title: t('scheduled.col.last'), cell: (i: Investigation) => lastText('inv', i) },
              { key: 'actions', kind: 'controls', width: 'max-content', title: t('common.actions'), quietTitle: true, cell: (i: Investigation) => buttons('investigations', i, i.question.slice(0, 80)) },
            ]}
          />
        )}
      </SettingsSection>

      <SettingsSection
        wide
        title={plural(data.extracts.length, 'scheduled.extracts.one', 'scheduled.extracts.other')}
        description={t('scheduled.extracts.intro')}
        action={
          <Link href={`/admin/t/${team}?tab=extracts`} className="btn btn-small">
            <Icon icon={CalendarClock} />
            {t('team.tab.extracts')}
          </Link>
        }
      >
        {data.extracts.length === 0 ? (
          <div className="set-row">
            <p className="muted">{t('scheduled.extracts.none')}</p>
          </div>
        ) : (
          <ListTable
            label={t('team.tab.extracts')}
            rows={data.extracts}
            rowKey={(e) => e.id}
            columns={[
              { key: 'table', kind: 'name', width: 'minmax(180px, 1fr)', title: t('scheduled.col.what'), cell: (e) => <code>{e.table_name}</code> },
              { key: 'dataset', kind: 'text', width: 'minmax(0, 1fr)', title: t('ext.dataset'), cell: (e) => e.dataset },
              {
                key: 'last',
                kind: 'text',
                width: 'minmax(0, 1.2fr)',
                title: t('scheduled.col.last'),
                cell: (e) => (e.paused ? t('schedule.paused') : e.last_error ? e.last_error : e.last_run_at ? t('scheduled.lastRan', { when: relativeTime(e.last_run_at) }) : t('scheduled.notYet')),
              },
            ]}
          />
        )}
      </SettingsSection>
    </>
  );
}
