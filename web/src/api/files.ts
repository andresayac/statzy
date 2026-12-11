/** Files imported as tables. */

import { currentLanguage } from '../i18n';
import { enc, request } from './client';
import type { FileSourceView, ImportedTable, ImportWarning } from '../../../src/shared/api/admin';
export type { FileSourceView, ImportedTable, ImportWarning } from '../../../src/shared/api/admin';

/** What an import gives back: the table, and what the reading of the file had to say. */
export type ImportResult = ImportedTable & { connection: string; warnings?: ImportWarning[]; formulas_calculated?: number; formulas_without_result?: number };

export interface FilesState {
  available: boolean;
  connection: string | null;
  tables: ImportedTable[];
  can_import: boolean;
  limits: { bytes: number; rows: number; columns: number; tables: number };
}

export const files = {
  list: () => request<FilesState>('GET', '/api/files'),
  /**
   * Imports a file as a table of the team; replace overwrites a table of that name.
   * Of the cells of a workbook whose formula has no result in the file: formulas_calculated, the ones the platform
   * worked out; formulas_without_result, the ones it could not, left empty.
   */
  upload(file: File, table: string, replace: boolean): Promise<ImportResult> {
    const q = new URLSearchParams({ name: file.name, ...(table ? { table } : {}), ...(replace ? { replace: '1' } : {}) });
    return request('POST', `/api/files?${q.toString()}`, file, { headers: { 'content-type': 'application/octet-stream' } });
  },
  remove: (table: string) => request<{ ok: true }>('DELETE', `/api/files/${enc(table)}`),
  /** Imports the file at an https address as a table, read from it again every so often. */
  fromAddress: (input: { url: string; table: string; replace: boolean; every_minutes: number }) =>
    request<ImportResult & { source: FileSourceView }>('POST', '/api/files/url', input),
  /** Reads a table's address again now. */
  refresh: (table: string) => request<{ source: FileSourceView | null; imported: ImportResult | null }>('POST', `/api/files/${enc(table)}/refresh`),
  /** How often a table is read from its address, and whether that is paused. */
  setSource: (table: string, input: { every_minutes?: number; paused?: boolean }) => request<FileSourceView>('PUT', `/api/files/${enc(table)}/source`, input),
  /** Stops reading a table from its address; the table stays. */
  stopSource: (table: string) => request<{ ok: true }>('DELETE', `/api/files/${enc(table)}/source`),
  /** Sample tables, their datasets and a dashboard on them. */
  /** Loads the sample data; its dashboard comes in the person's language. */
  sample: () => request<{ connection: string; tables: string[]; datasets: string[]; dashboard: string; created: boolean }>('POST', '/api/files/sample', { language: currentLanguage() }),
};

export interface UploadedFile {
  id: string;
  name: string;
  kind: 'image' | 'pdf' | 'text';
  size: number;
}
