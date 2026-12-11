import { TriangleAlert } from 'lucide-react';
import type { DashboardData } from '../../api';
import { t } from '../../i18n';
import { formatDay, Icon } from '../../ui';

/** A newest value as the notice says it: a day, or the day of a time. */
const dayOf = (value: string | null) => (value ? formatDay(value.slice(0, 10)) : '–');

/**
 * Data on the page that arrives later than expected (its dataset's freshness check), or whose dataset no longer
 * gives some of its columns (the daily check of them): said quietly above the page, so an old number is not taken
 * for today's and an empty block is not taken for zero. Nothing when all of it is well.
 */
export function LateNotice({ data }: { data: DashboardData | null }) {
  const late = data?.late ?? [];
  const gone = data?.columns_gone ?? [];
  if (!late.length && !gone.length) return null;
  const first = late[0];
  const text = !first
    ? null
    : late.length === 1
      ? t('fresh.dashLate', { name: first.label, newest: dayOf(first.newest) })
      : t('fresh.dashLateMany', { names: late.map((l) => l.label).join(', ') });
  return (
    <>
      {text && (
        <p className="dash-late small" role="note">
          <Icon icon={TriangleAlert} />
          <span>{text}</span>
        </p>
      )}
      {gone.map((g) => (
        <p key={g.source} className="dash-late small" role="note">
          <Icon icon={TriangleAlert} />
          <span>{t('schema.dashGone', { name: g.label, columns: g.missing.join(', ') })}</span>
        </p>
      ))}
    </>
  );
}
