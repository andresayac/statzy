import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { UserError } from '../src/errors.js';
import { buildWorld, type World } from './helpers.js';
import { ORIGIN } from './support/http.js';

/** What the web API answers when a route fails: always JSON the web app can read and translate. */

let world: World;
let app: Hono;

beforeAll(async () => {
  world = await buildWorld();
  app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US' }).app as unknown as Hono;
  // Routes that fail without catching it themselves, as any handler may.
  app.get('/api/__test/boom', () => {
    throw new Error('the database went away');
  });
  app.get('/api/__test/refused', () => {
    throw new UserError('That is not yours.', 'forbidden', 'test.refused', { p1: 'x' });
  });
});

afterAll(async () => {
  await world?.db.close();
});

const get = (path: string) => app.request(`${ORIGIN}${path}`, { headers: { host: 'localhost' } });

describe('a route of the web API that throws', () => {
  it('answers an unexpected error as JSON, with a code and a reference found in the log', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await get('/api/__test/boom?key=secret-share-key');
    expect(res.status).toBe(500);
    const json = (await res.json()) as { error: string; code: string; params: { p1: string } };
    expect(json.code).toBe('server.unexpected');
    // The reference is the request's id, which the answer also gives in X-Request-Id.
    expect(json.params.p1).toMatch(/^[0-9a-f]{16}$/);
    expect(res.headers.get('x-request-id')).toBe(json.params.p1);
    expect(json.error).toContain(json.params.p1);
    // What went wrong stays in the log, with the reference; the query string (a share key may be in it) does not.
    const line = logged.mock.calls.flat().map(String).join(' ');
    expect(line).toContain(json.params.p1);
    expect(line).toContain('the database went away');
    expect(line).not.toContain('secret-share-key');
    logged.mockRestore();
  });

  it('keeps the message and code of a person’s mistake', async () => {
    const res = await get('/api/__test/refused');
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'That is not yours.', code: 'test.refused', params: { p1: 'x' } });
  });

  it('refuses a caller without a session the same way everywhere', async () => {
    for (const path of ['/api/areas', '/api/chat', '/api/files', '/api/admin/orgs/demo/ai', '/api/me/sessions']) {
      const res = await get(path);
      expect(res.status, path).toBe(401);
      expect(await res.json(), path).toEqual({ error: 'Not signed in.', code: 'auth.required', params: {} });
    }
  });
});
