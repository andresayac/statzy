import type { AiProvider } from '../settings.js';

/**
 * The model providers the assistant can use, and what each one can do. The
 * loop asks these capabilities instead of which provider it talks to, so a new
 * provider is an adapter and a row of capabilities, not checks spread through
 * the code.
 */
export interface ModelCapabilities {
  /** The API trims long conversations itself (clearing old tool results, compaction). */
  contextEditing: boolean;
  /** Tools can be sent deferred, found through the API's own tool search. */
  toolSearch: boolean;
  /** A declined request is answered by another model inside the same call. */
  serverFallback: boolean;
  /** PDFs are read as they are; otherwise they reach the model as a note. */
  pdf: boolean;
  /** The model may be made to answer with one tool (tool_choice "tool"). Current Claude models refuse it. */
  forcedToolChoice: boolean;
  /** Prompt caching is asked for with cache_control marks. */
  explicitCache: boolean;
  /** Reasoning comes back signed and is sent again unchanged on the next calls. */
  replaysReasoning: boolean;
}

const CAPABILITIES: Record<AiProvider, ModelCapabilities> = {
  anthropic: {
    contextEditing: true,
    toolSearch: true,
    serverFallback: true,
    pdf: true,
    forcedToolChoice: false,
    explicitCache: true,
    replaysReasoning: true,
  },
  openai: {
    contextEditing: false,
    toolSearch: false,
    serverFallback: false,
    pdf: false,
    forcedToolChoice: true,
    explicitCache: false,
    replaysReasoning: false,
  },
};

/** What a provider's models can do; Claude's when none is named (the default provider). */
export function capabilitiesOf(provider: AiProvider | undefined): ModelCapabilities {
  return CAPABILITIES[provider ?? 'anthropic'];
}
