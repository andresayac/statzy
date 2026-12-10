import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { buildWorld, PASSWORD, type World } from './helpers.js';
import { TestClient } from './support/http.js';

/**
 * Changing one's own password while signed in: with the current one, under
 * the sign-in brake, and ending every other session.
 *
 * Team demo/spain: Luis (viewer) changes his.
 */

let world: World;
let app: Hono;

class Browser extends TestClient {
  constructor() {
    super(() => app);
  }
  login(email: string, password = PASSWORD) {
    return this.req('POST', '/api/auth/login', { email, password });
  }
}

const NEW_PASSWORD = 'a-new-password-for-luis';

beforeAll(async () => {
  world = await buildWorld();
  app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US' }).app as unknown as Hono;
});
afterAll(async () => {
  await world?.db.close();
});

describe('changing one’s password', () => {
  const luis = new Browser();
  const elsewhere = new Browser();

  it('needs a session', async () => {
    expect((await new Browser().req('POST', '/api/me/password', { current: PASSWORD, password: NEW_PASSWORD })).status).toBe(401);
  });

  it('says whether the person has a password they may change', async () => {
    expect((await luis.login('luis@demo.com')).json).toEqual({ ok: true });
    expect((await elsewhere.login('luis@demo.com')).json).toEqual({ ok: true });
    expect((await luis.req('GET', '/api/me/password')).json).toEqual({ has_password: true, allowed: true });
  });

  it('refuses a wrong current password and a short new one', async () => {
    const wrong = await luis.req('POST', '/api/me/password', { current: 'not-the-password', password: NEW_PASSWORD });
    expect(wrong.status).toBe(400);
    expect(wrong.json.code).toBe('password.wrong');
    const short = await luis.req('POST', '/api/me/password', { current: PASSWORD, password: 'short' });
    expect(short.status).toBe(400);
    expect(short.json.code).toBe('password.short');
    // Nothing changed: the old password still signs in.
    expect((await new Browser().login('luis@demo.com')).json).toEqual({ ok: true });
  });

  it('changes it, keeps this browser signed in and ends the other sessions', async () => {
    const before = luis.cookie;
    expect((await luis.req('POST', '/api/me/password', { current: PASSWORD, password: NEW_PASSWORD })).json).toEqual({ ok: true });
    expect(luis.cookie).not.toBe(before);
    expect((await luis.req('GET', '/api/me')).status).toBe(200);
    expect((await elsewhere.req('GET', '/api/me')).status).toBe(401);
    expect((await new Browser().login('luis@demo.com')).status).toBe(401);
    expect((await new Browser().login('luis@demo.com', NEW_PASSWORD)).json).toEqual({ ok: true });
  });

  it('counts wrong current passwords against the sign-in brake', async () => {
    let refused: { status: number; json: { code?: string } } | null = null;
    for (let i = 0; i < 12 && !refused; i++) {
      const r = await luis.req('POST', '/api/me/password', { current: `wrong-${i}`, password: 'another-new-password' });
      if (r.json.code === 'password.too_many') refused = r;
    }
    expect(refused?.status).toBe(403);
  });
});
