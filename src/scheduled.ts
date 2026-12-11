import type { Db } from './db.js';
import { UserError } from './errors.js';
import { chosenLanguages, trySend, type Mailer } from './mail.js';
import { mailHtml } from './mail/layout.js';
import type { McpServices } from './mcp.js';
import { nextRun, type When } from './schedules/when.js';
import type { Language } from './shared/languages.js';
import { teamRegion } from './workspace.js';
import { notify, teamLeads } from './notifications.js';

/**
 * What a team has scheduled, in one place: deliveries and alerts of its
 * dashboards, questions scheduled for the analysis assistant, and extracts.
 * Each run of a delivery or a question is recorded here: runs that fail in a
 * row are counted, and when one pauses itself or fails three times in a row
 * its author (or, when they left, the team's leads) is told by email, once per
 * change of state.
 */

export type ScheduledKind = 'delivery' | 'investigation';
const TABLE: Record<ScheduledKind, string> = { delivery: 'dashboard_schedules', investigation: 'analysis_schedules' };
/** Failed runs in a row after which the author is told. */
export const FAILING_AFTER = 3;

export type Notice = 'paused' | 'failing';

/**
 * Records a run: its outcome, a pause it asks for, and the failures in a row.
 * Returns the notice it calls for, already claimed (no other process sends it),
 * or null.
 */
export async function recordRun(db: Db, kind: ScheduledKind, id: string, run: { status: string; error: string | null; pause: boolean }): Promise<Notice | null> {
  const table = TABLE[kind];
  const failed = run.status === 'failed';
  const [row] = await db.query<{ paused: boolean; failures: number }>(
    `UPDATE ${table} SET last_run_at = now(), last_status = $2, last_error = $3, paused = paused OR $4,
            failures = CASE WHEN $5 THEN failures + 1 ELSE 0 END,
            noticed = CASE WHEN $5 OR $4 THEN noticed ELSE NULL END
      WHERE id = $1 RETURNING paused, failures`,
    [id, run.status, run.error, run.pause, failed],
  );
  if (!row) return null;
  const want: Notice | null = run.pause ? 'paused' : failed && row.failures >= FAILING_AFTER ? 'failing' : null;
  if (!want) return null;
  // Told once per state: a delivery told it pauses is not told it fails, and one told it fails is told again only once it worked.
  const claimed = await db.query(`UPDATE ${table} SET noticed = $2 WHERE id = $1 AND (noticed IS NULL OR (noticed = 'failing' AND $2 = 'paused')) RETURNING id`, [id, want]);
  return claimed.length ? want : null;
}

const TEXT: Record<Language, Record<string, string>> = {
  en: {
    pausedSubject: '“{name}” stopped',
    failingSubject: '“{name}” keeps failing',
    delivery: 'The delivery of the dashboard “{name}” by email',
    investigation: 'The question scheduled for the analysis assistant: “{name}”',
    paused: 'stopped by itself: {reason}',
    failing: 'failed its last {n} runs: {reason}',
    leads: 'You get this as a lead of the team: whoever scheduled it is no longer in it.',
    open: 'See what the team has scheduled',
    openOwn: 'Open it',
    why: 'Sent once when a schedule stops or keeps failing.',
    owner_left: 'whoever scheduled it left the team',
    no_access: 'whoever scheduled it can no longer see or edit the dashboard',
    unpublished: 'the dashboard is no longer published',
    no_recipients: 'nobody it goes to can see it any more',
    send_failed: 'the mail server refused it',
    channel_failed: 'its channel did not take it',
    channels_off: 'the organization turned channels off',
    data_failed: 'its data could not be read',
    pdf_failed: 'its PDF could not be made',
    figure_failed: 'the figure it watches could not be read',
    no_ai: 'the assistant is off for the organization',
    budget: 'the month’s assistant budget is spent',
    no_answer: 'the assistant gave no answer',
    failed: 'something went wrong',
  },
  es: {
    pausedSubject: '«{name}» se ha detenido',
    failingSubject: '«{name}» sigue fallando',
    delivery: 'El envío por correo del tablero «{name}»',
    investigation: 'La pregunta programada para el asistente de análisis: «{name}»',
    paused: 'se ha detenido sola: {reason}',
    failing: 'ha fallado sus últimas {n} ejecuciones: {reason}',
    leads: 'Te llega como líder del equipo: quien lo programó ya no está en él.',
    open: 'Ver lo que el equipo tiene programado',
    openOwn: 'Abrirlo',
    why: 'Se envía una vez cuando algo programado se detiene o sigue fallando.',
    owner_left: 'quien lo programó dejó el equipo',
    no_access: 'quien lo programó ya no puede ver o editar el tablero',
    unpublished: 'el tablero ya no está publicado',
    no_recipients: 'ninguna de las personas a las que va puede verlo ya',
    send_failed: 'el servidor de correo lo rechazó',
    channel_failed: 'su canal no lo aceptó',
    channels_off: 'la organización apagó los canales',
    data_failed: 'no se pudieron leer sus datos',
    pdf_failed: 'no se pudo hacer su PDF',
    figure_failed: 'no se pudo leer la cifra que vigila',
    no_ai: 'el asistente está desactivado en la organización',
    budget: 'se agotó el presupuesto del asistente de este mes',
    no_answer: 'el asistente no dio respuesta',
    failed: 'algo salió mal',
  },
  fr: {
    pausedSubject: '« {name} » s’est arrêté',
    failingSubject: '« {name} » échoue encore',
    delivery: 'L’envoi par e-mail du tableau de bord « {name} »',
    investigation: 'La question programmée pour l’assistant d’analyse : « {name} »',
    paused: 's’est arrêté de lui-même : {reason}',
    failing: 'a échoué à ses {n} dernières exécutions : {reason}',
    leads: 'Vous le recevez comme responsable de l’équipe : la personne qui l’a programmé n’en fait plus partie.',
    open: 'Voir ce que l’équipe a programmé',
    openOwn: 'L’ouvrir',
    why: 'Envoyé une fois quand une programmation s’arrête ou échoue encore.',
    owner_left: 'la personne qui l’a programmé a quitté l’équipe',
    no_access: 'la personne qui l’a programmé ne peut plus voir ni modifier le tableau de bord',
    unpublished: 'le tableau de bord n’est plus publié',
    no_recipients: 'aucun de ses destinataires ne peut plus le voir',
    send_failed: 'le serveur de messagerie l’a refusé',
    channel_failed: 'son canal ne l’a pas accepté',
    channels_off: 'l’organisation a désactivé les canaux',
    data_failed: 'ses données n’ont pas pu être lues',
    pdf_failed: 'son PDF n’a pas pu être fait',
    figure_failed: 'le chiffre qu’il surveille n’a pas pu être lu',
    no_ai: 'l’assistant est désactivé pour l’organisation',
    budget: 'le budget de l’assistant du mois est épuisé',
    no_answer: 'l’assistant n’a pas répondu',
    failed: 'quelque chose s’est mal passé',
  },
  pt: {
    pausedSubject: '“{name}” parou',
    failingSubject: '“{name}” continua falhando',
    delivery: 'O envio por e-mail do painel “{name}”',
    investigation: 'A pergunta programada para o assistente de análise: “{name}”',
    paused: 'parou sozinho: {reason}',
    failing: 'falhou nas últimas {n} execuções: {reason}',
    leads: 'Você recebe isto como líder da equipe: quem o programou não está mais nela.',
    open: 'Ver o que a equipe tem programado',
    openOwn: 'Abrir',
    why: 'Enviado uma vez quando algo programado para ou continua falhando.',
    owner_left: 'quem o programou saiu da equipe',
    no_access: 'quem o programou não pode mais ver ou editar o painel',
    unpublished: 'o painel não está mais publicado',
    no_recipients: 'ninguém para quem vai pode mais vê-lo',
    send_failed: 'o servidor de e-mail recusou',
    channel_failed: 'o canal não aceitou',
    channels_off: 'a organização desligou os canais',
    data_failed: 'os dados não puderam ser lidos',
    pdf_failed: 'o PDF não pôde ser feito',
    figure_failed: 'o número que ele vigia não pôde ser lido',
    no_ai: 'o assistente está desligado na organização',
    budget: 'o orçamento do assistente do mês acabou',
    no_answer: 'o assistente não deu resposta',
    failed: 'algo deu errado',
  },
};

const fill = (text: string, vars: Record<string, string | number>) => text.replace(/\{(\w+)\}/g, (_m, k: string) => String(vars[k] ?? ''));

/**
 * Tells the author of a schedule that it stopped or keeps failing, or the
 * team's leads when the author is no longer in the team. Each in their language.
 */
export async function sendNotice(
  services: McpServices,
  mailer: Mailer | undefined,
  o: { kind: ScheduledKind; notice: Notice; id: string; error: string | null },
): Promise<void> {
  const db = services.db;
  type Row = { team_id: string; created_by: string; name: string; team: string; slug: string | null; personal: boolean };
  const [row] =
    o.kind === 'delivery'
      ? await db.query<Row>(
          `SELECT d.team_id, s.created_by, d.title AS name, o.slug || '/' || t.slug AS team, d.slug, s.personal FROM dashboard_schedules s
             JOIN dashboards d ON d.id = s.dashboard_id JOIN teams t ON t.id = d.team_id JOIN organizations o ON o.id = t.organization_id WHERE s.id = $1`,
          [o.id],
        )
      : await db.query<Row>(
          `SELECT s.team_id, s.created_by, left(s.question, 120) AS name, o.slug || '/' || t.slug AS team, NULL AS slug, false AS personal FROM analysis_schedules s
             JOIN teams t ON t.id = s.team_id JOIN organizations o ON o.id = t.organization_id WHERE s.id = $1`,
          [o.id],
        );
  if (!row) return;
  const author = await db.query<{ email: string }>('SELECT u.email FROM team_members m JOIN users u ON u.id = m.user_id WHERE m.team_id = $1 AND m.user_id = $2', [
    row.team_id,
    row.created_by,
  ]);
  const toLeads = author.length === 0;
  // Where to look at it: the team's scheduled work for its leads; for its author, a page they can open (that
  // one is for those who manage the team): their own deliveries in Security, the dashboard's Share, the analysis.
  const href = toLeads
    ? `/admin/t/${row.team}?tab=scheduled`
    : row.personal
      ? '/security'
      : row.slug !== null
        ? `/d/${encodeURIComponent(row.slug)}`
        : '/analysis';
  // In the bell of whoever scheduled it (its leads when they left), even without email.
  await notify(db, {
    userIds: toLeads ? await teamLeads(db, row.team_id) : [row.created_by],
    teamId: row.team_id,
    kind: o.notice === 'paused' ? 'schedule.paused' : 'schedule.failing',
    subject: { href, what: o.kind, title: row.name },
  });
  if (!mailer) return;
  const to = toLeads
    ? (await db.query<{ email: string }>("SELECT u.email FROM team_members m JOIN users u ON u.id = m.user_id WHERE m.team_id = $1 AND m.role = 'lead'", [row.team_id])).map((r) => r.email)
    : [author[0]!.email];
  const languages = await chosenLanguages(db, to);
  const url = `${services.publicUrl}${href}`;
  for (const email of to) {
    const T = TEXT[languages.get(email.toLowerCase()) ?? 'en'];
    const reason = T[o.error ?? 'failed'] ?? T['failed']!;
    const what = fill(T[o.kind]!, { name: row.name });
    const state = fill(T[o.notice]!, { reason, n: FAILING_AFTER });
    const subject = fill(T[o.notice === 'paused' ? 'pausedSubject' : 'failingSubject']!, { name: row.name });
    const lines = [`${what} ${state}.`, ...(toLeads ? [T['leads']!] : [])];
    const open = T[toLeads ? 'open' : 'openOwn']!;
    await trySend(mailer, {
      to: email,
      subject,
      text: `${lines.join('\n\n')}\n\n${open}: ${url}\n\n${T['why']}\n`,
      html: mailHtml({ lang: languages.get(email.toLowerCase()) ?? 'en', heading: subject, lines, action: { label: open, url }, footer: T['why']! }),
    });
  }
}

/** Everything a team has scheduled, for its leads: what, by whom, when it runs next, how it last went. */
export async function teamScheduled(db: Db, teamId: string) {
  const deliveries = await db.query<{
    id: string;
    dashboard: string;
    title: string;
    alert: boolean;
    personal: boolean;
    frequency: string;
    weekday: number | null;
    month_day: number | null;
    hour: number;
    by: string;
    recipients: number;
    outside: number;
    next_run_at: Date | string;
    last_run_at: Date | string | null;
    last_status: string | null;
    last_error: string | null;
    failures: number;
    paused: boolean;
  }>(
    `SELECT s.id, d.slug AS dashboard, d.title, s.condition IS NOT NULL AS alert, s.personal, s.frequency, s.weekday, s.month_day, s.hour, u.name AS by,
            (SELECT count(*)::int FROM dashboard_schedule_recipients r WHERE r.schedule_id = s.id) AS recipients,
            (SELECT count(*)::int FROM dashboard_schedule_guests g WHERE g.schedule_id = s.id) AS outside,
            s.next_run_at, s.last_run_at, s.last_status, s.last_error, s.failures, s.paused
       FROM dashboard_schedules s JOIN dashboards d ON d.id = s.dashboard_id JOIN users u ON u.id = s.created_by
      WHERE d.team_id = $1 ORDER BY d.title, s.created_at`,
    [teamId],
  );
  // The question and how it went; never its answers, which are its author's conversation.
  const investigations = await db.query<{
    id: string;
    question: string;
    frequency: string;
    weekday: number | null;
    month_day: number | null;
    hour: number;
    by: string;
    recipients: number;
    next_run_at: Date | string;
    last_run_at: Date | string | null;
    last_status: string | null;
    last_error: string | null;
    failures: number;
    paused: boolean;
  }>(
    `SELECT s.id, s.question, s.frequency, s.weekday, s.month_day, s.hour, u.name AS by,
            (SELECT count(*)::int FROM analysis_schedule_recipients r WHERE r.schedule_id = s.id) AS recipients,
            s.next_run_at, s.last_run_at, s.last_status, s.last_error, s.failures, s.paused
       FROM analysis_schedules s JOIN users u ON u.id = s.created_by
      WHERE s.team_id = $1 ORDER BY s.created_at`,
    [teamId],
  );
  const extracts = await db.query<{
    id: string;
    dataset: string;
    table_name: string;
    every_minutes: number;
    next_run_at: Date | string;
    last_run_at: Date | string | null;
    last_status: string | null;
    last_error: string | null;
    paused: boolean;
  }>(
    `SELECT e.id, d.name AS dataset, e.table_name, e.every_minutes, e.next_run_at, e.last_run_at, e.last_status, e.last_error, e.paused
       FROM dataset_extracts e JOIN datasets d ON d.id = e.dataset_id WHERE e.team_id = $1 ORDER BY e.table_name`,
    [teamId],
  );
  const iso = (v: Date | string | null) => (v ? new Date(v).toISOString() : null);
  return {
    deliveries: deliveries.map((r) => ({ ...r, kind: r.alert ? 'alert' : 'delivery', next_run_at: iso(r.next_run_at), last_run_at: iso(r.last_run_at) })),
    investigations: investigations.map((r) => ({ ...r, next_run_at: iso(r.next_run_at), last_run_at: iso(r.last_run_at) })),
    extracts: extracts.map((r) => ({ ...r, next_run_at: iso(r.next_run_at), last_run_at: iso(r.last_run_at) })),
  };
}

/** Pauses or resumes a team's delivery or scheduled question; resumed, it counts from now, as when its author resumes it. */
export async function setScheduledPaused(services: McpServices, teamId: string, kind: ScheduledKind, id: string, paused: boolean) {
  const db = services.db;
  const rows = await scheduledRow(db, teamId, kind, id);
  const row = rows[0]!;
  const region = await teamRegion(services, teamId);
  const when: When = { frequency: row.frequency as When['frequency'], weekday: row.weekday, month_day: row.month_day, hour: row.hour };
  await db.query(
    `UPDATE ${TABLE[kind]} SET paused = $2, next_run_at = CASE WHEN $2 THEN next_run_at ELSE $3 END, failures = 0, noticed = NULL,
            last_error = CASE WHEN $2 THEN last_error ELSE NULL END WHERE id = $1`,
    [id, paused, nextRun(when, region.timeZone, new Date())],
  );
  return { id, paused };
}

/**
 * After a team's time zone changes: each delivery and scheduled question of
 * the team that is running goes next at its hour in the new zone, not once
 * more at the old one. Returns how many moved.
 */
export async function retimeTeamSchedules(db: Db, teamId: string, timeZone: string, now = new Date()): Promise<number> {
  const rows = await db.query<{ id: string; kind: ScheduledKind; frequency: string; weekday: number | null; month_day: number | null; hour: number }>(
    `SELECT s.id, 'delivery' AS kind, s.frequency, s.weekday, s.month_day, s.hour FROM dashboard_schedules s JOIN dashboards d ON d.id = s.dashboard_id
      WHERE d.team_id = $1 AND NOT s.paused
     UNION ALL
     SELECT id, 'investigation' AS kind, frequency, weekday, month_day, hour FROM analysis_schedules WHERE team_id = $1 AND NOT paused`,
    [teamId],
  );
  for (const r of rows) {
    const when: When = { frequency: r.frequency as When['frequency'], weekday: r.weekday, month_day: r.month_day, hour: r.hour };
    await db.query(`UPDATE ${TABLE[r.kind]} SET next_run_at = $2 WHERE id = $1 AND NOT paused`, [r.id, nextRun(when, timeZone, now)]);
  }
  return rows.length;
}

/** Deletes a team's delivery or scheduled question. */
export async function removeScheduled(db: Db, teamId: string, kind: ScheduledKind, id: string) {
  await scheduledRow(db, teamId, kind, id);
  await db.query(`DELETE FROM ${TABLE[kind]} WHERE id = $1`, [id]);
  return { id };
}

async function scheduledRow(db: Db, teamId: string, kind: ScheduledKind, id: string) {
  const rows = /^[0-9a-f-]{36}$/i.test(id)
    ? kind === 'delivery'
      ? await db.query<{ frequency: string; weekday: number | null; month_day: number | null; hour: number }>(
          'SELECT s.frequency, s.weekday, s.month_day, s.hour FROM dashboard_schedules s JOIN dashboards d ON d.id = s.dashboard_id WHERE s.id = $1 AND d.team_id = $2',
          [id, teamId],
        )
      : await db.query<{ frequency: string; weekday: number | null; month_day: number | null; hour: number }>(
          'SELECT frequency, weekday, month_day, hour FROM analysis_schedules WHERE id = $1 AND team_id = $2',
          [id, teamId],
        )
    : [];
  if (!rows.length) throw new UserError('There is no such scheduled work in this team.', 'not_found', 'scheduled.not_found');
  return rows;
}
