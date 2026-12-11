import { createInterface } from 'node:readline';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { audit } from './audit.js';
import type { Db } from './db.js';
import { loadConfig, loadDotEnv, serverPluginsOf } from './config.js';
import { isUserError, UserError } from './errors.js';
import { openRuntime, type Runtime } from './runtime.js';
import { resealAll } from './secret-key.js';
import {
  addAreaMember,
  CONNECTION_DEFAULTS,
  connectionKind,
  connectionUrl,
  createArea,
  createConnection,
  createOrganization,
  createTeam,
  renameTeam,
  createToken,
  createUser,
  findTeam,
  getConnection,
  MAX_QUERIES_AT_ONCE,
  overview,
  removeMember,
  revokeToken,
  ROLES,
  setConnectionDatabases,
  setMember,
  setPassword,
  setPluginEnabled,
  updateConnection,
  type Role,
} from './admin.js';
import { componentGuide } from './plugin-contract.js';
import { usesCredentials } from './connectors/kinds.js';
import { checkPlugin, newPlugin, previewPlugin } from './plugin-kit.js';
import { installedRecords, installPlugin, packPlugin, readGallery, removePlugin } from './plugin-gallery.js';
import { clearTwoFactor } from './two-factor.js';
import { parseAllow, runAgent } from './agents/run.js';
import { PluginRegistry } from './plugins.js';
import { ServerPlugins } from './server-plugins.js';

/** A throwaway connector per kind of database, to check a credential before saving it. */
import { addOrganizationAdmin, createPasswordReset, findOrganization, listPeopleAdmins, removeOrganizationAdmin, setInstallationAdmin } from './access.js';
import { backup, restore, verifyBackup } from './backup.js';
import { principalFor } from './auth.js';
import { BUNDLE_FORMAT, exportBundle, filesOfZip, importBundle, MANIFEST_FILE, MAX_BUNDLE_BYTES, planImport, readBundle, zipBundle, type BundleFile } from './dashboards/bundle.js';
import type { PlatformServices } from './dashboards/service.js';
import type { BundleImported, BundlePlan } from './shared/api/bundles.js';

const HELP = `Statzy administration

Usage: pnpm run cli <command> [options]

  show                                   Organizations, teams, members, areas, connections, plugins, tokens
  org create --name <text> [--id <id>]
  org admin-add --org <id> --email <email>      Appoint an organization admin
  org admin-remove --org <id> --email <email>
  team create --org <id> --name <text> [--id <id>]
  team rename --team <org/team> [--id <id>] [--name <text>]
  user create --email <email> --name <text>
  user password --email <email>          Asks for the new password (or reads USER_PASSWORD)
  user reset-link --email <email>        Prints a one-time link to set a new password
  user two-factor-off --email <email>    Takes two-step sign-in off someone who lost their phone and recovery codes
  admin grant --email <email>            Makes the person an installation admin
  admin revoke --email <email>
  member set --team <org/team> --email <email> --role lead|editor|viewer
  member remove --team <org/team> --email <email>
  area create --team <org/team> --name <text> [--id <id>]
  area add --team <org/team> --area <id> --email <email>
  token create --team <org/team> --email <email> [--name <text>]
  token revoke --prefix <pt_...>
  connection create --team <org/team> --name <id> --url <http://host:8123 | postgres://host:5432/db | mysql://host:3306 | a plugin's> --user <user>
                    [--databases <db1,db2>] [--timeout <seconds>] [--rows <n>] [--at-once <n>]
                    Asks for the password (or reads CONNECTION_PASSWORD). A plugin's kind without credentials (sqlite:sales.db) takes neither.
  connection databases --team <org/team> --name <id> --databases <db1,db2>
  connection limits --team <org/team> --name <id> [--timeout <seconds>] [--rows <n>] [--at-once <n>]
                    --at-once: how many of its queries run at the same time (1 to 32, 4 unless set).
  connection test --team <org/team> --name <id>
  plugin list
  plugin enable --team <org/team> --plugin <name>
  plugin disable --team <org/team> --plugin <name>
  backup --out <folder>                  A copy of the installation: its database (the embedded one's folder, with the
                                         server stopped; pg_dump for PostgreSQL), imported files and installed plugins
  backup verify <folder>                 Checks every file of a backup against its manifest
  restore --from <folder> [--force]      Puts a backup back (the same SECRET_KEY needed); --force replaces what is there,
                                         keeping the embedded database, files and plugins aside, not deleted
  dashboard export --team <org/team> --as <email> --name <dashboard> --out <folder | file.zip> [--draft]
                                         A dashboard as files (docs/dashboards-as-files.md): its published version
                                         (--draft: its latest draft), the datasets it reads, the team's components and
                                         images it uses; never data, credentials or people. Exported again into the
                                         same folder, it replaces the files of the bundle there and nothing else
  dashboard import <folder | file.zip> --team <org/team> --as <email> [--name <dashboard>]
                   [--connection <theirs=ours,...>] [--dry-run]
                                         Saves the datasets, proposes the components for review and saves the
                                         dashboard as a draft, as that person; --dry-run says what it would do
  secret-key reseal                      After replacing SECRET_KEY (the old one in SECRET_KEY_PREVIOUS): seals every
                                         kept secret again with the new key; then SECRET_KEY_PREVIOUS can go

Plugin kit (no database needed; see docs/plugins.md):
  plugin new <name> [--dir <folder>]     A new plugin with one working component, to start from (folder: plugins)
  plugin check <folder> [--pictures <folder>] [--browser <path>]
                                         Reads it as the server will and draws every example, light and dark
  plugin preview <folder> [--port <n>]   Shows its components in the real frame; draws them again on every save
  plugin guide                           How to write a component: the platform's contract
  plugin pack <folder> [--out <folder>] [--index <index.json>]
                                         A plugin as a zip for a gallery, and its entry (added to --index)

Plugin gallery (PLUGIN_GALLERY, or --gallery <address or file>):
  plugin gallery                         The gallery's plugins, and which are installed
  plugin install <name> [--upgrade]      Downloads, checks and installs one in DATA_DIR/plugins; it loads at the next start
  plugin remove <name>                   Removes one installed from a gallery

Database agent, run in the network of databases the platform cannot reach (no database of its own):
  agent --url <platform> --allow <host:port,...>
                                         Asks the platform for the queries of the connections that go through
                                         it, and runs them on the addresses it allows. Its token comes from
                                         AGENT_TOKEN (or --token); AGENT_URL and AGENT_ALLOW stand for the others.

With the embedded database, stop the server before running these commands.`;

type Flags = Record<string, string | undefined>;
type Switches = { upgrade?: boolean; force?: boolean; draft?: boolean; 'dry-run'?: boolean };

/** The options each command takes: one it does not take is refused, never silently ignored. */
export const OPTIONS: Record<string, readonly string[]> = {
  show: [],
  'org create': ['name', 'id'],
  'org admin-add': ['org', 'email'],
  'org admin-remove': ['org', 'email'],
  'team create': ['org', 'name', 'id'],
  'team rename': ['team', 'id', 'name'],
  'user create': ['email', 'name'],
  'user password': ['email'],
  'user reset-link': ['email'],
  'user two-factor-off': ['email'],
  'admin grant': ['email'],
  'admin revoke': ['email'],
  'member set': ['team', 'email', 'role'],
  'member remove': ['team', 'email'],
  'area create': ['team', 'name', 'id'],
  'area add': ['team', 'area', 'email'],
  'token create': ['team', 'email', 'name'],
  'token revoke': ['prefix'],
  'connection create': ['team', 'name', 'url', 'user', 'databases', 'timeout', 'rows', 'at-once'],
  'connection databases': ['team', 'name', 'databases'],
  'connection limits': ['team', 'name', 'timeout', 'rows', 'at-once'],
  'connection test': ['team', 'name'],
  'plugin list': [],
  'plugin enable': ['team', 'plugin'],
  'plugin disable': ['team', 'plugin'],
  'plugin new': ['dir'],
  'plugin check': ['pictures', 'browser'],
  'plugin preview': ['port'],
  'plugin guide': [],
  'plugin pack': ['out', 'index'],
  'plugin gallery': ['gallery'],
  'plugin install': ['gallery', 'upgrade'],
  'plugin remove': [],
  backup: ['out'],
  'backup verify': [],
  restore: ['from', 'force'],
  'secret-key reseal': [],
  agent: ['url', 'allow', 'token'],
  'dashboard export': ['team', 'as', 'name', 'out', 'draft'],
  'dashboard import': ['team', 'as', 'name', 'connection', 'dry-run'],
};

/** Options that are switches: present or not, with no value. */
const SWITCHES = new Set(['upgrade', 'force', 'draft', 'dry-run']);

/** Reads a command line: the command, its action and what follows, and its options, each checked against the command. */
export function parseCommandLine(argv: string[]): { command?: string; action?: string; target?: string; flags: Flags & Switches } {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: true,
    options: Object.fromEntries([...new Set(Object.values(OPTIONS).flat())].map((k) => [k, { type: SWITCHES.has(k) ? ('boolean' as const) : ('string' as const) }])),
  });
  const [command, action, target] = positionals;
  const key = action && OPTIONS[`${command} ${action}`] ? `${command} ${action}` : command;
  const allowed = key ? OPTIONS[key] : undefined;
  const given = Object.entries(values as Record<string, unknown>).filter(([, v]) => v !== undefined).map(([k]) => k);
  const stray = allowed ? given.filter((k) => !allowed.includes(k)) : [];
  if (stray.length) {
    const takes = allowed!.length ? `It takes ${allowed!.map((k) => `--${k}`).join(', ')}.` : 'It takes no options.';
    throw new UserError(`${stray.map((k) => `--${k}`).join(', ')} ${stray.length > 1 ? 'do' : 'does'} not go with ${key}. ${takes}`);
  }
  return { ...(command ? { command } : {}), ...(action ? { action } : {}), ...(target ? { target } : {}), flags: values as Flags & Switches };
}

/**
 * What the command line changed, in the activity log of the organizations it concerns. No person did it
 * (whoever ran it had the server's shell), so it shows as the command line: details.via is 'cli'.
 */
async function recorded(
  db: Db,
  action: string,
  target: string,
  where: { team?: string; org?: string; person?: string; everywhere?: true },
  details: Record<string, unknown> = {},
): Promise<void> {
  let organizations: string[] = [];
  let teamId: string | null = null;
  if (where.team) {
    const team = await findTeam(db, where.team).catch(() => null);
    if (team) [organizations, teamId] = [[team.organizationId], team.id];
  } else if (where.org) {
    const org = await findOrganization(db, where.org).catch(() => null);
    if (org) organizations = [org.id];
  } else if (where.person) {
    // The organizations the person is in, by a team or as an admin: it concerns each of them.
    const rows = await db.query<{ id: string }>(
      `SELECT t.organization_id AS id FROM team_members m JOIN teams t ON t.id = m.team_id JOIN users u ON u.id = m.user_id WHERE lower(u.email) = lower($1)
       UNION SELECT a.organization_id FROM organization_admins a JOIN users u ON u.id = a.user_id WHERE lower(u.email) = lower($1)`,
      [where.person],
    );
    organizations = rows.map((r) => r.id);
  } else if (where.everywhere) {
    organizations = (await db.query<{ id: string }>('SELECT id FROM organizations')).map((r) => r.id);
  }
  for (const organizationId of organizations) await audit(db, { organizationId, teamId, action, target, details: { ...details, via: 'cli' } });
}

function need(flags: Flags, name: string): string {
  const value = flags[name]?.trim();
  if (!value) throw new UserError(`Missing --${name}.`);
  return value;
}

/** Comma or space separated. PowerShell turns an unquoted a,b,c into "a b c". */
function list(value: string | undefined): string[] {
  return (value ?? '')
    .split(/[\s,]+/)
    .map((v) => v.trim())
    .filter(Boolean);
}

function positiveInt(value: string | undefined, name: string): number | undefined {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new UserError(`--${name} must be a positive whole number.`);
  return n;
}

function queriesAtOnce(value: string | undefined): number | undefined {
  const n = positiveInt(value, 'at-once');
  if (n !== undefined && n > MAX_QUERIES_AT_ONCE) throw new UserError(`--at-once must be a whole number from 1 to ${MAX_QUERIES_AT_ONCE}.`);
  return n;
}

async function askHidden(question: string): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) {
    const rl = createInterface({ input: stdin });
    for await (const line of rl) {
      rl.close();
      return line;
    }
    return '';
  }
  process.stdout.write(question);
  return new Promise((resolve, reject) => {
    let value = '';
    const cleanup = () => {
      stdin.off('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
      process.stdout.write('\n');
    };
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          cleanup();
          resolve(value);
          return;
        }
        if (ch === '\u0003') {
          cleanup();
          reject(new UserError('Cancelled.'));
          return;
        }
        if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1);
        else value += ch;
      }
    };
    stdin.setRawMode(true);
    stdin.setEncoding('utf8');
    stdin.resume();
    stdin.on('data', onData);
  });
}

/** Compares what the credential reaches with what the team will use. */
function reportDatabases(reachable: string[], chosen: string[]) {
  console.log(`The credential reaches ${reachable.length} database(s): ${reachable.join(', ') || '(none)'}`);
  const missing = chosen.filter((d) => !reachable.includes(d));
  if (missing.length) throw new UserError(`The credential does not reach: ${missing.join(', ')}.`);
  const extra = reachable.filter((d) => !chosen.includes(d));
  if (chosen.length && extra.length) {
    console.log(
      `Warning: the credential also reaches ${extra.join(', ')}. The platform will only use ${chosen.join(', ')}, ` +
        'but real isolation depends on the credential: create a database user that only sees this team\'s databases.',
    );
  }
}

/** Runs a command that works on the platform's database. */
export async function run(rt: Runtime, command: string, action: string | undefined, flags: Flags) {
  const key = action ? `${command} ${action}` : command;
  switch (key) {
    case 'secret-key reseal': {
      if (!rt.box.rotating) {
        console.log('SECRET_KEY_PREVIOUS is not set: everything is already sealed with SECRET_KEY. To replace the key, start with the new one in SECRET_KEY and the old one in SECRET_KEY_PREVIOUS, then run this.');
      }
      const report = await resealAll(rt.db, rt.box);
      await recorded(rt.db, 'secret_key.reseal', '', { everywhere: true }, { sealed: report.sealed, unreadable: report.unreadable });
      const sealed = Object.entries(report.sealed);
      console.log(sealed.length ? `Sealed again with SECRET_KEY: ${sealed.map(([k, n]) => `${k} ${n}`).join(', ')}` : 'Nothing to seal again.');
      const unreadable = Object.entries(report.unreadable);
      if (unreadable.length) {
        console.log(
          `No key given opens these: ${unreadable.map(([k, n]) => `${k} ${n}`).join(', ')}. They were sealed with a key the platform was not given: add it to SECRET_KEY_PREVIOUS and run this again, or set those secrets anew.`,
        );
        process.exitCode = 1;
      } else if (rt.box.rotating) {
        console.log('Every secret is sealed with SECRET_KEY: SECRET_KEY_PREVIOUS can go. Recovery codes made with the old key work only while it is set: people may make new ones in Security.');
      }
      return;
    }
    case 'show': {
      const data = await overview(rt.db);
      if (!data.organizations.length) console.log('No organizations yet. Start with: org create --name "My company"');
      for (const org of data.organizations) {
        console.log(`\n${org.name} (${org.slug})`);
        if (!org.teams.length) console.log('  No teams.');
        for (const team of org.teams) {
          console.log(`  Team ${team.name} (${org.slug}/${team.slug})`);
          for (const m of team.members) console.log(`    · ${m.name} <${m.email}>: ${m.role}`);
          for (const a of team.areas) console.log(`    Area ${a.name} (${a.slug}): ${a.members} member(s)`);
          for (const c of team.connections) {
            console.log(`    Connection ${c.name}: ${c.kind} ${c.url} as ${c.username}; databases: ${c.databases.join(', ') || '(none chosen)'}`);
          }
          if (team.plugins.length) console.log(`    Plugins: ${team.plugins.join(', ')}`);
          for (const t of team.tokens) {
            const used = t.lastUsedAt ? `used ${new Date(t.lastUsedAt).toISOString()}` : 'never used';
            console.log(`    Token ${t.prefix}… of ${t.email} ("${t.name}"): ${t.revoked ? 'revoked' : used}`);
          }
        }
      }
      if (data.people.length) {
        console.log(`\nPeople: ${data.people.map((p) => `${p.name} <${p.email}>${p.has_password ? '' : ' (no password)'}`).join(', ')}`);
      }
      const admins = await listPeopleAdmins(rt.db);
      console.log(`Installation admins: ${admins.installation.join(', ') || '(none: grant one with admin grant --email ...)'}`);
      for (const [org, emails] of Object.entries(admins.organizations)) console.log(`Admins of ${org}: ${emails.join(', ')}`);
      return;
    }
    case 'admin grant':
    case 'admin revoke': {
      const email = need(flags, 'email');
      await setInstallationAdmin(rt.db, { email, admin: action === 'grant' });
      // An installation admin can act in every organization: each of them is told.
      await recorded(rt.db, `installation_admin.${action}`, email, { everywhere: true });
      console.log(action === 'grant' ? `${email} is an installation admin.` : `${email} is no longer an installation admin.`);
      return;
    }
    case 'org admin-add': {
      await addOrganizationAdmin(rt.db, { organization: need(flags, 'org'), email: need(flags, 'email') });
      await recorded(rt.db, 'org_admin.add', need(flags, 'email'), { org: need(flags, 'org') });
      console.log(`${flags.email} is an admin of ${flags.org}.`);
      return;
    }
    case 'org admin-remove': {
      await removeOrganizationAdmin(rt.db, { organization: need(flags, 'org'), email: need(flags, 'email') });
      await recorded(rt.db, 'org_admin.remove', need(flags, 'email'), { org: need(flags, 'org') });
      console.log(`${flags.email} is no longer an admin of ${flags.org}.`);
      return;
    }
    case 'user reset-link': {
      const email = need(flags, 'email');
      const reset = await createPasswordReset(rt.db, email);
      if (!reset) throw new UserError(`Nobody has the email ${email}.`);
      await recorded(rt.db, 'person.reset_link', reset.email, { person: reset.email });
      console.log(`Send this link to ${reset.email}. It works once, until ${reset.expiresAt.toISOString()}:`);
      console.log(`  ${rt.config.publicUrl}/reset/${reset.token}`);
      return;
    }
    case 'org create': {
      const org = await createOrganization(rt.db, { name: need(flags, 'name'), ...(flags.id ? { slug: flags.id } : {}) });
      await recorded(rt.db, 'organization.create', org.name, { org: org.slug });
      console.log(`Organization created: ${org.name} (${org.slug})`);
      return;
    }
    case 'team create': {
      const team = await createTeam(rt.db, { organization: need(flags, 'org'), name: need(flags, 'name'), ...(flags.id ? { slug: flags.id } : {}) });
      await recorded(rt.db, 'team.create', team.name, { team: team.ref });
      console.log(`Team created: ${team.name} (${team.ref})`);
      return;
    }
    case 'team rename': {
      if (!flags.id && !flags.name) throw new UserError('Give a new --id, a new --name, or both.');
      const team = await renameTeam(rt.db, {
        team: need(flags, 'team'),
        ...(flags.id ? { slug: flags.id } : {}),
        ...(flags.name ? { name: flags.name } : {}),
      });
      await recorded(rt.db, 'team.rename', team.name, { team: team.ref }, { team: flags.team, ...(flags.id ? { id: flags.id } : {}), ...(flags.name ? { name: flags.name } : {}) });
      console.log(`Team renamed: ${team.name} (${team.ref})`);
      return;
    }
    case 'user create': {
      const user = await createUser(rt.db, { email: need(flags, 'email'), name: need(flags, 'name') });
      console.log(`Person created: ${user.name} <${user.email}>. Set a password with: user password --email ${user.email}`);
      return;
    }
    case 'user password': {
      const email = need(flags, 'email');
      const password = process.env['USER_PASSWORD'] ?? (await askHidden(`New password for ${email}: `));
      await setPassword(rt.db, { email, password });
      await recorded(rt.db, 'person.password_set', email, { person: email });
      console.log('Password set. Open sessions of this person were closed.');
      return;
    }
    case 'user two-factor-off': {
      const email = need(flags, 'email').trim().toLowerCase();
      const [user] = await rt.db.query<{ id: string }>('SELECT id FROM users WHERE email = $1', [email]);
      if (!user) throw new UserError(`No one has the email ${email}.`, 'not_found', 'person.not_found', { p1: email });
      await clearTwoFactor(rt.db, user.id);
      await recorded(rt.db, 'member.two_factor_reset', email, { person: email });
      console.log(`Two-step sign-in is off for ${email}: the next sign-in asks only for the password, unless the organization requires it.`);
      return;
    }
    case 'member set': {
      const role = need(flags, 'role').toLowerCase() as Role;
      if (!ROLES.includes(role)) throw new UserError(`The role must be one of: ${ROLES.join(', ')}.`);
      const m = await setMember(rt.db, { team: need(flags, 'team'), email: need(flags, 'email'), role });
      await recorded(rt.db, 'member.role', m.email, { team: need(flags, 'team') }, { role });
      console.log(`${m.email} is ${role} in ${m.team}.`);
      return;
    }
    case 'member remove': {
      await removeMember(rt.db, { team: need(flags, 'team'), email: need(flags, 'email') });
      await recorded(rt.db, 'member.remove', need(flags, 'email'), { team: need(flags, 'team') });
      console.log('Member removed. Their tokens for that team stop working.');
      return;
    }
    case 'area create': {
      const area = await createArea(rt.db, { team: need(flags, 'team'), name: need(flags, 'name'), ...(flags.id ? { slug: flags.id } : {}) });
      await recorded(rt.db, 'area.create', area.name, { team: need(flags, 'team') });
      console.log(`Area created: ${area.name} (${area.slug})`);
      return;
    }
    case 'area add': {
      await addAreaMember(rt.db, { team: need(flags, 'team'), area: need(flags, 'area'), email: need(flags, 'email') });
      await recorded(rt.db, 'area.member_add', `${need(flags, 'area')} / ${need(flags, 'email')}`, { team: need(flags, 'team') });
      console.log('Added to the area.');
      return;
    }
    case 'token create': {
      const t = await createToken(rt.db, { team: need(flags, 'team'), email: need(flags, 'email'), ...(flags.name ? { name: flags.name } : {}) });
      await recorded(rt.db, 'token.create', t.prefix, { team: need(flags, 'team') }, { email: need(flags, 'email'), expires_at: t.expires_at, scope: t.scope });
      console.log('Token created. Copy it now: it is not shown again.\n');
      console.log(`  ${t.token}\n`);
      console.log('To connect Claude Code:');
      console.log(`  claude mcp add --transport http statzy ${rt.config.publicUrl}/mcp --header "Authorization: Bearer ${t.token}"`);
      return;
    }
    case 'token revoke': {
      const prefix = need(flags, 'prefix');
      const owner = (await rt.db.query<{ team: string; email: string }>(
        `SELECT o.slug || '/' || t.slug AS team, u.email FROM api_tokens k JOIN teams t ON t.id = k.team_id JOIN organizations o ON o.id = t.organization_id JOIN users u ON u.id = k.user_id
          WHERE k.prefix = $1 AND k.revoked_at IS NULL`,
        [prefix],
      ))[0];
      await revokeToken(rt.db, prefix);
      if (owner) await recorded(rt.db, 'token.revoke', prefix, { team: owner.team }, { email: owner.email });
      console.log('Token revoked.');
      return;
    }
    case 'connection create': {
      const team = need(flags, 'team');
      const name = need(flags, 'name');
      const url = need(flags, 'url');
      // The kind of database comes from the address: http(s) for ClickHouse, postgres:// or mysql://, or a plugin's scheme.
      const kind = connectionKind(connectionUrl(url));
      // A file (a plugin's kind without credentials) has no user or password.
      const withCredentials = usesCredentials(kind);
      const username = withCredentials ? need(flags, 'user') : '';
      const databases = list(flags.databases);
      const timeoutS = positiveInt(flags.timeout, 'timeout');
      const maxRows = positiveInt(flags.rows, 'rows');
      const atOnce = queriesAtOnce(flags['at-once']);
      const password = withCredentials ? (process.env['CONNECTION_PASSWORD'] ?? (await askHidden(`Password for ${username}: `))) : '';
      const probe = rt.pool.probe(kind, { url, username, timeoutMs: 30_000, maxRows: CONNECTION_DEFAULTS.maxRows, maxConcurrent: 1 }, password);
      let reachable: string[];
      try {
        reachable = await probe.listDatabases();
      } catch (err) {
        throw new UserError(`Could not connect to ${url} as ${username}. ${err instanceof Error ? err.message : err}`);
      } finally {
        await probe.close();
      }
      reportDatabases(reachable, databases);
      await createConnection(rt.db, rt.box, {
        team,
        name,
        kind,
        url,
        username,
        password,
        databases,
        ...(timeoutS ? { timeoutMs: timeoutS * 1000 } : {}),
        ...(maxRows ? { maxRows } : {}),
        ...(atOnce ? { maxConcurrent: atOnce } : {}),
      });
      await recorded(rt.db, 'connection.create', name, { team }, { kind, databases });
      console.log(`Connection "${name}" saved in ${team}. The password is stored encrypted.`);
      if (!databases.length) {
        console.log(`Choose the databases the team will use: pnpm run cli connection databases --team ${team} --name ${name} --databases <db1,db2>`);
      }
      return;
    }
    case 'connection databases': {
      const team = need(flags, 'team');
      const name = need(flags, 'name');
      const databases = list(need(flags, 'databases'));
      const conn = await getConnection(rt.db, team, name);
      reportDatabases(await rt.pool.get(conn).listDatabases(), databases);
      await setConnectionDatabases(rt.db, { team, name, databases });
      await recorded(rt.db, 'connection.update', name, { team }, { databases });
      console.log(`Team ${team} will use: ${databases.join(', ')}.`);
      return;
    }
    case 'connection limits': {
      const team = need(flags, 'team');
      const name = need(flags, 'name');
      const timeoutS = positiveInt(flags.timeout, 'timeout');
      const maxRows = positiveInt(flags.rows, 'rows');
      const atOnce = queriesAtOnce(flags['at-once']);
      if (!timeoutS && !maxRows && !atOnce) throw new UserError('Give at least one of --timeout, --rows and --at-once.');
      await updateConnection(rt.db, rt.box, {
        team,
        name,
        ...(timeoutS ? { timeoutMs: timeoutS * 1000 } : {}),
        ...(maxRows ? { maxRows } : {}),
        ...(atOnce ? { maxConcurrent: atOnce } : {}),
      });
      const { settings } = await getConnection(rt.db, team, name);
      await recorded(rt.db, 'connection.update', name, { team }, { timeout_ms: settings.timeoutMs, max_rows: settings.maxRows, at_once: settings.maxConcurrent });
      console.log(`Connection "${name}": ${settings.timeoutMs / 1000} s and ${settings.maxRows} rows per query, ${settings.maxConcurrent} at once.`);
      return;
    }
    case 'connection test': {
      const conn = await getConnection(rt.db, need(flags, 'team'), need(flags, 'name'));
      const connector = rt.pool.get(conn);
      reportDatabases(await connector.listDatabases(), conn.databases);
      const tables = await connector.listTables(conn.databases);
      console.log(`Connection works. Tables visible to the team: ${tables.length}.`);
      return;
    }
    case 'plugin list': {
      const plugins = rt.plugins.list();
      if (!plugins.length) console.log(`No plugins found in ${rt.config.pluginsDir}.`);
      const running = new Set(rt.serverPlugins.kinds.map((k) => k.plugin).concat(rt.serverPlugins.formats.map((f) => f.plugin)));
      for (const p of plugins) {
        const parts = [
          p.components.length ? `components: ${p.components.map((c) => c.tag).join(', ')}` : '',
          p.themes.length ? `themes: ${p.themes.map((t) => t.name).join(', ')}` : '',
          p.connectors.length ? `connectors: ${p.connectors.map((c) => c.title).join(', ')}` : '',
          p.formats.length ? `formats: ${p.formats.map((f) => f.title).join(', ')}` : '',
          p.server ? (running.has(p.name) ? 'server code running' : 'server code off (SERVER_PLUGINS)') : '',
        ].filter(Boolean);
        console.log(`${p.name} ${p.version}${p.builtin ? ' (built in)' : ''}: ${p.title}. ${parts.join('; ')}`);
      }
      return;
    }
    case 'plugin enable':
    case 'plugin disable': {
      const enabled = action === 'enable';
      await setPluginEnabled(rt.db, rt.plugins, { team: need(flags, 'team'), plugin: need(flags, 'plugin'), enabled });
      await recorded(rt.db, enabled ? 'plugin.enable' : 'plugin.disable', need(flags, 'plugin'), { team: need(flags, 'team') });
      console.log(`Plugin ${flags.plugin} ${enabled ? 'enabled' : 'disabled'} for ${flags.team}.`);
      return;
    }
    default:
      throw new UserError(`Unknown command: ${key || '(empty)'}\n\n${HELP}`);
  }
}

/** The services a command line works with, as the server's: the person's permissions apply in them. */
function servicesOf(rt: Runtime): PlatformServices {
  const c = rt.config;
  return {
    db: rt.db,
    pool: rt.pool,
    files: rt.files,
    results: rt.results,
    plugins: rt.plugins,
    serverPlugins: rt.serverPlugins,
    timeZone: c.timeZone,
    currency: c.currency,
    locale: c.locale,
  };
}

/** A member of a team, by their email: a command that acts as a person does what that person may do, no more. */
async function memberAs(db: Db, team: string, email: string) {
  const t = await findTeam(db, team);
  const [user] = await db.query<{ id: string }>('SELECT id FROM users WHERE lower(email) = lower($1)', [email]);
  const who = user ? await principalFor(db, user.id, t.id) : null;
  if (!who) throw new UserError(`${email} is not a member of ${team}.`);
  return who;
}

/** The bundle files there were in a folder: what an export into it again replaces. Anything else stays. */
const BUNDLE_ENTRIES = [MANIFEST_FILE, 'dashboard.json', 'dashboard.html', 'datasets', 'components', 'images', 'page'];

/** Writes a bundle into a folder: an empty or new one, or one holding a bundle already (a repository's). */
export function writeFolder(out: string, files: BundleFile[]) {
  if (existsSync(out)) {
    if (!statSync(out).isDirectory()) throw new UserError(`${out} is a file: give a folder, or a name ending in .zip.`);
    const present = readdirSync(out).filter((f) => !f.startsWith('.'));
    if (present.length) {
      let isBundle: boolean;
      try {
        isBundle = (JSON.parse(readFileSync(join(out, MANIFEST_FILE), 'utf8')) as { format?: unknown }).format === BUNDLE_FORMAT;
      } catch {
        isBundle = false;
      }
      if (!isBundle) throw new UserError(`${out} is not empty and holds no dashboard bundle: give an empty folder, or the folder of an earlier export.`);
      for (const entry of BUNDLE_ENTRIES) rmSync(join(out, entry), { recursive: true, force: true });
    }
  }
  for (const f of files) {
    const path = join(out, ...f.path.split('/'));
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, f.data);
  }
}

/** The files of a bundle on disk: a zip, or a folder (its hidden folders, such as .git, left out). */
export function readBundleFrom(source: string): BundleFile[] {
  if (!existsSync(source)) throw new UserError(`There is no ${source}.`);
  if (!statSync(source).isDirectory()) return filesOfZip(readFileSync(source));
  const files: BundleFile[] = [];
  let total = 0;
  const walk = (dir: string, prefix: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path, `${prefix}${entry.name}/`);
      else if (entry.isFile()) {
        total += statSync(path).size;
        if (total > MAX_BUNDLE_BYTES) throw new UserError(`The folder holds more than ${MAX_BUNDLE_BYTES / 1024 / 1024} MB: a bundle is smaller.`);
        files.push({ path: `${prefix}${entry.name}`, data: readFileSync(path) });
      }
    }
  };
  walk(source, '');
  return files;
}

/** theirs=ours,…: the team's connection for each connection the bundle was written for. */
function connectionMap(value: string | undefined): Record<string, string> | undefined {
  if (!value) return undefined;
  const out: Record<string, string> = {};
  for (const pair of list(value)) {
    const [theirs, ours, extra] = pair.split('=');
    if (!theirs || !ours || extra !== undefined) throw new UserError(`--connection takes pairs such as warehouse=replica; "${pair}" is not one.`);
    out[theirs] = ours;
  }
  return out;
}

const STATUS_WORDS = { new: 'new', changed: 'changed', unchanged: 'unchanged' } as const;

/** What an import would do, in lines. */
function planLines(p: BundlePlan): string[] {
  const lines = [`"${p.title}", its ${p.exported} version, written by version ${p.platform}${p.newer ? ' (newer than this one: something in it may not be understood)' : ''}.`];
  lines.push(
    p.blocked === 'name_taken'
      ? `Dashboard ${p.name}: the team has one of this name that you cannot change. Import it with --name <another>.`
      : p.blocked === 'archived'
        ? `Dashboard ${p.name}: archived. Restore it first, or import it with --name <another>.`
        : `Dashboard ${p.name}: ${p.dashboard === 'new' ? 'new, saved as a draft' : p.dashboard === 'changed' ? 'a new draft over the one it has' : 'unchanged'}.`,
  );
  if (p.connections.length) {
    lines.push('Connections:');
    for (const c of p.connections) {
      const to = c.to
        ? `${c.to}${c.guessed ? ' (the only one of the same kind: check it, or choose with --connection)' : ''}${c.other_dialect ? ' (another SQL dialect: its datasets will likely fail)' : ''}`
        : `none: choose one with --connection ${c.name}=<one of: ${p.choices.map((x) => x.name).join(', ') || 'the team has none'}>`;
      lines.push(`  ${c.name} (${c.kind}) → ${to}`);
    }
  }
  if (p.datasets.length) {
    lines.push('Datasets:');
    for (const d of p.datasets) lines.push(`  ${d.name}: ${STATUS_WORDS[d.status]}${d.loses_certification ? ', losing its certification' : ''}`);
  }
  if (p.components.length) {
    lines.push('Components of the team:');
    for (const c of p.components) lines.push(`  ${c.tag}: ${STATUS_WORDS[c.status]}${c.status === 'unchanged' ? '' : ', waiting for a lead to review it'}`);
  }
  if (p.images) lines.push(`Images: ${p.images}.`);
  if (p.page) lines.push("A page made outside the platform: its files wait for a lead to allow them, as an upload's.");
  if (p.missing_tables.length) lines.push(`The page lets people change ${p.missing_tables.join(', ')}, which this team's files do not have: import them before publishing.`);
  return lines;
}

/** What an import did, in lines; whether something failed. */
function importedLines(r: BundleImported, publicUrl: string): { lines: string[]; failed: boolean } {
  const lines: string[] = [];
  let failed = false;
  for (const d of r.datasets) {
    if (d.status === 'failed') failed = true;
    lines.push(`Dataset ${d.name}: ${d.status}${d.error ? `. ${d.error.message}` : ''}`);
  }
  for (const c of r.components) {
    if (c.status === 'failed') failed = true;
    lines.push(`Component ${c.tag}: ${c.status === 'proposed' ? 'proposed, waiting for a lead to review it' : c.status}${c.error ? `. ${c.error.message}` : ''}`);
  }
  if (r.images.saved || r.images.failed) lines.push(`Images: ${r.images.saved} kept${r.images.failed ? `, ${r.images.failed} could not be` : ''}.`);
  if (r.images.failed) failed = true;
  if (r.page && !r.page.allowed) lines.push("Its page's files wait for a lead to allow them.");
  if (r.dashboard.status === 'failed') {
    failed = true;
    lines.push(`Dashboard ${r.name} was not saved. ${r.dashboard.error?.message ?? ''}`.trim());
  } else {
    lines.push(
      r.dashboard.status === 'unchanged'
        ? `Dashboard ${r.name}: its draft already looks like this.`
        : `Dashboard ${r.name}: draft version ${r.dashboard.version} saved. A person reviews and publishes it: ${publicUrl.replace(/\/$/, '')}/d/${r.name}?version=draft`,
    );
  }
  return { lines, failed };
}

/** dashboard export and dashboard import: a dashboard as files, as the person named. */
async function dashboardFiles(rt: Runtime, action: string | undefined, target: string | undefined, flags: Flags & Switches) {
  const services = servicesOf(rt);
  const team = need(flags, 'team');
  const who = await memberAs(rt.db, team, need(flags, 'as'));
  if (action === 'export') {
    const out = need(flags, 'out');
    const kind = (flags as Switches).draft ? 'draft' : 'published';
    const bundle = await exportBundle(services, who, need(flags, 'name'), kind);
    if (/\.zip$/i.test(out)) {
      mkdirSync(dirname(resolve(out)), { recursive: true });
      writeFileSync(out, zipBundle(bundle.files));
    } else writeFolder(out, bundle.files);
    await audit(rt.db, {
      organizationId: who.organizationId,
      teamId: who.teamId,
      actorId: who.userId,
      action: 'dashboard.bundle_export',
      target: bundle.name,
      details: { version: kind, files: bundle.files.length, via: 'cli' },
    });
    console.log(`Exported "${bundle.title}" (${bundle.name}), its ${kind} version: ${bundle.files.length} files in ${out}.`);
    return;
  }
  if (action !== 'import') throw new UserError(`Unknown command: dashboard ${action ?? ''}. It is dashboard export or dashboard import.`);
  if (!target) throw new UserError('Say which bundle: dashboard import <folder | file.zip>.');
  const bundle = readBundle(readBundleFrom(target));
  const options = { name: flags['name'], connections: connectionMap(flags['connection']), via: 'cli' as const };
  const { plan } = await planImport(services, who, bundle, options);
  for (const line of planLines(plan)) console.log(line);
  if ((flags as Switches)['dry-run']) return;
  console.log('');
  const done = importedLines(await importBundle(services, who, bundle, options), rt.config.publicUrl);
  for (const line of done.lines) console.log(line);
  if (done.failed) process.exitCode = 1;
}

/** The gallery's commands: what it offers, and installing or removing one of its plugins. */
/** The database agent, until it is stopped (Ctrl+C, or the container stops). */
async function agent(flags: Flags) {
  const url = flags['url']?.trim() || process.env['AGENT_URL']?.trim();
  const token = flags['token']?.trim() || process.env['AGENT_TOKEN']?.trim();
  const allow = flags['allow'] ?? process.env['AGENT_ALLOW'] ?? '';
  if (!url || !token) throw new UserError("Give the platform's address (--url or AGENT_URL) and the agent's token (AGENT_TOKEN), as the team's Connections page shows them.");
  const stop = new AbortController();
  process.once('SIGINT', () => stop.abort());
  process.once('SIGTERM', () => stop.abort());
  // Kinds of database plugins add (SQL Server): the ones in its plugins folder that SERVER_PLUGINS allows, as on the platform.
  const registry = PluginRegistry.load([resolve(process.env['PLUGINS_DIR'] || 'plugins')]);
  const added = await ServerPlugins.load(registry, serverPluginsOf(process.env['SERVER_PLUGINS']), () => undefined);
  await runAgent({ url, token, allow: parseAllow(allow), signal: stop.signal, plugins: { kinds: added.kinds, factories: added.factories() } });
}

async function gallery(action: string, target: string | undefined, flags: Flags & { upgrade?: boolean }) {
  const config = loadConfig();
  const source = flags.gallery ?? config.pluginGallery;
  if (action === 'remove') {
    if (!target) throw new UserError('Name the plugin: pnpm run cli plugin remove <name>');
    removePlugin({ name: target, installedDir: config.installedPluginsDir });
    console.log(`Plugin "${target}" removed. It goes when the server starts again.`);
    return;
  }
  if (!source) throw new UserError('There is no gallery: set PLUGIN_GALLERY (an address or a file), or give --gallery.');
  const g = await readGallery(source);
  for (const p of g.problems) console.log(`! ${p}`);
  if (action === 'gallery') {
    const installed = new Map(installedRecords(config.installedPluginsDir).map((r) => [r.name, r.version]));
    if (!g.plugins.length) console.log(`The gallery at ${g.url} has no plugins.`);
    for (const p of g.plugins) {
      const have = installed.get(p.name);
      const status = existsSync(join(config.pluginsDir, p.name)) ? 'comes with the platform' : have === p.version ? 'installed' : have ? `installed ${have}, ${p.version} available` : 'not installed';
      console.log(`${p.name} ${p.version}: ${p.title}. Adds ${p.adds.join(', ')}${p.server ? '; has server code' : ''}. ${status}.`);
    }
    return;
  }
  if (!target) throw new UserError('Name the plugin: pnpm run cli plugin install <name>');
  const done = await installPlugin({ gallery: g, name: target, shippedDir: config.pluginsDir, installedDir: config.installedPluginsDir, upgrade: Boolean(flags.upgrade) });
  console.log(`Plugin "${done.name}" ${done.version} ${done.replaced ? `installed over ${done.replaced}` : 'installed'} in ${config.installedPluginsDir}. Start the server again to load it.`);
  if (done.server) {
    console.log(
      config.serverPlugins.includes(done.name)
        ? 'Its server code (connectors, formats) runs: SERVER_PLUGINS names it.'
        : `Its server code (connectors, formats) runs only if SERVER_PLUGINS names it (now: ${config.serverPlugins.join(', ') || 'none'}). Read that code first.`,
    );
  }
}

/** The plugin kit's commands. */
async function kit(action: string, target: string | undefined, flags: Flags) {
  const pluginsDir = process.env['PLUGINS_DIR'] || 'plugins';
  if (action === 'guide') {
    console.log(componentGuide());
    return;
  }
  if (action === 'pack') {
    if (!target) throw new UserError("Name the plugin's folder: pnpm run cli plugin pack <folder>");
    const { zip, entry, skipped } = packPlugin(target);
    for (const s of skipped) console.warn(`Left out of the package: ${s}`);
    const out = flags.out ?? (flags.index ? dirname(flags.index) : '.');
    mkdirSync(out, { recursive: true });
    const file = `${entry.name}-${entry.version}.zip`;
    writeFileSync(join(out, file), zip);
    const listed = { ...entry, url: file };
    if (flags.index) {
      const index = existsSync(flags.index) ? (JSON.parse(readFileSync(flags.index, 'utf8')) as { plugins?: { name: string }[] }) : {};
      const plugins = [...(index.plugins ?? []).filter((p) => p.name !== entry.name), listed].sort((a, b) => a.name.localeCompare(b.name));
      writeFileSync(flags.index, `${JSON.stringify({ ...index, plugins }, null, 2)}\n`);
    }
    console.log(`${join(out, file)}: ${zip.length} bytes, sha256 ${entry.sha256}${flags.index ? `; listed in ${flags.index}` : ''}`);
    console.log(JSON.stringify(listed, null, 2));
    return;
  }
  if (!target) throw new UserError(`Name the plugin${action === 'new' ? '' : "'s folder"}: pnpm run cli plugin ${action} <${action === 'new' ? 'name' : 'folder'}>`);
  if (action === 'new') {
    const files = newPlugin({ name: target, dir: flags.dir ?? pluginsDir });
    const folder = dirname(files[0]!);
    console.log(['A new plugin, ready to try:', ...files.map((f) => `  ${f}`), `Next: pnpm run cli plugin preview ${folder}`].join('\n'));
    return;
  }
  if (action === 'check') {
    // Against the installed plugins too: the server skips one that takes what they have.
    const installedDir = join(resolve(process.env['DATA_DIR'] || './data'), 'plugins');
    const result = await checkPlugin({ dir: target, pluginsDir, installedDir, pictures: flags.pictures, browser: flags.browser });
    console.log(result.lines.join('\n'));
    console.log(result.ok ? 'The plugin is ready.' : 'The plugin has problems (✗ above).');
    if (!result.ok) process.exitCode = 1;
    return;
  }
  const port = Number(flags.port ?? 4180);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new UserError('--port is a port number, such as 4180.');
  const preview = previewPlugin({ dir: target, pluginsDir, port });
  console.log(`Preview on ${preview.url} (Ctrl+C to stop). Each save draws the components again.`);
  await new Promise<void>((resolve) => process.once('SIGINT', () => {
    preview.close();
    resolve();
  }));
}

async function main(argv: string[]) {
  const { command, action, target, flags: values } = parseCommandLine(argv);
  const positionals = [command, action, target];
  if (!command || command === 'help') {
    console.log(HELP);
    return;
  }
  loadDotEnv();
  // The plugin kit works on a folder, without the platform's database.
  if (command === 'plugin' && action && ['new', 'check', 'preview', 'guide', 'pack'].includes(action)) {
    await kit(action, positionals[2], values as Flags);
    return;
  }
  // The database agent runs elsewhere, with no database of the platform's.
  if (command === 'agent') {
    await agent(values as Flags);
    return;
  }
  // So does the gallery: it works on the folder of installed plugins, which loads at the next start.
  if (command === 'plugin' && action && ['gallery', 'install', 'remove'].includes(action)) {
    await gallery(action, positionals[2], values as Flags & { upgrade?: boolean });
    return;
  }
  // A backup and a restore work on the installation's folders and database themselves, not on an open runtime.
  if (command === 'backup' && action === 'verify') {
    const folder = positionals[2];
    if (!folder) throw new UserError('Say which backup: backup verify <folder>.');
    const { manifest, problems } = verifyBackup(folder);
    if (problems.length) {
      console.error(`The backup does not match its manifest:\n  ${problems.join('\n  ')}`);
      process.exitCode = 1;
    } else console.log(`OK: ${manifest.files.length} files of a backup made on ${manifest.created_at} by version ${manifest.version} (schema ${manifest.schema}).`);
    return;
  }
  if (command === 'backup') {
    const out = (values as { out?: string }).out;
    if (!out) throw new UserError('Say where: backup --out <folder>.');
    const m = await backup(loadConfig(), out);
    const bytes = m.files.reduce((n, f) => n + f.bytes, 0);
    console.log(`Backed up to ${out}: the ${m.database === 'pglite' ? 'embedded database' : 'PostgreSQL database'} and ${m.files.length} files, ${Math.round(bytes / 1024)} KB. It needs the key ${m.key_fingerprint}… to be restored.`);
    return;
  }
  if (command === 'restore') {
    const from = (values as { from?: string }).from;
    if (!from) throw new UserError('Say which backup: restore --from <folder>.');
    const m = await restore(loadConfig(), from, { force: Boolean((values as { force?: boolean }).force) });
    console.log(`Restored the backup made on ${m.created_at} (version ${m.version}) and brought it to this version.`);
    return;
  }
  const rt = await openRuntime(loadConfig());
  try {
    if (command === 'dashboard') await dashboardFiles(rt, action, positionals[2], values as Flags & Switches);
    else await run(rt, command, action, values as Flags);
  } finally {
    await rt.close();
  }
}

/** Run as a program (pnpm run cli, node dist/cli.js), not imported (the tests). */
function isEntry(): boolean {
  if (!process.argv[1]) return false;
  try {
    const same = (a: string, b: string) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
    return same(realpathSync(process.argv[1]), realpathSync(fileURLToPath(import.meta.url)));
  } catch {
    return false;
  }
}

if (isEntry()) {
  main(process.argv.slice(2)).catch((err: unknown) => {
    if (isUserError(err)) console.error(err.message);
    else if (err instanceof Error && /Unknown option|Unexpected argument/.test(err.message)) console.error(`${err.message}\n\n${HELP}`);
    else console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  });
}
