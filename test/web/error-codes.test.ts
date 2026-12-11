import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { errorsEs } from '../../web/src/locales/es';
import { errorsFr } from '../../web/src/locales/fr';
import { errorsPt } from '../../web/src/locales/pt';

/**
 * The server's error codes and the web app's translations of them: a code a
 * person can meet must be in every catalog, or the web app shows the English
 * text to someone who reads Spanish, Portuguese or French.
 */

/** Codes only the assistant or the command line ever read: their English message is the one meant. */
const NOT_FOR_PEOPLE = new Set(['picture.no_browser', 'picture.no_block', 'picture.other_tab', 'picture.no_tab', 'picture.failed', 'picture.too_many']);

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? sources(p) : p.endsWith('.ts') ? [p] : [];
  });
}

/** Every code written as a literal: the one after a UserError's kind, `code: '…'` in an answer, and a Refusal's. */
function serverCodes(): Map<string, string> {
  const codes = new Map<string, string>();
  for (const file of sources('src')) {
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/'(?:invalid|forbidden|not_found)',\s*'([a-z_]+(?:\.[a-z0-9_]+)+)'/g)) codes.set(m[1]!, file);
    for (const m of text.matchAll(/\bcode:\s*'([a-z_]+(?:\.[a-z0-9_]+)+)'/g)) codes.set(m[1]!, file);
    for (const m of text.matchAll(/new Refusal\(\d+,\s*'[^']*',\s*'([a-z_]+(?:\.[a-z0-9_]+)+)'/g)) codes.set(m[1]!, file);
  }
  return codes;
}

/** Answers of the web API's routes written as { error: '…' } without a code: the web app could only show the English. */
function uncoded(): string[] {
  return sources(join('src', 'http'))
    // The database agents' answers go to a program, not a person.
    .filter((file) => !file.endsWith('agent.ts'))
    .flatMap((file) =>
      readFileSync(file, 'utf8')
        .split('\n')
        .flatMap((line, i) => (/json\(\{ error: /.test(line) && !/\bcode:/.test(line) ? [`${file}:${i + 1}`] : [])),
    );
}

/** A person's mistake thrown with its kind and no code: the web app could only show the English. */
function kindWithoutCode(): string[] {
  return sources('src').flatMap((file) =>
    [...readFileSync(file, 'utf8').matchAll(/new UserError\([^;]*?, '(?:invalid|forbidden|not_found)'\)/g)].map((m) => `${file}: ${m[0].slice(0, 80)}`),
  );
}

describe('error codes', () => {
  const codes = serverCodes();

  it('come with every mistake thrown with its kind', () => {
    expect(kindWithoutCode()).toEqual([]);
  });

  it('come with every refusal a route answers itself', () => {
    expect(uncoded()).toEqual([]);
  });

  it('are found in the server code', () => {
    expect(codes.size).toBeGreaterThan(300);
  });

  for (const [language, catalog] of [
    ['Spanish', errorsEs],
    ['Portuguese', errorsPt],
    ['French', errorsFr],
  ] as const) {
    it(`a person can meet are all translated into ${language}`, () => {
      const missing = [...codes].filter(([code]) => !NOT_FOR_PEOPLE.has(code) && !Object.hasOwn(catalog, code)).map(([code, file]) => `${code} (${file})`);
      expect(missing).toEqual([]);
    });
  }
});
