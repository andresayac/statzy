import { describe, expect, it } from 'vitest';
import { commentMail } from '../src/dashboards/comment-mail.js';
import { dateLocale, invitationMail, mailLanguage, resetMail } from '../src/mail.js';
import { deliveryMail, describeWhen, type Delivery } from '../src/schedules/mail.js';
import { LANGUAGE_CODES, languageOf, toLanguage } from '../src/shared/languages.js';

/*
 * The platform's languages on the server: the emails and pages come in the
 * reader's language when they chose one, else in the team's; dates follow
 * the team's region unless the reader reads another language.
 */

describe('languages', () => {
  it('are found in codes and locales, and anything else is English', () => {
    expect(LANGUAGE_CODES).toEqual(['en', 'es', 'pt', 'fr']);
    expect(toLanguage('pt-BR')).toBe('pt');
    expect(toLanguage('fr_CA')).toBe('fr');
    expect(toLanguage('ES')).toBe('es');
    expect(toLanguage('de-DE')).toBeNull();
    // A name objects inherit is not a language.
    expect(toLanguage('constructor')).toBeNull();
    expect(languageOf('de-DE')).toBe('en');
    expect(languageOf(undefined)).toBe('en');
  });

  it('write an email in the reader’s language, with dates in the team’s region unless they read another one', () => {
    expect(mailLanguage({ locale: 'es-CO', timeZone: 'UTC' })).toBe('es');
    expect(mailLanguage({ locale: 'es-CO', timeZone: 'UTC', language: 'fr' })).toBe('fr');
    expect(dateLocale({ locale: 'es-CO', timeZone: 'UTC' })).toBe('es-CO');
    expect(dateLocale({ locale: 'es-CO', timeZone: 'UTC', language: 'es' })).toBe('es-CO');
    expect(dateLocale({ locale: 'es-CO', timeZone: 'UTC', language: 'pt' })).toBe('pt');
    // A region the platform does not speak keeps its dates, whatever the text.
    expect(dateLocale({ locale: 'de-DE', timeZone: 'UTC' })).toBe('de-DE');
  });
});

describe('when a delivery goes, in words', () => {
  const at = (frequency: 'hourly' | 'daily' | 'weekdays' | 'weekly' | 'monthly', weekday: number | null = null) => ({
    frequency,
    weekday,
    month_day: frequency === 'monthly' ? 5 : null,
    hour: 8,
  });

  it('in Portuguese, with the gender of each day', () => {
    const pt = { locale: 'pt-BR', timeZone: 'America/Sao_Paulo' };
    expect(describeWhen(at('hourly'), 'UTC', pt)).toBe('A cada hora (UTC)');
    expect(describeWhen(at('weekdays'), 'UTC', pt)).toBe('De segunda a sexta às 08:00 (UTC)');
    expect(describeWhen(at('weekly', 1), 'UTC', pt)).toBe('Toda segunda-feira às 08:00 (UTC)');
    expect(describeWhen(at('weekly', 6), 'UTC', pt)).toBe('Todo sábado às 08:00 (UTC)');
    expect(describeWhen(at('monthly'), 'UTC', pt)).toBe('No dia 5 de cada mês às 08:00 (UTC)');
  });

  it('in French', () => {
    const fr = { locale: 'fr-FR', timeZone: 'Europe/Paris' };
    expect(describeWhen(at('daily'), 'Europe/Paris', fr)).toBe('Tous les jours à 08:00 (Europe/Paris)');
    expect(describeWhen(at('weekly', 3), 'Europe/Paris', fr)).toBe('Chaque mercredi à 08:00 (Europe/Paris)');
    expect(describeWhen(at('monthly'), 'Europe/Paris', fr)).toBe('Le 5 de chaque mois à 08:00 (Europe/Paris)');
  });
});

describe('emails in Portuguese and French', () => {
  const expiresAt = new Date('2026-12-10T10:00:00Z');

  it('invite and reset a password', () => {
    const fr = invitationMail(
      { to: 'a@b.c', url: 'https://x/invite/t', invitedBy: 'Ana', kind: 'team', team: 'Ventes', organization: 'Acme', role: 'viewer', expiresAt },
      { locale: 'fr-FR', timeZone: 'Europe/Paris' },
    );
    expect(fr.subject).toBe('Ana vous a invité à rejoindre Ventes (Acme)');
    expect(fr.text).toContain('en tant que lecteur.');
    expect(fr.text).toContain('10 décembre 2026');
    const pt = resetMail({ to: 'a@b.c', url: 'https://x/reset/t', expiresAt }, { locale: 'en-US', timeZone: 'UTC', language: 'pt' });
    expect(pt.subject).toBe('Defina uma nova senha');
    expect(pt.text).toContain('10 de dezembro de 2026');
  });

  it('send a scheduled delivery in the reader’s language', () => {
    const delivery: Delivery = {
      to: 'a@b.c',
      title: 'Sales',
      team: 'Brasil',
      url: 'http://x/d/s',
      periods: [{ label: 'Period', preset: 'last_7_days', range: { preset: 'last_7_days', from: '2026-11-25', to: '2026-12-01', previous_from: '', previous_to: '' } }],
      figures: [{ label: 'Total', value: '10', change: null, failed: false, mixed: false }],
      loadedAt: new Date('2026-12-01T07:00:00Z'),
      scheduledBy: 'Ana',
      when: { frequency: 'daily', weekday: null, month_day: null, hour: 8 },
      timeZone: 'America/Sao_Paulo',
      failedSources: 0,
      attachments: [],
      test: true,
    };
    const pt = deliveryMail(delivery, { locale: 'es-ES', timeZone: 'America/Sao_Paulo', language: 'pt' });
    expect(pt.subject).toBe('[Teste] Sales · Últimos 7 dias');
    expect(pt.text).toContain('Abrir o painel: http://x/d/s');
    expect(pt.html).toContain('<html lang="pt">');
    const fr = deliveryMail(delivery, { locale: 'fr-FR', timeZone: 'Europe/Paris' });
    expect(fr.subject).toBe('[Test] Sales · 7 derniers jours');
    expect(fr.text).toContain('Ouvrir le tableau de bord');
  });

  it('tell about a comment', () => {
    const pt = commentMail({ to: 'a@b.c', why: 'mention', author: 'Ana', dashboard: 'Vendas', block: 'kpis', body: 'Olha isto', url: 'http://x', language: 'pt' });
    expect(pt.subject).toBe('Ana mencionou você em "Vendas"');
    expect(pt.html).toContain('<html lang="pt">');
    const fr = commentMail({ to: 'a@b.c', why: 'reply', author: 'Ana', dashboard: 'Ventes', block: 'kpis', body: 'Voilà', url: 'http://x', language: 'fr-FR' });
    expect(fr.subject).toBe('Ana a répondu dans une discussion de « Ventes »');
  });
});
