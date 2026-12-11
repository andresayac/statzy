import { randomBytes } from 'node:crypto';
import { log } from './log.js';
import { webhookSignature } from './channels.js';
import type { Db } from './db.js';
import type { McpServices } from './mcp.js';
import { outboundFetch } from './outbound.js';
import { UserError } from './errors.js';
import type { AuditSinkStatus } from './shared/api/admin.js';
export type { AuditSinkStatus } from './shared/api/admin.js';

/**
 * An organization's activity log, sent as it grows to an address of its own (PLAT-13): its entries in id order, in
 * batches of JSON lines, each batch signed like a webhook channel's posts (x-statzy-signature: t=…,v1=HMAC-SHA256
 * of "t.body"). The cursor moves only when the receiver answers 2xx, so one that is down loses nothing: what it has
 * not taken is kept past the organization's retention until it does (retention.ts). Ids are taken when an entry is
 * written and entries commit in any order, so only entries up to the highest settled id are sent (settledId): one
 * still being written below the cursor would never be sent.
 */

/** Entries in one post, and posts in one round per organization. */
export const SINK_BATCH = 500;
const ROUNDS = 6;
const TIMEOUT_MS = 15_000;

interface Sealed {
  url: string;
  key: string;
}

function checkUrl(value: unknown): URL {
  let url: URL;
  try {
    url = new URL(typeof value === 'string' ? value.trim() : '');
  } catch {
    throw new UserError('Give the address that receives the log: https://…', 'invalid', 'audit_sink.url');
  }
  if (url.protocol !== 'https:') throw new UserError('The address that receives the log starts with https://.', 'invalid', 'audit_sink.url');
  return url;
}

/** Sets where the log goes; the signing key comes back this once (the receiver checks each post with it). */
export async function setAuditSink(services: McpServices, organizationId: string, url: unknown, userId: string): Promise<{ host: string; signing_key: string }> {
  const at = checkUrl(url);
  const key = randomBytes(32).toString('base64url');
  const sealed = services.pool.box.seal(JSON.stringify({ url: at.toString(), key } satisfies Sealed));
  await services.db.query(
    `INSERT INTO organization_audit_sinks (organization_id, host, secret, created_by) VALUES ($1, $2, $3, $4)
     ON CONFLICT (organization_id) DO UPDATE SET host = EXCLUDED.host, secret = EXCLUDED.secret, created_by = EXCLUDED.created_by,
       created_at = now(), last_error = NULL, sending_until = NULL`,
    [organizationId, at.host, sealed, userId],
  );
  return { host: at.host, signing_key: key };
}

export async function removeAuditSink(services: McpServices, organizationId: string): Promise<void> {
  await services.db.query('DELETE FROM organization_audit_sinks WHERE organization_id = $1', [organizationId]);
}

export async function auditSinkStatus(services: McpServices, organizationId: string): Promise<AuditSinkStatus | null> {
  const [row] = await services.db.query<{ host: string; created_at: Date; last_ok_at: Date | null; last_error: string | null; waiting: number | string }>(
    `SELECT s.host, s.created_at, s.last_ok_at, s.last_error,
            (SELECT count(*) FROM audit_log a WHERE a.organization_id = s.organization_id AND a.id > s.last_sent_id) AS waiting
       FROM organization_audit_sinks s WHERE s.organization_id = $1`,
    [organizationId],
  );
  if (!row) return null;
  return {
    host: row.host,
    created_at: new Date(row.created_at).toISOString(),
    last_ok_at: row.last_ok_at ? new Date(row.last_ok_at).toISOString() : null,
    last_error: row.last_error,
    waiting: Number(row.waiting),
  };
}

/** One entry as a line of the posts: what the activity page shows, with the organization and team by name. */
interface Line {
  id: number;
  at: string;
  organization: string;
  team: string | null;
  action: string;
  target: string;
  actor: { name: string; email: string } | null;
  details: Record<string, unknown>;
}

/**
 * The highest id of the log below which no entry is still being written, or null when one is. A share lock on the
 * table is granted only once no transaction that wrote to it is open; NOWAIT keeps it from queuing ahead of
 * writers (who would then wait for it): when one is open the log is sent at the next round instead.
 */
export async function settledId(db: Db): Promise<number | null> {
  try {
    return await db.transaction(async (tx) => {
      await tx.query('LOCK TABLE audit_log IN SHARE MODE NOWAIT');
      const [row] = await tx.query<{ id: number | string | null }>('SELECT max(id) AS id FROM audit_log');
      return Number(row?.id ?? 0);
    });
  } catch (err) {
    if ((err as { code?: unknown }).code === '55P03') return null;
    throw err;
  }
}

/**
 * Sends what each organization's receiver has not taken yet. Each organization is claimed just before its entries
 * are sent (for a little longer than sending them may take), so two server processes do not send the same entries
 * at once, and a process lets go only of its own claim. Delivery is at least once: a process that stops between the
 * receiver's answer and noting it sends that batch again, so a receiver tells entries apart by their id. Returns the
 * entries sent.
 */
export async function sendAuditSinks(services: McpServices): Promise<number> {
  const db = services.db;
  const settled = await settledId(db);
  if (settled === null) return 0;
  const due = await db.query<{ organization_id: string }>(
    `SELECT s.organization_id FROM organization_audit_sinks s
      WHERE (s.sending_until IS NULL OR s.sending_until < now())
        AND EXISTS (SELECT 1 FROM audit_log a WHERE a.organization_id = s.organization_id AND a.id > s.last_sent_id AND a.id <= $1)`,
    [settled],
  );
  let sent = 0;
  for (const { organization_id: org } of due) {
    const [claim] = await db.query<{ until: string }>(
      `UPDATE organization_audit_sinks SET sending_until = now() + interval '2 minutes'
        WHERE organization_id = $1 AND (sending_until IS NULL OR sending_until < now())
        RETURNING sending_until::text AS until`,
      [org],
    );
    // Another process took it since.
    if (!claim) continue;
    try {
      sent += await sendOne(services, org, settled);
    } catch (err) {
      // One organization's failure (a key that no longer opens its receiver's address) does not stop the others'.
      const error = `The log could not be sent: ${(err instanceof Error ? err.message : String(err)).slice(0, 250)}`;
      await db.query('UPDATE organization_audit_sinks SET last_error = $2 WHERE organization_id = $1', [org, error]).catch(() => undefined);
      log.error('audit-sink', 'Sending an organization’s activity log failed', err);
    } finally {
      await db.query('UPDATE organization_audit_sinks SET sending_until = NULL WHERE organization_id = $1 AND sending_until::text = $2', [org, claim.until]);
    }
  }
  return sent;
}

async function sendOne(services: McpServices, organizationId: string, settled: number): Promise<number> {
  const db = services.db;
  const [sink] = await db.query<{ secret: string; last_sent_id: number | string }>('SELECT secret, last_sent_id FROM organization_audit_sinks WHERE organization_id = $1', [organizationId]);
  if (!sink) return 0;
  const sealed = JSON.parse(services.pool.box.open(sink.secret)) as Sealed;
  let cursor = Number(sink.last_sent_id);
  let sent = 0;
  for (let round = 0; round < ROUNDS; round++) {
    const rows = await db.query<{ id: number | string; created_at: Date; action: string; target: string; details: Record<string, unknown>; actor_name: string | null; actor_email: string | null; team: string | null; organization: string }>(
      `SELECT a.id, a.created_at, a.action, a.target, a.details, u.name AS actor_name, u.email AS actor_email,
              CASE WHEN t.id IS NULL THEN NULL ELSE o.slug || '/' || t.slug END AS team, o.slug AS organization
         FROM audit_log a
         JOIN organizations o ON o.id = a.organization_id
         LEFT JOIN users u ON u.id = a.actor_id
         LEFT JOIN teams t ON t.id = a.team_id
        WHERE a.organization_id = $1 AND a.id > $2 AND a.id <= $4
        ORDER BY a.id LIMIT $3`,
      [organizationId, cursor, SINK_BATCH, settled],
    );
    if (!rows.length) break;
    const lines: Line[] = rows.map((r) => ({
      id: Number(r.id),
      at: new Date(r.created_at).toISOString(),
      organization: r.organization,
      team: r.team,
      action: r.action,
      target: r.target,
      actor: r.actor_name !== null ? { name: r.actor_name, email: r.actor_email ?? '' } : null,
      details: r.details ?? {},
    }));
    const body = `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`;
    let error = '';
    try {
      const res = await outboundFetch(sealed.url, {
        method: 'POST',
        headers: { 'content-type': 'application/x-ndjson', 'user-agent': 'Statzy', 'x-statzy-signature': webhookSignature(sealed.key, Math.floor(Date.now() / 1000), body) },
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) error = `The receiver answered ${res.status}.`;
    } catch (err) {
      error = (err instanceof Error ? err.message : String(err)).slice(0, 300);
    }
    if (error) {
      await db.query('UPDATE organization_audit_sinks SET last_error = $2 WHERE organization_id = $1', [organizationId, error]);
      break;
    }
    cursor = lines.at(-1)!.id;
    sent += lines.length;
    // Never back: a cursor another process moved further stays where it is.
    await db.query('UPDATE organization_audit_sinks SET last_sent_id = greatest(last_sent_id, $2), last_ok_at = now(), last_error = NULL WHERE organization_id = $1', [organizationId, cursor]);
    if (rows.length < SINK_BATCH) break;
  }
  return sent;
}

/** Sends the log every so often (a minute by default). The timer never keeps the process alive. */
export function startAuditSinks(services: McpServices, everyMs = 60_000): NodeJS.Timeout {
  let running = false;
  const once = async () => {
    if (running) return;
    running = true;
    try {
      await sendAuditSinks(services);
    } catch (err) {
      log.error('audit-sink', 'Sending the activity logs failed', err);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void once(), everyMs);
  timer.unref();
  return timer;
}
