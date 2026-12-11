import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes, scryptSync } from 'node:crypto';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { deviceOf, verifyPassword } from '../src/sessions.js';
import { buildWorld, PASSWORD, type World } from './helpers.js';

/**
 * A person's open sessions: where each was opened (browser, address), when it
 * was last used, ending one or every other, and a session unused for a week
 * ending by itself.
 *
 * Team demo/spain: Ana (lead).
 */

const ORIGIN = 'http://localhost';
const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';
let world: World;
let app: Hono;

class Browser {
  cookie = '';
  constructor(readonly userAgent: string) {}
  async req(method: string, path: string, body?: unknown) {
    const res = await app.request(`${ORIGIN}${path}`, {
      method,
      headers: {
        host: 'localhost',
        'user-agent': this.userAgent,
        ...(this.cookie ? { cookie: this.cookie } : {}),
        ...(method !== 'GET' ? { origin: ORIGIN } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0]!;
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : undefined };
  }
  login(email: string) {
    return this.req('POST', '/api/auth/login', { email, password: PASSWORD });
  }
}

beforeAll(async () => {
  world = await buildWorld();
  app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US' }).app as unknown as Hono;
});
afterAll(async () => {
  await world?.db.close();
});

describe('a person’s open sessions', () => {
  const office = new Browser(CHROME);
  const home = new Browser(FIREFOX);
  const phone = new Browser('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1');

  it('lists each browser signed in, this one marked, the last used first', async () => {
    await office.login('ana@demo.com');
    await home.login('ana@demo.com');
    await phone.login('ana@demo.com');
    expect((await office.req('GET', '/api/me/sessions')).status).toBe(200);
    const list = (await office.req('GET', '/api/me/sessions')).json.sessions as { id: string; current: boolean; device: string }[];
    expect(list.map((s) => s.device).sort()).toEqual(['Chrome · Windows', 'Firefox · Linux', 'Safari · iOS']);
    expect(list.filter((s) => s.current).map((s) => s.device)).toEqual(['Chrome · Windows']);
    expect(list[0]).toMatchObject({ address: null, created_at: expect.any(String), last_seen_at: expect.any(String) });
    expect((await new Browser(CHROME).req('GET', '/api/me/sessions')).status).toBe(401);
  });

  it('ends one, or every other; never the one asking, nor someone else’s', async () => {
    const list = (await office.req('GET', '/api/me/sessions')).json.sessions as { id: string; current: boolean; device: string }[];
    const firefox = list.find((s) => s.device.startsWith('Firefox'))!;
    const mine = list.find((s) => s.current)!;
    expect(await office.req('DELETE', `/api/me/sessions/${mine.id}`)).toMatchObject({ status: 400, json: { code: 'session.current' } });
    // Another person cannot end Ana's.
    const luis = new Browser(CHROME);
    await luis.login('luis@demo.com');
    expect((await luis.req('DELETE', `/api/me/sessions/${firefox.id}`)).json).toEqual({ ended: 0 });
    expect((await home.req('GET', '/api/me')).status).toBe(200);

    expect((await office.req('DELETE', `/api/me/sessions/${firefox.id}`)).json).toEqual({ ended: 1 });
    expect((await home.req('GET', '/api/me')).status).toBe(401);
    expect((await office.req('DELETE', '/api/me/sessions/others')).json).toEqual({ ended: 1 });
    expect((await phone.req('GET', '/api/me')).status).toBe(401);
    expect((await office.req('GET', '/api/me/sessions')).json.sessions).toHaveLength(1);
    expect((await luis.req('GET', '/api/me')).status).toBe(200);
    const logged = await world.db.query<{ action: string }>("SELECT action FROM audit_log WHERE action LIKE 'session.%' ORDER BY id");
    expect(logged.map((r) => r.action)).toEqual(['session.end', 'session.end_others']);
  });

  it('notes when a session was last used, and ends one unused for a week', async () => {
    const [mine] = await world.db.query<{ id: string }>("SELECT s.id FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.email = 'ana@demo.com'");
    await world.db.query("UPDATE sessions SET last_seen_at = now() - interval '5 minutes' WHERE id = $1", [mine!.id]);
    expect((await office.req('GET', '/api/me')).status).toBe(200);
    const [seen] = await world.db.query<{ fresh: boolean }>("SELECT last_seen_at > now() - interval '1 minute' AS fresh FROM sessions WHERE id = $1", [mine!.id]);
    expect(seen!.fresh).toBe(true);
    await world.db.query("UPDATE sessions SET last_seen_at = now() - interval '8 days' WHERE id = $1", [mine!.id]);
    expect((await office.req('GET', '/api/me')).status).toBe(401);
  });
});

describe('the browser a session was opened in', () => {
  it('is named by its browser and system, in a few words', () => {
    expect(deviceOf(CHROME)).toBe('Chrome · Windows');
    expect(deviceOf(FIREFOX)).toBe('Firefox · Linux');
    expect(deviceOf('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15')).toBe('Safari · macOS');
    expect(deviceOf(`${CHROME} Edg/131.0.0.0`)).toBe('Edge · Windows');
    expect(deviceOf('Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36')).toBe('Chrome · Android');
    expect(deviceOf('curl/8.4.0')).toBe('');
  });
});

describe('passwords as they are kept', () => {
  /** A hash as the platform writes them, made with other parameters. */
  const hashWith = (password: string, N: number, r: number, p: number, keyLength = 64) => {
    const salt = randomBytes(16);
    return ['scrypt', N, r, p, salt.toString('base64'), scryptSync(password, salt, keyLength, { N, r, p }).toString('base64')].join('$');
  };

  it('a hash made with older parameters is made again at the next sign-in', async () => {
    await world.db.query("UPDATE users SET password_hash = $1 WHERE email = 'ana@demo.com'", [hashWith(PASSWORD, 1024, 8, 1)]);
    expect((await new Browser(CHROME).login('ana@demo.com')).status).toBe(200);
    const [row] = await world.db.query<{ password_hash: string }>("SELECT password_hash FROM users WHERE email = 'ana@demo.com'");
    expect(row!.password_hash).toMatch(/^scrypt\$16384\$8\$5\$/);
    expect(await verifyPassword(PASSWORD, row!.password_hash)).toBe(true);
  });

  it('a flood of checks waits in a bounded line; past it, the server says it is busy', async () => {
    const cheap = hashWith('x', 16, 1, 1, 16);
    // Two at once and two hundred waiting: the next one is refused, before any is checked.
    const all = await Promise.allSettled(Array.from({ length: 203 }, () => verifyPassword('x', cheap)));
    const refused = all.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(refused.map((r) => (r.reason as { code?: string }).code)).toEqual(['auth.busy']);
    expect(all.filter((r) => r.status === 'fulfilled' && r.value)).toHaveLength(202);
    // The line empties: the next check runs.
    expect(await verifyPassword('x', cheap)).toBe(true);
  });
});
