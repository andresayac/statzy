import { randomUUID } from 'node:crypto';
import type { Principal } from './auth.js';
import type { Db } from './db.js';
import { UserError } from './errors.js';
import type { McpServices } from './mcp.js';
import { runTurn, type ModelCall, type ToolBox } from './ai/agent.js';
import { ANALYSIS_BUDGET, type AnalysisAnswer } from './ai/analysis.js';
import { Conversations } from './ai/conversations.js';
import { modelFor } from './ai/models.js';
import { contextMessage } from './ai/prompt.js';
import { modelToProbe, type ResolvedModel } from './ai/registry.js';
import { teamUsage } from './ai/settings.js';
import { claimTurn } from './turns.js';
import { listGuides } from './guides.js';
import { todayIn } from './shared/template.js';
import { teamRegion } from './workspace.js';
import { log } from './log.js';
import { compareFigures, evidenceNumbers, questionAndAnswer, type ComparedFigure, type ExpectedFigure, type Verdict } from './verified-answers.js';

/**
 * A team's reference questions asked again with one model, to see how it does
 * on the team's own questions before giving it a task. Each answer is checked
 * without a second model: it answered with the expected form, cited evidence
 * for its findings, had no error and kept to its budget; and the share of the
 * reference answer's figures it found again is reported. Runs in the
 * background; every answer counts against the team's budget.
 */

export const MAX_EVAL_REPEATS = 3;
export const MAX_EVAL_CASES = 20;

export interface EvalCase {
  /** The reference conversation. */
  id: string;
  question: string;
  reference: AnalysisAnswer | null;
  /** The figures a lead verified its answer must give again, or null. */
  expected: ExpectedFigure[] | null;
  /** The files its first message came with, and the selection: they go with the question again. */
  files: string[];
  selection: string | null;
}

export interface EvalChecks {
  answered: boolean;
  cited: boolean;
  no_error: boolean;
  within_budget: boolean;
}

/** The team's reference questions: the first question of each, the answer the team offers as reference, and its verified figures. */
export async function referenceCases(db: Db, teamId: string): Promise<EvalCase[]> {
  const convs = await db.query<{ id: string; expected_figures: ExpectedFigure[] | null }>(
    `SELECT id, expected_figures FROM conversations WHERE team_id = $1 AND mode = 'analysis' AND reference_at IS NOT NULL ORDER BY reference_at LIMIT ${MAX_EVAL_CASES}`,
    [teamId],
  );
  const cases: EvalCase[] = [];
  for (const c of convs) {
    const { question, answer, files, selection } = await questionAndAnswer(db, c.id);
    if (question) cases.push({ id: c.id, question, reference: answer, expected: c.expected_figures?.length ? c.expected_figures : null, files, selection });
  }
  return cases;
}

/** How many reference questions the team has (as many as an evaluation asks), and how many a lead verified: without reading them. */
export async function referenceCounts(db: Db, teamId: string): Promise<{ cases: number; verified: number }> {
  const [row] = await db.query<{ cases: number; verified: number }>(
    `SELECT count(*)::int AS cases, count(*) FILTER (WHERE jsonb_array_length(COALESCE(expected_figures, '[]'::jsonb)) > 0)::int AS verified
       FROM (SELECT expected_figures FROM conversations WHERE team_id = $1 AND mode = 'analysis' AND reference_at IS NOT NULL ORDER BY reference_at LIMIT ${MAX_EVAL_CASES}) x`,
    [teamId],
  );
  return { cases: row?.cases ?? 0, verified: row?.verified ?? 0 };
}

/** Numbers written in a text, as numbers: 1,234.5, 1.234,5, 12,5 %, 0.3 and 1,234 all count. */
export function figuresOf(text: string): number[] {
  const out: number[] = [];
  // Not the digits of a name such as campaign_6 or Q3.
  for (const m of text.matchAll(/(?<![A-Za-z_\d])-?\d(?:[\d.,]*\d)?(?![A-Za-z_\d])/g)) {
    let s = m[0];
    const dots = s.split('.').length - 1;
    const commas = s.split(',').length - 1;
    if (dots && commas) {
      // Both: the last one is the decimal point, the other groups thousands.
      const decimal = s.lastIndexOf('.') > s.lastIndexOf(',') ? '.' : ',';
      s = s.split(decimal === '.' ? ',' : '.').join('').replace(',', '.');
    } else if (dots + commas > 1) {
      s = s.replace(/[.,]/g, '');
    } else if (dots + commas === 1) {
      // One separator before exactly three digits groups thousands; otherwise it is the decimal point.
      s = /[.,]\d{3}$/.test(s) ? s.replace(/[.,]/, '') : s.replace(',', '.');
    }
    const n = Number(s);
    if (Number.isFinite(n)) out.push(n);
  }
  return out;
}

const answerText = (a: AnalysisAnswer) => [a.conclusion, ...a.findings.map((f) => f.text)].join('\n');

/** The share of the reference answer's figures the new answer has too (within 1 %); null when the reference has none. */
export function figuresFound(reference: AnalysisAnswer | null, answer: AnalysisAnswer | null): number | null {
  if (!reference) return null;
  const wanted = [...new Set(figuresOf(answerText(reference)))];
  if (!wanted.length) return null;
  const got = answer ? figuresOf(answerText(answer)) : [];
  const close = (a: number, b: number) => (a === 0 ? b === 0 : Math.abs(a - b) <= Math.abs(a) * 0.01);
  return wanted.filter((w) => got.some((g) => close(w, g))).length / wanted.length;
}

export function checksOf(input: { answer: AnalysisAnswer | null; error: boolean; usd: number }): EvalChecks {
  const a = input.answer;
  return {
    answered: Boolean(a),
    // At least one finding, each citing evidence: a bare conclusion cites nothing.
    cited: Boolean(a) && a!.findings.length > 0 && a!.findings.every((f) => f.evidence.length > 0),
    no_error: !input.error,
    within_budget: input.usd <= ANALYSIS_BUDGET.usd,
  };
}

export interface EvalAi {
  /** Tests pass their own model and tools. */
  model?: ((apiKey: string) => ModelCall) | undefined;
  toolBox?: ((services: McpServices, who: Principal) => Promise<ToolBox>) | undefined;
}

/**
 * How long an evaluation may go without a sign of life before it counts as stopped: a question
 * takes six minutes at most, after waiting a minute at most for a free place.
 */
export const EVAL_STALE_MS = 15 * 60_000;

/** Closes the team's evaluations whose server process stopped while they ran: as stopped, when last heard of. */
async function closeStale(db: Db, teamId: string): Promise<void> {
  await db.query(
    `UPDATE eval_runs SET finished_at = beat_at, stopped = true
      WHERE team_id = $1 AND finished_at IS NULL AND beat_at < now() - $2::double precision * interval '1 millisecond'`,
    [teamId, EVAL_STALE_MS],
  );
}

/**
 * Starts an evaluation of one of the organization's models on the team's
 * reference questions, asked `repeats` times each; it runs in the background.
 * Returns its id, how many questions, and what it may cost at most.
 */
export async function startEval(
  services: McpServices,
  who: Principal,
  input: { modelId: unknown; repeats: unknown; reason?: unknown },
  ai: EvalAi = {},
): Promise<{ id: string; cases: number; max_usd: number; done: Promise<void> }> {
  const repeats = typeof input.repeats === 'number' && Number.isInteger(input.repeats) && input.repeats >= 1 && input.repeats <= MAX_EVAL_REPEATS ? input.repeats : null;
  if (!repeats) throw new UserError(`Ask each question 1 to ${MAX_EVAL_REPEATS} times.`, 'invalid', 'eval.bad_repeats', { max: MAX_EVAL_REPEATS });
  const creds = await modelToProbe(services.db, services.pool.box, { organizationId: who.organizationId, id: input.modelId });
  const usage = await teamUsage(services.db, { teamId: who.teamId, timeZone: services.timeZone });
  if (usage.enabled && usage.used_usd >= usage.limit_usd) {
    throw new UserError("The team has used this month's assistant budget, so no question could be answered. An organization admin can raise it.", 'invalid', 'eval.no_budget');
  }
  await closeStale(services.db, who.teamId);
  const cases = await referenceCases(services.db, who.teamId);
  if (!cases.length) throw new UserError('The team has no reference questions yet. A lead marks shared investigations as reference questions in Analysis.', 'invalid', 'eval.no_cases');
  const id = randomUUID();
  // After the team's guides changed, or to try a model.
  const reason = input.reason === 'guide' ? 'guide' : 'model';
  await services.db.query('INSERT INTO eval_runs (id, team_id, started_by, model_id, model, label, repeats, cases, reason) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)', [
    id,
    who.teamId,
    who.userId,
    creds.modelId,
    creds.model,
    creds.label,
    repeats,
    cases.length,
    reason,
  ]);
  const done = runEval(services, who, id, cases, creds, repeats, ai).catch((err: unknown) => log.error('evals', 'an evaluation failed', err));
  return { id, cases: cases.length, max_usd: Math.round(cases.length * repeats * ANALYSIS_BUDGET.usd * 100) / 100, done };
}

async function runEval(services: McpServices, who: Principal, runId: string, cases: EvalCase[], creds: ResolvedModel, repeats: number, ai: EvalAi): Promise<void> {
  let complete = false;
  try {
    complete = await askAll(services, who, runId, cases, creds, repeats, ai);
  } finally {
    // Whatever happened, it ends: stopped when not every question was asked.
    await services.db
      .query('UPDATE eval_runs SET finished_at = now(), stopped = $2 WHERE id = $1 AND finished_at IS NULL', [runId, !complete])
      .catch((err: unknown) => log.error('evals', 'could not close an evaluation', err));
  }
}

/** Asks every question; false when it stopped first, the team's budget spent. */
async function askAll(services: McpServices, who: Principal, runId: string, cases: EvalCase[], creds: ResolvedModel, repeats: number, ai: EvalAi): Promise<boolean> {
  const { db } = services;
  const conversations = new Conversations(db, who);
  // What the platform says, as for a scheduled question: the team's place and guides.
  const region = await teamRegion(services, who.teamId);
  const guides = await listGuides(db, who.teamId);
  const context = [
    contextMessage({
      ...(guides.length ? { guides } : {}),
      region: { today: todayIn(region.timeZone), timeZone: region.timeZone, currency: region.currency, locale: region.locale },
    }),
    '- This question is asked again to evaluate the assistant: nobody is here to reply. Take the most sensible reading and answer with submit_analysis.',
  ].join('\n');
  let passed = 0;
  let total = 0;
  for (const c of cases) {
    for (let attempt = 1; attempt <= repeats; attempt++) {
      const conv = await conversations.create({ model: creds.model, dashboardId: null, mode: 'analysis' });
      await db.query('UPDATE conversations SET eval_run = $2 WHERE id = $1', [conv.id, runId]);
      // The files the question came with, as the reference had them.
      if (c.files.length) {
        await db.query(
          `INSERT INTO conversation_files (conversation_id, id, name, media_type, kind, size, data, created_at)
           SELECT $2, id, name, media_type, kind, size, data, created_at FROM conversation_files WHERE conversation_id = $1 AND id = ANY($3::uuid[])`,
          [c.id, conv.id, c.files],
        );
      }
      await db.query('UPDATE eval_runs SET beat_at = now() WHERE id = $1', [runId]);
      // The person's own answers may be running: wait for a free place, a little.
      let turn = await claimTurn(db, { conversationId: conv.id, userId: who.userId, teamId: who.teamId });
      for (let i = 0; i < 30 && typeof turn === 'string'; i++) {
        await new Promise((r) => setTimeout(r, 2_000));
        turn = await claimTurn(db, { conversationId: conv.id, userId: who.userId, teamId: who.teamId });
      }
      const started = Date.now();
      let answer: AnalysisAnswer | null = null;
      let error = typeof turn === 'string';
      let steps = 0;
      let spentOut = false;
      if (typeof turn !== 'string') {
        try {
          await runTurn(
            {
              services,
              who,
              conversations,
              model: modelFor(creds, ai.model),
              modelName: creds.model,
              modelId: creds.modelId,
              provider: creds.provider,
              ...(creds.price ? { price: creds.price } : {}),
              ...(ai.toolBox ? { toolBox: ai.toolBox } : {}),
              // Counted as evaluations, not as scheduled questions, in the spending by task.
              purpose: 'eval',
            },
            {
              conversation: conv,
              text: c.question,
              context,
              unattended: true,
              ...(c.files.length ? { files: c.files } : {}),
              ...(c.selection ? { selection: c.selection } : {}),
            },
            (e) => {
              if (e.type === 'analysis') answer = e.answer;
              else if (e.type === 'error') error = true;
              else if (e.type === 'tool_done') steps += 1;
              else if (e.type === 'notice' && e.code === 'limit') spentOut = true;
            },
            AbortSignal.timeout(6 * 60_000),
          );
        } catch (err) {
          log.error('evals', 'a question of an evaluation failed', err);
          error = true;
        } finally {
          await turn.release();
        }
      }
      const spent = await db.query<{ usd: number | null }>('SELECT sum(cost_usd) AS usd FROM ai_usage WHERE conversation_id = $1', [conv.id]);
      const usd = Number(spent[0]?.usd ?? 0);
      const checks = checksOf({ answer, error, usd });
      const ok = Object.values(checks).every(Boolean);
      if (ok) passed += 1;
      total += usd;
      // A verified answer: its figures against the new answer's evidence, by arithmetic.
      const given: AnalysisAnswer | null = answer;
      const verified = c.expected ? compareFigures(c.expected, given && !error ? await evidenceNumbers(db, conv.id, given) : null) : null;
      await db.query(
        `INSERT INTO eval_results (run_id, case_id, question, attempt, passed, checks, figures, usd, steps, seconds, conversation_id, verdict, compared)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [
          runId,
          c.id,
          c.question,
          attempt,
          ok,
          JSON.stringify(checks),
          figuresFound(c.reference, answer),
          usd,
          steps,
          (Date.now() - started) / 1000,
          conv.id,
          verified?.verdict ?? null,
          verified ? JSON.stringify(verified.compared) : null,
        ],
      );
      await db.query('UPDATE eval_runs SET passed = $2, usd = $3, beat_at = now() WHERE id = $1', [runId, passed, total]);
      // The rest would fail the same way: it stops, shown as stopped.
      if (spentOut) return false;
    }
  }
  return true;
}

/** A team's evaluations, the latest first, with each answer's checks. */
export async function teamEvals(db: Db, teamId: string) {
  await closeStale(db, teamId);
  const runs = await db.query<{
    id: string;
    model: string;
    label: string;
    repeats: number;
    cases: number;
    started_at: string | Date;
    finished_at: string | Date | null;
    stopped: boolean;
    passed: number;
    usd: number;
    reason: 'model' | 'guide';
  }>('SELECT id, model, label, repeats, cases, started_at, finished_at, stopped, passed, usd, reason FROM eval_runs WHERE team_id = $1 ORDER BY started_at DESC LIMIT 20', [teamId]);
  const results = runs.length
    ? await db.query<{
        run_id: string;
        case_id: string;
        question: string;
        attempt: number;
        passed: boolean;
        checks: EvalChecks;
        figures: number | null;
        usd: number;
        steps: number;
        seconds: number;
        conversation_id: string | null;
        verdict: Verdict | null;
        compared: ComparedFigure[] | null;
      }>(
        'SELECT run_id, case_id, question, attempt, passed, checks, figures, usd, steps, seconds, conversation_id, verdict, compared FROM eval_results WHERE run_id = ANY($1::uuid[]) ORDER BY question, attempt',
        [runs.map((r) => r.id)],
      )
    : [];
  return runs.map((r) => {
    const mine = results.filter((x) => x.run_id === r.id);
    const verified = mine.filter((x) => x.verdict !== null);
    return {
      id: r.id,
      reason: r.reason,
      // Of the verified answers asked again, how many gave the same figures.
      verified: verified.length,
      unchanged: verified.filter((x) => x.verdict === 'same').length,
      model: r.model,
      label: r.label,
      repeats: r.repeats,
      cases: r.cases,
      started_at: new Date(r.started_at).toISOString(),
      finished_at: r.finished_at ? new Date(r.finished_at).toISOString() : null,
      stopped: r.stopped,
      passed: r.passed,
      usd: Number(r.usd),
      results: mine.map(({ run_id: _run, ...x }) => ({ ...x, usd: Number(x.usd), seconds: Number(x.seconds), figures: x.figures === null ? null : Number(x.figures) })),
    };
  });
}
