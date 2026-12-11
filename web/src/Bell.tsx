import { Fragment, useEffect, useState } from 'react';
import { AtSign, Bell as BellIcon, Blocks, BookOpen, CalendarClock, Clock, Columns3, FileWarning, MessageSquare, Settings2, Share2, Sigma } from 'lucide-react';
import { api, errorText } from './api';
import type { NotificationItem, NotificationKind, NotificationPref } from './api/dashboards';
import { relativeTime, t, type MessageKey } from './i18n';
import { useNavigate } from './router';
import { ErrorText, formatDay, Icon, Popover, Switch } from './ui';

/**
 * The bell at the end of the top bar: what the app has to tell the person (a mention, a dashboard shared with
 * them, a review waiting, a schedule that stopped, data that arrives late, a table whose address failed), newest first, grouped by day. Each
 * one leads where it happened; each kind can be turned off. The count of unread ones comes with /api/me and is
 * read again when the window comes back to the front.
 */

const ICONS: Record<NotificationKind, typeof BellIcon> = {
  'comment.mention': AtSign,
  'comment.reply': MessageSquare,
  'dashboard.shared': Share2,
  'component.review': Blocks,
  'schedule.paused': CalendarClock,
  'schedule.failing': CalendarClock,
  'dataset.late': Clock,
  'file.refresh_failed': FileWarning,
  'dataset.schema_changed': Columns3,
  'guide.suggestion': BookOpen,
  'metric.proposed': Sigma,
};

/** How often the count may be read again when the window comes back, at most. */
const RECOUNT_MS = 60_000;

/** A notification's words, in the person's language, from the names it carries. */
export function notificationText(n: Pick<NotificationItem, 'kind' | 'subject'>): string {
  const s = n.subject;
  const vars: Record<string, string> = { ...s };
  if (n.kind === 'dataset.late' && s['newest']) vars['newest'] = formatDay(s['newest'].slice(0, 10));
  if (n.kind === 'schedule.paused' || n.kind === 'schedule.failing') vars['what'] = t(s['what'] === 'investigation' ? 'notif.what.question' : 'notif.what.delivery');
  // A dataset that stopped running, or that lost columns, or only changed their types.
  if (n.kind === 'dataset.schema_changed') return t(s['failed'] ? 'notif.dataset.schema_failed' : s['missing'] ? 'notif.dataset.schema_changed' : 'notif.dataset.schema_types', vars);
  return t(`notif.${n.kind}` as MessageKey, vars);
}

export function Bell(props: { unread: number; activeTeam: string | null }) {
  const [unread, setUnread] = useState(props.unread);
  useEffect(() => setUnread(props.unread), [props.unread]);
  // The count, read again when the window comes back to the front: what came meanwhile shows without a loop.
  useEffect(() => {
    let last = Date.now();
    const back = () => {
      if (document.visibilityState !== 'visible' || Date.now() - last < RECOUNT_MS) return;
      last = Date.now();
      api.notifications().then(
        (r) => setUnread(r.unread),
        () => undefined,
      );
    };
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, []);
  const label = unread ? t('notif.titleUnread', { n: unread }) : t('notif.title');
  return (
    <Popover
      className="btn btn-ghost btn-icon bell"
      align="end"
      role="dialog"
      title={label}
      panelClass="menu bell-panel"
      label={
        <>
          <Icon icon={BellIcon} />
          {unread > 0 && (
            <span className="bell-count" aria-hidden="true">
              {unread > 99 ? '99+' : unread}
            </span>
          )}
        </>
      }
    >
      {(close) => <BellPanel activeTeam={props.activeTeam} onUnread={setUnread} onClose={close} />}
    </Popover>
  );
}

function BellPanel(props: { activeTeam: string | null; onUnread: (n: number) => void; onClose: () => void }) {
  const go = useNavigate();
  const [items, setItems] = useState<NotificationItem[] | null>(null);
  const [error, setError] = useState('');
  const [prefs, setPrefs] = useState<NotificationPref[] | null>(null);
  const [choosing, setChoosing] = useState(false);
  useEffect(() => {
    let live = true;
    api.notifications().then(
      (r) => {
        if (!live) return;
        setItems(r.items);
        props.onUnread(r.unread);
      },
      (err: unknown) => live && setError(errorText(err)),
    );
    return () => {
      live = false;
    };
    // Read once, when the panel opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const open = (n: NotificationItem) => {
    if (!n.read) void api.readNotifications({ ids: [n.id] }).then((r) => props.onUnread(r.unread), () => undefined);
    props.onClose();
    // One of another team: that team first, then the place, with the page read anew.
    if (props.activeTeam && n.team !== props.activeTeam) {
      void api.switchTeam(n.team).then(() => location.assign(n.subject.href), (err: unknown) => setError(errorText(err)));
      return;
    }
    go(n.subject.href);
  };

  const readAll = () => {
    void api.readNotifications({ all: true }).then(
      (r) => {
        props.onUnread(r.unread);
        setItems((now) => (now ?? []).map((n) => ({ ...n, read: true })));
      },
      (err: unknown) => setError(errorText(err)),
    );
  };

  const choose = () => {
    setChoosing((v) => !v);
    if (!prefs) api.notificationPrefs().then((r) => setPrefs(r.kinds), (err: unknown) => setError(errorText(err)));
  };

  // Grouped by day, newest first: today, yesterday, then the date.
  const groups: { day: string; items: NotificationItem[] }[] = [];
  for (const n of items ?? []) {
    const day = n.created_at.slice(0, 10);
    const last = groups.at(-1);
    if (last && last.day === day) last.items.push(n);
    else groups.push({ day, items: [n] });
  }
  const today = new Date().toISOString().slice(0, 10);
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const dayLabel = (day: string) => (day === today ? t('notif.today') : day === yesterday ? t('notif.yesterday') : formatDay(day));

  return (
    <div className="bell-body" aria-label={t('notif.title')}>
      <div className="bell-head">
        <strong>{t('notif.title')}</strong>
        <span className="row">
          {items?.some((n) => !n.read) && (
            <button type="button" className="btn btn-small btn-ghost" onClick={readAll}>
              {t('notif.readAll')}
            </button>
          )}
          <button type="button" className="btn btn-small btn-ghost btn-icon" aria-expanded={choosing} title={t('notif.choose')} aria-label={t('notif.choose')} onClick={choose}>
            <Icon icon={Settings2} />
          </button>
        </span>
      </div>
      <ErrorText small>{error}</ErrorText>
      {choosing ? (
        <div className="bell-prefs">
          <p className="muted small">{t('notif.chooseHint')}</p>
          {prefs?.map((p) => {
            const change = (c: { in_app?: boolean; email?: boolean }) =>
              void api.setNotificationPref(p.kind, c).then(
                (r) => setPrefs(r.kinds),
                (err: unknown) => setError(errorText(err)),
              );
            return (
              <Fragment key={p.kind}>
                <label className="bell-pref">
                  <span>{t(`notif.kind.${p.kind}` as MessageKey)}</span>
                  <Switch checked={p.in_app} onChange={(on) => change({ in_app: on })} />
                </label>
                {p.email !== undefined && (
                  <label className="bell-pref bell-pref-email">
                    <span className="muted small">{t('notif.byEmail')}</span>
                    <Switch checked={p.email} onChange={(on) => change({ email: on })} />
                  </label>
                )}
              </Fragment>
            );
          })}
        </div>
      ) : items === null ? (
        !error && <p className="muted small">{t('app.loading')}</p>
      ) : items.length === 0 ? (
        <p className="muted small bell-empty">{t('notif.none')}</p>
      ) : (
        <div className="bell-list">
          {groups.map((g) => (
            <section key={g.day} aria-label={dayLabel(g.day)}>
              <p className="menu-label">{dayLabel(g.day)}</p>
              <ul>
                {g.items.map((n) => (
                  <li key={n.id}>
                    <button type="button" className={`bell-item${n.read ? '' : ' unread'}`} onClick={() => open(n)}>
                      <Icon icon={ICONS[n.kind] ?? BellIcon} />
                      <span className="bell-text">
                        <span>{notificationText(n)}</span>
                        <span className="muted small">
                          {relativeTime(n.created_at)}
                          {props.activeTeam && n.team !== props.activeTeam ? ` · ${n.team}` : ''}
                        </span>
                      </span>
                      {!n.read && <span className="bell-dot" aria-label={t('notif.unread')} />}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
