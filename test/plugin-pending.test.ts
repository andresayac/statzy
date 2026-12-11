import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

/** A new version of an installed plugin takes its place at the next start, or the one before stays. */

// A folder that cannot be moved (a file held open, a full disk): renaming the new version fails while this is on.
const failing = vi.hoisted(() => ({ on: false }));
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  const renameSync: typeof fs.renameSync = (from, to) => {
    if (failing.on && String(from).includes('.next-')) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
    fs.renameSync(from, to);
  };
  return { ...fs, renameSync, default: { ...fs, renameSync } };
});

const { applyPendingPlugins } = await import('../src/plugin-gallery.js');

const dir = mkdtempSync(join(tmpdir(), 'plugins-pending-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const version = (folder: string, v: string) => {
  mkdirSync(join(dir, folder), { recursive: true });
  writeFileSync(join(dir, folder, 'index.js'), v);
};

describe('a new version waiting for the next start', () => {
  it('keeps the version that was there when the new one cannot take its place, and takes it at the next start', () => {
    version('dials', '1.0.0');
    version('.next-dials', '1.1.0');
    failing.on = true;
    applyPendingPlugins(dir);
    failing.on = false;
    expect(readFileSync(join(dir, 'dials', 'index.js'), 'utf8')).toBe('1.0.0');
    expect(existsSync(join(dir, '.next-dials'))).toBe(true);
    expect(readdirSync(dir).filter((n) => n.startsWith('.old-'))).toEqual([]);
    applyPendingPlugins(dir);
    expect(readFileSync(join(dir, 'dials', 'index.js'), 'utf8')).toBe('1.1.0');
    expect(readdirSync(dir)).toEqual(['dials']);
  });
});
