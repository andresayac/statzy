/**
 * Which parameters of a ClickHouse query could name something the query reads.
 *
 * ClickHouse writes the value of a `{name:String}` placeholder into the query as a
 * plain string, and the value of a `{name:Identifier}` one as a name: either can end
 * up naming a database, a table or a dictionary (`merge({db:String}, …)`,
 * `dictGet({d:String}, …)`, `FROM {t:Identifier}`). A value of any other type is
 * wrapped in a conversion (`_CAST(value, 'Type')`), which the check of the parsed
 * query never takes for a name: that value is only data, whatever it is.
 *
 * So what the check answers for a query's text holds for every value of its
 * data-only parameters, and has to be asked again only when one of the others
 * changes. This reads the text more strictly than the server does: where it cannot
 * be sure what a placeholder is, the parameter counts as one that could name something.
 */

/**
 * Types whose value the server always wraps in a conversion: numbers, dates, booleans and UUIDs, with the SQL
 * names ClickHouse also takes for them. A list of what is known to be safe: String and every other name for it
 * (TEXT, VARCHAR, CHAR…) must not pass, and a name not listed here does not.
 */
const SCALAR =
  /^(?:U?Int(?:8|16|32|64|128|256)|Float(?:32|64)|Bool|Boolean|UUID|Date|Date32|DateTime|Timestamp|Int|Integer|BigInt|SmallInt|TinyInt|Float|Double|Real|DateTime\('[\w/+-]+'\)|DateTime64\(\d\)|DateTime64\(\d,'[\w/+-]+'\)|Decimal\(\d{1,2},\d{1,2}\)|Decimal(?:32|64|128|256)\(\d{1,2}\))$/i;

function dataOnly(type: string, depth = 0): boolean {
  if (SCALAR.test(type)) return true;
  if (depth >= 3) return false;
  const array = /^Array\((.*)\)$/i.exec(type);
  // A list of strings is converted as a whole: only a bare String is written as a plain string.
  if (array) return array[1] === 'String' || dataOnly(array[1]!, depth + 1);
  const nullable = /^Nullable\((.*)\)$/i.exec(type);
  return nullable ? SCALAR.test(nullable[1]!) : false;
}

const PLACEHOLDER = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*:([^]*)$/;
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The parameters, of those named, whose value could name a database, a table or a
 * dictionary in this query: every one that is not, everywhere it appears between
 * braces, a clean `{name:Type}` placeholder of a data-only type.
 */
export function nameParameters(sql: string, names: readonly string[]): string[] {
  // Every stretch between braces, wherever it is: the server reads fewer of them as placeholders
  // (none inside a string or a comment), never more.
  const stretches: string[] = [];
  let open = -1;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === '{') {
      // A brace inside braces, or one that closes nothing: where the server's placeholders begin and end cannot be told from here.
      if (open >= 0) return [...names];
      open = i;
    } else if (ch === '}') {
      if (open < 0) return [...names];
      stretches.push(sql.slice(open + 1, i));
      open = -1;
    }
  }
  if (open >= 0) return [...names];

  const data = new Set<string>();
  const naming = new Set<string>();
  for (const stretch of stretches) {
    const m = PLACEHOLDER.exec(stretch);
    if (m && dataOnly(m[2]!.trim().replace(/,\s+/g, ','))) {
      data.add(m[1]!);
      continue;
    }
    // Anything else between braces (a String, an Identifier, a type not known here, a comment in the middle,
    // a map): every parameter it mentions may be read there as a name.
    for (const name of names) {
      if (new RegExp(`(?:^|[^A-Za-z0-9_])${escaped(name)}(?:$|[^A-Za-z0-9_])`).test(stretch)) naming.add(name);
    }
  }
  return names.filter((name) => naming.has(name) || !data.has(name));
}

/** A value that is written to the server one way only, so two that differ never look the same here. */
export function plainValue(value: unknown): boolean {
  if (typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  return Array.isArray(value) && value.every(plainValue);
}
