import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { chosenLanguages, type Mailer, type MailMessage } from '../src/mail.js';
import { buildWorld, PASSWORD, type World } from './helpers.js';

/**
 * The language a person keeps with their account: every browser they sign in
 * from follows it, and so do the emails they get. Until they choose one, the
 * installation's language applies.
 *
 * Team demo/spain: Luis (viewer) chooses French; Ana chooses nothing.
 */

const ORIGIN = 'http://localhost';
let world: World;
let app: Hono;
const outbox: MailMessage[] = [];
const mailer: Mailer = { send: async (m) => void outbox.push(m) };

class Browser {
  cookie = '';
  async req(method: string, path: string, body?: unknown) {
    const res = await app.request(`${ORIGIN}${path}`, {
      method,
      headers: {
        host: 'localhost',
        ...(this.cookie ? { cookie: this.cookie } : {}),
        ...(method !== 'GET' ? { origin: ORIGIN } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0]!;
    const text = await res.text();
    let json: any; // eslint-disable-line @typescript-eslint/no-explicit-any
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { status: res.status, json };
  }
}

/** The email the platform sends without waiting (a password reset), once it is in the outbox. */
async function mailTo(email: string): Promise<MailMessage> {
  for (let i = 0; i < 100; i++) {
    const found = outbox.find((m) => m.to === email);
    if (found) return found;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`no email to ${email}`);
}

beforeAll(async () => {
  world = await buildWorld();
  app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US', mailer }).app as unknown as Hono;
});
afterAll(async () => {
  await world?.db.close();
});

describe('the language kept with the account', () => {
  const luis = new Browser();

  it('needs a session', async () => {
    expect((await new Browser().req('PUT', '/api/me/language', { language: 'fr' })).status).toBe(401);
  });

  it('is none until the person chooses one', async () => {
    expect((await luis.req('POST', '/api/auth/login', { email: 'luis@demo.com', password: PASSWORD })).status).toBe(200);
    expect((await luis.req('GET', '/api/me')).json.user.language).toBeNull();
  });

  it('is one of the platform’s languages, and comes back with who is signed in', async () => {
    const bad = await luis.req('PUT', '/api/me/language', { language: 'de' });
    expect(bad.status).toBe(400);
    expect(bad.json.code).toBe('language.invalid');
    // A locale is not a language code: the person picks the language itself.
    expect((await luis.req('PUT', '/api/me/language', { language: 'fr-FR' })).status).toBe(400);
    expect((await luis.req('PUT', '/api/me/language', { language: 'fr' })).json).toEqual({ language: 'fr' });
    expect((await luis.req('GET', '/api/me')).json.user.language).toBe('fr');
    // Another browser of the same person sees it at once.
    const other = new Browser();
    await other.req('POST', '/api/auth/login', { email: 'luis@demo.com', password: PASSWORD });
    expect((await other.req('GET', '/api/me')).json.user.language).toBe('fr');
  });

  it('writes the emails the person gets in it; the others keep the installation’s', async () => {
    expect((await new Browser().req('POST', '/api/auth/forgot', { email: 'luis@demo.com' })).status).toBe(200);
    expect((await mailTo('luis@demo.com')).subject).toBe('Choisissez un nouveau mot de passe');
    expect((await new Browser().req('POST', '/api/auth/forgot', { email: 'ana@demo.com' })).status).toBe(200);
    expect((await mailTo('ana@demo.com')).subject).toBe('Set a new password');
  });

  it('is found by address, whatever its case, and only for those who chose one', async () => {
    const found = await chosenLanguages(world.db, ['LUIS@demo.com', 'ana@demo.com', 'nobody@example.com']);
    expect([...found]).toEqual([['luis@demo.com', 'fr']]);
    expect(await chosenLanguages(world.db, [])).toEqual(new Map());
  });

  it('can be forgotten, and the installation’s applies again', async () => {
    expect((await luis.req('PUT', '/api/me/language', { language: null })).json).toEqual({ language: null });
    expect((await luis.req('GET', '/api/me')).json.user.language).toBeNull();
  });
});
