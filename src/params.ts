import { z } from 'zod';
import { UserError } from './errors.js';
import { findNameParameters, findPlaceholders, type SqlDialect } from './sql-guard.js';

import { PARAM_TYPES, type ParamType } from './shared/params.js';

export { PARAM_TYPES, type ParamType };

export const ParamValue = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
  z.array(z.union([z.string(), z.number()])),
]);

export const ParamDefSchema = z.object({
  name: z
    .string()
    .regex(/^[A-Za-z_][A-Za-z0-9_]{0,62}$/, 'Use letters, digits and underscores; start with a letter or underscore'),
  type: z.enum(PARAM_TYPES),
  description: z.string().max(500).optional(),
  default: ParamValue.optional(),
  required: z.boolean().optional(),
});
export type ParamDef = z.infer<typeof ParamDefSchema>;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
// Hours 00-23, minutes and seconds 00-59; fractions of a second are dropped (a parameter is to the second).
const DATETIME = /^(\d{4}-\d{2}-\d{2})[ T]((?:[01]\d|2[0-3]):[0-5]\d)(:[0-5]\d)?(?:\.\d{1,9})?$/;

const TYPE_TEXT: Record<ParamType, string> = {
  string: 'a text',
  int: 'an integer',
  float: 'a number',
  date: 'a date like 2026-11-30',
  datetime: 'a date and time like 2026-11-30 14:00:00',
  bool: 'true or false',
  'string[]': 'a list of texts',
  'int[]': 'a list of integers',
  'float[]': 'a list of numbers',
};

const INTEGER = /^-?\d{1,80}$/;

/** An integer written in digits: a number when it is exact, else the digits themselves. */
function integer(digits: string): number | string {
  const n = Number(digits);
  return Number.isSafeInteger(n) ? n : digits.replace(/^(-?)0+(?=\d)/, '$1');
}

function toNumber(value: unknown): number | undefined {
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && value.trim() !== '') return Number(value);
  return undefined;
}

function validDate(value: string): boolean {
  const d = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(value);
}

const missing = (def: ParamDef) =>
  new UserError(`Missing parameter "${def.name}" (${TYPE_TEXT[def.type]}).`, 'invalid', 'param.missing', { p1: def.name, p2: def.type });

export function coerceValue(def: ParamDef, value: unknown): unknown {
  // No value is a value only for a parameter that may go without one: optional, or whose own default is none.
  if (value === null) {
    if (def.required === false || def.default === null) return null;
    throw missing(def);
  }
  switch (def.type) {
    case 'string':
      if (typeof value === 'string') return value;
      if (typeof value === 'number') return String(value);
      break;
    case 'int': {
      // Beyond 2^53 a number loses digits: such integers pass as their digits, which both databases bind exactly.
      if (typeof value === 'string' && INTEGER.test(value.trim())) return integer(value.trim());
      if (typeof value === 'number' && Number.isInteger(value)) return value;
      break;
    }
    case 'float': {
      const n = toNumber(value);
      if (n !== undefined && Number.isFinite(n)) return n;
      break;
    }
    case 'bool':
      if (typeof value === 'boolean') return value;
      if (value === 'true' || value === 'false') return value === 'true';
      break;
    case 'date':
      if (typeof value === 'string' && DATE.test(value) && validDate(value)) return value;
      break;
    case 'datetime':
      if (typeof value === 'string') {
        const m = DATETIME.exec(value);
        if (m && validDate(m[1]!)) return `${m[1]} ${m[2]}${m[3] ?? ':00'}`;
        // A day alone is its first second.
        if (DATE.test(value) && validDate(value)) return `${value} 00:00:00`;
      }
      break;
    case 'string[]':
      if (Array.isArray(value) && value.every((v) => typeof v === 'string')) return value;
      break;
    case 'int[]':
      if (Array.isArray(value) && value.every((v) => Number.isInteger(v) || (typeof v === 'string' && INTEGER.test(v)))) {
        return value.map((v) => (typeof v === 'string' ? integer(v) : v));
      }
      break;
    case 'float[]':
      if (Array.isArray(value) && value.every((v) => typeof v === 'number' && Number.isFinite(v))) return value;
      break;
  }
  const got = JSON.stringify(value)?.slice(0, 200) ?? String(value);
  throw new UserError(`Parameter "${def.name}" must be ${TYPE_TEXT[def.type]}; got ${got}.`, 'invalid', 'param.type', { p1: def.name, p2: def.type, p3: got });
}

/** Values to bind for a dataset: given values, else defaults; unknown names are rejected. */
export function resolveParams(defs: readonly ParamDef[], given: Record<string, unknown> = {}): Record<string, unknown> {
  const known = new Set(defs.map((d) => d.name));
  for (const key of Object.keys(given)) {
    if (!known.has(key)) {
      const accepted = [...known].join(', ');
      throw new UserError(
        `Unknown parameter "${key}". This dataset accepts: ${accepted || 'no parameters'}.`,
        'invalid',
        accepted ? 'param.unknown' : 'param.unknown_none',
        { p1: key, p2: accepted },
      );
    }
  }
  const out: Record<string, unknown> = {};
  for (const def of defs) {
    const value = Object.hasOwn(given, def.name) ? given[def.name] : def.default;
    if (value === undefined) {
      if (def.required === false) {
        out[def.name] = null;
        continue;
      }
      throw missing(def);
    }
    out[def.name] = coerceValue(def, value);
  }
  return out;
}

/**
 * Every {name:Type} in the SQL must be declared, and every declared parameter
 * used. A parameter only carries a value: a declared one written with a type
 * such as Identifier (the name of a table or database) is refused.
 */
export function checkParamDefs(sql: string, defs: readonly ParamDef[], dialect: SqlDialect = 'clickhouse'): void {
  const seen = new Set<string>();
  for (const d of defs) {
    if (seen.has(d.name)) throw new UserError(`Parameter "${d.name}" is declared twice.`, 'invalid', 'param.duplicate', { p1: d.name });
    seen.add(d.name);
  }
  // (ClickHouse's read-only check refuses them anywhere; in DuckDB, {a: x} is also a struct, so only declared names count.)
  for (const { name, type } of findNameParameters(sql, dialect)) {
    if (seen.has(name)) {
      throw new UserError(
        `The SQL uses {${name}:${type}}, but a parameter can only carry a value (String, Int64, Float64, Decimal, Date, DateTime, Bool, UUID, or these in Nullable(…) or Array(…)), never the name of a table, column or database. Write names in the SQL itself.`,
        'invalid',
        'param.name_type',
        { p1: name, p2: type },
      );
    }
  }
  const placeholders = findPlaceholders(sql, dialect);
  for (const [name, type] of placeholders) {
    if (!seen.has(name)) {
      throw new UserError(
        `The SQL uses {${name}:${type}} but "${name}" is not declared in parameters. Declare it with a type (${PARAM_TYPES.join(', ')}).`,
        'invalid',
        'param.undeclared',
        { p1: name, p2: type, p3: PARAM_TYPES.join(', ') },
      );
    }
    // A declared type the placeholder cannot take fails only when the query runs, and only with some values.
    const declared = defs.find((d) => d.name === name)!.type;
    if (!fits(declared, type)) {
      throw new UserError(
        `Parameter "${name}" is declared ${declared}, but the SQL reads it as {${name}:${type}}. Declare it ${suggested(type) ?? 'with the type the SQL reads'}, or change the type in the SQL.`,
        'invalid',
        'param.type_mismatch',
        { p1: name, p2: declared, p3: type },
      );
    }
  }
  for (const d of defs) {
    if (!placeholders.has(d.name)) {
      throw new UserError(
        `Parameter "${d.name}" is declared but the SQL never uses it. Write {${d.name}:Type} where its value goes, or remove it.`,
        'invalid',
        'param.unused',
        { p1: d.name },
      );
    }
  }
}

/** What a placeholder's type holds: a list or one value, and of which family (null for one that takes any text, such as String). */
function placeholderKind(type: string): { list: boolean; family: 'number' | 'time' | 'bool' | null } {
  let t = type.replace(/\s+/g, '');
  const unwrap = (name: string) => {
    const m = new RegExp(`^${name}\\((.*)\\)$`, 'i').exec(t);
    if (m) t = m[1]!;
    return !!m;
  };
  unwrap('Nullable');
  const list = unwrap('Array');
  unwrap('Nullable');
  unwrap('LowCardinality');
  unwrap('Nullable');
  if (/^(U?Int\d+|Float(32|64)|Decimal(32|64|128|256)?(\(.*\))?)$/i.test(t)) return { list, family: 'number' };
  if (/^(Date|Date32|DateTime(64)?(\(.*\))?)$/i.test(t)) return { list, family: 'time' };
  if (/^Bool(ean)?$/i.test(t)) return { list, family: 'bool' };
  return { list, family: null };
}

const FAMILY: Record<ParamType, 'number' | 'time' | 'bool' | null> = {
  string: null,
  'string[]': null,
  int: 'number',
  'int[]': 'number',
  float: 'number',
  'float[]': 'number',
  date: 'time',
  datetime: 'time',
  bool: 'bool',
};

/**
 * Whether a declared type can go where a placeholder of `type` reads it: a list into Array(…) and one value
 * elsewhere, and no number into a date, a date into a number or either into a Bool. Text goes anywhere and anything
 * goes into text, as the database converts it.
 */
function fits(declared: ParamType, type: string): boolean {
  const kind = placeholderKind(type);
  if (declared.endsWith('[]') !== kind.list) return false;
  const family = FAMILY[declared];
  return family === null || kind.family === null || family === kind.family;
}

/** The type to declare for a placeholder's type, when there is one plain answer. */
function suggested(type: string): ParamType | undefined {
  const kind = placeholderKind(type);
  const one = kind.family === 'number' ? (/Float|Decimal/i.test(type) ? 'float' : 'int') : kind.family === 'time' ? (/DateTime/i.test(type) ? 'datetime' : 'date') : kind.family === 'bool' ? 'bool' : 'string';
  if (!kind.list) return one;
  return one === 'int' || one === 'float' || one === 'string' ? (`${one}[]` as ParamType) : undefined;
}
