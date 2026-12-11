/*
 * Snowflake connector (platform contract 1). Runs in the server, so it is
 * loaded only when SERVER_PLUGINS allows it (it ships with the platform, and
 * is allowed unless SERVER_PLUGINS says otherwise).
 *
 * A connection reads one database of a Snowflake account, named in the
 * address: snowflake://myorg-myaccount/ANALYTICS?warehouse=REPORTING. The
 * team's "databases" are schemas of that database. It talks to Snowflake's SQL
 * API (v2) with fetch, as a user with a programmatic access token, or with a
 * key pair (the private key as the password, signing a short-lived JWT). The
 * platform has checked every query as Snowflake SQL before it gets here: one
 * SELECT or WITH, tables of the team's schemas, no stages, no other databases.
 *
 * Each query runs on the connection's warehouse with the connection's time
 * limit (Snowflake stops it there), and is cancelled when the platform gives
 * up. Give the user a role that only reads the team's schemas.
 */
import { createHash, createPrivateKey, createPublicKey, randomUUID } from 'node:crypto';
import { importPKCS8, SignJWT } from 'jose';

/** About how much a value weighs in the platform's answer: its JSON (a bigint as its digits). */
const weightOf = (value) => JSON.stringify(value, (_key, v) => (typeof v === 'bigint' ? String(v) : v)).length;

const OPTIONS = new Set(['warehouse', 'role', 'endpoint']);
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
/** Names Snowflake reads in capitals when written without quotes. */
const PLAIN = /^[A-Za-z_][A-Za-z0-9_$]*$/;

/** A name as Snowflake reads it in SQL: as written in quotes when it needs them. */
export const ident = (name) => (PLAIN.test(name) ? name : `"${name.replace(/"/g, '""')}"`);

/** The parts of an address: the account, the database, its warehouse and role, and where the API is. */
export function addressOf(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    throw new Error(`"${url}" is not an address: write snowflake://myorg-myaccount/DATABASE?warehouse=WH`);
  }
  if (u.username || u.password) throw new Error('write the user and its token or key in their own fields, not in the address');
  const account = u.hostname;
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{1,99}$/.test(account)) throw new Error('name the account after snowflake://, as its identifier (myorg-myaccount, or xy12345.eu-west-1)');
  const database = decodeURIComponent(u.pathname.replace(/^\/+|\/+$/g, ''));
  if (!database || database.includes('/')) throw new Error(`name one database after the account: snowflake://${account}/ANALYTICS`);
  const options = new Map();
  for (const [key, value] of u.searchParams) {
    if (!OPTIONS.has(key.toLowerCase())) throw new Error(`the address has an option this connector does not know: ${key}. It knows warehouse, role and endpoint.`);
    options.set(key.toLowerCase(), value);
  }
  for (const k of ['warehouse', 'role']) {
    if (options.has(k) && !/^[A-Za-z0-9_$."-]{1,255}$/.test(options.get(k))) throw new Error(`${k} in the address is a name`);
  }
  let endpoint = `https://${account}.snowflakecomputing.com`;
  if (options.has('endpoint')) {
    const e = new URL(options.get('endpoint'));
    const local = e.protocol === 'http:' && LOOPBACK.has(e.hostname);
    if ((e.protocol !== 'https:' && !local) || e.username || e.password || e.search || e.hash) throw new Error('endpoint is an https address (or http on this machine, for tests)');
    endpoint = e.origin;
  }
  return { account, database, warehouse: options.get('warehouse') ?? '', role: options.get('role') ?? '', endpoint };
}

/** How the user signs in: a key pair (its private key, PEM) or a programmatic access token. */
export function credentialOf(account, user, secret) {
  const text = String(secret ?? '').trim();
  if (!text) throw new Error("the password is the user's programmatic access token, or its private key (PEM) for key-pair authentication");
  if (!/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)) return { kind: 'token', token: text };
  if (/ENCRYPTED PRIVATE KEY/.test(text)) throw new Error('the private key is encrypted: give it without a passphrase (openssl pkcs8 -nocrypt)');
  let pkcs8;
  try {
    pkcs8 = createPrivateKey(text).export({ type: 'pkcs8', format: 'pem' }).toString();
  } catch {
    throw new Error('the private key could not be read: paste it whole, from -----BEGIN PRIVATE KEY-----');
  }
  const der = createPublicKey(pkcs8).export({ type: 'spki', format: 'der' });
  const fingerprint = `SHA256:${createHash('sha256').update(der).digest('base64')}`;
  // The account as the JWT names it: its identifier without the region, in capitals.
  const qualified = `${account.split('.')[0].toUpperCase()}.${String(user).trim().toUpperCase()}`;
  return { kind: 'keypair', pkcs8, issuer: `${qualified}.${fingerprint}`, subject: qualified };
}

// ---------------------------------------------------------------- values

/** Type names the dashboards read (numbers, dates and times), for a column of the result. */
export function columnType(col) {
  switch (String(col.type).toLowerCase()) {
    case 'fixed':
      return Number(col.scale ?? 0) > 0 ? 'NUMERIC' : 'BIGINT';
    case 'real':
      return 'DOUBLE';
    case 'boolean':
      return 'BOOLEAN';
    case 'date':
      return 'DATE';
    case 'time':
      return 'TIME';
    case 'timestamp_ntz':
    case 'timestamp_ltz':
    case 'timestamp_tz':
      return 'TIMESTAMP';
    case 'variant':
    case 'object':
    case 'array':
      return 'JSON';
    case 'binary':
      return 'BLOB';
    default:
      return 'VARCHAR';
  }
}

const pad = (n, w = 2) => String(n).padStart(w, '0');

/** Seconds since 1970 as Snowflake writes them ("1616173619.123000000") as a date and time, read in UTC. */
function epochText(seconds, offsetMinutes = 0) {
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(seconds);
  if (!m) return seconds;
  let whole = Number(m[2]);
  let fraction = (m[3] ?? '').replace(/0+$/, '');
  // Before 1970 the seconds count back: -1.5 is the second 2 before, with half of it gone by.
  if (m[1] === '-') {
    whole = -whole;
    if (fraction) {
      whole -= 1;
      fraction = (10n ** BigInt(fraction.length) - BigInt(fraction)).toString().padStart(fraction.length, '0').replace(/0+$/, '');
    }
  }
  whole += offsetMinutes * 60;
  const d = new Date(whole * 1000);
  if (Number.isNaN(d.getTime())) return seconds;
  const day = `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  return `${day} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}${fraction ? `.${fraction}` : ''}`;
}

const exactInteger = (v) => (Number.isSafeInteger(Number(v)) ? Number(v) : v);
const exactDecimal = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return v;
  const scale = v.split('.')[1]?.length ?? 0;
  return n.toFixed(scale) === v.replace(/^\+/, '') ? n : v;
};

/**
 * One value as the platform keeps it. The SQL API sends every value as text:
 * numbers as written, dates as days since 1970, times and timestamps as
 * seconds (a TIMESTAMP_TZ with its offset in minutes, plus 1440).
 */
export function valueOf(v, col) {
  if (v === null || v === undefined) return null;
  switch (String(col.type).toLowerCase()) {
    case 'fixed':
      return Number(col.scale ?? 0) > 0 ? exactDecimal(v) : exactInteger(v);
    case 'real':
      return Number(v);
    case 'boolean':
      return v === 'true' || v === '1' || v === true;
    case 'date':
      return /^-?\d+$/.test(v) ? epochText(String(Number(v) * 86_400)).slice(0, 10) : v;
    case 'time': {
      const text = epochText(v);
      return text === v ? v : text.slice(11);
    }
    case 'timestamp_ntz':
    case 'timestamp_ltz':
      return epochText(v);
    case 'timestamp_tz': {
      const [seconds, offset] = String(v).split(' ');
      const minutes = Number(offset) - 1440;
      if (!Number.isFinite(minutes)) return epochText(seconds);
      const sign = minutes < 0 ? '-' : '+';
      return `${epochText(seconds, minutes)}${sign}${pad(Math.floor(Math.abs(minutes) / 60))}:${pad(Math.abs(minutes) % 60)}`;
    }
    case 'binary':
      return Buffer.from(String(v), 'hex');
    default:
      return v;
  }
}

/** A value as a binding of the SQL API, with the type of the {name:Type} it fills; dates go as text, which Snowflake reads as dates. */
export function bindingOf(type, value) {
  const t = String(type ?? '').toLowerCase().replace(/\s*\(.*$/, '');
  const kind = /^(u?int(8|16|32|64|128|256)?|integer|bigint|smallint|tinyint|decimal(32|64|128|256)?|numeric)$/.test(t)
    ? 'FIXED'
    : /^(float(32|64)?|double|real)$/.test(t)
      ? 'REAL'
      : /^(bool|boolean)$/.test(t)
        ? 'BOOLEAN'
        : !t && typeof value === 'number'
          ? Number.isInteger(value)
            ? 'FIXED'
            : 'REAL'
          : !t && typeof value === 'boolean'
            ? 'BOOLEAN'
            : 'TEXT';
  return { type: kind, value: value === null || value === undefined ? null : String(value) };
}

// ---------------------------------------------------------------- errors

/** What to do about Snowflake's commonest errors, by code. */
const HINTS = {
  '002003': 'Use list_tables to see the tables this team can read, and write them as schema.table.',
  '000904': 'Use describe_table to check the column names.',
  '001003': 'Check the SQL syntax (Snowflake: DATEADD(day, -7, CURRENT_DATE()), col:field::string, LATERAL FLATTEN).',
  '000606': 'The connection names no warehouse, or one the user cannot use: add ?warehouse= to the address.',
  '000630': 'The query took longer than the connection allows: filter by date, aggregate more or read fewer columns.',
  '100051': 'A division by zero: wrap the divisor in NULLIF(x, 0), or use DIV0(a, b).',
  '100038': 'A value does not match the type it is compared with: cast it, or check the parameter\'s type.',
};

function failure(status, body) {
  // Snowflake says what is wrong on the lines after "SQL compilation error:".
  const message = String(body?.message ?? `Snowflake answered ${status}`).replace(/\s*\n\s*/g, ' ').slice(0, 400);
  if (status === 401) return new Error(`Snowflake refused the credential (${message}): check the user, and its token or the public key set on it.`);
  if (status === 403) return new Error(`Snowflake refused this user (${message}): check its role, and that network policies let the platform in.`);
  const hint = HINTS[String(body?.code ?? '')];
  return new Error(hint ? `${message.replace(/[.\s]+$/, '')}. ${hint}` : message);
}

// ---------------------------------------------------------------- the connection

function connect(settings, secret) {
  const where = addressOf(settings.url);
  const credential = credentialOf(where.account, settings.username, secret);
  let jwt = null;

  /** The Authorization header: the token as it is, or a JWT signed with the key, renewed before its hour ends. */
  async function authorization() {
    if (credential.kind === 'token') return { authorization: `Bearer ${credential.token}`, 'x-snowflake-authorization-token-type': 'PROGRAMMATIC_ACCESS_TOKEN' };
    if (!jwt || jwt.until - Date.now() < 5 * 60_000) {
      const now = Math.floor(Date.now() / 1000);
      const key = await importPKCS8(credential.pkcs8, 'RS256');
      const value = await new SignJWT({}).setProtectedHeader({ alg: 'RS256' }).setIssuer(credential.issuer).setSubject(credential.subject).setIssuedAt(now).setExpirationTime(now + 3600).sign(key);
      jwt = { value, until: (now + 3600) * 1000 };
    }
    return { authorization: `Bearer ${jwt.value}`, 'x-snowflake-authorization-token-type': 'KEYPAIR_JWT' };
  }

  async function api(method, path, { body, query = {}, signal } = {}) {
    const url = new URL(`${where.endpoint}/api/v2/statements${path}`);
    for (const [k, v] of Object.entries(query)) if (v !== undefined) url.searchParams.set(k, String(v));
    let res;
    try {
      res = await fetch(url, {
        method,
        headers: { ...(await authorization()), accept: 'application/json', 'user-agent': 'statzy', ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
        ...(signal ? { signal } : {}),
      });
    } catch (err) {
      if (signal?.aborted) throw new Error('the query was cancelled', { cause: err });
      throw new Error(`cannot reach Snowflake at ${where.endpoint} (${err instanceof Error ? err.message : String(err)}). Check the account identifier and the network.`, { cause: err });
    }
    const json = await res.json().catch(() => ({}));
    if (res.status !== 200 && res.status !== 202) throw failure(res.status, json);
    return { status: res.status, json };
  }

  const cancel = (handle) => {
    if (handle) void api('POST', `/${encodeURIComponent(handle)}/cancel`).catch(() => undefined);
  };

  /**
   * Runs one statement: Snowflake stops it at the time limit, and it is
   * cancelled when the platform gives up. Partitions of the result are read
   * until there are maxRows rows.
   */
  async function run(statement, bindings, { maxRows, maxBytes, timeoutMs, signal }) {
    const deadline = Date.now() + timeoutMs;
    let handle = null;
    signal?.addEventListener('abort', () => cancel(handle), { once: true });
    let { status, json } = await api('POST', '', {
      query: { requestId: randomUUID() },
      body: {
        statement,
        timeout: Math.max(1, Math.ceil(timeoutMs / 1000)),
        database: where.database,
        ...(where.warehouse ? { warehouse: where.warehouse } : {}),
        ...(where.role ? { role: where.role } : {}),
        ...(Object.keys(bindings).length ? { bindings } : {}),
        parameters: { QUERY_TAG: 'statzy', MULTI_STATEMENT_COUNT: '1' },
      },
      signal,
    });
    handle = json.statementHandle ?? null;
    while (status === 202) {
      if (signal?.aborted) throw new Error('the query was cancelled');
      if (Date.now() > deadline) {
        cancel(handle);
        throw new Error(`the query took longer than ${Math.round(timeoutMs / 1000)} s: filter by date, aggregate more or read fewer columns`);
      }
      await new Promise((r) => setTimeout(r, 250));
      ({ status, json } = await api('GET', `/${encodeURIComponent(handle)}`, { signal }));
    }
    const meta = json.resultSetMetaData ?? {};
    const types = meta.rowType ?? [];
    const decode = (rows) => (rows ?? []).map((r) => types.map((c, i) => valueOf(r[i], c)));
    const rows = decode(json.data);
    const partitions = meta.partitionInfo?.length ?? 1;
    // What the platform keeps of the answer, about: no partition is read past it.
    let bytes = maxBytes ? weightOf(rows) : 0;
    for (let p = 1; p < partitions && rows.length < maxRows && !(maxBytes && bytes > maxBytes); p++) {
      if (signal?.aborted) throw new Error('the query was cancelled');
      const page = await api('GET', `/${encodeURIComponent(handle)}`, { query: { partition: p }, signal });
      const more = decode(page.json.data);
      if (maxBytes) bytes += weightOf(more);
      rows.push(...more);
    }
    return { columns: types.map((c) => ({ name: c.name, type: columnType(c) })), rows: rows.slice(0, maxRows) };
  }

  const db = ident(where.database);
  const meta = (statement, values = []) =>
    run(statement, Object.fromEntries(values.map((v, i) => [String(i + 1), { type: 'TEXT', value: v }])), { maxRows: 100_000, timeoutMs: settings.timeoutMs });

  return {
    /** The database's schemas the user's role can see. */
    async databases() {
      const r = await meta(`SELECT schema_name FROM ${db}.information_schema.schemata WHERE schema_name <> 'INFORMATION_SCHEMA' ORDER BY schema_name`);
      return r.rows.map((x) => x[0]);
    },

    async tables(databases) {
      if (!databases.length) return [];
      const r = await meta(
        `SELECT table_schema, table_name, table_type, row_count, comment FROM ${db}.information_schema.tables WHERE table_schema IN (${databases.map(() => '?').join(', ')}) ORDER BY table_schema, table_name`,
        databases,
      );
      return r.rows.map(([database, name, type, rows, comment]) => ({
        database,
        name,
        engine: String(type).toLowerCase().replace('base table', 'table'),
        rows: typeof rows === 'number' ? rows : null,
        ...(comment ? { comment } : {}),
      }));
    },

    async columns(database, table) {
      const r = await meta(
        `SELECT column_name, data_type, numeric_precision, numeric_scale, character_maximum_length, comment FROM ${db}.information_schema.columns WHERE table_schema = ? AND table_name = ? ORDER BY ordinal_position`,
        [database, table],
      );
      if (!r.rows.length) throw new Error(`there is no table ${database}.${table} this user can read. Use list_tables to see them.`);
      return r.rows.map(([name, type, precision, scale, length, comment]) => ({
        name,
        type: type === 'NUMBER' && precision !== null ? `NUMBER(${precision},${scale ?? 0})` : type === 'TEXT' && length ? `VARCHAR(${length})` : type,
        ...(comment ? { comment } : {}),
      }));
    },

    /** The query with its values bound as ? in order, never in the text. */
    query(sql, values, options) {
      const types = Array.isArray(options.types) ? options.types : [];
      const list = Array.isArray(values) ? values : [];
      return run(sql, Object.fromEntries(list.map((v, i) => [String(i + 1), bindingOf(types[i], v)])), options);
    },

    close() {
      jwt = null;
    },
  };
}

export const connectors = { snowflake: { connect } };
