import type { BetaTool } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import { PROPOSE_DELIVERY_TOOL, PROPOSE_QUESTION_TOOL, REMEMBER_TOOL } from './platform-actions.js';
import { ANALYSIS_BUDGET, ANALYSIS_SYSTEM_PROMPT, BUDGET_NOTE, COMPUTE_TOOL, FINAL_NOTE, SHOW_VISUAL_TOOL, SUBMIT_ANALYSIS, SUBMIT_ANALYSIS_TOOL } from './analysis.js';
export { BUDGET_WARNING } from './analysis.js';
import { CREATE_SYSTEM_PROMPT, PLANNING_BUDGET, SUBMIT_PLAN, SUBMIT_PLAN_TOOL, SUBMIT_PROPOSALS, SUBMIT_PROPOSALS_TOOL, type WizardPhase } from './create.js';
import { CHAT_SYSTEM_PROMPT } from './prompt.js';
import { ANALYSIS_TOOLS, PLANNING_TOOLS } from './tool-policy.js';

/**
 * What the assistant is in each kind of conversation: its instructions, the
 * tools it gets, what one turn may spend, how it is told the budget runs low,
 * and the tool that delivers its answer. The loop reads the profile instead
 * of asking which mode it is in, so a new mode is a profile here.
 */

/** A tool as the loop sends it: the platform's own (from its MCP server) or one of the team's applications. */
type Tool = { name: string };

export interface TurnBudget {
  steps: number;
  usd: number;
  seconds: number;
}

/** What one request to build or change a dashboard may spend: 30 steps, 5 dollars and 20 minutes. */
export const BUILD_BUDGET: TurnBudget = { steps: 30, usd: 5, seconds: 20 * 60 };
/** What the assistant is told when a request to build has used most of its budget. */
export const BUILD_BUDGET_NOTE =
  'Context from the web app:\n- This request has used most of its budget. Finish the change you are making, save it, and say in a sentence what is left; do not start anything new.';

export interface AgentProfile {
  id: 'build' | 'analysis' | 'plan' | 'propose';
  /** The instructions it starts from (a note on the applications' tools may follow). */
  prompt: string;
  budget: TurnBudget;
  /**
   * The tool that delivers its answer, when a turn must end with one: it gets
   * one last call when the budget runs out, and any other tool is refused then.
   */
  deliver: string | null;
  /** Said to the model when the budget is almost spent. */
  nearEndNote: string;
  /** Said to the model for its last call, when it has a tool to deliver with. */
  lastCallNote: string | null;
  /** Steps count toward the warning: a question or a plan is told three steps before its last; building only when money or time runs low. */
  warnOnSteps: boolean;
  /** The notice the person gets when the money or time of the turn ran out. */
  budgetNotice: 'budget' | 'turn_budget';
  /** The tools it gets: the platform's, the applications' and its delivering tool. */
  tools<T extends Tool>(platform: T[], apps: T[]): (T | BetaTool)[];
  /** Why one of the platform's tools is refused here, or null when it may run (the delivering tools and the applications' are handled before). */
  refuses(tool: string): string | null;
  /** The team's applications' tools are offered. */
  apps: boolean;
  /** Results of reading tools are kept as evidence an answer can cite. */
  evidence: boolean;
  /** How a turn is recorded in the activity log. */
  audit: 'ai.analysis' | 'ai.question';
}

const planNote = (tool: string, spent: boolean) =>
  spent
    ? `Context from the web app:\n- The budget for this step is spent. Do not call any other tool: call ${tool} now with what you have, and say in it what you could not check.`
    : `Context from the web app:\n- The budget for this step is almost spent. Do not explore more: call ${tool} now with what you have, and say in it what you could not check.`;

const BUILD: AgentProfile = {
  id: 'build',
  prompt: CHAT_SYSTEM_PROMPT,
  budget: BUILD_BUDGET,
  deliver: null,
  nearEndNote: BUILD_BUDGET_NOTE,
  lastCallNote: null,
  warnOnSteps: false,
  budgetNotice: 'turn_budget',
  // The chat shows figures with show_visual, from the results it reads (its evidence).
  tools: (platform, apps) => [...platform, COMPUTE_TOOL, SHOW_VISUAL_TOOL, PROPOSE_QUESTION_TOOL, PROPOSE_DELIVERY_TOOL, REMEMBER_TOOL, ...apps],
  refuses: () => null,
  apps: true,
  evidence: true,
  audit: 'ai.question',
};

const ANALYSIS: AgentProfile = {
  id: 'analysis',
  prompt: ANALYSIS_SYSTEM_PROMPT,
  budget: ANALYSIS_BUDGET,
  deliver: SUBMIT_ANALYSIS,
  nearEndNote: BUDGET_NOTE,
  lastCallNote: FINAL_NOTE,
  warnOnSteps: true,
  budgetNotice: 'budget',
  // Analysis only reads; it may propose asking a question again on a schedule, which the person confirms.
  tools: (platform, apps) => [...platform.filter((t) => ANALYSIS_TOOLS.has(t.name)), COMPUTE_TOOL, PROPOSE_QUESTION_TOOL, REMEMBER_TOOL, ...apps, SUBMIT_ANALYSIS_TOOL],
  refuses: (tool) => (ANALYSIS_TOOLS.has(tool) ? null : `${tool} is not available here: the analysis assistant only reads.`),
  apps: true,
  evidence: true,
  audit: 'ai.analysis',
};

/**
 * The creation wizard: the same tools in every step, so the cached prompt and
 * earlier reasoning stay valid; what each step may use is checked when called.
 */
function creating(phase: WizardPhase): AgentProfile {
  const tools = <T extends Tool>(platform: T[]) => [...platform, SUBMIT_PLAN_TOOL, SUBMIT_PROPOSALS_TOOL];
  if (phase === 'build') return { ...BUILD, prompt: CREATE_SYSTEM_PROMPT, tools, apps: false, evidence: false };
  const deliver = phase === 'propose' ? SUBMIT_PROPOSALS : SUBMIT_PLAN;
  return {
    id: phase === 'propose' ? 'propose' : 'plan',
    prompt: CREATE_SYSTEM_PROMPT,
    budget: PLANNING_BUDGET,
    deliver,
    nearEndNote: planNote(deliver, false),
    lastCallNote: planNote(deliver, true),
    warnOnSteps: true,
    budgetNotice: 'budget',
    tools,
    refuses: (tool) => (PLANNING_TOOLS.has(tool) ? null : `${tool} is not available in the ${phase} step: you only read here. Call ${deliver} when you are ready.`),
    apps: false,
    evidence: false,
    audit: 'ai.question',
  };
}

/** The profile of a conversation's mode (and the wizard's step). */
export function profileFor(mode: string, phase: WizardPhase = 'build'): AgentProfile {
  if (mode === 'analysis') return ANALYSIS;
  if (mode === 'create') return creating(phase);
  return BUILD;
}
