import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import type { ConnectionRow } from '../src/admin.js';
import { ConnectorPool } from '../src/connectors/pool.js';
import type { Connector } from '../src/connectors/types.js';
import { SecretBox } from '../src/crypto.js';

/**
 * The live connectors the pool keeps: one per connection and credential,
 * built again when the connection changes, let go of when it is deleted or an
 * area's access to it changes, and closed only once what they may still be
 * running has reached its time limit.
 */

const box = new SecretBox(randomBytes(32));
let closed: string[] = [];
let built = 0;

const factory = (settings: { username: string }) => {
  const name = `${settings.username}#${++built}`;
  return { close: async () => void closed.push(name) } as unknown as Connector;
};

const row = (over: Partial<ConnectionRow> = {}): ConnectionRow => ({
  id: 'c1',
  team_id: 't1',
  name: 'replica',
  kind: 'fake',
  settings: { url: 'http://db', username: 'team', timeoutMs: 10_000, maxRows: 100, maxConcurrent: 2 },
  secret: box.seal('x'),
  databases: ['sales'],
  updated_at: new Date('2026-01-01'),
  ...over,
});
const access = (id: string) => ({ id, username: `area-${id}`, secret: box.seal('y'), stamp: 's' });

afterEach(() => {
  vi.useRealTimers();
  closed = [];
  built = 0;
});

describe('the connector pool', () => {
  it('closes a replaced connector only once the queries it may be running have timed out', async () => {
    vi.useFakeTimers();
    const pool = new ConnectorPool({ fake: factory as never }, box);
    const first = pool.get(row());
    expect(pool.get(row())).toBe(first);
    pool.get(row({ updated_at: new Date('2026-02-01') }));
    // Its wait for a turn (one time limit), two statements, and their grace.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(closed).toEqual([]);
    await vi.advanceTimersByTimeAsync(10_001);
    expect(closed).toEqual(['team#1']);
  });

  it('says a connection’s kind is not available here when no connector runs it (its plugin is off)', () => {
    const pool = new ConnectorPool({ fake: factory as never }, box);
    expect(() => pool.get(row({ kind: 'oracle' }))).toThrow(expect.objectContaining({ code: 'connection.kind_unavailable', params: { p1: 'oracle' } }));
    expect(() => pool.probe('oracle', row().settings, 'x')).toThrow(expect.objectContaining({ code: 'connection.kind_unavailable' }));
  });

  it('lets go of a connection’s connectors, the team’s and its areas’, when told', async () => {
    vi.useFakeTimers();
    const pool = new ConnectorPool({ fake: factory as never }, box);
    pool.get(row());
    pool.get(row(), access('a1'));
    pool.get(row({ id: 'c2' }));
    pool.forget('c1');
    await vi.advanceTimersByTimeAsync(40_001);
    expect(closed.sort()).toEqual(['area-a1#2', 'team#1']);
    // The next query builds its connector again; the other connection's is untouched.
    pool.get(row());
    expect(built).toBe(4);
    await pool.closeAll();
    expect(closed.sort()).toEqual(['area-a1#2', 'team#1', 'team#3', 'team#4']);
  });

  it('closes everything at once when the server stops, those waiting to close too', async () => {
    const pool = new ConnectorPool({ fake: factory as never }, box);
    pool.get(row());
    pool.get(row({ updated_at: new Date('2026-02-01') }));
    await pool.closeAll();
    expect(closed.sort()).toEqual(['team#1', 'team#2']);
  });
});
