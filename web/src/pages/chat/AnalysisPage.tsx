import { useCallback, useEffect, useMemo, useState, useId } from 'react';
import { chat, type AiUsage, type Conversation, type SharedInvestigation } from '../../api';
import { useChatStatus } from '../../queries';
import { EvidenceBody } from '../AnalysisAnswer';
import { InvestigationsPanel } from '../InvestigationsPanel';
import { t } from '../../i18n';
import { CrossPicker } from '../CrossPicker';
import { Link, useNavigate } from '../../router';
import { useTabActive, useTabTitle } from '../../tabs';
import { BadgeCheck, CalendarClock, ChevronRight, Eye, GitBranch, GitMerge, History, Lock, Plus, Star, Users, X } from 'lucide-react';
import { AssistantOff, Breadcrumbs, Icon, Popover } from '../../ui';
import { ChatPanel } from '../ChatPanel';
import { ConversationList } from './ConversationList';
import { pageChatHref } from './links';
import { VerifyAnswer } from './VerifyAnswer';

/** The assistant's own pages: Analysis, with its conversations and evidence, and Talk freely. */

/**
 * The analysis assistant on its own page: questions about the team's data,
 * read-only, with the queries behind each answer in a panel beside it.
 */
export function AnalysisPage({
  conversation,
  initial,
  locale,
  me,
  assistantSetup,
}: {
  conversation: string | null;
  /** A question written elsewhere (the question box on the home page), put in the box to send. */
  initial?: string | null | undefined;
  locale: string;
  /** The person's email: who a scheduled question goes to, to start with. */
  me: string;
  /** Where an organization admin turns the assistant on. */
  assistantSetup?: string | null;
}) {
  const uid = useId();
  const navigate = useNavigate();
  const [usage, setUsage] = useState<AiUsage | null>(null);
  const [list, setList] = useState<{ id: string; title: string; updated_at: string }[]>([]);
  const [current, setCurrent] = useState<string | null>(conversation);
  const [evidence, setEvidence] = useState<{ conversation: string; id: string } | null>(null);
  // The scheduled questions, beside the conversation.
  const [scheduled, setScheduled] = useState(false);
  // A reference answer being verified, beside the conversation (for leads).
  const [verifying, setVerifying] = useState(false);
  /** The conversation on screen as last read: whose, shared or not, its question. */
  const [meta, setMeta] = useState<Conversation | null>(null);
  const here = meta && meta.id === current ? meta : null;
  const firstAsked = here?.items.find((i) => i.kind === 'user');
  const asked = firstAsked && firstAsked.kind === 'user' ? firstAsked.text : '';
  /** The investigations shared in the team, reference questions first. */
  const [team, setTeam] = useState<SharedInvestigation[]>([]);
  const loadTeam = useCallback(
    () =>
      chat.shared().then(
        (r) => setTeam(r.investigations),
        () => undefined,
      ),
    [],
  );
  useEffect(() => {
    void loadTeam();
  }, [loadTeam]);
  const [sharing, setSharing] = useState(false);
  /** Shares the investigation on screen with the team, or stops; a lead offers a shared one as a reference question. */
  const toggle = async (what: 'share' | 'reference') => {
    if (!here) return;
    setSharing(true);
    try {
      if (what === 'share') await chat.share(here.id, !here.shared);
      else await chat.reference(here.id, !here.reference);
      setMeta(await chat.get(here.id));
      await loadTeam();
    } finally {
      setSharing(false);
    }
  };
  const references = useMemo(() => team.filter((i) => i.reference).map((i) => ({ question: i.question, owner: i.owner })), [team]);
  const refresh = useCallback(
    () =>
      chat.list({ mode: 'analysis' }).then(
        (r) => setList(r.conversations),
        () => undefined,
      ),
    [],
  );
  const status = useChatStatus();
  useEffect(() => {
    if (status.data) setUsage(status.data);
  }, [status.data]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const active = useTabActive();
  useEffect(() => {
    if (!evidence || !active) return;
    const onKey = (e: globalThis.KeyboardEvent) => e.key === 'Escape' && setEvidence(null);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [evidence, active]);
  // A conversation of the person's, or one another member shared.
  useTabTitle(list.find((c) => c.id === current)?.title ?? here?.title);
  if (usage && !usage.enabled) {
    return <AssistantOff setup={assistantSetup ?? null} />;
  }
  const title = list.find((c) => c.id === current)?.title ?? here?.title;
  return (
    <div className={`ana-page${evidence || scheduled || (verifying && here?.reference) ? ' has-inspector' : ''}`}>
      <div className="ana-main">
        {/* The page's heading, for those who move by headings: the investigation open, or the page's name. */}
        <h1 className="sr-only">{title ?? t('ana.title')}</h1>
        <header className="dash-top">
          <nav className="crumbs" aria-label={t('dash.crumbs')}>
            <Link href="/analysis">{t('ana.title')}</Link>
            {title && (
              <>
                <Icon icon={ChevronRight} />
                <span aria-current="page" className="ellipsis">
                  {title}
                </span>
              </>
            )}
          </nav>
          <div className="dash-actions">
            <span className="tag">
              <Icon icon={Eye} />
              {t('chat.foot.analysis')}
            </span>
            {here && here.mine === false && (
              <span className="tag">
                <Icon icon={Users} />
                {t('ana.shared.by', { owner: here.owner ?? '' })}
              </span>
            )}
            {here && here.mine !== false && here.mode === 'analysis' && here.sensitive && !here.shared && (
              // It read a sensitive tool of an application: it stays the person's.
              <span className="tag" title={t('ana.sensitive.hint')}>
                <Icon icon={Lock} />
                {t('ana.sensitive')}
              </span>
            )}
            {here && here.mine !== false && here.mode === 'analysis' && here.items.length > 0 && !(here.sensitive && !here.shared) && (
              <button
                type="button"
                className="btn"
                aria-pressed={Boolean(here.shared)}
                disabled={sharing}
                title={t(here.shared ? 'ana.share.on' : 'ana.share.off')}
                onClick={() => void toggle('share')}
              >
                <Icon icon={Users} />
                <span className="btn-label">{t(here.shared ? 'ana.share.on' : 'ana.share.off')}</span>
              </button>
            )}
            {here?.can_reference && (
              <button type="button" className="btn" aria-pressed={Boolean(here.reference)} disabled={sharing} title={t('ana.reference')} onClick={() => void toggle('reference')}>
                <Icon icon={Star} />
                <span className="btn-label">{t('ana.reference')}</span>
              </button>
            )}
            {here?.can_reference && here.reference && (
              <button
                type="button"
                className="btn"
                aria-pressed={verifying}
                title={here.verified ? t('ana.verified', { n: here.verified }) : t('ana.verify')}
                onClick={() => {
                  setVerifying(!verifying);
                  setScheduled(false);
                  setEvidence(null);
                }}
              >
                <Icon icon={BadgeCheck} />
                <span className="btn-label">{here.verified ? t('ana.verified', { n: here.verified }) : t('ana.verify')}</span>
              </button>
            )}
            {team.length > 0 && (
              <Popover
                panelClass="menu recent-menu"
                label={
                  <>
                    <Icon icon={Users} />
                    <span className="btn-label">{t('ana.team')}</span>
                  </>
                }
              >
                {(close) => (
                  <>
                    <p className="menu-label">{t('ana.team')}</p>
                    {team.slice(0, 20).map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        role="menuitem"
                        className="menu-item"
                        aria-current={c.id === current ? 'true' : undefined}
                        onClick={() => {
                          close();
                          navigate(pageChatHref('analysis', c.id));
                        }}
                      >
                        {c.reference && <Icon icon={Star} />}
                        <span className="ellipsis">{c.title}</span>
                        <span className="menu-hint muted small">
                          {c.owner}
                          {c.up + c.down > 0 && ` · ${t('ana.team.rated', { up: c.up, down: c.down })}`}
                        </span>
                      </button>
                    ))}
                  </>
                )}
              </Popover>
            )}
            {(!here || here.mine !== false) && (
              <CrossPicker
                mine={list}
                team={team.filter((x) => !x.mine).map((x) => ({ id: x.id, title: x.title, owner: x.owner }))}
                crossed={here?.crossed ?? []}
                current={current}
                onCross={async (ids) => {
                  // A new analysis is made for it first, then opened with what it builds on.
                  const id = current ?? (await chat.create(undefined, 'analysis')).id;
                  await chat.cross(id, ids);
                  if (id !== current) navigate(pageChatHref('analysis', id));
                  else setMeta(await chat.get(id));
                }}
              />
            )}
            {list.length > 0 && (
              <Popover
                role="dialog"
                panelClass="menu recent-menu conv-menu"
                label={
                  <>
                    <Icon icon={History} />
                    <span className="btn-label">{t('ana.recent')}</span>
                  </>
                }
              >
                {(close) => (
                  <ConversationList
                    mode="analysis"
                    current={current}
                    onOpen={(c) => {
                      close();
                      navigate(pageChatHref('analysis', c.id));
                    }}
                    onRemoved={(id) => {
                      void refresh();
                      if (id === current) {
                        close();
                        navigate('/analysis');
                      }
                    }}
                  />
                )}
              </Popover>
            )}
            <button
              type="button"
              className="btn"
              aria-pressed={scheduled}
              onClick={() => {
                setEvidence(null);
                setVerifying(false);
                setScheduled((v) => !v);
              }}
            >
              <Icon icon={CalendarClock} />
              <span className="btn-label">{t('inv.button')}</span>
            </button>
            <Link href="/analysis" className="btn btn-primary">
              <Icon icon={Plus} />
              <span className="btn-label">{t('ana.new')}</span>
            </Link>
          </div>
        </header>
        {here?.forked_from && (
          <p className="ana-crossed small">
            <Icon icon={GitBranch} />
            <span>{t('chat.branchedFrom')}</span> <Link href={pageChatHref('analysis', here.forked_from.id)}>{here.forked_from.title}</Link>
          </p>
        )}
        {here && (here.crossed?.length ?? 0) > 0 && (
          <p className="ana-crossed small">
            <Icon icon={GitMerge} />
            <span>{t('ana.cross.on')}</span>
            {here.crossed!.map((c, i) => (
              <span key={c.id}>
                {i > 0 && ' · '}
                <Link href={pageChatHref('analysis', c.id)}>{c.title}</Link> <span className="muted">({c.owner})</span>
              </span>
            ))}
          </p>
        )}
        <div className="ana-thread">
          <ChatPanel
            embedded
            hideHistory
            usage={usage}
            conversation={conversation}
            context={() => ({})}
            mode="analysis"
            locale={locale}
            draft={initial && !conversation ? { seq: 1, text: initial } : undefined}
            onEvidence={(c, id) => {
              setScheduled(false);
              setEvidence({ conversation: c, id });
            }}
            onConversation={(id) => {
              setCurrent(id);
              void refresh();
              // A turn started or ended: whether it may be shared, and its question, read again.
              chat.get(id).then(setMeta, () => undefined);
            }}
            references={references}
            onLoaded={setMeta}
          />
        </div>
      </div>
      {verifying && here?.reference && !scheduled && !evidence && (
        <aside className="inspector" aria-labelledby={`${uid}-verify-title`}>
          <div className="inspector-head">
            <strong id={`${uid}-verify-title`} className="inspector-title">
              {t('verify.title')}
            </strong>
            <button type="button" className="btn btn-icon btn-ghost" onClick={() => setVerifying(false)} aria-label={t('verify.close')} title={t('verify.close')}>
              <Icon icon={X} />
            </button>
          </div>
          <div className="inspector-body">
            <VerifyAnswer conversation={here.id} onSaved={async () => setMeta(await chat.get(here.id))} />
          </div>
        </aside>
      )}
      {scheduled && !evidence && (
        <aside className="inspector" aria-labelledby={`${uid}-inv-title`}>
          <div className="inspector-head">
            <strong id={`${uid}-inv-title`} className="inspector-title">
              {t('inv.title')}
            </strong>
            <button type="button" className="btn btn-icon btn-ghost" onClick={() => setScheduled(false)} aria-label={t('inv.close')} title={t('inv.close')}>
              <Icon icon={X} />
            </button>
          </div>
          <div className="inspector-body">
            <InvestigationsPanel me={me} question={current ? asked : ''} />
          </div>
        </aside>
      )}
      {evidence && (
        <aside className="inspector" aria-labelledby={`${uid}-evidence-title`}>
          <div className="inspector-head">
            <strong id={`${uid}-evidence-title`} className="inspector-title">
              {t('ana.evidence.title', { id: evidence.id })}
            </strong>
            <button type="button" className="btn btn-icon btn-ghost" onClick={() => setEvidence(null)} aria-label={t('ana.evidence.close')} title={t('ana.evidence.close')}>
              <Icon icon={X} />
            </button>
          </div>
          <div className="inspector-body">
            <EvidenceBody conversation={evidence.conversation} id={evidence.id} />
          </div>
        </aside>
      )}
    </div>
  );
}

/** A page to start a new dashboard by talking with the assistant. */
export function AssistantPage({
  conversation,
  initial,
  assistantSetup,
}: {
  conversation: string | null;
  /** A request written elsewhere (fix this dataset's query), put in the box for the person to read and send. */
  initial?: string | null;
  /** Where an organization admin turns the assistant on. */
  assistantSetup?: string | null;
}) {
  const usage = useChatStatus().data ?? null;
  if (usage && !usage.enabled) {
    return <AssistantOff setup={assistantSetup ?? null} />;
  }
  return (
    <section className="page chat-page">
      {/* Talking freely is one way to make a dashboard: it says so, and leads back to the other ways. */}
      <Breadcrumbs items={[{ label: t('wizard.title'), href: '/new' }, { label: t('wizard.freeChat') }]} />
      {/* The page's heading, for those who move by headings. */}
      <h1 className="sr-only">{t('chat.title')}</h1>
      <ChatPanel usage={usage} conversation={conversation} context={() => ({})} draft={initial ? { seq: 1, text: initial } : null} />
    </section>
  );
}
