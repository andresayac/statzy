import { dateLocale, mailLanguage, type MailAttachment, type MailLocale, type MailMessage } from '../mail.js';
import type { ChannelNotice } from '../channels.js';
import type { Language } from '../shared/languages.js';
import type { Aggregate, DatePreset, DateRange } from '../shared/template.js';
import { figuresIn, MIN_HISTORY, type AlertCondition, type Check, type CheckFinding, type FigureRef, type FigureValue, type Operator } from './alerts.js';
import type { Figure } from './figures.js';
import type { When } from './when.js';

/**
 * The email of a scheduled delivery: the dashboard's title, the period its
 * figures cover, the key figures with their change, a button that opens the
 * dashboard with the same filters, and why the person gets it. Plain text for
 * every client, and the same laid out in HTML with inline styles. The
 * dashboard itself may go with it as a PDF, and its data as CSV.
 *
 * People outside the team cannot open the dashboard, so their email has no
 * button: what it shows is all they get. Every email has a link to stop
 * receiving it, also in the headers mail programs use for "Unsubscribe".
 *
 * An alert's email starts with its condition: that it holds (with the
 * warning sign), that it no longer does, or, in a test, how it stands now,
 * with the figures it read.
 */

/** What an alert's email says about its condition. quiet and unknown are for tests: it does not hold, or could not be checked. */
export interface AlertMail {
  event: 'firing' | 'resolved' | 'quiet' | 'unknown';
  condition: AlertCondition;
  check: Check;
  /** The names of the dashboard's data sources, for figures without a label. */
  sources: Record<string, string>;
}

export interface Delivery {
  to: string;
  title: string;
  team: string;
  /** The dashboard, signed in, with the delivery's filters. */
  url: string;
  /** Each date filter: its label, the preset and the dates it covered. */
  periods: { label: string; preset: DatePreset; range: DateRange }[];
  figures: Figure[];
  loadedAt: Date;
  scheduledBy: string;
  when: When;
  timeZone: string;
  /** Data sources that could not be read. */
  failedSources: number;
  attachments: MailAttachment[];
  /** Data files left out: together with the rest they would have made the email too large. */
  filesLeftOut?: number | undefined;
  /** The format of the attached data, as people know it: CSV, or a plugin's (Excel). */
  dataFormat?: string | undefined;
  /** A test sent to the person who asked for it. */
  test: boolean;
  /** Sent to an address outside the team: no button to open the dashboard. */
  outside?: boolean | undefined;
  /** The person's link to stop receiving it; none for a test. */
  stopUrl?: string | null | undefined;
  /** It is an alert's. */
  alert?: AlertMail | null | undefined;
  /** What changed, in words, written by the assistant from the figures (summary.ts); checked before it gets here. */
  summary?: string | null | undefined;
}

type Lang = Language;

/** Each relative period by name. A custom range has none: its dates say it. */
const PRESETS: Record<Lang, Record<Exclude<DatePreset, 'custom'>, string>> = {
  en: {
    today: 'Today',
    yesterday: 'Yesterday',
    this_week: 'This week',
    last_week: 'Last week',
    last_7_days: 'Last 7 days',
    last_30_days: 'Last 30 days',
    last_90_days: 'Last 90 days',
    this_month: 'This month',
    last_month: 'Last month',
    this_quarter: 'This quarter',
    last_quarter: 'Last quarter',
    this_year: 'This year',
    last_year: 'Last year',
    last_12_months: 'Last 12 months',
  },
  es: {
    today: 'Hoy',
    yesterday: 'Ayer',
    this_week: 'Esta semana',
    last_week: 'La semana pasada',
    last_7_days: 'Últimos 7 días',
    last_30_days: 'Últimos 30 días',
    last_90_days: 'Últimos 90 días',
    this_month: 'Este mes',
    last_month: 'El mes pasado',
    this_quarter: 'Este trimestre',
    last_quarter: 'El trimestre pasado',
    this_year: 'Este año',
    last_year: 'El año pasado',
    last_12_months: 'Últimos 12 meses',
  },
  pt: {
    today: 'Hoje',
    yesterday: 'Ontem',
    this_week: 'Esta semana',
    last_week: 'Semana passada',
    last_7_days: 'Últimos 7 dias',
    last_30_days: 'Últimos 30 dias',
    last_90_days: 'Últimos 90 dias',
    this_month: 'Este mês',
    last_month: 'Mês passado',
    this_quarter: 'Este trimestre',
    last_quarter: 'Trimestre passado',
    this_year: 'Este ano',
    last_year: 'Ano passado',
    last_12_months: 'Últimos 12 meses',
  },
  fr: {
    today: 'Aujourd’hui',
    yesterday: 'Hier',
    this_week: 'Cette semaine',
    last_week: 'La semaine dernière',
    last_7_days: '7 derniers jours',
    last_30_days: '30 derniers jours',
    last_90_days: '90 derniers jours',
    this_month: 'Ce mois-ci',
    last_month: 'Le mois dernier',
    this_quarter: 'Ce trimestre',
    last_quarter: 'Le trimestre dernier',
    this_year: 'Cette année',
    last_year: 'L’année dernière',
    last_12_months: '12 derniers mois',
  },
};

const EN = {
  asOf: 'Data as of',
  open: 'Open the dashboard',
  summaryBy: 'Written by the assistant from the figures below.',
  mixed: 'Mixed currencies',
  failed: 'Could not be read',
  previous: 'vs previous period',
  first: 'over the period',
  points: 'pts',
  noFigures: 'This dashboard has no key figures to show here. Open it to see its charts and tables.',
  someFailed: (n: number) => `${n === 1 ? 'One data source' : `${n} data sources`} could not be read. Open the dashboard to see what happened.`,
  attached: {
    csv: (format: string) => `The data is attached as ${format}.`,
    pdf: 'The dashboard is attached as PDF.',
    both: (format: string) => `The dashboard is attached as PDF, and its data as ${format}.`,
    leftOut: (n: number) => `${n === 1 ? 'One data file was' : `${n} data files were`} left out: with the rest, the email would have been too large. Open the dashboard to download it.`,
  },
  tab: (label: string) => `Tab: ${label}`,
  why: (who: string, team: string, when: string) => `${when}, because ${who} scheduled it in ${team}. To change it, open the dashboard and go to Share.`,
  whyOutside: (who: string, team: string, when: string) => `${when}, because ${who} (${team}) added you to this delivery.`,
  noFiguresOutside: 'This dashboard has no key figures to show here.',
  someFailedOutside: (n: number) => `${n === 1 ? 'One data source' : `${n} data sources`} could not be read.`,
  stop: 'Stop receiving it',
  test: 'This is a test you asked for: the scheduled delivery goes to the people chosen, at its time.',
  testSubject: 'Test',
  when: {
    hourly: 'Every hour',
    daily: (at: string) => `Every day at ${at}`,
    weekdays: (at: string) => `Monday to Friday at ${at}`,
    weekly: (day: string, at: string) => `Every ${day} at ${at}`,
    monthly: (n: number, at: string) => `On day ${n} of every month at ${at}`,
  },
  alert: {
    ops: { above: 'is above', at_least: 'is at or above', below: 'is below', at_most: 'is at or below', equals: 'is', not_equals: 'is not' } as Record<Operator, string>,
    aggs: { sum: 'Sum', avg: 'Average', min: 'Minimum', max: 'Maximum', count: 'Count', first: 'First', last: 'Last' } as Record<Aggregate, string>,
    figure: (agg: string, column: string, source: string) => `${agg} of ${column} (${source})`,
    rows: (source: string) => `Rows (${source})`,
    noMatch: (a: string, b: string) => `${a} and ${b} do not match`,
    resolved: 'Resolved',
    difference: 'Difference',
    allowed: 'allowed',
    quiet: 'Right now this does not hold:',
    unknown: 'It could not be checked now:',
    problem: {
      source_failed: 'its data could not be read',
      no_column: (c: string) => `its data has no column "${c}"`,
      no_value: 'nothing to work it out from',
      mixed_currencies: 'its rows are in several currencies',
      too_few_points: 'not enough history yet to tell what is usual',
      no_previous: 'nothing to compare it with',
    },
    changed: {
      up: (figure: string, share: string) => `${figure} rose ${share} or more`,
      down: (figure: string, share: string) => `${figure} fell ${share} or more`,
      either: (figure: string, share: string) => `${figure} moved ${share} or more`,
    },
    unusual: (figure: string) => `${figure} is unusual`,
    watch: (n: number) => `A figure watched moved (${n} watched)`,
    usual: (usual: string, low: string | null, high: string | null, weekday: boolean) =>
      `usually ${usual}${weekday ? ' on that day of the week' : ''}${low !== null && high !== null ? `, between ${low} and ${high}` : ''}`,
    against: (change: string, previous: string, what: 'previous' | 'point') => `${change} against ${previous} ${what === 'previous' ? 'in the previous period' : 'the point before'}`,
    on: (at: string) => `on ${at}`,
    asUsual: 'as usual',
    history: (points: number, needed: number) => `not enough history yet (${points} of ${needed} earlier points)`,
    calendar: (events: string) => `The team's calendar: ${events}`,
    why: (who: string, team: string, when: string) => `Checked ${when}, because ${who} set this alert in ${team}. To change it, open the dashboard and go to Share.`,
    whyOutside: (who: string, team: string, when: string) => `Checked ${when}, because ${who} (${team}) added you to this alert.`,
    test: 'This is a test you asked for: the alert goes to the people chosen when its condition starts to hold.',
  },
};

const TEXT: Record<Lang, typeof EN> = {
  en: EN,
  es: {
    asOf: 'Datos a',
    open: 'Abrir el tablero',
    summaryBy: 'Escrito por el asistente a partir de las cifras de abajo.',
    mixed: 'Varias monedas',
    failed: 'No se pudo leer',
    previous: 'vs periodo anterior',
    first: 'en el periodo',
    points: 'p. p.',
    noFigures: 'Este tablero no tiene cifras clave que mostrar aquí. Ábrelo para ver sus gráficos y tablas.',
    someFailed: (n: number) => `${n === 1 ? 'Una fuente de datos no se pudo leer' : `${n} fuentes de datos no se pudieron leer`}. Abre el tablero para ver qué pasó.`,
    attached: {
      csv: (format: string) => `Los datos van adjuntos en ${format}.`,
      pdf: 'El tablero va adjunto en PDF.',
      both: (format: string) => `El tablero va adjunto en PDF, y sus datos en ${format}.`,
      leftOut: (n: number) => `${n === 1 ? 'Un archivo de datos se quedó' : `${n} archivos de datos se quedaron`} fuera: con el resto, el correo habría sido demasiado grande. Abre el tablero para descargarlo.`,
    },
    tab: (label: string) => `Pestaña: ${label}`,
    why: (who: string, team: string, when: string) => `${when}, porque ${who} lo programó en ${team}. Para cambiarlo, abre el tablero y ve a Compartir.`,
    whyOutside: (who: string, team: string, when: string) => `${when}, porque ${who} (${team}) te añadió a este envío.`,
    noFiguresOutside: 'Este tablero no tiene cifras clave que mostrar aquí.',
    someFailedOutside: (n: number) => `${n === 1 ? 'Una fuente de datos no se pudo leer' : `${n} fuentes de datos no se pudieron leer`}.`,
    stop: 'Dejar de recibirlo',
    test: 'Es una prueba que pediste: el envío programado llega a las personas elegidas, a su hora.',
    testSubject: 'Prueba',
    when: {
      hourly: 'Cada hora',
      daily: (at: string) => `Todos los días a las ${at}`,
      weekdays: (at: string) => `De lunes a viernes a las ${at}`,
      weekly: (day: string, at: string) => `Cada ${day} a las ${at}`,
      monthly: (n: number, at: string) => `El día ${n} de cada mes a las ${at}`,
    },
    alert: {
      ops: { above: 'supera', at_least: 'llega a', below: 'está por debajo de', at_most: 'no pasa de', equals: 'es', not_equals: 'no es' },
      aggs: { sum: 'Suma', avg: 'Media', min: 'Mínimo', max: 'Máximo', count: 'Recuento', first: 'Primero', last: 'Último' },
      figure: (agg: string, column: string, source: string) => `${agg} de ${column} (${source})`,
      rows: (source: string) => `Filas (${source})`,
      noMatch: (a: string, b: string) => `${a} y ${b} no cuadran`,
      resolved: 'Resuelta',
      difference: 'Diferencia',
      allowed: 'permitida',
      quiet: 'Ahora mismo no se cumple:',
      unknown: 'No se pudo comprobar ahora:',
      problem: {
        source_failed: 'sus datos no se pudieron leer',
        no_column: (c: string) => `sus datos no tienen la columna «${c}»`,
        no_value: 'no hay de qué calcularla',
        mixed_currencies: 'sus filas están en varias monedas',
        too_few_points: 'aún no hay historia suficiente para saber qué es lo habitual',
        no_previous: 'no hay con qué compararla',
      },
      changed: {
        up: (figure: string, share: string) => `${figure} subió ${share} o más`,
        down: (figure: string, share: string) => `${figure} bajó ${share} o más`,
        either: (figure: string, share: string) => `${figure} se movió ${share} o más`,
      },
      unusual: (figure: string) => `${figure} está fuera de lo habitual`,
      watch: (n: number) => `Se movió una cifra vigilada (${n} vigiladas)`,
      usual: (usual: string, low: string | null, high: string | null, weekday: boolean) =>
        `lo habitual es ${usual}${weekday ? ' ese día de la semana' : ''}${low !== null && high !== null ? `, entre ${low} y ${high}` : ''}`,
      against: (change: string, previous: string, what: 'previous' | 'point') => `${change} frente a ${previous} ${what === 'previous' ? 'del periodo anterior' : 'del punto anterior'}`,
      on: (at: string) => `el ${at}`,
      asUsual: 'como de costumbre',
      history: (points: number, needed: number) => `aún no hay historia suficiente (${points} de ${needed} puntos anteriores)`,
      calendar: (events: string) => `El calendario del equipo: ${events}`,
      why: (who: string, team: string, when: string) => `Se comprueba ${when}, porque ${who} creó esta alerta en ${team}. Para cambiarla, abre el tablero y ve a Compartir.`,
      whyOutside: (who: string, team: string, when: string) => `Se comprueba ${when}, porque ${who} (${team}) te añadió a esta alerta.`,
      test: 'Es una prueba que pediste: la alerta llega a las personas elegidas cuando su condición empieza a cumplirse.',
    },
  },
  pt: {
    asOf: 'Dados de',
    open: 'Abrir o painel',
    summaryBy: 'Escrito pelo assistente a partir dos números abaixo.',
    mixed: 'Moedas diferentes',
    failed: 'Não foi possível ler',
    previous: 'vs período anterior',
    first: 'no período',
    points: 'p.p.',
    noFigures: 'Este painel não tem números-chave para mostrar aqui. Abra-o para ver os gráficos e as tabelas.',
    someFailed: (n: number) => `${n === 1 ? 'Uma fonte de dados não pôde ser lida' : `${n} fontes de dados não puderam ser lidas`}. Abra o painel para ver o que aconteceu.`,
    attached: {
      csv: (format: string) => `Os dados vão anexados em ${format}.`,
      pdf: 'O painel vai anexado em PDF.',
      both: (format: string) => `O painel vai anexado em PDF, e os dados em ${format}.`,
      leftOut: (n: number) => `${n === 1 ? 'Um arquivo de dados ficou' : `${n} arquivos de dados ficaram`} de fora: com o resto, o e-mail ficaria grande demais. Abra o painel para baixá-lo.`,
    },
    tab: (label: string) => `Aba: ${label}`,
    why: (who: string, team: string, when: string) => `${when}, porque ${who} o programou em ${team}. Para alterar, abra o painel e vá em Compartilhar.`,
    whyOutside: (who: string, team: string, when: string) => `${when}, porque ${who} (${team}) adicionou você a este envio.`,
    noFiguresOutside: 'Este painel não tem números-chave para mostrar aqui.',
    someFailedOutside: (n: number) => `${n === 1 ? 'Uma fonte de dados não pôde ser lida' : `${n} fontes de dados não puderam ser lidas`}.`,
    stop: 'Parar de receber',
    test: 'Este é um teste que você pediu: o envio programado chega às pessoas escolhidas, no horário definido.',
    testSubject: 'Teste',
    when: {
      hourly: 'A cada hora',
      daily: (at: string) => `Todos os dias às ${at}`,
      weekdays: (at: string) => `De segunda a sexta às ${at}`,
      // Sábado and domingo are masculine; the other days, feminine.
      weekly: (day: string, at: string) => `${/^(s[aá]bado|domingo)/i.test(day) ? 'Todo' : 'Toda'} ${day} às ${at}`,
      monthly: (n: number, at: string) => `No dia ${n} de cada mês às ${at}`,
    },
    alert: {
      ops: { above: 'é maior que', at_least: 'é pelo menos', below: 'é menor que', at_most: 'é no máximo', equals: 'é', not_equals: 'não é' },
      aggs: { sum: 'Soma', avg: 'Média', min: 'Mínimo', max: 'Máximo', count: 'Contagem', first: 'Primeiro', last: 'Último' },
      figure: (agg: string, column: string, source: string) => `${agg} de ${column} (${source})`,
      rows: (source: string) => `Linhas (${source})`,
      noMatch: (a: string, b: string) => `${a} e ${b} não batem`,
      resolved: 'Resolvido',
      difference: 'Diferença',
      allowed: 'permitida',
      quiet: 'Neste momento isto não acontece:',
      unknown: 'Não foi possível verificar agora:',
      problem: {
        source_failed: 'os dados não puderam ser lidos',
        no_column: (c: string) => `os dados não têm a coluna "${c}"`,
        no_value: 'não há com o que calcular',
        mixed_currencies: 'as linhas estão em várias moedas',
        too_few_points: 'ainda não há histórico suficiente para saber o que é habitual',
        no_previous: 'não há com o que comparar',
      },
      changed: {
        up: (figure: string, share: string) => `${figure} subiu ${share} ou mais`,
        down: (figure: string, share: string) => `${figure} caiu ${share} ou mais`,
        either: (figure: string, share: string) => `${figure} variou ${share} ou mais`,
      },
      unusual: (figure: string) => `${figure} está fora do habitual`,
      watch: (n: number) => `Um número vigiado se moveu (${n} vigiados)`,
      usual: (usual: string, low: string | null, high: string | null, weekday: boolean) =>
        `o habitual é ${usual}${weekday ? ' nesse dia da semana' : ''}${low !== null && high !== null ? `, entre ${low} e ${high}` : ''}`,
      against: (change: string, previous: string, what: 'previous' | 'point') => `${change} frente a ${previous} ${what === 'previous' ? 'do período anterior' : 'do ponto anterior'}`,
      on: (at: string) => `em ${at}`,
      asUsual: 'como de costume',
      history: (points: number, needed: number) => `ainda não há histórico suficiente (${points} de ${needed} pontos anteriores)`,
      calendar: (events: string) => `O calendário da equipe: ${events}`,
      why: (who: string, team: string, when: string) => `Verificado ${when}, porque ${who} criou este alerta em ${team}. Para alterar, abra o painel e vá em Compartilhar.`,
      whyOutside: (who: string, team: string, when: string) => `Verificado ${when}, porque ${who} (${team}) adicionou você a este alerta.`,
      test: 'Este é um teste que você pediu: o alerta chega às pessoas escolhidas quando a condição começa a acontecer.',
    },
  },
  fr: {
    asOf: 'Données au',
    open: 'Ouvrir le tableau de bord',
    summaryBy: 'Écrit par l’assistant à partir des chiffres ci-dessous.',
    mixed: 'Devises multiples',
    failed: 'Lecture impossible',
    previous: 'vs période précédente',
    first: 'sur la période',
    points: 'pts',
    noFigures: 'Ce tableau de bord n’a pas de chiffres clés à afficher ici. Ouvrez-le pour voir ses graphiques et ses tableaux.',
    someFailed: (n: number) => `${n === 1 ? 'Une source de données n’a pas pu être lue' : `${n} sources de données n’ont pas pu être lues`}. Ouvrez le tableau de bord pour voir ce qui s’est passé.`,
    attached: {
      csv: (format: string) => `Les données sont jointes au format ${format}.`,
      pdf: 'Le tableau de bord est joint en PDF.',
      both: (format: string) => `Le tableau de bord est joint en PDF, et ses données au format ${format}.`,
      leftOut: (n: number) => `${n === 1 ? 'Un fichier de données a été laissé' : `${n} fichiers de données ont été laissés`} de côté : avec le reste, l’e-mail aurait été trop lourd. Ouvrez le tableau de bord pour le télécharger.`,
    },
    tab: (label: string) => `Onglet : ${label}`,
    why: (who: string, team: string, when: string) => `${when}, car ${who} l’a programmé dans ${team}. Pour le modifier, ouvrez le tableau de bord et allez dans Partager.`,
    whyOutside: (who: string, team: string, when: string) => `${when}, car ${who} (${team}) vous a ajouté à cet envoi.`,
    noFiguresOutside: 'Ce tableau de bord n’a pas de chiffres clés à afficher ici.',
    someFailedOutside: (n: number) => `${n === 1 ? 'Une source de données n’a pas pu être lue' : `${n} sources de données n’ont pas pu être lues`}.`,
    stop: 'Ne plus le recevoir',
    test: 'Ceci est un test que vous avez demandé : l’envoi programmé parvient aux personnes choisies, à son heure.',
    testSubject: 'Test',
    when: {
      hourly: 'Toutes les heures',
      daily: (at: string) => `Tous les jours à ${at}`,
      weekdays: (at: string) => `Du lundi au vendredi à ${at}`,
      weekly: (day: string, at: string) => `Chaque ${day} à ${at}`,
      monthly: (n: number, at: string) => `Le ${n} de chaque mois à ${at}`,
    },
    alert: {
      ops: { above: 'est supérieur à', at_least: 'est supérieur ou égal à', below: 'est inférieur à', at_most: 'est inférieur ou égal à', equals: 'est', not_equals: 'n’est pas' },
      aggs: { sum: 'Somme', avg: 'Moyenne', min: 'Minimum', max: 'Maximum', count: 'Nombre', first: 'Premier', last: 'Dernier' },
      figure: (agg: string, column: string, source: string) => `${agg} de ${column} (${source})`,
      rows: (source: string) => `Lignes (${source})`,
      noMatch: (a: string, b: string) => `${a} et ${b} ne concordent pas`,
      resolved: 'Résolue',
      difference: 'Écart',
      allowed: 'autorisé',
      quiet: 'Pour l’instant, ce n’est pas le cas :',
      unknown: 'Vérification impossible pour l’instant :',
      problem: {
        source_failed: 'ses données n’ont pas pu être lues',
        no_column: (c: string) => `ses données n’ont pas de colonne « ${c} »`,
        no_value: 'rien à partir de quoi le calculer',
        mixed_currencies: 'ses lignes sont en plusieurs devises',
        too_few_points: 'pas encore assez d’historique pour savoir ce qui est habituel',
        no_previous: 'rien à quoi le comparer',
      },
      changed: {
        up: (figure: string, share: string) => `${figure} a monté de ${share} ou plus`,
        down: (figure: string, share: string) => `${figure} a baissé de ${share} ou plus`,
        either: (figure: string, share: string) => `${figure} a bougé de ${share} ou plus`,
      },
      unusual: (figure: string) => `${figure} sort de l’habituel`,
      watch: (n: number) => `Un chiffre surveillé a bougé (${n} surveillés)`,
      usual: (usual: string, low: string | null, high: string | null, weekday: boolean) =>
        `d’habitude ${usual}${weekday ? ' ce jour de la semaine' : ''}${low !== null && high !== null ? `, entre ${low} et ${high}` : ''}`,
      against: (change: string, previous: string, what: 'previous' | 'point') => `${change} par rapport à ${previous} ${what === 'previous' ? 'de la période précédente' : 'du point précédent'}`,
      on: (at: string) => `le ${at}`,
      asUsual: 'comme d’habitude',
      history: (points: number, needed: number) => `pas encore assez d’historique (${points} sur ${needed} points antérieurs)`,
      calendar: (events: string) => `Le calendrier de l’équipe : ${events}`,
      why: (who: string, team: string, when: string) => `Vérifiée ${when}, car ${who} a créé cette alerte dans ${team}. Pour la modifier, ouvrez le tableau de bord et allez dans Partager.`,
      whyOutside: (who: string, team: string, when: string) => `Vérifiée ${when}, car ${who} (${team}) vous a ajouté à cette alerte.`,
      test: 'Ceci est un test que vous avez demandé : l’alerte parvient aux personnes choisies quand sa condition commence à être remplie.',
    },
  },
};

const pad = (n: number) => String(n).padStart(2, '0');

function weekdayName(weekday: number, language: Lang): string {
  // 1 January 2024 was a Monday.
  return new Intl.DateTimeFormat(language, { weekday: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2024, 0, weekday)));
}

/** "Every Monday at 08:00 (Europe/Madrid)". */
export function describeWhen(when: When, timeZone: string, l: MailLocale): string {
  const at = `${pad(when.hour)}:00`;
  const lang = mailLanguage(l);
  const W = TEXT[lang].when;
  const text =
    when.frequency === 'hourly'
      ? W.hourly
      : when.frequency === 'daily'
        ? W.daily(at)
        : when.frequency === 'weekdays'
          ? W.weekdays(at)
          : when.frequency === 'weekly'
            ? W.weekly(when.weekday ? weekdayName(when.weekday, lang) : '', at)
            : W.monthly(when.month_day ?? 1, at);
  return `${text} (${timeZone})`;
}

function day(iso: string, locale: string): string {
  try {
    return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  } catch {
    return iso;
  }
}

/** A period's name in the language, such as "Last 7 days"; null for a custom range, which its dates name. */
function presetName(preset: DatePreset, lang: Lang): string | null {
  return preset === 'custom' ? null : (PRESETS[lang][preset] ?? preset);
}

/** "Last 7 days · 28 Nov 2026 – 4 Dec 2026"; a custom range, its dates alone. */
export function periodText(p: Delivery['periods'][number], l: MailLocale): string {
  const name = presetName(p.preset, mailLanguage(l));
  const dates = p.range.from === p.range.to ? day(p.range.from, dateLocale(l)) : `${day(p.range.from, dateLocale(l))} – ${day(p.range.to, dateLocale(l))}`;
  return name ? `${name} · ${dates}` : dates;
}

function moment(date: Date, l: MailLocale, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat(dateLocale(l), { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(date);
  } catch {
    return date.toISOString();
  }
}

/** What goes with the email, in words: the dashboard as PDF, its data as CSV (or a plugin's format), or both. */
function attachedText(attachments: MailAttachment[], lang: Lang, format = 'CSV', leftOut = 0): string {
  const pdf = attachments.some((a) => a.contentType === 'application/pdf');
  const data = attachments.some((a) => a.contentType !== 'application/pdf');
  const said = TEXT[lang].attached;
  const what = pdf && data ? said.both(format) : pdf ? said.pdf : data ? said.csv(format) : '';
  return [what, leftOut ? said.leftOut(leftOut) : ''].filter(Boolean).join(' ');
}

/**
 * What the PDF of a delivery says around the dashboard: its title and the
 * lines above it (the period, the tab, when the data is from), and the small
 * print at the foot of each sheet.
 */
export function pdfText(d: Pick<Delivery, 'title' | 'team' | 'periods' | 'loadedAt' | 'timeZone'>, l: MailLocale, tab?: string): { heading: { title: string; lines: string[] }; footer: string } {
  const T = TEXT[mailLanguage(l)];
  const lines = d.periods.map((p) => (d.periods.length > 1 ? `${p.label}: ` : '') + periodText(p, l));
  if (tab) lines.push(T.tab(tab));
  lines.push(`${T.asOf} ${moment(d.loadedAt, l, d.timeZone)}`);
  return { heading: { title: d.title, lines }, footer: `${d.title} · ${d.team}` };
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const TONE = { good: '#047857', bad: '#b45309', flat: '#6b7280' } as const;

/** A figure's name: its label on the page, or what it adds up and from where. */
export function figureName(ref: FigureRef, sources: Record<string, string>, l: MailLocale): string {
  if (ref.label) return ref.label;
  const A = TEXT[mailLanguage(l)].alert;
  const source = sources[ref.source] ?? ref.source;
  return ref.column ? A.figure(A.aggs[ref.aggregate], ref.column, source) : A.rows(source);
}

/** "Sales is below 100", "Orders and Invoices do not match". */
export function conditionSentence(a: Pick<AlertMail, 'condition' | 'check' | 'sources'>, l: MailLocale): string {
  const A = TEXT[mailLanguage(l)].alert;
  const c = a.condition;
  if (c.kind === 'match') return A.noMatch(figureName(c.figure, a.sources, l), figureName(c.other, a.sources, l));
  if (c.kind === 'change') return A.changed[c.direction](figureName(c.figure, a.sources, l), a.check.limit);
  if (c.kind === 'unusual') return A.unusual(figureName(c.figure, a.sources, l));
  if (c.kind === 'watch') return A.watch(c.figures.length);
  return `${figureName(c.figure, a.sources, l)} ${A.ops[c.op]} ${a.check.limit}`;
}

/** What a check found for one figure: its value, how it moved or what is usual, the day, and the calendar's word on it. */
function findingLine(f: CheckFinding, name: string, l: MailLocale): string {
  const A = TEXT[mailLanguage(l)].alert;
  if (f.problem === 'too_few_points') return `${name}: ${A.history(f.points ?? 0, MIN_HISTORY)}`;
  if (f.problem) return `${name}: ${f.problem === 'no_column' ? A.problem.no_column('') : A.problem[f.problem]}`;
  const when = f.at ? ` ${A.on(f.at)}` : '';
  let what = A.asUsual;
  if (f.kind === 'change' && f.change && f.previous !== undefined) what = A.against(f.change, f.previous, f.against ?? 'previous');
  else if (f.kind === 'unusual' && f.usual) what = A.usual(f.usual, f.range?.low ?? null, f.range?.high ?? null, Boolean(f.weekday));
  const line = `${name}: ${f.latest}${when} (${what})`;
  return f.events?.length ? `${line}. ${A.calendar(f.events.join(', '))}` : line;
}

/** The figures an alert read, one line each, and for a match how far apart they are. */
function alertLines(a: AlertMail, l: MailLocale): string[] {
  const A = TEXT[mailLanguage(l)].alert;
  const shown = (v: FigureValue) =>
    v.problem === null ? v.text : v.problem === 'no_column' ? A.problem.no_column(v.missing ?? '') : A.problem[v.problem];
  const c = a.condition;
  const refs = figuresIn(c);
  if (a.check.findings) {
    // A watch tells only what moved; a test, or a figure that could not be checked, says each one.
    const all = c.kind !== 'watch' || a.event === 'quiet' || a.event === 'unknown';
    const told = a.check.findings.filter((f) => all || f.fired);
    if (told.length) return told.map((f) => findingLine(f, figureName(refs[f.figure]!, a.sources, l), l));
  }
  const lines = a.check.values.map((v, i) => `${figureName(refs[i]!, a.sources, l)}: ${shown(v)}`);
  const d = a.check.difference;
  if (d) lines.push(`${A.difference}: ${d.text}${d.percent ? ` (${d.percent})` : ''} · ${A.allowed}: ${a.check.limit}`);
  return lines;
}

const BANNER = {
  firing: { color: '#92400e', background: '#fffbeb', border: '#fcd34d' },
  resolved: { color: '#065f46', background: '#ecfdf5', border: '#6ee7b7' },
  quiet: { color: '#374151', background: '#f9fafb', border: '#e5e7eb' },
  unknown: { color: '#374151', background: '#f9fafb', border: '#e5e7eb' },
} as const;

/** The first line of an alert's email: what happened to its condition. */
function alertHeading(a: AlertMail, l: MailLocale): string {
  const A = TEXT[mailLanguage(l)].alert;
  const sentence = conditionSentence(a, l);
  if (a.event === 'firing') return `⚠ ${sentence}`;
  if (a.event === 'resolved') return `✓ ${A.resolved}: ${sentence}`;
  return `${a.event === 'quiet' ? A.quiet : A.unknown} ${sentence}`;
}

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/**
 * What a delivery says in a channel (Slack, Teams, a webhook): its title, its
 * periods and when its data is from, an alert's sentence, its key figures and
 * a link, as its email says them, in the team's language. Never its files.
 */
export function deliveryNotice(d: Omit<Delivery, 'to' | 'stopUrl' | 'outside'>, l: MailLocale) {
  const mail = deliveryMail({ ...d, to: '', outside: false, stopUrl: null }, l);
  const lang = mailLanguage(l);
  const T = TEXT[lang];
  const alert = d.alert ?? null;
  const periods = d.periods.map((p) => (d.periods.length > 1 ? `${p.label}: ` : '') + periodText(p, l));
  const shown = (f: Figure) => (f.failed ? T.failed : f.mixed ? T.mixed : f.value);
  return {
    event: d.test ? ('test' as const) : alert ? (alert.event === 'firing' || alert.event === 'resolved' ? (`alert.${alert.event}` as const) : ('alert' as const)) : ('delivery' as const),
    title: mail.subject,
    lines: [...periods, `${T.asOf} ${moment(d.loadedAt, l, d.timeZone)}`, ...(alert ? [alertHeading(alert, l), ...alertLines(alert, l)] : []), ...(d.summary ? [`${d.summary} (${T.summaryBy})`] : [])],
    figures: d.figures.map((f) => ({ label: f.label, value: shown(f), ...(f.change ? { change: `${changeNumber(f.change, T)} ${f.change.against === 'first' ? T.first : T.previous}` } : {}) })),
    url: d.url,
    open: T.open,
    footer: `${d.scheduledBy} · ${d.team}`,
  };
}

const CHANNEL_TEST: Record<Lang, { line: string; example: string; open: string }> = {
  en: { line: 'A test from the team’s settings: deliveries and alerts posted here look like this.', example: 'Example', open: 'Open the team’s channels' },
  es: { line: 'Una prueba desde los ajustes del equipo: así se ven aquí los envíos y las alertas.', example: 'Ejemplo', open: 'Abrir los canales del equipo' },
  pt: { line: 'Um teste das configurações da equipe: envios e alertas publicados aqui ficam assim.', example: 'Exemplo', open: 'Abrir os canais da equipe' },
  fr: { line: 'Un test depuis les réglages de l’équipe : les envois et les alertes publiés ici ressemblent à ceci.', example: 'Exemple', open: 'Ouvrir les canaux de l’équipe' },
};

/** What a channel's test says, in the team's language: a delivery's look, with an example figure. */
export function channelTestNotice(d: { team: string; teamName: string; by: string; url: string }, l: MailLocale): ChannelNotice {
  const lang = mailLanguage(l);
  const C = CHANNEL_TEST[lang];
  const locale = dateLocale(l);
  const value = new Intl.NumberFormat(locale).format(1234);
  const change = new Intl.NumberFormat(locale, { style: 'percent' }).format(0.05);
  return {
    event: 'test',
    title: `Statzy · ${d.teamName}`,
    lines: [C.line],
    figures: [{ label: C.example, value, change: `▲ ${change} ${TEXT[lang].previous}` }],
    url: d.url,
    open: C.open,
    footer: d.by,
    team: d.team,
    team_name: d.teamName,
  };
}

/** A figure's change as written for a reader: with its unit in their language when it is in percentage points. */
const changeNumber = (c: NonNullable<Figure['change']>, T: { points: string }) => (c.points ? `${c.text} ${T.points}` : c.text);

export function deliveryMail(d: Delivery, l: MailLocale): MailMessage {
  const lang = mailLanguage(l);
  const T = TEXT[lang];
  const periods = d.periods.map((p) => (d.periods.length > 1 ? `${p.label}: ` : '') + periodText(p, l));
  const alert = d.alert ?? null;
  const subject = `${d.test ? `[${T.testSubject}] ` : ''}${
    alert
      ? `${alert.event === 'firing' || alert.event === 'resolved' ? alertHeading(alert, l) : conditionSentence(alert, l)} · ${d.title}`
      : `${d.title}${d.periods[0] ? ` · ${presetName(d.periods[0].preset, lang) ?? periodText(d.periods[0], l)}` : ''}`
  }`;
  const asOf = `${T.asOf} ${moment(d.loadedAt, l, d.timeZone)}`;
  const shown = (f: Figure) => (f.failed ? T.failed : f.mixed ? T.mixed : f.value);
  const changeText = (f: Figure) => (f.change ? `${changeNumber(f.change, T)}${f.change.tone === 'good' ? ' ✓' : f.change.tone === 'bad' ? ' ⚠' : ''} ${f.change.against === 'first' ? T.first : T.previous}` : '');
  const when = describeWhen(d.when, d.timeZone, l);
  const said = alert ? { test: T.alert.test, why: T.alert.why, whyOutside: T.alert.whyOutside, when: lowerFirst(when) } : { test: T.test, why: T.why, whyOutside: T.whyOutside, when };
  const why = d.test ? said.test : d.outside ? said.whyOutside(d.scheduledBy, d.team, said.when) : said.why(d.scheduledBy, d.team, said.when);
  const heading = alert ? alertHeading(alert, l) : '';
  const lines = alert ? alertLines(alert, l) : [];
  const attached = attachedText(d.attachments, lang, d.dataFormat, d.filesLeftOut);
  const noFigures = d.outside ? T.noFiguresOutside : T.noFigures;
  const someFailed = d.outside ? T.someFailedOutside : T.someFailed;

  const text = [
    d.title,
    ...periods,
    asOf,
    ...(alert ? ['', heading, ...lines] : []),
    ...(d.summary ? ['', d.summary, T.summaryBy] : []),
    '',
    // An alert's email is about its condition: without key figures it says nothing more.
    ...(d.figures.length ? d.figures.map((f) => `${f.label}: ${shown(f)}${f.change ? ` (${changeText(f)})` : ''}`) : alert ? [] : [noFigures]),
    ...(d.failedSources ? ['', someFailed(d.failedSources)] : []),
    ...(attached ? ['', attached] : []),
    ...(d.outside ? [] : ['', `${T.open}: ${d.url}`]),
    '',
    why,
    ...(d.stopUrl ? [`${T.stop}: ${d.stopUrl}`] : []),
  ].join('\n');

  // Rows of three, or of two when that leaves none alone (two or four figures).
  const columns = d.figures.length === 1 ? 1 : d.figures.length === 2 || d.figures.length === 4 ? 2 : 3;
  const width = `${Math.floor(100 / columns)}%`;
  const cells = d.figures.map(
    (f) => `<td style="width:${width};padding:12px;vertical-align:top;border:1px solid #e5e7eb;border-radius:8px;">
<div style="font-size:12px;color:#6b7280;margin-bottom:4px;">${esc(f.label)}</div>
<div style="font-size:22px;font-weight:700;color:${f.failed || f.mixed ? '#6b7280' : '#111827'};${f.failed || f.mixed ? 'font-size:14px;' : ''}">${esc(shown(f))}</div>
${f.change ? `<div style="font-size:12px;margin-top:4px;color:${TONE[f.change.tone]};">${esc(changeText(f))}</div>` : ''}
</td>`,
  );
  const rows: string[] = [];
  for (let i = 0; i < cells.length; i += columns) {
    const row = cells.slice(i, i + columns);
    while (row.length < columns) row.push(`<td style="width:${width};"></td>`);
    rows.push(`<tr>${row.join('')}</tr>`);
  }
  const html = `<!doctype html>
<html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(d.title)}</title></head>
<body style="margin:0;padding:24px;background:#f3f4f6;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111827;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:640px;margin:0 auto;background:#ffffff;border-radius:12px;">
<tr><td style="padding:24px 24px 8px;">
${d.test ? `<p style="margin:0 0 12px;padding:8px 12px;background:#ecfdf5;border-radius:6px;font-size:13px;color:#065f46;">${esc(said.test)}</p>` : ''}
<h1 style="margin:0 0 6px;font-size:22px;line-height:28px;">${esc(d.title)}</h1>
${periods.map((p) => `<p style="margin:0;font-size:14px;color:#374151;">${esc(p)}</p>`).join('\n')}
<p style="margin:4px 0 0;font-size:12px;color:#6b7280;">${esc(asOf)}</p>
</td></tr>
${
  alert
    ? `<tr><td style="padding:12px 24px 0;">
<div style="padding:12px 14px;border:1px solid ${BANNER[alert.event].border};background:${BANNER[alert.event].background};border-radius:8px;color:${BANNER[alert.event].color};">
<div style="font-size:15px;font-weight:700;line-height:21px;">${esc(heading)}</div>
${lines.map((x) => `<div style="font-size:13px;margin-top:4px;">${esc(x)}</div>`).join('\n')}
</div>
</td></tr>`
    : ''
}
${
  d.summary
    ? `<tr><td style="padding:12px 24px 0;">
<p style="margin:0;font-size:15px;line-height:22px;color:#111827;">${esc(d.summary)}</p>
<p style="margin:4px 0 0;font-size:12px;color:#6b7280;">${esc(T.summaryBy)}</p>
</td></tr>`
    : ''
}
<tr><td style="padding:12px 20px;">
${
  d.figures.length
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="6">${rows.join('\n')}</table>`
    : alert
      ? ''
      : `<p style="margin:0 4px;font-size:14px;color:#374151;">${esc(noFigures)}</p>`
}
${d.failedSources ? `<p style="margin:12px 4px 0;font-size:13px;color:#b45309;">⚠ ${esc(someFailed(d.failedSources))}</p>` : ''}
${attached ? `<p style="margin:12px 4px 0;font-size:13px;color:#374151;">${esc(attached)}</p>` : ''}
</td></tr>
${
  d.outside
    ? ''
    : `<tr><td style="padding:8px 24px 24px;">
<a href="${esc(d.url)}" style="display:inline-block;padding:10px 16px;background:#047857;color:#ffffff;text-decoration:none;border-radius:6px;font-size:14px;font-weight:600;">${esc(T.open)}</a>
</td></tr>`
}
<tr><td style="padding:16px 24px;border-top:1px solid #e5e7eb;font-size:12px;color:#6b7280;">${esc(why)}${
    d.stopUrl ? ` <a href="${esc(d.stopUrl)}" style="color:#6b7280;">${esc(T.stop)}</a>` : ''
  }</td></tr>
</table>
</body></html>`;
  return {
    to: d.to,
    subject,
    text,
    html,
    attachments: d.attachments,
    // One click in the mail program stops it (RFC 8058): it posts to the same link.
    ...(d.stopUrl ? { headers: { 'List-Unsubscribe': `<${d.stopUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } } : {}),
  };
}
