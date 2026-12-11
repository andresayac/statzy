import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { appCsp, WEB_DIR } from '../src/http/static.js';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { createToken, createUser, isEmail, removeMember, setMember, setPassword, slugify } from '../src/admin.js';
import { addOrganizationAdmin, allowResetRequest, createInvitation, acceptInvitation } from '../src/access.js';
import { authenticate } from '../src/auth.js';
import { loadConfig } from '../src/config.js';
import type { Ctx } from '../src/http/kit.js';
import { log } from '../src/log.js';
import { connectionProblem } from '../src/http/routes/admin/data.js';
import { toCsv } from '../src/shared/csv.js';
import { readUpload } from '../src/files.js';
import { readTable } from '../src/imports.js';
import { sweep } from '../src/housekeeping.js';
import { Limiter } from '../src/limiter.js';
import { migrate, SCHEMA_VERSION } from '../src/migrations.js';
import { signIn } from '../src/sessions.js';
import { BINDING } from '../src/shared/template.js';
import { createShareLink, openShareLink, unlockShareLink } from '../src/shares.js';
import { Dashboards } from '../src/dashboards/service.js';
import { Workspace } from '../src/workspace.js';
import { buildWorld, DATASET, PASSWORD, sampleDashboard, zip, type World } from './helpers.js';

/** Fixes from the review of December 2026: limits, transactions, brakes and serving. */

const ORIGIN = 'http://localhost';
const KEY = Buffer.alloc(32, 7).toString('base64');
let world: World;
let app: Hono;

async function req(method: string, path: string, init: { body?: unknown; raw?: string; cookie?: string; headers?: Record<string, string> } = {}) {
  const res = await app.request(`${ORIGIN}${path}`, {
    method,
    headers: {
      host: 'localhost',
      ...(init.cookie ? { cookie: init.cookie } : {}),
      ...(method !== 'GET' ? { origin: ORIGIN } : {}),
      ...(init.body !== undefined || init.raw !== undefined ? { 'content-type': 'application/json' } : {}),
      ...init.headers,
    },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : init.raw !== undefined ? { body: init.raw } : {}),
  });
  const text = await res.text();
  let json: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: res.status, json, text, headers: res.headers, cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '' };
}

async function cookieOf(email: string, password = PASSWORD) {
  const r = await req('POST', '/api/auth/login', { body: { email, password } });
  expect(r.status).toBe(200);
  return r.cookie;
}

const elapsed = (fn: () => unknown) => {
  const start = performance.now();
  fn();
  return performance.now() - start;
};

beforeAll(async () => {
  world = await buildWorld();
  app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US' }).app;
});

afterAll(async () => {
  await world.files.closeAll();
  await world.db.close();
});

describe('workbooks attached for the assistant', () => {
  /** A zip whose entries all point at one 40 MB payload while declaring 0 bytes unpacked. */
  function lying(entries: number): Buffer {
    const packed = deflateRawSync(Buffer.alloc(40 * 1024 * 1024 - 1024, 0x20), { level: 9 });
    const local = Buffer.alloc(31);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt16LE(1, 26);
    local.write('a', 30);
    const central: Buffer[] = [];
    for (let i = 0; i < entries; i++) {
      const name = Buffer.from(i === 0 ? 'xl/workbook.xml' : `xl/worksheets/s${i}.xml`);
      const head = Buffer.alloc(46);
      head.writeUInt32LE(0x02014b50, 0);
      head.writeUInt16LE(8, 10);
      head.writeUInt32LE(packed.length, 20);
      head.writeUInt16LE(name.length, 28);
      central.push(head, name);
    }
    const dir = Buffer.concat(central);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(entries, 8);
    end.writeUInt16LE(entries, 10);
    end.writeUInt32LE(dir.length, 12);
    end.writeUInt32LE(local.length + packed.length, 16);
    return Buffer.concat([local, packed, dir, end]);
  }

  it('counts the bytes really unpacked, not the sizes the archive declares', () => {
    // The workbook entry alone unpacks to 40 MB of spaces: no sheet is ever read after it.
    const file = lying(8);
    expect(file.length).toBeLessThan(100_000);
    expect(() => readUpload('report.xlsx', new Uint8Array(file))).toThrow();
  });

  it('reads a sheet full of unclosed tags in one pass', () => {
    const sheet = `<worksheet><sheetData>${'<row>'.repeat(100_000)}</sheetData></worksheet>`;
    const workbook = zip({
      'xl/workbook.xml': '<workbook><sheets><sheet name="S" r:id="r1"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>',
      'xl/worksheets/sheet1.xml': sheet,
      'xl/sharedStrings.xml': `<sst>${'<si><t>'.repeat(50_000)}</sst>`,
    });
    expect(
      elapsed(() => {
        try {
          readUpload('x.xlsx', new Uint8Array(workbook));
        } catch {
          // Unreadable is a fine answer; taking minutes is not.
        }
      }),
    ).toBeLessThan(2_000);
  });

  // The budgets count work, not time: the bound is loose enough for a busy machine, and an unbounded reading would take minutes.
  const BOUND_MS = 15_000;
  it('works out formulas without results within its limits, however the workbook is made', () => {
    const book = (rows: string) =>
      zip({
        'xl/workbook.xml': '<workbook><sheets><sheet name="S" r:id="r1"/></sheets></workbook>',
        'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>',
        'xl/worksheets/sheet1.xml': `<worksheet><sheetData>${rows}</sheetData></worksheet>`,
      });
    const rows = (n: number, cells: (r: number) => string) => Array.from({ length: n }, (_, i) => `<row r="${i + 1}">${cells(i + 1)}</row>`).join('');
    // 100,000 rows that each add up a whole column: a few hundred are worked out, the budget stops the rest at once.
    const columns = book(rows(100_000, (r) => `<c r="A${r}"><v>${r}</v></c><c r="B${r}"><f>SUM(A:A)+COUNTIF(A:A,"&gt;"&amp;A${r})</f></c>`));
    let read: ReturnType<typeof readTable> | undefined;
    expect(elapsed(() => (read = readTable('columns.xlsx', new Uint8Array(columns))))).toBeLessThan(BOUND_MS);
    expect(read!.formulas!.calculated + read!.formulas!.uncalculated).toBe(100_000);
    expect(read!.formulas!.calculated).toBeGreaterThan(10);
    expect(read!.formulas!.uncalculated).toBeGreaterThan(90_000);
    // 100,000 cells in a chain, each reading the one below it, asked from the top: no stack overflows.
    const chain = book(rows(100_000, (r) => (r < 100_000 ? `<c r="A${r}"><f>A${r + 1}+1</f></c>` : `<c r="A${r}"><v>1</v></c>`)));
    expect(elapsed(() => (read = readTable('chain.xlsx', new Uint8Array(chain))))).toBeLessThan(BOUND_MS);
    expect(read!.header).toEqual(['100000']);
    expect(read!.formulas).toEqual({ calculated: 99_999, uncalculated: 0 });
    // Formulas as long, deep and wide as a file can hold are refused as they are read.
    const deep = book(
      rows(2_000, (r) => `<c r="A${r}"><f>${'('.repeat(4000)}1${')'.repeat(4000)}</f></c><c r="B${r}"><f>${Array.from({ length: 3000 }, () => 'A1').join('+')}</f></c>`),
    );
    expect(elapsed(() => expect(() => readTable('deep.xlsx', new Uint8Array(deep))).toThrow(expect.objectContaining({ code: 'import.no_formula_results' })))).toBeLessThan(BOUND_MS);
  });

  it('reads attached text as an import does, and says what a protected workbook is', () => {
    const latin = Uint8Array.from([...'C\xf3digo;A\xf1o\n1;2\n'].map((c) => c.charCodeAt(0)));
    expect(readUpload('ventas.csv', latin).data).toContain('Código;Año');
    const compound = Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, ...new Array(504).fill(0)]);
    expect(() => readUpload('locked.xlsx', compound)).toThrow(expect.objectContaining({ code: 'import.protected_or_xls' }));
  });

  it('still reads ordinary workbooks, including cells without a reference', () => {
    const workbook = zip({
      'xl/workbook.xml': '<workbook><sheets><sheet name="Sales" r:id="r1"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>',
      'xl/sharedStrings.xml': '<sst><si><t>store</t></si><si><r><t>Nor</t></r><r><t xml:space="preserve">th</t></r></si></sst>',
      'xl/worksheets/sheet1.xml':
        '<worksheet><cols><col min="1"/></cols><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>sales</t></is></c></row>' +
        '<row r="2"><c t="s"><v>1</v></c><c><v>12.5</v></c></row></sheetData></worksheet>',
    });
    const file = readUpload('book.xlsx', new Uint8Array(workbook));
    expect(file.data).toContain('store,sales');
    expect(file.data).toContain('North,12.5');
  });
});

describe('patterns that stay linear', () => {
  it('matches bindings in linear time, as before', () => {
    const text = `<p>{{${' '.repeat(50_000)}</p>`;
    expect(elapsed(() => [...text.matchAll(BINDING)])).toBeLessThan(500);
    const found = [...'{{ sales.total | sum | money:EUR }} and {{r.name}}'.matchAll(BINDING)].map((m) => [m[1], m[2]?.trim()]);
    expect(found).toEqual([
      ['sales.total', '| sum | money:EUR'],
      ['r.name', ''],
    ]);
  });

  it('checks emails in linear time and refuses overlong ones', () => {
    expect(elapsed(() => expect(isEmail(`x@${'a.'.repeat(100_000)}@`)).toBe(false))).toBeLessThan(200);
    expect(isEmail('ana@demo.com')).toBe(true);
    expect(isEmail('ana.maria@mail.demo.co')).toBe(true);
    expect(isEmail(`${'a'.repeat(250)}@b.co`)).toBe(false);
  });
});

describe('brakes on guessing', () => {
  it('counts sign-in attempts when they start, so a burst gets no more tries', async () => {
    await createUser(world.db, { email: 'burst@demo.com', name: 'Burst' });
    await setPassword(world.db, { email: 'burst@demo.com', password: PASSWORD });
    const wrong = await Promise.all(Array.from({ length: 20 }, () => signIn(world.db, 'burst@demo.com', 'not the password')));
    expect(wrong.every((r) => r === null)).toBe(true);
    // The right password is refused too while the brake holds…
    expect(await signIn(world.db, 'burst@demo.com', PASSWORD)).toBeNull();
    // …and a new password lifts it.
    await setPassword(world.db, { email: 'burst@demo.com', password: 'another long password' });
    expect(await signIn(world.db, 'burst@demo.com', 'another long password')).not.toBeNull();
  });

  it('refuses overlong emails and passwords before any work', async () => {
    expect(await signIn(world.db, `${'a'.repeat(300)}@demo.com`, PASSWORD)).toBeNull();
    expect(await signIn(world.db, 'ana@demo.com', 'x'.repeat(2_000))).toBeNull();
    expect(await allowResetRequest(world.db, `${'a'.repeat(300)}@demo.com`)).toBe(false);
    const answers: boolean[] = [];
    for (let i = 0; i < 4; i++) answers.push(await allowResetRequest(world.db, 'forgetful-twice@demo.com'));
    expect(answers).toEqual([true, true, true, false]);
  });

  it('keeps nothing in memory, and the platform deletes windows that ended', async () => {
    const limiter = new Limiter('test-bounded', 3, 60_000);
    for (let i = 0; i < 50; i++) await limiter.take(world.db, `key-${i}`);
    const keys = Array.from({ length: 50 }, (_, i) => limiter.keyHash(`key-${i}`));
    expect((await world.db.query('SELECT 1 FROM rate_limits WHERE key_hash = ANY($1)', [keys])).length).toBe(50);
    await world.db.query(`UPDATE rate_limits SET window_end = now() - interval '1 second' WHERE key_hash = ANY($1)`, [keys]);
    expect((await sweep(world.db)).rate_limits).toBeGreaterThanOrEqual(50);
    expect((await world.db.query('SELECT 1 FROM rate_limits WHERE key_hash = ANY($1)', [keys])).length).toBe(0);
  });

  it('says how long until a used-up window ends', async () => {
    const limiter = new Limiter('test-wait', 2, 90_000);
    expect(await limiter.wait(world.db, 'k')).toBeNull();
    expect(await limiter.wait(world.db, 'k')).toBeNull();
    const wait = await limiter.wait(world.db, 'k');
    expect(wait).toBeGreaterThan(80);
    expect(wait).toBeLessThanOrEqual(90);
    expect(await limiter.take(world.db, 'k')).toBe(false);
  });

  it('counts share-link guesses sent all at once', async () => {
    const boards = new Dashboards(world.services, (await authenticate(world.db, world.tokens.anaSpain))!);
    await new Workspace(world.services, (await authenticate(world.db, world.tokens.anaSpain))!).saveDataset(DATASET);
    await boards.save({ name: 'guarded', doc: sampleDashboard(), source: 'web' });
    await boards.publish('guarded', 'team', 1);
    const who = (await authenticate(world.db, world.tokens.anaSpain))!;
    const d = await boards.forSharing('guarded');
    const link = await createShareLink(world.db, who, d.id, { expiresDays: 7, password: 'a long password' });
    const opened = await openShareLink(world.db, link.token);
    const guesses = await Promise.allSettled(Array.from({ length: 20 }, (_, i) => unlockShareLink(world.db, opened.link, `guess ${i}`)));
    expect(guesses.every((g) => g.status === 'rejected')).toBe(true);
    await expect(unlockShareLink(world.db, opened.link, 'a long password')).rejects.toMatchObject({ code: 'share.locked' });
  });
});

describe('people and memberships', () => {
  it('closes sessions and revokes personal tokens when the password changes', async () => {
    await createUser(world.db, { email: 'tokens@demo.com', name: 'Tokens' });
    await setPassword(world.db, { email: 'tokens@demo.com', password: PASSWORD });
    await setMember(world.db, { team: 'demo/spain', email: 'tokens@demo.com', role: 'editor' });
    const { token } = await createToken(world.db, { team: 'demo/spain', email: 'tokens@demo.com' });
    const cookie = await cookieOf('tokens@demo.com');
    expect(await authenticate(world.db, token)).not.toBeNull();
    await setPassword(world.db, { email: 'tokens@demo.com', password: 'a brand new password' });
    expect(await authenticate(world.db, token)).toBeNull();
    expect((await req('GET', '/api/me', { cookie })).status).toBe(401);
  });

  it('ends what a person had in a team when they leave it, for good', async () => {
    await createUser(world.db, { email: 'leaver@demo.com', name: 'Leaver' });
    await setPassword(world.db, { email: 'leaver@demo.com', password: PASSWORD });
    await setMember(world.db, { team: 'demo/spain', email: 'leaver@demo.com', role: 'editor' });
    const { token } = await createToken(world.db, { team: 'demo/spain', email: 'leaver@demo.com' });
    await removeMember(world.db, { team: 'demo/spain', email: 'leaver@demo.com' });
    await setMember(world.db, { team: 'demo/spain', email: 'leaver@demo.com', role: 'editor' });
    // Added again: the old token does not come back to life.
    expect(await authenticate(world.db, token)).toBeNull();
  });

  it('never lets an invitation take the lead role from the last lead', async () => {
    await createUser(world.db, { email: 'solo@demo.com', name: 'Solo' });
    const { createTeam } = await import('../src/admin.js');
    await createTeam(world.db, { organization: 'demo', name: 'Solo team', slug: 'solo' });
    await setMember(world.db, { team: 'demo/solo', email: 'solo@demo.com', role: 'lead' });
    const team = (await world.db.query<{ id: string }>("SELECT id FROM teams WHERE slug = 'solo'"))[0]!;
    const solo = (await world.db.query<{ id: string }>("SELECT id FROM users WHERE email = 'solo@demo.com'"))[0]!;
    const inv = await createInvitation(world.db, { email: 'solo@demo.com', invitedBy: solo.id, target: { kind: 'team', teamId: team.id, role: 'viewer' } });
    await expect(acceptInvitation(world.db, inv.token, { userId: solo.id, email: 'solo@demo.com' })).rejects.toMatchObject({ code: 'team.last_lead' });
    // Nothing happened: the invitation is still open and the role unchanged.
    const role = await world.db.query<{ role: string }>('SELECT role FROM team_members WHERE team_id = $1 AND user_id = $2', [team.id, solo.id]);
    expect(role[0]?.role).toBe('lead');
    expect((await world.db.query('SELECT 1 FROM invitations WHERE id = $1 AND accepted_at IS NULL', [inv.id])).length).toBe(1);
  });

  it('gives an id to names without Latin letters', () => {
    expect(slugify('Продажи', 'team')).toMatch(/^team-[0-9a-f]{6}$/);
    expect(slugify('Ventas España')).toBe('ventas-espana');
    expect(slugify(`${'a'.repeat(47)} b`)).toBe('a'.repeat(47));
  });
});

describe('the web API', () => {
  it('refuses a body that says it is JSON and is not', async () => {
    const cookie = await cookieOf('ana@demo.com');
    const r = await req('PUT', '/api/admin/orgs/demo/share-links', { raw: '{"enabled": fal', cookie });
    expect(r).toMatchObject({ status: 400, json: { code: 'request.bad_json' } });
  });

  it('refuses a body that is not JSON on any route, not only the administration', async () => {
    const cookie = await cookieOf('ana@demo.com');
    expect(await req('POST', '/api/dashboards', { raw: '{"title": ', cookie })).toMatchObject({ status: 400, json: { code: 'request.bad_json' } });
  });

  it('answers who may not call a route with a code the web app translates', async () => {
    expect(await req('GET', '/api/dashboards')).toMatchObject({ status: 401, json: { code: 'auth.required' } });
    // A state change that names no page it comes from is refused, signed in or not.
    const cookie = await cookieOf('ana@demo.com');
    const bare = await app.request(`${ORIGIN}/api/auth/logout`, { method: 'POST', headers: { host: 'localhost', cookie } });
    expect(bare.status).toBe(403);
    expect(await bare.json()).toMatchObject({ code: 'request.cross_site' });
    expect(await req('GET', '/api/components/own/draft.js', { cookie })).toMatchObject({ status: 404, json: { code: 'components.none' } });
    await createUser(world.db, { email: 'teamless@demo.com', name: 'Teamless' });
    await setPassword(world.db, { email: 'teamless@demo.com', password: PASSWORD });
    const teamless = await cookieOf('teamless@demo.com');
    expect(await req('GET', '/api/dashboards', { cookie: teamless })).toMatchObject({ status: 403, json: { code: 'team.none' } });
  });

  it('parses a JSON body once, for the route and its audit to read', async () => {
    const probe = createApp(world.services, { host: '127.0.0.1', locale: 'en-US' }).app;
    probe.post('/api/probe', (c) => c.json({ parsed: (c as unknown as Ctx).get('parsedBody') ?? null }));
    const r = await probe.request(`${ORIGIN}/api/probe`, { method: 'POST', headers: { host: 'localhost', origin: ORIGIN, 'content-type': 'application/json' }, body: '{"a":1}' });
    expect(await r.json()).toEqual({ parsed: { a: 1 } });
  });

  it('says once that visitors come through a proxy it was not told about', async () => {
    const warn = vi.spyOn(log, 'warn');
    try {
      const hinted = createApp(world.services, { host: '127.0.0.1', locale: 'en-US' }).app;
      const signIn = () =>
        hinted.request(`${ORIGIN}/api/auth/login`, {
          method: 'POST',
          headers: { host: 'localhost', origin: ORIGIN, 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.9' },
          body: JSON.stringify({ email: 'ana@demo.com', password: PASSWORD }),
        });
      await signIn();
      await signIn();
      expect(warn.mock.calls.filter(([, m]) => String(m).includes('TRUST_PROXY')).length).toBe(1);
      warn.mockClear();
      const trusted = createApp(world.services, { host: '127.0.0.1', locale: 'en-US', trustProxy: 1 }).app;
      await trusted.request(`${ORIGIN}/api/auth/login`, {
        method: 'POST',
        headers: { host: 'localhost', origin: ORIGIN, 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.9' },
        body: JSON.stringify({ email: 'ana@demo.com', password: PASSWORD }),
      });
      expect(warn.mock.calls.filter(([, m]) => String(m).includes('TRUST_PROXY'))).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });

  it('refuses an on/off setting that is not true or false, instead of turning it off', async () => {
    await addOrganizationAdmin(world.db, { organization: 'demo', email: 'ana@demo.com' });
    const cookie = await cookieOf('ana@demo.com');
    for (const [path, key] of [
      ['share-links', 'enabled'],
      ['channels', 'allowed'],
      ['usage-names', 'on'],
      ['two-factor', 'required'],
    ] as const) {
      for (const body of [{}, { [key]: 'true' }, { [`${key}d`]: true }]) {
        expect(await req('PUT', `/api/admin/orgs/demo/${path}`, { body, cookie }), `${path} ${JSON.stringify(body)}`).toMatchObject({ status: 400, json: { code: 'setting.boolean' } });
      }
    }
    expect((await req('GET', '/api/admin/orgs/demo', { cookie })).json).toMatchObject({ share_links: true });
    await world.db.query("DELETE FROM organization_admins WHERE user_id = (SELECT id FROM users WHERE email = 'ana@demo.com')");
  });

  it('treats a missing link duration as invalid, not as "until revoked"', async () => {
    const cookie = await cookieOf('ana@demo.com');
    expect((await req('POST', '/api/me/team', { body: { team: 'demo/spain' }, cookie })).status).toBe(200);
    const r = await req('POST', '/api/dashboards/guarded/links', { body: { expires_days: null }, cookie });
    expect(r).toMatchObject({ status: 400, json: { code: 'share.expiry' } });
  });

  it('tells a window that shows another team instead of acting on the active one', async () => {
    const cookie = await cookieOf('ana@demo.com');
    const active = (await req('GET', '/api/me', { cookie })).json.active_team as string;
    expect((await req('GET', '/api/dashboards', { cookie, headers: { 'x-team': active } })).status).toBe(200);
    const other = active === 'demo/spain' ? 'demo/colombia' : 'demo/spain';
    expect(await req('GET', '/api/dashboards', { cookie, headers: { 'x-team': other } })).toMatchObject({ status: 409, json: { code: 'team.changed' } });
    // Reading who you are works whatever the window shows, and so does what is the person's own.
    expect((await req('GET', '/api/me', { cookie, headers: { 'x-team': other } })).status).toBe(200);
    expect((await req('GET', '/api/me/sessions', { cookie, headers: { 'x-team': other } })).status).toBe(200);
    // Their applications and deliveries are the active team's: a window showing another team is told.
    for (const path of ['/api/me/apps', '/api/me/subscriptions']) {
      expect(await req('GET', path, { cookie, headers: { 'x-team': other } })).toMatchObject({ status: 409, json: { code: 'team.changed' } });
      expect((await req('GET', path, { cookie, headers: { 'x-team': active } })).status).toBe(200);
    }
    expect((await req('DELETE', '/api/me/apps/crm', { cookie, headers: { 'x-team': other } })).status).toBe(409);
    // A file the browser downloads from a link names the team in its address instead, on a read only.
    expect(await req('GET', `/api/dashboards?in_team=${encodeURIComponent(other)}`, { cookie })).toMatchObject({ status: 409, json: { code: 'team.changed' } });
    expect((await req('GET', `/api/dashboards?in_team=${encodeURIComponent(active)}`, { cookie })).status).toBe(200);
    expect((await req('POST', `/api/dashboards/nothing/duplicate?in_team=${encodeURIComponent(other)}`, { cookie })).status).not.toBe(409);
  });

  it('does not send a stored password to a new address', async () => {
    const cookie = await cookieOf('ana@demo.com');
    const check = await req('POST', '/api/admin/teams/demo/spain/connections/check', { body: { name: 'replica', url: 'http://elsewhere.example:8123' }, cookie });
    expect(check).toMatchObject({ status: 400, json: { code: 'connection.password_again' } });
    const patch = await req('PATCH', '/api/admin/teams/demo/spain/connections/replica', { body: { url: 'http://elsewhere.example:8123' }, cookie });
    expect(patch).toMatchObject({ status: 400, json: { code: 'connection.password_again' } });
    expect(world.calls.some((c) => c.password === 'secret-spain' && c.sql.includes('elsewhere'))).toBe(false);
    // The same address still works with the stored password.
    expect((await req('POST', '/api/admin/teams/demo/spain/connections/check', { body: { name: 'replica' }, cookie })).status).toBe(200);
    // Link-local addresses (cloud metadata) are refused.
    const meta = await req('POST', '/api/admin/teams/demo/spain/connections/check', { body: { url: 'http://169.254.169.254', username: 'x', password: 'y' }, cookie });
    expect(meta).toMatchObject({ status: 400, json: { code: 'connection.url_reserved' } });
  });

  it('checks a saved connection’s address again when it is tested', async () => {
    const cookie = await cookieOf('ana@demo.com');
    const where = "name = 'replica' AND team_id = (SELECT t.id FROM teams t JOIN organizations o ON o.id = t.organization_id WHERE o.slug = 'demo' AND t.slug = 'spain')";
    const [saved] = await world.db.query<{ settings: Record<string, unknown> }>(`SELECT settings FROM connections WHERE ${where}`);
    // Saved before link-local addresses were refused, say.
    await world.db.query(`UPDATE connections SET settings = $1 WHERE ${where}`, [JSON.stringify({ ...saved!.settings, url: 'http://169.254.169.254:8123' })]);
    try {
      const before = world.calls.length;
      const r = await req('POST', '/api/admin/teams/demo/spain/connections/replica/test', { cookie });
      expect(r).toMatchObject({ status: 400, json: { code: 'connection.url_reserved' } });
      expect(world.calls.length).toBe(before);
    } finally {
      await world.db.query(`UPDATE connections SET settings = $1 WHERE ${where}`, [JSON.stringify(saved!.settings)]);
    }
  });

  it('sets up a first organization and team in one step, whatever the team is called', async () => {
    await createUser(world.db, { email: 'founder@demo.com', name: 'Founder' });
    await setPassword(world.db, { email: 'founder@demo.com', password: PASSWORD });
    await world.db.query("UPDATE users SET is_admin = true WHERE email = 'founder@demo.com'");
    const cookie = await cookieOf('founder@demo.com');
    // A refused team (no name) leaves no organization behind.
    expect((await req('POST', '/api/setup', { body: { organization: 'Founded', team: '' }, cookie })).status).toBe(400);
    expect((await world.db.query("SELECT 1 FROM organizations WHERE name = 'Founded'")).length).toBe(0);
    const r = await req('POST', '/api/setup', { body: { organization: 'Founded', team: 'Продажи' }, cookie });
    expect(r.status).toBe(200);
    expect(r.json.team).toMatch(/^founded\/team-[0-9a-f]{6}$/);
  });
});

describe('downloads and files', () => {
  it('keeps column headers from running as formulas', () => {
    const csv = toCsv([{ name: '=HYPERLINK("https://x.example")' }, { name: 'sales' }], [[1, 2]], 'en-US');
    expect(csv.split('\r\n')[0]).toBe(`﻿"'=HYPERLINK(""https://x.example"")",sales`);
  });

  it('sends text files compressed and lets the browser revalidate them', async () => {
    const full = await app.request(`${ORIGIN}/static/vendor/echarts.min.js`, { headers: { host: 'localhost', 'accept-encoding': 'gzip, br' } });
    expect(full.status).toBe(200);
    expect(full.headers.get('content-encoding')).toBe('br');
    const etag = full.headers.get('etag')!;
    const compressed = (await full.arrayBuffer()).byteLength;
    expect(compressed).toBeLessThan(500_000);
    const again = await app.request(`${ORIGIN}/static/vendor/echarts.min.js`, { headers: { host: 'localhost', 'if-none-match': etag } });
    expect(again.status).toBe(304);
    const plain = await app.request(`${ORIGIN}/plugins/core/index.js`, { headers: { host: 'localhost' } });
    expect(plain.headers.get('content-encoding')).toBeNull();
  });

  it('serves only script, style, data, font and image files from plugins, and no page for missing files', async () => {
    expect((await req('GET', '/plugins/core/plugin.json')).status).toBe(200);
    expect((await req('GET', '/plugins/core/README.md')).status).toBe(404);
    expect((await req('GET', '/robots.txt')).status).toBe(404);
    expect((await req('GET', '/icon-1024.png')).status).toBe(404);
  });

  // The icons are in the built web app (pnpm build:web copies web/public).
  it.runIf(existsSync(join(WEB_DIR, 'favicon.ico')))('serves the icons and the manifest at the root, cached for a day', async () => {
    for (const [path, type] of [
      ['/favicon.ico', 'image/x-icon'],
      ['/favicon.svg', 'image/svg+xml'],
      ['/apple-touch-icon.png', 'image/png'],
      ['/manifest.webmanifest', 'application/manifest+json'],
      ['/theme.js', 'text/javascript'],
    ] as const) {
      const res = await app.request(`${ORIGIN}${path}`, { headers: { host: 'localhost' } });
      expect(res.status, path).toBe(200);
      expect(res.headers.get('content-type'), path).toContain(type);
      expect(res.headers.get('cache-control'), path).toBe('public, max-age=86400');
    }
    const manifest = (await (await app.request(`${ORIGIN}/manifest.webmanifest`, { headers: { host: 'localhost' } })).json()) as { name: string; icons: { src: string }[] };
    expect(manifest.name).toBe('Statzy');
    for (const icon of manifest.icons) expect((await app.request(`${ORIGIN}${icon.src}`, { headers: { host: 'localhost' } })).status, icon.src).toBe(200);
  });

  it('reports the database in the health check, and not which version runs', async () => {
    const health = await req('GET', '/health');
    expect(health).toMatchObject({ status: 200 });
    expect(health.json).toEqual({ ok: true, database: true });
  });

  it('keeps the web API out of caches, and sends the app with the features it refuses', async () => {
    const me = await app.request(`${ORIGIN}/api/me`, { headers: { host: 'localhost' } });
    expect(me.headers.get('cache-control')).toBe('no-store');
    expect(me.headers.get('x-content-type-options')).toBe('nosniff');
    // An answer that says how it is cached keeps its own word.
    const auth = await app.request(`${ORIGIN}/api/auth/sso/saml/metadata`, { headers: { host: 'localhost' } });
    expect(auth.headers.get('cache-control')).toBe('public, max-age=3600');
    const frame = await app.request(`${ORIGIN}/frame`, { headers: { host: 'localhost' } });
    expect(frame.headers.get('permissions-policy')).toContain('camera=()');
    if (existsSync(join(WEB_DIR, 'index.html'))) {
      const page = await app.request(`${ORIGIN}/dashboards`, { headers: { host: 'localhost' } });
      expect(page.headers.get('permissions-policy')).toContain('microphone=()');
      expect(page.headers.get('cross-origin-opener-policy')).toBe('same-origin');
      // Scripts only from the built app: never what people wrote, though it is served from this origin too.
      const scripts = (csp: string | null) => /script-src ([^;]*)/.exec(csp ?? '')?.[1];
      expect(scripts(page.headers.get('content-security-policy'))).toContain('http://localhost/assets/ http://localhost/theme.js');
      expect(scripts(page.headers.get('content-security-policy'))).not.toContain("'self'");
      // Behind a proxy: the address the browser uses too.
      const proxied = createApp({ ...world.services, publicUrl: 'https://dash.example.com' }, { host: '127.0.0.1', locale: 'en-US' }).app;
      const behind = await proxied.request('http://localhost/dashboards', { headers: { host: 'localhost' } });
      expect(scripts(behind.headers.get('content-security-policy'))).toBe(
        'http://localhost/assets/ http://localhost/theme.js https://dash.example.com/assets/ https://dash.example.com/theme.js',
      );
    }
    expect(appCsp(['https://dash.example.com', 'https://dash.example.com'], 'https://intranet.example')).toMatch(
      /script-src https:\/\/dash\.example\.com\/assets\/ https:\/\/dash\.example\.com\/theme\.js;.*frame-ancestors https:\/\/intranet\.example$/,
    );
    // Plain http: no HSTS, which only an https address may ask for.
    expect(me.headers.get('strict-transport-security')).toBeNull();
  });

  it('lets the frame load its files from the public address too, behind a proxy that does not pass it', async () => {
    // The request comes to http://localhost; the public address is http://127.0.0.1:4000.
    const csp = (await req('GET', '/frame?plugins=core')).headers.get('content-security-policy')!;
    expect(csp).toContain('http://localhost/static/frame/frame.js');
    expect(csp).toContain('http://127.0.0.1:4000/static/frame/frame.js');
    expect(csp).toContain("style-src 'unsafe-inline' http://localhost http://127.0.0.1:4000");
    expect(csp).toContain('font-src http://localhost http://127.0.0.1:4000');
  });

  it('asks browsers to keep to https when the platform is served over it', async () => {
    const secure = createApp({ ...world.services, publicUrl: 'https://dash.example.com' }, { host: '127.0.0.1', locale: 'en-US' }).app;
    const res = await secure.request(`${ORIGIN}/health`, { headers: { host: 'localhost' } });
    expect(res.headers.get('strict-transport-security')).toBe('max-age=31536000');
  });
});

describe('start-up and upkeep', () => {
  it('normalises the locale, and refuses one that is not a language tag', () => {
    expect(loadConfig({ SECRET_KEY: KEY, LOCALE: 'es_ES' }).locale).toBe('es-ES');
    expect(() => loadConfig({ SECRET_KEY: KEY, LOCALE: 'not a locale!' })).toThrow(/LOCALE/);
    expect(loadConfig({ SECRET_KEY: KEY, PORT: '' }).port).toBe(4000);
    expect(() => loadConfig({ SECRET_KEY: KEY, SMTP_URL: 'smtps://u:pa#ss@mail.example.com:465', MAIL_FROM: 'a@b.c' })).toThrow(/percent-encoded/);
  });

  it('describes a failed connection without repeating what the other end said', () => {
    expect(connectionProblem(new Error('connect ECONNREFUSED 10.0.0.5:8123')).code).toBe('connection.refused');
    expect(connectionProblem(new Error('<html><body>internal admin page secret=42</body></html>'))).toMatchObject({ code: 'connection.failed' });
    expect(connectionProblem(new Error('<html>secret=42</html>')).text).not.toContain('secret');
  });

  it('runs migrations twice without harm, and refuses a database from a newer version', async () => {
    await migrate(world.db);
    await world.db.query('INSERT INTO schema_migrations (version) VALUES ($1)', [SCHEMA_VERSION + 1]);
    await expect(migrate(world.db)).rejects.toThrow(/newer version/);
    await world.db.query('DELETE FROM schema_migrations WHERE version = $1', [SCHEMA_VERSION + 1]);
  });

  it('deletes ended sessions and old query logs', async () => {
    const user = (await world.db.query<{ id: string }>("SELECT id FROM users WHERE email = 'ana@demo.com'"))[0]!;
    await world.db.query(`INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (gen_random_uuid(), $1, 'old', now() - interval '1 day')`, [user.id]);
    const team = (await world.db.query<{ id: string }>("SELECT id FROM teams WHERE slug = 'spain'"))[0]!;
    await world.db.query(`INSERT INTO query_log (team_id, source, sql, created_at) VALUES ($1, 'test', 'SELECT 1', now() - interval '200 days')`, [team.id]);
    const swept = await sweep(world.db);
    expect(swept.sessions).toBeGreaterThanOrEqual(1);
    expect(swept.query_log).toBeGreaterThanOrEqual(1);
  });
});
