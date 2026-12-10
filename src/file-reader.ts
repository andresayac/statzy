import { Worker } from 'node:worker_threads';
import { Gate } from './connectors/pool.js';
import { UserError } from './errors.js';
import type { readTable } from './file-reading.js';

/*
 * Reading an imported file away from the server's main thread. A CSV of 25 MiB is parsed character by character and
 * a workbook's XML (up to 320 MiB unpacked) is scanned and its formulas worked out: seconds during which, on the main
 * thread, every other request of the server would wait. Each file is read in a worker thread of its own, a few at a
 * time per process; the next ones wait their turn, or are told the server is busy.
 */

type Read = ReturnType<typeof readTable>;

/** Files read at once by one process, and how many more may wait. */
const AT_ONCE = 2;
const turns = new Gate(AT_ONCE, 8);
/** A file that takes longer than this to read is given up (a workbook built to be slow). */
const READ_LIMIT_MS = 120_000;

/** Running from the TypeScript sources (development, tests): the worker loads them through tsx, as the server does. */
const fromSources = import.meta.url.endsWith('.ts');

function readInWorker(fileName: string, bytes: Uint8Array): Promise<Read> {
  return new Promise<Read>((resolve, reject) => {
    const worker = new Worker(new URL(`./file-reader-worker.${fromSources ? 'ts' : 'js'}`, import.meta.url), {
      workerData: { fileName, bytes },
      ...(fromSources ? { execArgv: ['--import', 'tsx'] } : {}),
    });
    let settled = false;
    // Settled only from the events below and the time limit, all after the limit is set.
    const settle = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(limit);
      fn();
      void worker.terminate();
    };
    const limit = setTimeout(() => settle(() => reject(new UserError('The file took too long to read. Split it, or save it as CSV.', 'invalid', 'import.too_slow'))), READ_LIMIT_MS);
    limit.unref();
    worker.once('message', (m: { ok: true; result: Read } | { ok: false; user?: { message: string; kind: UserError['kind']; code?: string; params?: Record<string, string | number> }; message?: string }) =>
      settle(() => {
        if (m.ok) resolve(m.result);
        else if (m.user) reject(new UserError(m.user.message, m.user.kind, m.user.code, m.user.params));
        else reject(new Error(m.message ?? 'The file could not be read.'));
      }),
    );
    worker.once('error', (err) => settle(() => reject(err)));
    worker.once('exit', (code) => settle(() => reject(new Error(`The file reader stopped (exit code ${code}).`))));
  });
}

/** An imported file's header and rows, read in a worker thread; its errors are the same as reading it here. */
export async function readTableApart(fileName: string, bytes: Uint8Array, signal?: AbortSignal): Promise<Read> {
  try {
    return await turns.run(() => readInWorker(fileName, bytes), signal);
  } catch (err) {
    // The turns' own word for a full queue speaks of a connection: here it is files being read.
    if (err instanceof UserError && err.code === 'connection.busy') {
      throw new UserError('The server is reading other files. Try again in a moment.', 'invalid', 'import.busy');
    }
    throw err;
  }
}
