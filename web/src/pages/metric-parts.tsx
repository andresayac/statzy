import { BadgeCheck, TriangleAlert } from 'lucide-react';
import type { Metric } from '../api';
import { t, type MessageKey } from '../i18n';
import { Icon } from '../ui';

/* A metric said in words and its status as a tag: in the catalog (MetricsPanel) and on a selection's card. */

/** How a metric's figure is worked out, in words: "Sum of sales in sales_by_campaign, where status == 'paid'". */
export function metricFigure(m: Pick<Metric, 'aggregate' | 'column' | 'dataset' | 'where'>): string {
  const what = m.column ? t(`metric.figure.${m.aggregate}` as MessageKey, { column: m.column }) : t('metric.figure.rows');
  return `${t('metric.figure', { what, dataset: m.dataset })}${m.where ? t('metric.figure.where', { where: m.where }) : ''}`;
}

/** A metric's status, as a tag: certified, certified on an older version of its dataset, or a draft. */
export function MetricStatusTag({ status }: { status: Metric['status'] }) {
  if (status === 'certified') {
    return (
      <span className="tag good">
        <Icon icon={BadgeCheck} />
        {t('metric.status.certified')}
      </span>
    );
  }
  if (status === 'stale') {
    return (
      <span className="tag warn" title={t('metric.status.stale.title')}>
        <Icon icon={TriangleAlert} />
        {t('metric.status.stale')}
      </span>
    );
  }
  return <span className="tag">{t('metric.status.draft')}</span>;
}
