import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { loadDotEnv } from '../src/config.js';
import { configureLog, log, logSettingsFrom, requestIdFrom, withLogContext } from '../src/log.js';
import { buildWorld } from './helpers.js';

/** The server's log: one line per event, with the request it belongs to, as text or as JSON. */

afterEach(() => {
  configureLog({ format: 'text', level: 'info' });
  vi.restoreAllMocks();
});

describe('the log', () => {
  it('writes readable lines by default and JSON lines on request, each with its request', () => {
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((l: string) => void lines.push(l));
    vi.spyOn(console, 'error').mockImplementation((l: string) => void lines.push(l));
    withLogContext({ requestId: 'req-12345678', userId: 'u1' }, () => log.info('extracts', 'ran', { rows: 3 }));
    expect(lines[0]).toBe('[extracts] ran (request=req-12345678 user=u1 rows=3)');
    configureLog({ format: 'json' });
    log.error('api', 'failed', new Error('boom'), { status: 500 });
    const line = JSON.parse(lines[1]!) as Record<string, unknown>;
    expect(line).toMatchObject({ level: 'error', scope: 'api', message: 'failed', status: 500, error: 'boom' });
    expect(typeof line['time']).toBe('string');
    configureLog({ level: 'warn' });
    log.info('extracts', 'hidden');
    expect(lines).toHaveLength(2);
  });

  it('takes LOG_FORMAT and LOG_LEVEL from a .env file too, which loads after the log', () => {
    expect(logSettingsFrom({ LOG_FORMAT: 'json', LOG_LEVEL: 'warn' })).toEqual({ format: 'json', level: 'warn' });
    expect(logSettingsFrom({ LOG_FORMAT: 'xml', LOG_LEVEL: 'loud' })).toEqual({});
    const before = { format: process.env['LOG_FORMAT'], level: process.env['LOG_LEVEL'] };
    delete process.env['LOG_FORMAT'];
    delete process.env['LOG_LEVEL'];
    const dir = mkdtempSync(join(tmpdir(), 'statzy-env-'));
    try {
      writeFileSync(join(dir, '.env'), 'LOG_FORMAT=json\nLOG_LEVEL=warn\n');
      loadDotEnv(join(dir, '.env'));
      const lines: string[] = [];
      vi.spyOn(console, 'log').mockImplementation((l: string) => void lines.push(l));
      vi.spyOn(console, 'warn').mockImplementation((l: string) => void lines.push(l));
      log.info('start', 'hidden');
      log.warn('start', 'shown');
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines[0]!)).toMatchObject({ level: 'warn', scope: 'start', message: 'shown' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
      for (const [name, value] of [['LOG_FORMAT', before.format], ['LOG_LEVEL', before.level]] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });

  it("takes a proxy's request id only when the proxy is trusted and the id is a plain token", () => {
    expect(requestIdFrom('abc12345-xyz', true)).toBe('abc12345-xyz');
    expect(requestIdFrom('abc12345-xyz', false)).not.toBe('abc12345-xyz');
    expect(requestIdFrom('<script>alert(1)</script>', true)).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe('a request', () => {
  it('says its id, and the server says whether it is ready', async () => {
    const world = await buildWorld();
    const app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US' }).app as unknown as Hono;
    const ok = await app.request('http://127.0.0.1/health', { headers: { host: '127.0.0.1' } });
    expect(ok.headers.get('x-request-id')).toMatch(/^[0-9a-f]{16}$/);
    const ready = await app.request('http://127.0.0.1/health/ready', { headers: { host: '127.0.0.1' } });
    expect(await ready.json()).toMatchObject({ ok: true, database: true, jobs: true });
    await world.db.close();
  });
});
