import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, useId } from 'react';
import { useChatStatus, useDashboards } from '../queries';
import {
  api,
  audienceLabel,
  chat,
  errorText,
  isApiError,
  type AiUsage,
  type ChatChange,
  type ChatEvent,
  type ChatItem,
  type CreateOptions,
  type DashboardSummary,
  type Look,
  type Plan,
  type Proposal,
  type SharedTemplate,
  type TeamTemplate,
  type WizardChoices,
} from '../api';
import { STARTER_FORMATS, STARTER_LAYOUTS, Wireframe } from './Wireframe';
import { currentLanguage, t, type MessageKey } from '../i18n';
import { Link, useNavigate } from '../router';
import { useTab, useTabBusy } from '../tabs';
import { AppWindow, Check, TriangleAlert } from 'lucide-react';
import { FilesPanel } from './FilesPanel';
import { AssistantOff, ErrorText, FilePicker, formatUsd, Icon, Notice } from '../ui';
import { applyItems, nextCursor, type LiveItem } from './chat/events';
import { StepMark, toolLabel } from './chat/steps';
import { LookPicker, useDesignChoices } from './LookPicker';
import { PlanCard, ProposalList } from './PlanCard';
import { draftChatHref, pageChatHref } from './chat/links';
import { ACCEPTED_FILES, MAX_IMAGE_BYTES, MAX_UPLOAD_BYTES } from '../../../src/shared/limits';

/**
 * Creating a dashboard, step by step: how to start, where the data comes
 * from, the look, and a draft the assistant builds. The assistant explains
 * its plan in plain words before building, and the person corrects it.
 */

type Step = 'start' | 'data' | 'look' | 'draft';
const STEPS: Step[] = ['start', 'data', 'look', 'draft'];
type Start = NonNullable<WizardChoices['start']>;
const START_KINDS: Start[] = ['describe', 'report', 'template', 'explore'];
/** A dashboard of the team, a template another team shares with it, or a common layout. */
type Template = { dashboard: string; title: string } | { shared: string; title: string; team: string } | { starter: string };

/** What the server reads, written once (src/shared/limits.ts). */
const ACCEPT = ACCEPTED_FILES;
const MAX_FILE = MAX_UPLOAD_BYTES;
const MAX_IMAGE = MAX_IMAGE_BYTES;
/** Kept per conversation, in this browser tab; signing out forgets them all. */
const store = (conv: string) => `create-wizard:${conv}`;

/** What the wizard keeps across a reload of the page. The attached file itself is not kept. */
interface Saved {
  conv: string | null;
  step: Step;
  start: Start;
  text: string;
  template: Template | null;
  proposals: Proposal[] | null;
  chosen: number | null;
  connection: string;
  plan: Plan | null;
  /** What the plan was made for: going back and changing it asks for a new plan. */
  planFor: string;
  look: Look;
  fileName: string;
  /** Which file: its name, size and date, so another file with the same name asks for a new plan. */
  fileKey: string;
  fileSent: boolean;
  /** The file uploaded to the conversation, kept so a plan tried again does not upload it again. */
  uploaded: { key: string; id: string } | null;
}

const fresh = (): Saved => ({
  conv: null,
  step: 'start',
  start: 'describe',
  text: '',
  template: null,
  proposals: null,
  chosen: null,
  connection: '',
  plan: null,
  planFor: '',
  look: {},
  fileName: '',
  fileKey: '',
  fileSent: false,
  uploaded: null,
});

function load(conv: string | null): Saved | null {
  if (!conv) return null;
  try {
    const saved = JSON.parse(sessionStorage.getItem(store(conv)) ?? 'null') as Partial<Saved> | null;
    return saved && saved.conv === conv ? { ...fresh(), ...saved } : null;
  } catch {
    return null;
  }
}

const fileKeyOf = (f: File) => `${f.name}:${f.size}:${f.lastModified}`;

/**
 * What a plan is made for; a change here (another connection, another file) asks for a new plan. The proposal
 * chosen counts by what it is, not by its place: new proposals put another dashboard at the same place.
 */
const planKeyOf = (s: Saved) =>
  JSON.stringify([s.start, s.text.trim(), s.template, s.chosen !== null ? (s.proposals?.[s.chosen] ?? null) : null, s.fileKey || s.fileName, s.connection]);

/** How often a turn another server process runs is read again, to see it end. */
const ELSEWHERE_POLL_MS = 3_000;

/** Waits, or stops waiting when the signal aborts. */
const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(new DOMException('Aborted', 'AbortError'));
    const stop = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    }, ms);
    signal.addEventListener('abort', stop, { once: true });
  });

/** The step shows what its turn delivered, or has no turn to wait for. */
const settled = (at: Saved) =>
  at.step === 'data' ? at.plan !== null : at.step === 'start' ? at.start !== 'explore' || at.proposals !== null : at.step !== 'draft';

/** The latest item of a kind in a conversation. */
const latest = <K extends ChatItem['kind']>(items: ChatItem[], kind: K) =>
  [...items].reverse().find((i): i is Extract<ChatItem, { kind: K }> => i.kind === kind);

/** The wizard a conversation shows, opened from a link this tab does not remember: its last plan, or its proposals. */
const shownBy = (c: { id: string; items: ChatItem[] }): Saved => {
  const plan = latest(c.items, 'plan');
  const proposals = latest(c.items, 'proposals');
  return {
    ...fresh(),
    conv: c.id,
    step: plan ? 'data' : 'start',
    start: plan ? 'describe' : proposals ? 'explore' : 'describe',
    plan: plan?.plan ?? null,
    planFor: plan ? 'restored' : '',
    proposals: proposals?.proposals ?? null,
  };
};

/** What the assistant is doing in the turn that runs now. */
interface Live {
  steps: { id: string; name: string; ok: boolean | null }[];
  progress: string;
  text: string;
  notices: string[];
  error: string;
}
const idle = (): Live => ({ steps: [], progress: '', text: '', notices: [], error: '' });

/** What the wizard shows of a turn, from the items the chat would draw (events.ts): one reducer for both. */
export function liveOf(items: LiveItem[]): Live {
  const live = idle();
  for (const i of items) {
    if (i.kind === 'tool') live.steps.push({ id: i.id, name: i.name, ok: i.ok });
    else if (i.kind === 'progress') live.progress = i.text;
    // Blocks of text stay apart, as in the chat.
    else if (i.kind === 'text') live.text = live.text ? `${live.text}\n\n${i.text}` : i.text;
    else if (i.kind === 'notice') live.notices.push(i.message);
    else if (i.kind === 'error') live.error = i.message;
  }
  return live;
}

export function CreateWizard({
  conversation,
  initial,
  template,
  from,
  theme,
  assistantSetup,
}: {
  /** Where an organization admin turns the assistant on. */
  assistantSetup?: string | null;
  conversation: string | null;
  /** A description written elsewhere (the question box on the home page), to start from. */
  initial?: string | null | undefined;
  /** A template another team shares, chosen in the library, to start from. */
  template?: string | null | undefined;
  /** A dashboard of the team, chosen as a template in the library, to start from. */
  from?: string | null | undefined;
  theme: 'light' | 'dark';
}) {
  const uid = useId();
  const navigate = useNavigate();
  const [restored] = useState(() => load(conversation));
  /** Another team's template to start from, for a new wizard only (the page is drawn anew for another one). */
  const startTemplate = useRef(restored ? null : (template ?? null));
  /** The team's dashboard to start from, likewise. */
  const startFrom = useRef(restored ? null : (from ?? null));
  /** The template gallery: the team's templates and those other teams share. */
  const [gallery, setGallery] = useState<{ team: TeamTemplate[]; shared: SharedTemplate[] } | null>(null);
  /**
   * A description written on the home page is already the first step's answer: the wizard opens on the data,
   * with the first step done. Making the plan stays a click of the person's own, since it uses the assistant.
   */
  const [described] = useState(() => !restored && !conversation && !template && !from && (initial ?? '').trim().length >= 8);
  const [s, setS] = useState<Saved>(() => restored ?? { ...fresh(), text: (initial ?? '').slice(0, 4000), ...(described ? { start: 'describe' as const, step: 'data' as const } : {}) });
  const set = (patch: Partial<Saved>) => setS((cur) => ({ ...cur, ...patch }));
  // The organization's design systems, offered with the look.
  const designChoices = useDesignChoices(s.step === 'look');
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState('');
  const [options, setOptions] = useState<CreateOptions | null>(null);
  const [usage, setUsage] = useState<AiUsage | null>(null);
  const [correction, setCorrection] = useState('');
  /** The assistant (or the upload before it) at work: set at once, so a second click cannot start another. */
  const [running, setRunning] = useState(false);
  const busy = useRef(false);
  useTabBusy(running);
  const [live, setLive] = useState<Live>(idle);
  const [error, setError] = useState('');
  const abort = useRef<AbortController | null>(null);
  // Coming back to a wizard as it was left (a reload) does not start a plan by itself again.
  const autoPlanned = useRef(restored !== null || described);
  /** The conversation, as soon as it exists: a step may create it and go on in the same call. */
  const convRef = useRef<string | null>(s.conv);
  /** Stops the step on the server (it runs apart from this page) and stops reading it here. */
  const stopTurn = useCallback(() => {
    const id = convRef.current;
    if (id && abort.current) void chat.stop(id).catch(() => undefined);
    abort.current?.abort();
  }, []);
  /** The conversation being created, so two steps at once create one. */
  const creating = useRef<Promise<string> | null>(null);
  const status = useChatStatus();
  useEffect(() => {
    if (status.data) setUsage(status.data);
  }, [status.data]);
  // The person's and the team's dashboards, by title: the same lists as the menu.
  const mine = useDashboards('mine');
  const ofTeam = useDashboards('team');
  const dashboards = useMemo(() => {
    const all = new Map<string, DashboardSummary>();
    for (const d of [...(mine.data ?? []), ...(ofTeam.data ?? [])]) all.set(d.name, d);
    return [...all.values()].sort((a, b) => a.title.localeCompare(b.title));
  }, [mine.data, ofTeam.data]);
  // Opened from a template of the team in the library: it is the start, while nothing else was chosen.
  const startChosen = useRef(false);
  useEffect(() => {
    if (startChosen.current || !startFrom.current || !mine.data || !ofTeam.data) return;
    startChosen.current = true;
    const chosen = dashboards.find((d) => d.name === startFrom.current);
    if (chosen) setS((cur) => (cur.step === 'start' && !cur.template ? { ...cur, start: 'template', template: { dashboard: chosen.name, title: chosen.title } } : cur));
  }, [dashboards, mine.data, ofTeam.data]);
  const heading = useRef<HTMLHeadingElement>(null);
  const shownStep = useRef(s.step);

  useEffect(() => {
    chat.createOptions().then(
      (o) => {
        setOptions(o);
        setS((cur) => {
          const next = cur.connection || !o.connections[0] ? cur : { ...cur, connection: o.connections[0].name };
          // Opened from another team's template in the library: it is the start, while nothing else was chosen.
          const shared = startTemplate.current ? o.shared_templates.find((x) => x.id === startTemplate.current) : undefined;
          return shared && next.step === 'start' && !next.template ? { ...next, start: 'template', template: { shared: shared.id, title: shared.title, team: shared.team } } : next;
        });
      },
      (err: Error) => setError(err.message),
    );
    // Without the gallery, the templates other teams share are still offered, without their pictures.
    api.templates().then(setGallery, () => setGallery(null));
    // Leaving the wizard stops what it was doing.
    return () => stopTurn();
  }, [stopTurn]);

  // Coming back from a link with a conversation this tab does not remember: show its last plan.
  useEffect(() => {
    if (!conversation || s.conv === conversation) return;
    chat.get(conversation).then(
      (c) => {
        const change = latest(c.items, 'change');
        if (change) {
          navigate(draftChatHref(change.dashboard, c.id), { replace: true });
          return;
        }
        convRef.current = c.id;
        const at = shownBy(c);
        setS(at);
        // Still at work (the link opened in another tab, a reload before this tab stored it): followed here.
        if (c.running) void catchUp(c.id, at, true);
      },
      () => navigate('/new', { replace: true }),
    );
    // Only another conversation in the address restores: the wizard's own state changes with every step.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversation]);

  useEffect(() => {
    if (!s.conv) return;
    try {
      sessionStorage.setItem(store(s.conv), JSON.stringify(s));
    } catch {
      // A private window may refuse to store; the wizard works without it.
    }
  }, [s]);

  // A new step: its question takes the focus, so a screen reader starts there (not on the first draw).
  useEffect(() => {
    if (shownStep.current === s.step) return;
    shownStep.current = s.step;
    heading.current?.focus();
  }, [s.step]);

  const planKey = planKeyOf(s);
  /** The team's dashboards that are not templates: still a start, folded under the gallery. */
  const others = dashboards.filter((d) => !gallery?.team.some((x) => x.name === d.name));
  const sharedChoices: SharedTemplate[] =
    gallery?.shared ?? (options?.shared_templates ?? []).map((x) => ({ ...x, shared_by: null, shared_at: '', description: null, layout: [] }));
  /** The plan on screen is for the choices made now. */
  const planCurrent = s.plan !== null && (s.planFor === planKey || s.planFor === 'restored');

  const choices = (phase: WizardChoices['phase']): WizardChoices => ({
    phase,
    start: s.start,
    ...(s.connection ? { connection: s.connection } : {}),
    ...(s.start === 'template' && s.template
      ? { template: 'dashboard' in s.template ? { dashboard: s.template.dashboard } : 'shared' in s.template ? { shared: s.template.shared } : { starter: s.template.starter } }
      : {}),
    ...(phase === 'build' ? { look: s.look } : {}),
  });

  const ensureConversation = (): Promise<string> => {
    if (convRef.current) return Promise.resolve(convRef.current);
    creating.current ??= chat.create(undefined, 'create').then(
      ({ id }) => {
        convRef.current = id;
        set({ conv: id });
        navigate(pageChatHref('new', id), { silent: true });
        return id;
      },
      (err: unknown) => {
        creating.current = null;
        throw err;
      },
    );
    return creating.current;
  };

  /** Runs one action of the assistant at a time; busy from the first moment, so nothing starts twice. */
  const act = async (run: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    setRunning(true);
    setError('');
    try {
      await run();
    } finally {
      busy.current = false;
      setRunning(false);
    }
  };

  /** Follows one turn of the assistant (`run` sends it, or attaches to it) and reports what it delivered. */
  const follow = async (
    run: (onEvent: (e: ChatEvent) => void, signal: AbortSignal) => Promise<void>,
  ): Promise<{ plan?: Plan; proposals?: Proposal[]; change?: ChatChange } | null> => {
    setLive(idle());
    const controller = new AbortController();
    abort.current = controller;
    const got: { plan?: Plan; proposals?: Proposal[]; change?: ChatChange } = {};
    let items: LiveItem[] = [];
    let cursor = { turn: 0, newBlock: true };
    const onEvent = (e: ChatEvent) => {
      const before = cursor;
      cursor = nextCursor(before, e);
      const next = applyItems(items, before, e);
      if (next !== items) {
        items = next;
        setLive(liveOf(items));
      }
      switch (e.type) {
        case 'plan':
          got.plan = e.plan;
          return;
        case 'proposals':
          got.proposals = e.proposals;
          return;
        case 'change': {
          const { type: _type, ...change } = e;
          got.change = change;
          return;
        }
        case 'usage':
          setUsage((u) => (u ? { ...u, used_usd: e.used_usd, limit_usd: e.limit_usd } : u));
          return;
        default:
          return;
      }
    };
    try {
      await run(onEvent, controller.signal);
      // What it said before delivering ("I'll look at the datasets") is not worth keeping next to the result.
      if (got.plan || got.proposals) setLive((l) => ({ ...l, text: '' }));
      return got;
    } catch (err) {
      if (controller.signal.aborted) setLive((l) => ({ ...l, notices: [...l.notices, t('chat.notice.stopped')] }));
      else setError(errorText(err));
      // What arrived before it broke off (a plan, a draft) still counts.
      return got.plan || got.proposals || got.change ? got : null;
    } finally {
      abort.current = null;
    }
  };

  /** Runs one turn of the assistant and reports what it delivered. */
  const turn = (text: string, phase: WizardChoices['phase'], files: string[] = []) =>
    follow(async (onEvent, signal) => {
      const id = await ensureConversation();
      await chat.send(id, text, { language: currentLanguage(), wizard: choices(phase) }, onEvent, signal, files);
    });

  /** Opens the draft the wizard made: its work is done. */
  const toDraft = (change: { dashboard: string }, conv: string) => {
    try {
      sessionStorage.removeItem(store(conv));
    } catch {
      // ignore
    }
    navigate(draftChatHref(change.dashboard, conv), { replace: true });
  };

  /**
   * Catches up with a turn this page sent before it was left (a reload, a stream that broke off): the server runs it
   * on. Still running, it is followed to its end (read again every few seconds when another server process runs it);
   * then what the conversation holds for the step is shown, as if it had arrived here (opened from a link, the whole
   * wizard is drawn from the conversation again). A step that has its result and no turn running is left as it is.
   */
  const catchUp = (id: string, at: Saved, fromLink = false) =>
    act(async () => {
      let c = await chat.get(id).catch(() => null);
      if (!c) return;
      if (c.running) {
        const got = await follow(async (onEvent, signal) => {
          try {
            await chat.attach(id, 0, onEvent, signal);
          } catch (err) {
            if (!isApiError(err, 404)) throw err;
            while ((await chat.get(id)).running) await pause(ELSEWHERE_POLL_MS, signal);
          }
        });
        if (!got) return;
        c = await chat.get(id).catch(() => null);
        if (!c) return;
      } else if (settled(at)) return;
      const change = latest(c.items, 'change');
      if (change) return toDraft(change, id);
      if (fromLink) return setS(shownBy(c));
      const plan = latest(c.items, 'plan');
      const proposals = latest(c.items, 'proposals');
      if (at.step === 'data' && plan) {
        setS((cur) => ({ ...cur, plan: plan.plan, planFor: planKeyOf(cur) }));
        setLive((l) => ({ ...l, text: '' }));
      } else if (at.step === 'start' && proposals) {
        set({ proposals: proposals.proposals, chosen: null, plan: null, planFor: '' });
        setLive((l) => ({ ...l, text: '' }));
      }
    });

  // Left while the assistant was at work: the turn ran on without this page, which catches up with it now.
  const caughtUp = useRef(false);
  useEffect(() => {
    if (caughtUp.current || !restored?.conv) return;
    caughtUp.current = true;
    void catchUp(restored.conv, restored);
    // Once, for the wizard as it was restored.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const explore = () =>
    act(async () => {
      const got = await turn(t('wizard.msg.explore'), 'propose');
      // New proposals: a plan made for one of the old ones (one restored too) is for none of them.
      if (got?.proposals) set({ proposals: got.proposals, chosen: null, plan: null, planFor: '' });
    });

  /** The person's first words for the plan, by how they started. */
  const firstMessage = (): string => {
    const note = s.text.trim();
    if (s.start === 'describe') return note;
    if (s.start === 'report') return note || t('wizard.msg.report');
    if (s.start === 'template' && s.template) {
      const name = 'starter' in s.template ? t(`wizard.starter.${s.template.starter}` as MessageKey) : s.template.title;
      return note ? `${t('wizard.msg.template', { name })} ${note}` : t('wizard.msg.template', { name });
    }
    const p = s.chosen !== null ? s.proposals?.[s.chosen] : undefined;
    return p ? `${p.title}. ${p.pitch}${note ? `\n${note}` : ''}` : note;
  };

  const plan = (correctionText?: string) =>
    act(async () => {
      let files: string[] = [];
      const key = s.fileKey;
      if (!correctionText && s.start === 'report' && file && !s.fileSent) {
        if (s.uploaded && s.uploaded.key === key) files = [s.uploaded.id];
        else {
          try {
            const id = await ensureConversation();
            const uploaded = await chat.upload(id, file);
            files = [uploaded.id];
            // Kept, so trying the plan again does not upload the same file again.
            set({ uploaded: { key, id: uploaded.id } });
          } catch (err) {
            setError(errorText(err));
            return;
          }
        }
      }
      const forKey = planKey;
      const got = await turn(correctionText ?? firstMessage(), 'plan', files);
      if (files.length && got) set({ fileSent: true, fileName: file?.name ?? s.fileName });
      if (got?.plan) {
        set({ plan: got.plan, planFor: forKey });
        setCorrection('');
      }
    });

  const build = () => {
    // A plan made for other choices (another connection) is never built: the data step asks for a new one.
    if (!planCurrent) {
      set({ step: 'data' });
      return;
    }
    return act(async () => {
      set({ step: 'draft' });
      const got = await turn(t('wizard.msg.build'), 'build');
      const conv = convRef.current;
      if (got?.change && conv) toDraft(got.change, conv);
    });
  };

  // Entering the data step with no plan for the choices made: with one connection, the plan starts at once.
  useEffect(() => {
    if (s.step !== 'data' || running || !options) return;
    if (!planCurrent && options.connections.length === 1 && !autoPlanned.current) {
      autoPlanned.current = true;
      void plan();
    }
    // On entering the step (or when the options arrive) only: a turn ending or a plan going stale later starts nothing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.step, options]);

  const pickFile = (f: File | null) => {
    setFileError('');
    if (!f) return setFile(null);
    const image = f.type.startsWith('image/');
    if (f.size > (image ? MAX_IMAGE : MAX_FILE)) {
      setFileError(t('wizard.report.tooLarge', { max: image ? '5 MB' : '10 MB' }));
      return setFile(null);
    }
    setFile(f);
    set({ fileName: f.name, fileKey: fileKeyOf(f), fileSent: false });
  };

  const startReady =
    (s.start === 'describe' && s.text.trim().length >= 8) ||
    (s.start === 'report' && (file !== null || s.fileSent)) ||
    (s.start === 'template' && s.template !== null) ||
    (s.start === 'explore' && s.chosen !== null);

  /** Why Next is still off on the first step: the one thing left to do. */
  const startWhy: MessageKey | null = startReady
    ? null
    : s.start === 'describe'
      ? 'wizard.why.describe'
      : s.start === 'report'
        ? 'wizard.why.report'
        : s.start === 'template'
          ? 'wizard.why.template'
          : 'wizard.why.explore';

  const goData = () => {
    autoPlanned.current = false;
    set({ step: 'data' });
  };

  const overLimit = usage ? usage.enabled && usage.used_usd >= usage.limit_usd : false;
  if (usage && !usage.enabled) {
    return <AssistantOff setup={assistantSetup ?? null} />;
  }

  const current = STEPS.indexOf(s.step);
  /** Under each step, what it is about; once passed, what was chosen in it. */
  const hintOf = (step: Step, i: number): string => {
    if (i < current && step === 'start') return t(`wizard.start.${s.start}` as MessageKey);
    if (i < current && step === 'data' && s.connection) return s.connection;
    return t(`wizard.step.${step}.hint` as MessageKey);
  };

  return (
    <section className="page wizard">
      <nav className="crumbs">
        <Link href="/">{t('dash.back')}</Link>
      </nav>
      <div className="page-head">
        <div className="stack-tight">
          <h1>{t('wizard.title')}</h1>
          <p className="muted">{t('wizard.subtitle')}</p>
        </div>
        <Link href="/assistant" className="btn btn-ghost">
          {t('wizard.freeChat')}
        </Link>
      </div>

      <div className="wizard-layout">
        <ol className="wizard-steps" aria-label={t('wizard.steps')}>
          {STEPS.map((step, i) => {
            const reachable = i < current && step !== 'draft' && !running && (step !== 'look' || planCurrent);
            const inner = (
              <>
                <span className="wizard-step-n" aria-hidden="true">
                  {i < current ? <Icon icon={Check} /> : i + 1}
                </span>
                <span className="wizard-step-text">
                  <span className="wizard-step-name">{t(`wizard.step.${step}` as MessageKey)}</span>
                  <span className="wizard-step-hint">{hintOf(step, i)}</span>
                </span>
              </>
            );
            return (
              <li key={step} className={i < current ? 'done' : i === current ? 'current' : ''} aria-current={i === current ? 'step' : undefined}>
                {reachable ? (
                  <button type="button" onClick={() => set({ step })}>
                    {inner}
                  </button>
                ) : (
                  <span>{inner}</span>
                )}
              </li>
            );
          })}
        </ol>

        <div className="wizard-main">

      <ErrorText>{error}</ErrorText>
      {overLimit && (
        <Notice tone="warn">
          <p>{t('chat.notice.limit')}</p>
        </Notice>
      )}

      {s.step === 'start' && (
        <div className="wizard-body">
          <h2 className="wizard-question" ref={heading} tabIndex={-1}>
            {t('wizard.start.question')}
          </h2>
          <div className="choice-grid starts" role="radiogroup" aria-label={t('wizard.start.question')}>
            {START_KINDS.map((k) => (
              <button key={k} type="button" role="radio" aria-checked={s.start === k} className="choice" onClick={() => set({ start: k })} disabled={running}>
                <strong>{t(`wizard.start.${k}` as MessageKey)}</strong>
                <span className="muted">{t(`wizard.start.${k}.hint` as MessageKey)}</span>
              </button>
            ))}
          </div>

          <div className="panel">
            {s.start === 'describe' && (
              <label className="field">
                <span>{t('wizard.describe.label')}</span>
                <textarea rows={4} maxLength={4000} value={s.text} placeholder={t('wizard.describe.placeholder')} onChange={(e) => set({ text: e.target.value })} />
              </label>
            )}

            {s.start === 'report' && (
              <>
                <FilePicker label={t('wizard.report.label')} accept={ACCEPT} file={file} onPick={pickFile} />
                <p className="muted small">{t('wizard.report.hint')}</p>
                {!file && s.fileSent && <p className="small">{t('wizard.report.sent', { name: s.fileName })}</p>}
                <ErrorText small>{fileError}</ErrorText>
                <label className="field">
                  <span>{t('wizard.note.label')}</span>
                  <textarea rows={2} maxLength={4000} value={s.text} placeholder={t('wizard.report.notePlaceholder')} onChange={(e) => set({ text: e.target.value })} />
                </label>
              </>
            )}

            {s.start === 'template' && (
              <>
                {(gallery?.team.length ?? 0) > 0 && (
                  <div className="stack">
                    <h3 className="subhead">{t('wizard.template.gallery')}</h3>
                    <div className="choice-grid" role="radiogroup" aria-label={t('wizard.template.gallery')}>
                      {gallery!.team.map((x) => (
                        <button
                          key={x.name}
                          type="button"
                          role="radio"
                          className="choice tpl-choice"
                          aria-checked={!!s.template && 'dashboard' in s.template && s.template.dashboard === x.name}
                          onClick={() => set({ template: { dashboard: x.name, title: x.title } })}
                        >
                          <Wireframe blocks={x.layout} />
                          <strong>{x.title}</strong>
                          {x.note && <span className="small">{x.note}</span>}
                          <span className="muted small">{x.by ? t('tpl.by', { name: x.by }) : x.area?.name}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {sharedChoices.length > 0 && (
                  <div className="stack">
                    <h3 className="subhead">{t('wizard.template.shared')}</h3>
                    <div className="choice-grid" role="radiogroup" aria-label={t('wizard.template.shared')}>
                      {sharedChoices.map((x) => (
                        <button
                          key={x.id}
                          type="button"
                          role="radio"
                          className="choice tpl-choice"
                          aria-checked={!!s.template && 'shared' in s.template && s.template.shared === x.id}
                          onClick={() => set({ template: { shared: x.id, title: x.title, team: x.team } })}
                        >
                          {x.layout.length > 0 && <Wireframe blocks={x.layout} />}
                          <strong>{x.title}</strong>
                          {x.description && <span className="small">{x.description}</span>}
                          <span className="muted small">{t('wizard.template.from', { team: x.team })}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <div className="stack">
                  <h3 className="subhead">{t('wizard.template.starters')}</h3>
                  <div className="choice-grid" role="radiogroup" aria-label={t('wizard.template.starters')}>
                    {(options?.starters ?? []).map((k) => (
                      <button
                        key={k}
                        type="button"
                        role="radio"
                        className="choice tpl-choice"
                        aria-checked={!!s.template && 'starter' in s.template && s.template.starter === k}
                        onClick={() => {
                          const format = STARTER_FORMATS[k];
                          set({ template: { starter: k }, ...(format ? { look: { ...s.look, format } } : {}) });
                        }}
                      >
                        {STARTER_LAYOUTS[k] && <Wireframe blocks={STARTER_LAYOUTS[k]} />}
                        <strong>{t(`wizard.starter.${k}` as MessageKey)}</strong>
                        <span className="muted small">{t(`wizard.starter.${k}.hint` as MessageKey)}</span>
                      </button>
                    ))}
                  </div>
                </div>
                {others.length > 0 && (
                  <details className="tpl-others" open={Boolean(s.template && 'dashboard' in s.template && others.some((d) => 'dashboard' in s.template! && d.name === s.template.dashboard))}>
                    <summary>{t('wizard.template.others', { n: others.length })}</summary>
                    <div className="choice-grid" role="radiogroup" aria-label={t('wizard.template.team')}>
                      {others.map((d) => (
                        <button
                          key={d.name}
                          type="button"
                          role="radio"
                          className="choice compact"
                          aria-checked={!!s.template && 'dashboard' in s.template && s.template.dashboard === d.name}
                          onClick={() => set({ template: { dashboard: d.name, title: d.title } })}
                        >
                          <strong>{d.title}</strong>
                          <span className="muted small">{d.area && d.visibility !== 'area' ? d.area.name : audienceLabel(d)}</span>
                        </button>
                      ))}
                    </div>
                  </details>
                )}
                <label className="field">
                  <span>{t('wizard.note.label')}</span>
                  <textarea rows={2} maxLength={4000} value={s.text} placeholder={t('wizard.template.notePlaceholder')} onChange={(e) => set({ text: e.target.value })} />
                </label>
              </>
            )}

            {s.start === 'explore' && (
              <>
                <p className="muted">{t('wizard.explore.hint', { datasets: options?.datasets ?? 0, certified: options?.certified ?? 0 })}</p>
                {(options?.connections.length ?? 0) > 1 && <ConnectionSelect options={options!} value={s.connection} onChange={(c) => set({ connection: c, proposals: null, chosen: null })} />}
                {s.proposals && <ProposalList proposals={s.proposals} chosen={s.chosen} onChoose={(i) => set({ chosen: i })} />}
                {running && <Progress live={live} label={t('wizard.exploring')} />}
                {!running && <LiveOutcome live={live} />}
                <div className="row">
                  <button type="button" className="btn" onClick={() => void explore()} disabled={running || overLimit}>
                    {s.proposals ? t('wizard.explore.again') : t('wizard.explore.go')}
                  </button>
                  {running && (
                    <button type="button" className="btn btn-ghost" onClick={stopTurn}>
                      {t('chat.stop')}
                    </button>
                  )}
                </div>
              </>
            )}
          </div>

          <div className="row end wizard-foot">
            {startWhy && !running && (
              <span className="muted small wizard-why" id={`${uid}-wizard-why-start`}>
                {t(startWhy)}
              </span>
            )}
            <button type="button" className="btn btn-primary" disabled={!startReady || running} onClick={goData} aria-describedby={startWhy && !running ? `${uid}-wizard-why-start` : undefined}>
              {t('wizard.next.data')}
            </button>
          </div>
        </div>
      )}

      {s.step === 'data' && (
        <div className="wizard-body">
          <h2 className="wizard-question" ref={heading} tabIndex={-1}>
            {t('wizard.data.question')}
          </h2>
          <div className="panel">
            {options && options.connections.length === 0 && (
              <Notice tone="warn" live={false}>
                <p>{t('wizard.data.noConnection')}</p>
              </Notice>
            )}
            {options && options.connections.length === 1 && (
              <p className="muted">{t('wizard.data.oneConnection', { name: options.connections[0]!.name, kind: options.connections[0]!.kind })}</p>
            )}
            {options && options.connections.length > 1 && (
              <ConnectionSelect options={options} value={s.connection} onChange={(c) => set({ connection: c })} disabled={running} />
            )}
            {options && !options.can_save_datasets && <p className="muted small">{t('wizard.data.viewer')}</p>}
            {options?.can_save_datasets && !running && (
              <ImportStep
                onImported={async (connection) => {
                  const o = await chat.createOptions();
                  setOptions(o);
                  set({ connection, plan: null });
                }}
              />
            )}
            {!planCurrent && !running && (
              <div className="row wizard-plan-row">
                {s.plan ? <span className="muted small">{t('wizard.data.planStale')}</span> : <span className="muted small">{t('wizard.data.planNote')}</span>}
                <button type="button" className="btn btn-primary" onClick={() => void plan()} disabled={overLimit || !options?.connections.length}>
                  {t('wizard.data.plan')}
                </button>
              </div>
            )}
          </div>

          {running && <Progress live={live} label={s.plan ? t('wizard.replanning') : t('wizard.planning')} onStop={stopTurn} />}
          {!running && <LiveOutcome live={live} />}

          {s.plan && planCurrent && !running && (
            <>
              <PlanCard plan={s.plan} />
              <form
                className="panel"
                onSubmit={(e: FormEvent) => {
                  e.preventDefault();
                  if (correction.trim()) void plan(correction.trim());
                }}
              >
                <label className="field">
                  <span>{t('wizard.correct.label')}</span>
                  <textarea rows={2} maxLength={4000} value={correction} placeholder={t('wizard.correct.placeholder')} onChange={(e) => setCorrection(e.target.value)} />
                </label>
                <div className="row">
                  <button type="submit" className="btn" disabled={!correction.trim() || overLimit}>
                    {t('wizard.correct.send')}
                  </button>
                </div>
              </form>
            </>
          )}

          <div className="row spread wizard-foot">
            <button type="button" className="btn btn-ghost" onClick={() => set({ step: 'start' })} disabled={running}>
              {t('wizard.back')}
            </button>
            <span className="row wizard-foot-end">
              {!planCurrent && !running && (
                <span className="muted small wizard-why" id={`${uid}-wizard-why-data`}>
                  {t('wizard.why.plan')}
                </span>
              )}
              <button type="button" className="btn btn-primary" disabled={!planCurrent || running} onClick={() => set({ step: 'look' })} aria-describedby={!planCurrent && !running ? `${uid}-wizard-why-data` : undefined}>
                {t('wizard.next.look')}
              </button>
            </span>
          </div>
        </div>
      )}

      {s.step === 'look' && (
        <div className="wizard-body">
          <h2 className="wizard-question" ref={heading} tabIndex={-1}>
            {t('wizard.look.question')}
          </h2>
          <div className="panel">
            <LookPicker look={s.look} onChange={(look) => set({ look })} theme={theme} designs={designChoices} />
          </div>
          <div className="row spread wizard-foot">
            <button type="button" className="btn btn-ghost" onClick={() => set({ step: 'data' })}>
              {t('wizard.back')}
            </button>
            <button type="button" className="btn btn-primary" onClick={() => void build()} disabled={overLimit || running}>
              {t('wizard.create')}
            </button>
          </div>
        </div>
      )}

      {s.step === 'draft' && (
        <div className="wizard-body">
          <h2 className="wizard-question" ref={heading} tabIndex={-1}>
            {t('wizard.draft.title')}
          </h2>
          {running && <Progress live={live} label={t('wizard.building')} onStop={stopTurn} />}
          {!running && (
            <div className="panel">
              <LiveOutcome live={live} />
              {!live.error && !live.text && !live.notices.length && <p className="muted">{t('wizard.draft.none')}</p>}
              <div className="row">
                <button type="button" className="btn btn-primary" onClick={() => void build()} disabled={overLimit || running}>
                  {t('wizard.draft.retry')}
                </button>
                <button type="button" className="btn" onClick={() => set({ step: 'look' })}>
                  {t('wizard.back')}
                </button>
                {s.conv && (
                  <Link href={pageChatHref('assistant', s.conv)} className="btn btn-ghost">
                    {t('wizard.draft.continue')}
                  </Link>
                )}
              </div>
            </div>
          )}
        </div>
      )}

          {usage?.enabled && <p className="muted small">{t('chat.usage', { used: formatUsd(usage.used_usd), limit: formatUsd(usage.limit_usd) })}</p>}
        </div>
      </div>
    </section>
  );
}

/** Importing a file from the data step: the plan then reads it like any other table. */
function ImportStep({ onImported }: { onImported: (connection: string) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState(false);
  if (!open) {
    return (
      <div className="row">
        <button type="button" className="btn btn-small" onClick={() => setOpen(true)}>
          {t('wizard.data.importOpen')}
        </button>
        {done && <span className="muted small">{t('wizard.data.imported')}</span>}
      </div>
    );
  }
  return (
    <div className="stack files-choice">
      <FilesPanel
        compact
        onImported={async (table) => {
          await onImported(table.connection);
          setDone(true);
          setOpen(false);
        }}
      />
      <div className="row">
        <button type="button" className="btn btn-small btn-ghost" onClick={() => setOpen(false)}>
          {t('wizard.data.importClose')}
        </button>
      </div>
    </div>
  );
}

function ConnectionSelect(props: { options: CreateOptions; value: string; onChange: (name: string) => void; disabled?: boolean }) {
  return (
    <label className="field">
      <span>{t('wizard.data.connection')}</span>
      <select value={props.value} onChange={(e) => props.onChange(e.target.value)} disabled={props.disabled}>
        {props.options.connections.map((c) => (
          <option key={c.name} value={c.name}>
            {c.name} · {c.databases.join(', ')}
          </option>
        ))}
      </select>
    </label>
  );
}

/** The assistant's steps while it works: what it reads, and a line about what it is thinking. */
function Progress({ live, label, onStop }: { live: Live; label: string; onStop?: () => void }) {
  const tab = useTab();
  return (
    <div className="panel wizard-progress" role="status" aria-live="polite">
      <div className="row spread">
        <strong className="row">
          <span className="spinner" aria-hidden="true" />
          {label}
        </strong>
        <span className="row">
          {/* The work goes on in this tab; another opens in front, and this one says when it is done. */}
          {tab && (
            <button type="button" className="btn btn-small btn-ghost" onClick={() => tab.show('/')} title={t('tabs.meanwhile.hint')}>
              <Icon icon={AppWindow} />
              {t('tabs.meanwhile')}
            </button>
          )}
          {onStop && (
            <button type="button" className="btn btn-small btn-ghost" onClick={onStop}>
              {t('chat.stop')}
            </button>
          )}
        </span>
      </div>
      {live.progress && <p className="chat-progress">{live.progress}</p>}
      {live.steps.length > 0 && (
        <ul className="wizard-tools">
          {live.steps.map((x) => (
            <li key={x.id}>
              <StepMark ok={x.ok} running={x.ok === null} />
              {toolLabel(x.name)}
              {x.ok === false && <span className="sr-only">{t('chat.tool.failed')}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** What a finished turn left to read: a question, a notice or an error. */
function LiveOutcome({ live }: { live: Live }) {
  return (
    <>
      {live.text.trim() && <p className="wizard-said">{live.text.trim()}</p>}
      {live.notices.map((n, i) => (
        <p key={i} className="chat-notice">
          <Icon icon={TriangleAlert} />
          <span>{n}</span>
        </p>
      ))}
      <ErrorText small>{live.error}</ErrorText>
    </>
  );
}
