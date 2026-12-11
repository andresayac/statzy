import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { addOrganizationAdmin, createInvitation } from '../src/access.js';
import { createApp } from '../src/app.js';
import { hashToken } from '../src/crypto.js';
import type { MailMessage } from '../src/mail.js';
import { createOrganization, createTeam, findTeam, removeMember, setMember } from '../src/admin.js';
import { base32, codeAt, CODE_BRAKES, fromBase32, matchCode, otpauthUri, qrSvg, stepOf } from '../src/two-factor.js';
import { buildWorld, PASSWORD, type World } from './helpers.js';
import { TestClient } from './support/http.js';

/**
 * Two-step sign-in: codes from an authenticator app (RFC 6238) after the
 * password, recovery codes, and organizations that require it.
 *
 * Team demo/spain: Ana (lead, organization admin), Luis (viewer).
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

/** The code an app shows for a secret, now or some steps later. */
const code = (secret: string, ahead = 0) => codeAt(fromBase32(secret), stepOf(Date.now()) + ahead);
/** The code that turned it on: never good again, even when the next test runs in another 30 seconds. */
let enrolledWith = '';

beforeAll(async () => {
  world = await buildWorld();
  app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US' }).app as unknown as Hono;
  await addOrganizationAdmin(world.db, { organization: 'demo', email: 'ana@demo.com' });
});
afterAll(async () => {
  await world?.db.close();
});

describe('codes', () => {
  it('are those of RFC 6238 (SHA-1), six digits', () => {
    const secret = Buffer.from('12345678901234567890');
    expect(codeAt(secret, stepOf(59_000))).toBe('287082');
    expect(codeAt(secret, stepOf(1_111_111_109_000))).toBe('081804');
    expect(codeAt(secret, stepOf(1_234_567_890_000))).toBe('005924');
    expect(codeAt(secret, stepOf(2_000_000_000_000))).toBe('279037');
  });

  it('read secrets in base32, as apps do', () => {
    expect(base32(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
    expect(fromBase32('mzxw 6ytb oi').toString()).toBe('foobar');
    const random = Buffer.from('two-step sign-in secret');
    expect(fromBase32(base32(random)).equals(random)).toBe(true);
  });

  it('match a step near now, once, and nothing else', () => {
    const secret = Buffer.from('12345678901234567890');
    const now = 1_234_567_890_000;
    const step = stepOf(now);
    expect(matchCode(secret, '005924', now)).toBe(step);
    expect(matchCode(secret, ' 005 924 ', now)).toBe(step);
    // A step before or after, for a clock a little off; not two.
    expect(matchCode(secret, codeAt(secret, step - 1), now)).toBe(step - 1);
    expect(matchCode(secret, codeAt(secret, step + 1), now)).toBe(step + 1);
    expect(matchCode(secret, codeAt(secret, step + 2), now)).toBeNull();
    // Once used, a step and the ones before it are not taken again.
    expect(matchCode(secret, '005924', now, step)).toBeNull();
    expect(matchCode(secret, 'abcdef', now)).toBeNull();
  });

  it('are set up from a link an app reads, drawn as a QR code', () => {
    expect(otpauthUri('MZXW6YTBOI', 'ana@demo.com')).toBe('otpauth://totp/Statzy%3Aana%40demo.com?secret=MZXW6YTBOI&issuer=Statzy&algorithm=SHA1&digits=6&period=30');
    const svg = qrSvg('otpauth://totp/x?secret=MZXW6YTBOI');
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 \d+ \d+"/);
    expect(svg).toContain('<path d="M');
  });
});

describe('a person turns it on', () => {
  const ana = new Browser();
  const elsewhere = new Browser();
  let secret = '';
  let recovery: string[] = [];

  it('signs in with the password alone while it is off', async () => {
    expect((await ana.login('ana@demo.com')).json).toEqual({ ok: true });
    expect((await elsewhere.login('ana@demo.com')).json).toEqual({ ok: true });
    expect((await ana.req('GET', '/api/me/two-factor')).json).toEqual({ enabled: false, enabled_at: null, required: false, recovery_left: 0 });
  });

  it('scans a secret, confirms it with a code, and gets ten recovery codes; other sessions close', async () => {
    const setup = await ana.req('POST', '/api/me/two-factor/setup', {});
    expect(setup.json).toMatchObject({ secret: expect.stringMatching(/^[A-Z2-7]{32}$/), uri: expect.stringContaining('otpauth://totp/'), qr_svg: expect.stringContaining('<svg') });
    secret = setup.json.secret;
    expect(await ana.req('POST', '/api/me/two-factor/confirm', { code: '000000' === code(secret) ? '111111' : '000000' })).toMatchObject({
      status: 400,
      json: { code: 'two_factor.wrong_code' },
    });
    enrolledWith = code(secret);
    const confirmed = await ana.req('POST', '/api/me/two-factor/confirm', { code: enrolledWith });
    expect(confirmed.status).toBe(200);
    recovery = confirmed.json.recovery_codes;
    expect(recovery).toHaveLength(10);
    expect(recovery.every((c: string) => /^[a-z2-7]{4}-[a-z2-7]{4}$/.test(c))).toBe(true);
    expect((await ana.req('GET', '/api/me/two-factor')).json).toMatchObject({ enabled: true, recovery_left: 10 });
    // This session goes on; the other browser signs in again, with a code.
    expect((await ana.req('GET', '/api/me')).status).toBe(200);
    expect((await elsewhere.req('GET', '/api/me')).status).toBe(401);
    expect((await ana.req('POST', '/api/me/two-factor/setup', {})).json.code).toBe('two_factor.on');
    const logged = await world.db.query<{ action: string }>("SELECT action FROM audit_log WHERE action = 'two_factor.on'");
    expect(logged).toHaveLength(1);
  });

  it('then signs in with the password and a code, each code once', async () => {
    const b = new Browser();
    const first = await b.login('ana@demo.com');
    expect(first.json).toEqual({ two_factor: 'code', ticket: expect.any(String) });
    // No session yet.
    expect((await b.req('GET', '/api/me')).status).toBe(401);
    // The code used to turn it on does not work again.
    expect((await b.req('POST', '/api/auth/two-factor', { ticket: first.json.ticket, code: enrolledWith })).json.code).toBe('two_factor.wrong_code');
    expect((await b.req('POST', '/api/auth/two-factor', { ticket: first.json.ticket, code: code(secret, 1) })).json).toEqual({ ok: true });
    expect((await b.req('GET', '/api/me')).status).toBe(200);
    // A ticket signs in once.
    expect((await b.req('POST', '/api/auth/two-factor', { ticket: first.json.ticket, code: recovery[0] })).json.code).toBe('two_factor.ticket');
  });

  it('or with a recovery code, which works once', async () => {
    const b = new Browser();
    const { ticket } = (await b.login('ana@demo.com')).json;
    expect((await b.req('POST', '/api/auth/two-factor', { ticket, code: ` ${recovery[0]!.toUpperCase()} ` })).json).toEqual({ ok: true });
    const again = (await new Browser().login('ana@demo.com')).json.ticket;
    expect((await b.req('POST', '/api/auth/two-factor', { ticket: again, code: recovery[0] })).json.code).toBe('two_factor.wrong_code');
    expect((await ana.req('GET', '/api/me/two-factor')).json.recovery_left).toBe(9);
  });

  it('keeps recovery codes so a copy of the database does not give them back, and takes those kept before', async () => {
    const rows = await world.db.query<{ code_hash: string }>("SELECT r.code_hash FROM user_recovery_codes r JOIN users u ON u.id = r.user_id WHERE u.email = 'ana@demo.com'");
    expect(rows.length).toBe(10);
    expect(rows.every((r) => r.code_hash.startsWith('k1:'))).toBe(true);
    expect(rows.map((r) => r.code_hash)).not.toContain(hashToken(recovery[1]!));
    // A code kept as its SHA-256, before: still good, once.
    const old = 'abcd-efgh';
    await world.db.query("INSERT INTO user_recovery_codes (user_id, code_hash) SELECT id, $1 FROM users WHERE email = 'ana@demo.com'", [hashToken(old)]);
    const b = new Browser();
    expect((await b.req('POST', '/api/auth/two-factor', { ticket: (await b.login('ana@demo.com')).json.ticket, code: old })).json).toEqual({ ok: true });
    expect((await b.req('POST', '/api/auth/two-factor', { ticket: (await b.login('ana@demo.com')).json.ticket, code: old })).json.code).toBe('two_factor.wrong_code');
  });

  it('refuses a ticket after five wrong codes, or after five minutes', async () => {
    const b = new Browser();
    const { ticket } = (await b.login('ana@demo.com')).json;
    for (let i = 0; i < 5; i++) await b.req('POST', '/api/auth/two-factor', { ticket, code: '000000' });
    expect((await b.req('POST', '/api/auth/two-factor', { ticket, code: recovery[1] })).json.code).toBe('two_factor.ticket');
    const late = (await b.login('ana@demo.com')).json.ticket;
    await world.db.query("UPDATE sign_in_tickets SET created_at = now() - interval '6 minutes'");
    expect((await b.req('POST', '/api/auth/two-factor', { ticket: late, code: recovery[1] })).json.code).toBe('two_factor.ticket');
    expect((await b.req('GET', '/api/me')).status).toBe(401);
  });

  it('makes new recovery codes, and turns it off, each with a code', async () => {
    expect((await ana.req('POST', '/api/me/two-factor/recovery', { code: 'nope' })).json.code).toBe('two_factor.wrong_code');
    const renewed = await ana.req('POST', '/api/me/two-factor/recovery', { code: recovery[2] });
    expect(renewed.json.recovery_codes).toHaveLength(10);
    // The old ones no longer work.
    expect((await ana.req('POST', '/api/me/two-factor/off', { code: recovery[3] })).json.code).toBe('two_factor.wrong_code');
    expect((await ana.req('POST', '/api/me/two-factor/off', { code: renewed.json.recovery_codes[0] })).json).toEqual({ ok: true });
    expect((await ana.req('GET', '/api/me/two-factor')).json).toMatchObject({ enabled: false, recovery_left: 0 });
    expect((await new Browser().login('ana@demo.com')).json).toEqual({ ok: true });
  });
});

describe('an organization that requires it', () => {
  const ana = new Browser();
  const luis = new Browser();
  let secret = '';

  it('is set by an organization admin', async () => {
    await ana.login('ana@demo.com');
    expect((await luis.login('luis@demo.com')).json).toEqual({ ok: true });
    expect((await luis.req('PUT', '/api/admin/orgs/demo/two-factor', { required: true })).status).toBe(404);
    expect((await ana.req('PUT', '/api/admin/orgs/demo/two-factor', { required: true })).json).toEqual({ required: true });
    expect((await ana.req('GET', '/api/admin/orgs/demo')).json.require_two_factor).toBe(true);
    // A session opened with the password alone ends; the admin's own goes on.
    expect((await luis.req('GET', '/api/me')).status).toBe(401);
    expect((await ana.req('GET', '/api/me')).status).toBe(200);
    const logged = await world.db.query<{ details: Record<string, unknown> }>("SELECT details FROM audit_log WHERE action = 'org.two_factor'");
    expect(logged[0]!.details).toEqual({ required: true });
  });

  it('has its members set it up at their next sign-in before any session', async () => {
    const b = new Browser();
    const first = await b.login('luis@demo.com');
    expect(first.json).toEqual({ two_factor: 'enroll', ticket: expect.any(String) });
    // A code cannot be skipped to: there is none yet.
    expect((await b.req('POST', '/api/auth/two-factor', { ticket: first.json.ticket, code: '123456' })).json.code).toBe('two_factor.ticket');
    const again = (await b.login('luis@demo.com')).json.ticket;
    const setup = await b.req('POST', '/api/auth/two-factor/setup', { ticket: again });
    secret = setup.json.secret;
    expect((await b.req('GET', '/api/me')).status).toBe(401);
    const done = await b.req('POST', '/api/auth/two-factor/setup/confirm', { ticket: again, code: code(secret) });
    expect(done.json.recovery_codes).toHaveLength(10);
    expect((await b.req('GET', '/api/me')).status).toBe(200);
    // Required: it stays on.
    expect((await b.req('POST', '/api/me/two-factor/off', { code: done.json.recovery_codes[0] })).json.code).toBe('two_factor.required');
    expect((await b.req('GET', '/api/me/two-factor')).json).toMatchObject({ enabled: true, required: true });
  });

  it('lets an organization admin take it off a member who lost their phone', async () => {
    const ticket = (await luis.login('luis@demo.com')).json.ticket;
    expect((await luis.req('POST', '/api/auth/two-factor', { ticket, code: code(secret, 1) })).json).toEqual({ ok: true });
    const team = await ana.req('GET', '/api/admin/teams/demo/spain');
    expect(team.json.members.find((m: { email: string }) => m.email === 'luis@demo.com').two_factor).toBe(true);
    expect((await luis.req('DELETE', '/api/admin/teams/demo/spain/members/ana@demo.com/two-factor')).status).toBe(404);
    expect((await ana.req('DELETE', '/api/admin/teams/demo/spain/members/luis@demo.com/two-factor')).json).toEqual({ ok: true });
    expect((await ana.req('GET', '/api/admin/teams/demo/spain')).json.members.find((m: { email: string }) => m.email === 'luis@demo.com').two_factor).toBe(false);
    const logged = await world.db.query<{ target: string }>("SELECT target FROM audit_log WHERE action = 'member.two_factor_reset'");
    expect(logged[0]!.target).toBe('luis@demo.com');
    // Still required: the next sign-in sets it up again.
    expect((await new Browser().login('luis@demo.com')).json.two_factor).toBe('enroll');
  });

  it('keeps what the person set up from being replaced by an older sign-in ticket', async () => {
    const older = new Browser();
    const olderTicket = (await older.login('luis@demo.com')).json.ticket;
    const olderSecret = (await older.req('POST', '/api/auth/two-factor/setup', { ticket: olderTicket })).json.secret as string;
    // Meanwhile, in another browser, Luis sets it up and signs in.
    const newer = new Browser();
    const newerTicket = (await newer.login('luis@demo.com')).json.ticket;
    const newerSecret = (await newer.req('POST', '/api/auth/two-factor/setup', { ticket: newerTicket })).json.secret as string;
    expect((await newer.req('POST', '/api/auth/two-factor/setup/confirm', { ticket: newerTicket, code: code(newerSecret) })).status).toBe(200);
    const kept = await world.db.query<{ totp_secret: string }>("SELECT totp_secret FROM users WHERE email = 'luis@demo.com'");
    expect(await older.req('POST', '/api/auth/two-factor/setup/confirm', { ticket: olderTicket, code: code(olderSecret) })).toMatchObject({ status: 400, json: { code: 'two_factor.on' } });
    expect(await world.db.query("SELECT totp_secret FROM users WHERE email = 'luis@demo.com'")).toEqual(kept);
    expect((await older.req('GET', '/api/me')).status).toBe(401);
  });

  it('leaves it to an installation admin for someone who also belongs to another organization', async () => {
    await createOrganization(world.db, { name: 'Other', slug: 'other' });
    await createTeam(world.db, { organization: 'other', name: 'Ops' });
    await setMember(world.db, { team: 'other/ops', email: 'luis@demo.com', role: 'editor' });
    expect(await ana.req('DELETE', '/api/admin/teams/demo/spain/members/luis@demo.com/two-factor')).toMatchObject({ status: 403, json: { code: 'two_factor.not_theirs' } });
    await world.db.query("UPDATE users SET is_admin = true WHERE email = 'ana@demo.com'");
    expect((await ana.req('DELETE', '/api/admin/teams/demo/spain/members/luis@demo.com/two-factor')).json).toEqual({ ok: true });
    await world.db.query("UPDATE users SET is_admin = false WHERE email = 'ana@demo.com'");
    await removeMember(world.db, { team: 'other/ops', email: 'luis@demo.com' });
  });

  it('has people who join it by invitation set it up before their first session', async () => {
    const team = (await findTeam(world.db, 'demo/spain'))!;
    const ana = await world.db.query<{ id: string }>("SELECT id FROM users WHERE email = 'ana@demo.com'");
    const { token } = await createInvitation(world.db, { email: 'nora@demo.com', invitedBy: ana[0]!.id, target: { kind: 'team', teamId: team.id, role: 'viewer' } });
    const b = new Browser();
    const joined = await b.req('POST', `/api/invitations/${token}/accept`, { name: 'Nora', password: 'a long enough password' });
    expect(joined.json).toEqual({ two_factor: 'enroll', ticket: expect.any(String) });
    expect((await b.req('GET', '/api/me')).status).toBe(401);
  });

  it('asks nothing more once it no longer requires it', async () => {
    expect((await ana.req('PUT', '/api/admin/orgs/demo/two-factor', { required: false })).json).toEqual({ required: false });
    expect((await new Browser().login('luis@demo.com')).json).toEqual({ ok: true });
  });
});

describe('guessing codes', () => {
  const eva = new Browser();
  let secret = '';
  let evaId = '';
  /** A code that is not good now, nor a step either side, nor the next one. */
  const wrong = (n: number) => {
    const good = new Set([-1, 0, 1, 2].map((a) => code(secret, a)));
    let c = String(100_000 + n * 7919).slice(-6);
    while (good.has(c)) c = String((Number(c) + 1) % 1_000_000).padStart(6, '0');
    return c;
  };
  const brakeRows = () =>
    world.db.query('SELECT 1 FROM rate_limits WHERE key_hash IN ($1, $2)', [CODE_BRAKES.window.keyHash(evaId), CODE_BRAKES.day.keyHash(evaId)]);

  it('Eva turns it on', async () => {
    await eva.login('eva@demo.com');
    secret = (await eva.req('POST', '/api/me/two-factor/setup', {})).json.secret;
    expect((await eva.req('POST', '/api/me/two-factor/confirm', { code: code(secret) })).status).toBe(200);
    evaId = (await world.db.query<{ id: string }>("SELECT id FROM users WHERE email = 'eva@demo.com'"))[0]!.id;
  });

  it('is braked across sign-ins: a right password gives a new ticket, not new guesses', async () => {
    const b = new Browser();
    let n = 0;
    for (let round = 0; round < 2; round++) {
      const { ticket } = (await b.login('eva@demo.com')).json;
      for (let i = 0; i < 5; i++) expect((await b.req('POST', '/api/auth/two-factor', { ticket, code: wrong(n++) })).json.code).toBe('two_factor.wrong_code');
    }
    const third = await b.login('eva@demo.com');
    expect(third.json.two_factor).toBe('code');
    // Even the right code waits now.
    expect(await b.req('POST', '/api/auth/two-factor', { ticket: third.json.ticket, code: code(secret, 1) })).toMatchObject({ status: 403, json: { code: 'two_factor.too_many' } });
    expect((await b.req('GET', '/api/me')).status).toBe(401);
  });

  it('lets the person in once the window ends, and a right code lifts the brakes', async () => {
    await world.db.query("UPDATE rate_limits SET window_end = now() - interval '1 second' WHERE key_hash = $1", [CODE_BRAKES.window.keyHash(evaId)]);
    const b = new Browser();
    const { ticket } = (await b.login('eva@demo.com')).json;
    expect((await b.req('POST', '/api/auth/two-factor', { ticket, code: code(secret, 1) })).json).toEqual({ ok: true });
    expect(await brakeRows()).toHaveLength(0);
  });

  it('holds thirty codes a day, whatever the windows', async () => {
    const b = new Browser();
    const { ticket } = (await b.login('eva@demo.com')).json;
    expect((await b.req('POST', '/api/auth/two-factor', { ticket, code: wrong(100) })).json.code).toBe('two_factor.wrong_code');
    // As if the day had already seen thirty, in windows that ended.
    await world.db.query('UPDATE rate_limits SET count = 30 WHERE key_hash = $1', [CODE_BRAKES.day.keyHash(evaId)]);
    await world.db.query('DELETE FROM rate_limits WHERE key_hash = $1', [CODE_BRAKES.window.keyHash(evaId)]);
    expect((await b.req('POST', '/api/auth/two-factor', { ticket, code: code(secret, 2) })).json.code).toBe('two_factor.too_many');
    await world.db.query('DELETE FROM rate_limits WHERE key_hash IN ($1, $2)', [CODE_BRAKES.window.keyHash(evaId), CODE_BRAKES.day.keyHash(evaId)]);
  });

  it('is braked in a session too: turning it off or new recovery codes', async () => {
    for (let i = 0; i < 10; i++) {
      const path = i % 2 ? '/api/me/two-factor/off' : '/api/me/two-factor/recovery';
      expect((await eva.req('POST', path, { code: wrong(200 + i) })).json.code).toBe('two_factor.wrong_code');
    }
    expect((await eva.req('POST', '/api/me/two-factor/off', { code: code(secret, 2) })).json.code).toBe('two_factor.too_many');
    expect((await eva.req('GET', '/api/me/two-factor')).json.enabled).toBe(true);
  });

  it('records sign-ins, wrong passwords and wrong codes in the person’s organizations', async () => {
    const entries = async (action: string) =>
      world.db.query<{ details: { method?: string; braked?: boolean } }>("SELECT details FROM audit_log WHERE action = $1 AND target = 'eva@demo.com' ORDER BY id", [action]);
    expect((await entries('auth.sign_in')).map((e) => e.details.method)).toContain('two_factor');
    const failed = await entries('auth.two_factor_failed');
    expect(failed.filter((e) => !e.details.braked).length).toBeGreaterThanOrEqual(10);
    expect(failed.some((e) => e.details.braked)).toBe(true);
    // A wrong password is written down after the answer, which takes as long as for an email with no account.
    expect((await new Browser().login('eva@demo.com', 'not her password')).status).toBe(401);
    await vi.waitFor(async () => expect(await entries('auth.sign_in_failed')).toHaveLength(1));
    expect((await new Browser().login('nobody@demo.com', 'not a password')).status).toBe(401);
  });

  it('tells the person, once a day, that whoever typed their password was stopped by the brakes', async () => {
    const sent: MailMessage[] = [];
    const plain = app;
    app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US', mailer: { send: async (m) => void sent.push(m) } }).app as unknown as Hono;
    try {
      // Her brakes are used up from the session above: the next code is refused, and she is told.
      for (let i = 0; i < 2; i++) {
        const b = new Browser();
        const { ticket } = (await b.login('eva@demo.com')).json;
        expect((await b.req('POST', '/api/auth/two-factor', { ticket, code: wrong(300 + i) })).json.code).toBe('two_factor.too_many');
      }
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ to: 'eva@demo.com', subject: 'Someone has your password' });
      expect(sent[0]!.text).toContain('http://127.0.0.1:4000/security');
    } finally {
      app = plain;
    }
  });
});
