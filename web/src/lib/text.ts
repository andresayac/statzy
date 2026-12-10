/**
 * Text as a search compares it: without accents and in lower case, so
 * "jose" finds "José" and "PERU" finds "Perú". One rule for every search box.
 */
export function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase();
}

/** Whether `haystack` holds what was typed, accents and case aside. An empty search matches everything. */
export function matches(haystack: string, typed: string): boolean {
  const q = fold(typed.trim());
  return !q || fold(haystack).includes(q);
}
