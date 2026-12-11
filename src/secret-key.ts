import type { SecretBox } from './crypto.js';
import type { Db } from './db.js';

/**
 * Replacing the installation's key (SECRET_KEY). Start the platform with the
 * new key in SECRET_KEY and the old one in SECRET_KEY_PREVIOUS: it opens what
 * either sealed and seals everything new with the new one. Then `secret-key
 * reseal` seals again, with the new key, every secret the platform keeps;
 * once it reports nothing left, SECRET_KEY_PREVIOUS can go.
 *
 * Recovery codes of two-step sign-in are kept as signatures, which cannot be
 * made again: those made with the old key work while it is accepted, so
 * people may want new ones (Security › New recovery codes).
 */

/**
 * Every column that holds a sealed secret, with what names its row. A column
 * left out here stays sealed with the old key, and breaks once
 * SECRET_KEY_PREVIOUS goes: test/key-rotation.test.ts fails when code seals
 * in a file it does not know.
 */
export const SEALED: readonly { table: string; column: string; key: string[] }[] = [
  { table: 'connections', column: 'secret', key: ['id'] },
  { table: 'connection_access', column: 'secret', key: ['id'] },
  { table: 'ai_providers', column: 'api_key_sealed', key: ['id'] },
  { table: 'organization_sso', column: 'client_secret', key: ['organization_id'] },
  { table: 'users', column: 'totp_secret', key: ['id'] },
  { table: 'sign_in_tickets', column: 'pending_secret', key: ['ticket_hash'] },
  { table: 'share_links', column: 'embed_secret', key: ['id'] },
  { table: 'apps', column: 'secret', key: ['id'] },
  { table: 'apps', column: 'oauth_client', key: ['id'] },
  { table: 'app_accounts', column: 'tokens', key: ['app_id', 'user_id'] },
  { table: 'app_sign_ins', column: 'verifier', key: ['state'] },
  { table: 'agent_jobs', column: 'job', key: ['id'] },
  { table: 'agent_jobs', column: 'answer', key: ['id'] },
  { table: 'team_channels', column: 'secret', key: ['id'] },
  { table: 'organization_audit_sinks', column: 'secret', key: ['organization_id'] },
  { table: 'file_tables', column: 'source_url', key: ['team_id', 'name'] },
];

export interface ResealReport {
  /** Secrets sealed again with the current key, by table.column. */
  sealed: Record<string, number>;
  /** Secrets no key the platform has opens (sealed with a key it was not given), by table.column. */
  unreadable: Record<string, number>;
}

/**
 * Seals again with the current key every secret the platform keeps, table by
 * table, each table in one transaction. A secret no key opens is left as it
 * is and counted: with the key that sealed it missing, nothing can be done.
 */
export async function resealAll(db: Db, box: SecretBox): Promise<ResealReport> {
  const report: ResealReport = { sealed: {}, unreadable: {} };
  for (const { table, column, key } of SEALED) {
    const name = `${table}.${column}`;
    await db.transaction(async (tx) => {
      const rows = await tx.query<Record<string, string>>(`SELECT ${[...key, column].join(', ')} FROM ${table} WHERE ${column} LIKE 'v1:%' FOR UPDATE`);
      let sealed = 0;
      let unreadable = 0;
      for (const row of rows) {
        let plain: string;
        try {
          plain = box.open(row[column]!);
        } catch {
          unreadable += 1;
          continue;
        }
        const where = key.map((k, i) => `${k} = $${i + 2}`).join(' AND ');
        await tx.query(`UPDATE ${table} SET ${column} = $1 WHERE ${where}`, [box.seal(plain), ...key.map((k) => row[k])]);
        sealed += 1;
      }
      if (sealed) report.sealed[name] = sealed;
      if (unreadable) report.unreadable[name] = unreadable;
    });
  }
  return report;
}
