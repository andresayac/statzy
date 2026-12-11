import type { Db } from '../db.js';
import { chosenLanguages, dateLocale, mailLanguage, trySend, type Mailer, type MailLocale, type MailMessage } from '../mail.js';
import type { Language } from '../shared/languages.js';
import { DEFAULT_TEAM_LIMIT_USD } from './settings.js';
import { log } from '../log.js';

/**
 * A warning to the organization's admins and the team's leads when a team has
 * used 80 % of this month's assistant budget, and again when it has used all
 * of it: once per level, month and limit, across every server process.
 */

/** Share of the budget that warns, and the whole of it. */
export const BUDGET_WARNING = 0.8;

interface Text {
  subject: (team: string, pct: number) => string;
  spent: (team: string, organization: string, used: string, limit: string) => string;
  near: string;
  reached: string;
  raise: string;
  ask: string;
  why: string;
}

const TEXT: Record<Language, Text> = {
  en: {
    subject: (team, pct) => `${team} has used ${pct} % of this month's assistant budget`,
    spent: (team, organization, used, limit) => `The ${team} team of ${organization} has spent ${used} of its ${limit} assistant budget this month.`,
    near: 'Once it is spent, the assistant stops answering the team until next month.',
    reached: 'The assistant no longer answers the team until next month, unless its budget is raised.',
    raise: "An organization admin raises it in the organization's settings:",
    ask: 'An organization admin can raise it.',
    why: 'You get this email as an organization admin or a lead of the team.',
  },
  es: {
    subject: (team, pct) => `${team} ha usado el ${pct} % del presupuesto del asistente de este mes`,
    spent: (team, organization, used, limit) => `El equipo ${team} de ${organization} ha gastado ${used} de sus ${limit} de presupuesto del asistente este mes.`,
    near: 'Cuando se acabe, el asistente dejará de responder al equipo hasta el mes que viene.',
    reached: 'El asistente ya no responde al equipo hasta el mes que viene, salvo que se suba su presupuesto.',
    raise: 'Un administrador de la organización lo sube en los ajustes de la organización:',
    ask: 'Un administrador de la organización puede subirlo.',
    why: 'Recibes este correo como administrador de la organización o responsable del equipo.',
  },
  pt: {
    subject: (team, pct) => `${team} usou ${pct} % do orçamento do assistente deste mês`,
    spent: (team, organization, used, limit) => `A equipe ${team} de ${organization} gastou ${used} do seu orçamento de ${limit} do assistente este mês.`,
    near: 'Quando acabar, o assistente deixará de responder à equipe até o mês que vem.',
    reached: 'O assistente não responde mais à equipe até o mês que vem, a menos que o orçamento seja aumentado.',
    raise: 'Um administrador da organização o aumenta nas configurações da organização:',
    ask: 'Um administrador da organização pode aumentá-lo.',
    why: 'Você recebe este e-mail como administrador da organização ou responsável da equipe.',
  },
  fr: {
    subject: (team, pct) => `${team} a utilisé ${pct} % du budget de l’assistant de ce mois`,
    spent: (team, organization, used, limit) => `L’équipe ${team} de ${organization} a dépensé ${used} de son budget de ${limit} pour l’assistant ce mois-ci.`,
    near: 'Une fois épuisé, l’assistant ne répond plus à l’équipe jusqu’au mois prochain.',
    reached: 'L’assistant ne répond plus à l’équipe jusqu’au mois prochain, sauf si son budget est relevé.',
    raise: 'Un administrateur de l’organisation le relève dans les réglages de l’organisation :',
    ask: 'Un administrateur de l’organisation peut le relever.',
    why: 'Vous recevez cet e-mail en tant qu’administrateur de l’organisation ou responsable de l’équipe.',
  },
};

export function budgetMail(
  input: { to: string; team: string; organization: string; usedUsd: number; limitUsd: number; level: 80 | 100; url: string | null },
  l: MailLocale,
): MailMessage {
  const T = TEXT[mailLanguage(l)];
  const usd = (n: number) => new Intl.NumberFormat(dateLocale(l), { style: 'currency', currency: 'USD' }).format(n);
  return {
    to: input.to,
    subject: T.subject(input.team, input.level),
    text: [
      T.spent(input.team, input.organization, usd(input.usedUsd), usd(input.limitUsd)),
      input.level === 100 ? T.reached : T.near,
      '',
      ...(input.url ? [T.raise, input.url] : [T.ask]),
      '',
      T.why,
    ].join('\n'),
  };
}

interface TeamRow {
  id: string;
  name: string;
  locale: string | null;
  time_zone: string | null;
  organization_id: string;
  organization_slug: string;
  organization_name: string;
  limit_usd: number;
  used: number;
  month: string;
}

/**
 * Warns about every team with the assistant set up that passed 80 % or 100 %
 * of this month's budget since it was last told. Returns the emails sent.
 */
export async function sendBudgetAlerts(services: { db: Db; timeZone: string; publicUrl: string; locale?: string | undefined }, mailer: Mailer): Promise<number> {
  const { db } = services;
  const teams = await db.query<TeamRow>(
    `SELECT * FROM (
       SELECT t.id, t.name, t.locale, t.time_zone, o.id AS organization_id, o.slug AS organization_slug, o.name AS organization_name,
              COALESCE(t.ai_monthly_limit_usd, a.team_monthly_limit_usd, $2) AS limit_usd,
              COALESCE((SELECT sum(cost_usd) FROM ai_usage u
                         WHERE u.team_id = t.id AND u.created_at >= (date_trunc('month', now() AT TIME ZONE $1) AT TIME ZONE $1)), 0) AS used,
              to_char(now() AT TIME ZONE $1, 'YYYY-MM') AS month
         FROM teams t JOIN organizations o ON o.id = t.organization_id
         LEFT JOIN organization_ai a ON a.organization_id = t.organization_id
        WHERE EXISTS (SELECT 1 FROM ai_model_roles r WHERE r.organization_id = t.organization_id)
     ) x
     WHERE limit_usd > 0 AND used >= limit_usd * $3`,
    [services.timeZone, DEFAULT_TEAM_LIMIT_USD, BUDGET_WARNING],
  );
  let sent = 0;
  for (const team of teams) {
    const used = Number(team.used);
    const limit = Number(team.limit_usd);
    const level: 80 | 100 = used >= limit ? 100 : 80;
    // Claimed before sending, so two processes never both send it; a team that jumps past both is told once.
    const claim = async (l: 80 | 100) =>
      (
        await db.query('INSERT INTO ai_budget_alerts (team_id, month, level, limit_usd) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING level', [
          team.id,
          team.month,
          l,
          limit,
        ])
      ).length > 0;
    if (!(await claim(level))) continue;
    const claimed: number[] = [level];
    if (level === 100 && (await claim(80))) claimed.push(80);
    const people = await db.query<{ email: string; admin: boolean }>(
      `SELECT u.email, bool_or(w.admin) AS admin FROM users u JOIN (
         SELECT user_id, true AS admin FROM organization_admins WHERE organization_id = $1
         UNION ALL SELECT user_id, false FROM team_members WHERE team_id = $2 AND role = 'lead'
       ) w ON w.user_id = u.id
       GROUP BY u.email ORDER BY u.email`,
      [team.organization_id, team.id],
    );
    const languages = await chosenLanguages(db, people.map((p) => p.email));
    const base = services.publicUrl.replace(/\/+$/, '');
    let delivered = 0;
    for (const p of people) {
      const locale: MailLocale = {
        locale: team.locale ?? services.locale ?? 'en-US',
        timeZone: team.time_zone ?? services.timeZone,
        language: languages.get(p.email.toLowerCase()) ?? null,
      };
      const url = p.admin ? `${base}/admin/o/${encodeURIComponent(team.organization_slug)}?tab=assistant` : null;
      const ok = await trySend(
        mailer,
        budgetMail({ to: p.email, team: team.name, organization: team.organization_name, usedUsd: used, limitUsd: limit, level, url }, locale),
      );
      if (ok) {
        sent += 1;
        delivered += 1;
      }
    }
    // Nobody got it (the mail server refused them all): the next check tries again.
    if (people.length && !delivered) {
      await db.query('DELETE FROM ai_budget_alerts WHERE team_id = $1 AND month = $2 AND limit_usd = $3 AND level = ANY($4::int[])', [team.id, team.month, limit, claimed]);
    }
  }
  return sent;
}

/** Looks now and every five minutes. The timer never keeps the process alive. */
export function startBudgetAlerts(services: Parameters<typeof sendBudgetAlerts>[0], mailer: Mailer, everyMs = 5 * 60_000): NodeJS.Timeout {
  let running = false;
  const once = async () => {
    if (running) return;
    running = true;
    try {
      await sendBudgetAlerts(services, mailer);
    } catch (err) {
      log.error('ai budget', 'the budget warnings failed', err);
    } finally {
      running = false;
    }
  };
  void once();
  const timer = setInterval(() => void once(), everyMs);
  timer.unref();
  return timer;
}
