import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, useId } from 'react';
import {
  chat,
  ApiError,
  errorText,
  StreamInterrupted,
  type AiUsage,
  type ChatChange,
  type ChatContext,
  type ChatEvent,
  type ChatItem,
  type Conversation,
  type ConversationMode,
  type ConversationUsage,
  type ModelChoices,
} from '../api';
import { CONTEXT_SUMMARY_AT, CONTEXT_TRIM_AT, TURN_ENDINGS } from '../../../src/shared/chat';
import { ModelPicker } from './chat/ModelPicker';
import { AnalysisAnswer, AnswerActions, EvidenceChip, EvidenceDialog, VisualCard } from './AnalysisAnswer';
import { applyItems, localized, nextCursor, unitsOf, type LiveItem } from './chat/events';
import { StepMark, toolLabel } from './chat/steps';

// Where the steps are named and marked; kept importable from here.
export { StepMark, TOOL_KEYS, toolLabel } from './chat/steps';
import { PlanCard, ProposalList } from './PlanCard';
import { ActionCard } from './ActionCard';
import { currentLanguage, plural, t, type MessageKey } from '../i18n';
import { useNavigate } from '../router';
import { hueStyle } from '../shell';
import { useTabBusy, useTabTitle } from '../tabs';
import { parseInline, parseMarkdown, webAddress, type MdBlock } from '../../../src/shared/markdown';
import { ArrowUp, History, NotebookPen, Paperclip, ScanSearch, Sparkles, Square, Star, TriangleAlert, Users } from 'lucide-react';
import { ErrorText, formatDate, formatUsd, Icon, Popover } from '../ui';
import { AssistantNotes } from './chat/AssistantNotes';
import { ConversationList } from './chat/ConversationList';
import { AttachmentTray, useAttachments } from './chat/attachments';
import { ACCEPTED_FILES, MAX_MESSAGE_CHARS } from '../../../src/shared/limits';
import { draftChatHref, pageChatHref } from './chat/links';

/** How often a conversation whose answer runs in another server process is read again. */
const ELSEWHERE_POLL_MS = 3_000;

/**
 * The assistant: a conversation next to a dashboard (or on its own page, to
 * start a new one). Changes it saves are drafts; each can be undone here.
 */


export interface ChatPanelProps {
  /** The dashboard on screen; absent when starting a new dashboard. */
  dashboard?: string | undefined;
  /** Where the person is, read when a message is sent. */
  context: () => ChatContext;
  /** A conversation to open (from a link). */
  conversation?: string | null | undefined;
  usage: AiUsage | null;
  /** The assistant saved or undid a draft. */
  onChange?: ((change: ChatChange & { undone?: boolean }) => void) | undefined;
  /** Shows a change of the dashboard on screen. */
  onShow?: ((change: ChatChange) => void) | undefined;
  /** analysis: the page of the analysis assistant; its conversations only. Otherwise new ones can be either. */
  mode?: ConversationMode | undefined;
  /** Number and date format for tables and charts in answers. */
  locale?: string | undefined;
  /** A short name of what is selected in the dashboard: the message will be about it. */
  selection?: string | null | undefined;
  onClearSelection?: (() => void) | undefined;
  onClose?: (() => void) | undefined;
  /** Inside a panel that already names it: no title of its own. */
  embedded?: boolean | undefined;
  /** Opens a piece of evidence somewhere else (a side panel) instead of a dialog. */
  onEvidence?: ((conversation: string, id: string) => void) | undefined;
  /** The page lists the conversations itself. */
  hideHistory?: boolean | undefined;
  /** A conversation was started, or a turn of it ended. */
  onConversation?: ((id: string) => void) | undefined;
  /** A request prepared elsewhere (the studio's palette), put in the box to finish and send; once per seq. */
  /** Text to put in the box (a new seq puts it again); a question starts a new conversation as one (analysis). */
  draft?: { seq: number; text: string; mode?: 'build' | 'analysis' | undefined } | null | undefined;
  /** Questions the team's leads offer to start from, shown before anything is asked. */
  references?: { question: string; owner: string }[] | undefined;
  /** A conversation was read: who it belongs to, whether it is shared, its question. */
  onLoaded?: ((conversation: Conversation) => void) | undefined;
}

const NO_REFERENCES: { question: string; owner: string }[] = [];


/** What the assistant saw when it looked at a dashboard: small pictures, each opening full size in a new tab. */
function Pictures({ conversation, images }: { conversation: string; images: string[] }) {
  return (
    <span className="chat-pictures">
      {images.map((file, i) => {
        const url = chat.pictureUrl(conversation, file);
        const label = t('chat.picture', { n: i + 1, total: images.length });
        return (
          <a key={file} href={url} target="_blank" rel="noopener noreferrer" title={label} aria-label={label}>
            <img src={url} alt="" loading="lazy" />
          </a>
        );
      })}
    </span>
  );
}

function Inline({ text }: { text: string }) {
  return (
    <>
      {parseInline(text).map((span, i) => {
        if (span.kind === 'strong') return <strong key={i}>{span.text}</strong>;
        if (span.kind === 'em') return <em key={i}>{span.text}</em>;
        if (span.kind === 'code') return <code key={i}>{span.text}</code>;
        if (span.kind === 'link') {
          // Only a web page opens, in a new tab; any other address (javascript:, data:…) is just its words.
          const href = webAddress(span.href);
          return href ? (
            <a key={i} href={href} target="_blank" rel="noopener noreferrer">
              {span.text}
            </a>
          ) : (
            <Fragment key={i}>{span.text}</Fragment>
          );
        }
        return <Fragment key={i}>{span.text}</Fragment>;
      })}
    </>
  );
}

function Lines({ text }: { text: string }) {
  return (
    <>
      {text.split('\n').map((line, i) => (
        <Fragment key={i}>
          {i > 0 && <br />}
          <Inline text={line} />
        </Fragment>
      ))}
    </>
  );
}

function Blocks({ blocks }: { blocks: MdBlock[] }) {
  return (
    <>
      {blocks.map((b, i) => {
        switch (b.kind) {
          case 'heading':
            return (
              <p key={i} className="chat-heading">
                <Inline text={b.text} />
              </p>
            );
          case 'paragraph':
            return (
              <p key={i}>
                <Lines text={b.lines.join('\n')} />
              </p>
            );
          case 'list': {
            const items = b.items.map((item, j) => (
              <li key={j}>
                <Lines text={item.text} />
                {item.children.length > 0 && <Blocks blocks={item.children} />}
              </li>
            ));
            return b.ordered ? (
              <ol key={i} start={b.start}>
                {items}
              </ol>
            ) : (
              <ul key={i}>{items}</ul>
            );
          }
          case 'table':
            return (
              <div key={i} className="chat-table-wrap">
                <table className="chat-table">
                  <thead>
                    <tr>
                      {b.head.map((h, j) => (
                        <th key={j} className={b.align[j] === 'right' ? 'num' : undefined} style={{ textAlign: b.align[j] ?? 'left' }}>
                          <Inline text={h} />
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {b.rows.map((row, r) => (
                      <tr key={r}>
                        {b.head.map((_h, j) => (
                          <td
                            key={j}
                            className={b.align[j] === 'right' ? 'num' : undefined}
                            style={b.align[j] ? { textAlign: b.align[j]! } : undefined}
                          >
                            <Inline text={row[j] ?? ''} />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case 'code':
            return (
              <pre key={i} className="chat-code">
                <code>{b.text}</code>
              </pre>
            );
          case 'quote':
            return (
              <blockquote key={i} className="chat-quote">
                <Blocks blocks={b.blocks} />
              </blockquote>
            );
          case 'rule':
            return <hr key={i} className="chat-rule" />;
        }
      })}
    </>
  );
}

/** The assistant's text, drawn as elements, never as HTML; read again only when the text changes. */
const Prose = memo(function Prose({ text }: { text: string }) {
  const blocks = useMemo(() => parseMarkdown(text), [text]);
  return (
    <div className="chat-text">
      <Blocks blocks={blocks} />
    </div>
  );
});

function BlockChips({ change }: { change: ChatChange }) {
  const chips = [
    ...change.blocks.added.map((b) => ({ b, kind: 'added', label: t('chat.change.added') })),
    ...change.blocks.changed.map((b) => ({ b, kind: 'changed', label: t('chat.change.changed') })),
    ...change.blocks.removed.map((b) => ({ b, kind: 'removed', label: t('chat.change.removed') })),
  ];
  return (
    <div className="chat-change-blocks">
      {chips.map((c) => (
        <span key={`${c.kind}:${c.b}`} className={`block-chip ${c.kind}`} title={c.label}>
          <span className="sr-only">{c.label}: </span>
          {c.b}
        </span>
      ))}
      {change.blocks.moved && <span className="block-chip">{t('chat.change.moved')}</span>}
      {change.blocks.settings && <span className="block-chip">{t('chat.change.settings')}</span>}
      {change.blocks.look && <span className="block-chip">{t('chat.change.look')}</span>}
    </div>
  );
}

/** A step's state: a pulse while it runs, a mark once it is done; never colour alone. */

/** How close to the end of the log (px) still counts as reading the end: new text then keeps it in view. */
const STICK = 48;

interface LogProps {
  items: LiveItem[];
  loading: boolean;
  running: boolean;
  conv: string | null;
  abouts: Record<number, string>;
  analysis: boolean;
  dashboard: string | undefined;
  locale: string | undefined;
  tab: string | undefined;
  suggestions: MessageKey[];
  /** The team's reference questions, offered before anything is asked. */
  references: { question: string; owner: string }[];
  /** Someone else's investigation, shared with the team: read only. */
  readOnly: boolean;
  hasShow: boolean;
  onSuggest: (text: string) => void;
  /** In one's own analysis: branch before a turn, to change its question (again: false) or ask it again. */
  onBranch?: ((turn: number, text: string, again: boolean) => void) | undefined;
  onEvidence: (id: string) => void;
  onUndo: (item: Extract<ChatItem, { kind: 'change' }>) => void;
  onShow: (change: ChatChange) => void;
  onPinned: (change: ChatChange) => void;
  onOpen: (url: string) => void;
}

/**
 * The conversation so far. Apart from the box where the person types, so typing
 * does not draw the log again; each message draws again only when it changes.
 */
const ChatLog = memo(function ChatLog(props: LogProps) {
  const { items, running, conv, analysis } = props;
  const units = unitsOf(items);
  // Under the last text of each finished answer: copy it, or save it.
  const finalText = new Map<number, number>();
  units.forEach((unit, u) => {
    if (unit.kind !== 'steps' && unit.item.kind === 'text') finalText.set(unit.item.turn, u);
  });
  const lastTurn = items.reduce((m, it) => Math.max(m, it.turn), 0);
  const answerOf = (turn: number) =>
    items
      .filter((it): it is Extract<LiveItem, { kind: 'text' }> => it.kind === 'text' && it.turn === turn)
      .map((it) => it.text)
      .join('\n\n');
  const questionOf = (turn: number) => items.find((it): it is Extract<LiveItem, { kind: 'user' }> => it.kind === 'user' && it.turn === turn)?.text ?? '';
  return (
    <>
      {props.loading && <p className="muted small">{t('app.loading')}</p>}
      {!props.loading && items.length === 0 && (
        <div className="chat-empty">
          {analysis && (
            <>
              <span className="chat-empty-ico" style={hueStyle('var(--hue-analysis)')} aria-hidden="true">
                <Icon icon={ScanSearch} />
              </span>
              <h2 className="chat-empty-title">{t('ana.empty.title')}</h2>
            </>
          )}
          <p>{t(analysis ? 'ana.empty' : props.dashboard ? 'chat.empty.dashboard' : 'chat.empty.new')}</p>
          {props.references.length > 0 && (
            <div className="stack-tight chat-references">
              <span className="muted small">{t('ana.references')}</span>
              {props.references.map((r) => (
                <button key={r.question} type="button" className="chat-suggest" onClick={() => props.onSuggest(r.question)}>
                  <Icon icon={Star} />
                  <span>{r.question}</span>
                </button>
              ))}
            </div>
          )}
          <div className="stack">
            {props.suggestions.map((key) => (
              <button key={key} type="button" className="chat-suggest" onClick={() => props.onSuggest(t(key))}>
                <Icon icon={Sparkles} />
                <span>{t(key)}</span>
              </button>
            ))}
          </div>
          <p className="small">{t(analysis ? 'ana.readOnly' : 'chat.drafts')}</p>
        </div>
      )}
      {units.map((unit, u) => {
        if (unit.kind === 'steps') {
          const live = running && u === units.length - 1;
          const tools = unit.entries.filter((e): e is Extract<LiveItem, { kind: 'tool' }> => e.kind === 'tool');
          const failed = tools.some((e) => e.ok === false);
          const n = tools.length;
          return (
            <details key={unit.key} className="chat-steps" open={live}>
              <summary>
                {live ? <StepMark ok={null} running /> : <StepMark ok={!failed} running={false} />}
                <span>{live ? t('chat.thinking') : n === 0 ? t('chat.steps.notes') : plural(n, 'chat.steps.one', 'chat.steps.other')}</span>
                {!live && failed && <span className="sr-only">{t('chat.tool.failed')}</span>}
              </summary>
              <ol className="chat-step-list">
                {unit.entries.map((e, j) =>
                  e.kind === 'progress' ? (
                    <li key={j} className="chat-progress">
                      {e.text}
                    </li>
                  ) : (
                    <li key={j} className="chat-tool">
                      <StepMark ok={e.ok} running={running && e.ok === null} />
                      <span>{toolLabel(e.name)}</span>
                      {e.evidence && conv && <EvidenceChip id={e.evidence} onOpen={props.onEvidence} />}
                      {e.ok === false && <span className="sr-only">{t('chat.tool.failed')}</span>}
                      {e.images && conv && <Pictures conversation={conv} images={e.images} />}
                    </li>
                  ),
                )}
              </ol>
            </details>
          );
        }
        const { item, key: i } = unit;
        switch (item.kind) {
          case 'user':
            return (
              <div
                key={i}
                className="chat-user"
                // When it was asked, and which model answered: on hover.
                title={item.at ? [formatDate(item.at), item.model].filter(Boolean).join(' · ') : undefined}
              >
                {(item.about ?? props.abouts[item.turn]) && <span className="chat-about">{t('chat.about', { what: (item.about ?? props.abouts[item.turn])! })}</span>}
                {item.text}
                {props.onBranch && !running && (
                  <button type="button" className="btn btn-small btn-ghost chat-user-edit" onClick={() => props.onBranch!(item.turn, item.text, false)}>
                    {t('chat.fork.edit')}
                  </button>
                )}
              </div>
            );
          case 'text':
            return finalText.get(item.turn) === u && !(running && item.turn === lastTurn) ? (
              <Fragment key={i}>
                <Prose text={item.text} />
                <AnswerActions text={answerOf(item.turn)} name={questionOf(item.turn) || t('chat.title')} />
              </Fragment>
            ) : (
              <Prose key={i} text={item.text} />
            );
          case 'file':
            return (
              <div key={i} className="chat-file">
                {/* A web page is kept as its text, like a spreadsheet: its name tells them apart. */}
                <span className="tag">{t(/\.html?$/i.test(item.name) ? 'chat.file.page' : (`chat.file.${item.file_kind}` as MessageKey))}</span>
                <span>{item.name}</span>
                {item.file_kind === 'image' && item.id && conv && <img className="chat-file-thumb" src={chat.pictureUrl(conv, item.id)} alt={item.name} loading="lazy" />}
              </div>
            );
          case 'plan':
            return <PlanCard key={i} plan={item.plan} compact />;
          case 'proposals':
            return <ProposalList key={i} proposals={item.proposals} />;
          case 'action':
            return <ActionCard key={`${i}:${item.action.status}`} conversation={conv} action={item.action} readOnly={props.readOnly} />;
          case 'progress':
          case 'tool':
            return null;
          case 'analysis':
            return conv ? (
              <Fragment key={i}>
                <AnalysisAnswer
                  answer={item.answer}
                  conversation={conv}
                  locale={props.locale}
                  onEvidence={props.onEvidence}
                  dashboard={props.dashboard}
                  tab={props.tab}
                  onPinned={props.onPinned}
                  turn={item.turn}
                  rating={item.rating}
                  readOnly={props.readOnly}
                  onAsk={props.readOnly ? undefined : props.onSuggest}
                />
                {props.onBranch && !running && item.turn === lastTurn && (
                  <button type="button" className="btn btn-small" onClick={() => props.onBranch!(item.turn, questionOf(item.turn), true)}>
                    {t('chat.fork.again')}
                  </button>
                )}
              </Fragment>
            ) : null;
          case 'visual':
            return conv ? (
              <VisualCard
                key={i}
                conversation={conv}
                visual={item.visual}
                locale={props.locale}
                onEvidence={props.onEvidence}
                dashboard={props.dashboard}
                tab={props.tab}
                onPinned={props.onPinned}
                readOnly={props.readOnly}
              />
            ) : null;
          case 'change':
            return <ChangeCard key={i} item={item} here={props.dashboard === item.dashboard && props.hasShow} conv={conv} running={running} onShow={props.onShow} onUndo={props.onUndo} onOpen={props.onOpen} />;
          case 'notice':
            return (
              <p key={i} className="chat-notice" role="status">
                <Icon icon={TriangleAlert} />
                <span>{item.message}</span>
              </p>
            );
          case 'error':
            return (
              <ErrorText key={i} small>
                {item.message}
              </ErrorText>
            );
        }
      })}
      {running && items.at(-1)?.kind === 'user' && <p className="chat-progress">{t('chat.thinking')}</p>}
    </>
  );
});

/** A draft the assistant saved: the blocks it touched, a way to see it and to undo it. */
const ChangeCard = memo(function ChangeCard(props: {
  item: Extract<ChatItem, { kind: 'change' }>;
  here: boolean;
  conv: string | null;
  running: boolean;
  onShow: (change: ChatChange) => void;
  onUndo: (item: Extract<ChatItem, { kind: 'change' }>) => void;
  onOpen: (url: string) => void;
}) {
  const { item, conv } = props;
  return (
    <div className={`chat-change${item.undone ? ' undone' : ''}`}>
      <div>
        <strong>{item.undone ? t('chat.change.undoneTitle', { title: item.title }) : t('chat.change.title', { title: item.title })}</strong>
        <div className="muted small">{item.from >= 1 ? t('chat.change.versions', { from: item.from, to: item.to }) : t('chat.change.created', { to: item.to })}</div>
      </div>
      {!item.undone && <BlockChips change={item} />}
      {!item.undone && (
        <div className="row">
          {props.here ? (
            <button type="button" className="btn btn-small" onClick={() => props.onShow(item)}>
              {t('chat.change.show')}
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-small btn-primary"
              onClick={() => props.onOpen(conv ? draftChatHref(item.dashboard, conv) : `/d/${encodeURIComponent(item.dashboard)}?version=draft`)}
            >
              {t('chat.change.open')}
            </button>
          )}
          {item.undoable && (
            <button type="button" className="btn btn-small btn-ghost" onClick={() => props.onUndo(item)} disabled={props.running}>
              {t('chat.change.undo')}
            </button>
          )}
        </div>
      )}
    </div>
  );
});

export function ChatPanel(props: ChatPanelProps) {
  const uid = useId();
  const navigate = useNavigate();
  const [conversations, setConversations] = useState<{ id: string; title: string; mode: ConversationMode; updated_at: string }[]>([]);
  const [conv, setConv] = useState<string | null>(null);
  /** The open conversation's mode, and the one a new conversation starts in. */
  const [convMode, setConvMode] = useState<ConversationMode>(props.mode ?? 'build');
  const [newMode, setNewMode] = useState<ConversationMode>(props.mode ?? 'build');
  const mode = conv ? convMode : newMode;
  const [evidence, setEvidence] = useState<string | null>(null);
  const [items, setItems] = useState<LiveItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [running, setRunning] = useState(false);
  // The tab shows the assistant at work, and asks to be seen when it ends behind.
  useTabBusy(running);
  // On the assistant's own page, the tab bears the conversation's name (the analysis page names its own).
  useTabTitle(!props.dashboard && props.mode !== 'analysis' ? conversations.find((c) => c.id === conv)?.title : null);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  /** Someone else's investigation, shared with the team: who shared it and what it asked. */
  const [shared, setShared] = useState<{ owner: string; question: string } | null>(null);
  const [usage, setUsage] = useState<AiUsage | null>(props.usage);
  /** An answer that did not finish: the message to ask again, or to say continue when something was kept. */
  const [retry, setRetry] = useState<{ text: string; files: { id: string; name: string; kind: 'image' | 'pdf' | 'text' }[]; stored: boolean } | null>(null);
  /** The models the team may choose, and the conversation's choice (null: its task's model). */
  const [choices, setChoices] = useState<ModelChoices | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  /** What the open conversation has cost, and how full it is. */
  const [meter, setMeter] = useState<ConversationUsage | null>(null);
  useEffect(() => {
    chat.models().then(setChoices, () => setChoices(null));
  }, []);
  const abort = useRef<AbortController | null>(null);
  const turn = useRef(0);
  const newBlock = useRef(true);
  const log = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  /**
   * Which load of a conversation is the current one. Opening another conversation, starting a new one
   * or sending a message makes any answer still on its way for an earlier one count for nothing.
   */
  const loadSeq = useRef(0);
  /** The person reads the end of the log: new text keeps it in view. Scrolled up to read, it stays put. */
  const stick = useRef(true);
  // What the page gives changes with every draw of it; the log keeps stable callbacks that call the latest.
  const latest = useRef(props);
  latest.current = props;
  const convRef = useRef(conv);
  convRef.current = conv;
  /** Takes back the files waiting in the tray (set below, once the tray exists). */
  const discardFiles = useRef<() => void>(() => undefined);

  const refreshList = useCallback(async () => {
    const r = await chat.list({ dashboard: props.dashboard }).catch(() => null);
    const list = (r?.conversations ?? []).filter((c) => props.mode !== 'analysis' || c.mode === 'analysis');
    if (r) setConversations(list);
    return list;
  }, [props.dashboard, props.mode]);

  /** The conversation's answer runs on in another server process: waiting for it to end. */
  const [elsewhere, setElsewhere] = useState(false);
  /**
   * Follows an answer that was already running when the conversation opened:
   * its events from the start (the turn is drawn again from them), or, when
   * another server process runs it, the conversation read again every few
   * seconds until it ends.
   */
  const resume = useRef<(id: string, mine: number) => void>(() => undefined);
  resume.current = (id: string, mine: number) => {
    const controller = new AbortController();
    abort.current = controller;
    setRunning(true);
    let first = true;
    const current = () => mine === loadSeq.current;
    void chat
      .attach(
        id,
        0,
        (e) => {
          if (!current()) return;
          if (first && e.type === 'turn') {
            first = false;
            // The question and its files stay; what was answered so far comes again in the events.
            setItems((prev) => prev.filter((i) => i.turn < e.turn || i.kind === 'user' || i.kind === 'file'));
          }
          onEvent(e);
        },
        controller.signal,
      )
      .catch(async (err: unknown) => {
        if (controller.signal.aborted || !current()) return;
        if (!(err instanceof ApiError && err.status === 404)) {
          setError(errorText(err));
          return;
        }
        setElsewhere(true);
        for (;;) {
          await new Promise((r) => setTimeout(r, ELSEWHERE_POLL_MS));
          if (!current()) return;
          const c = await chat.get(id).catch(() => null);
          if (c && !c.running) {
            setItems(localized(c.items));
            turn.current = c.items.reduce((m, i) => Math.max(m, i.turn), 0);
            return;
          }
        }
      })
      .finally(() => {
        if (!current()) return;
        setRunning(false);
        setElsewhere(false);
        abort.current = null;
        void refreshList();
      });
  };

  const open = useCallback(async (id: string) => {
    const mine = ++loadSeq.current;
    // Files waiting for a message belong to the conversation they were uploaded to, not to this one.
    if (id !== convRef.current) discardFiles.current();
    setConv(id);
    setRetry(null);
    setLoading(true);
    setError('');
    stick.current = true;
    try {
      const c = await chat.get(id);
      if (mine !== loadSeq.current) return;
      setConvMode(c.mode);
      setChosen(c.model_id ?? null);
      setMeter(c.usage ?? null);
      setItems(localized(c.items));
      const asked = c.items.find((i) => i.kind === 'user');
      setShared(c.mine === false ? { owner: c.owner ?? '', question: asked && asked.kind === 'user' ? asked.text : c.title } : null);
      latest.current.onLoaded?.(c);
      turn.current = c.items.reduce((m, i) => Math.max(m, i.turn), 0);
      // Still answering (a reload, another tab): follow it.
      if (c.running && c.mine !== false) resume.current(id, mine);
    } catch (err) {
      if (mine === loadSeq.current) setError(errorText(err));
    } finally {
      if (mine === loadSeq.current) setLoading(false);
    }
  }, []);

  // The latest conversation about this dashboard opens by default, unless the person started something meanwhile.
  useEffect(() => {
    let live = true;
    const at = loadSeq.current;
    void refreshList().then((list) => {
      if (!live || loadSeq.current !== at) return;
      const first = props.conversation ?? (props.dashboard ? list[0]?.id : undefined);
      if (first) void open(first);
    });
    return () => {
      live = false;
      abort.current?.abort();
    };
  }, [props.dashboard, props.conversation, refreshList, open]);

  useEffect(() => setUsage(props.usage), [props.usage]);

  useEffect(() => {
    if (!props.draft) return;
    setText(props.draft.text);
    if (props.draft.mode) setNewMode(props.draft.mode);
    requestAnimationFrame(() => {
      const el = input.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
    // Only a new request (a new seq) fills the box: the analysis page makes its draft object on every draw,
    // and the person may have typed over the text since.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.draft?.seq]);

  // Selecting something is the start of a question about it.
  useEffect(() => {
    if (props.selection) input.current?.focus();
  }, [props.selection]);

  /** What each message of this session was about, by turn. */
  const [abouts, setAbouts] = useState<Record<number, string>>({});

  // Before the browser paints: the end stays in view while the person reads it, not while they read further up.
  useLayoutEffect(() => {
    const el = log.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [items, loading]);

  const onLogScroll = () => {
    const el = log.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight <= STICK;
  };

  /**
   * The open conversation, or a new one made now (a file attached before the
   * first message needs one): made once, however many ask at the same time.
   */
  const creating = useRef<Promise<string> | null>(null);
  const ensureConversation = useCallback(async (): Promise<string> => {
    if (convRef.current) return convRef.current;
    creating.current ??= chat
      .create(props.dashboard, mode, chosen)
      .then((r) => {
        convRef.current = r.id;
        setConvMode(mode);
        setConv(r.id);
        // On the assistant's own page, a reload comes back to this conversation.
        if (!props.dashboard) navigate(pageChatHref(props.mode === 'analysis' ? 'analysis' : 'assistant', r.id), { silent: true });
        return r.id;
      })
      .finally(() => {
        creating.current = null;
      });
    return creating.current;
  }, [props.dashboard, props.mode, mode, chosen, navigate]);
  const attachments = useAttachments(ensureConversation);
  discardFiles.current = attachments.discard;
  const picker = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  const startNew = () => {
    if (running) return;
    attachments.discard();
    setRetry(null);
    setQueued(null);
    loadSeq.current++;
    setConv(null);
    setChosen(null);
    setMeter(null);
    setItems([]);
    setShared(null);
    setError('');
    setLoading(false);
    turn.current = 0;
    input.current?.focus();
  };

  const onEvent = (e: ChatEvent) => {
    // Where the turn is before this event decides where its text goes (events.ts).
    const before = { turn: turn.current, newBlock: newBlock.current };
    const after = nextCursor(before, e);
    turn.current = after.turn;
    newBlock.current = after.newBlock;
    setItems((prev) => applyItems(prev, before, e));
    if (e.type === 'change') {
      const { type: _type, ...change } = e;
      latest.current.onChange?.(change);
    } else if (e.type === 'usage') {
      setUsage((u) => ({ enabled: true, default_limit: u?.default_limit ?? true, used_usd: e.used_usd, limit_usd: e.limit_usd }));
      if (e.conversation_usd !== undefined) setMeter({ usd: e.conversation_usd, context_tokens: e.context_tokens ?? 0 });
    }
  };

  /** Another model for the conversation's next turns; a new conversation starts with it. */
  const choose = (id: string | null) => {
    setChosen(id);
    if (conv) void chat.setModel(conv, id).catch((err: unknown) => setError(errorText(err)));
  };

  /** One message written while the assistant answers: it goes when the answer ends. */
  const [queued, setQueuedState] = useState<string | null>(null);
  const queuedRef = useRef<string | null>(null);
  const setQueued = (value: string | null) => {
    queuedRef.current = value;
    setQueuedState(value);
  };
  /** The last message sent, brought back with the up arrow in an empty box. */
  const lastSent = useRef('');

  const send = async (message: string, again?: typeof attachments.ready) => {
    const body = message.trim();
    if (!body) return;
    // Written while the assistant answers: it waits for the answer to end.
    if (running && !again) {
      setQueued(body);
      setText('');
      return;
    }
    // While the conversation loads, a message would be drawn and then lost.
    if (running || loading || attachments.busy) return;
    lastSent.current = body;
    setRetry(null);
    // Whatever was still loading is for an earlier view: this message is what the log shows now.
    loadSeq.current++;
    stick.current = true;
    setError('');
    setRunning(true);
    setText('');
    const controller = new AbortController();
    abort.current = controller;
    let id: string | null = conv;
    const bubble: LiveItem = { kind: 'user', turn: turn.current + 1, text: body };
    // The files go with the message: shown above it, as the conversation will show them.
    const files = again ?? attachments.ready;
    const attached: LiveItem[] = files.map((f) => ({ kind: 'file', turn: bubble.turn, id: f.id, name: f.name, media_type: '', file_kind: f.kind }));
    let heard = false;
    /** The answer ended with an error, a stop or a cut; and whether the turn kept anything. */
    let failed = false;
    let stored = false;
    /** Events seen, to follow the answer again from there when the connection breaks. */
    let seen = 0;
    const handle = (e: ChatEvent) => {
      seen += 1;
      if (!heard) attachments.clear(files.map((f) => f.id));
      heard = true;
      // A stop through the server, a limit or a cut ends the turn unfinished, as an error does.
      if (e.type === 'error' || (e.type === 'notice' && TURN_ENDINGS.has(e.code))) failed = true;
      if (e.type === 'done') stored = e.stored ?? true;
      onEvent(e);
    };
    try {
      id = await ensureConversation();
      setItems((prev) => [...prev, ...attached, bubble]);
      const about = props.selection;
      if (about) setAbouts((a) => ({ ...a, [bubble.turn]: about }));
      newBlock.current = true;
      try {
        await chat.send(id, body, { ...props.context(), language: currentLanguage() }, handle, controller.signal, files.map((f) => f.id), props.selection ?? undefined);
      } catch (err) {
        // The connection broke while the answer runs on the server: follow it again from the event after the last one seen.
        if (!(err instanceof StreamInterrupted) || !heard || controller.signal.aborted) throw err;
        try {
          await chat.attach(id, seen, handle, controller.signal);
        } catch {
          // It cannot be followed again (another server process runs it, or it is gone): the answer was cut off.
          throw err;
        }
      }
    } catch (err) {
      failed = true;
      if (controller.signal.aborted) {
        setItems((prev) => [...prev, { kind: 'notice', turn: turn.current, code: 'stopped', message: t('chat.notice.stopped') }]);
      } else {
        // Nothing came back: the message was not taken. It goes back in the box, to send again.
        if (!heard) {
          setItems((prev) => prev.filter((i) => i !== bubble && !attached.includes(i)));
          setText((now) => (now ? now : body));
        }
        setError(errorText(err));
      }
    } finally {
      setRunning(false);
      abort.current = null;
      void refreshList();
      if (id) props.onConversation?.(id);
      // Something came back but the answer did not finish: it can be asked again, or continued.
      if (failed && heard) setRetry({ text: body, files, stored });
      // A message written meanwhile goes now; after a failure it goes back in the box instead.
      const waiting = queuedRef.current;
      setQueued(null);
      if (waiting && failed) setText((now) => (now ? now : waiting));
      else if (waiting) setNext(waiting);
    }
  };

  /**
   * The message written meanwhile, sent once the answer ended and the panel was drawn again: by the send of that
   * draw, so with the files in the tray then and the page as it is then, not those of the message before.
   */
  const [next, setNext] = useState<string | null>(null);
  useEffect(() => {
    if (next === null || running || loading || attachments.busy) return;
    setNext(null);
    void send(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [next, running, loading, attachments.busy]);

  /** A copy of this analysis before a turn: its question in the box to change it, or asked again at once. */
  const branch = async (before: number, question: string, again: boolean) => {
    const from = convRef.current;
    if (!from || running) return;
    setError('');
    try {
      const { id } = await chat.fork(from, before);
      // Files waiting in the tray were uploaded to the conversation copied, not to the copy.
      attachments.discard();
      // The next message goes to the copy.
      convRef.current = id;
      await open(id);
      if (!props.dashboard) navigate(pageChatHref(props.mode === 'analysis' ? 'analysis' : 'assistant', id), { silent: true });
      props.onConversation?.(id);
      void refreshList();
      if (again) await send(question, []);
      else {
        setText(question);
        input.current?.focus();
      }
    } catch (err) {
      setError(errorText(err));
    }
  };

  const undo = useCallback(async (item: Extract<ChatItem, { kind: 'change' }>) => {
    const id = convRef.current;
    if (!id) return;
    setError('');
    try {
      const r = await chat.undo(id, item.turn, item.dashboard);
      setItems((prev) => prev.map((i) => (i === item ? { ...i, undoable: false, undone: true } : i)));
      latest.current.onChange?.({ dashboard: item.dashboard, title: item.title, from: item.from, to: r.version, blocks: item.blocks, undone: true });
    } catch (err) {
      setError(errorText(err));
    }
  }, []);

  const openEvidence = useCallback((id: string) => {
    const c = convRef.current;
    const onEvidence = latest.current.onEvidence;
    if (onEvidence && c) onEvidence(c, id);
    else setEvidence(id);
  }, []);
  const show = useCallback((change: ChatChange) => latest.current.onShow?.(change), []);
  const pinned = useCallback((change: ChatChange) => latest.current.onChange?.(change), []);
  const suggest = useCallback((value: string) => {
    setText(value);
    input.current?.focus();
  }, []);
  const closeEvidence = useCallback(() => setEvidence(null), []);

  /** Stops the answer on the server, wherever it runs; the stream then ends by itself. Without the server, the request is dropped. */
  const stop = async () => {
    const id = convRef.current;
    if (id) {
      try {
        if ((await chat.stop(id)).stopped) return;
      } catch {
        // Unreachable: the request is dropped below, and the answer stops when nobody follows it.
      }
    }
    abort.current?.abort();
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send(text);
    } else if (e.key === 'Escape' && running) {
      // Escape in the box stops the answer.
      e.preventDefault();
      e.stopPropagation();
      void stop();
    } else if (e.key === 'ArrowUp' && !text && lastSent.current) {
      e.preventDefault();
      setText(lastSent.current);
    }
  };

  const overLimit = usage ? usage.used_usd >= usage.limit_usd : false;
  const analysis = mode === 'analysis';
  const suggestions = useMemo<MessageKey[]>(
    () =>
      analysis
        ? props.dashboard
          ? ['ana.suggest.why', 'ana.suggest.compare']
          : ['ana.suggest.drop', 'ana.suggest.waste']
        : props.dashboard
          ? ['chat.suggest.explain', 'chat.suggest.chart', 'chat.suggest.compare']
          : ['chat.suggest.newFunnel', 'chat.suggest.newExplore'],
    [analysis, props.dashboard],
  );
  const title = analysis ? t('ana.title') : t('chat.title');
  const tab = props.context().tab;

  return (
    <aside className={`chat${props.embedded ? ' embedded' : ''}`} aria-label={title}>
      {/* Notes are always there to write; the history and New come with conversations. */}
      <header className="chat-head" hidden={props.hideHistory}>
        {!props.embedded && <strong>{title}</strong>}
        {conversations.length > 0 && (
          <Popover
            role="dialog"
            panelClass="menu recent-menu conv-menu"
            className="chat-history"
            disabled={running}
            label={
              <>
                <Icon icon={History} />
                <span className="btn-label">{t('chat.history')}</span>
              </>
            }
          >
            {(close) => (
              <ConversationList
                dashboard={props.dashboard}
                mode={props.mode === 'analysis' ? 'analysis' : undefined}
                showMode={props.mode !== 'analysis'}
                current={conv}
                onOpen={(c) => {
                  close();
                  void open(c.id);
                  // On the assistant's own page, a reload comes back to it.
                  if (!props.dashboard) navigate(pageChatHref(props.mode === 'analysis' ? 'analysis' : 'assistant', c.id), { silent: true });
                }}
                onRemoved={(id) => {
                  void refreshList();
                  if (id === conv) startNew();
                }}
              />
            )}
          </Popover>
        )}
        <Popover
          role="dialog"
          panelClass="menu notes-menu"
          className="btn btn-small btn-ghost"
          align="start"
          label={
            <>
              <Icon icon={NotebookPen} />
              <span className="btn-label">{t('notes.button')}</span>
            </>
          }
        >
          {(close) => <AssistantNotes onDone={close} />}
        </Popover>
        {conv && (
          <button type="button" className="btn btn-small btn-ghost" onClick={startNew} disabled={running}>
            {t('chat.new')}
          </button>
        )}
        {props.onClose && (
          <button type="button" className="btn btn-small btn-ghost" onClick={props.onClose} aria-label={t('chat.close')}>
            ✕
          </button>
        )}
      </header>

      <div className="chat-log" ref={log} role="log" aria-live="polite" aria-busy={running} onScroll={onLogScroll}>
        <ChatLog
          items={items}
          loading={loading}
          running={running}
          conv={conv}
          abouts={abouts}
          analysis={analysis}
          dashboard={props.dashboard}
          locale={props.locale}
          tab={tab}
          suggestions={suggestions}
          references={props.references ?? NO_REFERENCES}
          readOnly={shared !== null}
          hasShow={Boolean(props.onShow)}
          onSuggest={suggest}
          onBranch={analysis && shared === null && conv ? (before: number, question: string, again: boolean) => void branch(before, question, again) : undefined}
          onEvidence={openEvidence}
          onUndo={undo}
          onShow={show}
          onPinned={pinned}
          onOpen={navigate}
        />
      </div>

      {shared ? (
        <div className="chat-compose chat-readonly">
          <p className="small">
            <Icon icon={Users} />
            <span>{t('ana.shared.readOnly', { owner: shared.owner })}</span>
          </p>
          <div>
            <button type="button" className="btn btn-small btn-primary" onClick={() => navigate(`/analysis?q=${encodeURIComponent(shared.question)}`)}>
              {t('ana.shared.askIt')}
            </button>
          </div>
        </div>
      ) : (
      <form
        className={`chat-compose${dragging ? ' is-dropping' : ''}`}
        onSubmit={(e) => {
          e.preventDefault();
          void send(text);
          // Back to the box: the button pressed gives way to Stop, which a second press must not reach.
          input.current?.focus();
        }}
        // Files dragged onto the box go with the next message.
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes('Files') || overLimit) return;
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={(e) => {
          if (!e.dataTransfer.files.length) return;
          e.preventDefault();
          setDragging(false);
          attachments.add([...e.dataTransfer.files]);
        }}
      >
        <ErrorText small>{error}</ErrorText>
        {overLimit && (
          <p className="chat-notice">
            <Icon icon={TriangleAlert} />
            <span>{t('chat.notice.limit')}</span>
          </p>
        )}
        {props.selection && (
          <div className="chat-selection">
            <span>{t('chat.about', { what: props.selection })}</span>
            {props.onClearSelection && (
              <button type="button" className="btn btn-small btn-ghost" onClick={props.onClearSelection} aria-label={t('sel.clear')}>
                ✕
              </button>
            )}
          </div>
        )}
        {elsewhere && <p className="chat-progress">{t('chat.elsewhere')}</p>}
        {retry && !running && (
          <div className="chat-retry">
            <span className="muted small">{t('chat.retry.why')}</span>
            {retry.stored ? (
              <button type="button" className="btn btn-small" onClick={() => void send(t('chat.retry.continueText'), [])}>
                {t('chat.retry.continue')}
              </button>
            ) : (
              <button type="button" className="btn btn-small" onClick={() => void send(retry.text, retry.files)}>
                {t('chat.retry.again')}
              </button>
            )}
          </div>
        )}
        {queued && (
          <div className="chat-queued">
            <span className="small">
              {t('chat.queued')} <q>{queued.length > 80 ? `${queued.slice(0, 79)}…` : queued}</q>
            </span>
            <button
              type="button"
              className="btn btn-small btn-ghost"
              onClick={() => {
                setText((now) => (now ? now : queued));
                setQueued(null);
              }}
            >
              {t('common.cancel')}
            </button>
          </div>
        )}
        <AttachmentTray files={attachments.pending} onRemove={attachments.remove} />
        <label className="sr-only" htmlFor={`${uid}-chat-input`}>
          {t('chat.placeholder')}
        </label>
        <textarea
          id={`${uid}-chat-input`}
          ref={input}
          rows={3}
          value={text}
          placeholder={t(props.selection ? 'chat.placeholderSelection' : analysis ? 'ana.placeholder' : props.dashboard ? 'chat.placeholder' : 'chat.placeholderNew')}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKey}
          // A picture pasted (a screenshot) goes with the next message.
          onPaste={(e) => {
            const pasted = [...e.clipboardData.files];
            if (!pasted.length) return;
            e.preventDefault();
            attachments.add(pasted);
          }}
          disabled={overLimit}
          maxLength={MAX_MESSAGE_CHARS}
        />
        <div className="chat-foot">
          <div className="chat-foot-start">
            {!conv && !props.mode ? (
              <div className="seg chat-modes" role="radiogroup" aria-label={t('ana.modes')}>
                <button type="button" role="radio" aria-checked={newMode === 'build'} onClick={() => setNewMode('build')}>
                  {t('chat.mode.build')}
                </button>
                <button type="button" role="radio" aria-checked={newMode === 'analysis'} onClick={() => setNewMode('analysis')}>
                  {t('chat.mode.analysis')}
                </button>
              </div>
            ) : props.mode === 'analysis' ? (
              // The analysis page says it only reads data at its top: not twice.
              <span />
            ) : (
              <span className="muted small">{t(analysis ? 'chat.foot.analysis' : 'chat.foot.build')}</span>
            )}
            <button
              type="button"
              className="btn btn-icon btn-ghost btn-small"
              aria-label={t('attach.add')}
              title={t('attach.add')}
              disabled={running || overLimit || shared !== null}
              onClick={() => picker.current?.click()}
            >
              <Icon icon={Paperclip} />
            </button>
            <input
              ref={picker}
              type="file"
              multiple
              hidden
              accept={ACCEPTED_FILES}
              onChange={(e) => {
                attachments.add([...(e.target.files ?? [])]);
                e.target.value = '';
              }}
            />
            <ModelPicker choices={choices} role={analysis ? 'analysis' : 'build'} value={chosen} onChange={choose} disabled={running} />
          </div>
          {running ? (
            <button
              key="stop"
              type="button"
              className="btn btn-small"
              title={t('chat.stopKey')}
              // The second click of a double click on Send lands here: only a click of its own stops the answer.
              onClick={(e) => {
                if (e.detail <= 1) void stop();
              }}
            >
              <Icon icon={Square} />
              {t('chat.stop')}
            </button>
          ) : (
            <button key="send" type="submit" className="btn btn-small btn-primary" disabled={!text.trim() || overLimit || loading || attachments.busy}>
              <Icon icon={ArrowUp} />
              {t('chat.send')}
            </button>
          )}
        </div>
        {usage && usage.enabled && (
          <p className="chat-usage">
            {conv && meter && meter.usd > 0 && <ConversationMeter usage={meter} />}
            <span>{t('chat.usage', { used: formatUsd(usage.used_usd), limit: formatUsd(usage.limit_usd) })}</span>
            <span className="meter" aria-hidden="true">
              <i style={{ width: `${Math.min(100, (usage.used_usd / Math.max(usage.limit_usd, 0.01)) * 100)}%` }} />
            </span>
          </p>
        )}
      </form>
      )}
      {evidence && conv && <EvidenceDialog conversation={conv} id={evidence} onClose={closeEvidence} />}
    </aside>
  );
}

/**
 * What the open conversation has cost, and how full it is: a bar of its last
 * request against the point where older tool results are left out (the mark)
 * and the point where its start is summarized (the end).
 */
function ConversationMeter({ usage }: { usage: ConversationUsage }) {
  const tokens = (n: number) => new Intl.NumberFormat(currentLanguage(), { notation: 'compact' }).format(n);
  const full = Math.min(100, (usage.context_tokens / CONTEXT_SUMMARY_AT) * 100);
  const label = t('chat.context', { tokens: tokens(usage.context_tokens), trim: tokens(CONTEXT_TRIM_AT), summary: tokens(CONTEXT_SUMMARY_AT) });
  return (
    <>
      <span>{t('chat.usage.conversation', { usd: formatUsd(usage.usd) })}</span>
      {usage.context_tokens > 0 && (
        <span className="meter context" role="img" aria-label={label} title={label}>
          <i style={{ width: `${full}%` }} />
          <b style={{ left: `${(CONTEXT_TRIM_AT / CONTEXT_SUMMARY_AT) * 100}%` }} />
        </span>
      )}
    </>
  );
}

// The assistant's own pages (Analysis, Talk freely) live in chat/AnalysisPage.tsx.
export { AnalysisPage, AssistantPage } from './chat/AnalysisPage';
