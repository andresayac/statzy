import { UserError } from './errors.js';

/**
 * Checks done before a query reaches a database. They are a second line of
 * defence: the real boundary is the connection's credential, which must be
 * read-only and limited to the team's databases.
 *
 * The SQL is split into tokens the way ClickHouse's own lexer splits it
 * (comments with --, #, // and nested block comments, strings with ', ‘’ and
 * $tag$ heredocs, names with `, " and “”), so that text the database reads as
 * code is never mistaken for a comment or a string here, and the other way
 * round. Where the text could be read two ways, the query is refused.
 */

export type SqlDialect = 'clickhouse' | 'duckdb' | 'postgres' | 'mysql' | 'tsql' | 'bigquery' | 'snowflake';

const ALLOWED_START = new Set(['SELECT', 'WITH', 'SHOW', 'DESCRIBE', 'DESC', 'EXPLAIN', 'EXISTS']);

/** Table functions a query may read from: they make rows, they reach no data. */
export const TABLE_FUNCTIONS = new Set(['numbers', 'numbers_mt', 'zeros', 'zeros_mt', 'generateseries', 'generate_series', 'values', 'view']);

/**
 * Functions that read outside the connection (other servers, files, URLs, other databases, a table's internals by
 * its name, a query in a string), wherever they appear. The time-series table functions are named one by one: the
 * aggregate functions timeSeries…ToGrid are ordinary ones.
 */
const EXTERNAL_FN =
  /^(url|urlcluster|s3|s3cluster|gcs|file|filecluster|filesystem|hdfs|hdfscluster|remote|remotesecure|cluster|clusterallreplicas|mysql|postgresql|mongodb|redis|sqlite|jdbc|odbc|bigquery|executable|input|eval|azureblobstorage\w*|iceberg\w*|deltalake\w*|hudi\w*|dictionary|merge|loop|mergetree\w*|oss|cosn|hive|paimon\w*|arrowflight|ytsaurus|catboostevaluate|hascolumnintable|viewexplain|viewifpermitted|prometheusquery\w*|timeseries(data|metricfamilies|metrics|samples|selector|tags))$/;

/**
 * ClickHouse's table functions (system.table_functions of 26.9). The right side of IN may be one (x IN numbers(10)):
 * there, as in FROM, only those of TABLE_FUNCTIONS are allowed, whether or not EXTERNAL_FN knows what one reads.
 */
const CLICKHOUSE_TABLE_FUNCTIONS = new Set([
  'sqlstandardvalues', 'arrowflight', 'azureblobstorage', 'azureblobstoragecluster', 'bigquery', 'cluster', 'clusterallreplicas', 'cosn',
  'deltalake', 'deltalakeazure', 'deltalakeazurecluster', 'deltalakecluster', 'deltalakelocal', 'deltalakes3', 'deltalakes3cluster', 'dictionary',
  'eval', 'executable', 'file', 'filecluster', 'filesystem', 'format', 'fuzzjson', 'fuzzquery', 'gcs', 'generaterandom', 'generateseries',
  'generate_series', 'hdfs', 'hdfscluster', 'hive', 'hudi', 'hudicluster', 'iceberg', 'icebergazure', 'icebergazurecluster', 'icebergcluster',
  'iceberghdfs', 'iceberghdfscluster', 'iceberglocal', 'iceberglocalcluster', 'icebergs3', 'icebergs3cluster', 'input', 'jdbc', 'loop', 'merge',
  'mergetreeanalyzeindexes', 'mergetreeanalyzeindexesuuid', 'mergetreecodecblockcounts', 'mergetreeindex', 'mergetreeprojection',
  'mergetreetextindex', 'mongodb', 'mysql', 'null', 'numbers', 'numbers_mt', 'odbc', 'oss', 'paimon', 'paimonazure', 'paimonazurecluster',
  'paimoncluster', 'paimonhdfs', 'paimonhdfscluster', 'paimonlocal', 'paimons3', 'paimons3cluster', 'postgresql', 'primes', 'prometheusquery',
  'prometheusqueryrange', 'redis', 'remote', 'remotesecure', 's3', 's3cluster', 'sqlite', 'timeseriesdata', 'timeseriesmetricfamilies',
  'timeseriesmetrics', 'timeseriessamples', 'timeseriesselector', 'timeseriestags', 'url', 'urlcluster', 'values', 'view', 'viewexplain',
  'viewifpermitted', 'ytsaurus', 'zeros', 'zeros_mt',
]);
/** What SHOW CREATE also shows besides tables: users, roles, quotas, profiles and policies. */
const ACCESS_ENTITY_WORDS = ['USER', 'USERS', 'ROLE', 'ROLES', 'QUOTA', 'QUOTAS', 'PROFILE', 'PROFILES', 'SETTINGS', 'POLICY', 'POLICIES', 'ROW', 'MASKING', 'NAMED'];

/** A table function on the right of IN that is not one of those that only make rows. */
const refusedAfterIn = (fn: string) => CLICKHOUSE_TABLE_FUNCTIONS.has(fn) && !TABLE_FUNCTIONS.has(fn);

/** Names a merge() pattern may list: a database name has nothing that a regular expression reads otherwise. */
const PLAIN_NAME = /^[A-Za-z0-9_]+$/;
/** More databases than this behind one merge() is not a list the platform checks. */
const MAX_MERGE_DATABASES = 100;

/**
 * The databases a ClickHouse merge() database pattern matches, when it is a
 * closed list of names: '^sales$', '^(north|south)_sales$',
 * '^(?:north|south)$'. null for any other pattern (a wildcard, a class, a
 * repeat), whose databases cannot be known before the query runs.
 */
export function namesOfPattern(pattern: string): string[] | null {
  if (!pattern.startsWith('^') || !pattern.endsWith('$')) return null;
  const body = pattern.slice(1, -1);
  let names = [''];
  for (let i = 0; i < body.length; ) {
    const c = body[i]!;
    if (PLAIN_NAME.test(c)) {
      names = names.map((n) => n + c);
      i += 1;
      continue;
    }
    if (c !== '(') return null;
    const start = body.startsWith('?:', i + 1) ? i + 3 : i + 1;
    const end = body.indexOf(')', start);
    if (end < 0) return null;
    const alternatives = body.slice(start, end).split('|');
    if (!alternatives.every((a) => PLAIN_NAME.test(a))) return null;
    names = names.flatMap((n) => alternatives.map((a) => n + a));
    if (names.length > MAX_MERGE_DATABASES) return null;
    i = end + 1;
  }
  return names[0] ? [...new Set(names)] : null;
}

/**
 * Checks the databases a merge() reads, named as 'database' or as
 * REGEXP('^(a|b)$'): each must be one of the team's. A pattern that is not a
 * closed list of names is refused, since it could match any database.
 */
function checkMergeDatabases(first: { name: string } | { pattern: string }, databases: readonly string[]): void {
  const names = 'name' in first ? [first.name] : namesOfPattern(first.pattern);
  if (!names) {
    throw refuse(
      `merge() reads the databases its pattern matches, so the pattern must list them: REGEXP('^(${databases.slice(0, 2).join('|') || 'db_a|db_b'})$'), or one database by name. Wildcards are not allowed: they could reach databases this team cannot read.`,
    );
  }
  for (const db of names) {
    if (SYSTEM_DATABASES.has(db.toLowerCase())) throw refuse(`Reading ${db} is not allowed. Use the list_tables and describe_table tools to explore the schema.`);
    if (!databases.includes(db)) throw notTeamDatabase(db, databases);
  }
}

/** System tables that only make rows. */
const SYSTEM_TABLES = new Set(['one', 'numbers', 'numbers_mt', 'zeros', 'zeros_mt']);
const SYSTEM_DATABASES = new Set(['system', 'information_schema']);

/**
 * The statements a query may be, as ClickHouse's tree names them (EXPLAIN AST, 26.x): reads, and the
 * SHOW, EXISTS and DESCRIBE forms the text checks let through.
 */
const READ_STATEMENTS = new Set([
  'SelectWithUnionQuery',
  'SelectQuery',
  'Explain',
  'DescribeQuery',
  'ShowTables',
  'ShowColumns',
  'ShowIndexes',
  'ShowCreateTableQuery',
  'ShowCreateViewQuery',
  'ShowCreateDictionaryQuery',
  'ShowCreateDatabaseQuery',
  'ExistsTableQuery',
  'ExistsViewQuery',
  'ExistsDictionaryQuery',
  'ExistsDatabaseQuery',
]);
/** Of those, the ones whose tree line names a database and a table (ASTQueryWithTableAndOutput). */
const NAMED_STATEMENT = /^(?:ShowCreate|Exists)(Table|View|Dictionary|Database)Query$/;

/** Functions whose first argument names a dictionary or a table: database.name. */
const NAMED_OBJECT_FN = /^(dict\w*|joinget|joingetornull)$/;
/** Functions that use FROM inside their parentheses: EXTRACT(YEAR FROM d), TRIM(BOTH ' ' FROM s), SUBSTRING(s FROM 2). */
const FROM_SYNTAX_FN = new Set(['EXTRACT', 'TRIM', 'SUBSTRING', 'OVERLAY']);
/**
 * Keywords that end a list of tables after FROM. ClickHouse never takes them
 * as an alias without AS (checked on 26.9), so "FROM t where, db.x" cannot
 * hide a table. SELECT is not one: "FROM t select, db.x" reads db.x.
 */
const END_OF_TABLES = new Set([
  'WHERE', 'PREWHERE', 'GROUP', 'ORDER', 'HAVING', 'LIMIT', 'OFFSET', 'UNION', 'EXCEPT', 'INTERSECT', 'WINDOW', 'QUALIFY',
  'FORMAT', 'INTO', 'ARRAY', 'SETTINGS',
]);

// ---------------------------------------------------------------- tokens

type TokenKind = 'word' | 'ident' | 'string' | 'number' | 'symbol' | 'param';

interface Token {
  kind: TokenKind;
  /** The token as written. */
  text: string;
  /** A word in upper case, a quoted name without its quotes, a parameter's name. */
  value: string;
  start: number;
  end: number;
  /** The type of a {name:Type} parameter. */
  type?: string;
}

const refuse = (message: string) => new UserError(message);

/**
 * ClickHouse before its new analyzer (before 24.3, or with it turned off) reads IN a.b as the table b of a database
 * a, even when a names a table of the query; the new one wants a set there, not a column. Refused, then.
 */
const inAliasRefusal = (name: string) =>
  refuse(`IN ${name} is not allowed: older ClickHouse servers read it as a table of another database, not as a column. Write IN (SELECT …) for a set of values, or has(${name}, x) for an array.`);
const WORD_START = /[A-Za-z_]/;
const WORD_CHAR = /[A-Za-z0-9_$]/;
const DUCK_WORD_START = /[\p{L}_]/u;
const DUCK_WORD_CHAR = /[\p{L}\p{N}_$]/u;
const TWO_CHAR_SYMBOLS = new Set(['::', '==', '!=', '<>', '<=', '>=', '||', '->']);

/** End (exclusive) of a quoted token that starts at `i`, or -1 when it is not closed. */
function quotedEnd(sql: string, i: number, quote: string, backslash: boolean): number {
  let j = i + 1;
  while (j < sql.length) {
    const c = sql[j];
    if (backslash && c === '\\') {
      j += 2;
      continue;
    }
    if (c === quote) {
      if (sql[j + 1] === quote) {
        j += 2;
        continue;
      }
      return j + 1;
    }
    j += 1;
  }
  return -1;
}

/** The $tag$ that starts at `p` ($$, $a$, $x_1$), if one does. */
function tagAt(sql: string, p: number): string | undefined {
  let k = p + 1;
  while (k < sql.length && /[A-Za-z0-9_]/.test(sql[k]!)) k += 1;
  return sql[k] === '$' ? sql.slice(p, k + 1) : undefined;
}

/**
 * $tag$...$tag$ strings (ClickHouse's heredocs, DuckDB's dollar quoting): a
 * tag opens one when the same tag appears again anywhere after it. Where each
 * tag appears is indexed once, so a query full of unclosed tags is still read
 * in time that grows with its length.
 */
class Heredocs {
  readonly #sql: string;
  #where: Map<string, number[]> | undefined;

  constructor(sql: string) {
    this.#sql = sql;
  }

  /** End of the string that starts at `i`, or -1. */
  end(i: number): number {
    const tag = tagAt(this.#sql, i);
    if (!tag) return -1;
    if (!this.#where) {
      this.#where = new Map();
      for (let p = this.#sql.indexOf('$'); p >= 0; p = this.#sql.indexOf('$', p + 1)) {
        const found = tagAt(this.#sql, p);
        if (found) {
          const list = this.#where.get(found);
          if (list) list.push(p);
          else this.#where.set(found, [p]);
        }
      }
    }
    const list = this.#where.get(tag)!;
    // The first appearance that starts after the opening tag ends.
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid]! < i + tag.length) lo = mid + 1;
      else hi = mid;
    }
    return lo < list.length ? list[lo]! + tag.length : -1;
  }
}

/** MySQL's unquoted names: ASCII letters, digits, _ and $, and every character from U+0080 on (its lexer reads them all as part of a name). */
const MYSQL_NAME_CHAR = /[A-Za-z0-9_$\u0080-\uffff]/;
/** The only characters MySQL skips as space: a no-break space, say, is part of a name there. */
const MYSQL_SPACE = /[ \t\n\v\f\r]/;

/** MySQL: a number that starts at i with digits or ".", as its lexer reads it: 12, 1.5, .5, 1.5e3. */
function mysqlNumberEnd(sql: string, i: number): number {
  let j = i;
  while (/[0-9]/.test(sql[j] ?? '')) j += 1;
  if (sql[j] === '.') {
    j += 1;
    while (/[0-9]/.test(sql[j] ?? '')) j += 1;
  }
  if (sql[j] !== 'e' && sql[j] !== 'E') return j;
  let k = j + 1;
  if (sql[k] === '+' || sql[k] === '-') k += 1;
  // MySQL refuses 1.5e with no digits after it; reading it some other way here could hide a keyword.
  if (!/[0-9]/.test(sql[k] ?? '')) throw refuse(`The number ${sql.slice(i, k + 1)} has no digits after its exponent (e).`);
  while (/[0-9]/.test(sql[k] ?? '')) k += 1;
  return k;
}

/**
 * MySQL: the token that starts at i with a name character, read as MySQL's
 * lexer reads it. Digits followed by name characters make a name (1AS,
 * 1WHERE, 0x1G), unless they make 1e5 (then a new token starts after the
 * exponent), 0x1F or 0b01 (lower-case x and b only); right after "name." the
 * whole run is a name, digits or not (db.1e5 is the table 1e5).
 */
function mysqlRun(sql: string, i: number, afterDot: boolean): { end: number; number: boolean } {
  let k = i;
  while (k < sql.length && MYSQL_NAME_CHAR.test(sql[k]!)) k += 1;
  if (afterDot || !/[0-9]/.test(sql[i]!)) return { end: k, number: false };
  let j = i;
  while (/[0-9]/.test(sql[j] ?? '')) j += 1;
  if (j === k) return { end: mysqlNumberEnd(sql, i), number: true };
  const c = sql[j]!;
  if (c === 'e' || c === 'E') {
    const sign = sql[j + 1] === '+' || sql[j + 1] === '-' ? 1 : 0;
    if (/[0-9]/.test(sql[j + 1 + sign] ?? '')) {
      let e = j + 1 + sign;
      while (/[0-9]/.test(sql[e] ?? '')) e += 1;
      return { end: e, number: true };
    }
  }
  if ((c === 'x' || c === 'b') && j === i + 1 && sql[i] === '0') {
    const digit = c === 'x' ? /[0-9A-Fa-f]/ : /[01]/;
    let e = j + 1;
    while (digit.test(sql[e] ?? '')) e += 1;
    if (e > j + 1 && !MYSQL_NAME_CHAR.test(sql[e] ?? ' ')) return { end: e, number: true };
  }
  return { end: k, number: false };
}

function numberEnd(sql: string, i: number): number {
  let j = i;
  const digits = (re: RegExp) => {
    while (j < sql.length && re.test(sql[j]!)) j += 1;
  };
  if (sql[i] === '0' && /[xX]/.test(sql[i + 1] ?? '')) {
    j = i + 2;
    digits(/[0-9A-Fa-f]/);
    if (sql[j] === '.') {
      j += 1;
      digits(/[0-9A-Fa-f]/);
    }
    if (/[pP]/.test(sql[j] ?? '')) {
      j += 1;
      if (/[+-]/.test(sql[j] ?? '')) j += 1;
      digits(/[0-9]/);
    }
    return j;
  }
  if (sql[i] === '0' && /[bB]/.test(sql[i + 1] ?? '') && /[01]/.test(sql[i + 2] ?? '')) {
    j = i + 2;
    digits(/[01]/);
    return j;
  }
  digits(/[0-9]/);
  if (sql[j] === '.') {
    j += 1;
    digits(/[0-9]/);
  }
  if (/[eE]/.test(sql[j] ?? '')) {
    j += 1;
    if (/[+-]/.test(sql[j] ?? '')) j += 1;
    digits(/[0-9]/);
  }
  return j;
}

/** The text inside quotes: a doubled quote is one quote; with backslash escapes, \x is x (approximately). */
function unquote(raw: string, quote: string, backslash: boolean): string {
  const inner = raw.slice(1, -1);
  let out = '';
  for (let k = 0; k < inner.length; k++) {
    const c = inner[k]!;
    if (backslash && c === '\\' && k + 1 < inner.length) {
      out += inner[k + 1];
      k += 1;
    } else if (c === quote && inner[k + 1] === quote) {
      out += quote;
      k += 1;
    } else out += c;
  }
  return out;
}

/**
 * The tokens of a query, without comments and spaces. ClickHouse's rules:
 * comments --, # and // to the end of the line, /* nested *\/; strings in
 * '…' (with \ escapes), ‘…’ and $tag$…$tag$; names in `…`, "…" and “…”.
 * DuckDB's and PostgreSQL's: comments -- and /* nested *\/; strings '…'
 * (backslashes as written, except in E'…') and $tag$…$tag$; names "…".
 * MySQL's: comments -- followed by a space, # and /* *\/ that do not nest;
 * strings '…' and "…" with \ escapes; names `…`.
 * BigQuery's (GoogleSQL): comments --, # and /* *\/ that do not nest;
 * strings '…' and "…" with \ escapes (none in r'…'), also tripled ('''…''');
 * names `…` with \ escapes, a path such as `dataset.table` read as its parts.
 * Snowflake's: comments --, // and /* *\/ that do not nest; strings '…' with
 * \ escapes or a doubled quote, and $$…$$; names "…". Stages (@name) are refused.
 * SQL Server's (T-SQL): comments -- and /* nested *\/; strings '…' (N'…'
 * too) without escapes; names […] and "…"; @@name are the
 * server's values. Variables (@name) and temporary tables (#name) are
 * refused: a query is one statement that reads the team's tables.
 */
function lex(sql: string, dialect: SqlDialect): Token[] {
  const ch = dialect === 'clickhouse';
  const my = dialect === 'mysql';
  const ts = dialect === 'tsql';
  const bq = dialect === 'bigquery';
  const sf = dialect === 'snowflake';
  const tokens: Token[] = [];
  const n = sql.length;
  const heredocs = new Heredocs(sql);
  let i = 0;
  const push = (kind: TokenKind, end: number, value?: string) => {
    const text = sql.slice(i, end);
    tokens.push({ kind, text, value: value ?? text, start: i, end });
    i = end;
  };
  while (i < n) {
    const c = sql[i]!;
    const d = sql[i + 1];
    if (c === '\0') throw refuse('The SQL contains a NUL character. Remove it and send the query again.');
    if (my ? MYSQL_SPACE.test(c) : /\s/.test(c)) {
      i += 1;
      continue;
    }
    // MySQL reads -- as a comment only before an ASCII space or control character; "--1" is minus minus one.
    if (my && c === '-' && d === '-' && i + 2 < n && !/[\u0000-\u0020]/.test(sql[i + 2]!)) {
      throw refuse('Write a space after -- to start a comment, or use /* … */.');
    }
    if ((c === '-' && d === '-') || ((ch || my || bq) && c === '#') || ((ch || sf) && c === '/' && d === '/')) {
      let j = sql.indexOf('\n', i);
      if (j < 0) j = n;
      const cr = sql.slice(i, j).indexOf('\r');
      if (cr >= 0 && i + cr < j - 1) {
        throw refuse('A comment in the SQL contains a carriage return (\\r) that does not end the line. Use \\n or \\r\\n line breaks.');
      }
      i = j;
      continue;
    }
    if (c === '/' && d === '*') {
      // MySQL runs what is inside /*! … */ (and /*M! … */ on MariaDB): it is code, not a comment.
      if (my && (sql[i + 2] === '!' || (sql[i + 2] === 'M' && sql[i + 3] === '!'))) {
        throw refuse('Comments that MySQL runs as code (/*! … */) are not allowed. Write the SQL itself.');
      }
      if (my || bq || sf) {
        // MySQL's and BigQuery's comments do not nest: the first */ ends them.
        const close = sql.indexOf('*/', i + 2);
        if (close < 0) throw refuse('A /* comment in the SQL is not closed with */.');
        i = close + 2;
        continue;
      }
      let depth = 1;
      let j = i + 2;
      while (j < n && depth > 0) {
        if (sql[j] === '/' && sql[j + 1] === '*') {
          depth += 1;
          j += 2;
        } else if (sql[j] === '*' && sql[j + 1] === '/') {
          depth -= 1;
          j += 2;
        } else j += 1;
      }
      if (depth > 0) throw refuse('A /* comment in the SQL is not closed with */.');
      i = j;
      continue;
    }
    if (ts && c === '#') {
      throw refuse('Temporary tables (#name) are not available: a query is one statement that reads the tables of the team\'s schemas.');
    }
    if (ts && c === '@') {
      // @@VERSION, @@SPID: the server's own values. A variable could only hold what another statement put there.
      if (d === '@') {
        let k = i + 2;
        while (k < n && /[A-Za-z0-9_]/.test(sql[k]!)) k += 1;
        push('word', k);
        continue;
      }
      throw refuse('Variables (@name) are not available: put values in parameters, written {name:Type}.');
    }
    if (ts && c === '[') {
      // [name], with ]] for a ] inside it.
      let j = i + 1;
      for (; j < n; j++) {
        if (sql[j] !== ']') continue;
        if (sql[j + 1] === ']') j += 1;
        else break;
      }
      if (j >= n) throw refuse('A name in the SQL is not closed: a ] is missing.');
      push('ident', j + 1, sql.slice(i + 1, j).replace(/]]/g, ']'));
      continue;
    }
    if (sf && c === '@') {
      // @stage, @~, @%table: files in a stage, outside the team's tables.
      throw refuse('Stages (@name) are not read: a query reads the tables of the team\'s schemas.');
    }
    if (bq && c === '@') {
      // @@project_id, @@dataset_id: the session's own values. Parameters are the platform's, written {name:Type}.
      if (d === '@') {
        let k = i + 2;
        while (k < n && /[A-Za-z0-9_]/.test(sql[k]!)) k += 1;
        push('word', k);
        continue;
      }
      throw refuse('Write values as parameters, {name:Type}: @name is not available.');
    }
    if (bq && (c === "'" || c === '"')) {
      // r'…' keeps backslashes; '''…''' may hold quotes and lines. A doubled quote is not an escape here: 'a''b' is two strings.
      const prev = tokens.at(-1);
      const raw = prev?.end === i && prev.kind === 'word' && /^(r|rb|br)$/i.test(prev.value);
      const close = sql.startsWith(c.repeat(3), i) ? c.repeat(3) : c;
      let j = i + close.length;
      while (j < n && !sql.startsWith(close, j)) j += !raw && sql[j] === '\\' ? 2 : 1;
      if (j >= n) throw refuse(`A string in the SQL is not closed: ${close} is missing.`);
      push('string', j + close.length, sql.slice(i + close.length, j));
      continue;
    }
    if (bq && c === '`') {
      // `dataset.table` is a path: its parts are read as names joined by dots, as BigQuery reads them.
      let j = i + 1;
      while (j < n && sql[j] !== '`') j += sql[j] === '\\' ? 2 : 1;
      if (j >= n) throw refuse('A name in the SQL is not closed: a ` is missing.');
      const inner = sql.slice(i + 1, j);
      if (/[\u0000-\u001f\\]/.test(inner)) throw refuse(`The quoted name ${inner.slice(0, 60)} contains a backslash or a control character. Write names without them.`);
      const end = j + 1;
      const parts = inner.split('.');
      if (parts.some((x) => !x)) throw refuse(`The quoted name \`${inner.slice(0, 60)}\` has an empty part.`);
      parts.forEach((value, k) => {
        if (k) tokens.push({ kind: 'symbol', text: '.', value: '.', start: i, end });
        tokens.push({ kind: 'ident', text: sql.slice(i, end), value, start: i, end });
      });
      i = end;
      continue;
    }
    if (c === "'" || (my && c === '"')) {
      // DuckDB and PostgreSQL read backslashes literally, except in E'…' strings; MySQL escapes with them. T-SQL never does.
      const prev = tokens.at(-1);
      const escapes = ch || my || sf || (!ts && prev?.end === i && prev.kind === 'word' && prev.value.toUpperCase() === 'E');
      const j = quotedEnd(sql, i, c, escapes);
      if (j < 0) throw refuse(`A string in the SQL is not closed: a quote (${c}) is missing.`);
      push('string', j, unquote(sql.slice(i, j), c, escapes));
      continue;
    }
    if (my && c === '`') {
      // MySQL's quoted names take no backslash escapes; a doubled ` is one.
      const j = quotedEnd(sql, i, c, false);
      if (j < 0) throw refuse('A name in the SQL is not closed: a ` is missing.');
      push('ident', j, unquote(sql.slice(i, j), c, false));
      continue;
    }
    if (c === '"' || (ch && c === '`')) {
      const j = quotedEnd(sql, i, c, ch);
      if (j < 0) throw refuse(`A name in the SQL is not closed: a ${c} is missing.`);
      const raw = sql.slice(i, j);
      // ClickHouse turns \x into other characters, and a line break in a name could pass for a new line of its parsed query.
      if (ch && /[\u0000-\u001f\\]/.test(raw)) {
        throw refuse(`The quoted name ${raw.slice(0, 60)} contains a backslash or a control character. Write names without them.`);
      }
      push('ident', j, unquote(raw, c, false));
      continue;
    }
    if (ch && (c === '‘' || c === '“')) {
      const close = c === '‘' ? '’' : '”';
      const j = sql.indexOf(close, i + 1);
      if (j < 0) throw refuse(`A ${c}…${close} quote in the SQL is not closed. Use plain quotes: '…' for text, \`…\` for names.`);
      const inner = sql.slice(i + 1, j);
      if (c === '“' && /[\u0000-\u001f]/.test(inner)) throw refuse('A quoted name in the SQL contains a control character. Write names without them.');
      push(c === '‘' ? 'string' : 'ident', j + 1, inner);
      continue;
    }
    if (my) {
      // Names and numbers as MySQL cuts them: "x AS" with a no-break space, 1AS, 1WHERE are names; .5FROM is .5 then FROM.
      const prev = tokens.at(-1);
      const wordBefore = prev?.kind === 'word' && prev.end === i;
      if (c === '.' && /[0-9]/.test(d ?? '') && !wordBefore) {
        push('number', mysqlNumberEnd(sql, i));
        continue;
      }
      if (MYSQL_NAME_CHAR.test(c)) {
        const name = tokens.at(-2);
        const afterDot = isSymbol(prev, '.') && prev!.end === i && name?.kind === 'word' && name.end === prev!.start;
        const run = mysqlRun(sql, i, afterDot);
        push(run.number ? 'number' : 'word', run.end);
        continue;
      }
    }
    if (c === '$') {
      // MySQL, SQL Server and BigQuery have no $tag$ strings: $name is a name there. Snowflake has $$…$$ only: $a$ is a variable and a dollar.
      const j = my || ts || bq || (sf && d !== '$') ? -1 : heredocs.end(i);
      if (j >= 0) {
        const tag = sql.indexOf('$', i + 1) - i + 1;
        push('string', j, sql.slice(i + tag, j - tag));
        continue;
      }
      if (d !== undefined && /[A-Za-z0-9_]/.test(d)) {
        let k = i + 1;
        while (k < n && WORD_CHAR.test(sql[k]!)) k += 1;
        push('word', k);
        continue;
      }
      push('symbol', i + 1);
      continue;
    }
    if (/[0-9]/.test(c)) {
      push('number', numberEnd(sql, i));
      continue;
    }
    if (ch ? WORD_START.test(c) : DUCK_WORD_START.test(c)) {
      let k = i + 1;
      while (k < n && (ch ? WORD_CHAR : DUCK_WORD_CHAR).test(sql[k]!)) k += 1;
      const text = sql.slice(i, k);
      push('word', k, text);
      continue;
    }
    const two = sql.slice(i, i + 2);
    if (TWO_CHAR_SYMBOLS.has(two)) {
      push('symbol', i + 2);
      continue;
    }
    // Code points outside the BMP come as two halves: keep them together.
    push('symbol', i + (c.codePointAt(0)! > 0xffff ? 2 : 1));
  }
  return tokens;
}

const isWord = (t: Token | undefined, ...words: string[]) => t?.kind === 'word' && words.includes(t.value.toUpperCase());
const isSymbol = (t: Token | undefined, s: string) => t?.kind === 'symbol' && t.text === s;
const isName = (t: Token | undefined): t is Token => t?.kind === 'word' || t?.kind === 'ident';
const upper = (t: Token | undefined) => (t?.kind === 'word' ? t.value.toUpperCase() : '');

// ---------------------------------------------------------------- parameter types

/** Value types, with the SQL names ClickHouse also takes for them (INT is Int32, TEXT is String, TIMESTAMP is DateTime…). */
const SIMPLE_VALUE_TYPES =
  /^(string|uuid|bool|boolean|date|date32|datetime|datetime64|float32|float64|u?int(8|16|32|64|128|256)|decimal(32|64|128|256)?|int|integer|bigint|smallint|tinyint|float|double|real|varchar|text|timestamp)$/;
const TIME_ZONE = "'[A-Za-z0-9_/+\\-]{1,64}'";

/**
 * Whether a {name:Type} placeholder carries a value. Parameters never carry
 * names (Identifier) or anything else ClickHouse would put into the query as code.
 */
export function isValueType(type: string): boolean {
  // The longest value type is far shorter, and wrappers nest a few deep at most: a longer or deeper type is not read.
  if (type.length > MAX_TYPE_LENGTH) return false;
  let t = type.replace(/\s+/g, '');
  for (let depth = 0; ; depth++) {
    const m = /^([A-Za-z][A-Za-z0-9]*)(?:\((.*)\))?$/.exec(t);
    if (!m) return false;
    const name = m[1]!.toLowerCase();
    const args = m[2];
    if (args !== undefined && (name === 'nullable' || name === 'lowcardinality' || name === 'array')) {
      if (depth >= MAX_TYPE_DEPTH) return false;
      t = args;
      continue;
    }
    return isLeafValueType(name, args);
  }
}

const MAX_TYPE_LENGTH = 200;
const MAX_TYPE_DEPTH = 4;

function isLeafValueType(name: string, args: string | undefined): boolean {
  if (args === undefined) return SIMPLE_VALUE_TYPES.test(name) && !/^decimal(32|64|128|256)$/.test(name);
  switch (name) {
    case 'fixedstring':
      return /^\d{1,5}$/.test(args);
    case 'decimal':
      return /^\d{1,2}(,\d{1,2})?$/.test(args);
    case 'decimal32':
    case 'decimal64':
    case 'decimal128':
    case 'decimal256':
      return /^\d{1,2}$/.test(args);
    case 'datetime':
      return new RegExp(`^${TIME_ZONE}$`).test(args);
    case 'datetime64':
      return new RegExp(`^\\d(,${TIME_ZONE})?$`).test(args);
    default:
      return false;
  }
}

interface Placeholder {
  name: string;
  type: string;
  /** Index of the first and last token of {name:Type}. */
  from: number;
  to: number;
  start: number;
  end: number;
}

/** Every {name:Type} in the tokens: a name, a colon, a type with balanced parentheses, a closing brace. */
function placeholderShapes(sql: string, tokens: Token[]): Placeholder[] {
  const out: Placeholder[] = [];
  for (let i = 0; i < tokens.length; i++) {
    if (!isSymbol(tokens[i], '{') || !isName(tokens[i + 1]) || !isSymbol(tokens[i + 2], ':')) continue;
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(tokens[i + 1]!.value)) continue;
    let depth = 0;
    let j = i + 3;
    for (; j < tokens.length; j++) {
      const t = tokens[j]!;
      if (isSymbol(t, '(')) depth += 1;
      else if (isSymbol(t, ')')) depth -= 1;
      else if (isSymbol(t, '{') || isSymbol(t, ';') || depth < 0) {
        j = tokens.length;
        break;
      } else if (isSymbol(t, '}') && depth === 0) break;
    }
    if (j >= tokens.length || j === i + 3) continue;
    const type = sql.slice(tokens[i + 2]!.end, tokens[j]!.start).trim();
    // A type starts with a letter: {a: 1} or {a: 'x'} is a DuckDB struct, not a parameter.
    if (!/^[A-Za-z]/.test(type)) continue;
    out.push({ name: tokens[i + 1]!.value, type, from: i, to: j, start: tokens[i]!.start, end: tokens[j]!.end });
  }
  return out;
}

/** Replaces each {name:Type} by one 'param' token. ClickHouse placeholders must carry values. */
function collapseParams(sql: string, tokens: Token[], strict: boolean): Token[] {
  const shapes = placeholderShapes(sql, tokens);
  if (!shapes.length) return tokens;
  const out: Token[] = [];
  let next = 0;
  for (const p of shapes) {
    if (strict && !isValueType(p.type)) {
      throw refuse(
        `The parameter {${p.name}:${p.type}} has the type ${p.type}. Parameters can only carry values (String, Int64, Float64, Decimal, Date, DateTime, Bool, UUID, or these in Nullable(…) or Array(…)), never the name of a table, column or database. Write names in the SQL itself.`,
      );
    }
    if (!isValueType(p.type)) continue;
    out.push(...tokens.slice(next, p.from));
    out.push({ kind: 'param', text: sql.slice(p.start, p.end), value: p.name, start: p.start, end: p.end, type: p.type });
    next = p.to + 1;
  }
  out.push(...tokens.slice(next));
  return out;
}

/** A saved dataset a query selects from, written {{dataset:name}}: where it is in the SQL. */
export interface DatasetRef {
  name: string;
  start: number;
  end: number;
}

/**
 * The saved datasets a query is built on, written {{dataset:name}} outside
 * strings and comments, read with the dialect's rules. The name is as written:
 * whoever expands it says when there is no such dataset.
 */
export function findDatasetRefs(sql: string, dialect: SqlDialect = 'clickhouse'): DatasetRef[] {
  const tokens = lex(sql, dialect);
  const out: DatasetRef[] = [];
  for (let i = 0; i + 6 < tokens.length; i++) {
    const [a, b, word, colon, name, c, d] = tokens.slice(i, i + 7);
    if (!isSymbol(a, '{') || !isSymbol(b, '{') || upper(word) !== 'DATASET' || !isSymbol(colon, ':') || !isName(name) || !isSymbol(c, '}') || !isSymbol(d, '}')) continue;
    out.push({ name: name.kind === 'word' ? name.text : name.value, start: a!.start, end: d!.end });
    i += 6;
  }
  return out;
}

/** An argument of an application's tool read as a table: a value as written, or a parameter of the dataset. */
export type AppArg = { value: string | number | boolean | null } | { param: string; type: string };

/** A tool of one of the team's applications a query reads as a table: {{app:application.tool(argument = value, …)}}. */
export interface AppRef {
  app: string;
  tool: string;
  args: Record<string, AppArg>;
  start: number;
  end: number;
}

const APP_REF_HELP = 'Write {{app:application.tool}}, or {{app:application.tool(argument = value, other = {parameter:Type})}} with values as texts in quotes, numbers, true, false or null.';

/** The application, tool and arguments of a reference, as written between "{{app:" and "}}". */
function parseAppCall(text: string): Omit<AppRef, 'start' | 'end'> {
  const bad = (why: string) =>
    new UserError(`The reference {{app:${text.trim().slice(0, 120)}}} cannot be read: ${why} ${APP_REF_HELP}`, 'invalid', 'dataset.app_ref', { p1: text.trim().slice(0, 120), p2: why });
  const m = /^\s*([a-z][a-z0-9_]*)\.([A-Za-z0-9_.-]+)\s*(?:\(([\s\S]*)\))?\s*$/.exec(text);
  if (!m) throw bad('it names no application and tool.');
  const args: Record<string, AppArg> = {};
  const body = m[3] ?? '';
  const n = body.length;
  let i = 0;
  const skip = () => {
    while (i < n && /\s/.test(body[i]!)) i++;
  };
  skip();
  while (i < n) {
    const name = /^[A-Za-z_][A-Za-z0-9_]*/.exec(body.slice(i))?.[0];
    if (!name) throw bad('an argument has no name.');
    if (Object.hasOwn(args, name)) throw bad(`the argument ${name} is given twice.`);
    i += name.length;
    skip();
    if (body[i] !== '=') throw bad(`write ${name} = value.`);
    i += 1;
    skip();
    if (body[i] === "'") {
      let j = i + 1;
      let s = '';
      for (; j < n; j++) {
        if (body[j] !== "'") s += body[j];
        else if (body[j + 1] === "'") {
          s += "'";
          j += 1;
        } else break;
      }
      if (j >= n) throw bad(`the text of ${name} is not closed.`);
      args[name] = { value: s };
      i = j + 1;
    } else if (body[i] === '{') {
      const p = /^\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*:\s*([A-Za-z][^{}]*?)\s*\}/.exec(body.slice(i));
      if (!p) throw bad(`the parameter of ${name} is not written {name:Type}.`);
      args[name] = { param: p[1]!, type: p[2]! };
      i += p[0].length;
    } else {
      const lit = /^(-?\d+(?:\.\d+)?|true|false|null)(?![A-Za-z0-9_])/i.exec(body.slice(i));
      if (!lit) throw bad(`the value of ${name} is not a text in quotes, a number, true, false, null or a parameter.`);
      const w = lit[1]!.toLowerCase();
      args[name] = { value: w === 'true' ? true : w === 'false' ? false : w === 'null' ? null : Number(lit[1]) };
      i += lit[0].length;
    }
    skip();
    if (i < n) {
      if (body[i] !== ',') throw bad('separate the arguments with commas.');
      i += 1;
      skip();
    }
  }
  return { app: m[1]!, tool: m[2]!, args };
}

/**
 * The tools of the team's applications a query reads as tables, written
 * {{app:application.tool(…)}} outside strings and comments. Whether the
 * application and tool exist, and may be read, is said by whoever runs it.
 */
export function findAppRefs(sql: string, dialect: SqlDialect = 'duckdb'): AppRef[] {
  const tokens = lex(sql, dialect);
  const out: AppRef[] = [];
  for (let i = 0; i + 3 < tokens.length; i++) {
    const [a, b, word, colon] = tokens.slice(i, i + 4);
    if (!isSymbol(a, '{') || !isSymbol(b, '{') || upper(word) !== 'APP' || !isSymbol(colon, ':')) continue;
    let depth = 0;
    let j = i + 4;
    for (; j + 1 < tokens.length; j++) {
      const t = tokens[j]!;
      if (isSymbol(t, '(')) depth += 1;
      else if (isSymbol(t, ')')) depth -= 1;
      else if (depth === 0 && isSymbol(t, '}') && isSymbol(tokens[j + 1], '}')) break;
    }
    if (j + 1 >= tokens.length) throw new UserError(`A reference to an application is not closed with }}. ${APP_REF_HELP}`, 'invalid', 'dataset.app_ref_open');
    out.push({ ...parseAppCall(sql.slice(colon!.end, tokens[j]!.start)), start: a!.start, end: tokens[j + 1]!.end });
    i = j + 1;
  }
  return out;
}

/**
 * Query parameters written as {name:Type} that carry a value, outside strings
 * and comments, read with the dialect's rules. A struct literal such as
 * DuckDB's {a: 1} is not one.
 */
export function findPlaceholders(sql: string, dialect: SqlDialect = 'clickhouse'): Map<string, string> {
  const found = new Map<string, string>();
  for (const p of placeholderShapes(sql, lex(sql, dialect))) {
    if (isValueType(p.type) && !found.has(p.name)) found.set(p.name, p.type);
  }
  return found;
}

/** {name:Type} placeholders whose type is not a value type, such as {t:Identifier}. */
export function findNameParameters(sql: string, dialect: SqlDialect = 'clickhouse'): { name: string; type: string }[] {
  return placeholderShapes(sql, lex(sql, dialect))
    .filter((p) => !isValueType(p.type))
    .map(({ name, type }) => ({ name, type }));
}

/**
 * The SQL with each {name:Type} that carries a value replaced, for connectors
 * that bind parameters their own way (DuckDB). Text in strings and comments
 * is left alone.
 */
export function replacePlaceholders(sql: string, dialect: SqlDialect, replace: (name: string, type: string) => string): string {
  let out = '';
  let at = 0;
  for (const p of placeholderShapes(sql, lex(sql, dialect))) {
    if (!isValueType(p.type)) continue;
    out += sql.slice(at, p.start) + replace(p.name, p.type);
    at = p.end;
  }
  return out + sql.slice(at);
}

// ---------------------------------------------------------------- read-only checks

function databaseList(databases: readonly string[]): string {
  return databases.map((d) => `"${d}"`).join(', ') || '(none)';
}

function notTeamDatabase(db: string, databases: readonly string[]): UserError {
  return refuse(`This team can only read the databases ${databaseList(databases)}. "${db}" is not one of them.`);
}

/** A table named database.table: the database must be one of the team's, or a system table that only makes rows. */
function checkTable(db: string, table: string, databases: readonly string[], rules: Rules = CLICKHOUSE_RULES): void {
  const lower = db.toLowerCase();
  if (rules.systemDatabases.has(lower)) {
    if (lower === 'system' && rules.systemTables.has(table)) return;
    throw refuse(`Reading ${db}.${table} is not allowed. Use the list_tables and describe_table tools to explore the schema.`);
  }
  if (!databases.includes(db)) throw notTeamDatabase(db, databases);
}

/** A name written as 'database.name' in a string, as dictGet and joinGet take it. */
function splitQualified(text: string): string[] | null {
  if (/[`"\\\s]/.test(text) || !text) return null;
  const parts = text.split('.');
  return parts.length <= 2 && parts.every(Boolean) ? parts : null;
}

/** Leading "(" and a trailing ";" are fine; any other ";" starts a second statement. */
function prepare(sql: string, dialect: SqlDialect): { text: string; tokens: Token[] } {
  let text = sql.trim();
  if (!text) throw refuse('The SQL is empty.');
  let tokens = lex(text, dialect);
  const last = tokens.at(-1);
  if (isSymbol(last, ';')) {
    text = (text.slice(0, last!.start) + text.slice(last!.end)).trim();
    tokens = lex(text, dialect);
  }
  if (!tokens.length) throw refuse('The SQL is empty: it only has comments.');
  if (tokens.some((t) => isSymbol(t, ';'))) throw refuse('Send one statement at a time: remove the ";" between statements.');
  return { text, tokens };
}

interface Frame {
  /** The function whose parentheses these are (upper case), or '' for a subquery or a group. */
  fn: string;
  /** FROM words seen directly inside. */
  froms: number;
  select: boolean;
  /** Inside a list of tables after FROM or JOIN, where a comma starts another table. */
  tables: boolean;
  /** A SAMPLE clause of the last table, whose OFFSET does not end the list. */
  sampled?: boolean;
  /** These parentheses are a table (a subquery, joined tables, a table function's arguments): an alias may follow. */
  table: boolean;
  /** Names and aliases of the tables read directly inside. */
  aliases: Set<string>;
  parent: Frame | undefined;
}

/** Words ClickHouse never takes as an alias written without AS. */
const NOT_ALIAS = new Set([
  'ALL', 'ANTI', 'ANY', 'ARRAY', 'AS', 'ASOF', 'BETWEEN', 'CROSS', 'FINAL', 'FORMAT', 'FROM', 'FULL', 'GLOBAL', 'GROUP', 'HAVING',
  'ILIKE', 'INNER', 'INTO', 'JOIN', 'LEFT', 'LIKE', 'LIMIT', 'NOT', 'OFFSET', 'ON', 'ONLY', 'ORDER', 'PREWHERE', 'RIGHT', 'SAMPLE',
  'SEMI', 'SETTINGS', 'UNION', 'USING', 'WHERE', 'WINDOW', 'QUALIFY', 'WITH', 'INTERSECT', 'EXCEPT', 'PASTE', 'LOCAL', 'NATURAL', 'OUTER',
]);

/**
 * What the table check knows of a database's language: how a statement may
 * start, which databases are its catalog, which table functions only make
 * rows, which functions reach outside the connection, and the words around
 * tables. ClickHouse's are the ones the check was written for.
 */
interface Rules {
  start: ReadonlySet<string>;
  /** The statements allowed, for the message that refuses another. */
  startList: string;
  systemDatabases: ReadonlySet<string>;
  /** Tables of the system database that only make rows (ClickHouse's system.one). */
  systemTables: ReadonlySet<string>;
  tableFunctions: ReadonlySet<string>;
  tableFunctionList: string;
  externalFn: RegExp;
  /** Functions whose first argument names a dictionary or a table (ClickHouse's dictGet). */
  namedObjectFn: RegExp | null;
  notAlias: ReadonlySet<string>;
  endOfTables: ReadonlySet<string>;
  /** Words written before a table without being one: PostgreSQL's LATERAL and ONLY. */
  beforeTable: ReadonlySet<string>;
  /** Words that join tables as JOIN does: MySQL's STRAIGHT_JOIN. */
  joins: ReadonlySet<string>;
  /** ClickHouse's SHOW, DESCRIBE, EXISTS and EXPLAIN, and its SETTINGS clause. */
  clickhouse: boolean;
  /** Unqualified table names with this beginning are the catalog's (PostgreSQL's pg_ views reached through the search path). */
  catalogPrefix?: string;
  /** A function named database.function must be in one of these databases, or the team's. */
  functionSchemas?: ReadonlySet<string>;
  /** SQL Server: FOR ends the tables only before XML, JSON or BROWSE (FOR SYSTEM_TIME belongs to the table before it). */
  tsql?: boolean;
  /**
   * A table without its database is refused unless the query names it in
   * WITH (SQL Server would look in the login's default schema, BigQuery has
   * none), and names of more than two parts (another database, a linked
   * server, another project) are refused: container is what the dialect
   * calls the team's databases, elsewhere says what is not read.
   */
  qualify?: { container: string; elsewhere: string };
  /** Calls written a.b.c(…) are refused, unless their first part is one of these (BigQuery's SAFE.NET.HOST). */
  chains?: ReadonlySet<string>;
  /**
   * Words a table (or a model) follows anywhere in a query, not only after
   * FROM: TABLE db.t is a whole query in PostgreSQL and MySQL, and may stand
   * in a subquery, a UNION or after IN; BigQuery passes TABLE db.t and
   * MODEL db.m to functions.
   */
  tableWords?: ReadonlySet<string>;
  /** MySQL: index hints (USE INDEX FOR ORDER BY (…)) and FOR SYSTEM_TIME belong to the table before them. */
  mysql?: boolean;
  /** Snowflake: TABLE(…) holds a table function's call, never a table's name in a string or a variable. */
  tableHoldsCall?: boolean;
  /**
   * BigQuery reads a dash in a table's path as part of the name, a project's above all (my-project.dataset.t):
   * one after a table's name is refused, to be written in backticks, where the path is read whole and checked.
   */
  dashedPaths?: boolean;
}

const CLICKHOUSE_RULES: Rules = {
  start: ALLOWED_START,
  startList: 'SELECT, WITH, SHOW, DESCRIBE, EXPLAIN',
  systemDatabases: SYSTEM_DATABASES,
  systemTables: SYSTEM_TABLES,
  tableFunctions: TABLE_FUNCTIONS,
  tableFunctionList: 'numbers, zeros, generateSeries, values, view',
  externalFn: EXTERNAL_FN,
  namedObjectFn: NAMED_OBJECT_FN,
  notAlias: NOT_ALIAS,
  endOfTables: END_OF_TABLES,
  beforeTable: new Set(),
  joins: new Set(['JOIN']),
  clickhouse: true,
};

/** Words that never alias a table without AS in PostgreSQL and MySQL. */
const SQL_NOT_ALIAS = new Set([
  'ALL', 'AS', 'CROSS', 'EXCEPT', 'FETCH', 'FOR', 'FORCE', 'FROM', 'FULL', 'GROUP', 'HAVING', 'IGNORE', 'INNER', 'INTERSECT', 'INTO', 'JOIN',
  'LATERAL', 'LEFT', 'LIMIT', 'LOCK', 'NATURAL', 'NOT', 'OFFSET', 'ON', 'ORDER', 'OUTER', 'PARTITION', 'RETURNING', 'RIGHT', 'STRAIGHT_JOIN',
  'TABLESAMPLE', 'UNION', 'USE', 'USING', 'WHERE', 'WINDOW', 'WITH',
]);
const SQL_END_OF_TABLES = new Set(['WHERE', 'GROUP', 'ORDER', 'HAVING', 'LIMIT', 'OFFSET', 'UNION', 'EXCEPT', 'INTERSECT', 'WINDOW', 'FETCH', 'FOR', 'INTO', 'QUALIFY', 'LOCK']);

/**
 * PostgreSQL: one SELECT, WITH or VALUES, tables in the team's schemas (and
 * the catalog never), set-returning functions that work on values, and none
 * of the functions that read files, other servers or run SQL written in a
 * string (query_to_xml), or change settings.
 */
const POSTGRES_RULES: Rules = {
  start: new Set(['SELECT', 'WITH', 'VALUES']),
  startList: 'SELECT, WITH, VALUES',
  systemDatabases: new Set(['pg_catalog', 'information_schema', 'pg_toast']),
  systemTables: new Set(),
  tableFunctions: new Set([
    'generate_series', 'generate_subscripts', 'unnest', 'regexp_matches', 'regexp_split_to_table', 'string_to_table',
    'json_each', 'json_each_text', 'jsonb_each', 'jsonb_each_text', 'json_array_elements', 'json_array_elements_text',
    'jsonb_array_elements', 'jsonb_array_elements_text', 'json_to_record', 'json_to_recordset', 'jsonb_to_record', 'jsonb_to_recordset',
    'json_object_keys', 'jsonb_object_keys', 'jsonb_path_query', 'values',
  ]),
  tableFunctionList: 'generate_series, unnest, regexp_split_to_table, json(b)_each, json(b)_array_elements, json(b)_to_recordset, VALUES',
  // Besides reaching files and other servers: running SQL written in a string (query_to_xml, ts_stat,
  // ts_rewrite, xpath_table), reading the code of other schemas' views and functions (pg_get_…def),
  // other sessions' activity, and locks or messages that outlast the query.
  externalFn:
    /^(dblink\w*|pg_read_\w+|pg_ls_\w+|pg_stat_file|pg_file_\w+|pg_logdir_ls|lo_\w+|set_config|query_to_xml\w*|table_to_xml\w*|schema_to_xml\w*|database_to_xml\w*|cursor_to_xml\w*|ts_stat|ts_rewrite|xpath_table|pg_get_\w*def|pg_stat_get_\w+|pg_advisory_\w+|pg_try_advisory_\w+|pg_notify|pg_terminate_backend|pg_cancel_backend|pg_reload_conf|pg_rotate_logfile|pg_switch_wal|pg_promote|pg_import_system_collations|pg_create_\w+|pg_drop_\w+|pg_replication_\w+|txid_current|pg_current_xact_id|nextval|setval)$/,
  namedObjectFn: null,
  notAlias: SQL_NOT_ALIAS,
  endOfTables: SQL_END_OF_TABLES,
  beforeTable: new Set(['LATERAL', 'ONLY']),
  joins: new Set(['JOIN']),
  clickhouse: false,
  catalogPrefix: 'pg_',
  functionSchemas: new Set(['pg_catalog']),
  tableWords: new Set(['TABLE']),
};

/**
 * MySQL and MariaDB: one SELECT or WITH, tables in the team's databases (the
 * catalogs never), JSON_TABLE as the only table function, no LOAD_FILE, and
 * functions of the team's databases only.
 */
const MYSQL_RULES: Rules = {
  start: new Set(['SELECT', 'WITH']),
  startList: 'SELECT, WITH',
  systemDatabases: new Set(['information_schema', 'mysql', 'performance_schema', 'sys']),
  systemTables: new Set(),
  tableFunctions: new Set(['json_table']),
  tableFunctionList: 'JSON_TABLE',
  externalFn: /^(load_file|sys_exec|sys_eval|sys_get|sys_set|lib_mysqludf_\w+|get_lock|release_lock|release_all_locks|is_used_lock|is_free_lock|master_pos_wait|source_pos_wait)$/,
  namedObjectFn: null,
  notAlias: SQL_NOT_ALIAS,
  endOfTables: SQL_END_OF_TABLES,
  beforeTable: new Set(['LATERAL']),
  joins: new Set(['JOIN', 'STRAIGHT_JOIN']),
  clickhouse: false,
  functionSchemas: new Set(),
  tableWords: new Set(['TABLE']),
  mysql: true,
};

/**
 * SQL Server (T-SQL): one SELECT or WITH, tables of the team's schemas named
 * with their schema (the catalog never), table constructors and functions
 * that work on values, no functions that reach other servers or files, and
 * functions of the team's schemas only. The team's "databases" are schemas of
 * the connection's one database: names of three parts (another database) or
 * four (a linked server) are refused.
 */
const TSQL_RULES: Rules = {
  start: new Set(['SELECT', 'WITH']),
  startList: 'SELECT, WITH',
  systemDatabases: new Set(['sys', 'information_schema']),
  systemTables: new Set(),
  tableFunctions: new Set(['openjson', 'string_split', 'generate_series', 'values']),
  tableFunctionList: 'OPENJSON, STRING_SPLIT, GENERATE_SERIES, VALUES',
  externalFn:
    /^(openrowset|opendatasource|openquery|openxml|fn_get_audit_file|fn_xe_file_target_read_file|fn_trace_gettable|fn_dblog|fn_dump_dblog|fn_virtualfilestats|fn_get_sql|object_definition|xp_\w+|sp_\w+)$/,
  namedObjectFn: null,
  notAlias: new Set([...SQL_NOT_ALIAS, 'APPLY', 'PIVOT', 'UNPIVOT', 'OPTION']),
  endOfTables: new Set([...SQL_END_OF_TABLES].filter((w) => w !== 'FOR')),
  beforeTable: new Set(),
  joins: new Set(['JOIN', 'APPLY']),
  clickhouse: false,
  functionSchemas: new Set(),
  tsql: true,
  qualify: { container: 'schema', elsewhere: "in the connection's database (other databases and linked servers are not read)" },
  chains: new Set(),
};

/**
 * Snowflake: one SELECT or WITH, tables of the team's schemas named
 * schema.table in the connection's database (another database, the shared
 * SNOWFLAKE database and INFORMATION_SCHEMA never), table functions that work
 * on values (FLATTEN, GENERATOR, SPLIT_TO_TABLE, in TABLE(…) or LATERAL), and
 * none of the functions that read other queries' results, the account's
 * history, stages or the system (RESULT_SCAN, QUERY_HISTORY, SYSTEM$…).
 */
const SNOWFLAKE_RULES: Rules = {
  start: new Set(['SELECT', 'WITH']),
  startList: 'SELECT, WITH',
  systemDatabases: new Set(['information_schema', 'account_usage', 'snowflake']),
  systemTables: new Set(),
  tableFunctions: new Set(['table', 'flatten', 'generator', 'split_to_table', 'strtok_split_to_table', 'values']),
  tableFunctionList: 'FLATTEN, GENERATOR, SPLIT_TO_TABLE (alone, in TABLE(…) or after LATERAL)',
  externalFn:
    /^(result_scan|\w*_history|query_acceleration_\w+|stage_\w+|system\$\w+|get_ddl|get_presigned_url|build_\w*_url|get_stage_location|get_relative_path|get_absolute_path|infer_schema|validate\w*|get_query_operator_stats|policy_references|tag_references\w*|external_table_\w+|current_ip_address|identifier)$/,
  namedObjectFn: null,
  notAlias: new Set([...SQL_NOT_ALIAS, 'QUALIFY', 'SAMPLE', 'TABLESAMPLE', 'AT', 'BEFORE', 'CHANGES', 'MATCH_RECOGNIZE', 'PIVOT', 'UNPIVOT', 'START', 'CONNECT']),
  endOfTables: SQL_END_OF_TABLES,
  beforeTable: new Set(['LATERAL']),
  joins: new Set(['JOIN']),
  clickhouse: false,
  functionSchemas: new Set(),
  qualify: { container: 'schema', elsewhere: "in the connection's database (other databases are not read)" },
  chains: new Set(),
  tableWords: new Set(['TABLE']),
  tableHoldsCall: true,
};

/**
 * BigQuery (GoogleSQL): one SELECT or WITH, tables of the team's datasets
 * named dataset.table in the connection's project (another project, a region's
 * INFORMATION_SCHEMA and EXTERNAL_QUERY never), UNNEST as the only table
 * function, and functions of the team's datasets or BigQuery's own namespaces
 * (SAFE., NET., HLL_COUNT.…).
 */
const BIGQUERY_RULES: Rules = {
  start: new Set(['SELECT', 'WITH']),
  startList: 'SELECT, WITH',
  systemDatabases: new Set(['information_schema']),
  systemTables: new Set(),
  tableFunctions: new Set(['unnest']),
  tableFunctionList: 'UNNEST',
  externalFn: /^(external_query|external_object_transform)$/,
  namedObjectFn: null,
  notAlias: new Set([...SQL_NOT_ALIAS, 'QUALIFY', 'PIVOT', 'UNPIVOT', 'TABLESAMPLE']),
  // FOR SYSTEM_TIME AS OF belongs to the table before it: a comma after it adds another table.
  endOfTables: new Set([...SQL_END_OF_TABLES].filter((w) => w !== 'FOR')),
  beforeTable: new Set(),
  joins: new Set(['JOIN']),
  clickhouse: false,
  functionSchemas: new Set(['safe', 'net', 'hll_count', 'kll_quantiles', 'keys', 'aead', 'deterministic_aead', 'ml']),
  qualify: { container: 'dataset', elsewhere: "in the connection's project (other projects are not read)" },
  chains: new Set(['safe']),
  tableWords: new Set(['TABLE', 'MODEL']),
  dashedPaths: true,
};

class ClickHouseCheck {
  readonly #t: Token[];
  readonly #databases: readonly string[];
  readonly #r: Rules;
  readonly #tablePositions = new Set<number>();
  /** Opening parentheses that belong to a table. */
  readonly #tableParens = new Set<number>();
  /** Opening parentheses that hold tables, not a subquery: (a JOIN b ON …), MySQL's (a, b). */
  readonly #tableLists = new Set<number>();
  /** Tokens where a merge() read as a table starts, its databases checked. */
  readonly #merges = new Set<number>();
  /** "IN x.y": a table, unless x names a table of the query in scope (then y is its column). */
  readonly #inNames: { db: string; table: string; frame: Frame }[] = [];
  /** SQL Server, BigQuery, Snowflake: the names each WITH gives, in lower case, and the tokens where they are seen (a name without a schema may be one of them). */
  readonly #ctes: { name: string; from: number; to: number }[] = [];
  /** MySQL: where the index hint being read ends (its parenthesis). */
  #hintEnd = -1;

  constructor(tokens: Token[], databases: readonly string[], rules: Rules = CLICKHOUSE_RULES) {
    this.#t = tokens;
    this.#databases = databases;
    this.#r = rules;
  }

  run(): void {
    this.#statement();
    this.#walk();
    for (const { db, table, frame } of this.#inNames) {
      if (!this.#r.systemDatabases.has(db.toLowerCase()) && !this.#databases.includes(db)) {
        let scope: Frame | undefined = frame;
        while (scope && !scope.aliases.has(db)) scope = scope.parent;
        if (scope && this.#r.clickhouse) throw inAliasRefusal(`${db}.${table}`);
        if (scope) continue;
      }
      checkTable(db, table, this.#databases, this.#r);
    }
  }

  /**
   * MySQL: whether token i is a word of an index hint, USE|IGNORE|FORCE
   * INDEX|KEY [FOR JOIN|ORDER BY|GROUP BY] (…), which belongs to the table
   * before it: its FOR, ORDER and GROUP end no list of tables, so
   * "FROM t IGNORE INDEX FOR ORDER BY (x), db.u" still checks db.u.
   */
  #inIndexHint(i: number): boolean {
    if (!this.#r.mysql) return false;
    if (i < this.#hintEnd) return true;
    const t = this.#t;
    if (!isWord(t[i], 'USE', 'IGNORE', 'FORCE') || !isWord(t[i + 1], 'INDEX', 'KEY')) return false;
    let k = i + 2;
    if (isWord(t[k], 'FOR')) {
      if (isWord(t[k + 1], 'JOIN')) k += 2;
      else if (isWord(t[k + 1], 'ORDER', 'GROUP') && isWord(t[k + 2], 'BY')) k += 3;
      else return false;
    }
    if (!isSymbol(t[k], '(')) return false;
    this.#hintEnd = k;
    return true;
  }

  /** The alias after a table that ends before token k, recorded in the frame that reads it. */
  #alias(k: number, frame: Frame | undefined): void {
    if (!frame) return;
    const t = this.#t;
    const a = isWord(t[k], 'AS') ? t[k + 1] : t[k];
    if (a && (a.kind === 'ident' || (a.kind === 'word' && (isWord(t[k], 'AS') || !this.#r.notAlias.has(upper(a)))))) frame.aliases.add(a.value);
  }

  #mustBeTeamDatabase(t: Token | undefined): void {
    if (!t) return;
    if (t.kind === 'param') throw refuse('A database cannot come from a parameter. Write its name in the SQL.');
    if (!isName(t)) return;
    const db = t.value;
    if (this.#r.systemDatabases.has(db.toLowerCase())) throw refuse(`Reading ${db} is not allowed. Use the list_tables and describe_table tools to explore the schema.`);
    if (!this.#databases.includes(db)) throw notTeamDatabase(db, this.#databases);
  }

  /** The kind of statement, and the places where SHOW, DESCRIBE and EXISTS name a database or a table. */
  #statement(): void {
    const t = this.#t;
    let s = 0;
    while (isSymbol(t[s], '(')) s += 1;
    const first = t[s];
    const word = upper(first);
    if (!this.#r.start.has(word)) {
      throw refuse(`Only read queries are allowed (${this.#r.startList}). This one starts with "${first?.text.slice(0, 20) ?? ''}".`);
    }
    if (this.#r.clickhouse) this.#statementAt(s);
    if (this.#r.qualify) {
      for (let w = 0; w < t.length; w++) if (isWord(t[w], 'WITH')) this.#withNames(w);
    }
  }

  /** Whether a name without a schema at token `at` is one a WITH around it gives. */
  #isCte(name: string, at: number): boolean {
    const lower = name.toLowerCase();
    return this.#ctes.some((c) => c.name === lower && at > c.from && at < c.to);
  }

  /** Index after the parenthesis that closes the one at `open`. */
  #closing(open: number): number {
    const t = this.#t;
    let depth = 0;
    for (let k = open; k < t.length; k++) {
      if (isSymbol(t[k], '(')) depth += 1;
      else if (isSymbol(t[k], ')') && --depth === 0) return k + 1;
    }
    return t.length;
  }

  /**
   * The names a WITH gives: WITH [RECURSIVE] a [(columns)] AS (…), b AS (…), at the start of the
   * query or of a subquery. They are seen from the WITH to the end of the parenthesis around it.
   */
  #withNames(s: number): void {
    const t = this.#t;
    let open = -1;
    for (let depth = 0, k = s - 1; k >= 0; k--) {
      if (isSymbol(t[k], ')')) depth += 1;
      else if (isSymbol(t[k], '(') && depth-- === 0) {
        open = k;
        break;
      }
    }
    const to = open < 0 ? t.length : this.#closing(open) - 1;
    let k = s + 1;
    if (isWord(t[k], 'XMLNAMESPACES') && isSymbol(t[k + 1], '(')) {
      k = this.#closing(k + 1);
      if (!isSymbol(t[k], ',')) return;
      k += 1;
    }
    if (isWord(t[k], 'RECURSIVE') && isName(t[k + 1]) && !isWord(t[k + 1], 'AS')) k += 1;
    while (isName(t[k])) {
      const name = t[k]!.value.toLowerCase();
      k += 1;
      if (isSymbol(t[k], '(')) k = this.#closing(k);
      // Only a name followed by AS (…) is one: TOP 1 WITH TIES, WITH (NOLOCK) and UNNEST(…) WITH OFFSET give none.
      if (!isWord(t[k], 'AS') || !isSymbol(t[k + 1], '(')) return;
      this.#ctes.push({ name, from: s, to });
      k = this.#closing(k + 1);
      if (!isSymbol(t[k], ',')) return;
      k += 1;
    }
  }

  #statementAt(s: number): void {
    const t = this.#t;
    switch (upper(t[s])) {
      case 'SHOW':
        this.#show(s + 1);
        return;
      case 'DESCRIBE':
      case 'DESC': {
        const k = isWord(t[s + 1], 'TABLE') ? s + 2 : s + 1;
        this.#tablePositions.add(k);
        return;
      }
      case 'EXISTS': {
        let k = s + 1;
        if (isWord(t[k], 'TEMPORARY')) k += 1;
        if (isWord(t[k], 'DATABASE')) {
          this.#mustBeTeamDatabase(t[k + 1]);
          return;
        }
        if (isWord(t[k], 'TABLE', 'VIEW', 'DICTIONARY')) k += 1;
        this.#tablePositions.add(k);
        return;
      }
      case 'EXPLAIN': {
        let k = s + 1;
        while (isWord(t[k], 'AST', 'SYNTAX', 'QUERY', 'TREE', 'PLAN', 'PIPELINE', 'ESTIMATE', 'TABLE', 'OVERRIDE', 'CURRENT', 'TRANSACTION')) k += 1;
        // EXPLAIN's own options: name = value, …
        while (isName(t[k]) && isSymbol(t[k + 1], '=')) {
          k += 3;
          if (isSymbol(t[k], ',')) k += 1;
        }
        while (isSymbol(t[k], '(')) k += 1;
        if (!t[k]) return;
        const inner = upper(t[k]);
        if (inner === 'SELECT' || inner === 'WITH') return;
        if (inner === 'SHOW' || inner === 'DESCRIBE' || inner === 'DESC' || inner === 'EXISTS') {
          this.#statementAt(k);
          return;
        }
        throw refuse('EXPLAIN only explains read queries (SELECT, WITH, SHOW, DESCRIBE).');
      }
    }
  }

  #show(k: number): void {
    const t = this.#t;
    while (isWord(t[k], 'FULL', 'EXTENDED')) k += 1;
    const what = upper(t[k]);
    if (what === 'TABLES') {
      if (isWord(t[k + 1], 'FROM', 'IN')) this.#mustBeTeamDatabase(t[k + 2]);
      return;
    }
    if (['COLUMNS', 'FIELDS', 'INDEX', 'INDEXES', 'INDICES', 'KEYS'].includes(what)) {
      if (!isWord(t[k + 1], 'FROM', 'IN')) return;
      const end = this.#tableAt(k + 2);
      if (isWord(t[end], 'FROM', 'IN')) this.#mustBeTeamDatabase(t[end + 1]);
      return;
    }
    if (what === 'CREATE') {
      let j = k + 1;
      if (isWord(t[j], 'TEMPORARY')) j += 1;
      if (isWord(t[j], 'DATABASE')) {
        this.#mustBeTeamDatabase(t[j + 1]);
        return;
      }
      if (isWord(t[j], 'TABLE', 'VIEW', 'DICTIONARY')) j += 1;
      // SHOW CREATE USER (ROLE, QUOTA…) with no name shows the current one's: it is not a table (a table named so is quoted).
      else if (!(isName(t[j]) && (t[j + 1] === undefined || isSymbol(t[j + 1], '.'))) || (isWord(t[j], ...ACCESS_ENTITY_WORDS) && !isSymbol(t[j + 1], '.'))) {
        throw refuse('Only SHOW CREATE TABLE, VIEW or DICTIONARY is allowed.');
      }
      this.#tablePositions.add(j);
      return;
    }
    if (what === 'DATABASES') {
      throw refuse(`SHOW DATABASES is not allowed: this team reads the databases ${databaseList(this.#databases)}. Use list_tables to see their tables.`);
    }
    throw refuse('Only SHOW TABLES, SHOW COLUMNS and SHOW CREATE TABLE are allowed. To explore the data use list_tables and describe_table.');
  }

  /**
   * A table where the query reads one: a name, database.name, a table
   * function from the allowed list, or parentheses (a subquery or joined
   * tables). Returns the index after it.
   */
  #tableAt(j: number, frame?: Frame): number {
    const t = this.#t;
    // LATERAL (SELECT …), ONLY t: the table comes after the word.
    while (t[j]?.kind === 'word' && this.#r.beforeTable.has(upper(t[j])) && t[j + 1] && !isSymbol(t[j + 1], '.') && !isSymbol(t[j + 1], ',')) j += 1;
    const tok = t[j];
    if (!tok) return j;
    if (isSymbol(tok, '(')) {
      // (SELECT …) is a subquery; (a JOIN b ON …) starts with a table, and in MySQL's (a, b) a comma adds another.
      if (!isWord(t[j + 1], 'SELECT', 'WITH', 'EXPLAIN')) {
        this.#tablePositions.add(j + 1);
        if (!isWord(t[j + 1], 'VALUES', 'TABLE')) this.#tableLists.add(j);
      }
      this.#tableParens.add(j);
      return j;
    }
    if (tok.kind === 'param') throw refuse('A table cannot come from a parameter. Write its name in the SQL.');
    if (tok.kind === 'string') throw refuse(`Name a table, not a string: ${tok.text.slice(0, 60)} cannot be read as a table.`);
    if (!isName(tok)) return j;
    if (tok.kind === 'word' && ['SELECT', 'WITH'].includes(upper(tok))) return j;
    if (isSymbol(t[j + 1], '(')) {
      const fn = tok.value.toLowerCase();
      // ClickHouse's merge() reads tables of several databases at once: allowed when it names only the team's.
      if (fn === 'merge' && this.#r.clickhouse && this.#merge(j)) {
        this.#merges.add(j);
        this.#tableParens.add(j + 1);
        return j + 1;
      }
      // Snowflake's TABLE(…) holds a call, TABLE(FLATTEN(…)) or TABLE(schema.udtf(…)): TABLE('db.schema.t') or TABLE($t) would read any table.
      if (fn === 'table' && this.#r.tableHoldsCall) {
        let k = j + 2;
        while (isName(t[k]) && isSymbol(t[k + 1], '.')) k += 2;
        if (!isName(t[k]) || !isSymbol(t[k + 1], '(')) {
          throw refuse("TABLE(…) takes a table function's call, such as TABLE(FLATTEN(…)): a table named in a string or a variable is not read.");
        }
      }
      if (!this.#r.tableFunctions.has(fn)) {
        throw refuse(
          `The table function ${tok.value}() is not allowed: queries may only read the databases of this connection. Table functions that only make rows are allowed: ${this.#r.tableFunctionList}.`,
        );
      }
      this.#tableParens.add(j + 1);
      return j + 1;
    }
    const parts: string[] = [tok.value];
    let k = j + 1;
    while (isSymbol(t[k], '.')) {
      const part = t[k + 1];
      if (part?.kind === 'param') throw refuse('A table cannot come from a parameter. Write its name in the SQL.');
      if (!isName(part)) break;
      parts.push(part.value);
      k += 2;
    }
    if (isSymbol(t[k], '(')) throw refuse(`${parts.join('.')}(…) cannot be read as a table: table functions are written without a database.`);
    // FROM my-project.other.t: no query subtracts from a table, and WITH my … would otherwise let "my" pass alone.
    if (this.#r.dashedPaths && isSymbol(t[k], '-')) {
      throw refuse(`${parts.join('.')}-… is a table name with a dash: BigQuery reads it as one path, another project's too. Write it in backticks, as \`dataset.table-name\`.`);
    }
    if (parts.length > 2) {
      throw refuse(
        this.#r.qualify
          ? `${parts.join('.')} is not a table of this connection: write tables as ${this.#r.qualify.container}.table, ${this.#r.qualify.elsewhere}.`
          : `${parts.join('.')} is not a table name: write tables as table or database.table.`,
      );
    }
    if (parts.length === 2) checkTable(parts[0]!, parts[1]!, this.#databases, this.#r);
    // SQL Server looks for a table without a schema in the user's default schema, which may not be the team's; BigQuery has no default.
    if (parts.length === 1 && this.#r.qualify && !this.#isCte(parts[0]!, j)) {
      const { container } = this.#r.qualify;
      const first = this.#databases[0] ?? (container === 'schema' ? 'dbo' : container);
      throw refuse(`Write the table ${parts[0]} with its ${container}, as ${first}.${parts[0]}: this team reads the ${container}s ${databaseList(this.#databases)}.`);
    }
    // PostgreSQL finds its catalog's views (pg_user, pg_stat_activity…) without a schema.
    const prefix = this.#r.catalogPrefix;
    if (parts.length === 1 && prefix && parts[0]!.toLowerCase().startsWith(prefix)) {
      throw refuse(`Reading ${parts[0]} is not allowed: it belongs to the database's catalog. Use the list_tables and describe_table tools to explore the schema.`);
    }
    frame?.aliases.add(parts.at(-1)!);
    this.#alias(k, frame);
    return k;
  }

  #walk(): void {
    const t = this.#t;
    const root: Frame = { fn: '', froms: 0, select: false, tables: false, table: false, aliases: new Set(), parent: undefined };
    const frames: Frame[] = [root];
    for (let i = 0; i < t.length; i++) {
      const tok = t[i]!;
      const frame = frames.at(-1)!;
      const prev = t[i - 1];
      if (this.#tablePositions.has(i)) this.#tableAt(i, frame);

      if (tok.kind === 'symbol') {
        if (tok.text === '(') {
          frames.push({
            fn: isName(prev) && !isSymbol(t[i - 2], '.') ? prev.value.toUpperCase() : '',
            froms: 0,
            select: false,
            tables: this.#tableLists.has(i),
            table: this.#tableParens.has(i),
            aliases: new Set(),
            parent: frame,
          });
        } else if (tok.text === ')') {
          if (frames.length > 1) {
            const closed = frames.pop()!;
            // (SELECT …) AS s, numbers(10) n: the alias belongs to the query around them.
            if (closed.table) this.#alias(i + 1, frames.at(-1));
          }
        } else if (tok.text === ',' && frame.tables) {
          this.#tablePositions.add(i + 1);
        }
        continue;
      }

      // A word after "." or "AS" is a name (db.settings, x AS from), not a keyword.
      if (tok.kind === 'word' && !isSymbol(prev, '.') && !isWord(prev, 'AS') && !this.#inIndexHint(i)) {
        const w = upper(tok);
        // TABLE db.t (a query of its own, in a subquery or a UNION), BigQuery's MODEL db.m: a table to check, wherever it is.
        if (this.#r.tableWords?.has(w) && isName(t[i + 1])) this.#tablePositions.add(i + 1);
        // SAMPLE 1/10 OFFSET 1/2 belongs to the table before it: "FROM t SAMPLE 1/10 OFFSET 1/2, db.x" goes on listing tables.
        if (this.#r.clickhouse && w === 'SAMPLE' && frame.tables) frame.sampled = true;
        else if (w === 'OFFSET' && frame.sampled) frame.sampled = false;
        // MariaDB's FOR SYSTEM_TIME belongs to the table before it: "FROM t FOR SYSTEM_TIME ALL, db.x" goes on listing tables.
        else if (this.#r.endOfTables.has(w) && !(this.#r.mysql && w === 'FOR' && isWord(t[i + 1], 'SYSTEM_TIME'))) frame.tables = false;
        // SQL Server: FOR XML, FOR JSON and FOR BROWSE end the query; FOR SYSTEM_TIME belongs to a table.
        else if (this.#r.tsql && w === 'FOR' && isWord(t[i + 1], 'XML', 'JSON', 'BROWSE')) frame.tables = false;
        // MySQL's STRAIGHT_JOIN joins tables as JOIN does; "SELECT STRAIGHT_JOIN …" is a hint, not a join.
        if (w !== 'JOIN' && this.#r.joins.has(w) && !isWord(prev, 'SELECT')) {
          frame.tables = true;
          this.#tablePositions.add(i + 1);
        }
        switch (w) {
          case 'FROM': {
            const distinct = isWord(prev, 'DISTINCT') && (isWord(t[i - 2], 'IS') || (isWord(t[i - 2], 'NOT') && isWord(t[i - 3], 'IS')));
            if (distinct) break;
            if (FROM_SYNTAX_FN.has(frame.fn) && frame.froms === 0 && !frame.select) {
              frame.froms += 1;
              break;
            }
            frame.froms += 1;
            frame.tables = true;
            this.#tablePositions.add(i + 1);
            break;
          }
          case 'JOIN':
            if (this.#r.clickhouse && isWord(prev, 'ARRAY')) {
              // ARRAY JOIN takes columns, not tables.
              frame.tables = false;
            } else {
              frame.tables = true;
              this.#tablePositions.add(i + 1);
            }
            break;
          case 'SELECT':
            frame.select = true;
            break;
          case 'SETTINGS':
            // The clause is SETTINGS name = value; a column named settings is not followed by "name =".
            if (this.#r.clickhouse && isName(t[i + 1]) && (isSymbol(t[i + 2], '=') || isSymbol(t[i + 2], '=='))) {
              throw refuse('The SETTINGS clause is not allowed: limits and settings belong to the connection. Remove it and try again.');
            }
            break;
          case 'INTO':
            if (isWord(t[i + 1], 'OUTFILE')) throw refuse('INTO OUTFILE is not allowed: results are returned to you, not written to files.');
            // SELECT … INTO makes a table (PostgreSQL) or writes to variables and files (MySQL).
            if (!this.#r.clickhouse) throw refuse('SELECT … INTO is not allowed: results are returned to you, never stored.');
            break;
          case 'IN': {
            // The right side of IN is a list, a subquery or a table: "IN db.t" and "IN (db.t)" read a table.
            if (frame.fn === 'POSITION') break;
            let k = i + 1;
            let open = 0;
            while (isSymbol(t[k], '(')) {
              k += 1;
              open += 1;
            }
            if (isName(t[k]) && isSymbol(t[k + 1], '.') && isName(t[k + 2]) && !isSymbol(t[k + 3], '(') && !isSymbol(t[k + 3], '.')) {
              if (open === 0 || isSymbol(t[k + 3], ')')) this.#inNames.push({ db: t[k]!.value, table: t[k + 2]!.value, frame });
            }
            // "IN f(…)" reads a table function's rows, as FROM f(…) does: the same ones are allowed.
            if (this.#r.clickhouse && isName(t[k]) && isSymbol(t[k + 1], '(') && refusedAfterIn(t[k]!.value.toLowerCase())) {
              throw refuse(`The table function ${t[k]!.value}() is not allowed: queries may only read the databases of this connection. Table functions that only make rows are allowed: ${this.#r.tableFunctionList}.`);
            }
            break;
          }
        }
      }

      if (isName(tok)) {
        // system.x and information_schema.x anywhere: as a table, after IN, in a function.
        if (!isSymbol(prev, '.') && this.#r.systemDatabases.has(tok.value.toLowerCase()) && isSymbol(t[i + 1], '.') && isName(t[i + 2])) {
          // pg_catalog.now() is a built-in function, not a table of the catalog.
          const builtIn = isSymbol(t[i + 3], '(') && this.#r.functionSchemas?.has(tok.value.toLowerCase());
          if (!builtIn) checkTable(tok.value, t[i + 2]!.value, this.#databases, this.#r);
        }
        if (isSymbol(t[i + 1], '(')) {
          if (!isSymbol(prev, '.')) this.#functionCall(i);
          // schema.function(…): a function that reaches outside is refused whatever schema names it (pg_catalog.query_to_xml).
          else if (this.#r.externalFn.test(tok.value.toLowerCase())) {
            throw refuse(`The function ${tok.value}() is not allowed: queries may only read the databases of this connection.`);
          }
        }
        // database.schema.function(…) runs in another database (another project in BigQuery); column.method(…) chains are not told apart from it.
        const chains = this.#r.chains;
        if (chains && !chains.has(tok.value.toLowerCase()) && !isSymbol(prev, '.') && isSymbol(t[i + 1], '.') && isName(t[i + 2]) && isSymbol(t[i + 3], '.')) {
          let k = i + 2;
          while (isSymbol(t[k + 1], '.') && isName(t[k + 2])) k += 2;
          if (isSymbol(t[k + 1], '(')) {
            const name = t.slice(i, k + 1).map((x) => x.text).join('');
            const container = this.#r.qualify?.container ?? 'schema';
            throw refuse(`${name}(…) is not allowed: call functions as ${container}.function(), with one of this team's ${container}s.`);
          }
        }
        // schema.function(…): a function of another schema could read what the team cannot.
        const schemas = this.#r.functionSchemas;
        if (schemas && !isSymbol(prev, '.') && isSymbol(t[i + 1], '.') && isName(t[i + 2]) && isSymbol(t[i + 3], '(')) {
          if (!schemas.has(tok.value.toLowerCase()) && !this.#databases.includes(tok.value)) {
            throw refuse(`The function ${tok.value}.${t[i + 2]!.value}() is not allowed: only functions of this team's ${this.#databases.length === 1 ? 'schema' : 'schemas'} and built-in functions can be called.`);
          }
        }
      }
    }
  }

  /**
   * merge(first, 'tables') at token j, read as a table: true when its
   * databases were checked, false when it has another shape (refused as any
   * other table function). first is 'database' or REGEXP('^(a|b)$'); strings
   * with escapes are not read here.
   */
  #merge(j: number): boolean {
    const t = this.#t;
    const plain = (k: number) => t[k]?.kind === 'string' && !t[k]!.text.includes('\\');
    let k = j + 2;
    let first: { name: string } | { pattern: string };
    if (plain(k)) {
      first = { name: t[k]!.value };
      k += 1;
    } else if (isWord(t[k], 'REGEXP') && isSymbol(t[k + 1], '(') && plain(k + 2) && isSymbol(t[k + 3], ')')) {
      first = { pattern: t[k + 2]!.value };
      k += 4;
    } else return false;
    if (!isSymbol(t[k], ',') || !plain(k + 1) || !isSymbol(t[k + 2], ')')) return false;
    checkMergeDatabases(first, this.#databases);
    return true;
  }

  /** A function call at token i: external functions are refused; dictGet and joinGet must name a team's database. */
  #functionCall(i: number): void {
    const t = this.#t;
    const fn = t[i]!.value;
    const lower = fn.toLowerCase();
    // A merge() read as a table, whose databases #merge checked.
    if (this.#merges.has(i)) return;
    if (this.#r.externalFn.test(lower)) {
      throw refuse(`The function ${fn}() is not allowed: queries may only read the databases of this connection.`);
    }
    if (!this.#r.namedObjectFn?.test(lower)) return;
    // The first argument: everything up to the first comma or the closing parenthesis.
    // A name is at most three tokens: a longer argument is an expression, refused below.
    const arg: Token[] = [];
    let depth = 0;
    for (let k = i + 2; k < t.length && arg.length <= 3; k++) {
      const a = t[k]!;
      if (depth === 0 && (isSymbol(a, ',') || isSymbol(a, ')'))) break;
      if (isSymbol(a, '(')) depth += 1;
      if (isSymbol(a, ')')) depth -= 1;
      arg.push(a);
    }
    let parts: string[] | null = null;
    // A backslash in the string could turn into a dot: \x2E.
    if (arg.length === 1 && arg[0]!.kind === 'string') parts = arg[0]!.text.includes('\\') ? null : splitQualified(arg[0]!.value);
    else if (arg.length === 1 && isName(arg[0])) parts = [arg[0]!.value];
    else if (arg.length === 3 && isName(arg[0]) && isSymbol(arg[1], '.') && isName(arg[2])) parts = [arg[0]!.value, arg[2]!.value];
    if (!parts) {
      throw refuse(`${fn}() must name its ${lower.startsWith('dict') ? 'dictionary' : 'table'} directly, as 'name' or 'database.name', not with an expression or a parameter.`);
    }
    if (parts.length === 2) checkTable(parts[0]!, parts[1]!, this.#databases, this.#r);
  }
}

/**
 * Validates that `sql` is a single read-only statement that only names the
 * given databases. Returns the SQL ready to run (trimmed, no trailing `;`).
 */
export function checkReadOnlySql(sql: string, databases: readonly string[]): string {
  const { text, tokens } = prepare(sql, 'clickhouse');
  new ClickHouseCheck(collapseParams(text, tokens, true), databases).run();
  return text;
}

/**
 * A query for imported files (DuckDB): one statement that starts as a read.
 * DuckDB's parser checks it again before it runs, and its database cannot read
 * anything outside the team's own tables.
 */
export function checkFileSql(sql: string): string {
  const { text, tokens } = prepare(sql, 'duckdb');
  let s = 0;
  while (isSymbol(tokens[s], '(')) s += 1;
  const first = upper(tokens[s]);
  if (!['SELECT', 'WITH', 'FROM'].includes(first)) {
    throw refuse(`Only read queries are allowed on imported files (SELECT, WITH or FROM). This one starts with "${tokens[s]?.text.slice(0, 20) ?? ''}".`);
  }
  return text;
}

/** Words that end the tables of a FROM: a comma after them is no longer another table. */
const AFTER_TABLES = new Set(['WHERE', 'GROUP', 'ORDER', 'HAVING', 'LIMIT', 'OFFSET', 'FETCH', 'QUALIFY', 'WINDOW', 'UNION', 'EXCEPT', 'INTERSECT', 'SELECT', 'RETURNING', 'USING']);

/**
 * The tables a query reads, by name in lower case (without their schema): what
 * follows FROM and JOIN, and each table of a list after FROM, in subqueries too.
 * Strings, comments, columns, aliases and table functions are not tables. A
 * reader, not a check: a query it cannot follow gives the names it could place.
 * A WITH's names count as tables, so a check that a table is unused errs on the
 * side of keeping it.
 */
export function tablesReadIn(sql: string, dialect: SqlDialect = 'duckdb'): Set<string> {
  const t = lex(sql, dialect);
  const read = new Set<string>();
  /** Per parenthesis: its function, whether a SELECT came, whether a comma there starts another table. */
  const frames: { fn: string; select: boolean; tables: boolean }[] = [{ fn: '', select: false, tables: false }];
  const at = new Set<number>();
  for (let i = 0; i < t.length; i++) {
    const tok = t[i]!;
    const frame = frames.at(-1)!;
    const prev = t[i - 1];
    if (at.has(i)) {
      let j = i;
      // LATERAL (…), ONLY t: the table comes after the word.
      if (isWord(t[j], 'LATERAL', 'ONLY') && !isSymbol(t[j + 1], '.') && !isSymbol(t[j + 1], ',')) j += 1;
      if (isSymbol(t[j], '(')) {
        // (a JOIN b ON …) holds tables; (SELECT …) is a subquery, read as any other.
        if (!isWord(t[j + 1], 'SELECT', 'WITH', 'FROM', 'VALUES', 'TABLE')) at.add(j + 1);
      } else if (isName(t[j])) {
        let k = j;
        while (isSymbol(t[k + 1], '.') && isName(t[k + 2])) k += 2;
        if (!isSymbol(t[k + 1], '(')) read.add(t[k]!.value.toLowerCase());
      }
    }
    if (tok.kind === 'symbol') {
      if (tok.text === '(') {
        const tables = at.has(i + 1);
        frames.push({ fn: isName(prev) && !isSymbol(t[i - 2], '.') ? prev.value.toUpperCase() : '', select: false, tables });
      } else if (tok.text === ')') {
        if (frames.length > 1) frames.pop();
      } else if (tok.text === ',' && frame.tables) {
        at.add(i + 1);
      }
      continue;
    }
    if (tok.kind !== 'word' || isSymbol(prev, '.') || isWord(prev, 'AS')) continue;
    const w = upper(tok);
    if (w === 'SELECT') frame.select = true;
    if (AFTER_TABLES.has(w)) frame.tables = false;
    if (w === 'FROM') {
      // IS DISTINCT FROM, and EXTRACT(x FROM y) and its kind, take no table.
      if (isWord(prev, 'DISTINCT') && (isWord(t[i - 2], 'IS') || (isWord(t[i - 2], 'NOT') && isWord(t[i - 3], 'IS')))) continue;
      if (FROM_SYNTAX_FN.has(frame.fn) && !frame.select) continue;
      frame.tables = true;
      at.add(i + 1);
    } else if (w === 'JOIN') {
      frame.tables = true;
      at.add(i + 1);
    }
  }
  return read;
}

/**
 * What a read in PostgreSQL or MySQL must not hold even inside it: a change in
 * a WITH or a subquery (WITH d AS (DELETE …)), or a read that locks rows
 * (FOR UPDATE, FOR SHARE, LOCK IN SHARE MODE). The read-only transaction the
 * connector opens refuses them too.
 */
function onlyReads(tokens: Token[]): void {
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (isSymbol(t, '(') && isWord(tokens[i + 1], 'INSERT', 'UPDATE', 'DELETE', 'MERGE', 'TRUNCATE', 'CALL', 'DO', 'COPY')) {
      throw refuse(`Only read queries are allowed: ${upper(tokens[i + 1])} cannot run inside a query.`);
    }
    if (isWord(t, 'FOR') && (isWord(tokens[i + 1], 'UPDATE', 'SHARE') || (isWord(tokens[i + 1], 'NO', 'KEY') && isWord(tokens[i + 2], 'KEY', 'UPDATE', 'SHARE')))) {
      throw refuse('Reads that lock rows (FOR UPDATE, FOR SHARE) are not allowed.');
    }
    if (isWord(t, 'LOCK') && isWord(tokens[i + 1], 'IN') && isWord(tokens[i + 2], 'SHARE')) {
      throw refuse('Reads that lock rows (LOCK IN SHARE MODE) are not allowed.');
    }
  }
}

/**
 * A query for a PostgreSQL connection: one SELECT, WITH or VALUES that reads
 * tables of the team's schemas only (`schemas`), with {name:Type} parameters
 * that carry values. The connector checks again how the server planned it
 * (checkPostgresPlan) and runs it in a read-only transaction.
 */
export function checkPostgresSql(sql: string, schemas: readonly string[]): string {
  const { text, tokens } = prepare(sql, 'postgres');
  // PostgreSQL reads a name written without quotes in lower case: Sales.orders is sales.orders, and a name in quotes is taken as written.
  const collapsed = collapseParams(text, tokens, true).map((t) => (t.kind === 'word' ? { ...t, value: t.value.toLowerCase() } : t));
  new ClickHouseCheck(collapsed, schemas, POSTGRES_RULES).run();
  onlyReads(collapsed);
  return text;
}

/**
 * A query for a MySQL or MariaDB connection: one SELECT or WITH that reads
 * tables of the team's databases only, with {name:Type} parameters that carry
 * values. The connector runs it in a read-only transaction.
 */
export function checkMysqlSql(sql: string, databases: readonly string[]): string {
  const { text, tokens } = prepare(sql, 'mysql');
  const collapsed = collapseParams(text, tokens, true);
  // MySQL reads ODBC escapes: { OJ a LEFT JOIN b ON … } is a table, {fn …} a call, {d '…'} a date.
  if (collapsed.some((t) => isSymbol(t, '{') || isSymbol(t, '}'))) {
    throw refuse('Braces are only for parameters, written {name:Type}: ODBC escapes ({oj …}, {fn …}, {d …}) are not allowed.');
  }
  new ClickHouseCheck(collapsed, databases, MYSQL_RULES).run();
  onlyReads(collapsed);
  return text;
}

/**
 * Words that start a statement of their own in T-SQL. SQL Server runs
 * statements one after another without a ";" between them (SELECT 1 DELETE
 * FROM t), so none of them may appear anywhere in a query. They are reserved
 * words: a name spelled like one is written in brackets ([update]).
 */
const TSQL_STATEMENTS = new Set([
  'INSERT', 'UPDATE', 'DELETE', 'MERGE', 'TRUNCATE', 'DROP', 'ALTER', 'CREATE', 'EXEC', 'EXECUTE', 'DECLARE', 'SET', 'GRANT', 'REVOKE',
  'DENY', 'BACKUP', 'RESTORE', 'DBCC', 'KILL', 'SHUTDOWN', 'RECONFIGURE', 'WAITFOR', 'BEGIN', 'COMMIT', 'ROLLBACK', 'SAVE', 'PRINT',
  'RAISERROR', 'GOTO', 'RETURN', 'BULK', 'OPEN', 'CLOSE', 'DEALLOCATE', 'IF', 'WHILE', 'BREAK', 'CONTINUE', 'CHECKPOINT', 'READTEXT',
  'WRITETEXT', 'UPDATETEXT', 'SETUSER', 'REVERT', 'TRAN', 'TRANSACTION', 'RECEIVE', 'SEND',
]);
/** SQL Server's types whose methods are called as type::Method(…). */
const TSQL_TYPES_WITH_METHODS = new Set(['geography', 'geometry', 'hierarchyid']);
/** Table hints that keep locks while the query runs, or take them for writing. */
const TSQL_LOCKS = new Set(['UPDLOCK', 'XLOCK', 'HOLDLOCK', 'TABLOCK', 'TABLOCKX', 'PAGLOCK', 'SERIALIZABLE', 'REPEATABLEREAD']);

/** What a T-SQL query must not hold, besides the table checks: other statements, locks, escapes the server reads as code. */
function tsqlOnlyReads(tokens: Token[]): void {
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    const prev = tokens[i - 1];
    const next = tokens[i + 1];
    if (isSymbol(t, '{') || isSymbol(t, '}')) {
      throw refuse('Braces are only for parameters, written {name:Type}: ODBC escapes ({fn …}, {oj …}) are not allowed.');
    }
    if (isSymbol(t, '.') && isSymbol(next, '.')) throw refuse('Write tables as schema.table: names with ".." (another database\'s default schema) are not allowed.');
    // geography::Point(…) is a type's method; FROM ::fn_…() is an old way to call the server's own functions.
    if (isSymbol(t, '::') && !(isName(prev) && TSQL_TYPES_WITH_METHODS.has(prev.value.toLowerCase()))) {
      throw refuse('"::" only follows a type\'s name, as in geography::Point(…), geometry:: or hierarchyid::.');
    }
    if (t.kind !== 'word') continue;
    const w = t.value.toUpperCase();
    // OFFSET 10 ROWS FETCH NEXT 10 ROWS ONLY; OPTION (USE HINT (…)).
    const allowed = (w === 'FETCH' && isWord(prev, 'ROW', 'ROWS')) || (w === 'USE' && isWord(next, 'HINT'));
    if (!allowed && (TSQL_STATEMENTS.has(w) || w === 'FETCH' || w === 'USE')) {
      throw refuse(`Only one read query is allowed: ${w} starts another statement. A column named ${w.toLowerCase()} is written [${w.toLowerCase()}].`);
    }
    if ((w === 'ENABLE' || w === 'DISABLE') && isWord(next, 'TRIGGER')) throw refuse(`Only one read query is allowed: ${w} TRIGGER starts another statement.`);
    if ((w === 'END' || w === 'MOVE' || w === 'GET') && isWord(next, 'CONVERSATION')) throw refuse(`Only one read query is allowed: ${w} CONVERSATION starts another statement.`);
    if (w === 'NEXT' && isWord(next, 'VALUE') && isWord(tokens[i + 2], 'FOR')) throw refuse('NEXT VALUE FOR is not allowed: it moves a sequence on.');
    if (TSQL_LOCKS.has(w)) throw refuse(`The table hint ${w} is not allowed: it locks rows or tables while the query runs. NOLOCK and READUNCOMMITTED are allowed.`);
  }
}

/**
 * A query for a SQL Server connection (a plugin's, CMP-9): one SELECT or WITH
 * that reads tables of the team's schemas only, named schema.table, with
 * {name:Type} parameters that carry values. The connector runs it in a
 * transaction it rolls back.
 */
export function checkTsqlSql(sql: string, schemas: readonly string[]): string {
  const { text, tokens } = prepare(sql, 'tsql');
  const collapsed = collapseParams(text, tokens, true);
  // What kind of statement it is comes first: "DELETE FROM t" is not a read, before it is another statement.
  const first = collapsed.find((t) => !isSymbol(t, '('));
  if (!TSQL_RULES.start.has(upper(first))) {
    throw refuse(`Only read queries are allowed (${TSQL_RULES.startList}). This one starts with "${first?.text.slice(0, 20) ?? ''}".`);
  }
  tsqlOnlyReads(collapsed);
  new ClickHouseCheck(collapsed, schemas, TSQL_RULES).run();
  onlyReads(collapsed);
  return text;
}

/**
 * A query for a Snowflake connection (a plugin's, CMP-9): one SELECT or WITH
 * that reads tables of the team's schemas only, named schema.table, with
 * {name:Type} parameters that carry values. Snowflake reads names written
 * without quotes in capitals, and so are they checked here: sales.orders is
 * SALES.ORDERS; a name in quotes is taken as written.
 */
export function checkSnowflakeSql(sql: string, schemas: readonly string[]): string {
  const { text, tokens } = prepare(sql, 'snowflake');
  const collapsed = collapseParams(text, tokens, true).map((t) => (t.kind === 'word' ? { ...t, value: t.value.toUpperCase() } : t));
  new ClickHouseCheck(collapsed, schemas, SNOWFLAKE_RULES).run();
  onlyReads(collapsed);
  return text;
}

/**
 * A query for a BigQuery connection (a plugin's, CMP-9): one SELECT or WITH
 * that reads tables of the team's datasets only, named dataset.table, with
 * {name:Type} parameters that carry values. BigQuery's own permissions, and
 * the most a query may read (its bytes billed), back it.
 */
export function checkBigQuerySql(sql: string, datasets: readonly string[]): string {
  const { text, tokens } = prepare(sql, 'bigquery');
  const collapsed = collapseParams(text, tokens, true);
  new ClickHouseCheck(collapsed, datasets, BIGQUERY_RULES).run();
  onlyReads(collapsed);
  return text;
}

/**
 * A query as it can be read from inside another (a dataset built on it, a
 * pinned answer). SQL Server refuses three things in a subquery: ORDER BY
 * unless TOP or OFFSET goes with it, so OFFSET 0 ROWS is added to a query
 * ordered without them; OPTION (…), which is dropped (hints are for the whole
 * query); and WITH, which is refused, as its names could not be moved without
 * meeting the outer query's. Other dialects take the query as it is.
 */
export function asSubquery(sql: string, dialect: SqlDialect): string {
  if (dialect !== 'tsql') return sql;
  const text = sql.trim().replace(/;\s*$/, '');
  let tokens: Token[];
  try {
    tokens = lex(text, 'tsql');
  } catch {
    return text;
  }
  let first = 0;
  while (isSymbol(tokens[first], '(')) first += 1;
  if (isWord(tokens[first], 'WITH')) {
    throw new UserError(
      'A SQL Server query that starts with WITH cannot be read inside another query: SQL Server does not take WITH in a subquery. Write its WITH parts as subqueries, or save it as a view in the database.',
      'invalid',
      'query.tsql_with_inside',
    );
  }
  let depth = 0;
  let ordered = false;
  let limited = false;
  let body = text;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (isSymbol(t, '(')) depth += 1;
    else if (isSymbol(t, ')')) depth -= 1;
    else if (depth === 0 && isWord(t, 'OPTION') && isSymbol(tokens[i + 1], '(')) {
      // OPTION (…) ends the query: what follows it is its closing parenthesis and a comment at most.
      let close = i + 1;
      for (let d = 0; close < tokens.length; close++) {
        if (isSymbol(tokens[close], '(')) d += 1;
        else if (isSymbol(tokens[close], ')') && --d === 0) break;
      }
      body = `${text.slice(0, t.start).trimEnd()}${text.slice(tokens[close]?.end ?? text.length)}`;
      break;
    } else if (depth === 0 && isWord(t, 'TOP', 'OFFSET')) limited = true;
    else if (depth === 0 && isWord(t, 'FOR') && isWord(tokens[i + 1], 'XML', 'JSON', 'BROWSE')) limited = true;
    else if (depth === 0 && isWord(t, 'ORDER') && isWord(tokens[i + 1], 'BY')) ordered = true;
  }
  // On a line of its own, so a comment ending the query does not hide it.
  return ordered && !limited ? `${body}\nOFFSET 0 ROWS` : body;
}

/**
 * Checks the plan PostgreSQL made for a query (EXPLAIN (VERBOSE, FORMAT JSON),
 * which names the schema of every table and function it reads): every table
 * in one of the team's schemas, never the catalog, and functions read as
 * tables only from the team's schemas or the built-in ones. It sees the query
 * as the server does, views and search path included.
 */
export function checkPostgresPlan(plan: unknown, schemas: readonly string[]): void {
  const seen = new Set<unknown>();
  const visit = (node: unknown): void => {
    if (!node || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    const n = node as Record<string, unknown>;
    const schema = typeof n['Schema'] === 'string' ? n['Schema'] : undefined;
    const relation = typeof n['Relation Name'] === 'string' ? n['Relation Name'] : undefined;
    const fn = typeof n['Function Name'] === 'string' ? n['Function Name'] : undefined;
    if (relation) {
      if (!schema) throw refuse(`The plan reads ${relation} without saying its schema: the query cannot be checked.`);
      if (POSTGRES_RULES.systemDatabases.has(schema.toLowerCase())) {
        throw refuse(`Reading ${schema}.${relation} is not allowed. Use the list_tables and describe_table tools to explore the schema.`);
      }
      if (!schemas.includes(schema)) throw notTeamDatabase(schema, schemas);
    }
    if (fn && schema && schema !== 'pg_catalog' && !schemas.includes(schema)) {
      throw refuse(`The function ${schema}.${fn}() is not allowed: only functions of this team's schemas and built-in functions can be read as tables.`);
    }
    for (const value of Object.values(n)) if (value && typeof value === 'object') visit(value);
  };
  visit(plan);
}

// ---------------------------------------------------------------- the parsed query

/**
 * Checks the tree ClickHouse parsed (the lines of `EXPLAIN AST <query>`, run
 * with the query's parameters): one read statement, no SETTINGS clause,
 * tables only in the team's databases, table functions from the allowed
 * list, and dictionaries and IN tables in the team's databases. It sees the
 * query exactly as the server does, parameters included, so it backs the
 * text checks above where they could be read another way.
 */
export function checkParsedQuery(lines: readonly string[], databases: readonly string[]): void {
  interface Node {
    type: string;
    detail: string;
    alias?: string;
    declared: number;
    children: Node[];
    parent?: Node;
  }
  const unreadable = () => refuse('The query could not be checked: ClickHouse read it in a way the platform does not expect. Simplify it and try again.');
  const roots: Node[] = [];
  const stack: { depth: number; node: Node }[] = [];
  for (const line of lines) {
    const m = /^( *)([A-Za-z][A-Za-z0-9_]*)(.*)$/.exec(line);
    if (!m) throw unreadable();
    const depth = m[1]!.length;
    let rest = m[3]!;
    let declared = 0;
    const children = / \(children (\d+)\)$/.exec(rest);
    if (children) {
      declared = Number(children[1]);
      rest = rest.slice(0, children.index);
    }
    let alias: string | undefined;
    const at = rest.lastIndexOf(' (alias ');
    if (at >= 0 && rest.endsWith(')')) {
      alias = rest.slice(at + 8, -1);
      rest = rest.slice(0, at);
    }
    const node: Node = { type: m[2]!, detail: rest.replace(/^ /, ''), declared, children: [], ...(alias !== undefined ? { alias } : {}) };
    while (stack.length && stack.at(-1)!.depth >= depth) stack.pop();
    const parent = stack.at(-1);
    if (parent) {
      if (depth !== parent.depth + 1) throw unreadable();
      node.parent = parent.node;
      parent.node.children.push(node);
    } else {
      if (depth !== 0) throw unreadable();
      roots.push(node);
    }
    stack.push({ depth, node });
  }
  if (roots.length !== 1) throw unreadable();
  const root = roots[0]!;
  // Every node has the children it says it has: a name holding a line break cannot add lines.
  const counts = (n: Node): void => {
    if (n.children.length !== n.declared) throw unreadable();
    n.children.forEach(counts);
  };
  counts(root);

  // The statement, and the one EXPLAIN explains: only the forms the text checks let through, never
  // SHOW PROCESSLIST (other people's queries), FUNCTIONS or GRANTS.
  //
  // What the tree cannot tell, the text checks hold alone: ClickHouse prints SHOW TABLES, SETTINGS,
  // DATABASES, CLUSTERS, MERGES and DICTIONARIES all as ShowTables, and SHOW COLUMNS and INDEXES with
  // no name at all (26.9, read on a server). The database a ShowTables names (FROM) is its first child.
  const statement = (n: Node) => {
    if (!READ_STATEMENTS.has(n.type)) throw refuse('Only read queries are allowed (SELECT, WITH, SHOW, DESCRIBE, EXPLAIN).');
    if (n.type === 'ShowTables') {
      const from = n.children[0];
      if (from?.type === 'Identifier' && !databases.includes(from.detail)) throw notTeamDatabase(from.detail, databases);
      return;
    }
    const named = NAMED_STATEMENT.exec(n.type);
    if (!named) return;
    // SHOW CREATE and EXISTS print their names as "Query database table", each after a space: the database
    // is empty when not written (the connection's own, the team's first), the table empty for a database.
    const m = /^ ([^ ]*) ([^ ]*)$/.exec(` ${n.detail}`);
    if (!m) throw refuse('A database or table name with a space in it cannot be checked. Use names without spaces.');
    const [, db, table] = m as unknown as [string, string, string];
    if (named[1] === 'Database') {
      if (!databases.includes(db)) throw notTeamDatabase(db, databases);
    } else if (db) checkTable(db, table, databases);
  };
  statement(root);
  if (root.type === 'Explain') for (const c of root.children) if (/^(Show|Exists|Describe)/.test(c.type)) statement(c);

  const all: Node[] = [];
  const collect = (n: Node) => {
    all.push(n);
    n.children.forEach(collect);
  };
  collect(root);

  // ClickHouse prints database.table with the names as they are: with a dot inside a name, the parts cannot be told apart.
  const qualified = (name: string): string[] => {
    const parts = name.split('.');
    if (parts.length > 2 || parts.some((p) => !p)) {
      throw refuse(`The name ${name} has more than one dot, so the platform cannot tell its database from its table. Use names without dots.`);
    }
    return parts;
  };
  /** Whether a SELECT around node n reads a table named or aliased `name`. */
  const inScope = (n: Node, name: string): boolean => {
    for (let p = n.parent; p; p = p.parent) {
      if (p.type !== 'SelectQuery') continue;
      for (const list of p.children.filter((c) => c.type === 'TablesInSelectQuery')) {
        for (const element of list.children) {
          for (const expression of element.children.filter((c) => c.type === 'TableExpression')) {
            for (const table of expression.children) {
              if (table.alias === name) return true;
              if (table.type === 'TableIdentifier' && table.detail.split('.').at(-1) === name) return true;
            }
          }
        }
      }
    }
    return false;
  };
  /** A string literal as printed; with escapes in it, its exact value is not checked and the caller refuses it. */
  const literal = (n: Node | undefined): string | undefined => {
    if (n?.type !== 'Literal' || n.detail.includes('\\')) return undefined;
    const m = /^'([^']*)'$/.exec(n.detail);
    return m?.[1];
  };
  /** merge() calls read as tables whose databases were checked (the tree is walked parents first). */
  const merges = new Set<Node>();

  for (const n of all) {
    switch (n.type) {
      case 'Set':
        // EXPLAIN's own options are a Set directly under it; anywhere else it is a SETTINGS clause.
        if (!(n.parent === root && root.type === 'Explain')) {
          throw refuse('The SETTINGS clause is not allowed: limits and settings belong to the connection. Remove it and try again.');
        }
        break;
      case 'TableIdentifier': {
        const parts = qualified(n.detail);
        if (parts.length === 2) checkTable(parts[0]!, parts[1]!, databases);
        break;
      }
      case 'TableExpression':
        for (const c of n.children) {
          if (c.type !== 'Function') continue;
          // merge('database', 'tables') or merge(REGEXP('^(a|b)$'), 'tables'): the databases are checked.
          if (c.detail.toLowerCase() === 'merge') {
            const args = c.children.find((x) => x.type === 'ExpressionList')?.children ?? [];
            const [db, tables] = args;
            const regexp = db?.type === 'Function' && db.detail.toLowerCase() === 'regexp' ? db.children.find((x) => x.type === 'ExpressionList')?.children ?? [] : null;
            const pattern = regexp?.length === 1 ? literal(regexp[0]) : undefined;
            const name = db?.type === 'Literal' ? literal(db) : undefined;
            if (args.length === 2 && literal(tables) !== undefined && (name !== undefined || pattern !== undefined)) {
              checkMergeDatabases(name !== undefined ? { name } : { pattern: pattern! }, databases);
              merges.add(c);
              continue;
            }
          }
          if (!TABLE_FUNCTIONS.has(c.detail.toLowerCase())) {
            throw refuse(`The table function ${c.detail}() is not allowed: queries may only read the databases of this connection.`);
          }
        }
        break;
      case 'Function': {
        const fn = n.detail.toLowerCase();
        if (EXTERNAL_FN.test(fn) && !merges.has(n)) throw refuse(`The function ${n.detail}() is not allowed: queries may only read the databases of this connection.`);
        const args = n.children.find((c) => c.type === 'ExpressionList')?.children ?? [];
        if (NAMED_OBJECT_FN.test(fn)) {
          const first = args[0];
          const name = first?.type === 'Identifier' ? first.detail : literal(first);
          const parts = name === undefined ? null : splitQualified(name);
          if (!parts) throw refuse(`${n.detail}() must name its dictionary or table directly, as 'name' or 'database.name'.`);
          if (parts.length === 2) checkTable(parts[0]!, parts[1]!, databases);
        }
        // "IN f(…)" reads a table function's rows: only those that make rows are allowed, as in FROM.
        if (/^(global)?(not)?(null)?in$/.test(fn) && args[1]?.type === 'Function' && refusedAfterIn(args[1].detail.toLowerCase())) {
          throw refuse(`The table function ${args[1].detail}() is not allowed: queries may only read the databases of this connection.`);
        }
        // "IN x.y" reads the table y of the database x; when x names a table of the query in scope, older servers still do.
        if (/^(global)?(not)?(null)?in$/.test(fn) && args[1]?.type === 'Identifier' && args[1].detail.includes('.')) {
          const db = args[1].detail.split('.')[0]!;
          const system = SYSTEM_DATABASES.has(db.toLowerCase());
          if (!system && !databases.includes(db) && inScope(n, db)) throw inAliasRefusal(args[1].detail);
          if (system || !databases.includes(db)) {
            const parts = qualified(args[1].detail);
            checkTable(parts[0]!, parts[1]!, databases);
          }
        }
        break;
      }
    }
  }
}
