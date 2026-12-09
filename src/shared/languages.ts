/**
 * The languages of the platform, for the web app and the server alike: the
 * interface, the emails, the server's own pages and the sample data come in
 * each of them. English is the reference; every other language has the same
 * texts, and a missing one does not compile.
 *
 * To add a language: its code and name here, then its catalogs (the web app's
 * web/src/locales, and the server's TEXT objects, which TypeScript lists).
 */

/** Each language named in its own language. */
export const LANGUAGES = { en: 'English', es: 'Español', pt: 'Português', fr: 'Français' } as const;
export type Language = keyof typeof LANGUAGES;
export const LANGUAGE_CODES = Object.keys(LANGUAGES) as Language[];

/** A language of the platform from a code or a locale ("pt-BR", "fr_FR"), or null when it is not one. */
export function toLanguage(value: string | null | undefined): Language | null {
  const code = (value ?? '').split(/[-_]/)[0]?.toLowerCase() ?? '';
  return Object.hasOwn(LANGUAGES, code) ? (code as Language) : null;
}

/** The language of a locale, or English when the platform does not speak it. */
export const languageOf = (value: string | null | undefined): Language => toLanguage(value) ?? 'en';
