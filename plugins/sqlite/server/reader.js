/*
 * A process that reads one SQLite database file, opened read-only, answering
 * one question at a time from the connector (index.js): the tables, a table's
 * columns, or a query's rows. Extensions stay off, so SQL can only read.
 */
import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync(process.argv[2], { readOnly: true, allowExtension: false });

/** A declared SQLite type in the words the dashboards read (numbers, dates and times). */
function typeName(declared) {
  const t = String(declared ?? '').toUpperCase();
  if (/INT/.test(t)) return 'INTEGER';
  if (/REAL|FLOA|DOUB/.test(t)) return 'REAL';
  if (/DEC|NUM/.test(t)) return 'NUMERIC';
  if (/^DATE$/.test(t)) return 'DATE';
  if (/DATETIME|TIMESTAMP/.test(t)) return 'TIMESTAMP';
  return t ? 'TEXT' : null;
}

/** The type of a worked-out column (it has none declared), from its first value. */
function typeOfValues(rows, i) {
  const first = rows.find((r) => r[i] !== null && r[i] !== undefined)?.[i];
  if (typeof first === 'number' || typeof first === 'bigint') return rows.every((r) => r[i] === null || typeof r[i] === 'bigint' || Number.isInteger(r[i])) ? 'INTEGER' : 'REAL';
  if (typeof first === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(first)) return 'DATE';
  if (typeof first === 'string' && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(first)) return 'TIMESTAMP';
  return 'TEXT';
}

/** How much a row weighs as the platform keeps it (JSON), about. */
const weightOf = (value) => JSON.stringify(value, (_key, v) => (typeof v === 'bigint' ? String(v) : v instanceof Uint8Array ? 'x'.repeat(v.length * 2) : v)).length;

function answer(message) {
  if (message.op === 'tables') {
    return db
      .prepare("SELECT name, type FROM sqlite_schema WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name")
      .all()
      .map((t) => ({ database: 'main', name: t.name, engine: t.type === 'view' ? 'view' : 'table' }));
  }
  if (message.op === 'columns') {
    const columns = db.prepare('SELECT name, type FROM pragma_table_info(?)').all(message.table);
    // A table always has a column: none is a table that is not there.
    if (!columns.length) throw new Error(`there is no table main.${message.table}: list the tables to see them`);
    return columns.map((c) => ({ name: c.name, type: typeName(c.type) ?? 'TEXT' }));
  }
  const statement = db.prepare(message.sql);
  statement.setReturnArrays(true);
  // Integers as bigints: one past 2^53 (a 64-bit id) would otherwise fail the whole query. The platform turns them
  // into numbers, or text when a number cannot hold them exactly.
  statement.setReadBigInts(true);
  const rows = [];
  // What the platform keeps of the answer, about: no row is read past it (it marks the answer cut).
  let bytes = 0;
  for (const row of statement.iterate(...message.values)) {
    rows.push(row);
    if (rows.length >= message.maxRows) break;
    if (message.maxBytes) {
      bytes += weightOf(row);
      if (bytes > message.maxBytes) break;
    }
  }
  const columns = statement.columns().map((c, i) => ({ name: c.name, type: typeName(c.type) ?? typeOfValues(rows, i) }));
  return { columns, rows };
}

process.on('message', (message) => {
  try {
    process.send({ result: answer(message) });
  } catch (err) {
    process.send({ error: err instanceof Error ? err.message : String(err) });
  }
});
// When the server goes away, so does its reader.
process.on('disconnect', () => process.exit(0));
