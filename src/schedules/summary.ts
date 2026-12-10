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

/** The numbers in a text, as written: digits with their separators, signs and units glued to them. */
export function numbersIn(text: string): string[] {
  return [...text.matchAll(/(?:[-+−▲▼]\s?)?[$€£¥]?\d(?:[\d.,  ]*\d)?(?:\s?%|\s?pp|\s?[$€£¥]| ?[kKMB]\b)?/g)].map((m) => m[0].trim());
}

/** A number as compared: its digits and separators only, so "1.234" and "1.234 €" match, and "12" does not match "125". */
const core = (s: string) => s.replace(/[^\d.,]/g, '').replace(/[.,]+$/, '');

/** Whether every number of a text is one the figures hold, as written. */
export function numbersChecked(text: string, input: SummaryInput): boolean {
  const allowed = new Set<string>();
  const add = (s: string | undefined) => {
    for (const n of numbersIn(s ?? '')) allowed.add(core(n));
  };
  for (const f of input.figures) {
    add(f.value);
    add(f.change);
  }
  for (const p of input.periods) add(p);
  for (const a of input.alert ?? []) add(a);
  add(input.title);
  return numbersIn(text).every((n) => {
    const c = core(n);
    // A digit alone in a sentence ("2 figures", "1 of them") is a count of what it was given, not a figure.
    return !c || allowed.has(c) || /^\d$/.test(c);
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
