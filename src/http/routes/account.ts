import { audit } from '../../audit.js';
import { log } from '../../log.js';
import { accountsOf, disconnect, endpointFor, finishSignIn, SIGN_IN_CALLBACK, startSignIn } from '../../apps/accounts.js';
import { appNamed, refreshApp } from '../../apps/apps.js';
import { UserError } from '../../errors.js';
import { getCookie } from 'hono/cookie';
import { createOrganization, createTeam, issueToken, listTokens, revokeToken } from '../../admin.js';
import { EMAIL_KINDS, listNotifications, markRead, NOTIFICATION_KINDS, notificationPrefs, setNotificationPref, unreadCount, type NotificationKind } from '../../notifications.js';
import { tokenMaxDays } from '../../session-limits.js';
import { addOrganizationAdmin, adminScope, canManageOrganization, canManageTeam, isInstallationAdmin, changePassword, hasPassword } from '../../access.js';
import { endSessions, openSession, openSessions, SESSION_COOKIE, setLanguage, switchTeam, type Session } from '../../sessions.js';
import { hashToken } from '../../crypto.js';
import { confirmSetup, newRecovery, startSetup, turnOff, twoFactorStatus } from '../../two-factor.js';
import { passwordAllowed } from '../../sso.js';
import { body, fail, sessionOf, setSessionCookie, str, type ApiApp } from '../kit.js';
import { pluginKinds } from '../../connectors/kinds.js';
import type { RouteContext } from './context.js';
import type { GettingStartedStatus, Me } from '../../shared/api/session.js';

/** The person: first setup, getting started, their profile, language, applications, two-step sign-in, sessions, password, active team and personal tokens. */
export function accountRoutes(app: ApiApp, k: RouteContext) {
  const { services, options, db, secure, addressOf, from, codeRefused, needSession, withTeam, codeOf, dataFormats } = k;

  /**
   * First run: an installation admin who belongs to no team yet creates the
   * organization and its first team in one step, as their admin and lead, and
   * starts working in that team.
   */
  app.post('/api/setup', async (c) => {
    const s = sessionOf(c);
    if (!(await isInstallationAdmin(db, s.userId))) {
      throw new UserError('Only an installation admin sets up the first organization.', 'forbidden', 'setup.not_admin');
    }
    if (s.teams.length) throw new UserError('You already work in a team.', 'invalid', 'setup.done');
    const b = await body(c);
    // All of it or nothing: a refused team name must not leave an organization behind.
    const { org, team, organizationId, teamId } = await db.transaction(async (tx) => {
      const org = await createOrganization(tx, { name: str(b, 'organization') ?? '' });
      await addOrganizationAdmin(tx, { organization: org.slug, email: s.email });
      const team = await createTeam(tx, { organization: org.slug, name: str(b, 'team') ?? '' });
      await tx.query('INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, $3)', [team.id, s.userId, 'lead']);
      await tx.query('UPDATE sessions SET active_team_id = $2 WHERE id = $1', [s.sessionId, team.id]);
      await tx.query('UPDATE users SET last_team_id = $2 WHERE id = $1', [s.userId, team.id]);
      return { org, team, organizationId: org.id, teamId: team.id };
    });
    await audit(db, { organizationId, teamId, actorId: s.userId, action: 'setup', target: `${org.slug}/${team.slug}`, details: { organization: org.name, team: team.name } });
    return c.json({ organization: org.slug, team: `${org.slug}/${team.slug}` });
  });

  /** What is left before the active team can make its first dashboard, and who can do each step. */
  app.get('/api/getting-started', async (c) => {
    const ctx = withTeam(c);
    const who = ctx.session.principal!;
    const [connections, ai, dashboards] = await Promise.all([
      db.query<{ n: number }>('SELECT count(*)::int AS n FROM connections WHERE team_id = $1', [who.teamId]),
      db.query<{ n: number }>('SELECT count(*)::int AS n FROM ai_model_roles WHERE organization_id = $1', [who.organizationId]),
      db.query<{ n: number }>('SELECT count(*)::int AS n FROM dashboards WHERE team_id = $1', [who.teamId]),
    ]);
    return c.json({
      team: `${who.organizationSlug}/${who.teamSlug}`,
      organization: who.organizationSlug,
      connection: connections[0]!.n > 0,
      ai: ai[0]!.n > 0,
      dashboard: dashboards[0]!.n > 0,
      can_connect: await canManageTeam(db, who.userId, who.teamId),
      can_set_ai: await canManageOrganization(db, who.userId, who.organizationId),
      can_import: Boolean(services.files) && who.role !== 'viewer',
    } satisfies GettingStartedStatus);
  });

  app.get('/api/me', async (c) => {
    const s = sessionOf(c);
    const scope = await adminScope(db, s.userId);
    return c.json({
      admin: {
        installation: scope.installation,
        organizations: scope.organizations.map((o) => ({ id: o.slug, name: o.name })),
        teams: scope.teams.map((t) => ({ id: t.ref, name: t.name, organization: t.organization })),
      },
      user: { name: s.name, email: s.email, language: s.language },
      teams: s.teams.map(({ ref, name, organization, role }) => ({ id: ref, name, organization, role })),
      active_team: s.principal ? `${s.principal.organizationSlug}/${s.principal.teamSlug}` : null,
      locale: options.locale,
      mcp_url: `${options.publicUrl}/mcp`,
      // Formats plugins add to download data in, besides CSV, and kinds of database for the connection form.
      data_formats: dataFormats(),
      connection_kinds: pluginKinds().map((k) => ({ kind: k.kind, title: k.title, description: k.description, schemes: k.schemes, example: k.example, credentials: k.credentials, ...(k.port ? { port: k.port } : {}), texts: k.texts ?? {} })),
      // What waits in the bell: read with the rest, so the bell needs no loop of its own.
      unread_notifications: await unreadCount(db, s.userId),
    } satisfies Me);
  });

  // ---- the bell ----

  /** The person's latest notifications, of every team they are in, and how many they have not read. */
  app.get('/api/notifications', async (c) => c.json(await listNotifications(db, sessionOf(c).userId)));

  /** Marks some read ({ ids }), or all of them ({ all: true }). */
  app.post('/api/notifications/read', async (c) => {
    const s = sessionOf(c);
    const b = await body(c);
    const ids = b['all'] === true ? 'all' : Array.isArray(b['ids']) ? b['ids'].filter((x): x is string => typeof x === 'string').slice(0, 200) : [];
    await markRead(db, s.userId, ids);
    return c.json({ unread: await unreadCount(db, s.userId) });
  });

  /** Which kinds the person sees in the bell, and gets by email (comments); each one can be turned off. */
  app.get('/api/notifications/prefs', async (c) => c.json({ kinds: await notificationPrefs(db, sessionOf(c).userId) }));

  app.put('/api/notifications/prefs', async (c) => {
    const s = sessionOf(c);
    const b = await body(c);
    const kind = b['kind'];
    const inApp = b['in_app'];
    const email = b['email'];
    const known = typeof kind === 'string' && (NOTIFICATION_KINDS as readonly string[]).includes(kind);
    const flag = (v: unknown) => v === undefined || typeof v === 'boolean';
    if (!known || !flag(inApp) || !flag(email) || (inApp === undefined && email === undefined) || (email !== undefined && !EMAIL_KINDS.includes(kind as NotificationKind))) {
      return c.json(
        { error: `Send a kind (${NOTIFICATION_KINDS.join(', ')}) and in_app true or false, or email true or false for ${EMAIL_KINDS.join(', ')}.`, code: 'request.invalid' },
        400,
      );
    }
    await setNotificationPref(db, s.userId, kind as NotificationKind, { ...(inApp !== undefined ? { in_app: inApp as boolean } : {}), ...(email !== undefined ? { email: email as boolean } : {}) });
    return c.json({ kinds: await notificationPrefs(db, s.userId) });
  });

  /** The interface language the person chose, kept with them: other browsers and their emails follow it. */
  app.put('/api/me/language', async (c) => {
    const s = sessionOf(c);
    return c.json({ language: await setLanguage(db, s.userId, (await body(c)).language ?? null) });
  });

  // ---- the person's own accounts in the team's applications (MCP-10) ----

  const accountServices = () => ({ db, box: services.pool.box, publicUrl: options.publicUrl });

  /** The team's applications that use each person's account, and whether this person connected theirs. */
  app.get('/api/me/apps', async (c) => {
    const ctx = withTeam(c);
    const p = ctx.session.principal!;
    return c.json({ apps: await accountsOf(db, p.teamId, p.userId) });
  });

  /** Starts signing in to an application as oneself: where to send the browser. */
  app.post('/api/me/apps/:name/sign-in', async (c) => {
    const ctx = withTeam(c);
    const p = ctx.session.principal!;
    const row = await appNamed(db, p.teamId, c.req.param('name'));
    return c.json(await startSignIn(accountServices(), row, p.userId));
  });

  app.delete('/api/me/apps/:name', async (c) => {
    const ctx = withTeam(c);
    const p = ctx.session.principal!;
    const row = await appNamed(db, p.teamId, c.req.param('name'));
    await disconnect(db, row.id, p.userId);
    await audit(db, { organizationId: p.organizationId, teamId: p.teamId, actorId: p.userId, action: 'app.account_disconnect', target: row.name });
    return c.json({ ok: true });
  });

  /**
   * The application sends the person back here with a code: their account is
   * kept, and they land on their applications. A lead who connects one whose
   * tools were never read (no key of the team's) has them read with it.
   */
  app.get(SIGN_IN_CALLBACK, async (c) => {
    const s = needSession(c);
    if (!s) return c.redirect('/login');
    const q = c.req.query();
    const back = (params: Record<string, string>) => c.redirect(`/security?${new URLSearchParams(params).toString()}#apps`);
    if (q['error']) return back({ app_error: String(q['error_description'] ?? q['error']).slice(0, 200) });
    try {
      const row = await finishSignIn(accountServices(), { state: q['state'] ?? '', code: q['code'] ?? '', userId: s.userId });
      // In the application's team, whichever team the person switched to during the round trip.
      const [team] = await db.query<{ organization_id: string }>('SELECT organization_id FROM teams WHERE id = $1', [row.team_id]);
      if (team) await audit(db, { organizationId: team.organization_id, teamId: row.team_id, actorId: s.userId, action: 'app.account_connect', target: row.name });
      const p = s.principal;
      if (p && p.teamId === row.team_id) {
        const tools = await db.query('SELECT 1 FROM app_tools WHERE app_id = $1 LIMIT 1', [row.id]);
        if (p.role === 'lead' && !tools.length) {
          await refreshApp(db, services.pool.box, p.teamId, row.name, (r) => endpointFor(accountServices(), r, p.userId)).catch((err: unknown) =>
            log.error('apps', 'Reading tools with a lead account failed', err),
          );
        }
      }
      return back({ app: row.name });
    } catch (err) {
      return back({ app_error: err instanceof Error ? err.message.slice(0, 200) : 'The sign-in did not work.' });
    }
  });

  // ---- the person's own two-step sign-in ----

  /** Recorded in the activity log of the organization the person is working in. */
  const twoFactorAudit = async (s: Session, action: string) => {
    if (s.principal) await audit(db, { organizationId: s.principal.organizationId, teamId: s.principal.teamId, actorId: s.userId, action, target: s.email });
  };

  app.get('/api/me/two-factor', async (c) => {
    const s = sessionOf(c);
    return c.json(await twoFactorStatus(db, s.userId));
  });

  app.post('/api/me/two-factor/setup', async (c) => {
    const s = sessionOf(c);
    return c.json(await startSetup(db, services.pool.box, s.userId, s.email));
  });

  /** Turns it on with a code; the person's other sessions close, so every browser signs in with a code from now on. */
  app.post('/api/me/two-factor/confirm', async (c) => {
    const s = sessionOf(c);
    const done = await confirmSetup(db, services.pool.box, s.userId, codeOf(await body(c)));
    await db.query('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2', [s.userId, hashToken(getCookie(c, SESSION_COOKIE) ?? '')]);
    await twoFactorAudit(s, 'two_factor.on');
    return c.json(done);
  });

  app.post('/api/me/two-factor/recovery', async (c) => {
    const s = sessionOf(c);
    try {
      const done = await newRecovery(db, services.pool.box, s.userId, codeOf(await body(c)));
      await twoFactorAudit(s, 'two_factor.recovery');
      return c.json(done);
    } catch (err) {
      await codeRefused(c, s.userId, err);
      return fail(c, err);
    }
  });

  app.post('/api/me/two-factor/off', async (c) => {
    const s = sessionOf(c);
    try {
      await turnOff(db, services.pool.box, s.userId, codeOf(await body(c)));
      await twoFactorAudit(s, 'two_factor.off');
      return c.json({ ok: true });
    } catch (err) {
      await codeRefused(c, s.userId, err);
      return fail(c, err);
    }
  });

  // ---- the person's open sessions ----

  /** Where the person is signed in: each session's browser, address, start and last use, this one marked. */
  app.get('/api/me/sessions', async (c) => {
    const s = sessionOf(c);
    return c.json({ sessions: await openSessions(db, s.userId, s.sessionId) });
  });

  /** Ends one of them, or every other one ('others'): a browser left signed in, or one the person does not know. */
  app.delete('/api/me/sessions/:id', async (c) => {
    const s = sessionOf(c);
    const which = c.req.param('id');
    if (which === s.sessionId) return c.json({ error: 'This is the session you are using: sign out instead.', code: 'session.current' }, 400);
    const ended = await endSessions(db, s.userId, s.sessionId, which);
    if (ended) await twoFactorAudit(s, which === 'others' ? 'session.end_others' : 'session.end');
    return c.json({ ended });
  });

  // ---- the person's own password ----

  /** Whether the person can change a password here: they have one, and no organization of theirs signs in only with its provider. */
  app.get('/api/me/password', async (c) => {
    const s = sessionOf(c);
    const has = await hasPassword(db, s.userId);
    return c.json({ has_password: has, allowed: has && (await passwordAllowed(db, s.userId, s.email)) });
  });

  /** Changes it with the current one. Every session and personal token of the person ends; this browser gets a new session. */
  app.post('/api/me/password', async (c) => {
    const s = sessionOf(c);
    const b = await body(c);
    if (!(await passwordAllowed(db, s.userId, s.email))) {
      throw new UserError('Your organization signs in with single sign-on: use its button instead of a password.', 'forbidden', 'auth.sso_required');
    }
    await changePassword(db, { id: s.userId, email: s.email }, str(b, 'current') ?? '', str(b, 'password') ?? '', addressOf(c));
    setSessionCookie(c, await openSession(db, s.userId, from(c)), secure);
    if (s.principal) await audit(db, { organizationId: s.principal.organizationId, teamId: s.principal.teamId, actorId: s.userId, action: 'password.change', target: s.email });
    return c.json({ ok: true });
  });

  app.post('/api/me/team', async (c) => {
    const s = sessionOf(c);
    const team = (await body(c))['team'];
    if (typeof team !== 'string' || !(await switchTeam(db, s, team))) return c.json({ error: 'You are not a member of that team.', code: 'team.not_member', params: {} }, 400);
    return c.json({ ok: true });
  });

  app.get('/api/tokens', async (c) => {
    const ctx = withTeam(c);
    const p = ctx.session.principal!;
    const tokens = await listTokens(db, { userId: p.userId, teamId: p.teamId });
    return c.json({
      // The most days a new token may last, when the organization limits it.
      max_days: await tokenMaxDays(db, p.teamId),
      tokens: tokens.map((t) => ({
        prefix: t.prefix,
        name: t.name,
        created_at: new Date(t.created_at).toISOString(),
        last_used_at: t.last_used_at ? new Date(t.last_used_at).toISOString() : null,
        expires_at: t.expires_at ? new Date(t.expires_at).toISOString() : null,
        scope: t.scope,
      })),
    });
  });

  app.post('/api/tokens', async (c) => {
    const ctx = withTeam(c);
    const p = ctx.session.principal!;
    const b = await body(c);
    const name = b['name'];
    // Without expires_days (API clients from before), it lasts until revoked, or as long as the organization allows.
    const days = b['expires_days'] === undefined ? undefined : typeof b['expires_days'] === 'number' ? b['expires_days'] : Number.NaN;
    // For the assistant (MCP), or for scripts and spreadsheets (the read API): one never opens the other.
    const scope = b['scope'] === 'api' ? 'api' : 'mcp';
    const t = await issueToken(db, { userId: p.userId, teamId: p.teamId, name: typeof name === 'string' ? name : undefined, expiresDays: days, scope });
    await audit(db, { organizationId: p.organizationId, teamId: p.teamId, actorId: p.userId, action: 'token.create', target: t.prefix, details: { expires_at: t.expires_at, scope } });
    return c.json({ token: t.token, prefix: t.prefix, expires_at: t.expires_at, scope, mcp_url: `${options.publicUrl}/mcp`, api_url: `${options.publicUrl}/api/v1` });
  });

  app.delete('/api/tokens/:prefix', async (c) => {
    const ctx = withTeam(c);
    const p = ctx.session.principal!;
    await revokeToken(db, c.req.param('prefix'), { userId: p.userId });
    await audit(db, { organizationId: p.organizationId, teamId: p.teamId, actorId: p.userId, action: 'token.revoke', target: c.req.param('prefix') });
    return c.json({ ok: true });
  });
}
