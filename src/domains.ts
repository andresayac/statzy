import { randomBytes } from 'node:crypto';
import { Resolver } from 'node:dns/promises';
import type { Db } from './db.js';
import { UserError } from './errors.js';
import { MAX_DOMAINS, parseDomains } from './schedules/outside.js';

/**
 * An organization's email domains, once it shows they are its own. Single
 * sign-on names only these: its provider then signs in the people of these
 * domains, and its directory creates them. Without the check, any
 * organization could name another's domain, send its people to a provider it
 * controls, create their accounts before they arrive, and keep the real owner
 * from setting up its own sign-on.
 *
 * An organization shows a domain is its own with a TXT record on it, holding
 * the value the platform gives (statzy-domain-verification=…), as Google,
 * Microsoft or Slack ask. An installation admin may also accept one by hand,
 * for a domain with no public DNS. A domain is verified by one organization at
 * most; an installation admin releases it by removing it there.
 *
 * A verified domain is also the organization's for new accounts: another one
 * may invite someone of it who already has an account, but its invitation
 * cannot make that account (see access.ts).
 */

export const RECORD_PREFIX = 'statzy-domain-verification=';
/** How long a DNS lookup may take before the check says the record was not found. */
const LOOKUP_MS = 5_000;

export type VerifiedBy = 'dns' | 'admin' | 'earlier';

export interface DomainView {
  domain: string;
  verified: boolean;
  verified_at: string | null;
  /** How it was verified: its TXT record, an installation admin, or single sign-on named it before domains were verified. */
  method: VerifiedBy | null;
  /** The TXT record to add, while it waits. */
  record: { type: 'TXT'; name: string; value: string } | null;
}

interface DomainRow {
  domain: string;
  token: string;
  verified_at: Date | string | null;
  method: VerifiedBy | null;
}

const view = (r: DomainRow): DomainView => ({
  domain: r.domain,
  verified: r.verified_at !== null,
  verified_at: r.verified_at ? new Date(r.verified_at).toISOString() : null,
  method: r.method,
  record: r.verified_at ? null : { type: 'TXT', name: r.domain, value: `${RECORD_PREFIX}${r.token}` },
});

const notFound = (domain: string) => new UserError(`The organization has no domain ${domain}.`, 'not_found', 'domain.not_found', { p1: domain });

/** One domain, as written: lower case, without @. */
function oneDomain(raw: unknown): string {
  const list = parseDomains(typeof raw === 'string' ? [raw] : raw);
  if (list.length !== 1) throw new UserError('Write one email domain, such as example.com.', 'invalid', 'org.bad_domain', { p1: String(raw ?? '') });
  return list[0]!;
}

export async function listDomains(db: Db, organizationId: string): Promise<DomainView[]> {
  const rows = await db.query<DomainRow>('SELECT domain, token, verified_at, method FROM organization_domains WHERE organization_id = $1 ORDER BY domain', [organizationId]);
  return rows.map(view);
}

/** The domains the organization verified: the only ones its single sign-on may name. */
export async function verifiedDomains(db: Db, organizationId: string): Promise<string[]> {
  const rows = await db.query<{ domain: string }>('SELECT domain FROM organization_domains WHERE organization_id = $1 AND verified_at IS NOT NULL ORDER BY domain', [organizationId]);
  return rows.map((r) => r.domain);
}

/** The organization that verified an email's domain, or null when none has. */
export async function domainOwner(db: Db, email: string): Promise<string | null> {
  const domain = email.split('@')[1]?.toLowerCase();
  if (!domain) return null;
  const rows = await db.query<{ organization_id: string }>('SELECT organization_id FROM organization_domains WHERE domain = $1 AND verified_at IS NOT NULL', [domain]);
  return rows[0]?.organization_id ?? null;
}

/** Adds a domain to verify, with the value its TXT record must hold; one already added comes back as it is. */
export async function addDomain(db: Db, organizationId: string, userId: string, raw: unknown): Promise<DomainView> {
  const domain = oneDomain(raw);
  const [count] = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM organization_domains WHERE organization_id = $1', [organizationId]);
  if (count!.n >= MAX_DOMAINS) throw new UserError(`At most ${MAX_DOMAINS} domains.`, 'invalid', 'org.too_many_domains', { p1: MAX_DOMAINS });
  await db.query(
    `INSERT INTO organization_domains (organization_id, domain, token, created_by) VALUES ($1, $2, $3, $4)
     ON CONFLICT (organization_id, domain) DO NOTHING`,
    [organizationId, domain, randomBytes(16).toString('hex'), userId],
  );
  return (await listDomains(db, organizationId)).find((d) => d.domain === domain)!;
}

/** The TXT records of a name, each as one text. Replaceable for tests. */
export type TxtLookup = (name: string) => Promise<string[]>;

const dnsLookup: TxtLookup = async (name) => {
  const resolver = new Resolver({ timeout: LOOKUP_MS, tries: 2 });
  try {
    return (await resolver.resolveTxt(name)).map((chunks) => chunks.join(''));
  } catch {
    return [];
  }
};

let lookup: TxtLookup = dnsLookup;

/** Uses another lookup (tests); without one, DNS again. */
export function useTxtLookup(fn?: TxtLookup): void {
  lookup = fn ?? dnsLookup;
}

/**
 * Verifies a domain: by its TXT record, or by an installation admin's word
 * (byHand, which the caller allows only to them). Refused while another
 * organization has it verified.
 */
export async function verifyDomain(db: Db, organizationId: string, userId: string, raw: string, byHand = false): Promise<DomainView> {
  const domain = oneDomain(raw);
  const [row] = await db.query<DomainRow>('SELECT domain, token, verified_at, method FROM organization_domains WHERE organization_id = $1 AND domain = $2', [organizationId, domain]);
  if (!row) throw notFound(domain);
  if (row.verified_at) return view(row);
  if (!byHand) {
    const expected = `${RECORD_PREFIX}${row.token}`;
    const records = await lookup(domain);
    if (!records.some((r) => r.trim() === expected)) {
      throw new UserError(
        `The TXT record of ${domain} with ${expected} was not found. Add it at your DNS provider; it may take a while to be seen.`,
        'invalid',
        'domain.record_missing',
        { p1: domain, p2: expected },
      );
    }
  }
  try {
    await db.query('UPDATE organization_domains SET verified_at = now(), verified_by = $3, method = $4 WHERE organization_id = $1 AND domain = $2 AND verified_at IS NULL', [
      organizationId,
      domain,
      userId,
      byHand ? 'admin' : 'dns',
    ]);
  } catch (err) {
    if ((err as { code?: unknown }).code === '23505') {
      throw new UserError(`Another organization here has verified ${domain}. An installation admin can release it.`, 'invalid', 'domain.taken', { p1: domain });
    }
    throw err;
  }
  return (await listDomains(db, organizationId)).find((d) => d.domain === domain)!;
}

/** Removes a domain, verified or not; not while single sign-on names it. */
export async function removeDomain(db: Db, organizationId: string, raw: string): Promise<void> {
  const domain = oneDomain(raw);
  const used = await db.query('SELECT 1 FROM organization_sso WHERE organization_id = $1 AND $2 = ANY(domains)', [organizationId, domain]);
  if (used.length) {
    throw new UserError(`Single sign-on uses ${domain}: take it out of single sign-on first.`, 'invalid', 'domain.in_use', { p1: domain });
  }
  const gone = await db.query('DELETE FROM organization_domains WHERE organization_id = $1 AND domain = $2 RETURNING 1', [organizationId, domain]);
  if (!gone.length) throw notFound(domain);
}
