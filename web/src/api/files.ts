/** Files imported as tables. */

import { currentLanguage } from '../i18n';
import { enc, request } from './client';

/** A file the team imported as a table. */
export interface ImportedTable {
  name: string;
  file_name: string;
  rows: number;
  columns: { name: string; type: string }[];
  imported_by: string | null;
  imported_at: string;
}

/** Values of a column the import could not read as its type, left empty. */
export interface ImportWarning {
  column: string;
  count: number;
  example: string;
  message: string;
  code: string;
  params: Record<string, string | number>;
}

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
  upload(
    file: File,
    table: string,
    replace: boolean,
  ): Promise<ImportedTable & { connection: string; warnings?: ImportWarning[]; formulas_calculated?: number; formulas_without_result?: number }> {
    const q = new URLSearchParams({ name: file.name, ...(table ? { table } : {}), ...(replace ? { replace: '1' } : {}) });
    return request('POST', `/api/files?${q.toString()}`, file, { headers: { 'content-type': 'application/octet-stream' } });
  },
  remove: (table: string) => request<{ ok: true }>('DELETE', `/api/files/${enc(table)}`),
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
