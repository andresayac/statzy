import { describe, expect, it } from 'vitest';
import { asSubquery, checkBigQuerySql, checkMysqlSql, checkPostgresPlan, checkPostgresSql, checkSnowflakeSql, checkTsqlSql, findPlaceholders, tablesReadIn } from '../src/sql-guard.js';

/**
 * The read-only checks for PostgreSQL, MySQL and SQL Server connections: the queries a
 * team writes pass, and every way out of its schemas or databases is refused
 * before the query reaches the server.
 */

const PG = ['sales', 'public'];
const MY = ['sales', 'shop'];

describe('PostgreSQL queries', () => {
  const ok = (sql: string) => expect(() => checkPostgresSql(sql, PG), sql).not.toThrow();
  const no = (sql: string, message: RegExp) => expect(() => checkPostgresSql(sql, PG), sql).toThrow(message);

  it('reads unquoted names in lower case, as PostgreSQL does', () => {
    ok('SELECT * FROM Sales.Orders JOIN SALES.lines USING (id)');
    no('SELECT * FROM "Sales".orders', /"Sales" is not one of them/);
    // A schema with capitals is reached only in quotes: unquoted, Other.f is other.f.
    expect(() => checkPostgresSql('SELECT Other.f(1)', ['Other'])).toThrow(/other\.f\(\) is not allowed/);
    expect(() => checkPostgresSql('SELECT "Other".f(1)', ['Other'])).not.toThrow();
  });

  it('reads rows written with VALUES as a table', () => {
    ok("SELECT * FROM (VALUES (1, 'a'), (2, 'b')) AS t(id, name) JOIN sales.orders o ON o.id = t.id");
    no("SELECT * FROM (VALUES (1, 'a')) AS t(id, name), other.secrets", /"other" is not one of them/);
    no('SELECT * FROM (VALUES (1, (SELECT x FROM other.secrets))) AS t(id, name)', /"other" is not one of them/);
  });

  it('reads a long run of ONLY without running out of stack', () => {
    no(`SELECT * FROM ${'ONLY '.repeat(20_000)}other.t`, /"other" is not one of them/);
  });

  it('lets the queries of a team through', () => {
    for (const sql of [
      'SELECT campaign, count(*) AS orders FROM sales.orders WHERE day >= {from:Date} GROUP BY campaign ORDER BY orders DESC',
      'SELECT * FROM orders o JOIN public.customers c ON c.id = o.customer_id',
      'WITH recent AS (SELECT * FROM sales.orders WHERE day > now() - interval \'7 days\') SELECT count(*) FROM recent',
      'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 10) SELECT * FROM n',
      'SELECT day, revenue, sum(revenue) OVER (ORDER BY day) AS running FROM sales.daily',
      "SELECT d::date FROM generate_series(DATE '2026-11-01', DATE '2026-11-30', interval '1 day') AS d",
      'SELECT * FROM sales.orders o CROSS JOIN LATERAL (SELECT max(amount) FROM sales.lines l WHERE l.order_id = o.id) m',
      'SELECT tag FROM sales.orders, unnest(tags) AS tag',
      "SELECT payload->>'campaign' AS campaign, (payload->'amount')::numeric FROM sales.events",
      'SELECT * FROM sales.orders WHERE channel = ANY({channels:Array(String)}) OR cardinality({channels:Array(String)}) = 0',
      "SELECT $$it's$$ AS text, E'a\\'b' AS escaped, 'a''b' AS doubled",
      'SELECT EXTRACT(YEAR FROM day), position(\'a\' IN campaign), substring(campaign FROM 2) FROM sales.orders',
      'SELECT count(*) FILTER (WHERE amount > 10) FROM ONLY sales.orders',
      'SELECT now(), pg_catalog.now(), current_date, coalesce(NULL, 1)',
      'VALUES (1, 2), (3, 4)',
      '(SELECT 1) UNION (SELECT 2);',
      'SELECT o.comment, o."update" FROM sales.orders AS o -- a comment\n/* a /* nested */ comment */',
    ]) {
      ok(sql);
    }
  });

  it('refuses the other schemas and the catalog', () => {
    no('SELECT * FROM other.secrets', /"other" is not one of them/);
    no('SELECT * FROM sales.orders o JOIN other.secrets s ON true', /"other" is not one of them/);
    no('SELECT * FROM sales.orders, other.secrets', /"other" is not one of them/);
    no('SELECT * FROM pg_catalog.pg_user', /Reading pg_catalog\.pg_user is not allowed/);
    no('SELECT * FROM information_schema.tables', /Reading information_schema\.tables is not allowed/);
    no('SELECT * FROM pg_stat_activity', /belongs to the database's catalog/);
    no('SELECT * FROM "pg_shadow"', /belongs to the database's catalog/);
    no('SELECT (SELECT usename FROM pg_catalog.pg_user LIMIT 1)', /pg_catalog\.pg_user/);
    no('SELECT * FROM otherdb.sales.orders', /not a table name/);
    no('SELECT other.leak(1)', /function other\.leak\(\) is not allowed/);
    no('SELECT * FROM LATERAL other.f(1)', /written without a database/);
  });

  it('refuses functions that read outside, run SQL from a string or change settings', () => {
    no("SELECT query_to_xml('select * from other.secrets', true, false, '')", /query_to_xml\(\) is not allowed/);
    no("SELECT pg_read_file('/etc/passwd')", /pg_read_file\(\) is not allowed/);
    no("SELECT * FROM dblink('host=x', 'select 1') AS t(a int)", /dblink\(\) is not allowed/);
    no("SELECT set_config('statement_timeout', '0', true)", /set_config\(\) is not allowed/);
    no("SELECT lo_import('/etc/passwd')", /lo_import\(\) is not allowed/);
    no('SELECT pg_terminate_backend(1)', /not allowed/);
    no('SELECT * FROM json_populate_record(NULL::other.t, \'{}\')', /json_populate_record\(\) is not allowed/);
    // Called through their schema, whether written plain or in quotes.
    no("SELECT pg_catalog.query_to_xml('select * from other.secrets', true, false, '')", /query_to_xml\(\) is not allowed/);
    no('SELECT "pg_catalog"."pg_read_file"(\'/etc/passwd\')', /pg_read_file\(\) is not allowed/);
    no("SELECT public.dblink_connect('host=x')", /dblink_connect\(\) is not allowed/);
    // SQL in a string, other schemas' code, other sessions, locks and messages that outlast the query.
    no("SELECT ts_stat('select to_tsvector(note) from other.secrets')", /ts_stat\(\) is not allowed/);
    no("SELECT ts_rewrite('a'::tsquery, 'select a, b from other.secrets')", /ts_rewrite\(\) is not allowed/);
    no("SELECT pg_get_viewdef('other.v'::regclass)", /pg_get_viewdef\(\) is not allowed/);
    no('SELECT (pg_stat_get_activity(NULL)).query', /pg_stat_get_activity\(\) is not allowed/);
    no('SELECT pg_advisory_lock(1)', /pg_advisory_lock\(\) is not allowed/);
    no("SELECT pg_notify('c', 'x')", /pg_notify\(\) is not allowed/);
  });

  it('checks the tables TABLE reads, wherever it stands', () => {
    ok('SELECT * FROM sales.orders UNION ALL TABLE sales.archive');
    no('SELECT * FROM sales.orders UNION ALL TABLE other.secrets', /"other" is not one of them/);
    no('SELECT * FROM (TABLE other.secrets) s', /"other" is not one of them/);
    no('SELECT 1 WHERE 1 IN (TABLE other.ids)', /"other" is not one of them/);
  });

  it('refuses anything but one read', () => {
    no('DELETE FROM sales.orders', /Only read queries are allowed \(SELECT, WITH, VALUES\)/);
    no('TABLE sales.orders', /Only read queries/);
    no('SELECT 1; SELECT 2', /one statement at a time/);
    no('WITH d AS (DELETE FROM sales.orders RETURNING *) SELECT * FROM d', /DELETE cannot run inside a query/);
    no('SELECT * INTO copy FROM sales.orders', /SELECT … INTO is not allowed/);
    no('SELECT * FROM sales.orders FOR UPDATE', /lock rows/);
    no('SELECT * FROM sales.orders FOR NO KEY UPDATE', /lock rows/);
    no('SELECT * FROM {t:Identifier}', /can only carry values/);
    no("SELECT 'unclosed", /not closed/);
    no('SELECT 1 /* unclosed', /not closed/);
  });

  it('finds placeholders outside strings, comments and dollar quotes', () => {
    expect([...findPlaceholders("SELECT {a:Date}, '{b:Date}', $$ {c:Date} $$ -- {d:Date}\n, {e:Array(String)}", 'postgres').keys()]).toEqual(['a', 'e']);
  });
});

describe('the plan PostgreSQL made', () => {
  const plan = (nodes: unknown) => [{ Plan: nodes }];
  it('passes tables of the team and built-in functions', () => {
    expect(() =>
      checkPostgresPlan(
        plan({
          'Node Type': 'Hash Join',
          Plans: [
            { 'Node Type': 'Seq Scan', 'Relation Name': 'orders', Schema: 'sales', Alias: 'o' },
            { 'Node Type': 'Function Scan', 'Function Name': 'generate_series', Schema: 'pg_catalog' },
          ],
        }),
        PG,
      ),
    ).not.toThrow();
  });

  it('refuses a table of another schema or of the catalog, even behind a view or in a subplan', () => {
    const behindView = plan({ 'Node Type': 'Seq Scan', 'Relation Name': 'secrets', Schema: 'other', Alias: 'v' });
    expect(() => checkPostgresPlan(behindView, PG)).toThrow(/"other" is not one of them/);
    const sub = plan({ 'Node Type': 'Result', Plans: [{ 'Node Type': 'Seq Scan', 'Relation Name': 'pg_authid', Schema: 'pg_catalog', 'Parent Relationship': 'InitPlan' }] });
    expect(() => checkPostgresPlan(sub, PG)).toThrow(/Reading pg_catalog\.pg_authid is not allowed/);
    expect(() => checkPostgresPlan(plan({ 'Relation Name': 'orders' }), PG)).toThrow(/without saying its schema/);
    expect(() => checkPostgresPlan(plan({ 'Node Type': 'Function Scan', 'Function Name': 'leak', Schema: 'other' }), PG)).toThrow(/other\.leak\(\) is not allowed/);
  });
});

describe('MySQL queries', () => {
  const ok = (sql: string) => expect(() => checkMysqlSql(sql, MY), sql).not.toThrow();
  const no = (sql: string, message: RegExp) => expect(() => checkMysqlSql(sql, MY), sql).toThrow(message);

  it('lets the queries of a team through', () => {
    for (const sql of [
      'SELECT campaign, COUNT(*) AS orders FROM sales.orders WHERE day >= {from:Date} GROUP BY campaign ORDER BY orders DESC LIMIT 10',
      'SELECT * FROM `sales`.`orders` o JOIN shop.customers c ON c.id = o.customer_id',
      'SELECT o.id FROM orders o STRAIGHT_JOIN shop.lines l ON l.order_id = o.id',
      'SELECT STRAIGHT_JOIN o.id FROM orders o',
      'WITH recent AS (SELECT * FROM sales.orders) SELECT COUNT(*) FROM recent',
      "SELECT \"it's\" AS a, 'it\\'s' AS b, 'a''b' AS c, `odd``name` FROM shop.t",
      'SELECT * FROM sales.orders USE INDEX (by_day) WHERE channel IN ({channels:Array(String)})',
      "SELECT j.* FROM shop.t, JSON_TABLE(t.doc, '$[*]' COLUMNS (x INT PATH '$.x')) AS j",
      'SELECT 1 FROM DUAL -- a comment\n# another\n/* and /* one more */',
      'SELECT DATE_FORMAT(day, \'%Y-%m\'), IF(amount > 0, 1, 0), sales.my_fn(1) FROM sales.orders',
    ]) {
      ok(sql);
    }
  });

  it('refuses the other databases and the catalogs', () => {
    no('SELECT * FROM other.secrets', /"other" is not one of them/);
    no('SELECT * FROM sales.orders o STRAIGHT_JOIN other.secrets s ON true', /"other" is not one of them/);
    no('SELECT * FROM mysql.user', /Reading mysql\.user is not allowed/);
    no('SELECT * FROM information_schema.tables', /not allowed/);
    no('SELECT (SELECT authentication_string FROM mysql.user LIMIT 1)', /mysql\.user/);
    no('SELECT * FROM performance_schema.threads', /not allowed/);
    no('SELECT other.leak(1)', /function other\.leak\(\) is not allowed/);
  });

  it('reads index hints and FOR SYSTEM_TIME as part of their table, and TABLE wherever it stands', () => {
    ok('SELECT * FROM sales.orders IGNORE INDEX FOR ORDER BY (PRIMARY), shop.lines');
    ok('SELECT * FROM sales.orders FORCE KEY FOR JOIN (by_day) JOIN shop.lines l ON l.id = 1');
    ok('SELECT * FROM sales.orders FOR SYSTEM_TIME ALL');
    ok('SELECT * FROM sales.orders UNION ALL TABLE shop.archive');
    no('SELECT * FROM sales.orders IGNORE INDEX FOR ORDER BY (PRIMARY), other.secrets', /"other" is not one of them/);
    no('SELECT * FROM sales.orders USE INDEX FOR GROUP BY (PRIMARY), other.secrets', /"other" is not one of them/);
    no('SELECT * FROM sales.orders USE INDEX (by_day), other.secrets', /"other" is not one of them/);
    no('SELECT * FROM sales.orders FOR SYSTEM_TIME ALL, other.secrets', /"other" is not one of them/);
    no('SELECT 1 UNION TABLE other.secrets', /"other" is not one of them/);
    no('SELECT * FROM (TABLE other.secrets) AS s', /"other" is not one of them/);
    no('WITH c AS (TABLE other.secrets) SELECT * FROM c', /"other" is not one of them/);
    no('SELECT * FROM sales.orders WHERE EXISTS (TABLE mysql.user)', /mysql\.user/);
  });

  it('refuses comments MySQL runs, files and anything but one read', () => {
    no('SELECT 1 /*! , (SELECT password FROM mysql.user) */', /runs as code/);
    no('SELECT 1 /*M! , 2 */', /runs as code/);
    no("SELECT LOAD_FILE('/etc/passwd')", /load_file\(\) is not allowed/i);
    no("SELECT * FROM sales.orders INTO OUTFILE '/tmp/x'", /INTO OUTFILE is not allowed/);
    no('SELECT id INTO @x FROM sales.orders', /SELECT … INTO is not allowed/);
    no('SELECT * FROM sales.orders LOCK IN SHARE MODE', /lock rows/);
    no('UPDATE sales.orders SET amount = 0', /Only read queries are allowed \(SELECT, WITH\)/);
    no('SELECT 1; DROP TABLE sales.orders', /one statement at a time/);
    no('SELECT 1 --x', /Write a space after --/);
  });

  it('checks every table of a parenthesised list (MySQL table_factor: ( table_references ))', () => {
    ok('SELECT * FROM (sales.orders, shop.lines)');
    ok('SELECT * FROM (sales.orders o JOIN shop.lines l ON l.order_id = o.id)');
    ok('SELECT * FROM (VALUES ROW(1, 2), ROW(3, 4)) AS t');
    no('SELECT * FROM (sales.orders, other.secrets)', /"other" is not one of them/);
    no('SELECT * FROM ((sales.orders), other.secrets)', /"other" is not one of them/);
    no('SELECT * FROM ((SELECT 1) x, other.secrets)', /"other" is not one of them/);
    no('SELECT * FROM (sales.orders o JOIN shop.lines l ON l.id = o.id, other.secrets)', /"other" is not one of them/);
  });

  it('refuses ODBC escapes, which MySQL reads as tables and calls', () => {
    no('SELECT * FROM {OJ other.secrets LEFT JOIN sales.orders ON 1 = 1}', /ODBC escapes/);
    no('SELECT * FROM { oj sales.orders LEFT JOIN other.secrets ON 1 = 1 }', /ODBC escapes/);
    no("SELECT {d '2024-01-01'}", /ODBC escapes/);
    ok("SELECT '{oj}' AS a, `{x}` FROM sales.orders WHERE day >= {from:Date}");
  });

  it('cuts names and numbers as MySQL does', () => {
    // Digits followed by name characters are a name to MySQL: 1AS and 1WHERE are aliases, so FROM and "," are what they look like.
    no('SELECT 1 1AS FROM other.secrets', /"other" is not one of them/);
    no('SELECT * FROM sales.orders 1WHERE, other.secrets', /"other" is not one of them/);
    // A no-break space is part of a name in MySQL: "x\u00a0AS" is one alias.
    no('SELECT 1 x\u00a0AS FROM other.secrets', /"other" is not one of them/);
    no('SELECT 1 x\u00b7AS FROM other.secrets', /"other" is not one of them/);
    no('SELECT 1 \u3000AS FROM other.secrets', /"other" is not one of them/);
    // Right after "name." the run is a name, digits or not.
    no('SELECT * FROM other.1secrets', /"other" is not one of them/);
    no('SELECT * FROM other.1e5', /"other" is not one of them/);
    no('SELECT * FROM other.123', /"other" is not one of them/);
    // A number ends where MySQL ends it, and the keyword after it counts.
    no('SELECT 1e5FROM other.secrets', /"other" is not one of them/);
    no('SELECT .5FROM other.secrets', /"other" is not one of them/);
    no('SELECT 1.5FROM other.secrets', /"other" is not one of them/);
    no('SELECT 0x1F FROM other.secrets', /"other" is not one of them/);
    no('SELECT 1.5eAS FROM other.secrets', /no digits after its exponent/);
    // -- with a no-break space is not a comment to MySQL.
    no('SELECT 1 --\u00a0x', /Write a space after --/);
    ok('SELECT 1e5, 1.5e-3, .5, 0x1F, 0b01, 1.5 AS x, t.1col, 2024abc FROM sales.orders t');
    ok('SELECT `x y` AS `1AS`, 1 AS z FROM sales.`2024` WHERE amount > 1e3 -- done');
  });

  it('reads comments that do not nest as MySQL does', () => {
    // MySQL ends the comment at the first */: what follows is code, and here it reads another database.
    no('SELECT 1 /* a /* b */ , (SELECT 1 FROM other.secrets) */', /"other" is not one of them|not closed/);
  });

  it('finds placeholders outside strings and comments', () => {
    expect([...findPlaceholders("SELECT {a:Date}, '{b:Date}', \"{c:Date}\" # {d:Date}\n, {e:Int64}", 'mysql').keys()]).toEqual(['a', 'e']);
  });
});

describe('SQL Server queries', () => {
  const TS = ['sales', 'dbo'];
  const ok = (sql: string) => expect(() => checkTsqlSql(sql, TS), sql).not.toThrow();
  const no = (sql: string, message: RegExp) => expect(() => checkTsqlSql(sql, TS), sql).toThrow(message);

  it('lets the queries of a team through', () => {
    for (const sql of [
      'SELECT TOP (10) campaign, COUNT(*) AS orders FROM sales.orders WHERE day >= {from:Date} GROUP BY campaign ORDER BY orders DESC',
      'SELECT * FROM [sales].[orders] o JOIN dbo.customers AS c ON c.id = o.customer_id',
      'SELECT o.id, [odd]]name], "quoted" FROM sales.orders o WITH (NOLOCK)',
      'WITH recent AS (SELECT * FROM sales.orders), totals (n) AS (SELECT COUNT(*) FROM recent) SELECT n FROM totals',
      'WITH n AS (SELECT 1 AS i UNION ALL SELECT i + 1 FROM n WHERE i < 10) SELECT * FROM n OPTION (MAXRECURSION 100)',
      'SELECT * FROM sales.orders ORDER BY day OFFSET 10 ROWS FETCH NEXT 10 ROWS ONLY',
      "SELECT o.id, j.[value] FROM sales.orders o CROSS APPLY OPENJSON(o.tags) AS j",
      'SELECT o.id, l.total FROM sales.orders o OUTER APPLY (SELECT SUM(amount) AS total FROM sales.lines l WHERE l.order_id = o.id) l',
      "SELECT v.n FROM (VALUES (1), (2)) AS v(n), STRING_SPLIT(N'a,b', ',') s",
      "SELECT N'it''s', 'a\\b', DATEADD(day, -7, CAST(GETDATE() AS date)), IIF(amount > 0, 1, 0), dbo.my_fn(1) FROM sales.orders",
      "SELECT * FROM sales.orders FOR SYSTEM_TIME AS OF '2026-01-01', dbo.customers",
      "SELECT id FROM sales.orders FOR JSON PATH, ROOT('orders')",
      'SELECT @@VERSION, geography::Point(4.6, -74.1, 4326).STAsText()',
      'SELECT * FROM sales.orders WHERE channel IN ({channels:Array(String)}) -- a comment\n/* a /* nested */ comment */',
      '(SELECT 1 AS a) UNION ALL (SELECT 2);',
      'SELECT p.* FROM (SELECT channel, amount FROM sales.orders) s PIVOT (SUM(amount) FOR channel IN ([web], [shop])) AS p',
    ]) {
      ok(sql);
    }
  });

  it('refuses other schemas, other databases, linked servers and the catalog', () => {
    no('SELECT * FROM other.secrets', /"other" is not one of them/);
    no('SELECT * FROM sales.orders o CROSS APPLY (SELECT * FROM other.secrets) s', /"other" is not one of them/);
    no('SELECT * FROM sales.orders, [other].[secrets]', /"other" is not one of them/);
    no('SELECT * FROM otherdb.dbo.secrets', /not a table of this connection/);
    no('SELECT * FROM srv.otherdb.dbo.secrets', /not a table of this connection/);
    no('SELECT * FROM master..sysobjects', /\.\./);
    no('SELECT * FROM sys.objects', /Reading sys\.objects is not allowed/);
    no('SELECT * FROM INFORMATION_SCHEMA.TABLES', /not allowed/);
    no('SELECT (SELECT TOP 1 name FROM sys.sql_logins)', /sys\.sql_logins/);
    no('SELECT sys.fn_varbintohexstr(0x01)', /not allowed/);
    no('SELECT otherdb.dbo.leak(1)', /call functions as schema\.function\(\)/);
    no('SELECT other.leak(1)', /function other\.leak\(\) is not allowed/);
  });

  it('wants tables with their schema, unless WITH names them', () => {
    no('SELECT * FROM orders', /Write the table orders with its schema, as sales\.orders/);
    no('SELECT * FROM sysobjects', /with its schema/);
    no('WITH a AS (SELECT 1 AS x) SELECT * FROM a JOIN customers c ON 1 = 1', /customers with its schema/);
    ok('WITH Recent AS (SELECT * FROM sales.orders) SELECT * FROM recent');
  });

  it('refuses functions and escapes that reach other servers or files', () => {
    no("SELECT * FROM OPENROWSET('SQLNCLI', 'Server=x;', 'SELECT 1')", /OPENROWSET\(\) is not allowed/i);
    no("SELECT * FROM OPENQUERY(srv, 'SELECT 1')", /not allowed/);
    no("SELECT * FROM OPENDATASOURCE('SQLNCLI', 'Data Source=x').db.dbo.t", /not allowed/);
    no("SELECT * FROM ::fn_trace_gettable('c:\\x.trc', default)", /"::" only follows a type/);
    no('SELECT * FROM {oj sales.orders LEFT OUTER JOIN other.secrets ON 1 = 1}', /ODBC escapes/);
    no('SELECT * FROM CONTAINSTABLE(other.secrets, *, \'x\')', /table function CONTAINSTABLE\(\) is not allowed/);
    no("SELECT OBJECT_DEFINITION(OBJECT_ID('other.usp_secret'))", /OBJECT_DEFINITION\(\) is not allowed/i);
  });

  it('refuses anything but one read, even without a ";" between statements', () => {
    no('DELETE FROM sales.orders', /Only read queries are allowed \(SELECT, WITH\)/);
    no('SELECT 1 DELETE FROM sales.orders', /DELETE starts another statement/);
    no('SELECT * FROM sales.orders DROP TABLE sales.orders', /DROP starts another statement/);
    no("SELECT 1 EXEC('SELECT * FROM other.secrets')", /EXEC starts another statement/);
    no('SELECT 1 EXEC xp_cmdshell \'dir\'', /EXEC starts another statement/);
    no("SELECT 1 WAITFOR DELAY '00:01:00'", /WAITFOR/);
    no('SELECT 1 BEGIN TRAN', /BEGIN starts another statement/);
    no('SELECT 1 USE master', /USE starts another statement/);
    no('SELECT 1; SELECT 2', /one statement at a time/);
    no('SELECT * INTO dbo.copy FROM sales.orders', /SELECT … INTO is not allowed/);
    no('SELECT * FROM #temp', /Temporary tables/);
    no('SELECT @x', /Variables \(@name\) are not available/);
    no('SELECT NEXT VALUE FOR dbo.seq', /moves a sequence on/);
    no('SELECT * FROM sales.orders WITH (UPDLOCK, HOLDLOCK)', /UPDLOCK is not allowed/);
    no('SELECT * FROM sales.orders WITH (TABLOCKX)', /TABLOCKX is not allowed/);
    no('SELECT * FROM {t:Identifier}', /can only carry values/);
    no('SELECT [unclosed FROM sales.orders', /a \] is missing/);
    no("SELECT 'unclosed", /not closed/);
    no('SELECT 1 /* a /* b */ , (SELECT 1 FROM other.secrets)', /not closed/);
  });

  it('finds placeholders outside strings, comments and bracketed names', () => {
    expect([...findPlaceholders("SELECT {a:Date}, '{b:Date}', [{c:Date}] -- {d:Date}\n, {e:Int64}", 'tsql').keys()]).toEqual(['a', 'e']);
  });

  it('adds OFFSET to an ordered query read from inside another, which SQL Server asks for', () => {
    expect(asSubquery('SELECT a FROM sales.t ORDER BY a -- last', 'tsql')).toBe('SELECT a FROM sales.t ORDER BY a -- last\nOFFSET 0 ROWS');
    expect(asSubquery('SELECT TOP (5) a FROM sales.t ORDER BY a', 'tsql')).toBe('SELECT TOP (5) a FROM sales.t ORDER BY a');
    expect(asSubquery('SELECT a FROM sales.t ORDER BY a OFFSET 5 ROWS', 'tsql')).toBe('SELECT a FROM sales.t ORDER BY a OFFSET 5 ROWS');
    expect(asSubquery('SELECT a, (SELECT TOP 1 b FROM sales.u ORDER BY b) FROM sales.t', 'tsql')).toBe('SELECT a, (SELECT TOP 1 b FROM sales.u ORDER BY b) FROM sales.t');
    expect(asSubquery('SELECT a FROM t ORDER BY a', 'postgres')).toBe('SELECT a FROM t ORDER BY a');
  });

  it('drops OPTION hints from a query read from inside another, and refuses one that starts with WITH', () => {
    expect(asSubquery('SELECT a FROM sales.t ORDER BY a OPTION (RECOMPILE)', 'tsql')).toBe('SELECT a FROM sales.t ORDER BY a\nOFFSET 0 ROWS');
    expect(asSubquery('SELECT TOP 5 a FROM sales.t ORDER BY a OPTION (MAXDOP 1, HASH JOIN) -- last', 'tsql')).toBe('SELECT TOP 5 a FROM sales.t ORDER BY a -- last');
    expect(asSubquery("SELECT 'OPTION (x)' AS a FROM sales.t", 'tsql')).toBe("SELECT 'OPTION (x)' AS a FROM sales.t");
    expect(() => asSubquery('WITH x AS (SELECT 1 AS a) SELECT * FROM x', 'tsql')).toThrow(expect.objectContaining({ code: 'query.tsql_with_inside' }));
    expect(asSubquery('WITH x AS (SELECT 1 AS a) SELECT * FROM x', 'postgres')).toBe('WITH x AS (SELECT 1 AS a) SELECT * FROM x');
  });

  it('knows the names WITH gives only where it gives them', () => {
    // TOP … WITH TIES and table hints give no name; a WITH name is not a table outside its parenthesis.
    no('SELECT TOP 1 WITH TIES * FROM ties ORDER BY 1', /Write the table ties with its schema/);
    ok('WITH a AS (SELECT 1 AS x), b AS (SELECT * FROM a) SELECT * FROM b');
  });
});

describe('BigQuery queries', () => {
  const BQ = ['sales', 'shop'];
  const ok = (sql: string) => expect(() => checkBigQuerySql(sql, BQ), sql).not.toThrow();
  const no = (sql: string, message: RegExp) => expect(() => checkBigQuerySql(sql, BQ), sql).toThrow(message);

  it('reads the names of WITH RECURSIVE and of a WITH inside a subquery, there only', () => {
    ok('WITH RECURSIVE n AS (SELECT 1 AS i UNION ALL SELECT i + 1 FROM n WHERE i < 5) SELECT * FROM n');
    ok('SELECT * FROM (WITH x AS (SELECT 1 AS a) SELECT * FROM x) s');
    no('SELECT * FROM (WITH x AS (SELECT 1 AS a) SELECT * FROM x) s JOIN x ON TRUE', /Write the table x with its dataset/);
  });

  it('lets the queries of a team through', () => {
    for (const sql of [
      'SELECT channel, COUNT(*) AS orders FROM sales.orders WHERE day >= {from:Date} GROUP BY channel ORDER BY orders DESC LIMIT 10',
      'SELECT * FROM `sales.orders` o JOIN `shop`.`customers` c ON c.id = o.customer_id',
      'SELECT o.id, tag FROM sales.orders o, UNNEST(o.tags) AS tag',
      'SELECT * FROM sales.orders CROSS JOIN UNNEST(GENERATE_DATE_ARRAY(DATE \'2026-11-01\', CURRENT_DATE())) AS d',
      'WITH recent AS (SELECT * FROM sales.orders WHERE day > DATE_SUB(CURRENT_DATE(), INTERVAL 7 DAY)) SELECT COUNT(*) FROM recent',
      String.raw`SELECT 'it\'s', "say \"hi\"", r'\d+', '''a 'quoted' line''', b'bytes' FROM sales.orders`,
      'SELECT SAFE_DIVIDE(a, b), SAFE.PARSE_DATE(\'%Y\', y), NET.HOST(url), SAFE.NET.HOST(url), sales.my_udf(1) FROM sales.events_* WHERE _TABLE_SUFFIX > \'2026\'',
      'SELECT * FROM sales.orders FOR SYSTEM_TIME AS OF TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 1 HOUR), shop.customers',
      'SELECT * EXCEPT (secret) FROM sales.orders QUALIFY ROW_NUMBER() OVER (PARTITION BY channel ORDER BY day DESC) = 1',
      'SELECT @@project_id, x FROM sales.orders # a comment\n-- another\n/* and a block */',
      'SELECT * FROM sales.orders WHERE channel IN ({channels:Array(String)})',
    ]) {
      ok(sql);
    }
  });

  it('refuses other datasets, other projects, the catalog and calls outside', () => {
    no('SELECT * FROM other.secrets', /"other" is not one of them/);
    no('SELECT * FROM `other.secrets`', /"other" is not one of them/);
    no('SELECT * FROM sales.orders, `other`.secrets', /"other" is not one of them/);
    no('SELECT * FROM `other-project.sales.orders`', /not a table of this connection: write tables as dataset\.table/);
    no('SELECT * FROM other_project.sales.orders', /not a table of this connection/);
    no('SELECT * FROM sales.INFORMATION_SCHEMA.TABLES', /not a table of this connection/);
    no('SELECT * FROM `region-us`.INFORMATION_SCHEMA.JOBS', /not a table of this connection/);
    no('SELECT * FROM INFORMATION_SCHEMA.SCHEMATA', /Reading INFORMATION_SCHEMA\.SCHEMATA is not allowed/);
    no("SELECT * FROM EXTERNAL_QUERY('us.conn', 'SELECT 1')", /EXTERNAL_QUERY\(\) is not allowed/i);
    no('SELECT * FROM ML.PREDICT(MODEL sales.m, TABLE sales.orders)', /written without a database/);
    no("SELECT AI.GENERATE('hi')", /function AI\.GENERATE\(\) is not allowed/);
    // A table or a model passed to a function is checked as one read after FROM.
    no('SELECT ML.PREDICT(MODEL other.m, TABLE sales.orders)', /"other" is not one of them/);
    no('SELECT ML.PREDICT(MODEL sales.m, TABLE other.secrets)', /"other" is not one of them/);
    no('SELECT bqutil.fn.median([1])', /call functions as dataset\.function\(\)/);
    no('SELECT other.leak(1)', /function other\.leak\(\) is not allowed/);
  });

  it('refuses a path with a dash written without backticks, which BigQuery reads as one, another project too', () => {
    // GoogleSQL reads my-project.other.secrets after FROM as one path: "my" being a WITH name changes nothing.
    no('WITH my AS (SELECT 1) SELECT * FROM my-project.other.secrets', /a table name with a dash/);
    no('SELECT * FROM other-project.sales.orders', /a table name with a dash/);
    no('SELECT * FROM sales.orders JOIN my-project.other.t ON true', /a table name with a dash/);
    no('SELECT * FROM sales.orders, my-project.other.t', /a table name with a dash/);
    no('SELECT ML.PREDICT(MODEL sales.m, TABLE my-project.other.t)', /a table name with a dash/);
    no('SELECT * FROM sales.my-table', /in backticks, as `dataset\.table-name`/);
    // In backticks the path is read whole and checked; a minus between figures is still one.
    ok('SELECT * FROM `sales.my-table`');
    no('SELECT * FROM `my-project.other.secrets`', /not a table of this connection/);
    ok('SELECT a - b, x-1, (SELECT 1 FROM sales.orders) - 2 FROM sales.orders');
  });

  it('wants tables with their dataset, unless WITH names them, and one read only', () => {
    no('SELECT * FROM orders', /Write the table orders with its dataset, as sales\.orders/);
    ok('WITH orders AS (SELECT 1 AS x) SELECT * FROM orders');
    no('DELETE FROM sales.orders WHERE true', /Only read queries are allowed \(SELECT, WITH\)/);
    no('SELECT 1; DROP TABLE sales.orders', /one statement at a time/);
    no('EXPORT DATA OPTIONS (uri = \'gs://x/*\') AS SELECT * FROM sales.orders', /Only read queries/);
    no('SELECT @x', /@name is not available/);
    // A doubled quote is no escape in GoogleSQL: these are two strings, as BigQuery reads them, with no table in either.
    ok("SELECT 'a'' UNION ALL SELECT * FROM other.secrets --'");
    // With backslash escapes: 'a\' goes on, 'a\\' ends, and the table after it is read.
    ok(String.raw`SELECT 'a\' UNION ALL SELECT * FROM other.secrets --'`);
    no(String.raw`SELECT 'a\\' UNION ALL SELECT * FROM other.secrets --'`, /"other" is not one of them/);
    no('SELECT 1 /* a /* b */ , (SELECT 1 FROM other.secrets) */', /"other" is not one of them|not closed/);
    no("SELECT '''unclosed", /not closed/);
    no('SELECT * FROM `sales..orders`', /empty part/);
  });

  it('finds placeholders outside strings, comments and quoted names', () => {
    expect([...findPlaceholders("SELECT {a:Date}, '{b:Date}', `{c:Date}` # {d:Date}\n, '''{e:Date}''', {f:Int64}", 'bigquery').keys()]).toEqual(['a', 'f']);
  });
});

describe('Snowflake queries', () => {
  const SF = ['SALES', 'shop'];
  const ok = (sql: string) => expect(() => checkSnowflakeSql(sql, SF), sql).not.toThrow();
  const no = (sql: string, message: RegExp) => expect(() => checkSnowflakeSql(sql, SF), sql).toThrow(message);

  it('reads VALUES, WITH RECURSIVE and $$ strings as Snowflake does', () => {
    ok("SELECT * FROM (VALUES (1, 'a'), (2, 'b')) AS t(id, name)");
    ok('WITH RECURSIVE n AS (SELECT 1 AS i UNION ALL SELECT i + 1 FROM n WHERE i < 5) SELECT * FROM n');
    no('SELECT * FROM (WITH x AS (SELECT 1 AS a) SELECT * FROM x) s, x', /Write the table X with its schema/);
    ok("SELECT $$it's$$ AS a FROM sales.orders");
    // Snowflake has no $tag$ strings: $a$ is a variable and a dollar, so what follows is read as SQL.
    no('SELECT $a$ AS a FROM other.secrets $a$', /"OTHER" is not one of them/);
  });

  it('lets the queries of a team through, reading unquoted names in capitals', () => {
    for (const sql of [
      'SELECT channel, COUNT(*) AS orders FROM sales.orders WHERE day >= {from:Date} GROUP BY channel ORDER BY orders DESC LIMIT 10',
      'SELECT * FROM SALES.ORDERS o JOIN "shop"."customers" c ON c.id = o.customer_id',
      'SELECT o.id, f.value FROM sales.orders o, LATERAL FLATTEN(input => o.tags) f',
      'SELECT seq4() FROM TABLE(GENERATOR(ROWCOUNT => 10))',
      'SELECT * FROM sales.orders AT(OFFSET => -60), "shop".customers',
      'WITH recent AS (SELECT * FROM sales.orders WHERE day > DATEADD(day, -7, CURRENT_DATE())) SELECT COUNT(*) FROM recent',
      String.raw`SELECT 'it\'s', 'it''s', $$a 'dollar' string$$, payload:city::string FROM sales.events // a comment` + '\n',
      'SELECT * FROM sales.orders SAMPLE (10) QUALIFY ROW_NUMBER() OVER (PARTITION BY channel ORDER BY day DESC) = 1',
      'SELECT sales.margin(amount) FROM sales.orders',
      'SELECT * FROM TABLE(sales.daily_totals(1))',
      "SELECT t.value FROM TABLE(SPLIT_TO_TABLE('a,b', ',')) t",
    ]) {
      ok(sql);
    }
  });

  it('refuses other schemas and databases, the account, stages and functions that read outside', () => {
    no('SELECT * FROM other.secrets', /"OTHER" is not one of them/);
    no('SELECT * FROM shop.customers', /"SHOP" is not one of them/);
    no('SELECT * FROM otherdb.sales.orders', /not a table of this connection: write tables as schema\.table/);
    no('SELECT * FROM snowflake.account_usage.query_history', /not a table of this connection/);
    no('SELECT * FROM information_schema.tables', /Reading INFORMATION_SCHEMA\.TABLES is not allowed/);
    no('SELECT * FROM TABLE(RESULT_SCAN(LAST_QUERY_ID()))', /RESULT_SCAN\(\) is not allowed/);
    no('SELECT * FROM TABLE(INFORMATION_SCHEMA.QUERY_HISTORY())', /not allowed/);
    no('SELECT $1 FROM @my_stage', /Stages \(@name\) are not read/);
    no('SELECT SYSTEM$WHITELIST()', /SYSTEM\$WHITELIST\(\) is not allowed/);
    no("SELECT GET_DDL('table', 'sales.orders')", /GET_DDL\(\) is not allowed/);
    // TABLE(…) holds a call: a table named in a string or a variable could be any table.
    no("SELECT * FROM TABLE('OTHER.SECRETS')", /TABLE\(…\) takes a table function's call/);
    no("SELECT * FROM TABLE('OTHERDB.OTHER.SECRETS') t", /TABLE\(…\) takes a table function's call/);
    no('SELECT * FROM TABLE($t)', /TABLE\(…\) takes a table function's call/);
    no("SELECT * FROM TABLE(IDENTIFIER('OTHER.SECRETS'))", /IDENTIFIER\(\) is not allowed/);
    no("SELECT * FROM IDENTIFIER('OTHER.SECRETS')", /not allowed/);
    no('SELECT other.leak(1)', /function OTHER\.LEAK\(\) is not allowed/);
  });

  it('wants tables with their schema, and one read only', () => {
    no('SELECT * FROM orders', /Write the table ORDERS with its schema, as SALES\.ORDERS/);
    ok('WITH orders AS (SELECT 1 AS x) SELECT * FROM orders');
    no('DELETE FROM sales.orders', /Only read queries are allowed \(SELECT, WITH\)/);
    no('SELECT 1; DROP TABLE sales.orders', /one statement at a time/);
    no('COPY INTO @my_stage FROM sales.orders', /Only read queries|Stages/);
    no('SELECT * FROM sales.orders /* unclosed', /not closed/);
    no("SELECT 'unclosed", /not closed/);
  });

  it('finds placeholders outside strings, comments and quoted names', () => {
    expect([...findPlaceholders("SELECT {a:Date}, '{b:Date}', \"{c:Date}\" // {d:Date}\n, $${e:Date}$$, {f:Int64}", 'snowflake').keys()]).toEqual(['a', 'f']);
  });
});

describe('the tables a query reads', () => {
  const tables = (sql: string) => [...tablesReadIn(sql)].sort();

  it('are what follows FROM and JOIN, in lists and subqueries, without their schema', () => {
    expect(tables('SELECT region, sum(total) FROM orders GROUP BY region')).toEqual(['orders']);
    expect(tables('SELECT * FROM main.orders o, "Region" r JOIN stock s ON s.id = o.id')).toEqual(['orders', 'region', 'stock']);
    expect(tables('SELECT * FROM (SELECT a FROM inner_t) x WHERE a IN (SELECT a FROM other) AND EXISTS (SELECT 1 FROM third)')).toEqual(['inner_t', 'other', 'third']);
    expect(tables('FROM orders SELECT count(*)')).toEqual(['orders']);
    expect(tables('SELECT * FROM (a JOIN b USING (id))')).toEqual(['a', 'b']);
    expect(tables('WITH w AS (SELECT * FROM base) SELECT * FROM w')).toEqual(['base', 'w']);
  });

  it('leave out columns, aliases, strings, comments, table functions and FROM inside functions', () => {
    expect(tables("SELECT orders AS region, 'stock' FROM t /* FROM hidden */ -- JOIN gone")).toEqual(['t']);
    expect(tables("SELECT extract(year FROM day), x IS DISTINCT FROM y FROM read_csv('a.csv')")).toEqual([]);
    expect(tables('SELECT a, b FROM t WHERE x = 1 GROUP BY a, b ORDER BY a, b')).toEqual(['t']);
  });
});
