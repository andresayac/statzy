import { deleteInBatches, type Db } from './db.js';
import { sweepQuerySlots } from './connectors/slots.js';
import { trimResults } from './results.js';
import { retentionSteps } from './retention.js';
import { log } from './log.js';
import { metrics } from './metrics.js';
import { sweepStaleTurns } from './turns.js';
import { sweepBundles } from './pages.js';
import { closedLongAgo } from './shares.js';
import { trimJobs } from './jobs.js';
import { SESSION_IDLE_DAYS } from './sessions.js';
import { sweepStuckActions } from './apps/actions.js';

/**
 * Tables that only grow are trimmed at start and once an hour: sessions past
 * their end, password links and invitations long closed, brake windows that
 * ended, share-link unlock keys that expired, share links closed a month ago
 * (revoked or expired: the activity log keeps them), assistant turns whose process
 * stopped without saying so, confirmed actions their process left running, dashboard results past their time (and the
 * oldest beyond what they may take together), query slots whose process
 * stopped without giving them back, jobs for database agents nobody waits
 * for any more, files of pages no dashboard draws any
 * more; and, as each organization chose, assistant
 * conversations, the query log and the activity log past their time
 * (retention.ts). Each step stands on its own: one that fails is logged and
 * counted, and the others still run.
 */

export async function sweep(db: Db): Promise<Record<string, number>> {
  const run = (table: string, where: string) => () => deleteInBatches(db, table, `SELECT ctid FROM ${table} WHERE ${where}`);
  const steps: Record<string, () => Promise<number>> = {
    sessions: run('sessions', `expires_at < now() OR last_seen_at < now() - make_interval(days => ${SESSION_IDLE_DAYS})`),
    password_resets: run('password_resets', `expires_at < now() - interval '7 days'`),
    invitations: run(
      'invitations',
      `(accepted_at IS NOT NULL OR revoked_at IS NOT NULL OR expires_at < now())
        AND GREATEST(created_at, expires_at, COALESCE(accepted_at, created_at), COALESCE(revoked_at, created_at)) < now() - interval '90 days'`,
    ),
    rate_limits: run('rate_limits', 'window_end < now()'),
    share_unlocks: run('share_unlocks', 'expires_at < now()'),
    share_links: run('share_links', closedLongAgo()),
    // Single sign-ons that never came back from the provider (each lasts ten minutes).
    sso_states: run('sso_states', `created_at < now() - interval '1 hour'`),
    // Jobs for database agents whose caller's process stopped before it read the answer (or gave up on the job):
    // none waits for one longer than about twenty minutes (agents/relay.ts).
    agent_jobs: run('agent_jobs', `created_at < now() - interval '1 hour'`),
    // Windows with a draft open that stopped saying so: a page reads only the ones heard from lately.
    dashboard_presence: run('dashboard_presence', `seen_at < now() - interval '1 hour'`),
    running_turns: () => sweepStaleTurns(db),
    // Confirmed actions whose process stopped before the application answered: failed, and the assistant is told.
    app_actions: () => sweepStuckActions(db),
    dataset_results: () => trimResults(db),
    query_slots: () => sweepQuerySlots(db),
    // Files of pages made outside the platform that no version of any dashboard draws any more.
    page_bundles: () => sweepBundles(db),
    // Background jobs finished more than KEEP_DAYS ago: their history.
    jobs: () => trimJobs(db),
    // OAuth: requests nobody answered, codes past their minute, permissions ended a week ago (their tokens with
    // them), access tokens of an hour that ended a day ago, and applications nobody used for 90 days.
    oauth_requests: run('oauth_requests', `created_at < now() - interval '1 hour'`),
    oauth_codes: run('oauth_codes', `created_at < now() - interval '1 hour'`),
    oauth_grants: run('oauth_grants', `(revoked_at IS NOT NULL AND revoked_at < now() - interval '7 days') OR expires_at < now() - interval '7 days' OR (refresh_hash IS NULL AND revoked_at IS NULL AND created_at < now() - interval '1 day')`),
    oauth_tokens: run('api_tokens', `grant_id IS NOT NULL AND expires_at < now() - interval '1 day'`),
    oauth_clients: run(
      'oauth_clients',
      `coalesce(last_used_at, created_at) < now() - interval '90 days' AND NOT EXISTS (SELECT 1 FROM oauth_grants g WHERE g.client_id = oauth_clients.id AND g.revoked_at IS NULL AND g.expires_at > now())`,
    ),
    ...retentionSteps(db),
  };
  const deleted: Record<string, number> = {};
  for (const [table, step] of Object.entries(steps)) {
    try {
      deleted[table] = await step();
    } catch (err) {
      // Retention is a promise to organizations: one table that fails must not stop the others.
      deleted[table] = 0;
      metrics.housekeepingFailures.inc({ table });
      log.error('housekeeping', 'A clean-up step failed', err, { table });
    }
  }
  for (const [table, n] of Object.entries(deleted)) if (n) metrics.housekeeping.inc({ table }, n);
  return deleted;
}

/** Sweeps now and every hour. The timer never keeps the process alive. */
export function startHousekeeping(db: Db, everyMs = 3_600_000): NodeJS.Timeout {
  const once = () =>
    sweep(db).catch((err: unknown) => log.error('housekeeping', 'The clean-up failed', err));
  void once();
  const timer = setInterval(() => void once(), everyMs);
  timer.unref();
  return timer;
}
