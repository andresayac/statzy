/** Connecting AI clients to a person's account with OAuth: the consent page, and the applications they connected. */

import { enc, request } from './client';

/** What the consent page shows: who asks, where the answer goes, and the person's teams. */
export interface ConnectRequest {
  client: string;
  sent_to: string;
  teams: { ref: string; name: string; organization: string; role: string }[];
}

export interface ConnectedApp {
  id: string;
  client: string;
  client_uri: string | null;
  team: string;
  team_name: string;
  created_at: string;
  last_used_at: string | null;
}

export const oauthApi = {
  request: (id: string) => request<ConnectRequest>('GET', `/api/oauth/requests/${enc(id)}`),
  /** The person's answer: where the browser goes next, back to the application. */
  answer: (id: string, answer: { allow: true; team: string } | { allow: false }) => request<{ redirect: string }>('POST', `/api/oauth/requests/${enc(id)}`, answer),
  apps: () => request<{ apps: ConnectedApp[] }>('GET', '/api/me/connected-apps'),
  disconnect: (id: string) => request<{ ok: true }>('DELETE', `/api/me/connected-apps/${enc(id)}`),
};
