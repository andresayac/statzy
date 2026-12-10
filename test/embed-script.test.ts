import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { buildWorld, type World } from './helpers.js';

/** The embed script is served to any site: public, as JavaScript, loadable from another origin. */

let world: World;
let app: Hono;

beforeAll(async () => {
  world = await buildWorld();
  app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US' }).app as unknown as Hono;
});

afterAll(async () => {
  await world?.db.close();
});

describe('/embed.js', () => {
  it('is served to other sites as a script', async () => {
    const res = await app.request('http://localhost/embed.js', { headers: { host: 'localhost' } });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/javascript');
    expect(res.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
    expect(await res.text()).toContain('S.embed = function (target, o)');
  });
});
