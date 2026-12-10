import { parentPort, workerData } from 'node:worker_threads';
import { isUserError } from './errors.js';
import { readTable } from './file-reading.js';

/*
 * The worker thread that reads one imported file (file-reader.ts starts it): its header and rows, or the error, go
 * back to the server, which goes on answering other requests meanwhile.
 */

const { fileName, bytes } = workerData as { fileName: string; bytes: Uint8Array };
try {
  parentPort!.postMessage({ ok: true, result: readTable(fileName, bytes) });
} catch (err) {
  parentPort!.postMessage(
    isUserError(err)
      ? { ok: false, user: { message: err.message, kind: err.kind, code: err.code, params: err.params } }
      : { ok: false, message: err instanceof Error ? err.message : String(err) },
  );
}
