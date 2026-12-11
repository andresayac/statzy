import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { ENV_NAMES, loadConfig, SHIPPED_SERVER_PLUGINS } from '../src/config.js';
import { ensureInstallationAdmin } from '../src/bootstrap.js';
import { readPasswordReset } from '../src/access.js';
import { invitationMail, resetMail, type MailMessage } from '../src/mail.js';
import { buildWorld, type World } from './helpers.js';

/** What a Docker installation relies on: configuration from the environment and the first admin. */

const KEY = randomBytes(32).toString('base64');

describe('configuration', () => {
  it('only answers to the public address when listening beyond this machine', () => {
    const c = loadConfig({ HOST: '0.0.0.0', PUBLIC_URL: 'https://dashboards.example.com', SECRET_KEY: KEY, NODE_ENV: 'production' });
    expect(c.allowedHosts).toEqual(['dashboards.example.com', 'localhost', '127.0.0.1']);
    expect(c.publicUrl).toBe('https://dashboards.example.com');
  });

  it('starts the browser that draws dashboards in its sandbox, or only there when required', () => {
    expect(loadConfig({ SECRET_KEY: KEY }).pdfBrowser).toEqual({});
    expect(loadConfig({ SECRET_KEY: KEY, PDF_BROWSER: '/usr/bin/chromium', PDF_BROWSER_SANDBOX: 'Required' }).pdfBrowser).toEqual({ executablePath: '/usr/bin/chromium', requireSandbox: true });
    expect(loadConfig({ SECRET_KEY: KEY, PDF_BROWSER_SANDBOX: 'auto' }).pdfBrowser).toEqual({});
    // Empty is unset, as Docker Compose passes what is not set.
    expect(loadConfig({ SECRET_KEY: KEY, PDF_BROWSER_SANDBOX: '' }).pdfBrowser).toEqual({});
    expect(loadConfig({ SECRET_KEY: KEY, PDF_BROWSER: 'off', PDF_BROWSER_SANDBOX: 'required' }).pdfBrowser).toBeNull();
    expect(() => loadConfig({ SECRET_KEY: KEY, PDF_BROWSER_SANDBOX: 'off' })).toThrow(/PDF_BROWSER_SANDBOX must be auto or required/);
  });

  it('adds extra host names to the defaults, and needs no list on localhost', () => {
    // ALLOWED_HOSTS adds names: the public address and localhost (the container's health check) keep answering.
    expect(
      loadConfig({ HOST: '0.0.0.0', PUBLIC_URL: 'https://dash.example.com', ALLOWED_HOSTS: 'A.example.com, b.example.com:8443', SECRET_KEY: KEY }).allowedHosts,
    ).toEqual(['dash.example.com', 'localhost', '127.0.0.1', 'a.example.com', 'b.example.com']);
    expect(loadConfig({ HOST: '127.0.0.1', SECRET_KEY: KEY }).allowedHosts).toBeUndefined();
    expect(loadConfig({ HOST: '0.0.0.0', SECRET_KEY: KEY }).allowedHosts).toEqual(['localhost', '127.0.0.1']);
  });

  it('treats empty variables from Docker Compose as unset', () => {
    const c = loadConfig({ HOST: '0.0.0.0', SECRET_KEY: KEY, ALLOWED_HOSTS: '', SMTP_URL: '', MAIL_FROM: '', ADMIN_EMAIL: '', ADMIN_NAME: '' });
    expect(c.mail).toBeUndefined();
    expect(c.admin).toBeUndefined();
  });

  it('refuses production without an encryption key', () => {
    expect(() => loadConfig({ NODE_ENV: 'production' })).toThrow(/SECRET_KEY is missing/);
  });

  it('reads an empty SERVER_PLUGINS from Docker Compose as unset, and only "none" as none', () => {
    expect(loadConfig({ SECRET_KEY: KEY, SERVER_PLUGINS: '' }).serverPlugins).toEqual([...SHIPPED_SERVER_PLUGINS]);
    expect(loadConfig({ SECRET_KEY: KEY, SERVER_PLUGINS: 'none' }).serverPlugins).toEqual([]);
  });
});

describe('the Docker Compose install', () => {
  const compose = readFileSync(new URL('../deploy/compose.yaml', import.meta.url), 'utf8');
  const example = readFileSync(new URL('../deploy/.env.example', import.meta.url), 'utf8');
  /** Set by the image or by compose.yaml itself, not by whoever installs. */
  const FIXED = ['HOST', 'PORT', 'DATA_DIR', 'PLUGINS_DIR', 'NODE_ENV', 'DATABASE_URL'];
  /** Read by a plugin that ships with the platform, not by the server's own configuration. */
  const PLUGIN_SETTINGS = ['SQLITE_DIR'];

  it('passes every setting of the server to the app, and deploy/.env.example names each one', () => {
    const names = [...ENV_NAMES, ...PLUGIN_SETTINGS].filter((n) => !FIXED.includes(n));
    expect(names.length).toBeGreaterThan(15);
    const notPassed = names.filter((n) => !new RegExp(`^\\s+${n}: \\$\\{${n}[:?-]`, 'm').test(compose));
    const notNamed = names.filter((n) => !new RegExp(`^(# )?${n}=`, 'm').test(example));
    expect(notPassed).toEqual([]);
    expect(notNamed).toEqual([]);
  });

  it('gives the server time to drain before Docker stops it', () => {
    expect(compose).toMatch(/stop_grace_period: (2[1-9]|[3-9]\d)s/);
    expect(compose).toMatch(/init: true/);
  });
});

describe('first installation admin', () => {
  let world: World;
  beforeAll(async () => {
    world = await buildWorld();
  });
  afterAll(async () => {
    await world?.db.close();
  });

  it('only gives advice when nobody is named', async () => {
    const lines = await ensureInstallationAdmin(world.db, { publicUrl: 'http://x' });
    expect(lines.join('\n')).toMatch(/No installation admin yet/);
  });

  it('creates the admin and prints a link to choose the password, again on every start until it is used', async () => {
    const first = await ensureInstallationAdmin(world.db, { admin: { email: 'root@demo.com', name: 'Root' }, publicUrl: 'https://d.example.com' });
    expect(first[0]).toBe('Created root@demo.com as installation admin.');
    const token1 = /\/reset\/([\w-]+)$/.exec(first.find((l) => l.includes('/reset/'))!)![1]!;
    expect(await readPasswordReset(world.db, token1)).toEqual({ email: 'root@demo.com' });

    const second = await ensureInstallationAdmin(world.db, { admin: { email: 'root@demo.com' }, publicUrl: 'https://d.example.com' });
    const token2 = /\/reset\/([\w-]+)$/.exec(second.find((l) => l.includes('/reset/'))!)![1]!;
    expect(token2).not.toBe(token1);
    expect(await readPasswordReset(world.db, token1)).toBeNull();
    const admin = await world.db.query<{ is_admin: boolean; name: string }>('SELECT is_admin, name FROM users WHERE email = $1', ['root@demo.com']);
    expect(admin[0]).toEqual({ is_admin: true, name: 'Root' });
  });

  it('mails the link instead of printing it when the installation sends email', async () => {
    const sent: MailMessage[] = [];
    const lines = await ensureInstallationAdmin(world.db, {
      admin: { email: 'root@demo.com' },
      publicUrl: 'https://d.example.com',
      mailer: { send: async (m) => void sent.push(m) },
    });
    // The log, which others may read, never shows it.
    expect(lines.join('\n')).not.toMatch(/\/reset\//);
    expect(lines.join('\n')).toMatch(/is being sent by email\. If it does not arrive: user reset-link --email root@demo\.com/);
    await new Promise((r) => setTimeout(r, 0));
    expect(sent).toHaveLength(1);
    const token = /\/reset\/([\w-]+)/.exec(sent[0]!.text)![1]!;
    expect(await readPasswordReset(world.db, token)).toEqual({ email: 'root@demo.com' });
  });

  it('promotes an existing person only while the installation has no admin, then stays quiet', async () => {
    // root@demo.com is an admin already: a revoked or replaced ADMIN_EMAIL is not promoted again.
    const refused = await ensureInstallationAdmin(world.db, { admin: { email: 'ana@demo.com' }, publicUrl: 'http://x' });
    expect(refused[0]).toMatch(/not an installation admin and the installation already has some/);
    expect((await world.db.query<{ is_admin: boolean }>('SELECT is_admin FROM users WHERE email = $1', ['ana@demo.com']))[0]?.is_admin).toBe(false);

    await world.db.query('UPDATE users SET is_admin = false');
    const lines = await ensureInstallationAdmin(world.db, { admin: { email: 'ana@demo.com' }, publicUrl: 'http://x' });
    expect(lines).toEqual(['ana@demo.com is now an installation admin.']);
    expect(await ensureInstallationAdmin(world.db, { admin: { email: 'ana@demo.com' }, publicUrl: 'http://x' })).toEqual([]);
  });
});

describe('emails in the installation language', () => {
  const expiresAt = new Date('2026-12-10T17:43:00Z');
  it('writes invitations and password links in Spanish for a Spanish installation', () => {
    const es = { locale: 'es-ES', timeZone: 'Europe/Madrid' };
    const team = invitationMail({ to: 'a@b.com', url: 'https://x/invite/t', invitedBy: 'Ana', kind: 'team', team: 'España', organization: 'Acme', role: 'viewer', expiresAt }, es);
    expect(team.subject).toBe('Ana te ha invitado a España (Acme)');
    expect(team.text).toContain('al equipo España de Acme como lector.');
    expect(team.text).toContain('hasta el 10 de diciembre de 2026 a las 18:43.');
    const org = invitationMail({ to: 'a@b.com', url: 'https://x/invite/t', invitedBy: 'Ana', kind: 'organization', organization: 'Acme', expiresAt }, es);
    expect(org.subject).toBe('Ana te ha invitado a administrar Acme');
    expect(resetMail({ to: 'a@b.com', url: 'https://x/reset/t', expiresAt }, es).subject).toBe('Elige una contraseña nueva');
  });

  it('keeps English elsewhere', () => {
    const en = { locale: 'en-US', timeZone: 'UTC' };
    const mail = invitationMail({ to: 'a@b.com', url: 'u', invitedBy: 'Ana', kind: 'team', team: 'Sales', organization: 'Acme', role: 'lead', expiresAt }, en);
    expect(mail.subject).toBe('Ana invited you to Sales (Acme)');
    expect(mail.text).toContain('as lead.');
    expect(resetMail({ to: 'a@b.com', url: 'u', expiresAt }, en).subject).toBe('Set a new password');
  });
});
