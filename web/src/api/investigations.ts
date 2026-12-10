/** Scheduled questions to the assistant. */

import { enc, request } from './client';
import { type Frequency } from './schedules';

/** Why a scheduled investigation's last run failed. */
export type InvestigationError = 'owner_left' | 'no_ai' | 'no_recipients' | 'budget' | 'no_answer' | 'failed' | 'send_failed';

/** A question the analysis assistant asks again on a schedule, as the person who set it, emailing its answer. */
export interface Investigation {
  id: string;
  question: string;
  /** When to send it, in the person's words; null: every time. */
  alert_when: string | null;
  /** Each answer is shared with the team, so everyone it goes to opens it. */
  share: boolean;
  frequency: Exclude<Frequency, 'hourly'>;
  weekday: number | null;
  month_day: number | null;
  hour: number;
  paused: boolean;
  recipients: { email: string; name: string }[];
  next_run_at: string | null;
  last_run_at: string | null;
  /** quiet: it ran, and its condition did not hold, so nothing was sent. */
  last_status: 'sent' | 'quiet' | 'failed' | null;
  last_error: InvestigationError | null;
  /** The last run's answer: a conversation of the person's. */
  last_conversation: string | null;
}

/** The person's scheduled investigations, and what setting one needs. */
export interface InvestigationsPage {
  mail: boolean;
  ai: boolean;
  time_zone: string;
  /** Members of the team: who the answers can go to. */
  audience: { email: string; name: string }[];
  /** What one run may spend of the team's assistant budget, at most, in US dollars. */
  max_usd: number;
  max_per_person: number;
  items: Investigation[];
}

export interface InvestigationInput {
  question: string;
  alert_when: string | null;
  share: boolean;
  frequency: Exclude<Frequency, 'hourly'>;
  weekday: number | null;
  month_day: number | null;
  hour: number;
  recipients: string[];
  language: string;
}

export const investigations = {
  list: () => request<InvestigationsPage>('GET', '/api/investigations'),
  create: (input: InvestigationInput) => request<Investigation>('POST', '/api/investigations', input),
  update: (id: string, input: Partial<InvestigationInput> & { paused?: boolean }) => request<Investigation>('PUT', `/api/investigations/${enc(id)}`, input),
  remove: (id: string) => request<{ ok: true }>('DELETE', `/api/investigations/${enc(id)}`),
  /** Runs it within a minute, as at its time. */
  run: (id: string) => request<Investigation>('POST', `/api/investigations/${enc(id)}/run`),
};
