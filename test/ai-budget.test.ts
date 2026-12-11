import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addOrganizationAdmin } from '../src/access.js';
import { setMember } from '../src/admin.js';
import { authenticate, type Principal } from '../src/auth.js';
import { sendBudgetAlerts } from '../src/ai/budget.js';
import { saveAiSettings } from '../src/ai/registry.js';
import { recordUsage, setTeamAiLimit } from '../src/ai/settings.js';
import type { MailMessage } from '../src/mail.js';
import { buildWorld, type World } from './helpers.js';

/**
 * A team that used 80 % or all of the month's assistant budget: the
 * organization's admins and the team's leads are told, once per level, month
 * and limit.
 */

let world: World;
let ana: Principal;
let eva: Principal;
const sent: MailMessage[] = [];
const mailer = {
  send: async (m: MailMessage) => {
    sent.push(m);
  },
};
const services = () => ({ db: world.db, timeZone: 'UTC', publicUrl: 'https://dashboards.example.com/', locale: 'en-US' });
const spend = (who: Principal, usd: number) =>
  recordUsage(world.db, {
    organizationId: who.organizationId,
    teamId: who.teamId,
    userId: who.userId,
    conversationId: null,
    model: 'claude-opus-5-5',
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, usd },
  });
const alert = async () => {
  sent.length = 0;
  await sendBudgetAlerts(services(), mailer);
  return [...sent];
};

beforeAll(async () => {
  world = await buildWorld();
  ana = (await authenticate(world.db, world.tokens.anaSpain))!;
  eva = (await authenticate(world.db, world.tokens.evaColombia))!;
  await addOrganizationAdmin(world.db, { organization: 'demo', email: 'ana@demo.com' });
  await setMember(world.db, { team: 'demo/spain', email: 'luis@demo.com', role: 'lead' });
  await setMember(world.db, { team: 'demo/colombia', email: 'eva@demo.com', role: 'lead' });
});

afterAll(async () => {
  await world?.db.close();
});

describe('budget warnings', () => {
  it('say nothing while the organization has no assistant', async () => {
    await spend(ana, 100);
    expect(await alert()).toEqual([]);
    await world.db.query('DELETE FROM ai_usage');
    await saveAiSettings(world.db, world.services.pool.box, { organizationId: ana.organizationId, userId: ana.userId, apiKey: 'sk-ant-test-0123456789abcdef' });
  });

  it("tell the admins and the team's leads at 80 %, once, and again when all of it is spent", async () => {
    await setTeamAiLimit(world.db, ana.teamId, 10);
    await spend(ana, 7);
    expect(await alert()).toEqual([]);
    await spend(ana, 1.5);
    const first = await alert();
    expect(first.map((m) => m.to).sort()).toEqual(['ana@demo.com', 'luis@demo.com']);
    expect(first[0]!.subject).toBe("Spain has used 80 % of this month's assistant budget");
    const toAna = first.find((m) => m.to === 'ana@demo.com')!;
    expect(toAna.text).toContain('The Spain team of Demo Company has spent $8.50 of its $10.00 assistant budget this month.');
    // An admin gets the link to raise it; a lead who is not one is told who can.
    expect(toAna.text).toContain('https://dashboards.example.com/admin/o/demo?tab=assistant');
    const toLuis = first.find((m) => m.to === 'luis@demo.com')!;
    expect(toLuis.text).not.toContain('https://');
    expect(toLuis.text).toContain('An organization admin can raise it.');
    expect(await alert()).toEqual([]);
    await spend(ana, 2);
    const second = await alert();
    expect(second).toHaveLength(2);
    expect(second[0]!.subject).toContain('100 %');
    expect(second[0]!.text).toContain('no longer answers the team');
    expect(await alert()).toEqual([]);
  });

  it('warn once for a team that passes both at the same time, in the language each person chose', async () => {
    await world.db.query("UPDATE users SET language = 'es' WHERE email = 'ana@demo.com'");
    await spend(eva, 60);
    const mails = await alert();
    // Colombia's lead (eva) and the organization's admin (ana).
    expect(mails.map((m) => m.to).sort()).toEqual(['ana@demo.com', 'eva@demo.com']);
    expect(mails.every((m) => m.subject.includes('100 %'))).toBe(true);
    expect(mails.find((m) => m.to === 'ana@demo.com')!.subject).toBe('Colombia ha usado el 100 % del presupuesto del asistente de este mes');
    expect(await alert()).toEqual([]);
  });

  it('try again at the next check when no mail could be sent', async () => {
    // Spain has spent $10.50: 88 % of a new limit of $12.
    await setTeamAiLimit(world.db, ana.teamId, 12);
    const failing = { send: async () => Promise.reject(new Error('The mail server is down')) };
    await sendBudgetAlerts(services(), failing);
    const mails = await alert();
    expect(mails).toHaveLength(2);
    expect(mails.every((m) => m.subject.includes('80 %'))).toBe(true);
    expect(await alert()).toEqual([]);
    await setTeamAiLimit(world.db, ana.teamId, 10);
  });

  it('warn again after the limit is raised and the new one is nearly spent', async () => {
    await setTeamAiLimit(world.db, ana.teamId, 20);
    expect(await alert()).toEqual([]);
    await spend(ana, 6);
    const mails = await alert();
    expect(mails).toHaveLength(2);
    expect(mails.every((m) => m.subject.includes('80 %'))).toBe(true);
  });
});
