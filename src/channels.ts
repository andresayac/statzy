import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import type { Db } from './db.js';
import { UserError } from './errors.js';
import type { McpServices } from './mcp.js';
import { outboundFetch } from './outbound.js';
import { CHANNEL_KINDS, type ChannelKind, type TeamChannel } from './shared/api/admin.js';
export { CHANNEL_KINDS } from './shared/api/admin.js';
export type { ChannelKind, TeamChannel } from './shared/api/admin.js';

/**
 * A team's channels: places outside the platform where its deliveries and
 * alerts are posted, next to the people they are emailed to. A Slack incoming
 * webhook, a Microsoft Teams Workflows webhook (an Adaptive Card), or any
 * address that takes a signed JSON post (automation tools turn that into
 * anything else). Their addresses are credentials: sealed, never shown again.
 * A team's leads create them, where the organization allows it; what is posted
 * is what a delivery's email says (its key figures, an alert's sentence, a
 * link), never its files.
 */

/** Channels one team keeps. */
export const MAX_CHANNELS = 20;
const TRIES = 3;
const TIMEOUT_MS = 10_000;

/** What a channel gets: a title, its lines, the key figures and a link, in the team's language. */
export interface ChannelNotice {
  event: 'delivery' | 'alert.firing' | 'alert.resolved' | 'alert' | 'test';
  title: string;
  lines: string[];
  figures: { label: string; value: string; change?: string }[];
  url: string;
  open: string;
  footer: string;
  /** The team's reference, organization/team: it stays when the team is renamed. */
  team: string;
  /** The team's name, as people read it. */
  team_name: string;
  dashboard?: string;
}

interface Sealed {
  url: string;
  /** A webhook's signing key: the receiver checks X-Statzy-Signature with it. */
  key?: string;
}

const cleanName = (value: unknown) => {
  const name = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  if (!name || name.length > 60) throw new UserError('Give the channel a name of up to 60 characters.', 'invalid', 'channel.name');
  return name;
};

/** A channel's address: https, and for Slack its webhook host. */
function checkUrl(kind: ChannelKind, value: unknown): URL {
  let url: URL;
  try {
    url = new URL(typeof value === 'string' ? value.trim() : '');
  } catch {
    throw new UserError('Paste the address the channel gave you: https://…', 'invalid', 'channel.url');
  }
  if (url.protocol !== 'https:') throw new UserError('A channel’s address starts with https://.', 'invalid', 'channel.url');
  if (kind === 'slack' && url.hostname !== 'hooks.slack.com') throw new UserError('A Slack channel’s address is an incoming webhook: https://hooks.slack.com/services/…', 'invalid', 'channel.slack_url');
  return url;
}

/** Whether the organization of a team lets it post to channels outside the platform. */
export async function channelsAllowed(db: Db, teamId: string): Promise<boolean> {
  const [row] = await db.query<{ allowed: boolean }>('SELECT o.channels_allowed AS allowed FROM teams t JOIN organizations o ON o.id = t.organization_id WHERE t.id = $1', [teamId]);
  return Boolean(row?.allowed);
}

export async function listChannels(db: Db, teamId: string): Promise<TeamChannel[]> {
  const rows = await db.query<{ id: string; name: string; kind: ChannelKind; host: string; created_by: string | null; last_ok_at: Date | string | null; last_error: string | null }>(
    `SELECT c.id, c.name, c.kind, c.host, u.name AS created_by, c.last_ok_at, c.last_error
       FROM team_channels c LEFT JOIN users u ON u.id = c.created_by WHERE c.team_id = $1 ORDER BY lower(c.name)`,
    [teamId],
  );
  return rows.map((r) => ({ ...r, last_ok_at: r.last_ok_at ? new Date(r.last_ok_at).toISOString() : null }));
}

/** A new channel; a webhook's signing key comes in this answer only. */
export async function createChannel(services: McpServices, teamId: string, userId: string, input: { name?: unknown; kind?: unknown; url?: unknown }) {
  if (!(await channelsAllowed(services.db, teamId))) {
    throw new UserError('This organization does not let teams post outside the platform. An organization admin turns it on.', 'forbidden', 'channel.not_allowed');
  }
  const kind = input.kind;
  if (typeof kind !== 'string' || !(CHANNEL_KINDS as readonly string[]).includes(kind)) throw new UserError('A channel is slack, teams or webhook.', 'invalid', 'channel.kind');
  const name = cleanName(input.name);
  const url = checkUrl(kind as ChannelKind, input.url);
  const key = kind === 'webhook' ? randomBytes(32).toString('base64url') : undefined;
  const sealed: Sealed = { url: url.toString(), ...(key ? { key } : {}) };
  const id = randomUUID();
  await services.db.transaction(async (tx) => {
    const [count] = await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM team_channels WHERE team_id = $1', [teamId]);
    if (count!.n >= MAX_CHANNELS) throw new UserError(`A team keeps ${MAX_CHANNELS} channels at most.`, 'invalid', 'channel.too_many', { p1: MAX_CHANNELS });
    const taken = await tx.query('SELECT 1 FROM team_channels WHERE team_id = $1 AND lower(name) = lower($2)', [teamId, name]);
    if (taken.length) throw new UserError(`There is a channel "${name}" already.`, 'invalid', 'channel.taken', { p1: name });
    await tx.query('INSERT INTO team_channels (id, team_id, name, kind, host, secret, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)', [
      id,
      teamId,
      name,
      kind,
      url.hostname,
      services.pool.box.seal(JSON.stringify(sealed)),
      userId,
    ]);
  });
  return { id, name, kind: kind as ChannelKind, host: url.hostname, ...(key ? { signing_key: key } : {}) };
}

/** A channel's sealed address and key; null when it can no longer be opened (the installation's key changed). */
function openSealed(services: McpServices, secret: string): Sealed | null {
  try {
    const sealed = JSON.parse(services.pool.box.open(secret)) as Sealed;
    return typeof sealed?.url === 'string' ? sealed : null;
  } catch {
    return null;
  }
}

/**
 * A channel's new name, new address or new signing key, keeping its id: the
 * deliveries that post to it carry on. A new key comes in this answer only;
 * the old one stops working at once.
 */
export async function updateChannel(services: McpServices, teamId: string, id: string, input: { name?: unknown; url?: unknown; new_key?: unknown }) {
  if (!(await channelsAllowed(services.db, teamId))) {
    throw new UserError('This organization does not let teams post outside the platform. An organization admin turns it on.', 'forbidden', 'channel.not_allowed');
  }
  const [row] = /^[0-9a-f-]{36}$/i.test(id)
    ? await services.db.query<{ name: string; kind: ChannelKind; host: string; secret: string }>('SELECT name, kind, host, secret FROM team_channels WHERE id = $1 AND team_id = $2', [id, teamId])
    : [];
  if (!row) throw new UserError('There is no such channel in this team.', 'not_found', 'channel.not_found');
  const name = input.name === undefined ? row.name : cleanName(input.name);
  const url = input.url === undefined || input.url === '' ? null : checkUrl(row.kind, input.url);
  const newKey = input.new_key === true;
  if (newKey && row.kind !== 'webhook') throw new UserError('Only a webhook channel has a signing key.', 'invalid', 'channel.no_key');
  const old = openSealed(services, row.secret);
  if (!old && !url) throw new UserError('This channel’s address can no longer be read: paste it again.', 'invalid', 'channel.unreadable');
  // A webhook whose key could not be read gets a new one with its new address.
  const key = row.kind !== 'webhook' ? undefined : newKey || !old?.key ? randomBytes(32).toString('base64url') : old.key;
  const sealed: Sealed = { url: url ? url.toString() : old!.url, ...(key ? { key } : {}) };
  const host = url ? url.hostname : row.host;
  await services.db.transaction(async (tx) => {
    const taken = await tx.query('SELECT 1 FROM team_channels WHERE team_id = $1 AND lower(name) = lower($2) AND id <> $3', [teamId, name, id]);
    if (taken.length) throw new UserError(`There is a channel "${name}" already.`, 'invalid', 'channel.taken', { p1: name });
    // A new address has not been tried yet: how the old one went no longer says anything.
    await tx.query(
      `UPDATE team_channels SET name = $3, host = $4, secret = $5${url ? ', last_ok_at = NULL, last_error = NULL' : ''} WHERE id = $1 AND team_id = $2`,
      [id, teamId, name, host, services.pool.box.seal(JSON.stringify(sealed))],
    );
  });
  const shown = key && key !== old?.key;
  return { id, name, kind: row.kind, host, ...(shown ? { signing_key: key } : {}) };
}

export async function removeChannel(db: Db, teamId: string, id: string) {
  const gone = /^[0-9a-f-]{36}$/i.test(id) ? await db.query('DELETE FROM team_channels WHERE id = $1 AND team_id = $2 RETURNING id', [id, teamId]) : [];
  if (!gone.length) throw new UserError('There is no such channel in this team.', 'not_found', 'channel.not_found');
  return { id };
}

/** The team's channels by their ids, checked: what a delivery may post to. */
export async function teamChannelIds(db: Db, teamId: string, input: unknown): Promise<string[]> {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input) || input.length > MAX_CHANNELS || !input.every((x) => typeof x === 'string')) {
    throw new UserError('channels must list the ids of the team’s channels.', 'invalid', 'channel.list');
  }
  const ids = [...new Set(input as string[])];
  if (!ids.length) return [];
  if (!(await channelsAllowed(db, teamId))) throw new UserError('This organization does not let teams post outside the platform.', 'forbidden', 'channel.not_allowed');
  const known = await db.query<{ id: string }>('SELECT id FROM team_channels WHERE team_id = $1 AND id::text = ANY($2::text[])', [teamId, ids]);
  if (known.length !== ids.length) throw new UserError('One of those channels is not the team’s.', 'invalid', 'channel.not_found');
  return ids;
}

/** A Slack message: a header, the lines, the figures as fields, a button. */
const escapeSlack = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);

function slackBody(n: ChannelNotice) {
  const text = (s: string) => ({ type: 'mrkdwn', text: escapeSlack(s) });
  return {
    // The text notifications and old clients show: escaped as the blocks are.
    text: escapeSlack(n.title),
    blocks: [
      { type: 'header', text: { type: 'plain_text', text: n.title.slice(0, 150) } },
      ...(n.lines.length ? [{ type: 'section', text: text(n.lines.join('\n')) }] : []),
      ...(n.figures.length
        ? [{ type: 'section', fields: n.figures.slice(0, 10).map((f) => text(`*${f.label}*\n${f.value}${f.change ? `  (${f.change})` : ''}`)) }]
        : []),
      { type: 'actions', elements: [{ type: 'button', text: { type: 'plain_text', text: n.open.slice(0, 75) }, url: n.url }] },
      { type: 'context', elements: [text(n.footer)] },
    ],
  };
}

/** A Teams message through a Workflows webhook: an Adaptive Card with the figures as facts and a button. */
function teamsBody(n: ChannelNotice) {
  return {
    type: 'message',
    attachments: [
      {
        contentType: 'application/vnd.microsoft.card.adaptive',
        content: {
          $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
          type: 'AdaptiveCard',
          version: '1.4',
          body: [
            { type: 'TextBlock', text: n.title, weight: 'Bolder', size: 'Medium', wrap: true },
            ...n.lines.map((l) => ({ type: 'TextBlock', text: l, wrap: true, spacing: 'Small' })),
            ...(n.figures.length ? [{ type: 'FactSet', facts: n.figures.map((f) => ({ title: f.label, value: `${f.value}${f.change ? ` (${f.change})` : ''}` })) }] : []),
            { type: 'TextBlock', text: n.footer, isSubtle: true, size: 'Small', wrap: true },
          ],
          actions: [{ type: 'Action.OpenUrl', title: n.open, url: n.url }],
        },
      },
    ],
  };
}

/** A webhook's body: the notice as JSON, with what it is about. */
function webhookBody(n: ChannelNotice) {
  return { event: n.event, team: n.team, team_name: n.team_name, ...(n.dashboard ? { dashboard: n.dashboard } : {}), title: n.title, lines: n.lines, figures: n.figures, url: n.url, sent_at: new Date().toISOString() };
}

/** The signature of a webhook's body: HMAC-SHA256 of "timestamp.body" with the channel's key, as t=…,v1=…. */
export function webhookSignature(key: string, timestamp: number, body: string): string {
  return `t=${timestamp},v1=${createHmac('sha256', key).update(`${timestamp}.${body}`).digest('hex')}`;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Posts a notice to one of the team's channels, trying three times with a
 * wait between; keeps how it went on the channel. Never throws: false when it
 * did not get there.
 */
export async function postToChannel(services: McpServices, channelId: string, notice: ChannelNotice, o: { pauseMs?: number } = {}): Promise<boolean> {
  const db = services.db;
  const [row] = await db.query<{ kind: ChannelKind; secret: string; allowed: boolean }>(
    `SELECT c.kind, c.secret, o.channels_allowed AS allowed
       FROM team_channels c JOIN teams t ON t.id = c.team_id JOIN organizations o ON o.id = t.organization_id
      WHERE c.id = $1`,
    [channelId],
  );
  if (!row) return false;
  // Whatever calls this, nothing leaves the platform once the organization turns channels off.
  if (!row.allowed) {
    await db.query('UPDATE team_channels SET last_error = $2 WHERE id = $1', [channelId, 'The organization turned channels off.']);
    return false;
  }
  const sealed = openSealed(services, row.secret);
  if (!sealed) {
    await db.query('UPDATE team_channels SET last_error = $2 WHERE id = $1', [channelId, 'Its address can no longer be read: paste it again.']);
    return false;
  }
  const body = JSON.stringify(row.kind === 'slack' ? slackBody(notice) : row.kind === 'teams' ? teamsBody(notice) : webhookBody(notice));
  let error = '';
  for (let attempt = 0; attempt < TRIES; attempt++) {
    if (attempt) await wait((o.pauseMs ?? 1_000) * attempt * attempt);
    try {
      const headers: Record<string, string> = { 'content-type': 'application/json', 'user-agent': 'Statzy' };
      if (row.kind === 'webhook' && sealed.key) headers['x-statzy-signature'] = webhookSignature(sealed.key, Math.floor(Date.now() / 1000), body);
      const res = await outboundFetch(sealed.url, { method: 'POST', headers, body, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
      // Only the status counts: the answer's body is let go, not left holding the connection.
      await res.body?.cancel().catch(() => undefined);
      if (res.ok) {
        await db.query('UPDATE team_channels SET last_ok_at = now(), last_error = NULL WHERE id = $1', [channelId]);
        return true;
      }
      error = `answered ${res.status}`;
      // A refusal for what was sent does not change by trying again.
      if (res.status >= 400 && res.status < 500 && res.status !== 429) break;
    } catch (err) {
      error = err instanceof Error ? err.message.slice(0, 200) : 'could not be reached';
    }
  }
  await db.query('UPDATE team_channels SET last_error = $2 WHERE id = $1', [channelId, error]);
  return false;
}
