import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { authenticate } from '../src/auth.js';
import { Workspace } from '../src/workspace.js';
import { buildWorld, DATASET, PASSWORD, type World } from './helpers.js';

/* GET /api/data: where the team's data comes from, for everyone in the team; managing it stays with leads. */

const ORIGIN = 'http://localhost';
let world: World;
let app: Hono;

const req = async (path: string, cookie: string, method = 'GET', body?: unknown) => {
  const res = await app.request(`${ORIGIN}${path}`, {
    method,
    headers: { host: 'localhost', cookie, ...(method !== 'GET' ? { origin: ORIGIN, 'content-type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, json: (await res.json().catch(() => null)) as Record<string, unknown> | null, cookie: res.headers.get('set-cookie')?.split(';')[0] ?? cookie };
};

async function signIn(email: string) {
  const cookie = (await req('/api/auth/login', '', 'POST', { email, password: PASSWORD })).cookie;
  await req('/api/me/team', cookie, 'POST', { team: 'demo/spain' });
  return cookie;
}

beforeAll(async () => {
  world = await buildWorld();
  const ana = (await authenticate(world.db, world.tokens.anaSpain))!;
  await new Workspace(world.services, ana).saveDataset(DATASET);
  app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US' }).app as unknown as Hono;
});

afterAll(async () => {
  await world?.db.close();
});

describe('GET /api/data', () => {
  it('lists the connections and datasets to anyone in the team, and says whether they may manage them', async () => {
    const lead = await req('/api/data', await signIn('ana@demo.com'));
    expect(lead.status).toBe(200);
    expect(lead.json!['can_manage']).toBe(true);
    expect((lead.json!['datasets'] as { name: string }[]).map((d) => d.name)).toContain(DATASET.name);
    expect((lead.json!['connections'] as { name: string }[]).length).toBeGreaterThan(0);
    const member = await req('/api/data', await signIn('luis@demo.com'));
    expect(member.status).toBe(200);
    expect(member.json!['can_manage']).toBe(false);
    expect((member.json!['datasets'] as { name: string }[]).map((d) => d.name)).toContain(DATASET.name);
  });

  it('answers nobody signed out', async () => {
    expect((await req('/api/data', '')).status).toBe(401);
  });
});
