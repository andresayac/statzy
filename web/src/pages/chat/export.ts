import type { AnalysisAnswer } from '../../api';
import { t } from '../../i18n';

/**
 * An answer taken out of the chat: as markdown to copy or save, and a table's
 * rows as CSV, built in the browser from what is already loaded.
 */

const CONFIDENCE: Record<string, 'ana.confidence.confirmed' | 'ana.confidence.likely' | 'ana.confidence.inconclusive'> = {
  confirmed: 'ana.confidence.confirmed',
  likely: 'ana.confidence.likely',
  inconclusive: 'ana.confidence.inconclusive',
};

const cites = (ids: string[]) => (ids.length ? ` (${ids.join(', ')})` : '');

/** An analysis answer as markdown: its conclusion, findings with their confidence and evidence, and the rest. */
export function answerToMarkdown(answer: AnalysisAnswer): string {
  const out: string[] = [answer.conclusion, ''];
  const list = (title: string, lines: string[]) => {
    if (!lines.length) return;
    out.push(`## ${title}`, '', ...lines.map((l) => `- ${l}`), '');
  };
  list(
    t('ana.findings'),
    answer.findings.map((f) => `**${CONFIDENCE[f.confidence] ? t(CONFIDENCE[f.confidence]!) : f.confidence}**: ${f.text}${cites(f.evidence)}`),
  );
  list(
    t('ana.ruledOut'),
    answer.ruled_out.map((r) => `**${r.explanation}** ${r.why}${cites(r.evidence)}`),
  );
  list(t('ana.unverified'), answer.unverified);
  if (answer.next_step) out.push(`## ${t('ana.nextStep')}`, '', answer.next_step, '');
  return `${out.join('\n').trim()}\n`;
}

/** Rows as CSV: a header of the column names, values quoted when they need it. */
export function toCsv(columns: { name: string }[], rows: unknown[][]): string {
  const cell = (v: unknown) => {
    if (v === null || v === undefined) return '';
    const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return `${[columns.map((c) => cell(c.name)).join(','), ...rows.map((r) => r.map(cell).join(','))].join('\n')}\n`;
}

/** A file name from a title: letters, digits and dashes. */
export function fileName(title: string, extension: string): string {
  const base = title
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return `${base || 'answer'}.${extension}`;
}

/** Saves text as a file through the browser. */
export function downloadText(text: string, name: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Copies text to the clipboard; false where the browser does not allow it. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
