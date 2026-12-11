import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ModelCall } from '../src/ai/agent.js';
import { saveAiSettings } from '../src/ai/registry.js';
import { setTeamAiLimit } from '../src/ai/settings.js';
import { authenticate, type Principal } from '../src/auth.js';
import { Dashboards } from '../src/dashboards/service.js';
import type { Mailer, MailMessage } from '../src/mail.js';
import { numbersChecked, numbersIn } from '../src/schedules/summary.js';
import { runDueSchedules, Schedules } from '../src/schedules/service.js';
import { Workspace } from '../src/workspace.js';
import { buildWorld, DATASET, sampleDashboard, type World } from './helpers.js';
import { message } from './support/model.js';

/**
 * A delivery that starts with what changed, in words: written by the
 * assistant from the figures of the email, with every number checked against
 * them, and dropped when it brings another.
 */

let world: World;
let ana: Principal;
const outbox: MailMessage[] = [];
const mailer: Mailer = { send: async (m) => void outbox.push(m) };
/** What the scripted model answers, and what it was asked. */
let answer = '';
const asked: string[] = [];
const model = (() => async (request: { messages: { content: unknown }[] }) => {
  asked.push(JSON.stringify(request.messages));
  return message([{ type: 'text', text: answer }], 'end_turn');
}) as unknown as (apiKey: string) => ModelCall;
let id = '';
let next = '';

beforeAll(async () => {
  world = await buildWorld();
  ana = (await authenticate(world.db, world.tokens.anaSpain))!;
  await saveAiSettings(world.db, world.services.pool.box, { organizationId: ana.organizationId, userId: ana.userId, apiKey: 'sk-ant-test-0123456789abcdef' });
  await new Workspace(world.services, ana).saveDataset(DATASET);
  const boards = new Dashboards(world.services, ana);
  const saved = await boards.save({ name: 'sales', doc: sampleDashboard(), source: 'web' });
  await boards.publish('sales', 'team', saved.version);
  const made = await new Schedules(world.services, ana, mailer).create('sales', { frequency: 'daily', hour: 8, filters: { period: 'last_7_days' }, recipients: ['ana@demo.com'], summary: true });
  id = made.id;
  next = made.next_run_at!;
  expect(made.summary).toBe(true);
});

afterAll(async () => {
  await world?.db.close();
});

const run = async (days: number) => {
  outbox.length = 0;
  await runDueSchedules(world.services, mailer, new Date(new Date(next).getTime() + 60_000 + days * 86_400_000), undefined, { model });
  return outbox[0]!;
};

describe('the numbers of a summary', () => {
  it('are the figures’, as written', () => {
    const input = { title: 'Sales', periods: ['Nov 1 – 7, 2026'], figures: [{ label: 'Sales', value: '1.234 €', change: '▲ 12,5% vs previous period' }] };
    expect(numbersIn('Sales were 1.234 € this week, up 12,5%.')).toEqual(['1.234 €', '12,5%']);
    expect(numbersChecked('Sales were 1.234 € this week, up 12,5%.', input)).toBe(true);
    expect(numbersChecked('Sales were 1.235 € this week.', input)).toBe(false);
    // A sum worked out by the model is not a figure.
    expect(numbersChecked('Together they make 2.468 €.', input)).toBe(false);
    expect(numbersChecked('Both figures went up.', input)).toBe(true);
  });

  it('keep their signs, units and groups, and a digit alone only without them', () => {
    const input = {
      title: 'Ventes',
      periods: ['1 – 7 nov. 2026'],
      figures: [
        { label: 'Ventes', value: '1\u202f234\u00a0€', change: '▲ 12,5\u00a0% vs période précédente' },
        { label: 'Taux', value: '9,8\u00a0%', change: '▲ 1,3 pts vs période précédente' },
      ],
    };
    // French groups thousands with a narrow no-break space: the figure is one number, written with any space.
    expect(numbersIn('Les ventes atteignent 1\u202f234 €.')).toEqual(['1 234 €']);
    expect(numbersChecked('Les ventes atteignent 1 234 €, en hausse de 12,5 %.', input)).toBe(true);
    expect(numbersChecked('Les ventes atteignent 234 €.', input)).toBe(false);
    // Its sign, when written, is the figure's; its unit too.
    expect(numbersChecked('Les ventes progressent de +12,5 %.', input)).toBe(true);
    expect(numbersChecked('Les ventes reculent de -12,5 %.', input)).toBe(false);
    expect(numbersChecked('Les ventes reculent de \u221212,5 %.', input)).toBe(false);
    expect(numbersChecked('Les ventes atteignent 12,5 €.', input)).toBe(false);
    // Points however written.
    expect(numbersChecked('Le taux gagne 1,3 p. p.', input)).toBe(true);
    expect(numbersChecked('Le taux gagne 1,3 %.', input)).toBe(false);
    // A digit alone is a count; with a unit it is a figure.
    expect(numbersChecked('Les 2 chiffres montent.', input)).toBe(true);
    expect(numbersChecked('Le taux gagne 7 %.', input)).toBe(false);
    expect(numbersChecked('Les ventes font 3M.', input)).toBe(false);
  });
});

describe('a delivery with a summary', () => {
  it('starts with it, marked as the assistant’s, when every number is one of its figures', async () => {
    answer = 'Sales stood at 210 over the last 7 days.';
    const mail = await run(0);
    expect(mail.text).toContain('Sales stood at 210 over the last 7 days.\nWritten by the assistant from the figures below.');
    expect(mail.html).toContain('Sales stood at 210 over the last 7 days.');
    // It was given what the email holds: the title, the period and the figures, nothing else.
    expect(asked.at(-1)).toContain('Sales: 210');
    const [usage] = await world.db.query<{ purpose: string }>('SELECT purpose FROM ai_usage ORDER BY created_at DESC LIMIT 1');
    expect(usage!.purpose).toBe('scheduled');
  });

  it('goes without it when it writes a number the figures do not hold, or the team’s budget is spent', async () => {
    answer = 'Sales grew to 9999, a record.';
    const invented = await run(1);
    expect(invented.text).not.toContain('9999');
    expect(invented.text).not.toContain('Written by the assistant');
    expect(invented.text).toContain('Sales: 210');
    await setTeamAiLimit(world.db, ana.teamId, 0);
    answer = 'Sales stood at 210.';
    const asks = asked.length;
    const spent = await run(2);
    expect(asked.length).toBe(asks);
    expect(spent.text).not.toContain('Written by the assistant');
    const [row] = await world.db.query<{ last_status: string }>('SELECT last_status FROM dashboard_schedules WHERE id = $1', [id]);
    expect(row!.last_status).toBe('sent');
  });

  it('is written in the languages its readers read: the team’s only when someone or a channel reads it', async () => {
    await setTeamAiLimit(world.db, ana.teamId, null);
    await world.db.query("UPDATE users SET language = 'es' WHERE email = 'ana@demo.com'");
    try {
      answer = 'Las ventas fueron 210.';
      const asks = asked.length;
      const mail = await run(3);
      // One paid call, in Spanish: nobody reads the team's English.
      expect(asked.length - asks).toBe(1);
      expect(mail.text).toContain('Las ventas fueron 210.');
    } finally {
      await world.db.query("UPDATE users SET language = NULL WHERE email = 'ana@demo.com'");
    }
  });
});
