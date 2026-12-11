/**
 * Dashboards as files (src/dashboards/bundle.ts): what an import would do, and what it did, as the web app
 * and the command line show them.
 */

/** A part of the bundle against what the team has: none yet, a different one, or the same. */
export type BundleStatus = 'new' | 'changed' | 'unchanged';

/** Why a part could not be saved: the message, and its code and values for the web app to say it in the person's language. */
export interface BundleError {
  message: string;
  code: string | null;
  params: Record<string, string | number> | null;
}

/** One connection the bundle's datasets were written for, and the team's connection they would run on. */
export interface BundleConnection {
  /** Its name in the installation the bundle came from. */
  name: string;
  kind: string;
  dialect: string;
  /** The team's connection chosen: the same name, the only one of the same kind, or the one the person picked; null: none. */
  to: string | null;
  /** Chosen by the platform (not the same name, nor picked): the person should check it. */
  guessed: boolean;
  /** The team's connection runs another SQL dialect: its datasets will likely fail their check run. */
  other_dialect: boolean;
}

export interface BundlePlan {
  /** The format of the bundle and the platform version that wrote it. */
  format_version: number;
  platform: string;
  /** Written by a newer version of the platform than this one: something in it may not be understood. */
  newer: boolean;
  /** Which version of the dashboard it holds. */
  exported: 'published' | 'draft';
  /** The dashboard's name in this team, and its title. */
  name: string;
  title: string;
  dashboard: BundleStatus;
  /** What stops the import under this name: a dashboard of the team the person may not change, or an archived one. */
  blocked: 'name_taken' | 'archived' | null;
  /** The team's connections a dataset may run on, to pick from. */
  choices: { name: string; kind: string }[];
  connections: BundleConnection[];
  datasets: {
    name: string;
    status: BundleStatus;
    /** The team's connection it would be saved on; null: none chosen yet. */
    connection: string | null;
    /** A lead certified the team's dataset of this name: a new query takes the certification away. */
    loses_certification: boolean;
  }[];
  /** The team's own components it uses: a new or changed one waits for a lead's review. */
  components: { tag: string; status: BundleStatus }[];
  images: number;
  /** A page made outside the platform: its files wait for a lead to allow them, as an upload's. */
  page: boolean;
  /** Tables of the team's files the page lets people change that this team does not have. */
  missing_tables: string[];
}

export interface BundleImported {
  name: string;
  title: string;
  dashboard: { status: 'created' | 'updated' | 'unchanged' | 'failed'; version: number | null; error: BundleError | null };
  datasets: { name: string; status: 'created' | 'updated' | 'unchanged' | 'failed'; error: BundleError | null }[];
  components: { tag: string; status: 'proposed' | 'unchanged' | 'failed'; error: BundleError | null }[];
  /** Images kept for the dashboard, and those that could not be. */
  images: { saved: number; failed: number };
  /** The page's files, when the bundle has a page: allowed when a lead had allowed the same files already. */
  page: { allowed: boolean } | null;
}
