import type { MailMessage } from '../mail.js';
import { languageOf, type Language } from '../shared/languages.js';
import { mailHtml } from '../mail/layout.js';

/** An email telling someone about a comment on a dashboard: they were mentioned, or someone replied in a thread they wrote in. */
export interface CommentMailInput {
  to: string;
  why: 'mention' | 'reply';
  author: string;
  dashboard: string;
  block: string;
  body: string;
  /** Opens the dashboard with the thread. */
  url: string;
  /** The reader's language, or the installation's locale. */
  language: string;
}

const TEXT = {
  en: {
    mention: (who: string, title: string) => `${who} mentioned you in "${title}"`,
    reply: (who: string, title: string) => `${who} replied in a thread of "${title}"`,
    on: (block: string) => `On the block "${block}":`,
    open: 'Open the comment',
    why: {
      mention: 'You get this email because you were mentioned in a comment.',
      reply: 'You get this email because you wrote in this thread.',
    },
    off: 'To stop these emails, turn them off in the app: the bell, then its settings.',
  },
  es: {
    mention: (who: string, title: string) => `${who} te mencionó en «${title}»`,
    reply: (who: string, title: string) => `${who} respondió en un hilo de «${title}»`,
    on: (block: string) => `En el bloque «${block}»:`,
    open: 'Abrir el comentario',
    why: {
      mention: 'Recibes este correo porque te mencionaron en un comentario.',
      reply: 'Recibes este correo porque escribiste en este hilo.',
    },
    off: 'Para dejar de recibirlos, apágalos en la aplicación: la campana y luego sus ajustes.',
  },
  pt: {
    mention: (who: string, title: string) => `${who} mencionou você em "${title}"`,
    reply: (who: string, title: string) => `${who} respondeu em uma conversa de "${title}"`,
    on: (block: string) => `No bloco "${block}":`,
    open: 'Abrir o comentário',
    why: {
      mention: 'Você recebe este e-mail porque foi mencionado em um comentário.',
      reply: 'Você recebe este e-mail porque escreveu nesta conversa.',
    },
    off: 'Para parar de recebê-los, desative-os no aplicativo: o sino e depois as configurações.',
  },
  fr: {
    mention: (who: string, title: string) => `${who} vous a mentionné dans « ${title} »`,
    reply: (who: string, title: string) => `${who} a répondu dans une discussion de « ${title} »`,
    on: (block: string) => `Sur le bloc « ${block} » :`,
    open: 'Ouvrir le commentaire',
    why: {
      mention: 'Vous recevez cet e-mail parce que vous avez été mentionné dans un commentaire.',
      reply: 'Vous recevez cet e-mail parce que vous avez écrit dans cette discussion.',
    },
    off: 'Pour ne plus les recevoir, désactivez-les dans l’application : la cloche, puis ses réglages.',
  },
} satisfies Record<Language, unknown>;

export function commentMail(m: CommentMailInput): MailMessage {
  const lang = languageOf(m.language);
  const T = TEXT[lang];
  const subject = (m.why === 'mention' ? T.mention : T.reply)(m.author, m.dashboard);
  const quote = m.body.length > 600 ? `${m.body.slice(0, 600)}…` : m.body;
  const text = [subject, '', T.on(m.block), quote, '', `${T.open}: ${m.url}`, '', T.why[m.why], T.off].join('\n');
  const html = mailHtml({ lang, heading: subject, meta: T.on(m.block), lines: [], quote, action: { label: T.open, url: m.url }, footer: `${T.why[m.why]} ${T.off}` });
  return { to: m.to, subject, text, html };
}
