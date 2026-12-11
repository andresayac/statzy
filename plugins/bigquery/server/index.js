/*
 * BigQuery connector (platform contract 1). Runs in the server, so it is
 * loaded only when SERVER_PLUGINS allows it (it ships with the platform, and
 * is allowed unless SERVER_PLUGINS says otherwise).
 *
 * A connection reads one Google Cloud project, named in the address:
 * bigquery://my-project. The team's "databases" are datasets of that project.
 * It signs in with a service account: its email as the user, its JSON key as
 * the password, exchanged for a read-only token (bigquery.readonly). The
 * platform has checked every query as GoogleSQL before it gets here: one
 * SELECT or WITH, tables of the team's datasets, nothing of other projects.
 *
 * BigQuery bills the bytes a query reads, so every query carries the most it
 * may bill (10 GB unless the address says otherwise): past it, BigQuery
 * refuses the query before it runs. The first rows of a table are read with
 * tabledata.list, which bills nothing.
 *
 * It talks to BigQuery's REST API with fetch; ?endpoint= points it at another
 * address (the emulator, on this machine, which needs no token).
 */
import { randomUUID } from 'node:crypto';
import { importPKCS8, SignJWT } from 'jose';

/** About how much a value weighs in the platform's answer: its JSON (a bigint as its digits). */
const weightOf = (value) => JSON.stringify(value, (_key, v) => (typeof v === 'bigint' ? String(v) : v)).length;

const API = 'https://bigquery.googleapis.com';
const SCOPE = 'https://www.googleapis.com/auth/bigquery.readonly';
const TOKEN_URI = 'https://oauth2.googleapis.com/token';
const DEFAULT_MAX_BYTES = 10 * 1024 ** 3;
/** The longest BigQuery holds one request waiting for a query; it is asked again until the time limit. */
const WAIT_MS = 10_000;
const PAGE_ROWS = 10_000;
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
/** The emulator answers on this machine without a key: only where the installation turns it on (for its tests). */
const emulatorOn = () => process.env.BIGQUERY_EMULATOR === 'on';
const OPTIONS = new Set(['location', 'maxbytesbilled', 'endpoint']);

const UNITS = { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3, tb: 1024 ** 4 };

/** A size as people write it (10GB, 500 MB, 2TB, or bytes). */
export function bytesOf(text) {
  const m = /^\s*(\d+(?:\.\d+)?)\s*(b|kb|mb|gb|tb)?\s*$/i.exec(String(text));
  if (!m) throw new Error(`"${text}" is not a size: write maxBytesBilled as 10GB, 500MB or 2TB`);
  const bytes = Math.floor(Number(m[1]) * UNITS[(m[2] ?? 'b').toLowerCase()]);
  if (bytes < 10 * 1024 ** 2) throw new Error('maxBytesBilled is at least 10MB: BigQuery bills that much for any query');
  return bytes;
}

const sizeText = (bytes) => (bytes >= 1024 ** 4 ? `${+(bytes / 1024 ** 4).toFixed(1)} TB` : bytes >= 1024 ** 3 ? `${+(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`);

/** The parts of an address: the project, its location, the most a query may bill, and where the API is. */
export function addressOf(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    throw new Error(`"${url}" is not an address: write bigquery://my-project`);
  }
  if (u.username || u.password) throw new Error('write the service account in the user and password fields, not in the address');
  const project = u.hostname;
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project) || u.pathname.replace(/\/+$/, '')) {
    throw new Error('name the Google Cloud project after bigquery://, as its id (my-project-123), and nothing after it');
  }
  const options = new Map();
  for (const [key, value] of u.searchParams) {
    if (!OPTIONS.has(key.toLowerCase())) throw new Error(`the address has an option this connector does not know: ${key}. It knows location, maxBytesBilled and endpoint.`);
    options.set(key.toLowerCase(), value);
  }
  const location = options.get('location') ?? '';
  if (location && !/^[A-Za-z0-9-]{2,30}$/.test(location)) throw new Error('location is a BigQuery location, such as EU, US or europe-west1');
  let endpoint = API;
  let emulator = false;
  if (options.has('endpoint')) {
    const e = new URL(options.get('endpoint'));
    emulator = e.protocol === 'http:' && LOOPBACK.has(e.hostname);
    if ((e.protocol !== 'https:' && !emulator) || e.username || e.password || e.search || e.hash) {
      throw new Error('endpoint is an https address (or http on this machine, for the emulator)');
    }
    if (emulator && !emulatorOn()) throw new Error('endpoint http on this machine is the emulator, which this server does not allow (its runner sets BIGQUERY_EMULATOR=on)');
    endpoint = e.origin + e.pathname.replace(/\/+$/, '');
  }
  return { project, location, maxBytes: options.has('maxbytesbilled') ? bytesOf(options.get('maxbytesbilled')) : DEFAULT_MAX_BYTES, endpoint, emulator };
}

/** A service account's key, as Google gives it (JSON), checked: its email is the connection's user. */
export function keyOf(username, password) {
  let key;
  try {
    key = JSON.parse(password);
  } catch {
    throw new Error("the password is the service account's JSON key: paste the whole file Google gave");
  }
  if (key?.type !== 'service_account' || typeof key.private_key !== 'string' || typeof key.client_email !== 'string') {
    throw new Error("the password is not a service account's key: it needs type service_account, client_email and private_key");
  }
  if (key.client_email.toLowerCase() !== String(username).trim().toLowerCase()) {
    throw new Error(`the user is the service account's email: this key is ${key.client_email}`);
  }
  const tokenUri = key.token_uri ?? TOKEN_URI;
  // The signed request for a token goes only to Google.
  if (!/^https:\/\/[a-z0-9.-]+\.googleapis\.com\//.test(tokenUri)) throw new Error("the key's token_uri is not Google's");
  return { email: key.client_email, privateKey: key.private_key, tokenUri };
}

// ---------------------------------------------------------------- values

/** Type names the dashboards read (numbers, dates and times), for a column of the schema. */
export function columnType(field) {
  if (field.mode === 'REPEATED' || field.type === 'RECORD' || field.type === 'STRUCT' || field.type === 'JSON') return 'JSON';
  switch (field.type) {
    case 'INTEGER':
    case 'INT64':
      return 'BIGINT';
    case 'FLOAT':
    case 'FLOAT64':
      return 'DOUBLE';
    case 'NUMERIC':
    case 'BIGNUMERIC':
    case 'BIGDECIMAL':
    case 'DECIMAL':
      return 'NUMERIC';
    case 'BOOLEAN':
    case 'BOOL':
      return 'BOOLEAN';
    case 'DATE':
      return 'DATE';
    case 'DATETIME':
    case 'TIMESTAMP':
      return 'TIMESTAMP';
    case 'TIME':
      return 'TIME';
    case 'BYTES':
      return 'BLOB';
    default:
      return 'VARCHAR';
  }
}

/** A column's type as BigQuery writes it: INT64, ARRAY<STRING>, STRUCT<a INT64, b STRING>. */
export function typeName(field) {
  const base = field.type === 'RECORD' || field.type === 'STRUCT' ? `STRUCT<${(field.fields ?? []).map((f) => `${f.name} ${typeName(f)}`).join(', ')}>` : field.type;
  return field.mode === 'REPEATED' ? `ARRAY<${base}>` : base;
}

const pad = (n, w = 2) => String(n).padStart(w, '0');

/** A TIMESTAMP as BigQuery sends it (microseconds since 1970, or seconds as a float) as the text of its moment in UTC. */
function timestampText(v) {
  let micros;
  if (/^-?\d+$/.test(v)) micros = BigInt(v);
  else if (Number.isFinite(Number(v))) micros = BigInt(Math.round(Number(v) * 1e6));
  else return v;
  // Rounded down, before 1970 too: 1.5 ms before is the millisecond 2 before, plus 500 µs.
  const ms = micros >= 0n ? micros / 1000n : -((-micros + 999n) / 1000n);
  const extra = Number(micros - ms * 1000n);
  const d = new Date(Number(ms));
  if (Number.isNaN(d.getTime())) return v;
  const fraction = d.getUTCMilliseconds() * 1000 + extra;
  const day = `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  const time = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
  return `${day} ${time}${fraction ? `.${String(fraction).padStart(6, '0').replace(/0+$/, '')}` : ''}`;
}

const exactInteger = (v) => (Number.isSafeInteger(Number(v)) ? Number(v) : v);
const exactDecimal = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return v;
  const scale = v.split('.')[1]?.length ?? 0;
  return n.toFixed(scale) === v.replace(/^\+/, '') || (n === 0 && /^-?0(\.0*)?$/.test(v)) ? n : v;
};

/** One value of a field, as the platform keeps it: numbers exact or as text, times as text, structs and arrays as objects. */
export function valueOf(v, field) {
  if (v === null || v === undefined) return null;
  if (field.mode === 'REPEATED') return Array.isArray(v) ? v.map((x) => valueOf(x?.v ?? x, { ...field, mode: 'NULLABLE' })) : v;
  switch (field.type) {
    case 'INTEGER':
    case 'INT64':
      return exactInteger(v);
    case 'FLOAT':
    case 'FLOAT64':
      return Number(v);
    case 'NUMERIC':
    case 'BIGNUMERIC':
    case 'BIGDECIMAL':
    case 'DECIMAL':
      return exactDecimal(String(v));
    case 'BOOLEAN':
    case 'BOOL':
      return v === true || v === 'true';
    case 'TIMESTAMP':
      return timestampText(String(v));
    case 'DATETIME':
      return String(v).replace('T', ' ');
    case 'BYTES':
      return Buffer.from(String(v), 'base64');
    case 'RECORD':
    case 'STRUCT':
      return Object.fromEntries((field.fields ?? []).map((f, i) => [f.name, valueOf(v.f?.[i]?.v, f)]));
    default:
      return v;
  }
}

const rowsOf = (rows, fields) => (rows ?? []).map((r) => fields.map((f, i) => valueOf(r.f?.[i]?.v, f)));

/** A value as a query parameter, with the BigQuery type of the {name:Type} it fills. */
export function parameterOf(name, type, value) {
  const t = String(type ?? '').toLowerCase().replace(/\s*\(.*$/, '');
  const bqType = /^(u?int(8|16|32|64|128|256)?|integer|bigint|smallint|tinyint)$/.test(t)
    ? 'INT64'
    : /^(float(32|64)?|double|real)$/.test(t)
      ? 'FLOAT64'
      : /^(decimal(32|64|128|256)?|numeric)$/.test(t)
        ? 'NUMERIC'
        : /^(bool|boolean)$/.test(t)
          ? 'BOOL'
          : /^(date|date32)$/.test(t)
            ? 'DATE'
            : /^(datetime|datetime64|timestamp)$/.test(t)
              ? 'TIMESTAMP'
              : !t && typeof value === 'number'
                ? Number.isInteger(value)
                  ? 'INT64'
                  : 'FLOAT64'
                : !t && typeof value === 'boolean'
                  ? 'BOOL'
                  : 'STRING';
  const text = value === null || value === undefined ? undefined : bqType === 'TIMESTAMP' ? String(value).replace(' ', 'T') : String(value);
  return { name, parameterType: { type: bqType }, parameterValue: text === undefined ? {} : { value: text } };
}

// ---------------------------------------------------------------- errors

/** What to do about BigQuery's commonest refusals, by reason. */
const HINTS = {
  notFound: 'Use list_tables to see the tables this team can read, and write them as dataset.table.',
  invalidQuery: 'Check the SQL (GoogleSQL: backticks for names, SAFE_DIVIDE, DATE_TRUNC(d, MONTH)).',
  accessDenied: "The service account has no access to that: grant it BigQuery Data Viewer on the dataset, and BigQuery Job User on the project.",
  responseTooLarge: 'The answer is too large: aggregate more, or read fewer rows.',
  resourcesExceeded: 'The query needs too much: filter by date, or aggregate before joining.',
  rateLimitExceeded: 'BigQuery is limiting requests: try again in a moment.',
  quotaExceeded: 'A BigQuery quota of the project was reached: try again later, or ask its owner.',
};

function failure(status, body, maxBytes) {
  const error = body?.error ?? {};
  const reason = error.errors?.[0]?.reason ?? '';
  const message = String(error.message ?? `BigQuery answered ${status}`).split('\n')[0].slice(0, 400);
  if (reason === 'bytesBilledLimitExceeded') {
    return new Error(
      `the query would read more than the connection's limit of ${sizeText(maxBytes)}: select fewer columns and filter by date (or the table's partition). The limit is the address's maxBytesBilled.`,
    );
  }
  if (status === 401) return new Error("BigQuery refused the service account's key: check that it is valid and was not deleted.");
  const hint = HINTS[reason];
  return new Error(hint ? `${message} ${hint}` : message);
}

// ---------------------------------------------------------------- the connection

function connect(settings, password) {
  const where = addressOf(settings.url);
  const key = where.emulator ? null : keyOf(settings.username, password);
  const base = `${where.endpoint}/bigquery/v2/projects/${encodeURIComponent(where.project)}`;
  let token = null;

  /** An access token for the service account, read-only, renewed before it ends. */
  async function bearer() {
    if (!key) return null;
    if (token && token.until - Date.now() > 5 * 60_000) return token.value;
    let signingKey;
    try {
      signingKey = await importPKCS8(key.privateKey, 'RS256');
    } catch {
      throw new Error("the key's private_key could not be read: paste the whole JSON key file");
    }
    const now = Math.floor(Date.now() / 1000);
    const assertion = await new SignJWT({ scope: SCOPE })
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
      .setIssuer(key.email)
      .setAudience(key.tokenUri)
      .setIssuedAt(now)
      .setExpirationTime(now + 3600)
      .sign(signingKey);
    const res = await fetch(key.tokenUri, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || typeof body.access_token !== 'string') {
      throw new Error(`Google refused the service account (${String(body.error_description ?? body.error ?? res.status).slice(0, 200)}): check its key.`);
    }
    token = { value: body.access_token, until: Date.now() + Number(body.expires_in ?? 3600) * 1000 };
    return token.value;
  }

  /**
   * One call to the API, as JSON. Each has its own bound, the connection's time limit (plus what BigQuery was asked to
   * wait), so a call that never answers ends, a list of tables too.
   */
  async function api(method, path, { query = {}, body, signal, waitMs = 0 } = {}) {
    const url = new URL(`${base}${path}`);
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
    const auth = await bearer();
    const boundMs = (settings.timeoutMs || 60_000) + waitMs;
    const bound = AbortSignal.timeout(boundMs);
    const stop = signal ? AbortSignal.any([signal, bound]) : bound;
    let res;
    let json;
    try {
      res = await fetch(url, {
        method,
        headers: { ...(auth ? { authorization: `Bearer ${auth}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: stop,
      });
      json = await res.json().catch((err) => {
        if (stop.aborted) throw err;
        return {};
      });
    } catch (err) {
      if (signal?.aborted) throw new Error('the query was cancelled', { cause: err });
      if (bound.aborted) throw new Error(`BigQuery did not answer within ${Math.round(boundMs / 1000)} s. Try again in a moment.`, { cause: err });
      throw new Error(`cannot reach BigQuery (${err instanceof Error ? err.message : String(err)}). Check the network.`, { cause: err });
    }
    if (!res.ok) throw failure(res.status, json, where.maxBytes);
    return json;
  }

  const cancel = (job) => {
    if (!job?.jobId) return;
    void api('POST', `/jobs/${encodeURIComponent(job.jobId)}/cancel`, { query: { location: job.location ?? where.location } }).catch(() => undefined);
  };

  /**
   * Runs a query: it waits for BigQuery in steps up to the time limit, reads
   * pages until it has maxRows rows, and cancels the job when it runs out of
   * time or the platform gives up.
   */
  async function run(sql, parameters, { maxRows, maxBytes, timeoutMs, signal }) {
    const deadline = Date.now() + timeoutMs;
    const format = { 'formatOptions.useInt64Timestamp': true };
    let job = null;
    const stopped = () => {
      cancel(job);
      return new Error('the query was cancelled');
    };
    signal?.addEventListener('abort', () => cancel(job), { once: true });
    let res = await api('POST', '/queries', {
      body: {
        query: sql,
        useLegacySql: false,
        parameterMode: 'NAMED',
        queryParameters: parameters,
        maxResults: Math.min(maxRows, PAGE_ROWS),
        timeoutMs: Math.min(WAIT_MS, timeoutMs),
        // BigQuery stops the job by itself past the time limit, even if the platform never heard which job it was.
        jobTimeoutMs: String(timeoutMs),
        maximumBytesBilled: String(where.maxBytes),
        useQueryCache: true,
        requestId: randomUUID(),
        formatOptions: { useInt64Timestamp: true },
        labels: { source: 'statzy' },
        ...(where.location ? { location: where.location } : {}),
      },
      signal,
      waitMs: Math.min(WAIT_MS, timeoutMs),
    });
    job = res.jobReference ?? null;
    while (!res.jobComplete) {
      if (signal?.aborted) throw stopped();
      const left = deadline - Date.now();
      if (left <= 0) {
        cancel(job);
        throw new Error(`the query took longer than ${Math.round(timeoutMs / 1000)} s: filter by date, aggregate more or read fewer columns`);
      }
      res = await api('GET', `/queries/${encodeURIComponent(job.jobId)}`, {
        query: { location: job.location ?? where.location, timeoutMs: Math.min(WAIT_MS, left), maxResults: Math.min(maxRows, PAGE_ROWS), ...format },
        signal,
        waitMs: Math.min(WAIT_MS, left),
      });
    }
    const fields = res.schema?.fields ?? [];
    const rows = rowsOf(res.rows, fields);
    // What the platform keeps of the answer, about: no page is read past it.
    let bytes = maxBytes ? weightOf(rows) : 0;
    while (rows.length < maxRows && res.pageToken && job && !(maxBytes && bytes > maxBytes)) {
      if (signal?.aborted) throw stopped();
      res = await api('GET', `/queries/${encodeURIComponent(job.jobId)}`, {
        query: { location: job.location ?? where.location, pageToken: res.pageToken, maxResults: Math.min(maxRows - rows.length, PAGE_ROWS), ...format },
        signal,
      });
      const page = rowsOf(res.rows, fields);
      if (maxBytes) bytes += weightOf(page);
      rows.push(...page);
    }
    return { columns: fields.map((f) => ({ name: f.name, type: columnType(f) })), rows: rows.slice(0, maxRows) };
  }

  const tableOf = (database, table) =>
    api('GET', `/datasets/${encodeURIComponent(database)}/tables/${encodeURIComponent(table)}`).catch((err) => {
      throw /not ?found/i.test(err.message) ? new Error(`there is no table ${database}.${table} the service account can read. Use list_tables to see them.`) : err;
    });

  /** Every page of a list, up to a bound. */
  async function all(path, field) {
    const out = [];
    let pageToken;
    for (let page = 0; page < 20; page++) {
      const res = await api('GET', path, { query: { maxResults: 1000, pageToken } });
      out.push(...(res[field] ?? []));
      pageToken = res.nextPageToken;
      if (!pageToken) break;
    }
    return out;
  }

  return {
    /** The project's datasets the service account can see. */
    async databases() {
      return (await all('/datasets', 'datasets')).map((d) => d.datasetReference.datasetId).sort();
    },

    async tables(databases) {
      const out = [];
      for (const database of databases) {
        for (const t of await all(`/datasets/${encodeURIComponent(database)}/tables`, 'tables')) {
          out.push({ database, name: t.tableReference.tableId, engine: String(t.type ?? 'TABLE').toLowerCase(), rows: null });
        }
      }
      return out;
    },

    async columns(database, table) {
      const t = await tableOf(database, table);
      return (t.schema?.fields ?? []).map((f) => ({ name: f.name, type: typeName(f), ...(f.description ? { comment: f.description } : {}) }));
    },

    /** The first rows of a table without a query (free); a view is read with one, held to the limit. */
    async sample(database, table, n, options) {
      const t = await tableOf(database, table);
      const fields = t.schema?.fields ?? [];
      if (String(t.type ?? 'TABLE') !== 'TABLE') {
        const quote = (s) => `\`${s.replace(/[\\`]/g, '\\$&')}\``;
        return run(`SELECT * FROM ${quote(database)}.${quote(table)} LIMIT ${n}`, [], { maxRows: n, timeoutMs: options.timeoutMs, signal: options.signal });
      }
      const res = await api('GET', `/datasets/${encodeURIComponent(database)}/tables/${encodeURIComponent(table)}/data`, {
        query: { maxResults: n, 'formatOptions.useInt64Timestamp': true },
        signal: options.signal,
      });
      return { columns: fields.map((f) => ({ name: f.name, type: columnType(f) })), rows: rowsOf(res.rows, fields).slice(0, n) };
    },

    /** The query with its values as named parameters, never in the text, held to the most it may bill. */
    query(sql, values, options) {
      const types = options.types && !Array.isArray(options.types) ? options.types : {};
      const parameters = Object.entries(values && !Array.isArray(values) ? values : {}).map(([name, value]) => parameterOf(name, types[name], value));
      return run(sql, parameters, options);
    },

    close() {
      token = null;
    },
  };
}

export const connectors = { bigquery: { connect } };
