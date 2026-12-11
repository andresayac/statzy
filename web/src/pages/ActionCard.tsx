import { useState } from 'react';
import { Check, TriangleAlert, X } from 'lucide-react';
import { chat, errorText, type AppAction } from '../api';
import { currentLanguage, relativeTime, t, type MessageKey } from '../i18n';
import { ErrorText, Icon } from '../ui';

/** An argument's value as the person reads it. */
const shown = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));

/** Schedules the assistant proposes (src/ai/platform-actions.ts), kept under this application's name. */
const PLATFORM_APP = 'statzy';

/** When a proposed schedule runs, in words. */
function whenOf(args: Record<string, unknown>): string {
  const frequency = String(args['frequency'] ?? '');
  const at = `${String(args['hour'] ?? 0).padStart(2, '0')}:00`;
  const weekday = Number(args['weekday'] ?? 1);
  // 5 January 2026 was a Monday.
  const day = frequency === 'weekly' ? new Date(2026, 0, 4 + weekday).toLocaleDateString(currentLanguage(), { weekday: 'long' }) : String(args['month_day'] ?? '');
  return ['hourly', 'daily', 'weekdays', 'weekly', 'monthly'].includes(frequency) ? t(`schedule.when.${frequency}` as MessageKey, { at, day }) : frequency;
}

/** A proposed schedule's values, or a note to remember, as label and text. */
function platformRows(action: AppAction): [string, string][] {
  const a = action.args;
  if (action.tool === 'remember') {
    return [
      [t('action.arg.memoryFor'), t(a['scope'] === 'team' ? 'action.arg.memoryTeam' : 'action.arg.memoryMe')],
      [t('action.arg.note'), String(a['text'] ?? '')],
      ...(a['guide'] ? ([[t('action.arg.guide'), String(a['guide'])]] as [string, string][]) : []),
      ...(a['why'] ? ([[t('action.arg.why'), String(a['why'])]] as [string, string][]) : []),
    ];
  }
  const to = Array.isArray(a['recipients']) && a['recipients'].length ? (a['recipients'] as string[]).join(', ') : t('action.arg.toYou');
  if (action.tool === 'propose_scheduled_question') {
    return [
      [t('action.arg.question'), String(a['question'] ?? '')],
      [t('action.arg.when'), whenOf(a)],
      ...(a['alert_when'] ? ([[t('action.arg.alertWhen'), String(a['alert_when'])]] as [string, string][]) : []),
      [t('action.arg.recipients'), to],
    ];
  }
  return [
    [t('action.arg.dashboard'), String(a['dashboard'] ?? '')],
    [t('action.arg.when'), whenOf(a)],
    [t('action.arg.recipients'), to],
    ...(a['attach_pdf'] ? ([[t('action.arg.pdf'), '✓']] as [string, string][]) : []),
    ...(a['filters'] && Object.keys(a['filters'] as object).length ? ([[t('action.arg.filters'), shown(a['filters'])]] as [string, string][]) : []),
  ];
}

/**
 * An action in one of the team's applications that the assistant proposed:
 * it has not run. The person sees exactly what would be sent and confirms it
 * (it runs, once) or rejects it; then the card says how it went.
 */
export function ActionCard(props: { conversation: string | null; action: AppAction; readOnly?: boolean | undefined; onDecided?: (action: AppAction) => void }) {
  const [action, setAction] = useState(props.action);
  const [busy, setBusy] = useState<'confirm' | 'reject' | null>(null);
  const [error, setError] = useState('');
  const pending = action.status === 'pending';
  const decide = (decision: 'confirm' | 'reject') => {
    if (!props.conversation) return;
    setBusy(decision);
    setError('');
    chat.decideAction(props.conversation, action.id, decision).then(
      (r) => {
        setBusy(null);
        setAction(r.action);
        props.onDecided?.(r.action);
      },
      (err: unknown) => {
        setBusy(null);
        setError(errorText(err));
      },
    );
  };
  const platform = action.app === PLATFORM_APP;
  const args: [string, string][] = platform ? platformRows(action) : Object.entries(action.args).map(([k, v]) => [k, shown(v)]);
  const kind = action.tool === 'propose_delivery' ? 'delivery' : action.tool === 'remember' ? 'memory' : 'question';
  const headline = platform
    ? t(`action.platform.${pending ? 'asks.' : ''}${kind}` as MessageKey)
    : t(pending ? 'action.asks' : 'action.title', { app: action.app, tool: action.title ?? action.tool });
  return (
    <section className={`chat-action status-${action.status}`} aria-label={t('action.title', { app: action.app, tool: action.tool })}>
      <div className="row chat-action-head">
        {pending && <Icon icon={TriangleAlert} />}
        <strong>{headline}</strong>
      </div>
      {pending && <p className="small">{t(!platform ? 'action.notRun' : kind === 'memory' ? 'action.platform.notYetMemory' : 'action.platform.notYet')}</p>}
      {args.length > 0 ? (
        <dl className="chat-action-args small">
          {args.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="muted small">{t('action.noArgs')}</p>
      )}
      {pending && !props.readOnly && (
        <div className="row">
          <button type="button" className="btn btn-small btn-primary" disabled={busy !== null} onClick={() => decide('confirm')}>
            <Icon icon={Check} />
            {busy === 'confirm' ? t('action.running') : t('action.confirm')}
          </button>
          <button type="button" className="btn btn-small btn-ghost" disabled={busy !== null} onClick={() => decide('reject')}>
            <Icon icon={X} />
            {t('action.reject')}
          </button>
          <span className="muted small">{t('action.expires', { when: new Date(action.expires_at).toLocaleTimeString(currentLanguage(), { hour: '2-digit', minute: '2-digit' }) })}</span>
        </div>
      )}
      {!pending && (
        <p className="small" role="status">
          {action.status === 'failed' || action.status === 'expired' ? (
            <span className="warn-text">
              <Icon icon={TriangleAlert} /> {t(`action.status.${action.status}` as MessageKey)}
            </span>
          ) : (
            <span className={action.status === 'done' ? 'chat-action-done' : 'muted'}>{t(`action.status.${action.status}` as MessageKey)}</span>
          )}
          {action.decided_at && <span className="muted"> · {relativeTime(action.decided_at)}</span>}
        </p>
      )}
      {action.result && (
        <details className="small" open={action.status === 'failed'}>
          <summary>{t('action.answer')}</summary>
          <pre className="chat-action-result">{action.result}</pre>
        </details>
      )}
      <ErrorText small>{error}</ErrorText>
    </section>
  );
}
