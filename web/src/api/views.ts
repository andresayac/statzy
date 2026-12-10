/** Filters saved as views on a dashboard. */

import { enc, request } from './client';

/** A view: its filters as the address keeps them; the person's own, or shared by an editor. */
export interface SavedView {
  id: string;
  name: string;
  query: string;
  mine: boolean;
  shared: boolean;
  /** One of the person's own, opened when the address names no filter. */
  is_default: boolean;
  owner: string;
}

const path = (name: string) => `/api/dashboards/${enc(name)}/views`;

export const views = {
  list: (name: string) => request<{ views: SavedView[] }>('GET', path(name)),
  save: (name: string, input: { name: string; query: string; default?: boolean; shared?: boolean }) => request<{ id: string }>('POST', path(name), input),
  update: (name: string, id: string, input: { name?: string; default?: boolean; shared?: boolean }) => request<SavedView>('PATCH', `${path(name)}/${enc(id)}`, input),
  remove: (name: string, id: string) => request<{ ok: true }>('DELETE', `${path(name)}/${enc(id)}`),
};
