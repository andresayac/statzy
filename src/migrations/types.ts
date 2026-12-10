/** One schema change: applied once, in order of version, and never edited once released. */
export interface Migration {
  version: number;
  sql: string;
}
