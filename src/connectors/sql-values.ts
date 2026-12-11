import { UserError } from '../errors.js';
import { cannotReach, isUnreachable } from './kernel.js';

/**
 * What PostgreSQL and MySQL connectors share: values the servers send as text
 * that become numbers when nothing is lost, and their errors told in words
 * that say what to do next.
 */

/** A whole number written as text becomes a number when it is exact; a larger one stays text. */
export function exactInteger(value: unknown): unknown {
  if (typeof value !== 'string' || !/^-?\d+$/.test(value)) return value;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : value;
}

/** A decimal written as text becomes a number when the number reads back as the same text. */
export function exactDecimal(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const n = Number(value);
  if (value.trim() === '' || !Number.isFinite(n)) return value;
  if (n === 0) return 0;
  const scale = value.split('.')[1]?.length ?? 0;
  return scale <= 100 && n.toFixed(scale) === value.replace(/^\+/, '') ? n : value;
}

/** A {name:Type} placeholder with no value in params: the query does not run. */
export const missingParam = (name: string) =>
  new UserError(`The query needs a value for the parameter "${name}". Pass one in params for every {name:Type} placeholder.`, 'invalid', 'query.missing_param', {
    p1: name,
  });

/** A name quoted for PostgreSQL ("name") or MySQL (`name`). */
export function quoteName(name: string, dialect: 'postgres' | 'mysql'): string {
  return dialect === 'postgres' ? `"${name.replace(/"/g, '""')}"` : `\`${name.replace(/`/g, '``')}\``;
}

/**
 * How a connection's address asks for TLS: off, encrypted without checking
 * whose certificate the server shows, or encrypted and checked (against
 * Node.js's certificate authorities; the host name too). A value the platform
 * does not read is refused rather than taken as no TLS: `?ssl=on` meant to
 * encrypt. PostgreSQL's `prefer` encrypts, as `require` does: the platform
 * never falls back to clear text.
 */
export function tlsMode(value: string | null, database: 'PostgreSQL' | 'MySQL'): 'off' | 'encrypt' | 'verify' {
  const v = (value ?? '').trim().toLowerCase();
  const off = database === 'PostgreSQL' ? ['', 'disable', 'allow'] : ['', 'false', '0', 'off', 'no', 'disable', 'disabled'];
  const encrypt = database === 'PostgreSQL' ? ['prefer', 'require'] : ['true', '1', 'on', 'yes', 'prefer', 'preferred', 'require', 'required'];
  const verify = database === 'PostgreSQL' ? ['verify-ca', 'verify-full'] : ['verify', 'verify-ca', 'verify_ca', 'verify-full', 'verify_identity'];
  if (off.includes(v)) return 'off';
  if (encrypt.includes(v)) return 'encrypt';
  if (verify.includes(v)) return 'verify';
  const accepted = database === 'PostgreSQL' ? 'sslmode=disable, require or verify-full' : 'ssl=false, true or verify';
  throw new UserError(`The address asks for TLS with "${value}", which the platform does not read: use ${accepted}.`, 'invalid', 'connection.tls_mode', {
    p1: String(value),
    p2: accepted,
  });
}

/** A failure on the way to the server, in words. Null when the server answered with an error of its own. */
export function unreachable(err: unknown): UserError | null {
  return isUnreachable(err) ? cannotReach(err) : null;
}

/**
 * What to do about an error, said after the server's words: its code tells
 * the web app which translation to show ({p1} is the database's name).
 */
export interface Hint {
  code: string;
  text: string;
}
export const HINTS = {
  tables: { code: 'query.db_error.tables', text: 'Use list_tables to see the tables this team can read.' },
  columns: { code: 'query.db_error.columns', text: 'Use describe_table to check the column names.' },
  syntax: { code: 'query.db_error.syntax', text: 'Check the SQL syntax ({p1} dialect).' },
  functionPg: {
    code: 'query.db_error.function_cast',
    text: 'Check the function name and the types of its arguments ({p1} dialect); add a cast such as ::numeric when needed.',
  },
  function: { code: 'query.db_error.function', text: 'Check the function name ({p1} dialect).' },
  groupBy: { code: 'query.db_error.group_by', text: 'Every selected column must be aggregated or listed in GROUP BY.' },
  tooLong: { code: 'query.db_error.too_long', text: 'The query took too long: filter by date, aggregate more or read fewer columns.' },
  readOnly: { code: 'query.db_error.read_only', text: 'Only read queries are allowed.' },
  noAccess: { code: 'query.db_error.no_access', text: "The connection's credential has no access to that object." },
  noAccessTable: { code: 'query.db_error.no_access_table', text: "The connection's credential has no access to that table." },
  noAccessDatabase: { code: 'query.db_error.no_access_database', text: "The connection's credential has no access to that database." },
  noDatabase: { code: 'query.db_error.no_database', text: 'That database does not exist on this server.' },
  type: { code: 'query.db_error.type', text: 'A value does not match the type it is compared with, for example a parameter of the wrong type.' },
  date: { code: 'query.db_error.date', text: 'A date or time is written in a way {p1} does not read: use YYYY-MM-DD.' },
  zero: { code: 'query.db_error.zero', text: 'A division by zero: wrap the divisor in NULLIF(x, 0).' },
  memory: { code: 'query.db_error.memory', text: 'The query needs too much memory: filter by date or aggregate more.' },
  databases: { code: 'query.db_error.databases', text: 'Use get_workspace to see the databases of this connection.' },
  final: { code: 'query.db_error.final', text: 'This table engine does not support FINAL; remove it.' },
  nestedAggregate: {
    code: 'query.db_error.nested_aggregate',
    text: 'An aggregate function cannot be nested inside another or used in WHERE; use HAVING or a subquery.',
  },
  params: { code: 'query.db_error.params', text: 'Pass a value in params for every {name:Type} placeholder.' },
  paramType: { code: 'query.db_error.param_type', text: 'A parameter value does not match the type in its {name:Type} placeholder.' },
} satisfies Record<string, Hint>;
/** An error the platform has no advice for: the server's words alone. */
const NO_HINT: Hint = { code: 'query.db_error', text: '' };

/** What to do about PostgreSQL's commonest errors, by SQLSTATE. */
const PG_HINTS: Record<string, Hint> = {
  '42P01': HINTS.tables,
  '42703': HINTS.columns,
  '42601': HINTS.syntax,
  '42883': HINTS.functionPg,
  '42803': HINTS.groupBy,
  '57014': HINTS.tooLong,
  '25006': HINTS.readOnly,
  '42501': HINTS.noAccess,
  '22P02': HINTS.type,
  '22007': HINTS.date,
  '22012': HINTS.zero,
  '53200': HINTS.memory,
};

/**
 * A database's error in words, with what to do next when known: coded, so
 * the web app says it in the person's language (the server's own words
 * stay as they came, as {p3}).
 */
export function databaseError(database: 'ClickHouse' | 'PostgreSQL' | 'MySQL', code: string, said: string, hint: Hint | undefined): UserError {
  // {p1} in a hint is the database's name; {name:Type} stays as written.
  const next = hint ? ` ${hint.text.replace('{p1}', database)}` : '';
  return new UserError(`${database} error ${code}: ${said}${next}`, 'invalid', (hint ?? NO_HINT).code, { p1: database, p2: code, p3: said });
}

/** A PostgreSQL error as the person and the assistant can act on it. */
export function postgresError(err: unknown): Error {
  if (err instanceof UserError) return err;
  const far = unreachable(err);
  if (far) return far;
  const e = err as { code?: string; message?: string; hint?: string; position?: string } | null;
  // A SQLSTATE, not one of Node's own codes (EPIPE): those are the network's.
  if (e && typeof e.code === 'string' && /^[0-9A-Z]{5}$/.test(e.code) && !/^E[A-Z]+$/.test(e.code)) {
    const said = String(e.message ?? '').split('\n')[0]!.slice(0, 600);
    const hint = PG_HINTS[e.code];
    // The server's own hint, when the platform has none: in its words.
    return databaseError('PostgreSQL', e.code, hint || !e.hint ? said : `${said} ${e.hint}`, hint);
  }
  return err instanceof Error ? err : new Error(String(err));
}

/** What to do about MySQL's and MariaDB's commonest errors, by error number. */
const MYSQL_HINTS: Record<number, Hint> = {
  1146: HINTS.tables,
  1054: HINTS.columns,
  1064: HINTS.syntax,
  1305: HINTS.function,
  1055: HINTS.groupBy,
  3024: HINTS.tooLong,
  1969: HINTS.tooLong,
  1792: HINTS.readOnly,
  1142: HINTS.noAccessTable,
  1044: HINTS.noAccessDatabase,
  1049: HINTS.noDatabase,
};

/**
 * MySQL 8 checks passwords with caching_sha2_password, which without TLS asks
 * the server for its public key: anyone on the way could hand over theirs and
 * read the password, so the driver refuses. The address says to encrypt.
 */
export const MYSQL_NEEDS_TLS = /caching_sha2_password|serverPublicKey|allowPublicKeyRetrieval/;

/** A MySQL or MariaDB error as the person and the assistant can act on it. */
export function mysqlError(err: unknown): Error {
  if (err instanceof UserError) return err;
  const far = unreachable(err);
  if (far) return far;
  if (err instanceof Error && MYSQL_NEEDS_TLS.test(err.message)) {
    return new UserError('The MySQL server checks passwords only over an encrypted connection: add ?ssl=true to the address of the connection.', 'invalid', 'connection.mysql_needs_tls');
  }
  const e = err as { errno?: number; sqlMessage?: string; message?: string; code?: string } | null;
  if (e && typeof e.errno === 'number' && e.errno > 0) {
    return databaseError('MySQL', `${e.errno}${e.code ? ` (${e.code})` : ''}`, String(e.sqlMessage ?? e.message ?? '').slice(0, 600), MYSQL_HINTS[e.errno]);
  }
  return err instanceof Error ? err : new Error(String(err));
}
