import type { Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import type { Db } from '../db.js';
import { AGENT_PATH, POLL_HOLD_MS, type AgentAnswer } from '../agents/protocol.js';
import type { AgentRelay } from '../agents/relay.js';
import { agentByToken, touchAgent } from '../agents/service.js';

/**
 * An answer travels compressed up to this size, and opens up to the next: a
 * query's rows are 20 MB at most (RESULT_BYTES), so this leaves room around
 * them while one agent's token cannot fill the server's memory.
 */
const ANSWER_LIMIT = 32 * 1024 * 1024;
const ANSWER_OPEN_LIMIT = 64 * 1024 * 1024;
const gunzipAsync = promisify(gunzip);

/**
 * Where database agents reach the platform: they ask for work (held open a
 * while when there is none) and send their answers. Each request carries the
 * agent's token; an agent sees only its own jobs.
 */
export function agentRoutes(app: Hono, db: Db, relay: AgentRelay) {
  const refused = (c: Context) => c.json({ error: 'Unknown or replaced agent token.' }, 401, { 'WWW-Authenticate': 'Bearer realm="agent"' });
  const tokenOf = (c: Context) => /^Bearer\s+(\S+)\s*$/i.exec(c.req.header('authorization') ?? '')?.[1];
  const agentOf = (c: Context) => agentByToken(db, tokenOf(c));
  const noStore = { 'cache-control': 'no-store' };

  app.use(`${AGENT_PATH}/*`, bodyLimit({ maxSize: ANSWER_LIMIT, onError: (c) => c.json({ error: 'The answer is too large.' }, 413) }));

  app.post(`${AGENT_PATH}/poll`, async (c) => {
    const agent = await agentOf(c);
    if (!agent) return refused(c);
    const sent = (await c.req.json().catch(() => ({}))) as unknown;
    const body = sent && typeof sent === 'object' && !Array.isArray(sent) ? (sent as Record<string, unknown>) : {};
    await touchAgent(db, agent.id, body);
    const token = tokenOf(c);
    // The jobs it can start now; an agent of an earlier version does not say, and gets a batch.
    const free = typeof body['free'] === 'number' && Number.isInteger(body['free']) && body['free'] >= 0 ? body['free'] : undefined;
    const taken = await relay.take(agent.id, {
      waitMs: POLL_HOLD_MS,
      max: free,
      signal: c.req.raw.signal,
      // A token replaced while the request waits hands out nothing: the jobs carry credentials.
      valid: async () => (await agentByToken(db, token))?.id === agent.id,
    });
    // The jobs carry credentials: nothing on the way keeps them.
    return c.json(taken, 200, noStore);
  });

  app.post(`${AGENT_PATH}/jobs/:id`, async (c) => {
    const agent = await agentOf(c);
    if (!agent) return refused(c);
    let answer: AgentAnswer;
    try {
      const raw = Buffer.from(await c.req.arrayBuffer());
      // Opened off the main thread: a large answer does not hold up other requests while it unpacks.
      const text = (c.req.header('content-encoding') ?? '').toLowerCase() === 'gzip' ? await gunzipAsync(raw, { maxOutputLength: ANSWER_OPEN_LIMIT }) : raw;
      answer = JSON.parse(text.toString('utf8')) as AgentAnswer;
      if (!answer || typeof answer !== 'object' || typeof answer.ok !== 'boolean' || (!answer.ok && typeof answer.error?.message !== 'string')) throw new Error('shape');
    } catch {
      return c.json({ error: 'The answer is not one the platform reads.' }, 400);
    }
    const waited = await relay.answer(agent.id, c.req.param('id') ?? '', answer);
    return waited ? c.body(null, 204) : c.json({ error: 'Nobody waits for this answer any more.' }, 404);
  });

  app.all(`${AGENT_PATH}/*`, (c) => c.json({ error: 'Not found.' }, 404));
}
