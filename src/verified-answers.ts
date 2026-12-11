import type { BetaContentBlockParam } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import type { Principal } from './auth.js';
import type { Db } from './db.js';
import { UserError } from './errors.js';
import { AnalysisAnswerSchema, SUBMIT_ANALYSIS, type AnalysisAnswer } from './ai/analysis.js';
import { SELECTION_HEADER } from './ai/prompt.js';
import type { ComparedFigure, ExpectedFigure, FigureCandidate, Verdict } from './shared/api/evals.js';

export type { ComparedFigure, ExpectedFigure, FigureCandidate, Verdict } from './shared/api/evals.js';

/**
 * Verified answers (FEAT-16): a team lead names the figures a reference
 * question's answer must give again (each read from the evidence the answer
 * cites, with the tolerance it is compared within), and every evaluation
 * compares them with the figures in the evidence of the new answer, by
 * arithmetic, not with a second model. So after another model, a guide
 * edited or a dataset changed, the team sees which approved answers still
 * hold. Data moves figures legitimately: a verified question names a fixed
 * period ("in October 2026").
 */

/** Figures a verified answer names at most. */
export const MAX_EXPECTED = 12;
/** The widest tolerance, in percent of the value. */
export const MAX_TOLERANCE = 50;
/** Candidates offered at most, and rows read of each piece of evidence for them. */
const MAX_CANDIDATES = 300;
const ROWS_READ = 100;
/** Characters a figure's name has at most. */
const LABEL_MAX = 80;

/** The question a conversation asked first and the answer it gave last (submit_analysis), as stored. */
export async function questionAndAnswer(
  db: Db,
  conversationId: string,
): Promise<{ question: string; answer: AnalysisAnswer | null; files: string[]; selection: string | null }> {
  const rows = await db.query<{ role: string; content: string }>("SELECT role, content FROM conversation_messages WHERE conversation_id = $1 AND role <> 'system' ORDER BY seq", [
    conversationId,
  ]);
  let question = '';
  let answer: AnalysisAnswer | null = null;
  let files: string[] = [];
  let selection: string | null = null;
  let first = true;
  for (const r of rows) {
    const content = JSON.parse(r.content) as string | BetaContentBlockParam[];
    const blocks = typeof content === 'string' ? [{ type: 'text' as const, text: content }] : content;
    if (r.role === 'user' && first) {
      first = false;
      // The person's words: the last text block of the first message (a selection or files come before).
      const texts = blocks.filter((b): b is Extract<BetaContentBlockParam, { type: 'text' }> => b.type === 'text');
      question = texts.at(-1)?.text.trim() ?? '';
      // And what went with them, to ask it again the same way.
      files = (blocks as { type: string; id?: string }[]).flatMap((b) => (b.type === 'platform_file' && typeof b.id === 'string' ? [b.id] : []));
      selection = texts.find((b) => b.text.startsWith(SELECTION_HEADER))?.text ?? null;
    }
    for (const b of blocks) {
      if (b.type === 'tool_use' && b.name === SUBMIT_ANALYSIS) {
        const parsed = AnalysisAnswerSchema.safeParse(b.input);
        if (parsed.success) answer = parsed.data;
      }
    }
  }
  return { question, answer, files, selection };
}

/** The evidence an answer cites (its findings and its visuals), in order. */
export function citedEvidence(answer: AnalysisAnswer): string[] {
  return [...new Set([...answer.findings.flatMap((f) => f.evidence), ...answer.visuals.map((v) => v.evidence)])];
}

/** A cell as a number, when it is one: a number, or a text that writes one (databases quote big integers and decimals). */
export function numberOf(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'string' && /^-?\d+(\.\d+)?(e[-+]?\d+)?$/i.test(value.trim())) {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

interface StoredEvidence {
  id: string;
  columns: { name: string }[];
  rows: unknown[][];
}

async function evidenceOf(db: Db, conversationId: string, ids: string[] | null): Promise<StoredEvidence[]> {
  const rows = await db.query<{ id: string; columns: string; rows: string }>(
    `SELECT id, columns, rows FROM conversation_evidence WHERE conversation_id = $1 ${ids ? 'AND id = ANY($2)' : ''}
      ORDER BY length(id), id`,
    ids ? [conversationId, ids] : [conversationId],
  );
  return rows.map((r) => ({ id: r.id, columns: JSON.parse(r.columns) as { name: string }[], rows: JSON.parse(r.rows) as unknown[][] }));
}

/**
 * The figures a lead may choose from: each number in the evidence the reference answer cites, named by its
 * evidence, its row (the row's first words) and its column.
 */
export async function figureCandidates(db: Db, conversationId: string): Promise<FigureCandidate[]> {
  const { answer } = await questionAndAnswer(db, conversationId);
  if (!answer) return [];
  const out: FigureCandidate[] = [];
  for (const e of await evidenceOf(db, conversationId, citedEvidence(answer))) {
    e.rows.slice(0, ROWS_READ).forEach((row, ri) => {
      const words = row.filter((v) => v !== null && v !== undefined && numberOf(v) === null).map((v) => String(v).slice(0, 40));
      const name = words.slice(0, 2).join(' · ') || `#${ri + 1}`;
      row.forEach((v, ci) => {
        const n = numberOf(v);
        const column = e.columns[ci]?.name;
        if (n === null || !column || out.length >= MAX_CANDIDATES) return;
        out.push({ evidence: e.id, row: ri, column, label: `${name} · ${column}`.slice(0, LABEL_MAX), value: n });
      });
    });
  }
  return out;
}

/** The numbers in a conversation's evidence: what its answer cites, or all of it when it cites none. */
export async function evidenceNumbers(db: Db, conversationId: string, answer: AnalysisAnswer | null): Promise<number[]> {
  const cited = answer ? citedEvidence(answer) : [];
  const pieces = await evidenceOf(db, conversationId, cited.length ? cited : null);
  const out: number[] = [];
  for (const e of pieces) for (const row of e.rows) for (const v of row) {
    const n = numberOf(v);
    if (n !== null) out.push(n);
  }
  return out;
}

/** Whether a number is within a tolerance (percent of the expected value) of what was expected. */
function within(expected: number, found: number, tolerance: number): boolean {
  const room = Math.max(Math.abs(expected) * (tolerance / 100), 1e-9);
  return Math.abs(found - expected) <= room;
}

/**
 * The expected figures against the numbers of a new answer's evidence: each found when one is within its tolerance
 * (the closest one). The same when every figure is found; failed when there was no answer to compare.
 */
export function compareFigures(expected: ExpectedFigure[], numbers: number[] | null): { verdict: Verdict; compared: ComparedFigure[] } {
  if (!numbers) return { verdict: 'failed', compared: expected.map((f) => ({ label: f.label, expected: f.value, tolerance: f.tolerance, found: null })) };
  const compared = expected.map((f) => {
    let best: number | null = null;
    for (const n of numbers) if (within(f.value, n, f.tolerance) && (best === null || Math.abs(n - f.value) < Math.abs(best - f.value))) best = n;
    return { label: f.label, expected: f.value, tolerance: f.tolerance, found: best };
  });
  return { verdict: compared.every((c) => c.found !== null) ? 'same' : 'differs', compared };
}

/** A question that names a fixed period: a year, or a date. */
export function namesPeriod(question: string): boolean {
  return /\b(19|20)\d{2}\b/.test(question);
}

/**
 * A lead names the figures a reference question's answer must give again; none takes the verification off. The
 * question must name a fixed period (the lead confirms it: today's figures move).
 */
export async function setExpected(db: Db, who: Principal, conversationId: string, input: { figures?: unknown; fixed_period?: unknown }): Promise<ExpectedFigure[] | null> {
  if (who.role !== 'lead') throw new UserError('Only a team lead verifies answers.', 'forbidden', 'chat.lead_only');
  const [c] = await db.query<{ reference_at: Date | string | null }>('SELECT reference_at FROM conversations WHERE id = $1 AND team_id = $2', [conversationId, who.teamId]);
  if (!c) throw new UserError('This investigation does not exist.', 'not_found', 'chat.not_found');
  if (!c.reference_at) throw new UserError('Offer it as a reference question first.', 'invalid', 'eval.not_reference');
  const list = Array.isArray(input.figures) ? input.figures : null;
  if (!list) throw new UserError('Send the figures the answer must give again.', 'invalid', 'eval.bad_figures');
  if (!list.length) {
    await db.query('UPDATE conversations SET expected_figures = NULL, expected_by = NULL, expected_at = NULL WHERE id = $1', [conversationId]);
    return null;
  }
  if (input.fixed_period !== true) {
    throw new UserError('A verified question names a fixed period (in October 2026, not last month): its figures must not move with the days.', 'invalid', 'eval.fixed_period');
  }
  if (list.length > MAX_EXPECTED) throw new UserError(`Name up to ${MAX_EXPECTED} figures.`, 'invalid', 'eval.too_many_figures', { p1: MAX_EXPECTED });
  const figures: ExpectedFigure[] = list.map((raw) => {
    const f = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const label = typeof f['label'] === 'string' ? f['label'].replace(/\s+/g, ' ').trim() : '';
    const value = typeof f['value'] === 'number' && Number.isFinite(f['value']) ? f['value'] : null;
    const tolerance = typeof f['tolerance'] === 'number' && Number.isFinite(f['tolerance']) && f['tolerance'] >= 0 && f['tolerance'] <= MAX_TOLERANCE ? f['tolerance'] : null;
    if (!label || label.length > LABEL_MAX || value === null || tolerance === null) {
      throw new UserError(`Each figure has a name (up to ${LABEL_MAX} characters), a value and a tolerance of 0 to ${MAX_TOLERANCE} %.`, 'invalid', 'eval.bad_figures');
    }
    return { label, value, tolerance };
  });
  await db.query('UPDATE conversations SET expected_figures = $2, expected_by = $3, expected_at = now() WHERE id = $1', [conversationId, JSON.stringify(figures), who.userId]);
  return figures;
}
