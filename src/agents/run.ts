import { createHash } from 'node:crypto';
import { hostname } from 'node:os';
import { gzipSync } from 'node:zlib';
import { createClickHouseConnector } from '../connectors/clickhouse.js';
import { createMysqlConnector } from '../connectors/mysql.js';
import { createPostgresConnector } from '../connectors/postgres.js';
import type { PluginConnectorKind } from '../connectors/kinds.js';
import type { Connector, ConnectorFactory, QueryOptions } from '../connectors/types.js';
import { UserError } from '../errors.js';
import { SERVER_INFO } from '../server-info.js';
import { AGENT_KINDS, AGENT_PATH, answerJson, POLL_HOLD_MS, toWire, type AgentAnswer, type AgentJob } from './protocol.js';
import type { Taken } from './relay.js';

/**
 * The database agent (FUE-11): runs in the network of databases the platform
 * cannot reach, and only calls out, over https, to the platform. It asks for
 * work, runs each job with the platform's own connector for that kind of
 * database, and sends the answer back. It reaches only the addresses it is
 * told to allow, whatever the platform asks. Nothing it handles (queries,
 * rows, passwords) is written to its log.
 */

export interface AgentOptions {
  /** The platform's address: https (http only on this machine, for tests). */
  url: string;
  token: string;
  /** Hosts (any port) or host:port the agent may reach. */
  allow: readonly Target[];
  /** Jobs run at once, at most. */
  concurrency?: number;
  log?: (line: string) => void;
  signal?: AbortSignal;
  /** Connectors per kind (tests). */
  factories?: Record<string, ConnectorFactory>;
  /**
   * Kinds of database the plugins allowed on this machine add (SERVER_PLUGINS),
   * with their connectors. The agent reaches the ones that reach a server over
   * the network (their manifest gives a port).
   */
  plugins?: { kinds: readonly PluginConnectorKind[]; factories: Record<string, ConnectorFactory> };
  /** Waits between tries after the platform could not be reached, in ms (tests shorten them). */
  backoff?: readonly number[];
  /** How often an agent at its limit still asks, in ms (tests shorten it). */
  heartbeatMs?: number;
}

export interface Target {
  host: string;
  port: number | null;
}

const FACTORIES: Record<string, ConnectorFactory> = { clickhouse: createClickHouseConnector, postgres: createPostgresConnector, mysql: createMysqlConnector };
const DEFAULT_PORTS: Record<string, number> = { 'http:': 80, 'https:': 443, 'postgres:': 5432, 'postgresql:': 5432, 'mysql:': 3306, 'mariadb:': 3306 };
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const BACKOFF = [1_000, 2_000, 5_000, 10_000, 30_000];
/**
 * An agent at its limit of jobs at once still asks this often, for none: the
 * platform sees it connected (ONLINE_MS) and tells it which jobs to stop.
 */
const HEARTBEAT_MS = 15_000;
/** A connector not used for this long is closed. */
const IDLE_MS = 10 * 60_000;
/** Answers larger than this are sent compressed. */
const GZIP_FROM = 8 * 1024;

/** The addresses an agent may reach, as written: `10.0.0.5:8123, db.internal`. */
export function parseAllow(text: string): Target[] {
  const out: Target[] = [];
  for (const part of text.split(/[\s,]+/).filter(Boolean)) {
    const m = /^(\[[0-9a-f:]+\]|[^:]+)(?::(\d{1,5}))?$/i.exec(part);
    if (!m) throw new UserError(`"${part}" is not a host or host:port.`);
    const port = m[2] ? Number(m[2]) : null;
    if (port !== null && (port < 1 || port > 65_535)) throw new UserError(`"${part}" has no valid port.`);
    out.push({ host: m[1]!.replace(/^\[|\]$/g, '').toLowerCase(), port });
  }
  return out;
}

export const targetText = (t: Target) => (t.port === null ? t.host : `${t.host.includes(':') ? `[${t.host}]` : t.host}:${t.port}`);

/** Where a connection's address points: its host, and its port or its scheme's (`ports`: a plugin's schemes, as "sqlserver:"). */
export function targetOf(url: string, ports: Record<string, number> = {}): Target {
  const u = new URL(url);
  return { host: u.hostname.replace(/^\[|\]$/g, '').toLowerCase(), port: u.port ? Number(u.port) : (DEFAULT_PORTS[u.protocol] ?? ports[u.protocol] ?? null) };
}

export function allows(allow: readonly Target[], target: Target): boolean {
  return allow.some((a) => a.host === target.host && (a.port === null || a.port === target.port));
}

/** The platform's address, checked: the agent receives database passwords from it. */
export function platformUrl(value: string): string {
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    throw new UserError(`"${value}" is not an address. Give the platform's, as https://dashboards.example.com`);
  }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && LOOPBACK.has(u.hostname))) {
    throw new UserError("The platform's address must be https://: the agent receives database passwords from it.");
  }
  return u.toString().replace(/\/+$/, '');
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });

/** Runs the agent until its signal aborts, or the platform refuses its token. */
export async function runAgent(o: AgentOptions): Promise<void> {
  const base = platformUrl(o.url);
  if (!o.allow.length) throw new UserError('Say which databases the agent may reach (--allow or AGENT_ALLOW), as host:port.');
  const log = o.log ?? ((line: string) => console.log(`[agent] ${line}`));
  // A plugin's kind that reaches a server over the network; a file it reads (SQLite) is not in this network.
  const added = (o.plugins?.kinds ?? []).filter((k) => k.port && o.plugins?.factories[k.kind]);
  const factories: Record<string, ConnectorFactory> = { ...(o.factories ?? FACTORIES), ...Object.fromEntries(added.map((k) => [k.kind, o.plugins!.factories[k.kind]!])) };
  const reaches = new Set<string>([...AGENT_KINDS, ...added.map((k) => k.kind)]);
  const ports = Object.fromEntries(added.flatMap((k) => k.schemes.map((s) => [`${s}:`, k.port!])));
  const kindNames = ['ClickHouse', 'PostgreSQL', 'MySQL', ...added.map((k) => k.title)];
  const backoff = o.backoff ?? BACKOFF;
  const signal = o.signal ?? new AbortController().signal;
  const concurrency = o.concurrency ?? 32;
  const auth = { authorization: `Bearer ${o.token}` };
  const connectors = new Map<string, { connector: Connector; used: number }>();
  const running = new Map<string, AbortController>();
  let slots = concurrency;
  const freed: (() => void)[] = [];
  const heartbeatMs = o.heartbeatMs ?? HEARTBEAT_MS;
  /** Until a job ends, the heartbeat is due, or the agent stops. */
  const slotOrBeat = () =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(done, heartbeatMs);
      function done() {
        clearTimeout(timer);
        signal.removeEventListener('abort', done);
        const at = freed.indexOf(done);
        if (at >= 0) freed.splice(at, 1);
        resolve();
      }
      freed.push(done);
      signal.addEventListener('abort', done, { once: true });
    });

  const sweep = setInterval(() => {
    for (const [key, c] of connectors) {
      if (Date.now() - c.used > IDLE_MS) {
        connectors.delete(key);
        void c.connector.close().catch(() => undefined);
      }
    }
  }, 60_000);
  sweep.unref();

  const connectorFor = (job: AgentJob): Connector => {
    const key = createHash('sha256').update(`${job.kind}\0${JSON.stringify(job.settings)}\0${job.password}`).digest('hex');
    const hit = connectors.get(key);
    if (hit) {
      hit.used = Date.now();
      return hit.connector;
    }
    const factory = factories[job.kind];
    if (!factory) throw new UserError(`No connector for kind "${job.kind}".`);
    const connector = factory(job.settings, job.password);
    connectors.set(key, { connector, used: Date.now() });
    return connector;
  };

  const perform = async (job: AgentJob, stop: AbortSignal): Promise<unknown> => {
    if (!reaches.has(job.kind)) {
      throw new UserError(
        `This agent reaches ${kindNames.slice(0, -1).join(', ')} and ${kindNames.at(-1)} databases, not "${job.kind}". A kind a plugin adds needs the plugin on the agent's machine, allowed by SERVER_PLUGINS.`,
        'invalid',
        'agent.kind',
        { p1: job.kind, p2: kindNames.join(', ') },
      );
    }
    const target = targetOf(job.settings.url, ports);
    if (!allows(o.allow, target)) {
      log(`Refused to reach ${targetText(target)}: it is not one of the addresses this agent allows.`);
      throw new UserError(`The agent does not reach ${targetText(target)}: add it to the addresses it allows (--allow).`, 'invalid', 'agent.not_allowed', {
        p1: targetText(target),
      });
    }
    const c = connectorFor(job);
    const [a, b, rows, opts] = job.args;
    switch (job.op) {
      case 'listDatabases':
        return c.listDatabases();
      case 'listTables':
        return c.listTables(a as string[]);
      case 'describeTable':
        return c.describeTable(a as string, b as string);
      case 'sampleRows':
        return c.sampleRows(a as string, b as string, rows as number, { ...(opts as { maxBytes?: number }), signal: stop });
      case 'query':
        return c.query(a as string, { ...(b as QueryOptions), signal: stop });
      default:
        throw new UserError(`Unknown operation "${String(job.op)}".`);
    }
  };

  const send = async (id: string, answer: AgentAnswer) => {
    const json = Buffer.from(answerJson(answer));
    const zipped = json.length > GZIP_FROM;
    for (const wait of [0, 1_000, 3_000]) {
      if (wait) await sleep(wait, signal);
      if (signal.aborted) return;
      try {
        const res = await fetch(`${base}${AGENT_PATH}/jobs/${encodeURIComponent(id)}`, {
          method: 'POST',
          headers: { ...auth, 'content-type': 'application/json', ...(zipped ? { 'content-encoding': 'gzip' } : {}) },
          body: zipped ? gzipSync(json) : json,
          signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
        });
        await res.arrayBuffer().catch(() => undefined);
        // Too large for the platform to take: it hears that instead.
        if (res.status === 413 && answer.ok) return send(id, { ok: false, error: { message: 'The result is too large to send from the agent: ask for fewer rows.' } });
        if (res.status < 500) return;
      } catch {
        // Tried again below.
      }
    }
  };

  const handle = async (id: string, job: AgentJob) => {
    const stop = new AbortController();
    running.set(id, stop);
    let answer: AgentAnswer;
    try {
      answer = { ok: true, value: await perform(job, stop.signal) };
    } catch (err) {
      answer = { ok: false, error: toWire(err) };
    } finally {
      running.delete(id);
      slots += 1;
      freed.shift()?.();
    }
    // Stopped: nobody waits for its answer.
    if (!stop.signal.aborted) await send(id, answer);
  };

  let failures = 0;
  let connected = false;
  try {
    while (!signal.aborted) {
      // At its limit of jobs at once, the agent asks for more when one ends, and meanwhile for none now and then.
      if (slots <= 0) {
        await slotOrBeat();
        if (signal.aborted) break;
      }
      let taken: Taken;
      try {
        const res = await fetch(`${base}${AGENT_PATH}/poll`, {
          method: 'POST',
          headers: { ...auth, 'content-type': 'application/json' },
          // free: the jobs it can start now; the platform hands out no more than that.
          body: JSON.stringify({ version: SERVER_INFO.version, host: hostname(), allow: o.allow.map(targetText), running: running.size, free: Math.max(0, slots) }),
          signal: AbortSignal.any([signal, AbortSignal.timeout(POLL_HOLD_MS + 20_000)]),
        });
        if (res.status === 401) {
          await res.arrayBuffer().catch(() => undefined);
          throw new UserError('The platform refused the token: it was replaced or removed. Give the agent the one its team shows now.');
        }
        if (!res.ok) throw new Error(`the platform answered ${res.status}`);
        taken = (await res.json()) as Taken;
      } catch (err) {
        if (signal.aborted) break;
        if (err instanceof UserError) throw err;
        const wait = backoff[Math.min(failures, backoff.length - 1)]!;
        if (connected || failures === 0) log(`Could not reach the platform (${err instanceof Error ? err.message : String(err)}); trying again in ${Math.round(wait / 1000)} s.`);
        connected = false;
        failures += 1;
        await sleep(wait, signal);
        continue;
      }
      if (!connected) log(`Connected to ${base}. Reaches: ${o.allow.map(targetText).join(', ')} (${kindNames.join(', ')}).`);
      connected = true;
      failures = 0;
      for (const id of taken.cancel ?? []) running.get(id)?.abort();
      for (const { id, job } of taken.jobs ?? []) {
        slots -= 1;
        void handle(id, job);
      }
    }
  } finally {
    clearInterval(sweep);
    for (const stop of running.values()) stop.abort();
    await Promise.allSettled([...connectors.values()].map((c) => c.connector.close()));
    connectors.clear();
  }
}
