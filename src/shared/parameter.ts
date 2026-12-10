/**
 * A page's what-if parameter: a number the viewer sets (a growth rate, a price,
 * a number of agents) that the page's calculations read as {{filters.NAME}}.
 * It never reaches a query: moving it draws the page again with the same data.
 * The server and the web app read it from the address the same way, here.
 */
export interface ParameterDef {
  default: number;
  min?: number | undefined;
  max?: number | undefined;
  step?: number | undefined;
}

/** Longest number the address may give a parameter, in characters. */
const LONGEST = 32;

/**
 * The parameter's value for what the address says: the number written there,
 * kept between min and max, or the default when there is none or it is not a
 * number.
 */
export function parameterValue(def: ParameterDef, raw: unknown): number {
  const text = Array.isArray(raw) ? raw[0] : raw;
  const n = typeof text === 'number' ? text : typeof text === 'string' && text.trim() !== '' && text.length <= LONGEST ? Number(text.trim()) : Number.NaN;
  if (!Number.isFinite(n)) return def.default;
  let value = n;
  if (def.min !== undefined && value < def.min) value = def.min;
  if (def.max !== undefined && value > def.max) value = def.max;
  return value;
}

/** Decimals a step needs (0.25: two), so a slider's value is written without float noise (0.30000000000000004). */
export function stepDecimals(step: number | undefined): number {
  if (!step || !Number.isFinite(step)) return 0;
  const text = String(step);
  const exp = /e-(\d+)$/.exec(text);
  if (exp) return Number(exp[1]);
  const dot = text.indexOf('.');
  return dot === -1 ? 0 : text.length - dot - 1;
}
