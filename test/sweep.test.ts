import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { sweep } from '../src/housekeeping.js';
import { metrics } from '../src/metrics.js';
import { buildWorld, type World } from './helpers.js';

/** The hourly housekeeping: each table on its own, so one that fails never stops the rest (retention above all). */

let world: World;
beforeAll(async () => {
  world = await buildWorld();
});
afterAll(async () => {
  await world?.db.close();
});

describe('the housekeeping', () => {
  it('goes on past a step that fails, logs it and counts it', async () => {
    const { db } = world;
    // A notification past the 90 days the bell keeps: deleted by one of the last steps, after the one that fails.
    await db.query(
      `INSERT INTO notifications (id, user_id, team_id, kind, created_at)
       SELECT gen_random_uuid(), u.id, t.id, 'test', now() - interval '91 days' FROM users u, teams t WHERE u.email = 'ana@demo.com' LIMIT 1`,
    );
    await db.query('ALTER TABLE password_resets RENAME TO password_resets_away');
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const before = metrics.housekeepingFailures.value({ table: 'password_resets' });
    try {
      const deleted = await sweep(db);
      expect(deleted).toMatchObject({ password_resets: 0, notifications: 1 });
      expect(metrics.housekeepingFailures.value({ table: 'password_resets' })).toBe(before + 1);
      expect(errors.mock.calls.flat().join(' ')).toMatch(/\[housekeeping\] A clean-up step failed \(table=password_resets error=/);
    } finally {
      errors.mockRestore();
      await db.query('ALTER TABLE password_resets_away RENAME TO password_resets');
    }
  });
});
