import Anthropic from '@anthropic-ai/sdk';
import { audit } from '../audit.js';
import { computeOver } from '../connectors/files.js';
import { UserError } from '../errors.js';
import type {
  BetaContentBlock,
  BetaInputTransformation,
  BetaMessage,
  BetaMessageParam,
  BetaMessageStreamParams,
  BetaTool,
  BetaToolResultBlockParam,
  BetaToolUseBlock,
  BetaUsage,
} from '@anthropic-ai/sdk/resources/beta/messages/messages';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import type { Principal } from '../auth.js';
import { Dashboards } from '../dashboards/service.js';
import { diffDashboards, type BlockChanges } from '../dashboards/diff.js';
import { buildMcpServer, SERVER_INFO, type McpServices } from '../mcp.js';
import { Conversations, titleFrom, type ConversationRow } from './conversations.js';
import { CHAT_SYSTEM_PROMPT, CONTEXT_HEADER } from './prompt.js';
import { capabilitiesOf } from './providers/capabilities.js';
import { BUILD_BUDGET, profileFor } from './profiles.js';
import { cutAdviceFor, DASHBOARD_TOOLS, KEEP_RESULTS_OF, LOCAL_EDITS, RUN_ALONE } from './tool-policy.js';
import {
  AnalysisAnswerSchema,
  answerProblems,
  BUDGET_WARNING,
  COMPUTE,
  COMPUTE_MS,
  COMPUTE_ROWS,
  ComputeSchema,
  EVIDENCE_ROWS,
  EVIDENCE_TOOLS,
  evidenceFrom,
  MAX_VISUALS_PER_TURN,
  SHOW_VISUAL,
  SUBMIT_ANALYSIS,
  VisualSchema,
  visualProblems,
  type Visual,
  type AnalysisAnswer,
  type EvidenceData,
} from './analysis.js';
import {
  AI_MODELS,
  conversationUsage,
  costOf,
  offeredModel,
  recordUsage,
  retiredModelError,
  teamUsage,
  type AiModel,
  type AiProvider,
  type ModelPrice,
} from './settings.js';
import { resolveModel } from './registry.js';
import { MAX_PROPOSALS_PER_TURN, parseProposal, PLATFORM_ACTIONS, proposeAction, REMEMBER, SCHEDULE_ACTIONS } from './platform-actions.js';
import type { AiRole } from '../shared/ai.js';
import {
  planProblems,
  PlanSchema,
  planView,
  ProposalsSchema,
  SUBMIT_PLAN,
  SUBMIT_PROPOSALS,
  type PlanView,
  type Proposals,
  type WizardPhase,
} from './create.js';
import type { FileRef } from './conversations.js';
import { NO_APPS, openAppTools, type AppTools } from '../apps/toolbox.js';
import { appToolsFor, fitToTools, type ModelTool } from '../apps/search.js';
import type { ActionView } from '../apps/calls.js';

/**
 * The assistant's loop: send the conversation to Claude, stream the answer to
 * the web app, run the tools it asks for (the platform's MCP tools, in
 * process, bound to the person and team), and repeat until it is done.
 */

/** Room for the model's thinking and its answer in one response. */
export const MAX_TOKENS = 64_000;
/** Model calls in one turn at most, so a confused run cannot go on spending. */
export const MAX_STEPS = BUILD_BUDGET.steps;
// What each kind of conversation may do and spend is its profile (profiles.ts).
export { BUILD_BUDGET, BUILD_BUDGET_NOTE } from './profiles.js';
/** Tool results longer than this are cut before they reach the model. */
export const MAX_TOOL_RESULT_CHARS = 60_000;
/**
 * A dashboard document is let through whole: a page holds up to 200,000
 * characters (more once written as JSON), and a page read in part gets
 * rewritten without the blocks that were never seen.
 */
const MAX_DASHBOARD_RESULT_CHARS = 600_000;
/** Times a response that broke off (connection lost, unreadable tool input, the API overloaded mid-answer) is asked again. */
const RETRIES = 2;
/** Wait before asking again: a little longer each time. */
const retryDelay = (attempt: number) => 1_000 * 2 ** (attempt - 1) + Math.floor(Math.random() * 250);
/**
 * Longest a tool may run in process. A connection's queries may take up to
 * 600 s; the MCP client's own default (60 s) would cut them short.
 */
export const TOOL_TIMEOUT_MS = 11 * 60_000;

const BETAS = {
  /** Short progress notes between tool calls, while the reasoning stays hidden. */
  updates: 'thinking-display-updates-2026-08-18',
  /** If earlier messages ever stop matching (for example after an upgrade changes a tool), old reasoning is dropped instead of failing. */
  binding: 'thinking-binding-controls-2026-08-01',
  /** A declined request is retried by the API on the recommended fallback model. */
  fallback: 'server-side-fallback-2026-07-01',
  /** Old tool results are cleared from what the model reads once a conversation is long (server side: the stored conversation stays as sent). */
  contextEditing: 'context-management-2025-06-27',
  /** What came before is summarized by the API before a conversation outgrows the model's context window. */
  compaction: 'compact-2026-01-12',
} as const;

/**
 * Long conversations. Every turn sends the whole stored conversation, so the
 * API trims what the model reads instead: past CLEAR_TOOL_RESULTS_AT tokens it
 * clears old tool results (query rows, dashboard documents read earlier),
 * keeping the latest ones, in steps of at least CLEAR_AT_LEAST so the cached
 * conversation is written again rarely; past COMPACT_AT it summarizes what
 * came before, well inside the 1M-token window and leaving room for a whole
 * dashboard document. Neither edits the stored conversation: the API applies
 * them to its own copy, and preserved reasoning stays valid.
 */
export const CLEAR_TOOL_RESULTS_AT = CONTEXT_TRIM_AT;
const CLEAR_AT_LEAST = 50_000;
/** Tool calls whose results are kept when older ones are cleared. */
const KEEP_TOOL_USES = 6;
/**
 * Tools whose results are instructions or reference the model goes on following: never cleared.
 * read_guide also opens a guide's files, one section or some lines at a time: those are kept too
 * (the API tells tools apart by name only), and should be. They are the rules the model follows
 * through the rest of the turn, a section read at step 3 must still be there at step 30, and the
 * model opens only what the question needs, each read capped at 30,000 characters. search_guides
 * is not kept: its matches point to passages, and the passage that matters is read with read_guide.
 */
export const COMPACT_AT = CONTEXT_SUMMARY_AT;
/** A conversation whose request reaches this many tokens is long: the person is told, once a turn. */
export const LONG_CONVERSATION_TOKENS = 150_000;

/** How many tokens a request was, as sent: what the model read plus the old tool results the API cleared from it. */
export function requestTokens(message: Pick<BetaMessage, 'usage' | 'context_management'>): number {
  const u = message.usage;
  const cleared = (message.context_management?.applied_edits ?? []).reduce((n, e) => n + ('cleared_input_tokens' in e ? e.cleared_input_tokens : 0), 0);
  return (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + cleared;
}

const CONTEXT_FULL = 'This conversation has grown too long for the assistant. Start a new conversation to go on, and tell it what to pick up from this one.';

/** What the web app receives while a turn runs. */
export type ChatEvent =
  | { type: 'turn'; turn: number; conversation: string }
  | { type: 'block'; kind: 'text' | 'progress' }
  | { type: 'text'; delta: string }
  | { type: 'progress'; delta: string }
  | { type: 'tool'; id: string; name: string }
  /** images: the pictures the tool took, as files of the conversation (GET /api/chat/:id/files/:file). */
  | { type: 'tool_done'; id: string; ok: boolean; evidence?: string; images?: string[] }
  | { type: 'analysis'; answer: AnalysisAnswer }
  | { type: 'plan'; plan: PlanView }
  | { type: 'proposals'; proposals: Proposals }
  | { type: 'change'; dashboard: string; title: string; from: number; to: number; blocks: BlockChanges }
  /** A table or chart the assistant shows in the chat (show_visual), from one of the conversation's evidence. */
  | { type: 'visual'; visual: Visual }
  /** An action in one of the team's applications, waiting for the person to confirm or reject it. */
  | { type: 'action'; id: string; action: ActionView }
  /** The team's month, and what this conversation has cost and how many tokens its last request held. */
  | { type: 'usage'; used_usd: number; limit_usd: number; conversation_usd?: number; context_tokens?: number }
  | { type: 'notice'; code: NoticeCode; message: string }
  /** params: the values in the message, for the web app's translation (as in the API's errors). */
  | { type: 'error'; code: string; message: string; params?: Record<string, string | number> }
  /** stored: the turn kept something in the conversation (the person's message and at least one answer). */
  | { type: 'done'; turn: number; stored?: boolean };

export type { NoticeCode } from '../shared/chat.js';
import { CONTEXT_SUMMARY_AT, CONTEXT_TRIM_AT, TURN_ENDINGS, type NoticeCode } from '../shared/chat.js';
import { log, errorText } from '../log.js';

export interface StreamHandlers {
  /** A block starts; a tool the API runs itself (tool search) starts as 'tool' and ends with 'tool_done' when its result comes. */
  onBlock(kind: 'text' | 'progress' | 'tool' | 'tool_done', block: { id?: string; name?: string; ok?: boolean }): void;
  onText(delta: string): void;
  onThinking(delta: string): void;
  /**
   * The usage so far: billed even when the call is stopped or breaks off. The
   * API reports the final output count only at the end, so for a call that
   * does not finish the last value is an estimate from what streamed.
   */
  onUsage?(usage: BetaUsage): void;
}

/** One streamed model call. Replaced by a fake in tests. */
export type ModelCall = (params: BetaMessageStreamParams, on: StreamHandlers, signal: AbortSignal) => Promise<BetaMessage>;

// The adapter of Anthropic's API lives in providers/anthropic.ts; these are kept here for the code that imports them from the loop.
export { anthropicModel, checkApiKey, streamedTokens, streamingModel, unfinishedUsage } from './providers/anthropic.js';

// ---------------------------------------------------------------- tools

/** What a tool answered: its text, and the pictures it took (view_dashboard). */
export interface ToolOutput {
  text: string;
  isError: boolean;
  images?: { data: string; mediaType: string }[];
  /** What an analysis's answer can cite (a tool of the team's applications). */
  evidence?: EvidenceData | undefined;
  /** An action of one of the team's applications, proposed to the person. */
  action?: ActionView | undefined;
  /** A visual for the chat (show_visual), shown once its tool is done. */
  visual?: Visual | undefined;
}

export interface ToolBox {
  tools: BetaTool[];
  /** Runs a tool; the signal stops it (the person pressed Stop). */
  call(name: string, input: unknown, signal?: AbortSignal): Promise<ToolOutput>;
  close(): Promise<void>;
}

/** The platform's MCP tools, connected in process for one person and team. */
export async function openToolBox(services: McpServices, who: Principal): Promise<ToolBox> {
  const server = buildMcpServer(services, who, { source: 'ai' });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: `${SERVER_INFO.name}-assistant`, version: SERVER_INFO.version });
  await client.connect(clientSide);
  const { tools } = await client.listTools();
  return {
    // The same tools, in the same order, every time: the cached prompt and earlier reasoning depend on it.
    tools: tools.map((t) => ({
      name: t.name,
      description: [t.title, t.description].filter(Boolean).join('. '),
      input_schema: t.inputSchema as BetaTool['input_schema'],
      eager_input_streaming: true,
    })),
    async call(name, input, signal) {
      // The MCP server checks the input against the tool's schema before running it.
      // Stop cancels the call (and the query behind it); the time limit leaves room for the slowest connection.
      const result = await client.callTool(
        { name, arguments: (input ?? {}) as Record<string, unknown> },
        { timeout: TOOL_TIMEOUT_MS, ...(signal ? { signal } : {}) },
      );
      const content = result.content as { type: string; text?: string; data?: string; mimeType?: string }[];
      const text = content
        .filter((c) => c.type !== 'image')
        .map((c) => (c.type === 'text' ? (c.text ?? '') : `[${c.type}]`))
        .join('\n');
      const images = content.flatMap((c) => (c.type === 'image' && c.data && c.mimeType ? [{ data: c.data, mediaType: c.mimeType }] : []));
      return { text, isError: Boolean(result.isError), ...(images.length ? { images } : {}) };
    },
    async close() {
      await client.close().catch(() => undefined);
      await server.close().catch(() => undefined);
    },
  };
}

/** A tool result short enough for the model; a dashboard document goes whole. */
function clip(tool: string, text: string): string {
  const max = tool === 'get_dashboard' ? MAX_DASHBOARD_RESULT_CHARS : MAX_TOOL_RESULT_CHARS;
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n[Cut: ${text.length - max} more characters. ${cutAdviceFor(tool)}]`;
}

/**
 * An answer worth asking for again: the connection broke, the API ended a
 * stream it had started with an overloaded or internal error (the SDK only
 * retries errors that come before the stream starts), or the SDK could not
 * read the answer (a tool input that is not valid JSON, a stream that broke
 * off). Errors with an HTTP status were already retried by the SDK, and
 * errors of this platform's own code are not the API's: neither is asked again.
 */
export function worthRetrying(err: unknown): boolean {
  if (err instanceof Anthropic.APIConnectionError) return true;
  if (err instanceof Anthropic.APIError) return err.status === undefined && (err.type === 'overloaded_error' || err.type === 'api_error');
  return err instanceof Anthropic.AnthropicError;
}

/** Waits, unless the person stops the turn first. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (ms <= 0 || signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}

// ---------------------------------------------------------------- the loop

export interface TurnDeps {
  services: McpServices;
  who: Principal;
  conversations: Conversations;
  model: ModelCall;
  /**
   * The model to call, as the provider writes it, when the caller resolved it;
   * otherwise the loop finds the one for the conversation's task.
   */
  modelName?: string | undefined;
  /** That model's row in ai_models, recorded with what each call cost. */
  modelId?: string | undefined;
  /** Whose model it is: Claude (the default) or one behind an OpenAI-compatible API. */
  provider?: AiProvider;
  /** Another provider's prices, to count what the team spends; without them the highest known price is counted. */
  price?: ModelPrice;
  /** Opens the tools; tests may pass their own. */
  toolBox?: (services: McpServices, who: Principal) => Promise<ToolBox>;
  /** Opens the tools of the team's applications; tests may pass their own. */
  appTools?: typeof openAppTools;
  /** Milliseconds to wait before asking the model again after the nth failure; tests pass none. */
  retryDelay?: (attempt: number) => number;
  /** What the spending is counted as, when not the conversation's task: an evaluation's runs are 'eval'. */
  purpose?: 'eval' | undefined;
}

export interface TurnInput {
  conversation: ConversationRow;
  text: string;
  /** A context message for this turn, when it differs from the last one sent. */
  context?: string | undefined;
  /** What the person selected in the dashboard, sent with their message as data (never as a system message). */
  selection?: string | undefined;
  /** The creation wizard's step; a conversation of the wizard builds by default. */
  phase?: WizardPhase | undefined;
  /** Files attached to the message, already stored in the conversation. */
  files?: string[] | undefined;
  /** An analysis run on a schedule with a condition: its answer must say whether the condition holds (alert). */
  requireAlert?: boolean | undefined;
  /** A short label of what the person selected in the dashboard, kept with the turn. */
  about?: string | undefined;
  /** Nobody is there (a run on a schedule): sensitive tools of the team's applications are not offered. */
  unattended?: boolean | undefined;
}


/**
 * Cached for an hour: people read an answer and think before writing again,
 * and a 5-minute cache would expire between turns and be written again in full.
 */
const CACHE = { type: 'ephemeral', ttl: '1h' } as const;

/**
 * Whether this process asks the API to clear old tool results and summarize
 * long conversations. These are beta options: if the API ever refuses them,
 * the call is made again without them and the process stops sending them,
 * so the assistant keeps working (long conversations then grow as before).
 */
let contextManagementOn = true;

/** True when an API error is a refusal of the context-management options themselves. */
export function refusesContextManagement(err: unknown): boolean {
  return (
    err instanceof Anthropic.BadRequestError &&
    /context[_-]management|compact|clear_tool_uses|edits|anthropic-beta/i.test(err.message)
  );
}

/**
 * Whether this process defers the applications' tools behind the API's tool
 * search (MCP-8). If the API ever refuses it, the call is made again with
 * every tool loaded and the process stops deferring, so the assistant keeps
 * working (with all the tools in each call, as before).
 */
let toolSearchOn = true;

/** True when an API error is a refusal of the tool search or of deferred tools. */
export function refusesToolSearch(err: unknown): boolean {
  return err instanceof Anthropic.BadRequestError && /tool[_ ]search|defer_loading|tool reference/i.test(err.message);
}

/** The request for one model call. Everything before `messages` is the same on every call. */
export function buildRequest(
  model: string,
  tools: ModelTool[],
  messages: BetaMessageParam[],
  system = CHAT_SYSTEM_PROMPT,
  options: { contextManagement?: boolean } = {},
): BetaMessageStreamParams {
  // Only Claude models can fall back to another; another provider's model ignores the field anyway.
  const claude = Object.hasOwn(AI_MODELS, model) ? AI_MODELS[model as AiModel] : null;
  const fallbacks = claude?.fallbacks ?? false;
  // Progress notes between tool calls, on the models that write them.
  const updates = claude?.updates ?? true;
  const managed = options.contextManagement ?? true;
  const names = new Set(tools.map((t) => t.name));
  return {
    model,
    max_tokens: MAX_TOKENS,
    thinking: { type: 'adaptive', ...(updates ? { display: 'updates' as const } : {}), block_binding: { prefix_mismatch_behavior: 'drop_block' } },
    output_config: { effort: 'medium' },
    system: [{ type: 'text', text: system, cache_control: CACHE }],
    tools,
    messages,
    // The growing conversation is cached too, so each step only pays for what is new.
    cache_control: CACHE,
    // The same settings on every request, so they never change what is cached.
    ...(managed ? { context_management: {
      edits: [
        {
          type: 'clear_tool_uses_20250919',
          trigger: { type: 'input_tokens', value: CLEAR_TOOL_RESULTS_AT },
          keep: { type: 'tool_uses', value: KEEP_TOOL_USES },
          clear_at_least: { type: 'input_tokens', value: CLEAR_AT_LEAST },
          exclude_tools: KEEP_RESULTS_OF.filter((n) => names.has(n)),
        },
        { type: 'compact_20260112', trigger: { type: 'input_tokens', value: COMPACT_AT } },
      ],
    } } : {}),
    betas: [...(updates ? [BETAS.updates] : []), BETAS.binding, ...(managed ? [BETAS.contextEditing, BETAS.compaction] : []), ...(fallbacks ? [BETAS.fallback] : [])],
    ...(fallbacks ? { fallbacks: 'default' as const } : {}),
  };
}

/** Calls to tools the API runs itself; their results come back in the same answer. */
const SERVER_CALLS = new Set<string>(['server_tool_use', 'mcp_tool_use']);

/**
 * What of an answer goes back to the model, and so is stored. When Claude
 * declined and the API had another model answer, a `fallback` block marks
 * each switch, and what the declined attempt wrote before the last switch
 * must not be echoed: its reasoning, its tool calls and anything else
 * internal are left out, while its text, the switch points (in place) and
 * server-tool calls paired with their results stay. Only the tool calls that
 * remain are run.
 */
export function replayable(content: BetaContentBlock[]): BetaContentBlock[] {
  const boundary = content.findLastIndex((b) => b.type === 'fallback');
  if (boundary < 0) return content;
  const before = content.slice(0, boundary);
  const idOf = (b: BetaContentBlock) => (SERVER_CALLS.has(b.type) ? (b as { id: string }).id : null);
  const resultOf = (b: BetaContentBlock) => ('tool_use_id' in b && typeof b.tool_use_id === 'string' ? b.tool_use_id : null);
  const calls = new Set(before.map(idOf).filter((id): id is string => id !== null));
  const answered = new Set(before.map(resultOf).filter((id): id is string => id !== null));
  const keep = (b: BetaContentBlock) => {
    if (b.type === 'text' || b.type === 'fallback' || b.type === 'compaction') return true;
    const call = idOf(b);
    if (call !== null) return answered.has(call);
    const result = resultOf(b);
    return result !== null && calls.has(result);
  };
  return [...before.filter(keep), ...content.slice(boundary)];
}

/** Why the API dropped reasoning it was sent back, for the log. */
const DROP_REASONS: Record<string, string> = {
  prefix_binding_mismatch:
    "the request before it changed since it was written: expected once in each conversation after an upgrade that changed the assistant's instructions or tools; otherwise a bug, since stored conversations must only grow",
  model_binding_mismatch: 'another model wrote it (a fallback answer or a model change)',
  organization_binding_mismatch: 'it was written under another Anthropic organization (the API key was replaced by one of another account)',
  end_user_binding_mismatch: 'it was written for another end user',
};

/**
 * A warning for the log when the API reports reasoning it dropped (or let
 * through although it failed its check), null when there is nothing new. The
 * request asks the API to drop such blocks instead of failing, which would
 * otherwise hide that the cached conversation is written again from there.
 */
export function droppedReasoningWarning(list: BetaInputTransformation[] | null | undefined, seen: Set<string>): string | null {
  const fresh = (list ?? []).filter((t) => (t.type === 'thinking_dropped' || t.type === 'thinking_mismatch_allowed') && !seen.has(`${t.type} ${t.path}`));
  if (!fresh.length) return null;
  for (const t of fresh) seen.add(`${t.type} ${t.path}`);
  const lines = fresh.map(
    (t) => `${t.path} ${t.type === 'thinking_dropped' ? 'dropped' : 'let through although it failed the check'}: ${t.reason} (${DROP_REASONS[t.reason] ?? 'a reason this platform does not know'})`,
  );
  return `the API set aside earlier reasoning, and the cached conversation is written again from there: ${lines.join('; ')}`;
}

function apiErrorEvent(err: unknown): Extract<ChatEvent, { type: 'error' }> {
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
    return { type: 'error', code: 'ai.key_rejected', message: "The API rejected the organization's key. An organization admin can replace it." };
  }
  if (err instanceof Anthropic.RateLimitError) return { type: 'error', code: 'ai.rate_limited', message: 'The API is limiting requests for this key. Try again in a minute.' };
  // An overloaded or internal error, before the answer started (a 5xx) or in the middle of it (an error event).
  if (err instanceof Anthropic.InternalServerError || (err instanceof Anthropic.APIError && err.status === undefined && (err.type === 'overloaded_error' || err.type === 'api_error'))) {
    return { type: 'error', code: 'ai.unavailable', message: 'The API is busy or unavailable. Try again in a minute.' };
  }
  // The request as a whole is over the API's size limit (32 MB): files and long results add up.
  if (err instanceof Anthropic.ContentTooLargeError) {
    log.error('ai', 'the request was too large for the model API', err);
    return {
      type: 'error',
      code: 'ai.request_too_large',
      message: 'This conversation is too large to send to the assistant, with its files and long results. Start a new conversation, with fewer or smaller files.',
    };
  }
  if (err instanceof Anthropic.BadRequestError) {
    // More than the model's context window. The API gives this case no code of its own, only these words.
    // Claude says "prompt is too long"; OpenAI-compatible APIs speak of the context length.
    if (/prompt is too long|maximum context length|context[_ ]length[_ ]exceeded|context window/i.test(err.apiMessage ?? err.message)) {
      return { type: 'error', code: 'ai.context_full', message: CONTEXT_FULL };
    }
    log.error('ai', 'the model API refused the request', err);
    return { type: 'error', code: 'ai.bad_request', message: 'The API refused the request. If it happens again, start a new conversation.' };
  }
  if (err instanceof Anthropic.APIError) {
    log.error('ai', 'the model API answered an error', err, { status: err.status });
    return { type: 'error', code: 'ai.api_error', message: 'The assistant could not answer. Try again.' };
  }
  log.error('ai', 'the turn stopped on an unexpected error', err);
  return { type: 'error', code: 'ai.failed', message: UNEXPECTED };
}

const UNEXPECTED = 'The assistant stopped because of an unexpected error. Try again.';

/** The task a turn does, which says which model the organization set for it. */
export function roleOf(mode: string, phase: WizardPhase | undefined, unattended: boolean | undefined): AiRole {
  if (mode === 'analysis') return unattended ? 'scheduled' : 'analysis';
  if (mode === 'create') return (phase ?? 'build') === 'build' ? 'build' : 'plan';
  return 'build';
}

/**
 * Runs one turn: the person's message, then model calls and tool runs until
 * the model is done, the team's monthly limit is reached, or the person stops it.
 * Only complete steps are stored, and the person's message only with the first
 * answer, so the stored conversation is always one the API accepts.
 */
export async function runTurn(deps: TurnDeps, input: TurnInput, emit: (e: ChatEvent) => void, signal: AbortSignal): Promise<void> {
  // Each turn is kept as it went (conversation_turns): when, how it ended, its notices and error, the model and the cost.
  const record: TurnRecord = { turn: 0, notices: [], error: null, model: null, usd: 0, open: new Set() };
  let attempt: Promise<number> | null = null;
  const watched = (e: ChatEvent): void => {
    // A tool call that streamed and never ran (cut off, refused, its call broke off) is not left running in the web app.
    if (e.type === 'done') for (const id of [...record.open]) watched({ type: 'tool_done', id, ok: false });
    if (e.type === 'tool') record.open.add(e.id);
    else if (e.type === 'tool_done') record.open.delete(e.id);
    else if (e.type === 'turn') {
      record.turn = e.turn;
      attempt = deps.conversations.startTurn(input.conversation.id, e.turn, input.about ?? null).catch((err: unknown) => {
        log.error('ai', 'could not record the turn', err);
        return 0;
      });
    } else if (e.type === 'notice') record.notices.push({ code: e.code, message: e.message });
    else if (e.type === 'error') record.error = { code: e.code, message: e.message, ...(e.params ? { params: e.params } : {}) };
    emit(e);
  };
  try {
    await turnBody(deps, input, watched, signal, record);
  } catch (err) {
    // What the person is told (the route sends ai.failed) is what the turn's record keeps, not "done".
    record.error ??= { code: 'ai.failed', message: UNEXPECTED };
    throw err;
  } finally {
    const n = attempt ? await attempt : 0;
    if (n) {
      await deps.conversations
        .endTurn(input.conversation.id, record.turn, n, { outcome: outcomeOf(record), notices: record.notices, error: record.error, model: record.model, usd: record.usd })
        .catch((err: unknown) => log.error('ai', 'could not record the end of the turn', err));
    }
  }
}

/** What is kept of a turn while it runs. */
interface TurnRecord {
  turn: number;
  notices: { code: string; message: string }[];
  error: { code: string; message: string; params?: Record<string, string | number> } | null;
  model: string | null;
  usd: number;
  /** Tool calls the web app was told started and not yet that they ended. */
  open: Set<string>;
}

function outcomeOf(record: TurnRecord): string {
  if (record.error) return 'error';
  return record.notices.findLast((n) => TURN_ENDINGS.has(n.code))?.code ?? 'done';
}

async function turnBody(deps: TurnDeps, input: TurnInput, emit: (e: ChatEvent) => void, signal: AbortSignal, record: TurnRecord): Promise<void> {
  const { services, who, conversations } = deps;
  const conv = input.conversation;
  const turn = (await conversations.lastTurn(conv.id)) + 1;
  emit({ type: 'turn', turn, conversation: conv.id });

  // The model the person chose for the conversation, or the one the organization set for its task.
  const role = roleOf(conv.mode, input.phase, input.unattended);
  let model: string;
  let provider = deps.provider;
  let price = deps.price;
  let modelId = deps.modelId;
  try {
    if (deps.modelName) model = deps.modelName;
    else {
      const found = await resolveModel(services.db, services.pool.box, { organizationId: who.organizationId, teamId: who.teamId, role, chosen: conv.model_id });
      if (found) {
        model = found.model;
        provider = found.provider;
        price = found.price;
        modelId = found.modelId;
      } else {
        // Nothing set up (tests that pass their own model): the conversation's own, while the platform offers it.
        const own = offeredModel(conv.model);
        if (!own) throw retiredModelError(conv.model);
        model = own;
      }
    }
  } catch (err) {
    if (!(err instanceof UserError)) throw err;
    emit({ type: 'error', code: err.code!, message: err.message, ...(err.params ? { params: err.params } : {}) });
    emit({ type: 'done', turn, stored: false });
    return;
  }
  if (model !== conv.model) {
    // Another model from here on. The API drops, unbilled, the earlier reasoning the new model
    // cannot read, and the cache starts again once; the person keeps what was said. The wizard
    // changes model between its steps when the organization set one for planning: no notice.
    await conversations.update(conv.id, { model });
    if (turn > 1 && conv.mode !== 'create') {
      emit({ type: 'notice', code: 'model_changed', message: 'This conversation goes on with another model. Earlier reasoning is not carried over.' });
    }
  }
  record.model = model;
  /** What the model can do: the loop asks this, not which provider it is. */
  const capabilities = capabilitiesOf(provider);

  const limitReached = async (): Promise<boolean> => {
    const usage = await teamUsage(services.db, { teamId: who.teamId, timeZone: services.timeZone });
    const here = await conversationUsage(services.db, conv.id);
    emit({ type: 'usage', used_usd: usage.used_usd, limit_usd: usage.limit_usd, conversation_usd: here.usd, context_tokens: here.context_tokens });
    if (!usage.enabled || usage.used_usd < usage.limit_usd) return false;
    emit({ type: 'notice', code: 'limit', message: "This team has used this month's assistant budget. An organization admin can raise it." });
    return true;
  };
  if (await limitReached()) {
    emit({ type: 'done', turn, stored: false });
    return;
  }

  // The person's message, then the context it was written in and any waiting
  // note. The API accepts a system message only between a person's message and
  // an answer, so the opening is stored together with the first answer: a turn
  // that gets none (an error, a refusal, a stop) leaves the conversation as it was.
  const note = await conversations.note(conv.id);
  const refs: FileRef[] = (input.files ?? []).map((id) => ({ type: 'platform_file', id }));
  // A file is stored once, apart; the message keeps a reference to it.
  // A selection goes with the message as data, like an attached file, before the person's words.
  const opening = [
    { role: 'user', content: [...refs, ...(input.selection ? [{ type: 'text', text: input.selection }] : []), { type: 'text', text: input.text }] },
  ] as BetaMessageParam[];
  const system = [input.context ?? (note ? CONTEXT_HEADER : null), note].filter(Boolean).join('\n');
  if (system) opening.push({ role: 'system', content: system });
  let opened = false;
  const store = async (entries: BetaMessageParam[]) => {
    await conversations.append(conv.id, turn, opened ? entries : [...opening, ...entries]);
    if (!opened) {
      opened = true;
      // Named with its first stored answer: a first turn that stores nothing leaves no empty conversation in the list.
      await conversations.update(conv.id, { title: titleFrom(input.text) });
      if (input.context) await conversations.update(conv.id, { lastContext: input.context });
      if (note) await conversations.clearNote(conv.id, note);
    }
  };

  const boards = new Dashboards(services, who);
  // The analysis assistant only reads, answers through submit_analysis and has a budget per question.
  const analysis = conv.mode === 'analysis';
  // The creation wizard: the same tools in every step, so the cached prompt and earlier reasoning stay valid;
  // what each step may use is checked here.
  const creating = conv.mode === 'create';
  const phase: WizardPhase = creating ? (input.phase ?? 'build') : 'build';
  const planning = creating && phase !== 'build';
  /** What this kind of conversation is: its instructions, tools, budget and how it delivers (profiles.ts). */
  const profile = profileFor(conv.mode, phase);
  const history = await conversations.messages(conv.id);
  const openingSent = refs.length ? await conversations.withFiles(conv.id, opening) : opening;
  // Opened after what can fail on the way: the finally of the loop closes it.
  const box = await (deps.toolBox ?? openToolBox)(services, who);
  // The team's applications, read only: in analyses and in the chat, not in the creation wizard. Their sensitive
  // tools only with the person there, in a conversation nobody else reads.
  let apps: AppTools = NO_APPS;
  if (profile.apps) {
    try {
      apps = await (deps.appTools ?? openAppTools)(services, who, {
        conversationId: conv.id,
        turn,
        sensitive: !input.unattended && conv.shared_at === null,
        // Changes in another application only from the chat, proposed to an editor or a lead who is there.
        actions: !analysis && !input.unattended && who.role !== 'viewer',
      });
    } catch (err) {
      log.error('apps', 'could not open the applications’ tools', err);
    }
  }
  // Many application tools are searched for, not all sent (MCP-8); the platform's own stay loaded.
  let appPlan = toolSearchOn ? appToolsFor(apps, { capabilities, history }) : { tools: apps.tools, note: null };
  // A question asked on a schedule does without compute for now: nobody is there to look at how a figure was derived.
  // Nor proposals to set something up, nor in a conversation shared with the team.
  const toolsWith = (appTools: ModelTool[]): ModelTool[] =>
    profile
      .tools(box.tools, appTools)
      .filter(
        (t) =>
          !(input.unattended && t.name === COMPUTE) &&
          !((input.unattended || conv.shared_at !== null) && PLATFORM_ACTIONS.has(t.name)) &&
          // Viewers do not set up schedules: not offered, rather than offered and refused.
          !(who.role === 'viewer' && SCHEDULE_ACTIONS.has(t.name)),
      );
  const basePrompt = profile.prompt;
  let tools = toolsWith(appPlan.tools);
  let systemPrompt = appPlan.note ? `${basePrompt}\n\n${appPlan.note}` : basePrompt;
  const budget = profile.budget;
  const submitTool = phase === 'propose' ? SUBMIT_PROPOSALS : SUBMIT_PLAN;
  const started = Date.now();
  let spent = 0;
  let warned = false;
  let answered = false;
  /**
   * The budget ran out: an analysis (or the wizard's plan) gets one last call
   * that may only deliver its answer, instead of ending with nothing.
   */
  let lastCall = false;
  /** The last call came back (with or without the answer). */
  let lastAnswered = false;
  /** Which limit ran out, told to the person when no answer came of the last call. */
  let overrun: 'max_steps' | 'budget' = 'max_steps';
  const deliverTool = profile.deliver;
  const stopNotice = (code: 'max_steps' | 'budget') =>
    emit(
      code === 'max_steps'
        ? { type: 'notice', code, message: 'The assistant took too many steps and was stopped. Ask it to continue if needed.' }
        : profile.budgetNotice === 'budget'
          ? { type: 'notice', code, message: 'This question used up its budget, so the analysis stopped. Ask a narrower question, or ask it to continue.' }
          : { type: 'notice', code: 'turn_budget', message: 'This request used up its budget, so the assistant stopped. Ask it to continue if needed.' },
    );
  /** A note for the model sent with the next request, stored with the step that answers it. */
  let pendingNote: BetaMessageParam | null = null;
  /** Per dashboard: the version before the assistant's first save in this turn. */
  const firstVersion = new Map<string, number>();
  let messages = [...history, ...openingSent];
  /** Tools this turn used and how many times, for the audit log. */
  const toolsUsed = new Map<string, number>();
  /** Reasoning the API reported setting aside in this turn, each logged once. */
  const setAside = new Set<string>();
  /** The person was told in this turn that the conversation is long. */
  let toldLong = false;
  /** Visuals shown in this turn (show_visual), and schedules proposed. */
  let shownVisuals = 0;
  let proposals = 0;
  let retries = 0;

  try {
    for (let step = 0; ; step++) {
      if (signal.aborted) {
        emit({ type: 'notice', code: 'stopped', message: 'Stopped.' });
        break;
      }
      const elapsed = (Date.now() - started) / 1000;
      const over = step >= budget.steps ? 'max_steps' : spent >= budget.usd || elapsed >= budget.seconds ? 'budget' : null;
      // After a paused answer (pause_turn, compaction) the model goes on with its own: a note cannot come in between.
      const afterAnswer = messages.at(-1)?.role === 'assistant';
      // The last call, asked again after it broke off, still goes.
      if (over && !(lastCall && !lastAnswered)) {
        if (!profile.deliver || lastCall || answered || afterAnswer) {
          stopNotice(lastCall ? overrun : over);
          break;
        }
        // One last call, told to deliver what it has; any other tool is refused (runTool).
        lastCall = true;
        overrun = over;
        warned = true;
        const last: BetaMessageParam = { role: 'system', content: profile.lastCallNote ?? '' };
        // A note not sent yet (its call failed) gives way to this one, so what is stored is what was sent.
        messages = [...messages.filter((m) => m !== pendingNote), last];
        pendingNote = last;
      }
      if (step > 0 && (await limitReached())) break;
      // Near the end of the budget, the analysis (or the plan) is asked to answer with what it has.
      // A request to build is told only when its money or time runs low: its steps are a separate, older limit.
      const nearEnd =
        spent >= budget.usd * BUDGET_WARNING || elapsed >= budget.seconds * BUDGET_WARNING || (profile.warnOnSteps && step >= budget.steps - 3);
      if (!warned && step > 0 && nearEnd && !afterAnswer) {
        warned = true;
        pendingNote = { role: 'system', content: profile.nearEndNote };
        messages = [...messages, pendingNote];
      }

      let message: BetaMessage;
      /** What the call reported using before it ended, in case it does not finish. */
      let partial: BetaUsage | null = null;
      const callStarted = Date.now();
      try {
        message = await deps.model(
          buildRequest(model, tools, fitToTools(messages, tools), systemPrompt, { contextManagement: contextManagementOn }),
          {
            onBlock: (kind, block) => {
              if (kind === 'tool') emit({ type: 'tool', id: block.id ?? '', name: block.name ?? '' });
              else if (kind === 'tool_done') emit({ type: 'tool_done', id: block.id ?? '', ok: block.ok ?? true });
              else emit({ type: 'block', kind });
            },
            onText: (delta) => {
              if (delta) emit({ type: 'text', delta });
            },
            // Hidden reasoning arrives empty; only the progress notes have text.
            onThinking: (delta) => {
              if (delta) emit({ type: 'progress', delta });
            },
            onUsage: (u) => {
              partial = u;
            },
          },
          signal,
        );
        retries = 0;
        if (lastCall) lastAnswered = true;
      } catch (err) {
        // What it had started to stream never runs: asked again, the model writes new calls.
        for (const id of [...record.open]) emit({ type: 'tool_done', id, ok: false });
        // A call that was stopped or broke off is still billed for what it used.
        if (partial) {
          const cost = costOf(partial, model, price);
          spent += cost.usd;
          await recordUsage(services.db, {
            organizationId: who.organizationId,
            teamId: who.teamId,
            userId: who.userId,
            conversationId: conv.id,
            model,
            cost,
            provider,
            purpose: deps.purpose ?? role,
            modelId,
            durationMs: Date.now() - callStarted,
            stop: signal.aborted ? 'stopped' : 'failed',
          }).catch(
            (e: unknown) => log.error('ai', 'could not record usage', e),
          );
        }
        if (signal.aborted) {
          emit({ type: 'notice', code: 'stopped', message: 'Stopped.' });
          break;
        }
        // The API refused the context-management options: the same call again without them, from now on.
        // Only Anthropic's API is sent these options: another provider's refusal says nothing about them.
        if (capabilities.contextEditing && contextManagementOn && refusesContextManagement(err)) {
          contextManagementOn = false;
          log.warn('ai', 'The API refused the context-management options; long conversations are no longer trimmed by it', { error: errorText(err) });
          step -= 1;
          continue;
        }
        // The API refused the tool search: the same call again with every tool loaded, from now on.
        if (capabilities.toolSearch && appPlan.note && refusesToolSearch(err)) {
          toolSearchOn = false;
          log.warn('ai', 'The API refused the tool search; the applications’ tools are sent whole from now on', { error: errorText(err) });
          appPlan = { tools: apps.tools, note: null };
          tools = toolsWith(appPlan.tools);
          systemPrompt = basePrompt;
          step -= 1;
          continue;
        }
        // A broken-off stream, an unreadable tool input or an API overloaded mid-answer: ask again, a few times, after a pause.
        if (worthRetrying(err) && retries < RETRIES) {
          retries += 1;
          await pause((deps.retryDelay ?? retryDelay)(retries), signal);
          // The same step, asked again: it does not count as another one (its time and money still do).
          step -= 1;
          continue;
        }
        emit(apiErrorEvent(err));
        break;
      }

      const cost = costOf(message.usage, model, price);
      spent += cost.usd;
      await recordUsage(services.db, {
        organizationId: who.organizationId,
        teamId: who.teamId,
        userId: who.userId,
        conversationId: conv.id,
        model,
        cost,
        provider,
        purpose: deps.purpose ?? role,
        modelId,
        durationMs: Date.now() - callStarted,
        stop: message.stop_reason ?? undefined,
        contextTokens: requestTokens(message),
      });
      const warning = droppedReasoningWarning(message.input_transformations, setAside);
      if (warning) log.warn('ai', warning, { conversation: conv.id, turn });
      if (message.content.some((b) => b.type === 'fallback')) {
        emit({ type: 'notice', code: 'fallback', message: 'Another model answered this request after the first one declined it.' });
      }
      if (message.content.some((b) => b.type === 'compaction')) {
        emit({
          type: 'notice',
          code: 'compacted',
          message: 'This conversation is so long that its earlier part was summarized for the assistant, and details from it may be lost. For a new topic, start a new conversation.',
        });
      } else if (!toldLong && requestTokens(message) >= LONG_CONVERSATION_TOKENS) {
        toldLong = true;
        emit({
          type: 'notice',
          code: 'long_conversation',
          message: 'This conversation is getting long: each answer costs more, and older tool results are left out of what the assistant reads. For a new topic, start a new conversation.',
        });
      }

      if (message.stop_reason === 'refusal') {
        // The partial answer is dropped, and a declined request is not kept in the conversation.
        emit({ type: 'notice', code: 'refusal', message: 'The model declined this request. Try asking in a different way.' });
        break;
      }
      // After a fallback, what the declined attempt wrote before the switch is neither sent back nor run.
      const content = replayable(message.content);
      for (const b of message.content) {
        if (b.type === 'tool_use' && !content.includes(b)) emit({ type: 'tool_done', id: b.id, ok: false });
      }
      const toolUses = content.filter((b): b is BetaToolUseBlock => b.type === 'tool_use');
      // Searches the API ran for tools count too.
      for (const b of content) if (b.type === 'server_tool_use') toolsUsed.set(b.name, (toolsUsed.get(b.name) ?? 0) + 1);
      if (message.stop_reason === 'max_tokens' && toolUses.length) {
        // A cut-off tool call can look valid; never run it.
        emit({ type: 'notice', code: 'truncated', message: 'The answer was too long and was cut off. Ask for a smaller change.' });
        break;
      }
      // A note sent with this request is stored with the answer to it.
      const noted: BetaMessageParam[] = pendingNote ? [pendingNote] : [];
      pendingNote = null;
      if (message.stop_reason === 'model_context_window_exceeded') {
        // The conversation filled the model's context window during the answer. A cut-off tool call is
        // never run; a text answer cut short is kept, as with max_tokens.
        if (!toolUses.length) await store([...noted, { role: 'assistant', content }]);
        emit({ type: 'notice', code: 'context_full', message: CONTEXT_FULL });
        break;
      }
      // Paused by the API (a long turn, or after summarizing the conversation): sent back as it is to go on.
      if (message.stop_reason === 'pause_turn' || message.stop_reason === 'compaction') {
        await store([...noted, { role: 'assistant', content }]);
        messages = [...messages, { role: 'assistant', content }];
        continue;
      }
      if (!toolUses.length) {
        await store([...noted, { role: 'assistant', content }]);
        if (message.stop_reason === 'max_tokens') {
          emit({ type: 'notice', code: 'truncated', message: 'The answer was too long and was cut off.' });
        }
        if (lastCall && !answered) stopNotice(overrun);
        break;
      }

      for (const use of toolUses) toolsUsed.set(use.name, (toolsUsed.get(use.name) ?? 0) + 1);
      // Run every tool the model asked for, then answer them all in one message. Reads asked for
      // together run together; a write runs alone, in the model's order, after everything before it.
      const results: BetaToolResultBlockParam[] = [];
      /** Per dashboard, the drafts this step saved: the draft the first one was made on, and the latest. */
      const stepSaves = new Map<string, { from: number; to: number }>();
      for (let i = 0; i < toolUses.length; ) {
        let j = i + 1;
        if (!RUN_ALONE.has(toolUses[i]!.name)) while (j < toolUses.length && !RUN_ALONE.has(toolUses[j]!.name)) j++;
        const batch = toolUses.slice(i, j);
        const outs = await Promise.all(batch.map((use) => runTool(use, stepSaves)));
        // Then, one at a time in the model's order: evidence numbers, notices and changes.
        for (let k = 0; k < batch.length; k++) results.push(await finishTool(batch[k]!, outs[k]!, stepSaves));
        i = j;
      }
      const stepMessages: BetaMessageParam[] = [
        ...noted,
        { role: 'assistant', content },
        { role: 'user', content: results },
      ];
      await store(stepMessages);
      // A picture a tool took is stored as a reference: the model reads the picture itself.
      const pictured = results.some((r) => Array.isArray(r.content) && (r.content as { type: string }[]).some((b) => b.type === 'platform_file'));
      messages = [...messages.filter((m) => !noted.includes(m)), ...(pictured ? await conversations.withFiles(conv.id, stepMessages) : stepMessages)];
      // The answer is delivered: the turn ends without another call.
      if (answered) break;
    }
  } catch (err) {
    emit(apiErrorEvent(err));
  } finally {
    await box.close();
    await apps.close();
    await audit(services.db, {
      organizationId: who.organizationId,
      teamId: who.teamId,
      actorId: who.userId,
      action: profile.audit,
      target: conv.id,
      details: {
        question: input.text.length > 500 ? `${input.text.slice(0, 500)}…` : input.text,
        ...(creating ? { step: phase } : {}),
        ...(refs.length ? { files: refs.length } : {}),
        tools: Object.fromEntries(toolsUsed),
        usd: Math.round(spent * 10_000) / 10_000,
        ...(conv.dashboard_id ? { dashboard_id: conv.dashboard_id } : {}),
      },
    });
  }
  const usage = await teamUsage(services.db, { teamId: who.teamId, timeZone: services.timeZone });
  const here = await conversationUsage(services.db, conv.id);
  emit({ type: 'usage', used_usd: usage.used_usd, limit_usd: usage.limit_usd, conversation_usd: here.usd, context_tokens: here.context_tokens });
  record.usd = spent;
  emit({ type: 'done', turn, stored: opened });

  /** One tool the model asked for: the platform's own, or one of the MCP tools. */
  async function runTool(use: BetaToolUseBlock, stepSaves: Map<string, { from: number; to: number }>): Promise<ToolOutput> {
    if (lastCall && use.name !== deliverTool) return { text: `The budget is spent: only ${deliverTool} can run now.`, isError: true };
    if (use.name === SUBMIT_ANALYSIS) return submit(use.input);
    if (use.name === SHOW_VISUAL) return showVisual(use.input);
    if (use.name === COMPUTE && !input.unattended) return compute(use.input);
    if (PLATFORM_ACTIONS.has(use.name)) return propose(use);
    if (apps.has(use.name)) {
      try {
        return await apps.call(use.name, use.input, signal, use.id);
      } catch (err) {
        return { text: `The tool failed: ${err instanceof Error ? err.message : String(err)}`, isError: true };
      }
    }
    if (creating && (use.name === SUBMIT_PLAN || use.name === SUBMIT_PROPOSALS)) return deliver(use.name, use.input);
    // What this kind of conversation may not use (the analysis assistant and the wizard's plan only read).
    const refused = profile.refuses(use.name);
    if (refused) return { text: refused, isError: true };
    try {
      return await box.call(use.name, onTopOfOwnSaves(use, stepSaves), signal);
    } catch (err) {
      return { text: `The tool failed: ${err instanceof Error ? err.message : String(err)}`, isError: true };
    }
  }

  /**
   * Edits of one dashboard asked for together all name the draft the model
   * read, which the first of them replaced. Each one after the first goes on
   * top of the assistant's own save of this step, and only while nobody
   * else saved in between (the service checks that). A whole new document
   * (save_dashboard) is never moved this way: it would drop the other edits.
   */
  function onTopOfOwnSaves(use: BetaToolUseBlock, stepSaves: Map<string, { from: number; to: number }>): unknown {
    if (!LOCAL_EDITS.has(use.name) || !use.input || typeof use.input !== 'object') return use.input;
    const input = use.input as { name?: unknown; base_version?: unknown };
    const saves = typeof input.name === 'string' ? stepSaves.get(input.name) : undefined;
    if (!saves || typeof input.base_version !== 'number' || input.base_version < saves.from || input.base_version >= saves.to) return use.input;
    return { ...input, base_version: saves.to };
  }

  /** What follows a tool's run, in the model's order: its evidence number, the notice to the web app and the change it saved. */
  async function finishTool(use: BetaToolUseBlock, result: ToolOutput, stepSaves: Map<string, { from: number; to: number }>): Promise<BetaToolResultBlockParam> {
    let out = result;
    let evidence: string | undefined;
    // Pictures are kept with the conversation like attached files, once; the result refers to them.
    const pictures: string[] = [];
    if (!out.isError && out.images?.length) {
      try {
        for (const [i, image] of out.images.entries()) {
          const size = Math.floor((image.data.length * 3) / 4);
          pictures.push((await conversations.addFile(conv.id, { name: `${use.name}-${i + 1}.jpg`, media_type: image.mediaType, kind: 'image', size, data: image.data })).id);
        }
      } catch (err) {
        const why = err instanceof Error ? err.message : String(err);
        out = { ...out, text: `${out.text}\n[${out.images.length - pictures.length} of the pictures could not be kept with this conversation: ${why} Tell the person to start a new conversation to look at the dashboard again.]` };
      }
    }
    // A query result becomes evidence the answer can cite.
    const data = profile.evidence && !out.isError ? (out.evidence ?? (EVIDENCE_TOOLS.has(use.name) ? evidenceFrom(out.text) : null)) : null;
    if (data) {
      evidence = await conversations.addEvidence(conv.id, turn, use.name, use.input, data);
      out = { text: `Evidence ${evidence}: cite it as ${evidence}.\n${out.text}`, isError: false };
    }
    emit({ type: 'tool_done', id: use.id, ok: !out.isError, ...(evidence ? { evidence } : {}), ...(pictures.length ? { images: pictures } : {}) });
    if (out.action) emit({ type: 'action', id: use.id, action: out.action });
    // Shown in the model's order, whichever check ended first.
    if (out.visual && !out.isError) emit({ type: 'visual', visual: out.visual });
    if (!out.isError && DASHBOARD_TOOLS.has(use.name)) {
      const saved = await noteChange(out.text);
      if (saved) {
        const before = stepSaves.get(saved.name);
        stepSaves.set(saved.name, { from: before && before.to === saved.version - 1 ? before.from : saved.version - 1, to: saved.version });
      }
    }
    const text = clip(use.name, out.text);
    // Stored with references to the pictures; the model gets the pictures themselves (Conversations.withFiles).
    const content = pictures.length ? ([{ type: 'text', text }, ...pictures.map((id): FileRef => ({ type: 'platform_file', id }))] as unknown as BetaToolResultBlockParam['content']) : text;
    return { type: 'tool_result' as const, tool_use_id: use.id, content, ...(out.isError ? { is_error: true } : {}) };
  }

  /** SQL over results the conversation already has, in a sandbox; the result becomes evidence (stored by the caller). */
  async function compute(raw: unknown): Promise<ToolOutput> {
    const parsed = ComputeSchema.safeParse(raw);
    if (!parsed.success) return { text: `The call does not have the expected shape: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`, isError: true };
    const { sql, inputs, allow_partial: partial } = parsed.data;
    const tables = [];
    let cut = false;
    for (const id of [...new Set(inputs)]) {
      let e: Awaited<ReturnType<typeof conversations.evidence>>;
      try {
        e = await conversations.evidence(conv.id, id);
      } catch {
        return { text: `There is no evidence ${id} in this conversation.`, isError: true };
      }
      if (e.truncated && !partial) {
        return {
          text: `${id} was cut (only its first rows are kept), so totals over it would be wrong. Aggregate in the database with run_query instead, or call compute again with allow_partial: true and say the result is partial.`,
          isError: true,
        };
      }
      cut ||= e.truncated;
      tables.push({ name: id.toLowerCase(), columns: e.columns, rows: e.rows });
    }
    try {
      const result = await computeOver(tables, sql, { timeoutMs: COMPUTE_MS, maxRows: COMPUTE_ROWS, signal });
      const data = { columns: result.columns, rows: result.rows.slice(0, EVIDENCE_ROWS), truncated: result.truncated || cut || result.rows.length > EVIDENCE_ROWS };
      return { text: JSON.stringify({ columns: result.columns, rows: result.rows, truncated: data.truncated, ...(cut ? { partial: true } : {}) }), isError: false, evidence: data };
    } catch (err) {
      return { text: err instanceof Error ? err.message : String(err), isError: true };
    }
  }

  /** A schedule the assistant proposes: kept as an action the person confirms or rejects on a card. */
  async function propose(use: BetaToolUseBlock): Promise<ToolOutput> {
    if (input.unattended || conv.shared_at !== null) return { text: `${use.name} is not available in this conversation.`, isError: true };
    if (who.role === 'viewer' && SCHEDULE_ACTIONS.has(use.name)) return { text: 'Viewers do not set up schedules: tell the person to ask an editor or a lead of the team.', isError: true };
    if (proposals >= MAX_PROPOSALS_PER_TURN) return { text: `At most ${MAX_PROPOSALS_PER_TURN} proposals per answer.`, isError: true };
    const parsed = parseProposal(use.name, use.input);
    if ('error' in parsed) return { text: parsed.error, isError: true };
    proposals += 1;
    const action = await proposeAction(services.db, { conversationId: conv.id, turn, toolUseId: use.id, teamId: who.teamId, tool: use.name, args: parsed.args });
    return {
      text:
        use.name === REMEMBER
          ? 'Proposed: the person sees the note on a card and confirms or rejects it; you learn which with their next message. Do not say it is remembered.'
          : 'Proposed: the person sees it on a card and confirms or rejects it; you learn which with their next message. Do not say it is set up.',
      isError: false,
      action,
    };
  }

  /** Checks a visual against the conversation's evidence and shows it under the answer. */
  async function showVisual(raw: unknown): Promise<ToolOutput> {
    const parsed = VisualSchema.safeParse(raw);
    if (!parsed.success) return { text: `The visual does not have the expected shape: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`, isError: true };
    if (shownVisuals >= MAX_VISUALS_PER_TURN) return { text: `At most ${MAX_VISUALS_PER_TURN} visuals per answer: say the rest in words.`, isError: true };
    // Its place is taken before the check: visuals asked for together run side by side.
    shownVisuals += 1;
    const index = await conversations.evidenceIndex(conv.id);
    const problems = visualProblems(parsed.data, index.columns, 'The visual', index.cut);
    if (problems.length) {
      shownVisuals -= 1;
      return { text: problems.join('\n'), isError: true };
    }
    return { text: 'Shown to the person in the chat.', isError: false, visual: parsed.data };
  }

  /** Checks the analysis answer against the evidence and shows it. */
  async function submit(raw: unknown): Promise<{ text: string; isError: boolean }> {
    if (!analysis) return { text: 'submit_analysis is only for analyses.', isError: true };
    const parsed = AnalysisAnswerSchema.safeParse(raw);
    if (!parsed.success) return { text: `The answer does not have the expected shape: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`, isError: true };
    const index = await conversations.evidenceIndex(conv.id);
    const problems = answerProblems(parsed.data, index.columns, index.cut);
    if (input.requireAlert && !parsed.data.alert) {
      problems.push('This question runs on a schedule and says when the person wants an email: add alert, with holds (whether the data shows it now) and why.');
    }
    if (problems.length) return { text: `Fix these and call submit_analysis again:\n- ${problems.join('\n- ')}`, isError: true };
    answered = true;
    emit({ type: 'analysis', answer: parsed.data });
    return { text: 'The answer is shown to the person.', isError: false };
  }

  /** The wizard's plan or proposals: checked, then shown to the person; that ends the step. */
  async function deliver(name: string, raw: unknown): Promise<{ text: string; isError: boolean }> {
    if (name !== submitTool || !planning) {
      return {
        text: phase === 'build' ? 'The plan was approved: build the dashboard now.' : `This is the ${phase} step: call ${submitTool}.`,
        isError: true,
      };
    }
    const shape = (name === SUBMIT_PLAN ? PlanSchema : ProposalsSchema).safeParse(raw);
    if (!shape.success) return { text: `It does not have the expected shape: ${shape.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`, isError: true };
    if (name === SUBMIT_PROPOSALS) {
      answered = true;
      emit({ type: 'proposals', proposals: (shape.data as { proposals: Proposals }).proposals });
      return { text: 'The proposals are shown to the person, who picks one.', isError: false };
    }
    const plan = shape.data as Parameters<typeof planView>[2];
    const problems = await planProblems(services.db, who.teamId, plan, who.role !== 'viewer');
    if (problems.length) return { text: `Fix these and call submit_plan again:\n- ${problems.join('\n- ')}`, isError: true };
    answered = true;
    await conversations.update(conv.id, { retitle: plan.title });
    emit({ type: 'plan', plan: await planView(services.db, who.teamId, plan) });
    return { text: 'The plan is shown to the person, who will correct it or approve it.', isError: false };
  }

  /** A dashboard draft was saved: remember it for undo and tell the web app what changed. Returns which draft it was. */
  async function noteChange(resultText: string): Promise<{ name: string; version: number } | null> {
    let saved: { name?: unknown; version?: unknown; status?: unknown };
    try {
      saved = JSON.parse(resultText) as typeof saved;
    } catch {
      return null;
    }
    if (typeof saved.name !== 'string' || typeof saved.version !== 'number' || saved.status === 'unchanged') return null;
    const done = { name: saved.name, version: saved.version };
    try {
      const after = await boards.version(saved.name, saved.version);
      const from = saved.version - 1;
      if (!firstVersion.has(saved.name)) firstVersion.set(saved.name, from);
      const start = firstVersion.get(saved.name)!;
      const before = start >= 1 ? (await boards.version(saved.name, start)).doc : null;
      const stepBefore = from >= 1 ? (await boards.version(saved.name, from)).doc : null;
      await conversations.recordChange({
        conversationId: conv.id,
        turn,
        dashboardId: after.id,
        from,
        to: saved.version,
        blocks: diffDashboards(stepBefore, after.doc),
      });
      await conversations.update(conv.id, { dashboardId: after.id });
      emit({ type: 'change', dashboard: saved.name, title: after.title, from: start, to: saved.version, blocks: diffDashboards(before, after.doc) });
    } catch (err) {
      log.error('ai', 'could not record a change', err);
    }
    return done;
  }
}
