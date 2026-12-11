/*
 * SQL Server connector (platform contract 1). Runs in the server, so it is
 * loaded only when SERVER_PLUGINS allows it (it ships with the platform, and
 * is allowed unless SERVER_PLUGINS says otherwise). A database agent loads it
 * the same way, to reach a SQL Server in another network.
 *
 * A connection's address names the server and one database:
 * sqlserver://db.example.com:1433/sales. The team's "databases" are schemas
 * of that database (dbo, sales). The platform has checked every query as
 * T-SQL before it gets here: one SELECT or WITH, tables of the team's schemas
 * written with their schema, no other statements. Each query also runs in a
 * transaction that is rolled back, with at most the rows the platform keeps
 * (SET ROWCOUNT), and is cancelled at its time limit.
 *
 * It uses tedious (MIT), the TDS driver Microsoft maintains for Node.js, and
 * signs in with a SQL Server login (user and password).
 */
import tedious from 'tedious';

/** About how much a value weighs in the platform's answer: its JSON (a bigint as its digits). */
const weightOf = (value) => JSON.stringify(value, (_key, v) => (typeof v === 'bigint' ? String(v) : v)).length;

const { Connection, Request, TYPES } = tedious;

/** Options an address may carry, in lower case. */
const OPTIONS = new Set(['encrypt', 'trustservercertificate', 'applicationintent']);
/** A connection not used for this long is closed. */
const IDLE_MS = 60_000;
/** The longest text or binary value read whole; longer ones are cut (SET TEXTSIZE). */
const TEXT_BYTES = 1_048_576;

/** The parts of an address: the user and the password never come from it. */
export function addressOf(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    throw new Error(`"${url}" is not an address: write sqlserver://host:1433/database`);
  }
  if (u.username || u.password) throw new Error('write the user and the password in their own fields, not in the address');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!host || !/^[A-Za-z0-9._:-]+$/.test(host)) throw new Error('name the server: sqlserver://host:1433/database');
  const database = decodeURIComponent(u.pathname.replace(/^\/+/, ''));
  if (!database || database.includes('/')) throw new Error(`name one database after the server: sqlserver://${host}:${u.port || 1433}/sales`);
  const options = new Map();
  for (const [key, value] of u.searchParams) {
    if (!OPTIONS.has(key.toLowerCase())) {
      throw new Error(`the address has an option this connector does not know: ${key}. It knows encrypt, trustServerCertificate and applicationIntent. A named instance is reached by its port.`);
    }
    options.set(key.toLowerCase(), value.toLowerCase());
  }
  const encrypt = options.get('encrypt') ?? 'true';
  if (!['true', 'false', 'strict'].includes(encrypt)) throw new Error('encrypt in the address is true, false or strict');
  const trust = options.get('trustservercertificate') ?? 'false';
  if (!['true', 'false'].includes(trust)) throw new Error('trustServerCertificate in the address is true or false');
  const intent = options.get('applicationintent') ?? 'readwrite';
  if (!['readonly', 'readwrite'].includes(intent)) throw new Error('applicationIntent in the address is ReadOnly or ReadWrite');
  return {
    host,
    port: u.port ? Number(u.port) : 1433,
    database,
    encrypt: encrypt === 'strict' ? 'strict' : encrypt === 'true',
    trustServerCertificate: trust === 'true',
    readOnlyIntent: intent === 'readonly',
  };
}

// ---------------------------------------------------------------- values

/** Type names the dashboards read (numbers, dates and times), for a result column. */
export function columnType(meta) {
  const name = meta.type?.name ?? '';
  const length = meta.dataLength;
  switch (name) {
    case 'TinyInt':
    case 'SmallInt':
    case 'Int':
      return 'INTEGER';
    case 'IntN':
      return length === 8 ? 'BIGINT' : 'INTEGER';
    case 'BigInt':
      return 'BIGINT';
    case 'Real':
      return 'REAL';
    case 'Float':
      return 'DOUBLE';
    case 'FloatN':
      return length === 4 ? 'REAL' : 'DOUBLE';
    case 'Decimal':
    case 'DecimalN':
    case 'Numeric':
    case 'NumericN':
    case 'Money':
    case 'MoneyN':
    case 'SmallMoney':
      return 'NUMERIC';
    case 'Bit':
    case 'BitN':
      return 'BOOLEAN';
    case 'Date':
      return 'DATE';
    case 'DateTime':
    case 'DateTime2':
    case 'DateTimeN':
    case 'SmallDateTime':
      return 'TIMESTAMP';
    case 'DateTimeOffset':
      return 'TIMESTAMPTZ';
    case 'Time':
      return 'TIME';
    case 'UniqueIdentifier':
      return 'UUID';
    case 'Binary':
    case 'VarBinary':
    case 'Image':
    case 'UDT':
      return 'BLOB';
    default:
      return 'VARCHAR';
  }
}

const two = (n) => String(n).padStart(2, '0');
/** Digits past the millisecond, in hundreds of nanoseconds (datetime2 and time keep seven), as the driver gives them. */
const subMillis = (d) => {
  const ticks = Math.round((d.nanosecondsDelta ?? 0) * 1e7);
  return ticks ? String(ticks).padStart(4, '0').replace(/0+$/, '') : '';
};
const millis = (d) => {
  const sub = subMillis(d);
  return d.getUTCMilliseconds() || sub ? `.${String(d.getUTCMilliseconds()).padStart(3, '0')}${sub}` : '';
};
const dayOf = (d) => `${String(d.getUTCFullYear()).padStart(4, '0')}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())}`;
const timeOf = (d) => `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())}${millis(d)}`;

/**
 * A value as the platform keeps it. Dates and times are the text they are
 * stored as (the driver reads them in UTC, so nothing moves to another time
 * zone); a date and time with an offset is the instant, in UTC. Big integers
 * are numbers when exact.
 */
export function cellValue(value, type) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    if (type === 'DATE') return dayOf(value);
    if (type === 'TIME') return timeOf(value);
    if (type === 'TIMESTAMPTZ') return value.toISOString().replace(/Z$/, `${subMillis(value)}Z`);
    return `${dayOf(value)} ${timeOf(value)}`;
  }
  if (type === 'BIGINT' && typeof value === 'string' && /^-?\d+$/.test(value)) {
    const n = Number(value);
    return Number.isSafeInteger(n) ? n : value;
  }
  return value;
}

/** A platform's date or date and time (2026-11-30, 2026-11-30 08:15:00, with T or an offset) as an instant the driver sends as it is written. */
function instantOf(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?)?(Z|[+-]\d{2}:?\d{2})?$/.exec(text);
  if (!m) return null;
  if (m[8]) {
    const d = new Date(text.replace(' ', 'T'));
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const ms = m[7] ? Number(m[7].slice(0, 3).padEnd(3, '0')) : 0;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0), Number(m[6] ?? 0), ms));
  // 2026-02-30 is not a day.
  return d.getUTCDate() === Number(m[3]) ? d : null;
}

/** A text as VARCHAR when it is plain ASCII (an index on a VARCHAR column is used), else NVARCHAR. */
const textParam = (value) => ({ type: /^[\x00-\x7f]*$/.test(value) ? TYPES.VarChar : TYPES.NVarChar, value });

/** Significant digits of a number written as text: past 15, a JavaScript number (and the driver's decimal) loses some. */
const digitsOf = (text) => text.replace(/^[-+]/, '').replace(/e.*$/i, '').replace('.', '').replace(/^0+/, '').replace(/0+$/, '').length;

/** A true or false as a text says it; null when it says neither. */
function truthOf(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  const t = String(value).trim().toLowerCase();
  if (t === 'true' || t === '1') return true;
  if (t === 'false' || t === '0') return false;
  return null;
}

/**
 * A value with the SQL Server type for the type its {name:Type} placeholder
 * says (String, Int64, Float64, Decimal(18,2), Date, DateTime, Bool, UUID).
 * Without a type, the value's own decides.
 */
export function paramOf(type, value) {
  const t = String(type ?? '').toLowerCase().replace(/\s*\(.*$/, '');
  const empty = value === null || value === undefined;
  if (/^(u?int(8|16|32|64|128|256)?|integer|bigint|smallint|tinyint)$/.test(t)) {
    if (empty) return { type: TYPES.BigInt, value: null };
    if (Number.isSafeInteger(Number(value))) return { type: TYPES.BigInt, value: Number(value) };
    // Past 2^53 a number loses digits: the text goes as it is written, and SQL Server reads it as the column's type.
    const text = String(value).trim();
    if (/^[-+]?\d+$/.test(text)) return { type: TYPES.VarChar, value: text };
    return { type: TYPES.Decimal, value: Number(value), options: { precision: 38, scale: 0 } };
  }
  if (/^(decimal(32|64|128|256)?|numeric)$/.test(t)) {
    if (empty) return { type: TYPES.Float, value: null };
    // A decimal with more digits than a number holds goes as its text, for SQL Server to read exactly.
    const text = String(value).trim();
    if (typeof value === 'string' && /^[-+]?\d*\.?\d+$/.test(text) && digitsOf(text) > 15) return { type: TYPES.VarChar, value: text };
    return { type: TYPES.Float, value: Number(value) };
  }
  if (/^(float(32|64)?|double|real)$/.test(t)) return { type: TYPES.Float, value: empty ? null : Number(value) };
  if (/^(bool|boolean)$/.test(t)) {
    if (empty) return { type: TYPES.Bit, value: null };
    // 'false' is false; a text that is neither goes as it is, and SQL Server says it is not a bit.
    const truth = truthOf(value);
    return truth === null ? textParam(String(value)) : { type: TYPES.Bit, value: truth };
  }
  if (t === 'uuid') return { type: TYPES.UniqueIdentifier, value: empty ? null : String(value) };
  if (/^(date|date32)$/.test(t)) {
    if (empty) return { type: TYPES.Date, value: null };
    const d = instantOf(String(value));
    return d ? { type: TYPES.Date, value: d } : textParam(String(value));
  }
  if (/^(datetime|datetime64|timestamp)$/.test(t)) {
    if (empty) return { type: TYPES.DateTime2, value: null, options: { scale: 3 } };
    const d = instantOf(String(value));
    return d ? { type: TYPES.DateTime2, value: d, options: { scale: 3 } } : textParam(String(value));
  }
  if (t) return empty ? { type: TYPES.NVarChar, value: null } : textParam(String(value));
  // No type: the value says it.
  if (empty) return { type: TYPES.NVarChar, value: null };
  if (typeof value === 'boolean') return { type: TYPES.Bit, value };
  if (typeof value === 'number') return Number.isSafeInteger(value) ? { type: TYPES.BigInt, value } : { type: TYPES.Float, value };
  return textParam(String(value));
}

// ---------------------------------------------------------------- errors

/** What to do about SQL Server's commonest errors, by number. */
const HINTS = {
  208: 'Use list_tables to see the tables this team can read, and write them as schema.table.',
  207: 'Use describe_table to check the column names.',
  102: 'Check the SQL syntax (T-SQL: TOP instead of LIMIT, [names], N\'texts\').',
  156: 'Check the SQL syntax (T-SQL: TOP instead of LIMIT, [names], N\'texts\').',
  195: 'Check the function name (T-SQL: DATEADD, DATEDIFF, FORMAT, CONCAT, IIF; there is no ILIKE or DATE_TRUNC before 2022).',
  229: "The connection's login has no access to that object.",
  230: "The connection's login has no access to that column.",
  262: "The connection's login has no access to that object.",
  8134: 'A division by zero: wrap the divisor in NULLIF(x, 0).',
  241: 'A date or time is written in a way SQL Server does not read: use YYYY-MM-DD, or a parameter of type Date.',
  242: 'A date or time is out of range: use YYYY-MM-DD.',
  245: 'A value does not match the type it is compared with: CAST it, or check the parameter\'s type.',
  8114: 'A value does not match the type it is compared with: CAST it, or check the parameter\'s type.',
  8120: 'Every selected column must be aggregated or listed in GROUP BY.',
  1033: 'ORDER BY inside a subquery needs TOP or OFFSET 0 ROWS.',
  512: 'A subquery gave more than one row where one value was expected: aggregate it or add TOP (1).',
  1205: 'The query was chosen to end a deadlock with another one: run it again.',
  4060: 'The database in the address does not exist, or this login cannot open it.',
  18456: 'The login was refused: check the user and the password, and that the server takes SQL Server logins (mixed authentication).',
};

/** An error in words that say what to do, never a stack. */
function explain(err, where) {
  const first = Array.isArray(err?.errors) && err.errors.length ? err.errors[0] : err;
  const message = String(first?.message ?? err?.message ?? err).split('\n')[0].slice(0, 400);
  const code = String(err?.code ?? '');
  const number = first?.number ?? err?.number;
  if (/certificate|self[- ]signed|unable to verify/i.test(message)) {
    return new Error(
      `the server's certificate is not one this server trusts (${message}). Give the server a trusted certificate, or add ?trustServerCertificate=true to the address if this server is yours.`,
    );
  }
  if (['ESOCKET', 'ETIMEOUT', 'ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH', 'ECONNRESET'].includes(code) || /ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ETIMEDOUT|getaddrinfo/i.test(message)) {
    if (code === 'ETIMEOUT' && /request/i.test(message)) return new Error(message);
    return new Error(`cannot reach the server at ${where} (${message}). Check the address, the port (a named instance has its own), the network or the firewall.`);
  }
  // Signing in fails without the server's error number: the words say which it was.
  const hint = HINTS[number] ?? (code === 'ELOGIN' ? (/cannot open database/i.test(message) ? HINTS[4060] : HINTS[18456]) : undefined);
  return new Error(hint ? `${message} ${hint}` : message);
}

// ---------------------------------------------------------------- the connection

function connect(settings, password) {
  const address = addressOf(settings.url);
  const where = `${address.host}:${address.port}`;
  /** Connections waiting for the next query, and when each was last used. */
  const idle = [];
  const open = new Set();
  const gone = new WeakSet();
  let closed = false;

  const drop = (conn) => {
    if (gone.has(conn)) return;
    gone.add(conn);
    open.delete(conn);
    const at = idle.findIndex((x) => x.conn === conn);
    if (at >= 0) {
      clearTimeout(idle[at].timer);
      idle.splice(at, 1);
    }
    try {
      conn.close();
    } catch {
      // Gone already.
    }
  };

  const signIn = () =>
    new Promise((resolve, reject) => {
      const conn = new Connection({
        server: address.host,
        authentication: { type: 'default', options: { userName: settings.username, password } },
        options: {
          port: address.port,
          database: address.database,
          encrypt: address.encrypt,
          trustServerCertificate: address.trustServerCertificate,
          readOnlyIntent: address.readOnlyIntent,
          appName: 'statzy',
          connectTimeout: Math.min(15_000, Math.max(5_000, settings.timeoutMs)),
          // The time limit is this connector's own, from the first row to the last.
          requestTimeout: 0,
          cancelTimeout: 5_000,
          // An error ends the transaction, rolled back, and the rest of the batch.
          abortTransactionOnError: true,
          textsize: TEXT_BYTES,
          useUTC: true,
          enableQuotedIdentifier: true,
        },
      });
      // A connection lost while waiting is dropped; it must not take the server down.
      conn.on('error', () => drop(conn));
      conn.on('end', () => drop(conn));
      conn.connect((err) => {
        if (err) {
          drop(conn);
          reject(explain(err, where));
        } else {
          open.add(conn);
          resolve(conn);
        }
      });
    });

  const take = async () => {
    if (closed) throw new Error('the connection was closed');
    const ready = idle.pop();
    if (ready) {
      clearTimeout(ready.timer);
      return ready.conn;
    }
    return signIn();
  };

  const giveBack = (conn) => {
    if (closed || !open.has(conn)) return drop(conn);
    const timer = setTimeout(() => drop(conn), IDLE_MS);
    timer.unref?.();
    idle.push({ conn, timer });
  };

  /**
   * Runs one batch and reads its one result. Past the time limit, or when the
   * platform gives up, the server is told to stop and the connection is closed
   * (with it, anything the batch left open).
   */
  async function run(sql, params, { maxRows, maxBytes, timeoutMs, signal }) {
    if (signal?.aborted) throw new Error('the query was cancelled');
    const conn = await take();
    let stop = null;
    try {
      const result = await new Promise((resolve, reject) => {
        let columns = null;
        let types = [];
        let sets = 0;
        const rows = [];
        // What the platform keeps of the answer, about: past it, the rows still coming are not kept (the read goes on to
        // its end, bounded by ROWCOUNT and the time limit, so the batch closes its transaction as it always does).
        let bytes = 0;
        let full = false;
        const halt = (why) => {
          if (stop) return;
          stop = why;
          conn.cancel();
        };
        const onAbort = () => halt('cancelled');
        const timer = setTimeout(() => halt('time'), timeoutMs);
        const request = new Request(sql, (err) => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          if (stop === 'time') reject(new Error(`the query took longer than ${Math.round(timeoutMs / 1000)} s: filter by date, aggregate more or read fewer columns`));
          else if (stop === 'cancelled') reject(new Error('the query was cancelled'));
          else if (stop === 'statements') reject(new Error('send one statement at a time: this one gave more than one result'));
          else if (err) reject(explain(err, where));
          else resolve({ columns: columns ?? [], rows });
        });
        for (const p of params) request.addParameter(p.name, p.type, p.value, p.options);
        request.on('columnMetadata', (metadata) => {
          sets += 1;
          if (sets > 1) return halt('statements');
          types = metadata.map((m) => columnType(m));
          // SELECT COUNT(*) has a column without a name.
          columns = metadata.map((m, i) => ({ name: m.colName || `column${i + 1}`, type: types[i] }));
        });
        request.on('row', (cells) => {
          if (stop || full || rows.length >= maxRows) return;
          const row = cells.map((c, i) => cellValue(c.value, types[i]));
          rows.push(row);
          if (maxBytes) {
            bytes += weightOf(row);
            // The row past the bound stays: the platform sees the answer was cut.
            full = bytes > maxBytes;
          }
        });
        signal?.addEventListener('abort', onAbort, { once: true });
        conn.execSql(request);
      });
      giveBack(conn);
      return result;
    } catch (err) {
      drop(conn);
      throw err;
    }
  }

  /** The platform's values as parameters of the driver, with their types. */
  const paramsOf = (values, types) =>
    Object.entries(values && !Array.isArray(values) ? values : {}).map(([name, value]) => ({ name, ...paramOf(types && !Array.isArray(types) ? types[name] : undefined, value) }));

  const meta = (sql, params = []) => run(sql, params, { maxRows: 100_000, timeoutMs: settings.timeoutMs });
  const named = (prefix, list) => list.map((value, i) => ({ name: `${prefix}${i}`, type: TYPES.NVarChar, value }));

  return {
    /** The schemas of the database that hold tables or views the login can see. */
    async databases() {
      const r = await meta(
        `SELECT s.name FROM sys.schemas s
          WHERE s.name NOT IN ('sys', 'INFORMATION_SCHEMA')
            AND EXISTS (SELECT 1 FROM sys.objects o WHERE o.schema_id = s.schema_id AND o.type IN ('U', 'V'))
          ORDER BY s.name`,
      );
      return r.rows.map((row) => row[0]);
    },

    async tables(databases) {
      if (!databases.length) return [];
      const schemas = named('s', databases);
      const r = await meta(
        `SELECT s.name, o.name, o.type, CAST(ep.value AS nvarchar(1000)), p.row_count
           FROM sys.objects o
           JOIN sys.schemas s ON s.schema_id = o.schema_id
           LEFT JOIN sys.extended_properties ep ON ep.class = 1 AND ep.major_id = o.object_id AND ep.minor_id = 0 AND ep.name = 'MS_Description'
           OUTER APPLY (SELECT SUM(ps.rows) AS row_count FROM sys.partitions ps WHERE ps.object_id = o.object_id AND ps.index_id IN (0, 1)) p
          WHERE o.type IN ('U', 'V') AND s.name IN (${schemas.map((p) => `@${p.name}`).join(', ')})
          ORDER BY s.name, o.name`,
        schemas,
      );
      return r.rows.map(([database, name, type, comment, rows]) => ({
        database,
        name,
        engine: String(type).trim() === 'V' ? 'view' : 'table',
        rows: typeof rows === 'number' ? rows : null,
        ...(comment ? { comment } : {}),
      }));
    },

    async columns(database, table) {
      const r = await meta(
        `SELECT c.name, t.name, c.max_length, c.precision, c.scale, CAST(ep.value AS nvarchar(1000))
           FROM sys.columns c
           JOIN sys.objects o ON o.object_id = c.object_id AND o.type IN ('U', 'V')
           JOIN sys.schemas s ON s.schema_id = o.schema_id
           JOIN sys.types t ON t.user_type_id = c.user_type_id
           LEFT JOIN sys.extended_properties ep ON ep.class = 1 AND ep.major_id = c.object_id AND ep.minor_id = c.column_id AND ep.name = 'MS_Description'
          WHERE s.name = @schema AND o.name = @table
          ORDER BY c.column_id`,
        [
          { name: 'schema', type: TYPES.NVarChar, value: database },
          { name: 'table', type: TYPES.NVarChar, value: table },
        ],
      );
      if (!r.rows.length) throw new Error(`there is no table or view ${database}.${table} this login can read. Use list_tables to see them.`);
      return r.rows.map(([name, type, length, precision, scale, comment]) => ({ name, type: typeName(type, length, precision, scale), ...(comment ? { comment } : {}) }));
    },

    /**
     * The query in a transaction that is rolled back, stopped after maxRows
     * rows by the server itself. The values go as parameters, never in the text.
     */
    query(sql, values, options) {
      const batch = `SET ROWCOUNT ${Math.max(1, Math.floor(options.maxRows))};\nBEGIN TRANSACTION;\n${sql}\n;\nROLLBACK TRANSACTION;\nSET ROWCOUNT 0;`;
      return run(batch, paramsOf(values, options.types), options);
    },

    async close() {
      closed = true;
      for (const conn of [...open]) drop(conn);
      for (const x of idle.splice(0)) {
        clearTimeout(x.timer);
        drop(x.conn);
      }
    },
  };
}

/** A column's type as SQL Server writes it: NVARCHAR(100), DECIMAL(18,2), DATETIME2(3). */
export function typeName(type, length, precision, scale) {
  const t = String(type).toLowerCase();
  if (['varchar', 'char', 'varbinary', 'binary'].includes(t)) return `${t.toUpperCase()}(${length === -1 ? 'MAX' : length})`;
  if (['nvarchar', 'nchar'].includes(t)) return `${t.toUpperCase()}(${length === -1 ? 'MAX' : length / 2})`;
  if (['decimal', 'numeric'].includes(t)) return `${t.toUpperCase()}(${precision},${scale})`;
  if (['datetime2', 'time', 'datetimeoffset'].includes(t)) return `${t.toUpperCase()}(${scale})`;
  return t.toUpperCase();
}

export const connectors = { sqlserver: { connect } };
