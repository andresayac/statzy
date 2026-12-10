import type { BetaContentBlock, BetaMessage } from '@anthropic-ai/sdk/resources/beta/messages/messages';

/**
 * A scripted model's answer, as the API would send it: the one place tests
 * build one, so a change in what the loop reads changes here only.
 */
export function message(
  content: unknown[],
  stop: BetaMessage['stop_reason'],
  o: { model?: string; usage?: Partial<{ input_tokens: number; output_tokens: number; cache_read_input_tokens: number; cache_creation_input_tokens: number }> } = {},
): BetaMessage {
  return {
    id: `msg_${Math.random().toString(36).slice(2, 10)}`,
    type: 'message',
    role: 'assistant',
    model: o.model ?? 'claude-opus-5-5',
    content: content as BetaContentBlock[],
    stop_reason: stop,
    stop_sequence: null,
    stop_details: null,
    usage: { input_tokens: 1000, output_tokens: 50, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, ...o.usage },
  } as unknown as BetaMessage;
}
