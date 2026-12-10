import { randomBytes, randomUUID, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import type { Db } from './db.js';
import { hashToken } from './crypto.js';
import type { Principal } from './auth.js';
import type { Role } from './admin.js';
import { toLanguage, type Language } from './shared/languages.js';
import { UserError } from './errors.js';
import { addressKey, clearSubject, Limiter, MAX_EMAIL_LENGTH, MAX_PASSWORD_LENGTH, normalizeAddress } from './limiter.js';
import { issueTicket, secondStep } from './two-factor.js';
import { idleHoursSql, SESSION_IDLE_HOURS } from './session-limits.js';
import type { OpenSession } from './shared/api/access.js';
export type { OpenSession } from './shared/api/access.js';

/** Web sign-in: password hashes, session cookies and the active team. */

/**
 * scrypt with N=2^14, r=8 and p=5: as costly to guess as N=2^17, p=1 (the
 * usual minimum) while each hash needs only 16 MB of memory. Hashes keep their
 * own parameters, and older ones are rewritten at the next sign-in.
 */
const SCRYPT = { N: 16_384, r: 8, p: 5, keyLength: 64 };
export const SESSION_DAYS = 14;
/**
 * A session nobody used for this long ends, before its fourteen days: a
 * browser left signed in somewhere is not a way in for good. An organization
 * may ask for less (session-limits.ts); this is the most any session gets.
 */
export const SESSION_IDLE_DAYS = SESSION_IDLE_HOURS / 24;
/** Where a session was opened from: shown to the person among their open sessions. */
export interface SessionFrom {
  address?: string | undefined;
  userAgent?: string | undefined;
}
export const SESSION_COOKIE = 'pt_session';

/**
 * Password hashes share the small thread pool that file reads and name
 * lookups also use: at most two run at once, and a flood of sign-ins waits in
 * a bounded line instead of starving everything else.
 */
const HASHES_AT_ONCE = 2;
const HASHES_WAITING = 200;
let hashing = 0;
const hashQueue: (() => void)[] = [];

async function withHashSlot<T>(run: () => Promise<T>): Promise<T> {
  if (hashing >= HASHES_AT_ONCE) {
    if (hashQueue.length >= HASHES_WAITING) {
      throw new UserError('The server is busy checking passwords. Try again in a moment.', 'invalid', 'auth.busy');
    }
    await new Promise<void>((resolve) => hashQueue.push(resolve));
  } else hashing += 1;
  try {
    return await run();
  } finally {
    const next = hashQueue.shift();
    if (next) next();
    else hashing -= 1;
  }
}

function scryptAsync(password: string, salt: Buffer, keyLength: number, options: ScryptOptions): Promise<Buffer> {
  return withHashSlot(
    () =>
      new Promise((resolve, reject) =>
        scrypt(password, salt, keyLength, { ...options, maxmem: 256 * (options.N ?? 16_384) * (options.r ?? 8) }, (err, key) =>
          err ? reject(err) : resolve(key),
        ),
      ),
  );
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, SCRYPT.keyLength, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), key.toString('base64')].join('$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algo, n, r, p, salt, key] = stored.split('$');
  if (algo !== 'scrypt' || !n || !r || !p || !salt || !key) return false;
  const params = { N: Number(n), r: Number(r), p: Number(p) };
  // Parameters come from the database; refuse anything this code would never write.
  if (![params.N, params.r, params.p].every(Number.isInteger) || params.N > 2 ** 17 || params.r > 16 || params.p > 16) return false;
  const expected = Buffer.from(key, 'base64');
  const actual = await scryptAsync(password, Buffer.from(salt, 'base64'), expected.length, params);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** True when a stored hash was made with other parameters than today's. */
function outdated(stored: string): boolean {
  const [, n, r, p] = stored.split('$');
  return Number(n) !== SCRYPT.N || Number(r) !== SCRYPT.r || Number(p) !== SCRYPT.p;
}

/**
 * Brakes on password guessing, in 15-minute windows. Each attempt is counted
 * before the password is checked, so requests sent all at once get no more
 * tries than requests sent one by one. The tight brake is per email and
 * visitor's address, so someone who only knows an email cannot lock its owner
 * out from elsewhere; wider backstops hold per email from every address
 * together (guesses spread over many addresses) and per address across every
 * email (one visitor trying many accounts). A right password gives its attempt
 * back to the backstops, and a new password (`setPassword`) lifts the brakes
 * of its email. Without an address (the command line, tests) every attempt
 * counts as coming from one same place.
 */
const SIGN_IN_WINDOW_MS = 15 * 60_000;
export const SIGN_IN_BRAKES = {
  visitor: new Limiter('signin', 8, SIGN_IN_WINDOW_MS),
  email: new Limiter('signin-email', 50, SIGN_IN_WINDOW_MS),
  address: new Limiter('signin-address', 100, SIGN_IN_WINDOW_MS),
} as const;

const signInSubject = (email: string) => `signin\n${email}`;

/** Lifts the sign-in brakes of an email, when its password changes. Inside a transaction, pass it. */
export async function clearSignInBrake(db: Db, email: string): Promise<void> {
  await clearSubject(db, signInSubject(email.trim().toLowerCase()));
}

export interface TeamMembership {
  id: string;
  ref: string;
  name: string;
  organization: string;
  organizationId: string;
  role: Role;
}

export async function teamsOf(db: Db, userId: string): Promise<TeamMembership[]> {
  const rows = await db.query<{ id: string; slug: string; name: string; org_id: string; org_slug: string; org_name: string; role: Role }>(
    `SELECT t.id, t.slug, t.name, o.id AS org_id, o.slug AS org_slug, o.name AS org_name, m.role
       FROM team_members m JOIN teams t ON t.id = m.team_id JOIN organizations o ON o.id = t.organization_id
      WHERE m.user_id = $1 ORDER BY o.name, t.name`,
    [userId],
  );
  return rows.map((r) => ({ id: r.id, ref: `${r.org_slug}/${r.slug}`, name: r.name, organization: r.org_name, organizationId: r.org_id, role: r.role }));
}

/**
 * Checks the password and opens a session in the person's first team.
 * `address` is the visitor's (see `clientAddress`), for the brakes. `allowed`
 * runs once the password is right, before the session opens: it throws when
 * this person may not sign in with a password (single sign-on only).
 */
export async function signIn(
  db: Db,
  emailInput: string,
  password: string,
  address?: string,
  allowed?: (userId: string, email: string) => Promise<void>,
  /** Told when an account's password was wrong (not when a brake refused the attempt, or the email has no account). */
  failed?: (userId: string) => Promise<void>,
  /** The browser it comes from, kept with the session it opens. */
  userAgent?: string,
): Promise<{ token: string; expires: Date; userId: string } | { twoFactor: 'code' | 'enroll'; ticket: string } | null> {
  const email = emailInput.trim().toLowerCase();
  if (!email || email.length > MAX_EMAIL_LENGTH || !password || password.length > MAX_PASSWORD_LENGTH) return null;
  const from = address ? addressKey(address) : undefined;
  const visitor = `${email}\n${from ?? ''}`;
  const subject = signInSubject(email);
  // The tight brake first: attempts it refuses never reach the backstops, so one
  // address alone cannot use up the email's backstop for everyone else.
  if (!(await SIGN_IN_BRAKES.visitor.take(db, visitor, subject))) return null;
  if (from && !(await SIGN_IN_BRAKES.address.take(db, from))) return null;
  if (!(await SIGN_IN_BRAKES.email.take(db, email, subject))) return null;
  const rows = await db.query<{ id: string; password_hash: string | null }>(
    'SELECT id, password_hash FROM users WHERE email = $1',
    [email],
  );
  const user = rows[0];
  // Hash anyway when the person does not exist, so timing does not reveal it.
  const ok = user?.password_hash ? await verifyPassword(password, user.password_hash) : (await hashPassword(password), false);
  // Not awaited: the answer takes the same time whether or not the email has an account.
  if (user && !ok) void failed?.(user.id);
  if (!user || !ok) return null;
  await SIGN_IN_BRAKES.visitor.clear(db, visitor);
  if (from) await SIGN_IN_BRAKES.address.giveBack(db, from);
  await SIGN_IN_BRAKES.email.giveBack(db, email);
  if (user.password_hash && outdated(user.password_hash)) {
    await db.query('UPDATE users SET password_hash = $2 WHERE id = $1', [user.id, await hashPassword(password)]);
  }
  await allowed?.(user.id, email);
  // With two-step sign-in on (or required of the person and not set up yet), the password alone opens nothing.
  const step = await secondStep(db, user.id);
  if (step !== 'none') return { twoFactor: step, ticket: await issueTicket(db, user.id, step) };
  return openSession(db, user.id, { address, userAgent });
}

/** Opens a session for someone already identified, in their last team (or their first one). */
export async function openSession(db: Db, userId: string, from: SessionFrom = {}): Promise<{ token: string; expires: Date; userId: string }> {
  const last = await db.query<{ last_team_id: string | null }>('SELECT last_team_id FROM users WHERE id = $1', [userId]);
  const teams = await teamsOf(db, userId);
  const token = randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + SESSION_DAYS * 86_400_000);
  await db.query(
    'INSERT INTO sessions (id, user_id, token_hash, active_team_id, expires_at, user_agent, address) VALUES ($1, $2, $3, $4, $5, $6, $7)',
    [
      randomUUID(),
      userId,
      hashToken(token),
      (teams.find((t) => t.id === last[0]?.last_team_id) ?? teams[0])?.id ?? null,
      expires,
      (from.userAgent ?? '').slice(0, 300),
      (from.address && normalizeAddress(from.address)) ?? null,
    ],
  );
  // For a team's leads: members who no longer sign in (usage.ts).
  await db.query('UPDATE users SET signed_in_at = now() WHERE id = $1', [userId]);
  return { token, expires, userId };
}

export async function signOut(db: Db, token: string): Promise<void> {
  await db.query('DELETE FROM sessions WHERE token_hash = $1', [hashToken(token)]);
}

export interface Session {
  sessionId: string;
  userId: string;
  email: string;
  name: string;
  /** The language the person chose; null: the team's. */
  language: Language | null;
  teams: TeamMembership[];
  /** The active team, as a principal; null when the person belongs to no team. */
  principal: Principal | null;
}

export async function readSession(db: Db, token: string): Promise<Session | null> {
  const rows = await db.query<{ id: string; user_id: string; email: string; name: string; language: string | null; active_team_id: string | null; seen_long_ago: boolean }>(
    `SELECT s.id, s.user_id, u.email, u.name, u.language, s.active_team_id, s.last_seen_at < now() - interval '1 minute' AS seen_long_ago
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > now() AND s.last_seen_at > now() - make_interval(hours => ${idleHoursSql('s.user_id')})`,
    [hashToken(token)],
  );
  const s = rows[0];
  if (!s) return null;
  // When it was last used, to a minute: the person sees it among their open sessions, and an idle one ends.
  if (s.seen_long_ago) await db.query('UPDATE sessions SET last_seen_at = now() WHERE id = $1', [s.id]);
  const teams = await teamsOf(db, s.user_id);
  // The active team may have been left since; fall back to the first one.
  const active = teams.find((t) => t.id === s.active_team_id) ?? teams[0];
  let principal: Principal | null = null;
  if (active) {
    const [organizationSlug, teamSlug] = active.ref.split('/') as [string, string];
    principal = {
      userId: s.user_id,
      email: s.email,
      userName: s.name,
      teamId: active.id,
      teamSlug,
      teamName: active.name,
      organizationId: active.organizationId,
      organizationSlug,
      role: active.role,
    };
  }
  return { sessionId: s.id, userId: s.user_id, email: s.email, name: s.name, language: toLanguage(s.language), teams, principal };
}

/** Remembers the language a person chose, for every browser they sign in from and for their emails; null forgets it. */
export async function setLanguage(db: Db, userId: string, language: unknown): Promise<Language | null> {
  const chosen = language === null ? null : typeof language === 'string' && toLanguage(language) === language ? (language as Language) : undefined;
  if (chosen === undefined) throw new UserError('The language must be one of the platform’s, or null.', 'invalid', 'language.invalid');
  await db.query('UPDATE users SET language = $2 WHERE id = $1', [userId, chosen]);
  return chosen;
}

export async function switchTeam(db: Db, session: Session, ref: string): Promise<boolean> {
  const team = session.teams.find((t) => t.ref === ref);
  if (!team) return false;
  await db.query('UPDATE sessions SET active_team_id = $2 WHERE id = $1', [session.sessionId, team.id]);
  await db.query('UPDATE users SET last_team_id = $2 WHERE id = $1', [session.userId, team.id]);
  return true;
}

/** The browser and system a user agent names, in a few words ("Chrome · Windows"); empty when it names neither. */
export function deviceOf(userAgent: string): string {
  const ua = userAgent;
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /OPR\/|Opera/.test(ua)
      ? 'Opera'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Chrome\/|CriOS\//.test(ua)
          ? 'Chrome'
          : /Safari\//.test(ua)
            ? 'Safari'
            : '';
  const system = /Windows/.test(ua)
    ? 'Windows'
    : /iPhone|iPad|iPod/.test(ua)
      ? 'iOS'
      : /Android/.test(ua)
        ? 'Android'
        : /Mac OS X|Macintosh/.test(ua)
          ? 'macOS'
          : /CrOS/.test(ua)
            ? 'ChromeOS'
            : /Linux/.test(ua)
              ? 'Linux'
              : '';
  return [browser, system].filter(Boolean).join(' · ');
}

/** The person's sessions still open, the one asking marked, the most recently used first. */
export async function openSessions(db: Db, userId: string, currentId: string): Promise<OpenSession[]> {
  const rows = await db.query<{ id: string; user_agent: string; address: string | null; created_at: Date | string; last_seen_at: Date | string }>(
    `SELECT id, user_agent, address, created_at, last_seen_at FROM sessions
      WHERE user_id = $1 AND expires_at > now() AND last_seen_at > now() - make_interval(hours => ${idleHoursSql('$1')})
      ORDER BY last_seen_at DESC`,
    [userId],
  );
  return rows.map((r) => ({
    id: r.id,
    current: r.id === currentId,
    device: deviceOf(r.user_agent),
    address: r.address,
    created_at: new Date(r.created_at).toISOString(),
    last_seen_at: new Date(r.last_seen_at).toISOString(),
  }));
}

/** Ends one of the person's sessions, or all but the one asking ('others'). How many ended. */
export async function endSessions(db: Db, userId: string, currentId: string, which: string): Promise<number> {
  const rows =
    which === 'others'
      ? await db.query('DELETE FROM sessions WHERE user_id = $1 AND id <> $2 RETURNING id', [userId, currentId])
      : /^[0-9a-f-]{36}$/i.test(which)
        ? await db.query('DELETE FROM sessions WHERE user_id = $1 AND id = $2 RETURNING id', [userId, which])
        : [];
  return rows.length;
}
