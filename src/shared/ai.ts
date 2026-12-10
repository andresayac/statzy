/**
 * The tasks the assistant does, each done by the model an organization chose
 * for it: building dashboards, planning one in the creation wizard, analysis
 * conversations, questions asked on a schedule, and reading a picture.
 */
export const AI_ROLES = ['build', 'plan', 'analysis', 'scheduled', 'vision'] as const;
export type AiRole = (typeof AI_ROLES)[number];

export function isAiRole(value: unknown): value is AiRole {
  return typeof value === 'string' && (AI_ROLES as readonly string[]).includes(value);
}

/**
 * Kinds of server behind an OpenAI-compatible API, as data: where the output
 * limit goes, how a system message in the middle of a conversation is sent,
 * and which header carries the key. "standard" is what most servers take
 * (Ollama, vLLM, LM Studio, OpenRouter, Mistral, DeepSeek); "single-system"
 * is for servers that take a system message only first in a conversation.
 */
export const SERVER_KINDS = {
  standard: { maxTokensField: 'max_tokens', midSystem: 'system', keyHeader: null },
  openai: { maxTokensField: 'max_completion_tokens', midSystem: 'system', keyHeader: null },
  azure: { maxTokensField: 'max_completion_tokens', midSystem: 'system', keyHeader: 'api-key' },
  'single-system': { maxTokensField: 'max_tokens', midSystem: 'user', keyHeader: null },
} as const satisfies Record<string, { maxTokensField: 'max_tokens' | 'max_completion_tokens'; midSystem: 'system' | 'user'; keyHeader: string | null }>;
export type ServerKind = keyof typeof SERVER_KINDS;

export function isServerKind(value: unknown): value is ServerKind {
  return typeof value === 'string' && Object.hasOwn(SERVER_KINDS, value);
}

/** One check of a model's probe: what it asked, whether the answer was right, and what went wrong. */
export interface ProbeCheck {
  check: 'text' | 'tool' | 'tool_result' | 'picture' | 'mid_system' | 'output';
  ok: boolean;
  /** The error, or what the model answered when it was not right. */
  detail?: string;
  ms: number;
}
