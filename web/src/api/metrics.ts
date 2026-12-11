/** The team's catalog of metrics: named figures said once on a dataset, certified by leads. */

import { enc, request } from './client';
import type { Metric, MetricInput, MetricPreview } from '../../../src/shared/api/metrics';
export { METRIC_AGGREGATES, type Metric, type MetricAggregate, type MetricInput, type MetricPreview, type MetricStatus } from '../../../src/shared/api/metrics';

export interface MetricCatalog {
  metrics: Metric[];
  can_edit: boolean;
  can_certify: boolean;
  /** The team's datasets a metric may be said on, certified first, with their columns. */
  datasets: { name: string; certified: boolean; columns: { name: string; type: string }[] }[];
}

export const metricsApi = {
  list: () => request<MetricCatalog>('GET', '/api/metrics'),
  save: (input: MetricInput) => request<{ metric: Metric }>('POST', '/api/metrics', input),
  preview: (input: MetricInput) => request<{ preview: MetricPreview }>('POST', '/api/metrics/preview', input),
  certify: (name: string, on: boolean) => request<{ metric: Metric }>('POST', `/api/metrics/${enc(name)}/certify`, { on }),
  remove: (name: string) => request<{ ok: true }>('DELETE', `/api/metrics/${enc(name)}`),
};
