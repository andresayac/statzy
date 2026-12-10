import type { ModelCall } from '../ai/agent.js';
import { modelFor } from '../ai/models.js';
import { resolveModel } from '../ai/registry.js';
import { costOf, recordUsage, teamUsage } from '../ai/settings.js';
import { log } from '../log.js';
import type { McpServices } from '../mcp.js';
import type { Language } from '../shared/languages.js';

/**
 * A delivery that starts with what changed, in words: one call to the
 * organization's model for scheduled work, without tools, given only what the
 * email already holds (the title, its periods, the key figures with their
 * change). It describes, it does not explain. Every number in what it writes
 * must be one of the figures it was given, as they are written; a summary
 * that brings any other is dropped and the email goes as it would without it.
 * Its cost counts against the team's budget; with the budget spent, no summary.
 */

/** Sentences a summary has at most, and characters. */
const MAX_SENTENCES = 4;
const MAX_CHARS = 700;
const MAX_OUTPUT = 1_200;

const LANGUAGE_NAME: Record<Language, string> = { en: 'English', es: 'Spanish', fr: 'French', pt: 'Portuguese' };

export interface SummaryInput {
  title: string;
  periods: string[];
  figures: { label: string; value: string; change?: string | undefined }[];
  /** An alert's sentence, when it is one. */
  alert?: string[] | undefined;
}

const SYSTEM = `You write the first lines of a dashboard's email: what changed, in plain words, for a manager who reads only this.
Rules:
- At most ${MAX_SENTENCES} short sentences, no heading, no list, no greeting.
- Describe only what the figures say: which went up or down and by how much, which stand out. Never give causes, advice or judgement ("collapsed", "great").
- Every number you write must be copied exactly as it appears in the figures you are given (the value or the change, with its signs and units). Write no other number: no sums, no differences you work out, no rounding, no dates.
- Write in the language you are asked for.`;

/** The spaces a locale writes in numbers (no-break and narrow no-break, as French groups thousands) as plain ones, and its minus sign as a hyphen. */
const plainSpaces = (text: string) => text.replace(/[\u00a0\u202f\u2009]/g, ' ').replace(/\u2212/g, '-');

/**
 * A number as written: a sign or arrow, a currency before it, its digits (grouped by a point, a comma or a space
 * before every three digits, a decimal part), and a unit after it: %, points, a currency, k, M or B.
 */
const NUMBER = /([-+▲▼] ?)?([$€£¥] ?)?(\d{1,3}(?:[ .,]\d{3})+(?:[.,]\d+)?|\d+(?:[.,]\d+)?)( ?%| ?(?:pts|p\. ?p\.|pp)(?!\p{L})| ?[$€£¥]| ?[kKMB]\b)?/gu;

interface NumberToken {
  written: string;
  sign: '+' | '-' | '';
  digits: string;
  /** Its unit or currency, the same however written ("p. p." and "pts" are both points); empty without one. */
  unit: string;
}

function tokens(text: string): NumberToken[] {
  return [...plainSpaces(text).matchAll(NUMBER)].map((m) => {
    const after = (m[4] ?? '').trim();
    const unit = /^(?:pts|p\. ?p\.|pp)$/.test(after) ? 'pp' : after || (m[2] ?? '').trim();
    const arrow = (m[1] ?? '').trim();
    return { written: m[0].trim(), sign: arrow === '+' || arrow === '▲' ? '+' : arrow === '-' || arrow === '▼' ? '-' : '', digits: m[3]!, unit };
  });
}

/** The numbers in a text, as written: digits with their separators, signs and units glued to them. */
export function numbersIn(text: string): string[] {
  return tokens(text).map((t) => t.written);
}

/**
 * Whether every number of a text is one the figures hold, as written: the same digits, and the same sign and unit
 * when it writes one (a sentence may say "went up 12,5 %" for "▲ 12,5 %", never "-12,5 %" for it, nor "12,5 €").
 * A digit alone, with no sign or unit ("2 figures", "1 of them"), is a count of what it was given, not a figure.
 */
export function numbersChecked(text: string, input: SummaryInput): boolean {
  const allowed: NumberToken[] = [];
  const add = (s: string | undefined) => allowed.push(...tokens(s ?? ''));
  for (const f of input.figures) {
    add(f.value);
    add(f.change);
  }
  for (const p of input.periods) add(p);
  for (const a of input.alert ?? []) add(a);
  add(input.title);
  return tokens(text).every((t) => {
    if (/^\d$/.test(t.digits) && !t.sign && !t.unit) return true;
    return allowed.some((a) => a.digits === t.digits && (!t.sign || t.sign === a.sign) && (!t.unit || t.unit === a.unit));
  });
}

/**
 * Writes the summary of a delivery in a language, or null: no model for
 * scheduled work, the team's budget spent, an answer that failed, or one whose
 * numbers are not the figures'. Never throws.
 */
export async function writeSummary(
  services: McpServices,
  o: { organizationId: string; teamId: string; userId: string; language: Language; input: SummaryInput; model?: ((apiKey: string) => ModelCall) | undefined },
): Promise<string | null> {
  try {
    if (!o.input.figures.length) return null;
    const creds = await resolveModel(services.db, services.pool.box, { organizationId: o.organizationId, role: 'scheduled' });
    if (!creds) return null;
    const usage = await teamUsage(services.db, { teamId: o.teamId, timeZone: services.timeZone });
    if (usage.used_usd >= usage.limit_usd) return null;
    const facts = [
      `Dashboard: ${o.input.title}`,
      ...o.input.periods.map((p) => `Period: ${p}`),
      ...(o.input.alert ?? []).map((a) => `Alert: ${a}`),
      'Figures:',
      ...o.input.figures.map((f) => `- ${f.label}: ${f.value}${f.change ? ` (${f.change})` : ''}`),
    ].join('\n');
    const started = Date.now();
    const message = await modelFor(creds, o.model)(
      {
        model: creds.model,
        max_tokens: MAX_OUTPUT,
        system: SYSTEM,
        messages: [{ role: 'user', content: `${facts}\n\nWrite the summary in ${LANGUAGE_NAME[o.language]}.` }],
      },
      { onBlock: () => undefined, onText: () => undefined, onThinking: () => undefined },
      AbortSignal.timeout(60_000),
    );
    await recordUsage(services.db, {
      organizationId: o.organizationId,
      teamId: o.teamId,
      userId: o.userId,
      conversationId: null,
      model: creds.model,
      cost: costOf(message.usage, creds.model, creds.price),
      provider: creds.provider,
      purpose: 'scheduled',
      modelId: creds.modelId,
      durationMs: Date.now() - started,
      stop: message.stop_reason ?? undefined,
    });
    const text = message.content
      .filter((b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text')
      .map((b) => b.text)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text || text.length > MAX_CHARS) return null;
    if (!numbersChecked(text, o.input)) {
      log.info('schedules', 'a summary was dropped: it wrote a number the figures do not hold');
      return null;
    }
    return text;
  } catch (err) {
    log.warn('schedules', `a summary could not be written: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}
