import { audit } from '../../audit.js';
import type { Principal } from '../../auth.js';
import { Schedules } from '../../schedules/service.js';
import { Investigations } from '../../investigations/service.js';
import { body, type ApiApp } from '../kit.js';
import type { RouteContext } from './context.js';

/** What a delivery says in the activity log: when it goes, to how many, with which filters. */
export const scheduleDetails = (s: {
  frequency: string;
  weekday: number | null;
  month_day: number | null;
  hour: number;
  filters: unknown;
  recipients: unknown[];
  outside: { email: string }[];
  attach_pdf: boolean;
  attach_csv: boolean;
  data_format: string;
  paused: boolean;
  condition: unknown;
}) => ({
  frequency: s.frequency,
  ...(s.weekday ? { weekday: s.weekday } : {}),
  ...(s.month_day ? { month_day: s.month_day } : {}),
  hour: s.hour,
  filters: s.filters,
  recipients: s.recipients.length,
  // Addresses outside the team are named: the team's data goes to them.
  ...(s.outside.length ? { outside: s.outside.map((o) => o.email) } : {}),
  // Files with the team's data that leave the platform by email.
  ...(s.attach_pdf || s.attach_csv ? { attachments: [...(s.attach_pdf ? ['pdf'] : []), ...(s.attach_csv ? [s.data_format] : [])] } : {}),
  paused: s.paused,
  // An alert: what it checks.
  ...(s.condition ? { condition: s.condition } : {}),
});

/** What an investigation says in the activity log: what it asks, when, to how many, and when it sends. */
export const investigationDetails = (i: { question: string; alert_when: string | null; frequency: string; weekday: number | null; month_day: number | null; hour: number; recipients: unknown[]; paused: boolean; share: boolean }) => ({
  question: i.question.slice(0, 200),
  ...(i.alert_when ? { alert_when: i.alert_when } : {}),
  frequency: i.frequency,
  ...(i.weekday ? { weekday: i.weekday } : {}),
  ...(i.month_day ? { month_day: i.month_day } : {}),
  hour: i.hour,
  recipients: i.recipients.length,
  paused: i.paused,
  // Shared with the team: everyone in it opens each answer.
  share: i.share,
});

/** Scheduled deliveries, alerts and investigations. */
export function scheduleRoutes(app: ApiApp, k: RouteContext) {
  const { services, options, db, withTeam } = k;

  const schedulesOf = (who: Principal) => new Schedules(services, who, options.mailer, options.pdf);

  const scheduleAudit = async (who: Principal, action: string, target: string, details: Record<string, unknown>) =>
    audit(db, { organizationId: who.organizationId, teamId: who.teamId, actorId: who.userId, action, target, details });

  app.get('/api/dashboards/:name/schedules', async (c) => {
    const ctx = withTeam(c);
    return c.json(await schedulesOf(ctx.session.principal!).forDashboard(c.req.param('name')));
  });

  /** While an alert is being set: the columns it may read, and its condition checked against the data now. */
  app.post('/api/dashboards/:name/schedules/check', async (c) => {
    const ctx = withTeam(c);
    return c.json(await schedulesOf(ctx.session.principal!).check(c.req.param('name'), await body(c)));
  });

  app.post('/api/dashboards/:name/schedules', async (c) => {
    const ctx = withTeam(c);
    const who = ctx.session.principal!;
    const created = await schedulesOf(who).create(c.req.param('name'), await body(c));
    await scheduleAudit(who, 'schedule.create', created.dashboard, scheduleDetails(created));
    return c.json(created, 201);
  });

  /** "Send it to me": anyone who sees the published dashboard has it sent to themselves, read as them. */
  app.get('/api/dashboards/:name/subscriptions', async (c) => {
    const ctx = withTeam(c);
    return c.json(await schedulesOf(ctx.session.principal!).personalFor(c.req.param('name')));
  });

  app.post('/api/dashboards/:name/subscriptions', async (c) => {
    const ctx = withTeam(c);
    const who = ctx.session.principal!;
    const created = await schedulesOf(who).createPersonal(c.req.param('name'), await body(c));
    await scheduleAudit(who, 'schedule.create', created.dashboard, { ...scheduleDetails(created), personal: true });
    return c.json(created, 201);
  });

  /** The deliveries the person sends to themselves, of the team's dashboards. */
  app.get('/api/me/subscriptions', async (c) => {
    const ctx = withTeam(c);
    return c.json({ deliveries: await schedulesOf(ctx.session.principal!).personal() });
  });

  app.put('/api/schedules/:id', async (c) => {
    const ctx = withTeam(c);
    const who = ctx.session.principal!;
    const changed = await schedulesOf(who).update(c.req.param('id'), await body(c));
    await scheduleAudit(who, 'schedule.update', changed.dashboard, scheduleDetails(changed));
    return c.json(changed);
  });

  app.delete('/api/schedules/:id', async (c) => {
    const ctx = withTeam(c);
    const who = ctx.session.principal!;
    const removed = await schedulesOf(who).remove(c.req.param('id'));
    await scheduleAudit(who, 'schedule.delete', removed.dashboard, {});
    return c.json({ ok: true });
  });

  // ---- scheduled investigations: a question for the analysis assistant, asked again on a schedule ----

  const investigationsOf = (who: Principal) => new Investigations(services, who, options.mailer);

  app.get('/api/investigations', async (c) => {
    const ctx = withTeam(c);
    return c.json(await investigationsOf(ctx.session.principal!).list());
  });

  app.post('/api/investigations', async (c) => {
    const ctx = withTeam(c);
    const who = ctx.session.principal!;
    const created = await investigationsOf(who).create(await body(c));
    await scheduleAudit(who, 'investigation.create', created.question.slice(0, 120), investigationDetails(created));
    return c.json(created, 201);
  });

  app.put('/api/investigations/:id', async (c) => {
    const ctx = withTeam(c);
    const who = ctx.session.principal!;
    const changed = await investigationsOf(who).update(c.req.param('id'), await body(c));
    await scheduleAudit(who, 'investigation.update', changed.question.slice(0, 120), investigationDetails(changed));
    return c.json(changed);
  });

  app.delete('/api/investigations/:id', async (c) => {
    const ctx = withTeam(c);
    const who = ctx.session.principal!;
    const removed = await investigationsOf(who).remove(c.req.param('id'));
    await scheduleAudit(who, 'investigation.delete', removed.question.slice(0, 120), {});
    return c.json({ ok: true });
  });

  /** Runs it at the next check, within a minute, as at its time: a few times a day, each in the activity log. */
  app.post('/api/investigations/:id/run', async (c) => {
    const ctx = withTeam(c);
    const who = ctx.session.principal!;
    const asked = await investigationsOf(who).runNow(c.req.param('id'));
    await scheduleAudit(who, 'investigation.run', asked.question.slice(0, 120), {});
    return c.json(asked);
  });

  /** Sends a delivery now, to the person asking only. */
  app.post('/api/schedules/:id/test', async (c) => {
    const ctx = withTeam(c);
    return c.json(await schedulesOf(ctx.session.principal!).test(c.req.param('id')));
  });
}
