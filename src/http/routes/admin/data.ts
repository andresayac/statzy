import { CONNECTION_DEFAULTS, connectionKind, checkConnectionHost, connectionUrl, createConnection, deleteConnection, getConnection, MAX_QUERIES_AT_ONCE, updateConnection, type TeamRef } from '../../../admin.js';
import { log, errorText } from '../../../log.js';
import { pluginKind, usesCredentials } from '../../../connectors/kinds.js';
import { UserError } from '../../../errors.js';
import { createAgent, deleteAgent, findAgent, rotateAgentToken } from '../../../agents/service.js';
import { agentReaches } from '../../../agents/protocol.js';
import { body, str, type ApiApp } from '../../kit.js';
import { clearAreaAccess, setAreaAccess } from '../../../connection-access.js';
import { createExtract, deleteExtract, listExtracts, queueExtractRun, updateExtract } from '../../../extracts.js';
import { principalFor } from '../../../auth.js';
import { list, int, type AdminContext } from './context.js';

/**
 * Why a connection could not be made, in words that say what to check and
 * nothing of what the other end answered (it may not be a database at all).
 */
export function connectionProblem(err: unknown): { code: string; text: string } {
  const message = err instanceof Error ? err.message : String(err);
  const status = (err as { code?: unknown; statusCode?: unknown } | null)?.statusCode;
  if (/ECONNREFUSED/i.test(message)) return { code: 'connection.refused', text: 'nothing answers at that address and port.' };
  if (/ENOTFOUND|EAI_AGAIN/i.test(message)) return { code: 'connection.unknown_host', text: 'the host name is not known.' };
  if (/ETIMEDOUT|timeout|timed out|EHOSTUNREACH|ENETUNREACH/i.test(message)) return { code: 'connection.timeout', text: 'the server did not answer in time.' };
  const sqlCode = (err as { code?: unknown } | null)?.code;
  // ClickHouse's 516, PostgreSQL's 28P01 and 28000, MySQL's 1045 (ER_ACCESS_DENIED_ERROR).
  const refused =
    /Authentication failed|password is incorrect|AUTHENTICATION_FAILED|REQUIRED_PASSWORD|\b516\b|password authentication failed|role .{1,100} does not exist|Access denied for user/i.test(message) ||
    sqlCode === '28P01' ||
    sqlCode === '28000' ||
    sqlCode === 'ER_ACCESS_DENIED_ERROR';
  // MySQL 8 checks the password over TLS only (caching_sha2_password): the address must ask for it.
  if (/caching_sha2_password|serverPublicKey|allowPublicKeyRetrieval/.test(message)) {
    return { code: 'connection.mysql_tls', text: 'the server checks passwords only over an encrypted connection: add ?ssl=true to the address.' };
  }
  if (refused || status === 401 || status === 403) {
    return { code: 'connection.rejected', text: 'the server refused the user or the password.' };
  }
  if (/self[- ]signed|certificate|SSL|TLS/i.test(message)) return { code: 'connection.tls', text: 'the secure connection could not be set up (check https and the certificate).' };
  return {
    code: 'connection.failed',
    text: 'the server did not answer as that kind of database does. Check the address and the port (8123 or 8443 for ClickHouse, 5432 for PostgreSQL, 3306 for MySQL).',
  };
}

/** The host of an address for the log: never what may stand before it (a user and password typed in it). */
function hostOf(url: string): string {
  try {
    return new URL(url).host || connectionKind(url);
  } catch {
    return 'unreadable';
  }
}

/** Administration of a team's data: connections, agents, access by area and scheduled extracts. */
export function dataAdminRoutes(app: ApiApp, k: AdminContext) {
  const { services, db, pool, guarded, managedTeam, teamRef, audited } = k;

  /**
   * Lists the databases a credential reaches, directly or through an agent, without saving anything. Its address is
   * checked first, every time: one saved before an address was refused (a link-local one) is not reached by a test.
   */
  const reachable = async (settings: { url: string; username: string }, password: string, agentId?: string | null): Promise<string[]> => {
    await checkConnectionHost(settings.url);
    const probe = pool.probe(
      connectionKind(settings.url),
      { url: settings.url, username: settings.username, timeoutMs: 20_000, maxRows: CONNECTION_DEFAULTS.maxRows, maxConcurrent: 1 },
      password,
      agentId,
    );
    try {
      return await probe.listDatabases();
    } catch (err) {
      // The agent's own words: it is not connected, or does not reach that address.
      if (err instanceof UserError && /^(agent\.|connection\.agent_)/.test(err.code ?? '')) throw err;
      // What the other end answered stays in the server's log: it may be an internal
      // service's page, and the address is whatever the lead typed.
      log.warn('connection-check', 'A connection could not be reached', { kind: connectionKind(settings.url), host: hostOf(settings.url), error: errorText(err) });
      // A plugin's connector says what is wrong in its own words (its code is the server's own, allowed by whoever runs it).
      const added = pluginKind(connectionKind(settings.url));
      if (added && err instanceof UserError) {
        throw new UserError(`Could not connect to ${settings.url}: ${err.message.slice(0, 300)}`, 'invalid', 'connection.plugin_failed', {
          p1: settings.url,
          p2: err.message.slice(0, 300),
        });
      }
      const reason = connectionProblem(err);
      throw new UserError(`Could not connect to ${settings.url} as ${settings.username}: ${reason.text}`, 'invalid', reason.code, {
        p1: settings.url,
        p2: settings.username,
      });
    } finally {
      await probe.close().catch(() => undefined);
    }
  };

  /** The connection of imported files has no address or credential: its tables change by importing files. */
  const filesConnection = () =>
    new UserError('This connection holds the files the team imported. Import, replace or delete files instead.', 'invalid', 'connection.files');

  const checkChosen = (found: string[], chosen: string[]) => {
    const missing = chosen.filter((d) => !found.includes(d));
    if (missing.length) throw new UserError(`The credential does not reach: ${missing.join(', ')}.`, 'invalid', 'connection.missing_dbs', { p1: missing.join(', ') });
    return found.filter((d) => !chosen.includes(d));
  };

  /**
   * The team's agent a request names in `agent` (null: none, the platform
   * reaches the database itself), or what the stored connection has when it
   * names none. Agents reach databases on a server (agentReaches).
   */
  const agentFor = async (team: TeamRef, b: Record<string, unknown>, url: string | undefined, stored?: { agent_id?: string | null } | null): Promise<string | null> => {
    if (!('agent' in b)) return stored?.agent_id ?? null;
    const name = typeof b['agent'] === 'string' ? b['agent'].trim() : '';
    if (!name) return null;
    const agent = await findAgent(db, team.id, name);
    if (url && !agentReaches(connectionKind(url))) {
      throw new UserError('An agent reaches databases on a server (ClickHouse, PostgreSQL, MySQL, and kinds plugins add, such as SQL Server), not files.', 'invalid', 'connection.agent_kind');
    }
    return agent.id;
  };

  /**
   * Credential to check: the one typed now, or the stored one of an existing
   * connection. A stored password is only sent to the address, user and
   * agent it was saved for; a new address, user or agent needs the password
   * typed again, so a saved password can never be sent to a server someone
   * else chooses (the same address in another network is another server).
   */
  const credential = async (team: TeamRef, b: Record<string, unknown>) => {
    const name = str(b, 'name');
    const stored = name ? await getConnection(db, teamRef(team), name).catch(() => null) : null;
    const url = str(b, 'url') !== undefined ? connectionUrl(str(b, 'url')!) : stored?.settings.url;
    if (url) await checkConnectionHost(url);
    const username = str(b, 'username')?.trim() || stored?.settings.username;
    const typed = str(b, 'password');
    const agentId = await agentFor(team, b, url, stored);
    // A kind without credentials (a plugin's file database) has neither user nor password, so no saved password to keep from a new address.
    if (url && !usesCredentials(connectionKind(url))) return { url, username: '', password: '', agentId };
    const sameTarget = Boolean(stored && url === stored.settings.url && username === stored.settings.username && agentId === (stored.agent_id ?? null));
    if (typed === undefined && stored && !sameTarget) {
      throw new UserError(
        'Type the password again: a saved password is only used with the address and user it was saved for.',
        'invalid',
        'connection.password_again',
      );
    }
    const password = typed ?? (stored && sameTarget ? pool.box.open(stored.secret) : undefined);
    if (!url || !username || password === undefined) throw new UserError('Give the address, the database user and the password.', 'invalid', 'connection.credential_required');
    return { url, username, password, agentId };
  };

  app.post(
    '/api/admin/teams/:org/:team/connections/check',
    audited('connection.check'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      const cred = await credential(team, await body(c));
      return c.json({ databases: await reachable(cred, cred.password, cred.agentId) });
    }),
  );

  app.post(
    '/api/admin/teams/:org/:team/connections',
    audited('connection.create'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      const b = await body(c);
      const url = connectionUrl(str(b, 'url') ?? '');
      const credentials = usesCredentials(connectionKind(url));
      const username = credentials ? (str(b, 'username') ?? '').trim() : '';
      const password = credentials ? (str(b, 'password') ?? '') : '';
      const databases = list(b['databases']) ?? [];
      if (!databases.length) throw new UserError('Choose at least one database for the team.', 'invalid', 'connection.no_databases');
      const agentId = await agentFor(team, b, url);
      const extra = checkChosen(await reachable({ url, username }, password, agentId), databases);
      const timeout = int(b['timeout_s'], 'The time limit', 1, 600);
      const maxRows = int(b['max_rows'], 'The row limit', 1, 1_000_000);
      const atOnce = int(b['max_concurrent'], 'The limit of queries at once', 1, MAX_QUERIES_AT_ONCE);
      await createConnection(db, pool.box, {
        team: teamRef(team),
        name: str(b, 'name') ?? '',
        kind: connectionKind(url),
        url,
        username,
        password,
        databases,
        agentId,
        ...(timeout ? { timeoutMs: timeout * 1000 } : {}),
        ...(maxRows ? { maxRows } : {}),
        ...(atOnce ? { maxConcurrent: atOnce } : {}),
      });
      return c.json({ ok: true, extra });
    }),
  );

  app.patch(
    '/api/admin/teams/:org/:team/connections/:name',
    audited('connection.update'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      const name = c.req.param('name') ?? '';
      const b = await body(c);
      const conn = await getConnection(db, teamRef(team), name);
      if (conn.kind === 'files') throw filesConnection();
      const databases = list(b['databases']);
      if (databases && !databases.length) throw new UserError('Choose at least one database for the team.', 'invalid', 'connection.no_databases');
      const cred = await credential(team, { ...b, name });
      const extra = checkChosen(await reachable(cred, cred.password, cred.agentId), databases ?? conn.databases);
      const timeout = int(b['timeout_s'], 'The time limit', 1, 600);
      const maxRows = int(b['max_rows'], 'The row limit', 1, 1_000_000);
      const atOnce = int(b['max_concurrent'], 'The limit of queries at once', 1, MAX_QUERIES_AT_ONCE);
      await updateConnection(db, pool.box, {
        team: teamRef(team),
        name,
        ...(str(b, 'url') !== undefined ? { url: cred.url } : {}),
        ...(str(b, 'username') !== undefined ? { username: cred.username } : {}),
        ...(str(b, 'password') !== undefined ? { password: cred.password } : {}),
        ...(databases ? { databases } : {}),
        ...('agent' in b ? { agentId: cred.agentId } : {}),
        ...(timeout ? { timeoutMs: timeout * 1000 } : {}),
        ...(maxRows ? { maxRows } : {}),
        ...(atOnce ? { maxConcurrent: atOnce } : {}),
      });
      return c.json({ ok: true, extra });
    }),
  );

  app.post(
    '/api/admin/teams/:org/:team/connections/:name/test',
    audited('connection.test'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      const conn = await getConnection(db, teamRef(team), c.req.param('name') ?? '');
      if (conn.kind === 'files') return c.json({ ok: true, missing: [], extra: [] });
      const found = await reachable(conn.settings, pool.box.open(conn.secret), conn.agent_id);
      return c.json({
        ok: true,
        missing: conn.databases.filter((d) => !found.includes(d)),
        extra: found.filter((d) => !conn.databases.includes(d)),
      });
    }),
  );

  app.delete(
    '/api/admin/teams/:org/:team/connections/:name',
    audited('connection.delete'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      const gone = await deleteConnection(db, { team: teamRef(team), name: c.req.param('name') ?? '' });
      pool.forget(gone.id);
      return c.json({ ok: true });
    }),
  );

  // Database agents: programs the team runs in a network the platform cannot reach. The token is shown once.
  app.post(
    '/api/admin/teams/:org/:team/agents',
    audited('agent.create'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      return c.json(await createAgent(db, { teamId: team.id, name: str(await body(c), 'name') ?? '', by: s.userId }));
    }),
  );

  app.post(
    '/api/admin/teams/:org/:team/agents/:name/token',
    audited('agent.token'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      const agent = await findAgent(db, team.id, c.req.param('name') ?? '');
      const rotated = await rotateAgentToken(db, team.id, agent.name);
      // A request the old token keeps open ends now, with nothing.
      pool.relay.release(agent.id);
      return c.json(rotated);
    }),
  );

  app.delete(
    '/api/admin/teams/:org/:team/agents/:name',
    audited('agent.delete'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      const agent = await findAgent(db, team.id, c.req.param('name') ?? '');
      await deleteAgent(db, team.id, agent.name);
      pool.relay.release(agent.id);
      return c.json({ ok: true });
    }),
  );

  // How an area's members query a connection: a database user of its own, whose privileges and
  // row policies the database enforces, or no access. The user is tried before it is saved.
  app.put(
    '/api/admin/teams/:org/:team/connections/:name/access/:area',
    audited('connection.access'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      const conn = await getConnection(db, teamRef(team), c.req.param('name') ?? '');
      const b = await body(c);
      const access = b['access'];
      if (access !== 'own' && access !== 'none') throw new UserError('access must be "own" or "none".', 'invalid', 'connection.bad_access');
      let missing: string[] = [];
      if (access === 'own') {
        if (conn.kind === 'files') {
          throw new UserError('Imported files have no database users: an area either reads them all or has no access.', 'invalid', 'connection.files_access');
        }
        const username = str(b, 'username')?.trim() ?? '';
        const password = str(b, 'password') ?? '';
        if (!username || !password) throw new UserError('Give the database user of the area, and its password.', 'invalid', 'connection.access_credential');
        const found = await reachable({ url: conn.settings.url, username }, password, conn.agent_id);
        // Databases of the team this user does not reach: the area's queries on them will fail, as its rules may want.
        missing = conn.databases.filter((d) => !found.includes(d));
        await setAreaAccess(db, pool.box, { teamId: team.id, conn, area: c.req.param('area') ?? '', access, username, password, by: s.userId });
      } else {
        await setAreaAccess(db, pool.box, { teamId: team.id, conn, area: c.req.param('area') ?? '', access, by: s.userId });
      }
      // The area's former connector (its own credential) is not used again.
      pool.forget(conn.id);
      return c.json({ access, missing });
    }),
  );

  app.delete(
    '/api/admin/teams/:org/:team/connections/:name/access/:area',
    audited('connection.access_clear'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      const conn = await getConnection(db, teamRef(team), c.req.param('name') ?? '');
      await clearAreaAccess(db, { teamId: team.id, conn, area: c.req.param('area') ?? '' });
      pool.forget(conn.id);
      return c.json({ ok: true });
    }),
  );

  // ---------------------------------------------------------------- extracts

  // A dataset saved on a schedule into a table of imported files: a history, or a copy of a slow source.
  const filesOf = () => {
    if (!services.files) throw new UserError('This installation has no imported files.', 'invalid', 'import.unavailable');
    return services.files;
  };

  app.get(
    '/api/admin/teams/:org/:team/extracts',
    guarded(async (c, s) => c.json({ extracts: await listExtracts(db, (await managedTeam(c, s.userId)).id) })),
  );

  app.post(
    '/api/admin/teams/:org/:team/extracts',
    audited('extract.create'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      filesOf();
      const who = await principalFor(db, s.userId, team.id);
      if (!who) throw new UserError('Join the team to set an extract: it runs as you may read its dataset.', 'invalid', 'extract.not_member');
      const b = await body(c);
      return c.json({
        extract: await createExtract(db, who, {
          dataset: b['dataset'],
          table: b['table'],
          mode: b['mode'],
          every_minutes: b['every_minutes'],
          keep_days: b['keep_days'],
          incremental: b['incremental'],
        }),
      });
    }),
  );

  app.patch(
    '/api/admin/teams/:org/:team/extracts/:id',
    audited('extract.update'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      const b = await body(c);
      const input = { every_minutes: b['every_minutes'], keep_days: b['keep_days'], paused: b['paused'], read_from: b['read_from'] };
      // Reading again from a value takes the rows from it out of the table first.
      return c.json({ extract: await updateExtract(db, team.id, c.req.param('id') ?? '', input, input.read_from === undefined ? undefined : filesOf()) });
    }),
  );

  app.delete(
    '/api/admin/teams/:org/:team/extracts/:id',
    audited('extract.delete'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      await deleteExtract(db, filesOf(), team.id, c.req.param('id') ?? '', c.req.query('table') === 'drop');
      return c.json({ ok: true });
    }),
  );

  app.post(
    '/api/admin/teams/:org/:team/extracts/:id/run',
    audited('extract.run'),
    guarded(async (c, s) => {
      const team = await managedTeam(c, s.userId);
      // Run now in the background, and the next run a whole interval from now: the page shows it running and asks
      // again until it ends, rather than one request held for as long as the run takes.
      return c.json({ extract: await queueExtractRun({ ...services, files: filesOf() }, c.req.param('id') ?? '', team.id) });
    }),
  );
}
