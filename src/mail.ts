import { createTransport } from 'nodemailer';
import { log } from './log.js';
import type { Role } from './admin.js';
import type { Db } from './db.js';
import { metrics } from './metrics.js';
import { languageOf, toLanguage, type Language } from './shared/languages.js';
import { mailHtml } from './mail/layout.js';

/** Outgoing mail. Optional: without it, invitation and reset links are shown to copy. */

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  /** The same message laid out, for clients that show HTML; text stays for the others. */
  html?: string;
  attachments?: MailAttachment[];
  /** Extra headers, such as List-Unsubscribe. */
  headers?: Record<string, string>;
}

/** A file sent with a message: text (a CSV) or bytes (a PDF). */
export interface MailAttachment {
  filename: string;
  content: string | Buffer;
  contentType: string;
}

export interface Mailer {
  send(message: MailMessage): Promise<void>;
}

/** Locale and time zone of the team or the installation: emails follow them, in the reader's language when they chose one. */
export interface MailLocale {
  locale: string;
  timeZone: string;
  /** The language the person who reads it chose; else the locale's. */
  language?: Language | null | undefined;
}

/** The language an email is written in. */
export const mailLanguage = (l: MailLocale): Language => l.language ?? languageOf(l.locale);

/**
 * The language each of these addresses chose, by address in lower case.
 * Addresses without an account, or whose owner chose none, are not in it:
 * their email follows the team's language.
 */
export async function chosenLanguages(db: Db, emails: string[]): Promise<Map<string, Language>> {
  if (!emails.length) return new Map();
  const rows = await db.query<{ email: string; language: string }>(
    'SELECT lower(email) AS email, language FROM users WHERE lower(email) = ANY($1::text[]) AND language IS NOT NULL',
    [[...new Set(emails.map((e) => e.toLowerCase()))]],
  );
  return new Map(rows.flatMap((r) => (toLanguage(r.language) ? [[r.email, toLanguage(r.language)!] as const] : [])));
}

/** The locale dates and numbers are written in: the region's, unless the reader reads another language. */
export const dateLocale = (l: MailLocale): string => (l.language && l.language !== toLanguage(l.locale) ? l.language : l.locale);

/** A mailer that counts what it sends, and what the mail server refused, for /metrics. */
export function countedMailer(mailer: Mailer): Mailer {
  return {
    async send(message) {
      try {
        await mailer.send(message);
        metrics.emails.inc({ outcome: 'sent' });
      } catch (err) {
        metrics.emails.inc({ outcome: 'failed' });
        throw err;
      }
    },
  };
}

export function createSmtpMailer(options: { smtpUrl: string; from: string }): Mailer {
  // A mail server that does not answer gives up after 10 seconds, not nodemailer's two minutes:
  // inviting someone waits for it. The emails of a delivery share a few connections
  // instead of opening one each (pool=false in SMTP_URL turns that off).
  // (nodemailer reads these options from the address's query; settings already in SMTP_URL win.)
  const url = new URL(options.smtpUrl);
  for (const [key, value] of [
    ['pool', 'true'],
    ['connectionTimeout', '10000'],
    ['greetingTimeout', '10000'],
    ['socketTimeout', '20000'],
  ] as const) {
    if (!url.searchParams.has(key)) url.searchParams.set(key, value);
  }
  const transport = createTransport(url.toString());
  return {
    async send(message) {
      await transport.sendMail({
        from: options.from,
        to: message.to,
        subject: message.subject,
        text: message.text,
        ...(message.html ? { html: message.html } : {}),
        ...(message.attachments?.length ? { attachments: message.attachments } : {}),
        ...(message.headers ? { headers: message.headers } : {}),
      });
    },
  };
}

/** Sends when a mailer is configured. Never throws: a failed send falls back to the link. */
export async function trySend(mailer: Mailer | undefined, message: MailMessage): Promise<boolean> {
  if (!mailer) return false;
  try {
    await mailer.send(message);
    return true;
  } catch (err) {
    log.error('mail', 'The mail server did not take a message', err);
    return false;
  }
}

function when(date: Date, l: MailLocale): string {
  try {
    return new Intl.DateTimeFormat(dateLocale(l), { dateStyle: 'long', timeStyle: 'short', timeZone: l.timeZone }).format(date);
  } catch {
    return date.toUTCString();
  }
}

interface Invitation {
  invitedBy: string;
  team: string;
  organization: string;
  role: string;
  until: string;
}

const TEXT = {
  en: {
    roles: { lead: 'lead', editor: 'editor', viewer: 'viewer' },
    teamSubject: (i: Invitation) => `${i.invitedBy} invited you to ${i.team} (${i.organization})`,
    organizationSubject: (i: Invitation) => `${i.invitedBy} invited you to administer ${i.organization}`,
    teamText: (i: Invitation) => `${i.invitedBy} invited you to the ${i.team} team of ${i.organization} as ${i.role}.`,
    organizationText: (i: Invitation) => `${i.invitedBy} invited you to administer the ${i.organization} organization: create its teams and appoint their leads.`,
    accept: 'Open this link to accept:',
    acceptButton: 'Accept the invitation',
    resetButton: 'Choose a new password',
    invitationUntil: (until: string) => `The link works until ${until}. If you were not expecting this, ignore this email.`,
    resetSubject: 'Set a new password',
    resetAsked: 'Someone asked to set a new password for this email.',
    resetOpen: 'Open this link to choose a new one:',
    resetUntil: (until: string) => `The link works once, until ${until}. If it was not you, ignore this email: your password does not change.`,
  },
  es: {
    roles: { lead: 'responsable', editor: 'editor', viewer: 'lector' },
    teamSubject: (i: Invitation) => `${i.invitedBy} te ha invitado a ${i.team} (${i.organization})`,
    organizationSubject: (i: Invitation) => `${i.invitedBy} te ha invitado a administrar ${i.organization}`,
    teamText: (i: Invitation) => `${i.invitedBy} te ha invitado al equipo ${i.team} de ${i.organization} como ${i.role}.`,
    organizationText: (i: Invitation) => `${i.invitedBy} te ha invitado a administrar la organización ${i.organization}: crear sus equipos y nombrar a sus responsables.`,
    accept: 'Abre este enlace para aceptar:',
    acceptButton: 'Aceptar la invitación',
    resetButton: 'Elegir una contraseña nueva',
    invitationUntil: (until: string) => `El enlace funciona hasta el ${until}. Si no esperabas esta invitación, ignora este correo.`,
    resetSubject: 'Elige una contraseña nueva',
    resetAsked: 'Alguien ha pedido una contraseña nueva para este correo.',
    resetOpen: 'Abre este enlace para elegirla:',
    resetUntil: (until: string) => `El enlace funciona una sola vez, hasta el ${until}. Si no has sido tú, ignora este correo: tu contraseña no cambia.`,
  },
  pt: {
    roles: { lead: 'responsável', editor: 'editor', viewer: 'leitor' },
    teamSubject: (i: Invitation) => `${i.invitedBy} convidou você para ${i.team} (${i.organization})`,
    organizationSubject: (i: Invitation) => `${i.invitedBy} convidou você para administrar ${i.organization}`,
    teamText: (i: Invitation) => `${i.invitedBy} convidou você para a equipe ${i.team} de ${i.organization} como ${i.role}.`,
    organizationText: (i: Invitation) => `${i.invitedBy} convidou você para administrar a organização ${i.organization}: criar as equipes e nomear os responsáveis.`,
    accept: 'Abra este link para aceitar:',
    acceptButton: 'Aceitar o convite',
    resetButton: 'Escolher uma nova senha',
    invitationUntil: (until: string) => `O link funciona até ${until}. Se você não esperava este convite, ignore este e-mail.`,
    resetSubject: 'Defina uma nova senha',
    resetAsked: 'Alguém pediu uma nova senha para este e-mail.',
    resetOpen: 'Abra este link para escolher uma:',
    resetUntil: (until: string) => `O link funciona uma única vez, até ${until}. Se não foi você, ignore este e-mail: sua senha não muda.`,
  },
  fr: {
    roles: { lead: 'responsable', editor: 'éditeur', viewer: 'lecteur' },
    teamSubject: (i: Invitation) => `${i.invitedBy} vous a invité à rejoindre ${i.team} (${i.organization})`,
    organizationSubject: (i: Invitation) => `${i.invitedBy} vous a invité à administrer ${i.organization}`,
    teamText: (i: Invitation) => `${i.invitedBy} vous a invité dans l’équipe ${i.team} de ${i.organization} en tant que ${i.role}.`,
    organizationText: (i: Invitation) => `${i.invitedBy} vous a invité à administrer l’organisation ${i.organization} : créer ses équipes et nommer leurs responsables.`,
    accept: 'Ouvrez ce lien pour accepter :',
    acceptButton: 'Accepter l’invitation',
    resetButton: 'Choisir un nouveau mot de passe',
    invitationUntil: (until: string) => `Le lien fonctionne jusqu’au ${until}. Si vous n’attendiez pas cette invitation, ignorez cet e-mail.`,
    resetSubject: 'Choisissez un nouveau mot de passe',
    resetAsked: 'Quelqu’un a demandé un nouveau mot de passe pour cette adresse.',
    resetOpen: 'Ouvrez ce lien pour le choisir :',
    resetUntil: (until: string) => `Le lien ne fonctionne qu’une fois, jusqu’au ${until}. Si ce n’était pas vous, ignorez cet e-mail : votre mot de passe ne change pas.`,
  },
} satisfies Record<Language, unknown>;

export function invitationMail(
  input: {
    to: string;
    url: string;
    invitedBy: string;
    kind: 'team' | 'organization';
    team?: string;
    organization: string;
    role?: Role;
    expiresAt: Date;
  },
  l: MailLocale,
): MailMessage {
  const T = TEXT[mailLanguage(l)];
  const until = when(input.expiresAt, l);
  const i: Invitation = { invitedBy: input.invitedBy, team: input.team ?? '', organization: input.organization, role: input.role ? T.roles[input.role] : '', until };
  const team = input.kind === 'team';
  return {
    to: input.to,
    subject: team ? T.teamSubject(i) : T.organizationSubject(i),
    text: [team ? T.teamText(i) : T.organizationText(i), '', T.accept, input.url, '', T.invitationUntil(until)].join('\n'),
    html: mailHtml({
      lang: mailLanguage(l),
      heading: team ? T.teamSubject(i) : T.organizationSubject(i),
      lines: [team ? T.teamText(i) : T.organizationText(i)],
      action: { label: T.acceptButton, url: input.url },
      after: [T.invitationUntil(until)],
    }),
  };
}

const ALERT = {
  en: {
    subject: 'Someone has your password',
    change: 'Change my password',
    what: (at: string, from: string) => `On ${at} someone signed in with your password${from ? ` from ${from}` : ''} and then typed many wrong verification codes. Your two-step sign-in stopped them.`,
    notYou: 'If it was not you, change your password now:',
    you: 'If it was you, there is nothing to do: wait a while and sign in again with the code your app shows.',
  },
  es: {
    subject: 'Alguien tiene tu contraseña',
    change: 'Cambiar mi contraseña',
    what: (at: string, from: string) => `El ${at} alguien entró con tu contraseña${from ? ` desde ${from}` : ''} y luego escribió muchos códigos de verificación equivocados. Tu verificación en dos pasos lo detuvo.`,
    notYou: 'Si no has sido tú, cambia tu contraseña ahora:',
    you: 'Si has sido tú, no hace falta hacer nada: espera un rato y vuelve a entrar con el código que muestra tu app.',
  },
  pt: {
    subject: 'Alguém tem a sua senha',
    change: 'Alterar minha senha',
    what: (at: string, from: string) => `Em ${at} alguém entrou com a sua senha${from ? ` a partir de ${from}` : ''} e depois digitou muitos códigos de verificação errados. Sua verificação em duas etapas o impediu.`,
    notYou: 'Se não foi você, altere sua senha agora:',
    you: 'Se foi você, não é preciso fazer nada: aguarde um pouco e entre de novo com o código que seu app mostra.',
  },
  fr: {
    subject: 'Quelqu’un connaît votre mot de passe',
    change: 'Changer mon mot de passe',
    what: (at: string, from: string) => `Le ${at}, quelqu’un s’est connecté avec votre mot de passe${from ? ` depuis ${from}` : ''} puis a saisi de nombreux codes de vérification erronés. Votre validation en deux étapes l’a arrêté.`,
    notYou: 'Si ce n’était pas vous, changez votre mot de passe maintenant :',
    you: 'Si c’était vous, il n’y a rien à faire : patientez un moment et reconnectez-vous avec le code qu’affiche votre application.',
  },
} satisfies Record<Language, unknown>;

/**
 * Someone typed the person's password and then many wrong codes: whoever it
 * was knows the password. Sent at most once a day.
 */
export function twoFactorAlertMail(input: { to: string; at: Date; address: string | null; url: string }, l: MailLocale): MailMessage {
  const T = ALERT[mailLanguage(l)];
  return {
    to: input.to,
    subject: T.subject,
    text: [T.what(when(input.at, l), input.address ?? ''), '', T.notYou, input.url, '', T.you].join('\n'),
    html: mailHtml({
      lang: mailLanguage(l),
      heading: T.subject,
      lines: [T.what(when(input.at, l), input.address ?? ''), T.notYou],
      action: { label: T.change, url: input.url },
      after: [T.you],
    }),
  };
}

export function resetMail(input: { to: string; url: string; expiresAt: Date }, l: MailLocale): MailMessage {
  const T = TEXT[mailLanguage(l)];
  return {
    to: input.to,
    subject: T.resetSubject,
    text: [T.resetAsked, '', T.resetOpen, input.url, '', T.resetUntil(when(input.expiresAt, l))].join('\n'),
    html: mailHtml({
      lang: mailLanguage(l),
      heading: T.resetSubject,
      lines: [T.resetAsked],
      action: { label: T.resetButton, url: input.url },
      after: [T.resetUntil(when(input.expiresAt, l))],
    }),
  };
}
