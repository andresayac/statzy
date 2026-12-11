import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { canonicalLocale, isCurrency } from './shared/template.js';
import { configureLog, logSettingsFrom, log } from './log.js';
import { randomBytes } from 'node:crypto';
import { join, resolve } from 'node:path';
import { z } from 'zod';

const Env = z.object({
  HOST: z.string().default('127.0.0.1'),
  // An empty PORT= is unset, not port 0 (a random port, with links built for it).
  PORT: z.preprocess((v) => (v === '' ? undefined : v), z.coerce.number().int().min(1).max(65535).default(4000)),
  ALLOWED_HOSTS: z.string().optional(),
  DATABASE_URL: z.string().optional(),
  DATA_DIR: z.string().default('./data'),
  SECRET_KEY: z.string().optional(),
  SECRET_KEY_PREVIOUS: z.string().optional(),
  NODE_ENV: z.string().optional(),
  PUBLIC_URL: z.string().url().optional(),
  PLUGINS_DIR: z.string().default('./plugins'),
  SERVER_PLUGINS: z.string().optional(),
  PLUGIN_GALLERY: z.string().optional(),
  TIMEZONE: z.string().default('UTC'),
  LOCALE: z.string().default('en-US'),
  CURRENCY: z.string().default('USD'),
  SMTP_URL: z.string().optional(),
  MAIL_FROM: z.string().optional(),
  PDF_BROWSER: z.string().optional(),
  /** auto (the default): Chromium's sandbox where the machine gives one; required: no drawing without it. */
  PDF_BROWSER_SANDBOX: z.string().optional(),
  ADMIN_EMAIL: z.string().optional(),
  ADMIN_NAME: z.string().optional(),
  TRUST_PROXY: z.string().optional(),
  /** text (the default) or json: one JSON object per line, for a log collector. */
  LOG_FORMAT: z.enum(['text', 'json']).optional(),
  /** debug, info (the default), warn or error. */
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).optional(),
  METRICS_TOKEN: z.string().optional(),
  OUTBOUND_PRIVATE_NETWORKS: z.string().optional(),
  /** on (the default) or off: whether this process runs the background work (deliveries, extracts, housekeeping…). */
  BACKGROUND: z.string().optional(),
});

/** Every setting the server reads from its environment (the install test checks Docker Compose passes each one). */
export const ENV_NAMES = Object.keys(Env.shape) as (keyof z.infer<typeof Env>)[];

/** More reverse proxies than this in front of one server is a mistake in the setting. */
export const MAX_TRUST_PROXY = 10;

export interface Config {
  host: string;
  port: number;
  allowedHosts?: string[];
  databaseUrl?: string;
  dataDir: string;
  secretKey: Buffer;
  /** Keys SECRET_KEY replaces (SECRET_KEY_PREVIOUS): they still open what they sealed until it is sealed again. */
  previousSecretKeys: Buffer[];
  production: boolean;
  /** Address people use to open the platform, for links. Defaults to http://HOST:PORT. */
  publicUrl: string;
  pluginsDir: string;
  /** Plugins installed from a gallery: DATA_DIR/plugins, kept with the rest of the data. */
  installedPluginsDir: string;
  /** The gallery's index (an address or a file), or null when there is none (PLUGIN_GALLERY=off). */
  pluginGallery: string | null;
  /**
   * Plugins whose server code (connectors, formats) may run in the server: it
   * runs with the server's own rights, so it is a choice of whoever runs it.
   * Unset: the ones that ship with the platform (SHIPPED_SERVER_PLUGINS).
   */
  serverPlugins: string[];
  /** Time zone that defines "today" for date filters. */
  timeZone: string;
  /** Number and date formatting in dashboards. */
  locale: string;
  /** Currency of money figures for teams that set none (ISO 4217). */
  currency: string;
  /** Outgoing mail for invitations and password recovery. Without it, people get links to copy. */
  mail?: { smtpUrl: string; from: string };
  /**
   * The browser that prints dashboards as PDF for scheduled deliveries: a path
   * to Chrome or Chromium, or Playwright's own Chromium when unset. null: off.
   */
  pdfBrowser: { executablePath?: string; requireSandbox?: boolean } | null;
  /** Installation admin to create on start when there is none (Docker installs). */
  admin?: { email: string; name?: string };
  /**
   * Reverse proxies in front of the platform. 0: a visitor's address is the
   * connection's; otherwise the X-Forwarded-For entry that many places from the right.
   */
  trustProxy: number;
  /** Who may read /metrics: a scraper sending this token. Without it, /metrics does not answer. */
  metricsToken?: string;
  /**
   * Whether applications, identity providers and model APIs may be on this
   * machine or a private network (OUTBOUND_PRIVATE_NETWORKS, on unless off).
   * An installation hosting organizations it does not trust turns it off.
   */
  outboundPrivateNetworks: boolean;
  /**
   * Whether this process runs the background work: housekeeping, deliveries, investigations, budget
   * alerts, extracts, refreshes, activity-log senders and dataset checks (BACKGROUND, on unless off).
   * Off makes a web-only process; at least one process of the installation keeps it on.
   */
  background: boolean;
}

/** A metrics token shorter than this is too easy to guess. */
export const MIN_METRICS_TOKEN = 24;

/**
 * Loads `.env` if present. Variables already set in the environment win. The log was set up when its
 * module loaded, before this ran: it reads LOG_FORMAT and LOG_LEVEL again, so a `.env` can set them too.
 */
export function loadDotEnv(path = '.env'): void {
  try {
    process.loadEnvFile(path);
  } catch {
    // No .env file: use the environment as is.
  }
  configureLog(logSettingsFrom(process.env));
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = Env.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid configuration: ${z.prettifyError(parsed.error)}`);
  }
  const e = parsed.data;
  const production = e.NODE_ENV === 'production';
  const dataDir = resolve(e.DATA_DIR);
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: e.TIMEZONE });
  } catch {
    throw new Error(`Invalid configuration: TIMEZONE "${e.TIMEZONE}" is not a known time zone (e.g. Europe/Madrid).`);
  }
  if (!isCurrency(e.CURRENCY)) throw new Error(`Invalid configuration: CURRENCY "${e.CURRENCY}" is not an ISO 4217 currency code (e.g. EUR, USD).`);
  // A locale that does not parse (es_ES, with an underscore) would only fail later, when numbers are formatted.
  const locale = canonicalLocale(e.LOCALE.replace(/_/g, '-'));
  if (!locale) throw new Error(`Invalid configuration: LOCALE "${e.LOCALE}" is not a language tag (e.g. en-US, es-ES).`);
  // An empty TRUST_PROXY= is unset. Anything but a small whole number (true, a list of
  // addresses) is refused: guessing what it meant could trust a header anyone can write.
  const trustProxyText = e.TRUST_PROXY?.trim() ?? '';
  const trustProxy = trustProxyText === '' ? 0 : /^\d{1,2}$/.test(trustProxyText) ? Number(trustProxyText) : Number.NaN;
  if (!(trustProxy >= 0 && trustProxy <= MAX_TRUST_PROXY)) {
    throw new Error(
      `Invalid configuration: TRUST_PROXY "${e.TRUST_PROXY}" must be the number of reverse proxies in front of the platform, from 0 (none: people reach it directly) to ${MAX_TRUST_PROXY}, e.g. 1 behind one nginx.`,
    );
  }
  // An IPv6 address needs brackets inside a URL.
  const urlHost = e.HOST === '0.0.0.0' || e.HOST === '::' ? 'localhost' : e.HOST.includes(':') ? `[${e.HOST}]` : e.HOST;
  const config: Config = {
    host: e.HOST,
    port: e.PORT,
    dataDir,
    secretKey: readSecretKey(e.SECRET_KEY, dataDir, production),
    previousSecretKeys: (e.SECRET_KEY_PREVIOUS ?? '')
      .split(/[\s,]+/)
      .filter(Boolean)
      .map((k, i) => decodeKey(k, `SECRET_KEY_PREVIOUS (key ${i + 1})`)),
    production,
    publicUrl: (e.PUBLIC_URL ?? `http://${urlHost}:${e.PORT}`).replace(/\/$/, ''),
    pluginsDir: resolve(e.PLUGINS_DIR),
    installedPluginsDir: join(dataDir, 'plugins'),
    pluginGallery: galleryOf(e.PLUGIN_GALLERY),
    serverPlugins: serverPluginsOf(e.SERVER_PLUGINS),
    timeZone: e.TIMEZONE,
    locale,
    currency: e.CURRENCY,
    trustProxy,
    pdfBrowser: pdfBrowserOf(e.PDF_BROWSER, e.PDF_BROWSER_SANDBOX),
    outboundPrivateNetworks: onOff(e.OUTBOUND_PRIVATE_NETWORKS, 'OUTBOUND_PRIVATE_NETWORKS', true),
    background: onOff(e.BACKGROUND, 'BACKGROUND', true),
  };
  // Host names the server answers to: compared without port and case.
  const hostName = (h: string) => h.trim().toLowerCase().replace(/^\[(.*)\](:\d+)?$/, '$1').replace(/:\d+$/, '');
  const extra = (e.ALLOWED_HOSTS ?? '').split(',').map(hostName).filter(Boolean);
  if (extra.length || !['127.0.0.1', 'localhost', '::1'].includes(e.HOST)) {
    // Listening beyond this machine: only answer to the public address and the extra
    // names (DNS rebinding protection). localhost stays allowed for health checks from
    // inside the machine or container.
    config.allowedHosts = [...new Set([hostName(new URL(config.publicUrl).hostname), 'localhost', '127.0.0.1', ...extra])];
  }
  if (e.ADMIN_EMAIL?.trim()) {
    config.admin = { email: e.ADMIN_EMAIL.trim().toLowerCase(), ...(e.ADMIN_NAME?.trim() ? { name: e.ADMIN_NAME.trim() } : {}) };
  }
  if (e.DATABASE_URL) config.databaseUrl = e.DATABASE_URL;
  const metricsToken = e.METRICS_TOKEN?.trim();
  if (metricsToken) {
    if (metricsToken.length < MIN_METRICS_TOKEN) throw new Error(`METRICS_TOKEN must have at least ${MIN_METRICS_TOKEN} characters.`);
    config.metricsToken = metricsToken;
  }
  if (e.SMTP_URL) {
    let smtp: URL | undefined;
    try {
      smtp = new URL(e.SMTP_URL);
    } catch {
      // Below: the same message as for a wrong scheme.
    }
    if (!smtp || (smtp.protocol !== 'smtp:' && smtp.protocol !== 'smtps:')) {
      throw new Error(
        'Invalid configuration: SMTP_URL must be smtp:// or smtps:// with characters such as # @ / in the password percent-encoded, e.g. smtps://user:password@smtp.example.com:465',
      );
    }
    if (!e.MAIL_FROM) throw new Error('Invalid configuration: MAIL_FROM is required with SMTP_URL, e.g. Statzy <statzy@example.com>');
    config.mail = { smtpUrl: e.SMTP_URL, from: e.MAIL_FROM };
  }
  return config;
}

/** The project's own gallery: the index in the gallery folder of its repository. */
export const DEFAULT_GALLERY = 'https://raw.githubusercontent.com/andresayac/statzy/master/gallery/index.json';

/** PLUGIN_GALLERY: an https address or a file path of an index; "off" for none; unset for the project's. */
function galleryOf(value: string | undefined): string | null {
  const v = value?.trim();
  if (v === undefined || v === '') return DEFAULT_GALLERY;
  if (v.toLowerCase() === 'off' || v.toLowerCase() === 'none') return null;
  if (/^https:\/\//i.test(v) || /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\//i.test(v)) return v;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(v) && !/^file:\/\//i.test(v)) {
    throw new Error(`Invalid configuration: PLUGIN_GALLERY must be an https address, a file, or off; "${v}" is not.`);
  }
  return /^file:\/\//i.test(v) ? v : resolve(v);
}

/** Plugins that ship with the platform and have server code: allowed unless SERVER_PLUGINS says otherwise. */
export const SHIPPED_SERVER_PLUGINS = ['bigquery', 'excel', 'snowflake', 'sqlite', 'sqlserver'];

/**
 * SERVER_PLUGINS: names separated by commas; "none" for none; unset or empty
 * for the ones that ship with the platform (Docker Compose passes an empty
 * value for a setting that deploy/.env leaves out).
 */
export function serverPluginsOf(value: string | undefined): string[] {
  if (value === undefined || value.trim() === '') return [...SHIPPED_SERVER_PLUGINS];
  const names = value
    .split(',')
    .map((n) => n.trim().toLowerCase())
    .filter((n) => n && n !== 'none');
  const wrong = names.filter((n) => !/^[a-z][a-z0-9-]{1,40}$/.test(n));
  if (wrong.length) throw new Error(`Invalid configuration: SERVER_PLUGINS names plugins by their folder (lowercase, e.g. excel,sqlite); "${wrong.join('", "')}" is not one.`);
  return [...new Set(names)];
}

/** A setting that is on or off; unset or empty, the default. Anything else is refused rather than guessed. */
function onOff(value: string | undefined, name: string, fallback: boolean): boolean {
  const v = value?.trim().toLowerCase() ?? '';
  if (v === '') return fallback;
  if (['on', 'true', 'yes', '1'].includes(v)) return true;
  if (['off', 'false', 'no', '0'].includes(v)) return false;
  throw new Error(`Invalid configuration: ${name} must be on or off; "${value}" is neither.`);
}

/**
 * PDF_BROWSER: "off" turns PDF files off; a path names the browser; unset, Playwright's Chromium is used if installed.
 * PDF_BROWSER_SANDBOX: "required" draws nothing where Chromium cannot start in its sandbox; "auto" (unset) starts it
 * without one there, and says so in the log.
 */
function pdfBrowserOf(value: string | undefined, sandbox: string | undefined): Config['pdfBrowser'] {
  const v = value?.trim() ?? '';
  if (v.toLowerCase() === 'off') return null;
  const s = sandbox?.trim().toLowerCase() ?? '';
  if (s !== '' && s !== 'auto' && s !== 'required') {
    throw new Error(`Invalid configuration: PDF_BROWSER_SANDBOX must be auto or required; "${sandbox}" is neither.`);
  }
  return { ...(v ? { executablePath: v } : {}), ...(s === 'required' ? { requireSandbox: true } : {}) };
}

function readSecretKey(value: string | undefined, dataDir: string, production: boolean): Buffer {
  if (value) return decodeKey(value, 'SECRET_KEY');
  if (production) {
    throw new Error('SECRET_KEY is missing. In production the encryption key is never generated automatically.');
  }
  const file = join(dataDir, 'secret.key');
  if (existsSync(file)) return decodeKey(readFileSync(file, 'utf8').trim(), file);
  mkdirSync(dataDir, { recursive: true });
  const key = randomBytes(32);
  writeFileSync(file, key.toString('base64') + '\n', { mode: 0o600 });
  log.warn('config', 'Created a development encryption key. In production, set SECRET_KEY', { file });
  return key;
}

function decodeKey(value: string, source: string): Buffer {
  const key = Buffer.from(value, 'base64');
  if (key.length !== 32) {
    throw new Error(`${source} must be a 32-byte key in base64 (it has ${key.length} bytes).`);
  }
  return key;
}
