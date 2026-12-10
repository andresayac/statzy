/** The assistant: conversations, their streamed answers, analyses and the creation wizard. */

import type { AiRole } from '../../../src/shared/ai';
import type { NoticeCode } from '../../../src/shared/chat';
import type { Look } from '../../../src/shared/template';
import { t } from '../i18n';
import { announceChange, call, enc, request } from './client';
import { type FilterValues, type FrameSelection } from './dashboards';
import { type UploadedFile } from './files';

/** An analysis answer: conclusion, findings with their evidence and confidence, and charts. */
export interface AnalysisAnswer {
  conclusion: string;
  findings: { text: string; confidence: 'confirmed' | 'likely' | 'inconclusive'; evidence: string[] }[];
  ruled_out: { explanation: string; why: string; evidence: string[] }[];
  unverified: string[];
  next_step: string;
  /** Up to three short questions to ask next; older answers have none. */
  follow_ups?: string[];
  visuals: {
    evidence: string;
    kind: 'table' | 'bar' | 'line';
    title: string;
    x: string;
    y: string[];
    columns?: string[];
    where?: string[];
    sort_by?: string;
    order?: 'desc' | 'asc';
    limit?: number;
  }[];
  /** A scheduled question's condition: whether it held, and why. Its email went only when it did. */
  alert?: { holds: boolean; why: string };
}

/** A query result an analysis cites (E1, E2…). */
export interface Evidence {
  id: string;
  tool: string;
  input: Record<string, unknown>;
  columns: { name: string; type: string }[];
  rows: unknown[][];
  truncated: boolean;
  /** Carried from an earlier investigation the analysis builds on: which, whose, its id there and when it was read. */
  origin?: { conversation: string; title: string; owner: string; evidence: string; at: string };
}

/** An earlier investigation an analysis builds on. */
export interface Crossed {
  id: string;
  title: string;
  owner: string;
}

/** A team's assistant spending this month, in US dollars. */
export interface AiUsage {
  enabled: boolean;
  used_usd: number;
  limit_usd: number;
  default_limit: boolean;
}

export interface BlockChanges {
  added: string[];
  changed: string[];
  removed: string[];
  settings: boolean;
}

export interface ChatChange {
  dashboard: string;
  title: string;
  from: number;
  to: number;
  blocks: BlockChanges;
}

export type ChatItem =
  /** at: when it was asked; about: what was selected; model: the model that answered. */
  | { kind: 'user'; turn: number; text: string; at?: string; about?: string; model?: string }
  /** What a turn said as it went, and its error: kept with the conversation. */
  | { kind: 'notice'; turn: number; code: string; message: string }
  | { kind: 'error'; turn: number; code?: string; message: string; params?: Record<string, string | number> }
  | { kind: 'text'; turn: number; text: string }
  | { kind: 'progress'; turn: number; text: string }
  /** images: pictures the tool took (the assistant looking at a dashboard), as files of the conversation. */
  | { kind: 'tool'; turn: number; id: string; name: string; ok: boolean | null; evidence?: string; images?: string[] }
  /** rating: what the people who read it thought of it. */
  | { kind: 'analysis'; turn: number; answer: AnalysisAnswer; rating?: RatingSummary }
  /** A table or chart the assistant showed in the chat, from one of the conversation's evidence. */
  | { kind: 'visual'; turn: number; visual: AnalysisAnswer['visuals'][number] }
  /** id: to show a picture; a file just sent has no media type yet. */
  | { kind: 'file'; turn: number; id?: string; name: string; media_type: string; file_kind: 'image' | 'pdf' | 'text' }
  | { kind: 'plan'; turn: number; plan: Plan }
  | { kind: 'proposals'; turn: number; proposals: Proposal[] }
  | ({ kind: 'change'; turn: number; undoable: boolean; undone: boolean } & ChatChange)
  /** An action in one of the team's applications the assistant proposed: it runs only when the person confirms it. */
  | { kind: 'action'; turn: number; id: string; action: AppAction };

/** A call of an application's action tool, as the assistant proposed it. */
export interface AppAction {
  id: string;
  app: string;
  tool: string;
  title: string | null;
  args: Record<string, unknown>;
  status: 'pending' | 'running' | 'done' | 'failed' | 'rejected' | 'expired';
  /** What the application answered, or why it did not run. */
  result: string | null;
  created_at: string;
  expires_at: string;
  decided_at: string | null;
}

/** build: next to a dashboard. analysis: questions about the data. create: started in the creation wizard. */
export type ConversationMode = 'build' | 'analysis' | 'create';

/** The assistant's plan for a new dashboard, in plain words, to correct before it builds. */
export interface Plan {
  title: string;
  summary: string;
  sources: { dataset: string; status: 'existing' | 'new'; reads: string; counts: string; sql: string; certified: boolean }[];
  measures: { name: string; definition: string }[];
  filters: { label: string; kind: 'date_range' | 'list'; default: string }[];
  blocks: { name: string; shows: string }[];
  not_found: string[];
  assumptions: string[];
  questions: string[];
}

/** A dashboard the team's data supports, offered when exploring. */
export interface Proposal {
  title: string;
  pitch: string;
  uses: string[];
}

/** The creation wizard's choices, sent with each of its messages. */
export interface WizardChoices {
  phase: 'propose' | 'plan' | 'build';
  start?: 'describe' | 'report' | 'template' | 'explore';
  connection?: string;
  template?: { dashboard: string } | { shared: string } | { starter: string };
  look?: Look;
}

export interface CreateOptions {
  connections: { name: string; kind: string; databases: string[] }[];
  datasets: number;
  certified: number;
  can_save_datasets: boolean;
  starters: string[];
  /** Templates other teams of the organization share with this one. */
  shared_templates: { id: string; title: string; team: string }[];
}

export interface Conversation {
  id: string;
  title: string;
  mode: ConversationMode;
  /** The model the person chose; null follows its task's. */
  model_id?: string | null;
  /** What it has cost so far and how many tokens its last request held: for its owner. */
  usage?: ConversationUsage;
  /** The conversation it was branched from, while its owner has it. */
  forked_from?: { id: string; title: string } | null;
  dashboard: string | null;
  running: boolean;
  items: ChatItem[];
  /** The person's own; false: an investigation another member shared with the team, read only. */
  mine?: boolean;
  owner?: string;
  shared?: boolean;
  /** A shared one a team lead offers as a reference question. */
  reference?: boolean;
  can_reference?: boolean;
  /** The earlier investigations it builds on. */
  crossed?: Crossed[];
  /** It read a sensitive tool of the team's applications: it is not shared with the team. */
  sensitive?: boolean;
}

/** What readers thought of an answer: how many found it useful or not, the person's own word, and the notes. */
export interface RatingSummary {
  up: number;
  down: number;
  mine: { rating: 1 | -1; note: string | null } | null;
  notes: { name: string; rating: 1 | -1; note: string }[];
}

/** An investigation shared in the team. */
export interface SharedInvestigation {
  id: string;
  title: string;
  owner: string;
  mine: boolean;
  shared_at: string;
  reference: boolean;
  /** The question it asked, whole, to ask it again. */
  question: string;
  up: number;
  down: number;
}

/** What the server streams while the assistant works. */
export type ChatEvent =
  | { type: 'turn'; turn: number; conversation: string }
  | { type: 'block'; kind: 'text' | 'progress' }
  | { type: 'text'; delta: string }
  | { type: 'progress'; delta: string }
  | { type: 'tool'; id: string; name: string }
  | { type: 'tool_done'; id: string; ok: boolean; evidence?: string; images?: string[] }
  | { type: 'analysis'; answer: AnalysisAnswer }
  | { type: 'visual'; visual: AnalysisAnswer['visuals'][number] }
  | { type: 'plan'; plan: Plan }
  | { type: 'proposals'; proposals: Proposal[] }
  | ({ type: 'change' } & ChatChange)
  | { type: 'action'; id: string; action: AppAction }
  /** The team's month, and what this conversation has cost and how many tokens its last request held. */
  | { type: 'usage'; used_usd: number; limit_usd: number; conversation_usd?: number; context_tokens?: number }
  /** code: a NoticeCode, or one a newer server sends, shown as it wrote it. */
  | { type: 'notice'; code: NoticeCode | (string & {}); message: string }
  | { type: 'error'; code: string; message: string; params?: Record<string, string | number> }
  /** stored: the turn kept something in the conversation. */
  | { type: 'done'; turn: number; stored?: boolean };

/** A conversation in its owner's list. */
export interface ConversationListItem {
  id: string;
  title: string;
  dashboard: string | null;
  mode: ConversationMode;
  updated_at: string;
  pinned: boolean;
  shared: boolean;
  /** The assistant is answering in it now. */
  running: boolean;
  /** Branched from another conversation. */
  forked?: boolean;
}

export interface ConversationUsage {
  usd: number;
  context_tokens: number;
}

export interface ModelChoice {
  id: string;
  label: string;
  /** The provider's name, as the organization gave it. */
  provider: string;
}

export interface ModelChoices {
  /** The models people may choose; the picker shows only when there is a choice. */
  models: ModelChoice[];
  /** The model each task uses when nobody chooses. */
  defaults: Partial<Record<AiRole, ModelChoice>>;
}

/** Where the person is, so the assistant knows what "this chart" means. */
export interface ChatContext {
  dashboard?: string;
  version?: 'draft' | 'published' | number;
  tab?: string;
  filters?: FilterValues;
  language?: string;
  /** What is selected: which element and what it showed. The server reads the element from the page. */
  selection?: Pick<FrameSelection, 'node' | 'text' | 'rows' | 'point'>;
  /** The creation wizard's step and choices. */
  wizard?: WizardChoices;
}

/** The stream of an answer ended before the server said it was done: what arrived is only part of it. */
export class StreamInterrupted extends Error {}

/**
 * Reads a server-sent event stream from a POST response, one event at a time,
 * until the server says the turn is done (or failed). A stream that ends before
 * that was cut off, and says so. Whatever happens, the response is closed when
 * this returns, so the server stops a turn nobody reads any more.
 */
async function readEvents(res: Response, onEvent: (e: ChatEvent) => void) {
  if (!res.body) throw new StreamInterrupted(t('chat.interrupted'));
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  let finished = false;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value.replace(/\r\n?/g, '\n');
      let end: number;
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const chunk = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        // Lines starting with ":" are comments the server sends to keep the connection open.
        const data = chunk
          .split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart())
          .join('\n');
        if (!data) continue;
        const event = JSON.parse(data) as ChatEvent;
        if (event.type === 'done' || event.type === 'error') finished = true;
        // The assistant made or edited a dashboard: the lists showing it read again.
        if (event.type === 'change') announceChange('PUT', `/api/dashboards/${enc(event.dashboard)}`);
        onEvent(event);
      }
    }
  } finally {
    reader.cancel().catch(() => undefined);
  }
  if (!finished) throw new StreamInterrupted(t('chat.interrupted'));
}

export const chat = {
  status: () => request<AiUsage>('GET', '/api/ai/status'),
  /** The person's conversations: pinned first, then the latest, a page at a time (next: where the following page starts). */
  list: (opts: { dashboard?: string | undefined; q?: string; mode?: ConversationMode; before?: string; limit?: number } = {}, signal?: AbortSignal) => {
    const qs = Object.entries(opts)
      .filter(([, v]) => v !== undefined && v !== '')
      .map(([k, v]) => `${k}=${enc(String(v))}`)
      .join('&');
    return request<{ conversations: ConversationListItem[]; next: string | null }>('GET', `/api/chat${qs ? `?${qs}` : ''}`, undefined, signal ? { signal } : undefined);
  },
  rename: (id: string, title: string) => request<{ ok: true; title: string }>('PATCH', `/api/chat/${enc(id)}`, { title }),
  /** A copy of an analysis up to a turn (not included), to ask again or ask otherwise. */
  fork: (id: string, beforeTurn: number) => request<{ id: string }>('POST', `/api/chat/${enc(id)}/fork`, { before_turn: beforeTurn }),
  setPinned: (id: string, pinned: boolean) => request<{ ok: true; pinned: boolean }>('PATCH', `/api/chat/${enc(id)}`, { pinned }),
  create: (dashboard?: string, mode: ConversationMode = 'build', modelId?: string | null) =>
    request<{ id: string }>('POST', '/api/chat', { ...(dashboard ? { dashboard } : {}), mode, ...(modelId ? { model_id: modelId } : {}) }),
  /** The models the team may choose for a conversation, and the one each task uses otherwise. */
  models: () => request<ModelChoices>('GET', '/api/ai/models'),
  /** Chooses the model of a conversation for its next turns; null goes back to its task's. */
  setModel: (id: string, modelId: string | null) => request<{ ok: true; model_id: string | null }>('PATCH', `/api/chat/${enc(id)}`, { model_id: modelId }),
  evidence: (id: string, evidence: string) => request<Evidence>('GET', `/api/chat/${enc(id)}/evidence/${enc(evidence)}`),
  /** Where a picture of a conversation is served: one the assistant took looking at a dashboard. */
  pictureUrl: (id: string, file: string) => `/api/chat/${enc(id)}/files/${enc(file)}`,
  /** Pins a table or chart of an answer to a dashboard: a new dataset and a block in its draft. */
  pin: (id: string, input: { dashboard: string; tab?: string; visual: AnalysisAnswer['visuals'][number] }) =>
    request<{ dashboard: string; version: number; from: number; block: string; dataset: string }>('POST', `/api/chat/${enc(id)}/pin`, input),
  get: (id: string) => request<Conversation>('GET', `/api/chat/${enc(id)}`),
  /** The investigations shared in the team, reference questions first. */
  shared: () => request<{ investigations: SharedInvestigation[] }>('GET', '/api/chat/shared'),
  share: (id: string, shared: boolean) => request<{ shared: boolean }>('POST', `/api/chat/${enc(id)}/share`, { shared }),
  /** Builds an analysis on earlier investigations: their evidence comes into it. */
  cross: (id: string, investigations: string[]) => request<{ crossed: Crossed[] }>('POST', `/api/chat/${enc(id)}/cross`, { investigations }),
  reference: (id: string, reference: boolean) => request<{ reference: boolean }>('POST', `/api/chat/${enc(id)}/reference`, { reference }),
  rate: (id: string, turn: number, rating: 1 | -1 | null, note?: string) =>
    request<RatingSummary>('POST', `/api/chat/${enc(id)}/rating`, { turn, rating, ...(note ? { note } : {}) }),
  createOptions: () => request<CreateOptions>('GET', '/api/create/options'),
  /** Uploads a file for the assistant to read with the next message. */
  upload: (id: string, file: File) =>
    request<UploadedFile>('POST', `/api/chat/${enc(id)}/files?name=${enc(file.name)}`, file, { headers: { 'content-type': file.type || 'application/octet-stream' } }),
  remove: (id: string) => request<{ ok: true }>('DELETE', `/api/chat/${enc(id)}`),
  /** Takes back a file uploaded to a conversation and not sent with a message. */
  removeFile: (id: string, file: string) => request<{ ok: true }>('DELETE', `/api/chat/${enc(id)}/files/${enc(file)}`),
  undo: (id: string, turn: number, dashboard: string) => request<{ dashboard: string; version: number }>('POST', `/api/chat/${enc(id)}/undo`, { turn, dashboard }),
  /** Confirms (runs) or rejects an action the assistant proposed. */
  decideAction: (id: string, action: string, decision: 'confirm' | 'reject') =>
    request<{ action: AppAction }>('POST', `/api/chat/${enc(id)}/actions/${enc(action)}`, { decision }),
  /** Sends a message; the answer arrives as events until the turn is done. */
  /** Follows the answer running in a conversation, from the event after `after`; 404 (chat.no_run) when another server process runs it. */
  async attach(id: string, after: number, onEvent: (e: ChatEvent) => void, signal: AbortSignal) {
    const res = await call('GET', `/api/chat/${enc(id)}/stream?after=${after}`, { signal });
    await readEvents(res, onEvent);
  },
  /** Stops the answer running in a conversation, wherever it runs. */
  stop: (id: string) => request<{ ok: true; stopped: boolean }>('POST', `/api/chat/${enc(id)}/stop`),
  async send(id: string, text: string, context: ChatContext, onEvent: (e: ChatEvent) => void, signal: AbortSignal, files: string[] = [], about?: string) {
    const res = await call('POST', `/api/chat/${enc(id)}/messages`, { body: { text, context, ...(files.length ? { files } : {}), ...(about ? { about } : {}) }, signal });
    await readEvents(res, onEvent);
  },
};
