import { useState } from 'react';
import { ChevronLeft, ChevronRight, Download } from 'lucide-react';
import { admin, isAiRole, type AiSpending as Spending } from '../api';
import { currentLanguage, plural, t, usualLocale } from '../i18n';
import { toCsv } from '../../../src/shared/csv';
import { formatUsd, Icon, LoadFailed, SettingsSection, useLoad } from '../ui';

/** YYYY-MM of a date, and the month before or after one. */
const monthOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
function shift(month: string, by: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return monthOf(new Date(y, m - 1 + by, 1));
}

/** The days of a month, each with what it cost (nothing on the days nobody used the assistant). */
function everyDay(data: Spending): { day: string; usd: number }[] {
  const [y, m] = data.month.split('-').map(Number) as [number, number];
  const count = new Date(y, m, 0).getDate();
  const by = new Map(data.days.map((d) => [d.day, d.usd]));
  return Array.from({ length: count }, (_, i) => {
    const day = `${data.month}-${String(i + 1).padStart(2, '0')}`;
    return { day, usd: by.get(day) ?? 0 };
  });
}

const taskName = (purpose: string | null) =>
  purpose === 'probe' ? t('ai.spending.probe') : purpose === 'eval' ? t('ai.spending.eval') : purpose && isAiRole(purpose) ? t(`ai.role.${purpose}`) : t('ai.spending.otherTask');

/** One CSV of the month: a row per team, person, model, task and day, written as every other download is. */
export function csvOf(data: Spending, locale: string): string {
  const usd = (v: number) => Math.round(v * 10_000) / 10_000;
  const rows: (string | number)[][] = [];
  for (const r of data.teams) rows.push(['team', r.name, usd(r.usd)]);
  for (const r of data.people) rows.push(['person', r.email ?? '', usd(r.usd)]);
  for (const r of data.models) rows.push(['model', r.model, usd(r.usd)]);
  for (const r of data.purposes) rows.push(['task', r.purpose ?? '', usd(r.usd)]);
  for (const r of data.days) rows.push(['day', r.day, usd(r.usd)]);
  return toCsv([{ name: 'kind' }, { name: 'name' }, { name: 'usd' }], rows, locale);
}

function download(data: Spending) {
  const url = URL.createObjectURL(new Blob([csvOf(data, usualLocale())], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `assistant-spending-${data.month}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Breakdown({ title, rows }: { title: string; rows: { key: string; name: string; usd: number }[] }) {
  if (!rows.length) return null;
  return (
    <table className="admin-table spend-table">
      <caption>{title}</caption>
      <tbody>
        {rows.map((r) => (
          <tr key={r.key}>
            <td>{r.name}</td>
            <td className="num">{formatUsd(r.usd)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * What the assistant cost in a month: each day, and by team, person, model and
 * task, with how much of the input the prompt cache served. For organization
 * admins; a CSV takes it elsewhere.
 */
export function AiSpending({ org }: { org: string }) {
  const [month, setMonth] = useState(() => monthOf(new Date()));
  const { data, error, reload } = useLoad(() => admin.aiSpending(org, month), [org, month]);
  const name = new Date(`${month}-01T12:00:00`).toLocaleDateString(currentLanguage(), { month: 'long', year: 'numeric' });
  const nav = (
    <div className="row">
      <button type="button" className="btn btn-small btn-ghost" aria-label={t('ai.spending.prev')} onClick={() => setMonth(shift(month, -1))}>
        <Icon icon={ChevronLeft} />
      </button>
      <span className="spend-month">{name}</span>
      <button type="button" className="btn btn-small btn-ghost" aria-label={t('ai.spending.next')} disabled={month >= monthOf(new Date())} onClick={() => setMonth(shift(month, 1))}>
        <Icon icon={ChevronRight} />
      </button>
      {data && data.calls > 0 && (
        <button type="button" className="btn btn-small" onClick={() => download(data)}>
          <Icon icon={Download} />
          {t('ai.spending.csv')}
        </button>
      )}
    </div>
  );
  if (!data) {
    return (
      <SettingsSection wide title={t('ai.spending.title')} description={t('ai.spending.desc')} action={nav}>
        <div className="set-row">{error ? <LoadFailed error={error} retry={reload} compact /> : <p className="muted">{t('app.loading')}</p>}</div>
      </SettingsSection>
    );
  }
  const days = everyDay(data);
  const top = Math.max(...days.map((d) => d.usd), 0.0001);
  const read = data.tokens.cache_read;
  const cached = read / Math.max(1, data.tokens.input + read + data.tokens.cache_write);
  return (
    <SettingsSection wide title={t('ai.spending.title')} description={t('ai.spending.desc')} action={nav}>
      {data.calls === 0 ? (
        <p className="set-row muted">{t('ai.spending.none')}</p>
      ) : (
        <div className="set-row spend">
          <p>
            <strong>{formatUsd(data.total_usd)}</strong> {plural(data.calls, 'ai.spending.calls.one', 'ai.spending.calls.other')}
            {read > 0 && <span className="muted"> · {t('ai.spending.cache', { pct: new Intl.NumberFormat(currentLanguage(), { style: 'percent' }).format(cached) })}</span>}
          </p>
          <div className="spend-days" role="img" aria-label={t('ai.spending.days')}>
            {days.map((d) => (
              <i key={d.day} title={`${d.day}: ${formatUsd(d.usd)}`} style={{ height: `${Math.max(d.usd > 0 ? 4 : 0, (d.usd / top) * 100)}%` }} />
            ))}
          </div>
          <div className="spend-tables">
            <Breakdown title={t('ai.spending.byTeam')} rows={data.teams.map((r) => ({ key: r.team, name: r.name, usd: r.usd }))} />
            <Breakdown title={t('ai.spending.byPerson')} rows={data.people.map((r, i) => ({ key: r.email ?? `gone-${i}`, name: r.name ?? t('ai.spending.gone'), usd: r.usd }))} />
            <Breakdown title={t('ai.spending.byModel')} rows={data.models.map((r) => ({ key: `${r.provider}:${r.model}`, name: r.model, usd: r.usd }))} />
            <Breakdown title={t('ai.spending.byTask')} rows={data.purposes.map((r) => ({ key: r.purpose ?? 'none', name: taskName(r.purpose), usd: r.usd }))} />
          </div>
        </div>
      )}
    </SettingsSection>
  );
}
