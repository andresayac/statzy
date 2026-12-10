/**
 * One look for the platform's emails: a card on a light page with a heading,
 * a few lines, an optional quote, one button and a footer, in inline styles
 * that mail programs keep. Each message has its plain text too, for programs
 * that show no HTML.
 */

export const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The layout's accent: the platform's emerald. */
const ACCENT = '#047857';

export interface MailParts {
  /** The language of the text, for the page and for screen readers. */
  lang: string;
  heading: string;
  /** A short line under the heading. */
  meta?: string;
  /** Paragraphs, as plain text. */
  lines: string[];
  /** A quoted text (a comment). */
  quote?: string;
  action?: { label: string; url: string };
  /** Lines after the button: until when a link works, what to do if it was not you. */
  after?: string[];
  footer?: string;
}

export function mailHtml(p: MailParts): string {
  const paragraph = (t: string) => `<p style="margin:0 0 12px;font-size:15px;line-height:22px;">${esc(t)}</p>`;
  return `<!doctype html>
<html lang="${esc(p.lang)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(p.heading)}</title></head>
<body style="margin:0;padding:24px;background:#f3f4f6;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111827;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:12px;">
<tr><td style="padding:24px 24px 8px;">
<h1 style="margin:0 0 6px;font-size:18px;line-height:25px;">${esc(p.heading)}</h1>
${p.meta ? `<p style="margin:0;font-size:13px;color:#6b7280;">${esc(p.meta)}</p>\n` : ''}</td></tr>
<tr><td style="padding:8px 24px;">
${p.lines.map(paragraph).join('\n')}${p.quote ? `\n<blockquote style="margin:0;padding:10px 14px;border-left:3px solid ${ACCENT};background:#f9fafb;font-size:15px;line-height:22px;white-space:pre-wrap;">${esc(p.quote)}</blockquote>` : ''}
</td></tr>${
    p.action
      ? `\n<tr><td style="padding:8px 24px 16px;">
<a href="${esc(p.action.url)}" style="display:inline-block;padding:10px 16px;background:${ACCENT};color:#ffffff;text-decoration:none;border-radius:6px;font-size:14px;font-weight:600;">${esc(p.action.label)}</a>
<p style="margin:10px 0 0;font-size:12px;line-height:18px;color:#6b7280;word-break:break-all;">${esc(p.action.url)}</p>
</td></tr>`
      : ''
  }${p.after?.length ? `\n<tr><td style="padding:0 24px 16px;">${p.after.map((t) => `<p style="margin:0 0 8px;font-size:13px;line-height:19px;color:#374151;">${esc(t)}</p>`).join('')}</td></tr>` : ''}${
    p.footer ? `\n<tr><td style="padding:16px 24px;border-top:1px solid #e5e7eb;font-size:12px;color:#6b7280;">${esc(p.footer)}</td></tr>` : ''
  }
</table>
</body></html>`;
}
