import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lockEmbedded } from '../src/runtime.js';

/** The embedded database opens in one process at a time: its lock file is taken in one step and given back only by its holder. */

const dirs: string[] = [];
const folder = () => {
  const dir = mkdtempSync(join(tmpdir(), 'statzy-lock-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('the embedded database lock', () => {
  it('is refused while another live process holds it', () => {
    const dir = folder();
    // The process that started the tests is alive and is not this one.
    writeFileSync(join(dir, 'pg.lock'), String(process.ppid));
    expect(() => lockEmbedded(dir)).toThrow(new RegExp(`open in another process \\(pid ${process.ppid}\\)`));
    expect(readFileSync(join(dir, 'pg.lock'), 'utf8')).toBe(String(process.ppid));
  });

  it('is taken over from a process that is gone', () => {
    const dir = folder();
    writeFileSync(join(dir, 'pg.lock'), '2147483646');
    const unlock = lockEmbedded(dir);
    expect(readFileSync(join(dir, 'pg.lock'), 'utf8')).toBe(String(process.pid));
    unlock();
    expect(existsSync(join(dir, 'pg.lock'))).toBe(false);
  });

  it('is removed on close only while it still names this process', () => {
    const dir = folder();
    const unlock = lockEmbedded(dir);
    // Another process took it over meanwhile (this one was thought gone).
    writeFileSync(join(dir, 'pg.lock'), String(process.ppid));
    unlock();
    expect(readFileSync(join(dir, 'pg.lock'), 'utf8')).toBe(String(process.ppid));
  });
});
