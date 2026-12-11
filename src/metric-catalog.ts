import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Principal } from './auth.js';
import type { Db } from './db.js';
import { UserError } from './errors.js';
import { notify, teamLeads } from './notifications.js';
import { METRIC_AGGREGATES, type Metric, type MetricInput, type MetricPreview, type MetricStatus } from './shared/api/metrics.js';
import { aggregate, conditionColumns, parseCondition, parseFormatSpec, rowFilter } from './shared/template.js';
import { Workspace, type Services } from './workspace.js';

export { METRIC_AGGREGATES, type Metric, type MetricInput, type MetricPreview, type MetricStatus };

/**
 * The team's catalog of metrics: a name for a figure people mean the same way everywhere ("Revenue"), said once
 * as an aggregate of a column of one of the team's datasets, over the rows a condition keeps; the same terms an
 * alert or a key figure uses, so nothing new is generated: no SQL is written from a metric. A person or the
 * assistant drafts one; a lead certifies it for the version of its dataset it reads then. A new version of that
 * dataset leaves the metric certified on an older version until a lead looks again. Metrics stay optional and
 * few: they say what the team agreed a word means, and the assistant prefers them; nothing requires one.
 */

export const METRIC_NAME = /^[a-z][a-z0-9_]{0,62}$/;
/** Metrics a team keeps at most: a catalog of the figures that matter, not of every column. */
export const MAX_METRICS = 200;

export const MetricInputSchema = z.object({
  name: z.string().regex(METRIC_NAME, 'a name is lowercase letters, digits and underscores, starting with a letter, such as net_revenue'),
  title: z.string().trim().min(1).max(80),
  definition: z.string().trim().max(1000).default(''),
  dataset: z.string().min(1).max(64),
  column: z.string().min(1).max(200).nullable().default(null),
  aggregate: z.enum(METRIC_AGGREGATES),
  where: z.string().trim().max(200).nullable().default(null),
  format: z.string().trim().max(40).nullable().default(null),
  better: z.enum(['up', 'down']).nullable().default(null),
  synonyms: z.array(z.string().trim().max(60)).max(10).default([]),
});

interface Row {
  id: string;
  name: string;
  title: string;
  definition: string;
  dataset_id: string;
  dataset: string;
  dataset_version: number;
  column_name: string | null;
  aggregate: Metric['aggregate'];
  row_filter: string | null;
  format: string | null;
  better: 'up' | 'down' | null;
  synonyms: string[];
  source: 'web' | 'assistant';
  certified_at: Date | string | null;
  certified_version: number | null;
  certified_name: string | null;
  updated_name: string | null;
  updated_at: Date | string;
  created_by: string | null;
}

const SELECT = `SELECT m.id, m.name, m.title, m.definition, m.dataset_id, d.name AS dataset, d.version AS dataset_version, m.column_name, m.aggregate,
                       m.row_filter, m.format, m.better, m.synonyms, m.source, m.certified_at, m.certified_version, c.name AS certified_name,
                       u.name AS updated_name, m.updated_at, m.created_by
                  FROM metrics m JOIN datasets d ON d.id = m.dataset_id
                  LEFT JOIN users c ON c.id = m.certified_by LEFT JOIN users u ON u.id = m.updated_by`;

const iso = (v: Date | string | null) => (v === null ? null : new Date(v).toISOString());

function view(r: Row): Metric {
  const status: MetricStatus = r.certified_at === null ? 'draft' : r.certified_version === r.dataset_version ? 'certified' : 'stale';
  return {
    name: r.name,
    title: r.title,
    definition: r.definition,
    dataset: r.dataset,
    column: r.column_name,
    aggregate: r.aggregate,
    where: r.row_filter,
    format: r.format,
    better: r.better,
    synonyms: r.synonyms ?? [],
    status,
    certified_by: r.certified_at === null ? null : r.certified_name,
    certified_at: iso(r.certified_at),
    by_assistant: r.source === 'assistant',
    updated_by: r.updated_name,
    updated_at: iso(r.updated_at)!,
  };
}

/** The team's metrics, certified ones first, then by title. */
export async function listMetrics(db: Db, teamId: string): Promise<Metric[]> {
  const rows = await db.query<Row>(`${SELECT} WHERE m.team_id = $1 ORDER BY (m.certified_at IS NULL), lower(m.title), m.name`, [teamId]);
  return rows.map(view);
}

async function rowOf(db: Db, teamId: string, name: string): Promise<Row | undefined> {
  return (await db.query<Row>(`${SELECT} WHERE m.team_id = $1 AND m.name = $2`, [teamId, name]))[0];
}

const notFound = (name: string) => new UserError(`There is no metric "${name}" in this team.`, 'not_found', 'metric.not_found', { p1: name });

export async function metricOf(db: Db, teamId: string, name: string): Promise<Metric> {
  const r = await rowOf(db, teamId, name);
  if (!r) throw notFound(name);
  return view(r);
}

/** The metrics defined on one of the team's datasets, as a selection card or an answer names them. */
export async function metricsOn(db: Db, teamId: string, dataset: string): Promise<Metric[]> {
  return (await listMetrics(db, teamId)).filter((m) => m.dataset === dataset);
}

/**
 * A metric's terms checked against the team's data: its dataset is the team's, its column and its condition's
 * columns are columns the dataset gives, its format is a format. The dataset's id and version come back.
 */
async function checked(db: Db, teamId: string, raw: unknown): Promise<{ input: MetricInput; datasetId: string }> {
  const parsed = MetricInputSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const what = `${first?.path.join('.') || 'metric'}: ${first?.message ?? 'not valid'}`;
    throw new UserError(`The metric is not complete: ${what}.`, 'invalid', 'metric.invalid', { p1: what });
  }
  const m = parsed.data;
  const [ds] = await db.query<{ id: string; columns: { name: string }[] }>('SELECT id, columns FROM datasets WHERE team_id = $1 AND name = $2', [teamId, m.dataset]);
  if (!ds) throw new UserError(`There is no dataset "${m.dataset}" in this team.`, 'invalid', 'metric.no_dataset', { p1: m.dataset });
  const columns = ds.columns.map((c) => c.name);
  const known = (column: string) => {
    if (!columns.includes(column)) {
      throw new UserError(`The dataset "${m.dataset}" gives no column "${column}". Its columns: ${columns.join(', ')}.`, 'invalid', 'metric.no_column', {
        p1: m.dataset,
        p2: column,
        p3: columns.join(', '),
      });
    }
  };
  if (m.column) known(m.column);
  else if (m.aggregate !== 'count') throw new UserError(`Name the column whose values ${m.aggregate} gathers; only count works without one.`, 'invalid', 'metric.column_needed', { p1: m.aggregate });
  if (m.where) {
    if (!parseCondition(m.where)) {
      throw new UserError(`"${m.where}" is not a condition: write it as a page does, such as status == 'paid' or amount > 0.`, 'invalid', 'metric.bad_where', { p1: m.where });
    }
    for (const c of conditionColumns(m.where)) known(c);
  }
  if (m.format && !parseFormatSpec(m.format)) throw new UserError(`"${m.format}" is not a format, such as num, money:EUR or pct.`, 'invalid', 'metric.bad_format', { p1: m.format });
  // Each word once, whatever its case, and not the title again.
  const seen = new Set([m.title.toLowerCase()]);
  const synonyms = m.synonyms.filter((s) => s && !seen.has(s.toLowerCase()) && seen.add(s.toLowerCase()));
  return { input: { ...m, where: m.where || null, format: m.format || null, synonyms }, datasetId: ds.id };
}

/**
 * Saves a metric, new or changed, as a draft or keeping what is certified: changing the figure (its dataset,
 * column, aggregate or condition) takes the certification away. A certified metric is changed by a lead only,
 * and never by the assistant, whose drafts wait in the leads' bell.
 */
export async function saveMetric(db: Db, who: Principal, raw: unknown, by: 'web' | 'assistant' = 'web'): Promise<Metric> {
  if (who.role === 'viewer') {
    throw new UserError('Your role in this team is viewer: you can read the metrics but not write them. Ask your team lead for the editor role.', 'forbidden', 'metric.viewer');
  }
  const { input, datasetId } = await checked(db, who.teamId, raw);
  const had = await rowOf(db, who.teamId, input.name);
  if (had?.certified_at) {
    if (by === 'assistant') {
      throw new UserError(
        `The metric "${input.name}" is certified: a team lead changes it, in Data › Metrics. Tell the person what you would change and why.`,
        'forbidden',
        'metric.certified_assistant',
        { p1: input.name },
      );
    }
    if (who.role !== 'lead') {
      throw new UserError(`"${had.title}" is certified: only a team lead changes it.`, 'forbidden', 'metric.certified_lead', { p1: had.title });
    }
  }
  if (!had) {
    const [{ n } = { n: 0 }] = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM metrics WHERE team_id = $1', [who.teamId]);
    if (n >= MAX_METRICS) throw new UserError(`A team keeps at most ${MAX_METRICS} metrics: a lead can delete one it no longer uses.`, 'invalid', 'metric.too_many', { p1: MAX_METRICS });
  }
  const sameFigure =
    had !== undefined && had.dataset_id === datasetId && had.column_name === input.column && had.aggregate === input.aggregate && had.row_filter === input.where;
  const values = [input.title, input.definition, datasetId, input.column, input.aggregate, input.where, input.format, input.better, input.synonyms, who.userId];
  if (had) {
    await db.query(
      `UPDATE metrics SET title = $3, definition = $4, dataset_id = $5, column_name = $6, aggregate = $7, row_filter = $8, format = $9, better = $10,
              synonyms = $11, updated_by = $12, updated_at = now(), source = $13
              ${sameFigure ? '' : ', certified_by = NULL, certified_at = NULL, certified_version = NULL'}
        WHERE team_id = $1 AND name = $2`,
      [who.teamId, input.name, ...values, by],
    );
  } else {
    await db.query(
      `INSERT INTO metrics (id, team_id, name, title, definition, dataset_id, column_name, aggregate, row_filter, format, better, synonyms, created_by, updated_by, source)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $13, $14)`,
      [randomUUID(), who.teamId, input.name, ...values, by],
    );
  }
  // A draft the assistant wrote waits for the team's leads, in their bell.
  if (by === 'assistant') {
    await notify(db, {
      userIds: (await teamLeads(db, who.teamId)).filter((id) => id !== who.userId),
      teamId: who.teamId,
      kind: 'metric.proposed',
      by: who.userId,
      subject: { href: `/data?tab=metrics&metric=${encodeURIComponent(input.name)}`, metric: input.title, by: who.userName },
    }).catch(() => undefined);
  }
  return metricOf(db, who.teamId, input.name);
}

/** A lead certifies a metric for the version of its dataset it reads now, or takes the certification away. */
export async function certifyMetric(db: Db, who: Principal, name: string, on: boolean): Promise<Metric> {
  if (who.role !== 'lead') throw new UserError('Only a team lead certifies a metric.', 'forbidden', 'metric.lead_only');
  const rows = await db.query(
    on
      ? `UPDATE metrics m SET certified_by = $3, certified_at = now(), certified_version = d.version FROM datasets d
          WHERE d.id = m.dataset_id AND m.team_id = $1 AND m.name = $2 RETURNING m.id`
      : 'UPDATE metrics SET certified_by = NULL, certified_at = NULL, certified_version = NULL WHERE team_id = $1 AND name = $2 AND $3::uuid IS NOT NULL RETURNING id',
    [who.teamId, name, who.userId],
  );
  if (!rows.length) throw notFound(name);
  return metricOf(db, who.teamId, name);
}

/** Deletes a metric: a lead, or whoever wrote a draft nobody certified. */
export async function deleteMetric(db: Db, who: Principal, name: string): Promise<{ title: string }> {
  const r = await rowOf(db, who.teamId, name);
  if (!r) throw notFound(name);
  const mine = r.created_by === who.userId && r.certified_at === null && who.role !== 'viewer';
  if (who.role !== 'lead' && !mine) {
    throw new UserError('Only a team lead deletes a metric, or whoever wrote a draft nobody certified yet.', 'forbidden', 'metric.delete_forbidden');
  }
  await db.query('DELETE FROM metrics WHERE id = $1', [r.id]);
  return { title: r.title };
}

/**
 * A metric's value now, worked out as a page works out a key figure: its dataset run with its parameters'
 * defaults, the rows its condition keeps, its aggregate over its column. To check a definition before saving it.
 */
export async function previewMetric(services: Services, who: Principal, raw: unknown, signal?: AbortSignal): Promise<MetricPreview> {
  const { input } = await checked(services.db, who.teamId, raw);
  const result = await new Workspace(services, who).datasetRows(input.dataset, {}, signal, { source: 'metric' });
  const names = result.columns.map((c) => c.name);
  const objects = result.rows.map((row) => Object.fromEntries(names.map((n, i) => [n, (row as unknown[])[i]])));
  const kept = input.where ? objects.filter(rowFilter(input.where)) : objects;
  const value = input.column ? aggregate(kept.map((r) => r[input.column!]), input.aggregate) : kept.length;
  return { value: typeof value === 'number' && Number.isFinite(value) ? value : null, rows: objects.length, kept: kept.length, truncated: result.truncated };
}

/** Before a dataset goes: the metrics said on it, which would lose their figure. */
export async function metricsUsing(db: Db, teamId: string, dataset: string): Promise<string[]> {
  const rows = await db.query<{ title: string }>(
    'SELECT m.title FROM metrics m JOIN datasets d ON d.id = m.dataset_id WHERE m.team_id = $1 AND d.name = $2 ORDER BY lower(m.title)',
    [teamId, dataset],
  );
  return rows.map((r) => r.title);
}

/** A word as a metric could be named: lowercase, single spaces, no punctuation around it. */
const word = (text: string) =>
  text
    .toLowerCase()
    .replace(/[\s ]+/g, ' ')
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
    .trim();

/**
 * Key figures of a page labelled like one of the team's metrics (its title or a synonym) that read another dataset
 * or another column. Said when the dashboard is saved, so the same word does not mean two numbers. How the rows
 * become one number is left alone: a figure often reads the one row a dataset already summed.
 */
export function metricMismatches(
  doc: { html: string; data?: Record<string, { dataset: string }> | undefined },
  metrics: readonly Metric[],
): { label: string; metric: Metric; reads: string }[] {
  if (!metrics.length) return [];
  const byWord = new Map<string, Metric>();
  for (const m of metrics) for (const w of [m.title, ...m.synonyms]) if (word(w)) byWord.set(word(w), m);
  const out: { label: string; metric: Metric; reads: string }[] = [];
  for (const tag of doc.html.matchAll(/<pt-kpi\b[^>]*>/gi)) {
    const attr = (name: string) => new RegExp(`\\s${name}\\s*=\\s*(["'])(.*?)\\1`, 'i').exec(tag[0])?.[2];
    const label = attr('label');
    const metric = label ? byWord.get(word(label)) : undefined;
    if (!label || !metric) continue;
    const source = attr('data');
    const dataset = source && Object.hasOwn(doc.data ?? {}, source) ? doc.data![source]!.dataset : undefined;
    // A label with a binding ({{…}}) or a source the page does not declare: the validator says what is wrong with it.
    if (!dataset) continue;
    const column = attr('value') ?? null;
    if (dataset !== metric.dataset || (metric.column !== null && column !== metric.column)) {
      out.push({ label, metric, reads: column ? `${dataset}.${column}` : dataset });
    }
  }
  return out;
}
