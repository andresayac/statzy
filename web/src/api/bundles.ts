/** Dashboards as files: one downloaded as a bundle, and a bundle imported into the team. */

import { enc, fetchFile, request } from './client';
import type { BundleImported, BundlePlan } from '../../../src/shared/api/bundles';
export type { BundleConnection, BundleError, BundleImported, BundlePlan, BundleStatus } from '../../../src/shared/api/bundles';

/** A bundle as the server takes it: its zip in base64, the name it goes under and the connections chosen. */
export interface BundleInput {
  zip: string;
  name?: string;
  connections?: Record<string, string>;
}

export const bundles = {
  /** Downloads a dashboard as a zip of files: its published version, or its latest draft. A refusal comes back as an error. */
  download: (name: string, version: 'published' | 'draft') => fetchFile(`/api/dashboards/${enc(name)}/bundle?version=${version}`, `${name}.zip`),
  /** What importing it would do; nothing is saved. */
  plan: (input: BundleInput) => request<BundlePlan>('POST', '/api/bundles/plan', input),
  import: (input: BundleInput) => request<BundleImported>('POST', '/api/bundles/import', input),
};
