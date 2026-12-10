import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { GitBranch, LoaderCircle, Pencil, Pin, PinOff, Search, Trash2, Users } from 'lucide-react';
import { chat, errorText, type ConversationListItem, type ConversationMode } from '../../api';
import { relativeTime, t, type MessageKey } from '../../i18n';
import { confirmAction, ErrorText, Icon } from '../../ui';

/** Which part of the list a conversation goes in. */
type Section = 'pinned' | 'today' | 'week' | 'older';
const SECTIONS: { id: Section; label: MessageKey }[] = [
  { id: 'pinned', label: 'conv.pinned' },
  { id: 'today', label: 'conv.today' },
  { id: 'week', label: 'conv.week' },
  { id: 'older', label: 'conv.older' },
];

function sectionOf(c: ConversationListItem, now: Date): Section {
  if (c.pinned) return 'pinned';
  const at = new Date(c.updated_at);
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (at >= midnight) return 'today';
  return now.getTime() - at.getTime() < 7 * 86_400_000 ? 'week' : 'older';
}

/** The person's conversations, a page at a time, and what they do with them: find, rename, pin, delete. */
export function useConversations(filter: { mode?: ConversationMode | undefined; dashboard?: string | undefined; q: string }) {
  const [items, setItems] = useState<ConversationListItem[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const { mode, dashboard, q } = filter;

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    // Typing waits a moment, so each letter is not a request.
    const timer = setTimeout(
      () => {
        chat.list({ mode, dashboard, q }, controller.signal).then(
          (r) => {
            setItems(r.conversations);
            setNext(r.next);
            setError('');
            setLoading(false);
          },
          (err: unknown) => {
            if (controller.signal.aborted) return;
            setError(errorText(err, t('app.error')));
            setLoading(false);
          },
        );
      },
      q ? 250 : 0,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [mode, dashboard, q]);

  const more = useCallback(async () => {
    if (!next) return;
    setLoading(true);
    try {
      const r = await chat.list({ mode, dashboard, q, before: next });
      setItems((now) => [...now, ...r.conversations.filter((c) => !now.some((x) => x.id === c.id))]);
      setNext(r.next);
    } catch (err) {
      setError(errorText(err, t('app.error')));
    } finally {
      setLoading(false);
    }
  }, [mode, dashboard, q, next]);

  const change = (id: string, fields: Partial<ConversationListItem>) => setItems((now) => now.map((c) => (c.id === id ? { ...c, ...fields } : c)));
  const rename = async (id: string, title: string) => change(id, { title: (await chat.rename(id, title)).title });
  const pin = async (id: string, pinned: boolean) => {
    await chat.setPinned(id, pinned);
    // Pinned ones lead the list; unpinned, it goes back among the others by date.
    setItems((now) => {
      const moved = now.map((c) => (c.id === id ? { ...c, pinned } : c));
      return [...moved.filter((c) => c.pinned), ...moved.filter((c) => !c.pinned).sort((a, b) => b.updated_at.localeCompare(a.updated_at))];
    });
  };
  const remove = async (id: string) => {
    await chat.remove(id);
    setItems((now) => now.filter((c) => c.id !== id));
  };
  return { items, next, loading, error, more, rename, pin, remove };
}

/**
 * A searchable list of the person's conversations, pinned ones first, then by
 * day; each opens with a click, and is renamed, pinned or deleted from its row.
 */
export function ConversationList(props: {
  mode?: ConversationMode | undefined;
  dashboard?: string | undefined;
  current: string | null;
  onOpen: (c: ConversationListItem) => void;
  /** A conversation was deleted: the one open, maybe. */
  onRemoved?: (id: string) => void;
  /** Tell the mode of each one (a list of every kind). */
  showMode?: boolean;
}) {
  const [q, setQ] = useState('');
  const list = useConversations({ mode: props.mode, dashboard: props.dashboard, q: q.trim() });
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (editing) field.current?.select();
  }, [editing]);

  const act = async (task: () => Promise<unknown>) => {
    setError('');
    try {
      await task();
    } catch (err) {
      setError(errorText(err, t('app.error')));
    }
  };

  const save = (id: string) => {
    const title = draft.trim();
    setEditing(null);
    if (title) void act(() => list.rename(id, title));
  };

  const onKey = (e: KeyboardEvent<HTMLInputElement>, id: string) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      save(id);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setEditing(null);
    }
  };

  const remove = async (c: ConversationListItem) => {
    if (!(await confirmAction(t('conv.confirmRemove', { title: c.title }), { danger: true, confirm: t('common.delete') }))) return;
    await act(async () => {
      await list.remove(c.id);
      props.onRemoved?.(c.id);
    });
  };

  const now = new Date();
  const groups = SECTIONS.map((s) => ({ ...s, items: list.items.filter((c) => sectionOf(c, now) === s.id) })).filter((g) => g.items.length);

  return (
    <div className="conv-list">
      <label className="conv-search">
        <Icon icon={Search} />
        <span className="sr-only">{t('conv.search')}</span>
        <input type="search" value={q} placeholder={t('conv.search')} onChange={(e) => setQ(e.target.value)} />
      </label>
      <ErrorText>{error || list.error}</ErrorText>
      {!list.loading && list.items.length === 0 && <p className="muted small conv-empty">{t(q.trim() ? 'conv.noMatch' : 'conv.none')}</p>}
      {groups.map((g) => (
        <section key={g.id} aria-label={t(g.label)}>
          <p className="menu-label">{t(g.label)}</p>
          <ul>
            {g.items.map((c) => (
              <li key={c.id} className="conv-row" aria-current={c.id === props.current ? 'true' : undefined}>
                {editing === c.id ? (
                  <input
                    ref={field}
                    className="conv-rename"
                    aria-label={t('conv.renameTo', { title: c.title })}
                    value={draft}
                    maxLength={120}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => onKey(e, c.id)}
                    onBlur={() => save(c.id)}
                  />
                ) : (
                  <button type="button" className="conv-open" onClick={() => props.onOpen(c)}>
                    <span className="ellipsis">
                      {props.showMode && c.mode === 'analysis' ? `${t('ana.prefix')} · ` : ''}
                      {c.title}
                    </span>
                    <span className="muted small conv-meta">
                      {c.running && <Icon icon={LoaderCircle} className="spin" />}
                      {c.shared && <Icon icon={Users} />}
                      {c.forked && <Icon icon={GitBranch} />}
                      {c.dashboard && !props.dashboard ? `${c.dashboard} · ` : ''}
                      {relativeTime(c.updated_at)}
                    </span>
                  </button>
                )}
                <span className="conv-actions">
                  <button
                    type="button"
                    className="btn btn-icon btn-ghost btn-small"
                    aria-label={t(c.pinned ? 'conv.unpin' : 'conv.pin', { title: c.title })}
                    title={t(c.pinned ? 'conv.unpin' : 'conv.pin', { title: c.title })}
                    onClick={() => void act(() => list.pin(c.id, !c.pinned))}
                  >
                    <Icon icon={c.pinned ? PinOff : Pin} />
                  </button>
                  <button
                    type="button"
                    className="btn btn-icon btn-ghost btn-small"
                    aria-label={t('conv.rename', { title: c.title })}
                    title={t('conv.rename', { title: c.title })}
                    onClick={() => {
                      setDraft(c.title);
                      setEditing(c.id);
                    }}
                  >
                    <Icon icon={Pencil} />
                  </button>
                  <button
                    type="button"
                    className="btn btn-icon btn-ghost btn-small"
                    aria-label={t('conv.remove', { title: c.title })}
                    title={t('conv.remove', { title: c.title })}
                    disabled={c.running}
                    onClick={() => void remove(c)}
                  >
                    <Icon icon={Trash2} />
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {list.next && (
        <button type="button" className="btn btn-small btn-ghost conv-more" disabled={list.loading} onClick={() => void list.more()}>
          {t('conv.more')}
        </button>
      )}
    </div>
  );
}
