import { crc32, deflateSync } from 'node:zlib';
import type { BetaMessage, BetaMessageParam, BetaMessageStreamParams, BetaToolUseBlock, BetaUsage } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import type { ProbeCheck } from '../shared/ai.js';
import { MAX_TOKENS as ASSISTANT_MAX_TOKENS, type ModelCall, type StreamHandlers } from './agent.js';

/**
 * A model's test: a few tiny calls through the same client the assistant
 * uses, each checking one thing the assistant needs (an answer, a tool call,
 * reading the tool's result, a picture, a system message in the middle of a
 * conversation). It costs a few cents; what it finds is kept with the model.
 */

const QUIET: StreamHandlers = { onBlock: () => undefined, onText: () => undefined, onThinking: () => undefined };
/** Current Claude models think before they answer, and thinking counts in this limit. */
const MAX_TOKENS = 2_000;
const CALL_MS = 60_000;

const ADD = {
  name: 'add',
  description: 'Adds two numbers and returns their sum.',
  input_schema: { type: 'object' as const, properties: { a: { type: 'number' }, b: { type: 'number' } }, required: ['a', 'b'] },
};

/** A small PNG of one color, built here so the test needs no file. */
export function solidPng(rgb: [number, number, number], size = 16): string {
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'latin1');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
    return Buffer.concat([head, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bits per channel
  ihdr[9] = 2; // RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(size * 3).map((_, i) => rgb[i % 3]!)]);
  const pixels = Buffer.concat(Array.from({ length: size }, () => row));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]).toString('base64');
}

const textOf = (m: BetaMessage) =>
  m.content
    .filter((b) => b.type === 'text')
    .map((b) => (b as { text: string }).text)
    .join('')
    .trim();

const short = (s: string) => (s.length > 200 ? `${s.slice(0, 199)}…` : s);

export async function probeModel(call: ModelCall, model: string, signal?: AbortSignal): Promise<{ checks: ProbeCheck[]; usage: BetaUsage[] }> {
  const checks: ProbeCheck[] = [];
  const usage: BetaUsage[] = [];
  const ask = async (messages: unknown[], tools?: (typeof ADD)[], maxTokens = MAX_TOKENS): Promise<BetaMessage> => {
    const params = { model, max_tokens: maxTokens, messages: messages as BetaMessageParam[], ...(tools ? { tools } : {}) } as BetaMessageStreamParams;
    const timeout = AbortSignal.timeout(CALL_MS);
    const message = await call(params, QUIET, signal ? AbortSignal.any([signal, timeout]) : timeout);
    usage.push(message.usage);
    return message;
  };
  const run = async (check: ProbeCheck['check'], body: () => Promise<{ ok: boolean; detail?: string }>) => {
    const started = Date.now();
    try {
      const r = await body();
      checks.push({ check, ok: r.ok, ...(r.ok || !r.detail ? {} : { detail: short(r.detail) }), ms: Date.now() - started });
    } catch (err) {
      checks.push({ check, ok: false, detail: short(err instanceof Error ? err.message : String(err)), ms: Date.now() - started });
    }
  };

  await run('text', async () => {
    const m = await ask([{ role: 'user', content: 'Reply with the single word OK.' }]);
    const text = textOf(m);
    return { ok: /\bok\b/i.test(text), detail: text || '(no text)' };
  });

  const question = { role: 'user', content: 'What is 2 + 3? Use the add tool to work it out.' };
  let first: BetaMessage | null = null;
  let use: BetaToolUseBlock | undefined;
  await run('tool', async () => {
    first = await ask([question], [ADD]);
    use = first.content.find((b): b is BetaToolUseBlock => b.type === 'tool_use' && b.name === 'add');
    return { ok: Boolean(use), detail: textOf(first) || '(no tool call)' };
  });

  await run('tool_result', async () => {
    if (!first || !use) return { ok: false, detail: 'Needs the tool call above.' };
    const m = await ask([question, { role: 'assistant', content: (first as BetaMessage).content }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: use.id, content: '5' }] }], [ADD]);
    const text = textOf(m);
    return { ok: /\b5\b|five/i.test(text), detail: text || '(no text)' };
  });

  await run('picture', async () => {
    const m = await ask([
      {
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: solidPng([220, 20, 20]) } },
          { type: 'text', text: 'What color is this picture? Answer with one English word.' },
        ],
      },
    ]);
    const text = textOf(m);
    return { ok: /red/i.test(text), detail: text || '(no text)' };
  });

  await run('mid_system', async () => {
    const m = await ask([
      { role: 'user', content: 'Name a color.' },
      { role: 'system', content: 'Answer with the single word BLUE.' },
    ]);
    const text = textOf(m);
    return { ok: text.length > 0, detail: '(no text)' };
  });

  // The assistant asks for room to think and answer (its own limit, or the model's most when the admin set one):
  // a server whose model or memory is smaller refuses that, though it answers the small calls above.
  await run('output', async () => {
    try {
      const m = await ask([{ role: 'user', content: 'Reply with the single word OK.' }], undefined, ASSISTANT_MAX_TOKENS);
      return { ok: textOf(m).length > 0, detail: '(no text)' };
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      return { ok: false, detail: `${why} — The assistant asks for up to ${ASSISTANT_MAX_TOKENS} output tokens: set the model's most output tokens to what its server gives.` };
    }
  });

  return { checks, usage };
}
