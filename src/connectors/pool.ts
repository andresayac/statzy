import type { SecretBox } from '../crypto.js';
import type { ConnectionRow } from '../admin.js';
import { agentConnector } from '../agents/connector.js';
import { MemoryRelay, type AgentRelay } from '../agents/relay.js';
import type { PersonAccess } from '../connection-access.js';
import { UserError } from '../errors.js';
import type { QuerySlots } from './slots.js';
import type { ConnectionSettings, Connector, ConnectorFactory, Lane } from './types.js';

/** What a query hears when its caller gave up: while it waited for its turn, or while it ran. */
export const cancelled = () => new UserError('The query was cancelled.', 'invalid', 'query.cancelled');
/** A connection of a kind no connector here runs: the plugin that adds it was removed, or its server code is not allowed (SERVER_PLUGINS). */
export const kindUnavailable = (kind: string) =>
  new UserError(
    `This connection's kind of database (${kind}) is not available on this server: the plugin that adds it is off or was removed. Ask an administrator.`,
    'invalid',
    'connection.kind_unavailable',
    { p1: kind },
  );
/** What a query hears when it cannot get its turn: too many are waiting already, or for too long. */
export const connectionBusy = () => new UserError('The connection is busy with other queries. Try again in a moment.', 'invalid', 'connection.busy');

/**
 * Queries running at once on one connection. The rest wait in a short
 * queue, in order; a full queue answers at once that the connection is busy,
 * and a caller that gives up (its signal aborts) leaves the queue. A wait has
 * a limit too (the connection's time limit, as the connectors pass it): a
 * database that stopped answering keeps its turns taken, and the queue behind
 * them would otherwise wait one time limit after another.
 *
 * Work nobody watches (extracts, deliveries, the daily checks) goes in the
 * background lane: with two turns or more it starts only while it leaves one
 * free, so a person opening a page finds a turn rather than waiting behind
 * it. It waits in a queue of its own size, and never fills the people's.
 */
export class Gate {
  readonly #size: number;
  #running = 0;
  readonly #maxWaiting: number;
  readonly #waiting: { lane: Lane; go: () => void }[] = [];

  constructor(size: number, maxWaiting = Math.max(32, size * 8)) {
    this.#size = Math.max(1, size);
    this.#maxWaiting = maxWaiting;
  }

  /** Queries waiting for their turn. */
  get waiting(): number {
    return this.#waiting.length;
  }

  async run<T>(fn: () => Promise<T>, signal?: AbortSignal, waitMs?: number, lane: Lane = 'interactive'): Promise<T> {
    if (signal?.aborted) throw cancelled();
    // Nobody waiting could take a free turn (they are given out as they free): one that may, takes it.
    if (this.#mayStart(lane)) this.#running += 1;
    else await this.#wait(lane, signal, waitMs);
    try {
      return await fn();
    } finally {
      this.#running -= 1;
      this.#dispatch();
    }
  }

  #mayStart(lane: Lane): boolean {
    if (this.#running >= this.#size) return false;
    return lane === 'interactive' || this.#running < this.#size - (this.#size >= 2 ? 1 : 0);
  }

  /** Gives free turns to those waiting, in order, passing over background work that may not take one now. */
  #dispatch(): void {
    for (let i = 0; i < this.#waiting.length && this.#running < this.#size; ) {
      const w = this.#waiting[i]!;
      if (!this.#mayStart(w.lane)) {
        i += 1;
        continue;
      }
      this.#waiting.splice(i, 1);
      this.#running += 1;
      w.go();
    }
  }

  #wait(lane: Lane, signal?: AbortSignal, waitMs?: number): Promise<void> {
    if (this.#waiting.filter((w) => w.lane === lane).length >= this.#maxWaiting) throw connectionBusy();
    return new Promise<void>((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined;
      const entry = {
        lane,
        go: () => {
          signal?.removeEventListener('abort', leave);
          clearTimeout(timer);
          resolve();
        },
      };
      const out = () => {
        const at = this.#waiting.indexOf(entry);
        if (at >= 0) this.#waiting.splice(at, 1);
        signal?.removeEventListener('abort', leave);
        clearTimeout(timer);
      };
      const leave = () => {
        out();
        reject(cancelled());
      };
      if (waitMs !== undefined) {
        timer = setTimeout(() => {
          out();
          reject(connectionBusy());
        }, waitMs);
        timer.unref();
      }
      signal?.addEventListener('abort', leave, { once: true });
      this.#waiting.push(entry);
    });
  }
}

/** What a query hears while its connection's database is not answering. */
export const notAnswering = (seconds: number) =>
  new UserError(
    `The database of this connection is not answering. The platform tries it again in ${seconds} s.`,
    'invalid',
    'connection.not_answering',
    { p1: seconds },
  );

/**
 * A database that stopped answering: after a few queries in a row got no
 * answer at all, the next ones are told at once for a while, instead of each
 * taking a turn and waiting out its time limit; then one is let through to
 * try again. Any answer, even an error, shows the database is there.
 */
export class Silence {
  #misses = 0;
  #until = 0;

  constructor(
    readonly after = 2,
    readonly forMs = 15_000,
  ) {}

  /** Throws while the database is taken as not answering. */
  check(): void {
    const left = this.left();
    if (left > 0) throw notAnswering(left);
  }

  /** Seconds left before it is tried again; 0 when it may be tried now. */
  left(): number {
    const ms = this.#until - performance.now();
    return ms > 0 ? Math.ceil(ms / 1000) : 0;
  }

  answered(): void {
    this.#misses = 0;
    this.#until = 0;
  }

  missed(): void {
    this.#misses += 1;
    if (this.#misses >= this.after) this.#until = performance.now() + this.forMs;
  }
}

/** A connection's breaker: taken as not answering for about one time limit (5 to 15 s), no sooner could a query tell otherwise. */
export const silenceFor = (timeoutMs: number) => new Silence(2, Math.min(15_000, Math.max(5_000, timeoutMs)));

/** One live connector per connection, rebuilt when the connection changes. */
export class ConnectorPool {
  readonly #cache = new Map<string, { stamp: string; connector: Connector; timeoutMs: number }>();
  /** Connectors replaced or forgotten, closed once the queries they may still be running have reached their time limit. */
  readonly #retired = new Map<Connector, ReturnType<typeof setTimeout>>();
  /** Each connection's turns and breaker, shared by the connectors of its credentials; new when its limits change. */
  readonly #shared = new Map<string, { limits: string; gate: Gate; silence: Silence }>();
  readonly #factories: Record<string, ConnectorFactory>;
  readonly #box: SecretBox;
  readonly #slots: QuerySlots | undefined;
  readonly #relay: AgentRelay;

  /**
   * With `slots`, connectors built on the kernel (ClickHouse, PostgreSQL,
   * MySQL, the plugins' servers) take a slot there too, so a connection's
   * limit holds across every server process; without them, each process
   * counts its own. `relay` hands the queries of connections an agent
   * reaches to their agents (in this process's memory unless given).
   */
  constructor(factories: Record<string, ConnectorFactory>, box: SecretBox, options: { slots?: QuerySlots | undefined; relay?: AgentRelay | undefined } = {}) {
    this.#factories = factories;
    this.#box = box;
    this.#slots = options.slots;
    this.#relay = options.relay ?? new MemoryRelay();
  }

  /** Where the queries of connections an agent reaches wait for their agents. */
  get relay(): AgentRelay {
    return this.#relay;
  }

  /**
   * The connector of a connection, with the team's credential or, for the
   * members of an area that has its own, with that one (connection-access.ts).
   * Each credential has its own connector; they share the connection's turns
   * (its limit of queries at once) and its "not answering" breaker.
   */
  get(conn: ConnectionRow, access?: PersonAccess | null): Connector {
    // The team's databases are part of what the connector checks: a change rebuilds it.
    const stamp = `${new Date(conn.updated_at).toISOString()}|${conn.databases.join(',')}|${access?.stamp ?? ''}|${conn.agent_id ?? ''}`;
    const key = access ? `${conn.id}|${access.id}` : conn.id;
    const hit = this.#cache.get(key);
    if (hit && hit.stamp === stamp) return hit.connector;
    if (hit) this.#retire(hit);
    const settings = {
      ...conn.settings,
      ...(access ? { username: access.username } : {}),
      ...(conn.databases[0] ? { defaultDatabase: conn.databases[0] } : {}),
      databases: [...conn.databases],
    };
    const password = this.#box.open(access ? access.secret : conn.secret);
    const { gate, silence } = this.#sharedOf(conn);
    let connector: Connector;
    if (conn.agent_id) connector = agentConnector(this.#relay, conn.agent_id, conn.kind, settings, password, gate);
    else {
      const factory = this.#factories[conn.kind];
      if (!factory) throw kindUnavailable(conn.kind);
      connector = factory(settings, password, { connectionId: conn.id, ...(this.#slots ? { slots: this.#slots } : {}), gate, silence });
    }
    this.#cache.set(key, { stamp, connector, timeoutMs: conn.settings.timeoutMs });
    return connector;
  }

  /**
   * Lets go of a connection's connectors (the team's and its areas'): after
   * it is deleted, or an area's access to it changes. The next query builds
   * what it needs again.
   */
  forget(connectionId: string): void {
    for (const [key, entry] of this.#cache) {
      if (key !== connectionId && !key.startsWith(`${connectionId}|`)) continue;
      this.#cache.delete(key);
      this.#retire(entry);
    }
    this.#shared.delete(connectionId);
  }

  /**
   * Closes a connector no longer handed out once what it may still run has timed out: waiting for its turn (one time
   * limit in all), then its statements (two at most, a check and the query, each with its grace).
   */
  #retire(entry: { connector: Connector; timeoutMs: number }): void {
    const timer = setTimeout(() => {
      this.#retired.delete(entry.connector);
      void entry.connector.close().catch(() => undefined);
    }, 3 * entry.timeoutMs + 10_000);
    timer.unref?.();
    this.#retired.set(entry.connector, timer);
  }

  #sharedOf(conn: ConnectionRow): { gate: Gate; silence: Silence } {
    const limits = `${conn.settings.maxConcurrent}|${conn.settings.timeoutMs}`;
    const hit = this.#shared.get(conn.id);
    if (hit && hit.limits === limits) return hit;
    const fresh = { limits, gate: new Gate(conn.settings.maxConcurrent), silence: silenceFor(conn.settings.timeoutMs) };
    this.#shared.set(conn.id, fresh);
    return fresh;
  }

  /** A throwaway connector to check a credential before saving it, directly or through an agent. The caller closes it. */
  probe(kind: string, settings: ConnectionSettings, password: string, agentId?: string | null): Connector {
    if (agentId) return agentConnector(this.#relay, agentId, kind, settings, password);
    const factory = this.#factories[kind];
    if (!factory) throw kindUnavailable(kind);
    return factory(settings, password);
  }

  /** The key that encrypts connection credentials. */
  get box(): SecretBox {
    return this.#box;
  }

  async closeAll(): Promise<void> {
    this.#relay.close();
    const all = [...this.#cache.values()].map((e) => e.connector);
    for (const [connector, timer] of this.#retired) {
      clearTimeout(timer);
      all.push(connector);
    }
    this.#cache.clear();
    this.#retired.clear();
    this.#shared.clear();
    await Promise.allSettled(all.map((c) => c.close()));
  }
}
