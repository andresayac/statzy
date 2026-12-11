import type { Db } from './db.js';
import { createUser } from './admin.js';
import { createPasswordReset } from './access.js';
import { resetMail, trySend, type Mailer, type MailLocale } from './mail.js';
import { log } from './log.js';

/**
 * First start of an installation: creates the installation admin named by
 * ADMIN_EMAIL and gives them a link to choose their password. No password
 * ever travels through configuration. While that person has no password,
 * every start makes a fresh link: mailed when the installation sends email
 * (the log, which others may read, then never shows it), printed otherwise.
 */

export const BOOTSTRAP_LINK_HOURS = 24;

export async function ensureInstallationAdmin(
  db: Db,
  options: {
    admin?: { email: string; name?: string } | undefined;
    publicUrl: string;
    mailer?: Mailer | undefined;
    /** Language and time zone of the email with the link. */
    mail?: MailLocale | undefined;
  },
): Promise<string[]> {
  const admins = await db.query<{ email: string }>('SELECT email FROM users WHERE is_admin ORDER BY email');
  if (!options.admin) {
    return admins.length
      ? []
      : [
          'No installation admin yet. Set ADMIN_EMAIL and restart, or run the command line:',
          '  admin grant --email <email>   (after user create and user password)',
        ];
  }

  const { email } = options.admin;
  const lines: string[] = [];
  let user = (await db.query<{ id: string; is_admin: boolean; has_password: boolean }>(
    'SELECT id, is_admin, password_hash IS NOT NULL AS has_password FROM users WHERE email = $1',
    [email],
  ))[0];
  if (!user) {
    const name = options.admin.name ?? email.split('@')[0]!;
    const created = await createUser(db, { email, name });
    user = { id: created.id, is_admin: false, has_password: false };
    lines.push(`Created ${email} as installation admin.`);
  }
  // ADMIN_EMAIL creates the first admin. Once the installation has admins, a revoked
  // address stays revoked even if it is still named in the configuration.
  if (!user.is_admin) {
    if (admins.length) {
      lines.push(`${email} (ADMIN_EMAIL) is not an installation admin and the installation already has some: it was left as it is.`);
      return lines;
    }
    await db.query('UPDATE users SET is_admin = true WHERE id = $1', [user.id]);
    if (!lines.length) lines.push(`${email} is now an installation admin.`);
  }
  if (!user.has_password) {
    const reset = await createPasswordReset(db, email, BOOTSTRAP_LINK_HOURS * 60);
    if (reset) {
      const url = `${options.publicUrl}/reset/${reset.token}`;
      if (options.mailer) {
        // Not awaited: an unreachable mail server must not hold the start for minutes.
        void trySend(options.mailer, resetMail({ to: email, url, expiresAt: reset.expiresAt }, options.mail ?? { locale: 'en-US', timeZone: 'UTC' })).then((mailed) =>
          mailed
            ? log.info('bootstrap', 'The link to choose the installation admin password was sent by email', { email })
            : log.warn('bootstrap', 'The link to choose the installation admin password could not be sent: print one with the command line (user reset-link)', { email }),
        );
        lines.push(`A link to choose the password of ${email} (valid ${BOOTSTRAP_LINK_HOURS} h, once) is being sent by email. If it does not arrive: user reset-link --email ${email}`);
        return lines;
      }
      lines.push(
        `Open this link to choose the password of ${email} (valid ${BOOTSTRAP_LINK_HOURS} h, once; restart for a new one):`,
        `  ${url}`,
      );
    }
  }
  return lines;
}
