import { useEffect, useRef, useState } from 'react';
import type { FrameSelection, TouchEdit } from '../../api';
import { FRAME_MAX_HEIGHT } from '../../../../src/shared/frame-protocol';
import { answerScriptRequest } from '../../frameScripts';
import { t } from '../../i18n';
import type { FramePayload } from './payload';
import { WIDTH_ORDER } from '../../../../src/shared/blocks';
import { linkTarget } from '../../../../src/shared/links';
import { confirmAction } from '../../ui';

/** What the page inside the frame may ask for. Everything else it sends is ignored. */
/** What a component shows of a data source, to download as it is. */
export interface DownloadView {
  columns: string[];
  headers: string[];
  rows: unknown[][];
}

/** A view the frame sent, checked: names and headers as text, cells as plain values, within bounds; anything else is none. */
function downloadView(value: unknown): DownloadView | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const v = value as Record<string, unknown>;
  if (!Array.isArray(v['columns']) || !Array.isArray(v['rows']) || !Array.isArray(v['headers'])) return undefined;
  const columns = v['columns'].slice(0, 100).map((c) => String(c));
  const headers = columns.map((c, i) => (typeof (v['headers'] as unknown[])[i] === 'string' ? ((v['headers'] as string[])[i] as string) : c));
  const plain = (x: unknown) => (x === null || typeof x === 'number' || typeof x === 'boolean' ? x : typeof x === 'string' ? x : null);
  const rows = v['rows'].slice(0, 5000).map((r) => (Array.isArray(r) ? columns.map((_c, i) => plain(r[i])) : columns.map(() => null)));
  return { columns, headers, rows };
}

export type FrameRequest =
  | { type: 'drill'; name: string; inputs: Record<string, string>; title?: string }
  /** A data source to download: whole, or as a component shows it (view). */
  | { type: 'download'; source: string; view?: DownloadView }
  /** Set the page's filters to these values (by filter name) and, with a tab, open it. */
  | { type: 'filter'; values: Record<string, string>; tab?: string }
  /** Open a link of the page: an https address, in a new tab, after saying where it leads. */
  | { type: 'link'; url: string };

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** A change of data the page asks to save, as checked here: a table it may change, its key, and values of its columns. */
export interface FrameDataEdit {
  name: string;
  key: Record<string, string | number | boolean | null>;
  values: Record<string, string | number | boolean | null>;
}

/**
 * Reads a change the frame asks to save. Only for a table the person may change on this page (allowed: what the
 * payload gave the frame), named by exactly its key columns, and changing only its columns, with plain values.
 */
export function frameDataEdit(msg: unknown, allowed: FramePayload['edits']): FrameDataEdit | null {
  if (!isRecord(msg) || msg['type'] !== 'data-edit' || typeof msg['name'] !== 'string' || !allowed) return null;
  const def = Object.hasOwn(allowed, msg['name']) ? allowed[msg['name']] : undefined;
  if (!def || !isRecord(msg['key']) || !isRecord(msg['values'])) return null;
  const plain = (v: unknown) => v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v.length <= 1000);
  const key = msg['key'];
  const values = msg['values'];
  const keyNames = Object.keys(key);
  if (keyNames.length !== def.key.length || !def.key.every((k) => Object.hasOwn(key, k) && plain(key[k]))) return null;
  const changed = Object.keys(values);
  if (!changed.length || !changed.every((c) => def.columns.includes(c) && plain(values[c]))) return null;
  return { name: msg['name'], key: key as FrameDataEdit['key'], values: values as FrameDataEdit['values'] };
}
const clip = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');

/** A selection reported by the frame, checked and trimmed: the frame runs page code, so nothing is taken as is. */
function frameSelection(value: unknown): FrameSelection | null {
  if (!isRecord(value) || typeof value['node'] !== 'number' || !Number.isInteger(value['node'])) return null;
  const point = isRecord(value['point']) ? value['point'] : null;
  const path = Array.isArray(value['path']) ? value['path'] : [];
  return {
    node: value['node'],
    block: clip(value['block'], 120),
    tag: clip(value['tag'], 40),
    text: clip(value['text'], 300),
    rows: (Array.isArray(value['rows']) ? value['rows'] : []).slice(0, 5).map((r) => (isRecord(r) ? r : undefined)),
    sources: (Array.isArray(value['sources']) ? value['sources'] : []).filter((s): s is string => typeof s === 'string').slice(0, 10),
    attributes: isRecord(value['attributes'])
      ? Object.fromEntries(Object.entries(value['attributes']).filter((e): e is [string, string] => typeof e[1] === 'string').slice(0, 30))
      : {},
    ...(point
      ? {
          point: {
            ...(typeof point['label'] === 'string' ? { label: clip(point['label'], 200) } : {}),
            ...(typeof point['column'] === 'string' ? { column: clip(point['column'], 120) } : {}),
            ...(isRecord(point['row']) ? { row: point['row'] } : {}),
          },
        }
      : {}),
    path: path
      .filter(isRecord)
      .slice(0, 20)
      .map((p) => ({ node: Number(p['node']), tag: clip(p['tag'], 40), current: p['current'] === true })),
  };
}

const WIDTH_NAMES: ReadonlySet<string> = new Set(WIDTH_ORDER);

/** An edit reported by the frame, checked: the frame runs page code, so nothing is taken as is. */
function frameEdit(value: unknown): TouchEdit | null {
  if (!isRecord(value)) return null;
  const block = clip(value['block'], 60);
  switch (value['op']) {
    case 'text':
      return typeof value['node'] === 'number' && Number.isInteger(value['node']) && typeof value['text'] === 'string'
        ? { op: 'text', node: value['node'], text: value['text'].slice(0, 2000) }
        : null;
    case 'move': {
      const target = clip(value['target'], 60);
      const place = value['place'] === 'before' ? 'before' : value['place'] === 'after' ? 'after' : null;
      return block && target && place ? { op: 'move', block, target, place } : null;
    }
    case 'width':
      return block && typeof value['width'] === 'string' && WIDTH_NAMES.has(value['width'])
        ? { op: 'width', block, width: value['width'] as Extract<TouchEdit, { op: 'width' }>['width'] }
        : null;
    case 'duplicate':
    case 'remove':
      return block ? { op: value['op'], block } : null;
    default:
      return null;
  }
}

/** A detail list, a download or filters a frame asked for, checked: what it sends is never taken as is. */
export function frameRequest(msg: unknown): FrameRequest | null {
  if (!msg || typeof msg !== 'object') return null;
  const m = msg as Record<string, unknown>;
  if (m['type'] === 'download' && typeof m['source'] === 'string') {
    const view = downloadView(m['view']);
    return { type: 'download', source: m['source'], ...(view ? { view } : {}) };
  }
  if (m['type'] === 'drill' && typeof m['name'] === 'string') {
    const inputs: Record<string, string> = {};
    if (m['inputs'] && typeof m['inputs'] === 'object') {
      for (const [k, v] of Object.entries(m['inputs'] as Record<string, unknown>)) if (typeof v === 'string') inputs[k] = v.slice(0, 500);
    }
    return { type: 'drill', name: m['name'], inputs, ...(typeof m['title'] === 'string' ? { title: m['title'].slice(0, 200) } : {}) };
  }
  if (m['type'] === 'open-link' && typeof m['url'] === 'string') {
    const url = linkTarget(m['url']);
    return url ? { type: 'link', url: url.href } : null;
  }
  if (m['type'] === 'filter') {
    // Names as filters are named; which of them the page has is for whoever takes the request to check.
    const values: Record<string, string> = {};
    if (isRecord(m['values'])) {
      for (const [k, v] of Object.entries(m['values']).slice(0, 20)) if (/^[a-z][a-z0-9_]{0,62}$/.test(k) && typeof v === 'string') values[k] = v.slice(0, 500);
    }
    const tab = typeof m['tab'] === 'string' && /^[a-z0-9_-]{1,64}$/i.test(m['tab']) ? m['tab'] : undefined;
    if (!Object.keys(values).length && !tab) return null;
    return { type: 'filter', values, ...(tab ? { tab } : {}) };
  }
  return null;
}

/**
 * Opens a link of a page in a new tab, once the person has seen where it leads: the page's text and its data say
 * what the link shows, not where it goes, and they may have been written by anyone.
 */
export async function openLink(url: string): Promise<void> {
  const target = linkTarget(url);
  if (!target) return;
  const ok = await confirmAction(t('link.leave', { host: target.hostname, url: target.href }), { confirm: t('link.open') });
  if (ok) window.open(target.href, '_blank', 'noopener,noreferrer');
}

/** What the drawn page reports while the person selects or edits. */
export interface SelectionEvents {
  select(selection: FrameSelection): void;
  cleared(): void;
  /** The person left selection mode from inside the frame (Esc). */
  stopped(): void;
  /** An edit made by touching the page, in edit mode; rev is the version the frame had drawn. */
  edit(edit: TouchEdit, rev: number | undefined): void;
  /** Ctrl+Z or Ctrl+Y pressed inside the frame. */
  key(key: 'undo' | 'redo'): void;
  /** A block picked by clicking it, in edit mode. */
  pick(block: string): void;
}

/** A command for the frame (clear the selection, widen it, draw a picture of the page). */
export type FrameCommand = { seq: number; msg: Record<string, unknown> };

/** How long the frame may take to draw the page as an image before it counts as failed. */
const SNAPSHOT_TIMEOUT = 30_000;

/**
 * Whether the person just clicked or typed. Activation inside the frame counts for this page too; a
 * browser without the API is trusted, as before it existed.
 */
export const userActed = () => (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation?.isActive ?? true;

/**
 * The sandboxed frame the page is drawn in. It only receives the page and its data.
 * The page in it runs code the assistant wrote, so what it sends back is only taken
 * when it makes sense now: a selection while selecting, an edit while editing, a
 * picture when one was asked for, a download or a detail list right after a click.
 */
/**
 * The frame's address: its plugins, the team's own components by the address
 * and hash of their script, and, inside a link embedded in another site, the
 * link's start, so the frame may be shown in that site too.
 */
export function frameAddress(plugins: string[], components?: { src: string; sha256: string } | null, embed?: string): string {
  const own = components ? `&components=${encodeURIComponent(components.src)}&csha=${components.sha256.replace(/\+/g, '-').replace(/\//g, '_').replace(/=$/, '')}` : '';
  return `/frame?plugins=${encodeURIComponent(plugins.join(','))}${own}${embed ? `&embed=${encodeURIComponent(embed)}` : ''}`;
}

const NO_OTHERS: readonly { block: string; name: string }[] = [];

export function DashboardFrame({
  plugins,
  components,
  payload,
  onRequest,
  onDataEdit,
  onFocus,
  selecting,
  selected = false,
  editing,
  others = NO_OTHERS,
  command,
  selection,
  onSnapshot,
  onError,
  embed,
}: {
  plugins: string[];
  /** Inside a link embedded in another site: the link's start. */
  embed?: string | undefined;
  /** The script of the team's own components the page uses, by its address and hash; null or left out: none. */
  components?: { src: string; sha256: string } | null | undefined;
  payload: FramePayload | null;
  /** The picture as a data URL, or null with the frame's reason when it could not make one. */
  onSnapshot?: ((url: string | null, reason?: string) => void) | undefined;
  onRequest: (r: FrameRequest) => void;
  /** The frame drew a marked block this far from the top of the window; frame is the iframe. */
  onFocus?: (viewportTop: number, frame: HTMLElement) => void;
  /** Selection mode: a click selects instead of acting. */
  selecting: boolean;
  /** Something is selected: the frame may report it again, wider or narrower. */
  selected?: boolean;
  /** Edit mode: texts can be typed over and blocks arranged. */
  editing: boolean;
  /** Blocks other people edit now, with their names: marked while editing. */
  others?: readonly { block: string; name: string }[] | undefined;
  /** A message for the frame; each seq is sent once, and only to the frame that was there when it was given. */
  command: FrameCommand | null;
  selection?: SelectionEvents | undefined;
  /** The page could not be drawn (its message), or it was drawn again (null). */
  onError?: ((message: string | null) => void) | undefined;
  /** Saves a change of data the page lets the person make; settles when saved, fails with the reason. */
  onDataEdit?: ((edit: FrameDataEdit) => Promise<void>) | undefined;
}) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const [height, setHeight] = useState(360);
  const handler = useRef(onRequest);
  handler.current = onRequest;
  const focus = useRef(onFocus);
  focus.current = onFocus;
  const events = useRef(selection);
  events.current = selection;
  const snap = useRef(onSnapshot);
  snap.current = onSnapshot;
  const failed = useRef(onError);
  failed.current = onError;
  const dataEdit = useRef(onDataEdit);
  dataEdit.current = onDataEdit;
  const drawnPayload = useRef(payload);
  drawnPayload.current = payload;
  const modes = useRef({ selecting, selected, editing });
  modes.current = { selecting, selected, editing };
  // Commands given before this frame existed are not for it (a picture asked of the frame before it).
  const sent = useRef(command?.seq ?? 0);
  /** A picture was asked for and not answered yet: its timer. */
  const snapshotTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const snapshotDone = (url: string | null, reason?: string) => {
    if (!snapshotTimer.current) return;
    clearTimeout(snapshotTimer.current);
    snapshotTimer.current = null;
    snap.current?.(url, reason);
  };

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!ref.current || event.source !== ref.current.contentWindow) return;
      const msg = event.data as Record<string, unknown> | null;
      if (!msg || typeof msg !== 'object') return;
      if (answerScriptRequest(msg, ref.current.contentWindow!)) return;
      const type = msg['type'];
      const mode = modes.current;
      if (type === 'ready') setReady(true);
      else if (type === 'height' && typeof msg['height'] === 'number') setHeight(Math.min(Math.max(msg['height'], 120), FRAME_MAX_HEIGHT));
      else if (type === 'shortcut' && (msg['key'] === 'k' || msg['key'] === 'b' || msg['key'] === 'j')) {
        // A shortcut pressed with the focus in the frame: played here, where the app listens for it.
        window.dispatchEvent(new KeyboardEvent('keydown', { key: msg['key'], ctrlKey: true, bubbles: true }));
      } else if (type === 'focus' && typeof msg['top'] === 'number' && Number.isFinite(msg['top'])) {
        focus.current?.(ref.current.getBoundingClientRect().top + msg['top'], ref.current);
      } else if (type === 'select') {
        if (!mode.selecting && !mode.selected) return;
        const s = frameSelection(msg['selection']);
        if (s) events.current?.select(s);
      } else if (type === 'select-cleared') events.current?.cleared();
      else if (type === 'snapshot') {
        const url = msg['url'];
        // The frame says why it made no picture (too many parts, too tall); the text is its own, cut short.
        const reason = typeof msg['error'] === 'string' ? msg['error'].slice(0, 300) : undefined;
        snapshotDone(typeof url === 'string' && url.startsWith('data:image/png;base64,') && url.length < 80_000_000 ? url : null, reason);
      } else if (type === 'edit') {
        if (!mode.editing) return;
        const edit = frameEdit(msg['edit']);
        const rev = typeof msg['rev'] === 'number' && Number.isInteger(msg['rev']) && msg['rev'] > 0 ? msg['rev'] : undefined;
        if (edit) events.current?.edit(edit, rev);
      } else if (type === 'edit-pick') {
        if (!mode.editing) return;
        const block = clip(msg['block'], 60);
        if (block) events.current?.pick(block);
      } else if (type === 'edit-key') {
        if (!mode.editing) return;
        const key = msg['key'];
        if (key === 'undo' || key === 'redo') events.current?.key(key);
      } else if (type === 'select-mode') {
        if (msg['on'] === false) events.current?.stopped();
      } else if (type === 'data-edit') {
        // A change of data, only right after the person typed or clicked, and only as the page lets them.
        const id = msg['id'];
        const reply = (ok: boolean, error?: string) => ref.current?.contentWindow?.postMessage({ type: 'data-edit-done', id, ok, ...(error ? { error } : {}) }, '*');
        const change = frameDataEdit(msg, drawnPayload.current?.edits);
        if (typeof id !== 'number') return;
        if (!change || !dataEdit.current || !userActed()) {
          reply(false, t('dash.dataEditRefused'));
          return;
        }
        dataEdit.current(change).then(
          () => reply(true),
          (err: unknown) => reply(false, err instanceof Error && err.message ? err.message : t('app.error')),
        );
      } else if (type === 'error') failed.current?.(clip(msg['message'], 300) || t('dash.frameError.unknown'));
      else if (type === 'rendered') failed.current?.(null);
      else {
        // A download or a detail list: only right after the person clicked something in the page.
        const request = frameRequest(msg);
        if (request && userActed()) handler.current(request);
      }
    };
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      if (snapshotTimer.current) clearTimeout(snapshotTimer.current);
    };
  }, []);

  useEffect(() => {
    // The frame has an opaque origin, so the target origin cannot be named;
    // the message goes to this frame's window only.
    // bleed: the frame keeps 8 px around its blocks, which .dash-frame takes back, for the rings drawn around them.
    if (ready && payload) ref.current?.contentWindow?.postMessage({ type: 'render', bleed: true, ...payload }, '*');
  }, [ready, payload]);

  useEffect(() => {
    if (ready) ref.current?.contentWindow?.postMessage({ type: 'select-mode', on: selecting }, '*');
  }, [ready, selecting]);

  useEffect(() => {
    if (ready) ref.current?.contentWindow?.postMessage({ type: 'edit-mode', on: editing }, '*');
  }, [ready, editing]);

  const othersKey = JSON.stringify(others);
  useEffect(() => {
    if (ready) ref.current?.contentWindow?.postMessage({ type: 'presence', others: JSON.parse(othersKey) as unknown }, '*');
  }, [ready, othersKey]);

  useEffect(() => {
    if (!ready || !command || command.seq <= sent.current) return;
    sent.current = command.seq;
    if (command.msg['type'] === 'snapshot') {
      if (snapshotTimer.current) clearTimeout(snapshotTimer.current);
      // A page that never answers does not leave the download button spinning.
      snapshotTimer.current = setTimeout(() => {
        snapshotTimer.current = null;
        snap.current?.(null);
      }, SNAPSHOT_TIMEOUT);
    }
    ref.current?.contentWindow?.postMessage(command.msg, '*');
  }, [ready, command]);

  return (
    <iframe
      ref={ref}
      className="dash-frame"
      title={t('dash.frameTitle')}
      sandbox="allow-scripts"
      src={frameAddress(plugins, components, embed)}
      style={{ height }}
    />
  );
}
