import { useCallback, useEffect, useRef, useState } from 'react';
import { FileText, X } from 'lucide-react';
import { chat, errorText } from '../../api';
import { MAX_FILES_PER_MESSAGE, MAX_IMAGE_BYTES, MAX_UPLOAD_BYTES } from '../../../../src/shared/limits';
import { t } from '../../i18n';
import { Icon } from '../../ui';

/** A file on its way into the next message. */
export interface Pending {
  key: string;
  name: string;
  state: 'uploading' | 'ready' | 'failed';
  /** Its id in the conversation, and what the server read it as, once uploaded. */
  id?: string;
  kind?: 'image' | 'pdf' | 'text';
  error?: string;
  /** A picture shown while it is chosen. */
  preview?: string;
}

const mb = (bytes: number) => `${Math.round(bytes / (1024 * 1024))} MB`;
let counter = 0;

/**
 * The files of the next message: each uploaded as soon as it is added (the
 * conversation is made first when there is none yet), shown with its state,
 * and taken back from the conversation when removed before sending.
 */
export function useAttachments(ensureConversation: () => Promise<string>) {
  const [pending, setPending] = useState<Pending[]>([]);
  const latest = useRef(pending);
  latest.current = pending;
  const conv = useRef<string | null>(null);
  /** Counts the times the files were taken back: an upload that ends after that is taken back from its conversation too. */
  const generation = useRef(0);
  const previews = useRef(new Set<string>());
  const change = (key: string, fields: Partial<Pending>) => setPending((now) => now.map((p) => (p.key === key ? { ...p, ...fields } : p)));

  useEffect(
    () => () => {
      for (const url of previews.current) URL.revokeObjectURL(url);
    },
    [],
  );

  const add = useCallback(
    (files: File[]) => {
      const room = MAX_FILES_PER_MESSAGE - latest.current.length;
      const taken = files.slice(0, Math.max(room, 0));
      const extra: Pending[] = files.slice(taken.length).map((f) => ({ key: `f${++counter}`, name: f.name, state: 'failed', error: t('attach.tooMany', { max: MAX_FILES_PER_MESSAGE }) }));
      const added = taken.map((file): Pending & { file: File } => {
        const image = file.type.startsWith('image/');
        const limit = image ? MAX_IMAGE_BYTES : MAX_UPLOAD_BYTES;
        const preview = image && file.size <= limit && typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : undefined;
        if (preview) previews.current.add(preview);
        return {
          key: `f${++counter}`,
          name: file.name || t('attach.pasted'),
          file,
          ...(preview ? { preview } : {}),
          // Too large is said at once, before anything is sent.
          ...(file.size > limit ? { state: 'failed' as const, error: t('attach.tooLarge', { max: mb(limit) }) } : { state: 'uploading' as const }),
        };
      });
      const shown = [...added.map(({ file: _file, ...rest }) => rest), ...extra];
      latest.current = [...latest.current, ...shown];
      setPending((now) => [...now, ...shown]);
      const at = generation.current;
      for (const p of added) {
        if (p.state !== 'uploading') continue;
        void (async () => {
          try {
            const id = await ensureConversation();
            conv.current = id;
            const up = await chat.upload(id, p.file);
            // Another conversation was opened meanwhile: this file was never going to be sent.
            if (at !== generation.current) return void chat.removeFile(id, up.id).catch(() => undefined);
            change(p.key, { state: 'ready', id: up.id, kind: up.kind });
          } catch (err) {
            if (at === generation.current) change(p.key, { state: 'failed', error: errorText(err) });
          }
        })();
      }
    },
    [ensureConversation],
  );

  const remove = useCallback((key: string) => {
    const gone = latest.current.find((p) => p.key === key);
    // Uploaded but not sent: the conversation does not keep it.
    if (gone?.id && conv.current) void chat.removeFile(conv.current, gone.id).catch(() => undefined);
    setPending((now) => now.filter((p) => p.key !== key));
  }, []);

  /** The message went with these files: they are part of the conversation now. Files added since stay for the next one. */
  const clear = useCallback((sent: readonly string[]) => {
    const gone = new Set(sent);
    const keep = (p: Pending) => p.state !== 'failed' && !(p.id && gone.has(p.id));
    latest.current = latest.current.filter(keep);
    setPending((now) => now.filter(keep));
  }, []);

  /** Another conversation starts: files uploaded for this one and not sent are taken back. */
  const discard = useCallback(() => {
    generation.current += 1;
    for (const p of latest.current) if (p.id && conv.current) void chat.removeFile(conv.current, p.id).catch(() => undefined);
    latest.current = [];
    setPending([]);
  }, []);

  return {
    pending,
    add,
    remove,
    clear,
    discard,
    /** The files uploaded and ready to go with the message. */
    ready: pending.flatMap((p) => (p.state === 'ready' && p.id ? [{ id: p.id, name: p.name, kind: p.kind ?? ('text' as const) }] : [])),
    busy: pending.some((p) => p.state === 'uploading'),
  };
}

/** The files of the next message, above the box: each with its picture or icon, its state, and a way to take it out. */
export function AttachmentTray({ files, onRemove }: { files: Pending[]; onRemove: (key: string) => void }) {
  if (!files.length) return null;
  return (
    <div className="attach-tray">
      <ul aria-label={t('attach.title')}>
        {files.map((f) => (
          <li key={f.key} className={`attach-chip is-${f.state}`}>
            {f.preview ? <img src={f.preview} alt="" /> : <Icon icon={FileText} />}
            <span className="ellipsis" title={f.name}>
              {f.name}
            </span>
            {f.state === 'uploading' && <span className="muted small">{t('attach.uploading')}</span>}
            {f.state === 'failed' && <span className="attach-error small">{f.error}</span>}
            <button type="button" className="btn btn-icon btn-ghost btn-small" aria-label={t('attach.remove', { name: f.name })} onClick={() => onRemove(f.key)}>
              <Icon icon={X} />
            </button>
          </li>
        ))}
      </ul>
      <p className="muted small">{t('attach.cost')}</p>
    </div>
  );
}
