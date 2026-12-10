import Anthropic from '@anthropic-ai/sdk';
import type { BetaUsage } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import type { ModelCall } from '../agent.js';
import { DEFAULT_MODEL, offeredModel } from '../settings.js';

/**
 * Claude through Anthropic's API: the official SDK, streamed, with the
 * organization's key. The loop's requests and stored messages are this API's
 * shape; another provider's adapter translates to and from it.
 */

/** Output tokens that many streamed characters stand for, roughly: about three characters a token. */
export const streamedTokens = (chars: number) => Math.ceil(chars / 3);

/**
 * The usage of a call that did not finish: what the API reported (its input
 * and cache counts are final from the start), with the output counted as the
 * larger of the reported count and an estimate from the characters streamed.
 * Hidden reasoning streams no text, so the estimate is a lower bound.
 */
export function unfinishedUsage(reported: BetaUsage, streamedChars: number): BetaUsage {
  return { ...reported, output_tokens: Math.max(reported.output_tokens ?? 0, streamedTokens(streamedChars)) };
}

/** The real model: Claude through the official SDK, with the organization's key. */
export function anthropicModel(apiKey: string): ModelCall {
  return streamingModel(new Anthropic({ apiKey, maxRetries: 2 }));
}

/** Streams each model call through this client: the web app gets every block as it starts, and the loop the usage as it grows. */
export function streamingModel(client: Anthropic): ModelCall {
  return async (params, on, signal) => {
    const stream = client.beta.messages.stream(params, { signal });
    let usage: BetaUsage | null = null;
    /** Characters of text, progress notes and tool input received, for a call that does not finish. */
    let streamed = 0;
    stream.on('streamEvent', (event) => {
      switch (event.type) {
        case 'message_start':
          usage = { ...event.message.usage };
          on.onUsage?.(usage);
          return;
        case 'message_delta': {
          if (!usage) return;
          // Counts in message_delta are totals so far; missing ones keep their earlier value.
          const delta = Object.fromEntries(Object.entries(event.usage).filter(([, v]) => v !== null && v !== undefined));
          usage = { ...usage, ...delta } as BetaUsage;
          on.onUsage?.(usage);
          return;
        }
        case 'content_block_delta': {
          const d = event.delta;
          if (d.type === 'text_delta') streamed += d.text.length;
          else if (d.type === 'thinking_delta') streamed += d.thinking.length;
          else if (d.type === 'input_json_delta') streamed += d.partial_json.length;
          return;
        }
        case 'content_block_start': {
          const block = event.content_block;
          if (block.type === 'text') on.onBlock('text', {});
          else if (block.type === 'thinking') on.onBlock('progress', {});
          else if (block.type === 'tool_use' || block.type === 'server_tool_use') on.onBlock('tool', { id: block.id, name: block.name });
          else if (block.type === 'tool_search_tool_result') {
            on.onBlock('tool_done', { id: block.tool_use_id, ok: block.content.type !== 'tool_search_tool_result_error' });
          }
          return;
        }
      }
    });
    stream.on('text', (delta) => on.onText(delta));
    stream.on('thinking', (delta) => on.onThinking(delta));
    try {
      return await stream.finalMessage();
    } catch (err) {
      // Stopped or broken off: the output so far is estimated from what streamed, since its final count never came.
      if (usage) on.onUsage?.(unfinishedUsage(usage, streamed));
      throw err;
    }
  };
}

/**
 * Checks a key without spending: reading a model's description needs a valid
 * key. Any model the platform offers will do, so a model it no longer offers
 * is not what decides whether the key works.
 */
export async function checkApiKey(apiKey: string, model: string): Promise<{ ok: true } | { ok: false; reason: 'rejected' | 'unreachable' | 'other'; message: string }> {
  try {
    await new Anthropic({ apiKey, maxRetries: 1, timeout: 15_000 }).models.retrieve(offeredModel(model) ?? DEFAULT_MODEL);
    return { ok: true };
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
      return { ok: false, reason: 'rejected', message: 'The API rejected this key.' };
    }
    if (err instanceof Anthropic.APIConnectionError) return { ok: false, reason: 'unreachable', message: 'The API could not be reached from this server.' };
    return { ok: false, reason: 'other', message: err instanceof Error ? err.message : String(err) };
  }
}
