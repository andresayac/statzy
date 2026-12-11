import { useId, useRef, useState, type FormEvent } from 'react';
import {
  BookOpen,
  ChevronDown,
  CircleHelp,
  Download,
  Ellipsis,
  ExternalLink,
  FileSearch,
  FileText,
  Files,
  FolderInput,
  FolderSync,
  History,
  LetterText,
  MessageSquareText,
  Pencil,
  Plus,
  Trash2,
  type LucideIcon,
} from 'lucide-react';
import { admin, downloadFile, type GuideImport, type GuideSuggestion, type TeamAdmin, type TeamGuideSummary } from '../api';
import { compactSize, guideUrl, tokensOf } from '../guideReader';
import { currentLanguage, plural, relativeTime, t, type MessageKey } from '../i18n';
import { Link } from '../router';
import { confirmAction, ErrorText, formatDate, formatUsd, Icon, Notice, Popover, SettingsSection, useAction, useLoad } from '../ui';
import {
  cleanGuidePath,
  findSkillFile,
  GUIDE_LIMITS,
  GUIDE_READ,
  guideContextLine,
  guideContextLines,
  guideFileProblem,
  guideNameFrom,
  parseSkillFile,
  skillFile,
  type GuideFileProblem,
  type GuideText,
} from '../../../src/shared/skill';
import { FormActions } from '../forms';
import { useUnsaved } from '../tabs';

/**
 * The team's guides for the assistant (Agent Skills format): the leads write
 * how to investigate a kind of question, which datasets to use, how the team
 * names things. The assistant sees each name and description on every
 * message and reads the whole guide when a request fits it. A guide imported
 * from a skill folder brings the folder's text files, which the assistant
 * opens one at a time; the guide reader (GuideReader.tsx) shows them.
 *
 * The list stays light: a row per guide with its name, the first line of its
 * description and a few figures; the whole description and the files are in
 * the reader, which the row opens. What a guide costs on every message, and
 * how the assistant reads guides, is one click away.
 */

/** Where the Agent Skills format is described. */
const AGENT_SKILLS_URL = 'https://agentskills.io';

/** Saves text as a file in the person's downloads. */
export function saveFile(text: string, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

const number = (n: number) => n.toLocaleString(currentLanguage());

/** Why a file was left out, in words. */
function skipReason(reason: GuideFileProblem): string {
  return t(`team.guides.skip.${reason}` as MessageKey, { max: number(GUIDE_LIMITS.fileChars) });
}

/**
 * About how many tokens a guide adds to every message the assistant receives:
 * its line in the context (name and description), as the server writes it.
 */
export function messageTokens(g: { name: string; description: string }): number {
  return tokensOf(guideContextLine(g).length + 1);
}

/** The lines every message carries about the team's guides, exactly as the server writes them. */
export function assistantLines(guides: { name: string; description: string }[]): string {
  return guideContextLines(guides).join('\n');
}

/**
 * Reads a folder the person picked as text. Hidden files, other formats and
 * files far too long are left out without reading them; the server checks
 * the rest again. A file whose text holds NUL characters is not text.
 */
async function readFolder(picked: File[]) {
  const paths = picked.map((f) => cleanGuidePath(f.webkitRelativePath || f.name));
  const skill = findSkillFile(paths);
  if (!skill) throw new Error(t('team.guides.folder.noSkill'));
  const files: { path: string; text: string }[] = [];
  const skipped: { path: string; reason: GuideFileProblem }[] = [];
  for (const [i, f] of picked.entries()) {
    const path = paths[i]!;
    if (path === skill.path) {
      files.push({ path, text: await f.text() });
      continue;
    }
    const inside = path.startsWith(skill.prefix) ? path.slice(skill.prefix.length) : '';
    // A character takes at most four bytes: a file of more bytes than that is too long whatever it holds.
    const problem = guideFileProblem(inside) ?? (f.size > GUIDE_LIMITS.fileChars * 4 ? 'too_large' : null);
    if (problem) {
      skipped.push({ path, reason: problem });
      continue;
    }
    const text = await f.text();
    if (guideFileProblem(inside, text) === 'binary') skipped.push({ path, reason: 'binary' });
    else files.push({ path, text });
  }
  const parsed = parseSkillFile(files.find((f) => f.path === skill.path)!.text);
  return { files, skipped, name: parsed.name || guideNameFrom(skill.folder ?? '') };
}

export function Guides({ team, data, reload }: { team: string; data: TeamAdmin; reload: () => Promise<void> }) {
  // null: the list; '': a new guide; a name: that guide.
  const [editing, setEditing] = useState<string | null>(null);
  const [imported, setImported] = useState<GuideImport | null>(null);
  // The guides changed in this visit: the checks of the assistant's verified answers are offered first.
  const [changed, setChanged] = useState(false);
  const action = useAction();
  const importing = useAction();
  const folder = useRef<HTMLInputElement>(null);
  // The guide a picked folder must replace, when it was picked from that guide's menu.
  const replacing = useRef<string | null>(null);

  // A guide with files downloads as its whole folder, zipped; one without, as its SKILL.md.
  const download = (summary: TeamGuideSummary) =>
    void action.run(async () => {
      if (summary.files > 0) {
        await downloadFile(admin.guideZipUrl(team, summary.name), `${summary.name}.zip`);
        return;
      }
      const g = await admin.guide(team, summary.name);
      saveFile(skillFile(g), `${summary.name}.SKILL.md`, 'text/markdown;charset=utf-8');
    });

  const remove = (name: string) => {
    void action.confirmRun(t('team.guides.confirmDelete', { name }), { danger: true, confirm: t('common.delete') }, async () => {
      await admin.deleteGuide(team, name);
      setChanged(true);
      await reload();
    });
  };

  const pickFolder = (target: string | null) => {
    replacing.current = target;
    folder.current?.click();
  };

  const importFolder = (picked: File[], target: string | null) =>
    void importing.run(async () => {
      setImported(null);
      const read = await readFolder(picked);
      // A folder picked to replace one guide holds that guide: the SKILL.md names it.
      if (target !== null && read.name !== target) throw new Error(t('team.guides.folder.otherGuide', { found: read.name, name: target }));
      const replace = data.guides.some((g) => g.name === read.name);
      if (replace && !(await confirmAction(t('team.guides.folder.confirmReplace', { name: read.name }), { danger: true, confirm: t('team.guides.folder.replace') }))) {
        return;
      }
      const result = await admin.importGuide(team, read.files, replace);
      setImported({ ...result, skipped: [...read.skipped, ...result.skipped] });
      setChanged(true);
      await reload();
    });

  if (editing !== null) {
    return (
      <GuideForm
        team={team}
        name={editing}
        onDone={async () => {
          await reload();
          setChanged(true);
          setEditing(null);
        }}
        onCancel={() => setEditing(null)}
      />
    );
  }

  const guides = data.guides;
  const full = guides.length >= GUIDE_LIMITS.perTeam;
  const actions = (
    <div className="guides-actions">
      <button type="button" className="btn btn-small" disabled={importing.busy} onClick={() => pickFolder(null)}>
        <Icon icon={FolderInput} />
        {importing.busy ? t('team.guides.importing') : t('team.guides.importFolder')}
      </button>
      <button
        type="button"
        className="btn btn-small btn-primary"
        onClick={() => setEditing('')}
        disabled={full}
        title={full ? t('team.guides.full', { max: GUIDE_LIMITS.perTeam }) : undefined}
      >
        <Icon icon={Plus} />
        {t('team.guides.new')}
      </button>
    </div>
  );

  return (
    <>
    <SettingsSection
      wide
      cards
      title={t('sec.guides.title')}
      description={t('team.guides.lead')}
      info={`${t('team.guides.empty.body')} ${t('team.guides.empty.format')}`}
      action={actions}
    >
      <input
        ref={folder}
        type="file"
        multiple
        hidden
        // Chromium, Firefox and Safari all pick a folder with this attribute (React has no name for it).
        {...{ webkitdirectory: '' }}
        onChange={(e) => {
          const picked = Array.from(e.target.files ?? []);
          e.target.value = '';
          if (picked.length) importFolder(picked, replacing.current);
        }}
      />
      <ErrorText>{importing.error}</ErrorText>
      {imported && <ImportSummary team={team} result={imported} onClose={() => setImported(null)} />}
      <ErrorText>{action.error}</ErrorText>
      {guides.length === 0 ? (
        <GuidesEmpty />
      ) : (
        <>
          <GuidesSummary guides={guides} />
          <ul className="guide-list" aria-label={t('team.guides.list.label')}>
            {guides.map((g) => (
              <GuideRow
                key={g.name}
                team={team}
                guide={g}
                busy={action.busy || importing.busy}
                onEdit={() => setEditing(g.name)}
                onDownload={() => download(g)}
                onReplace={() => pickFolder(g.name)}
                onDelete={() => void remove(g.name)}
              />
            ))}
          </ul>
        </>
      )}
    </SettingsSection>
    <GuideSuggestions
      team={team}
      guides={guides.map((g) => g.name)}
      onAccepted={async () => {
        setChanged(true);
        await reload();
      }}
    />
    <GuideChecks team={team} changed={changed} />
    </>
  );
}

/** The guide accepted suggestions go to when none is chosen: made with the first one. */
const TEAM_NOTES = 'team-notes';

/**
 * Notes for the team's guides the assistant proposed in conversations, which the person asking confirmed (FEAT-17):
 * a lead adds each to a guide, as it is or changed, or rejects it. Nothing reaches the assistant before that.
 */
function GuideSuggestions({ team, guides, onAccepted }: { team: string; guides: string[]; onAccepted: () => Promise<void> }) {
  const { data, reload } = useLoad(() => admin.guideSuggestions(team), [team]);
  if (!data || data.pending.length === 0) return null;
  return (
    <SettingsSection wide title={t('suggest.title', { n: data.pending.length })} description={t('suggest.desc')}>
      <ul className="suggestion-list">
        {data.pending.map((s) => (
          <SuggestionRow
            key={s.id}
            team={team}
            suggestion={s}
            guides={guides}
            onDecided={async (accepted) => {
              await reload();
              if (accepted) await onAccepted();
            }}
          />
        ))}
      </ul>
    </SettingsSection>
  );
}

function SuggestionRow(props: { team: string; suggestion: GuideSuggestion; guides: string[]; onDecided: (accepted: boolean) => Promise<void> }) {
  const { suggestion: s } = props;
  const uid = useId();
  const [text, setText] = useState(s.text);
  const [guide, setGuide] = useState(s.guide ?? TEAM_NOTES);
  const action = useAction();
  const decide = (accept: boolean) =>
    void action.run(async () => {
      await admin.decideSuggestion(props.team, s.id, accept ? { accept, guide, ...(text.trim() !== s.text ? { text: text.trim() } : {}) } : { accept });
      await props.onDecided(accept);
    });
  return (
    <li className="set-row stack-tight suggestion">
      <label className="field" htmlFor={`${uid}-text`}>
        <span className="muted small">{t('suggest.by', { who: s.by ?? '—', when: formatDate(s.created_at) })}</span>
        <textarea id={`${uid}-text`} rows={2} maxLength={500} value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      {s.why && <p className="muted small">{t('suggest.why', { why: s.why })}</p>}
      <div className="row">
        <label className="field">
          <span>{t('suggest.to')}</span>
          <select value={guide} onChange={(e) => setGuide(e.target.value)}>
            {!props.guides.includes(TEAM_NOTES) && <option value={TEAM_NOTES}>{t('suggest.newNotes')}</option>}
            {props.guides.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="btn btn-small btn-primary field-button" disabled={action.busy || !text.trim()} onClick={() => decide(true)}>
          {t('suggest.accept')}
        </button>
        <button type="button" className="btn btn-small btn-ghost field-button" disabled={action.busy} onClick={() => decide(false)}>
          {t('suggest.reject')}
        </button>
      </div>
      <ErrorText>{action.error}</ErrorText>
    </li>
  );
}

/**
 * The team's verified answers asked again after its guides changed (FEAT-16): with the model its analyses use, each
 * answer compared with the figures a lead approved. Offered first right after a guide was written, changed or
 * deleted; the results are in Evaluations.
 */
function GuideChecks({ team, changed }: { team: string; changed: boolean }) {
  const { data, reload } = useLoad(() => admin.teamEvals(team), [team]);
  const action = useAction();
  const [started, setStarted] = useState(false);
  if (!data || data.cases === 0) return null;
  const model = data.analysis_model ?? data.models[0]?.id ?? '';
  const label = data.models.find((m) => m.id === model)?.label ?? '';
  const maxUsd = data.cases * data.max_usd_per_question;
  const running = data.runs.some((r) => !r.finished_at);
  const start = () =>
    void action.confirmRun(t('eval.confirm', { n: data.cases, max: formatUsd(maxUsd) }), { confirm: t('guideChecks.go') }, async () => {
      await admin.startEval(team, { model_id: model, repeats: 1, reason: 'guide' });
      setStarted(true);
      await reload();
    });
  const body = (
    <>
      <p className="small">
        {t('guideChecks.what', { verified: data.verified ?? 0, n: data.cases, model: label, max: formatUsd(maxUsd) })}
      </p>
      <ErrorText>{action.error}</ErrorText>
      <div className="row">
        <button type="button" className={`btn btn-small${changed ? ' btn-primary' : ''}`} disabled={action.busy || running || !model} onClick={start}>
          {t('guideChecks.go')}
        </button>
        {(started || running) && (
          <Link href={`/admin/t/${team}?tab=evals`} className="small">
            {t('guideChecks.see')}
          </Link>
        )}
      </div>
    </>
  );
  return (
    <SettingsSection title={t('guideChecks.title')} description={t('guideChecks.desc')}>
      <div className="set-row stack-tight">{changed ? <Notice tone="info">{body}</Notice> : body}</div>
    </SettingsSection>
  );
}

/**
 * One discreet line of figures (guides used of the limit, files, what the
 * names and descriptions cost on every message) and, folded under it, how
 * the assistant uses guides, with the lines it receives.
 */
function GuidesSummary({ guides }: { guides: TeamGuideSummary[] }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const files = guides.reduce((n, g) => n + g.files, 0);
  const tokens = tokensOf(assistantLines(guides).length);
  return (
    <>
      <div className="guides-bar">
        <p className="guides-summary">
          <span>{t('team.guides.summary.guides', { n: number(guides.length), max: number(GUIDE_LIMITS.perTeam) })}</span>
          {files > 0 && <span>{plural(files, 'count.files.one', 'count.files.other', { n: number(files) })}</span>}
          <span title={t('team.guides.summary.tokensHint')}>{t('team.guides.summary.tokens', { tokens: number(tokens) })}</span>
        </p>
        <button
          type="button"
          className="btn btn-small btn-ghost guides-how-toggle"
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          onClick={() => setOpen(!open)}
        >
          <Icon icon={CircleHelp} />
          {t('team.guides.how.toggle')}
          <Icon icon={ChevronDown} className="guides-chevron" />
        </button>
      </div>
      {open && <HowGuidesWork id={id} guides={guides} tokens={tokens} />}
    </>
  );
}

/**
 * The three levels the assistant reads a guide at, with this team's figures:
 * every message carries the names and descriptions; a guide that fits gives
 * its instructions and the list of its files; only then one file, or one
 * section of a long file. And the exact lines of the first level.
 */
function HowGuidesWork({ id, guides, tokens }: { id: string; guides: TeamGuideSummary[]; tokens: number }) {
  const [lines, setLines] = useState(false);
  const linesId = useId();
  const sizes = guides.map((g) => tokensOf(g.size));
  const from = Math.min(...sizes);
  const to = Math.max(...sizes);
  const steps: { icon: LucideIcon; title: MessageKey; text: MessageKey; figure: string }[] = [
    { icon: MessageSquareText, title: 'team.guides.how.step1.title', text: 'team.guides.how.step1.text', figure: t('team.guides.how.tokens', { tokens: number(tokens) }) },
    {
      icon: BookOpen,
      title: 'team.guides.how.step2.title',
      text: 'team.guides.how.step2.text',
      figure: from === to ? t('team.guides.how.tokens', { tokens: number(to) }) : t('team.guides.how.range', { from: number(from), to: number(to) }),
    },
    {
      icon: FileSearch,
      title: 'team.guides.how.step3.title',
      text: 'team.guides.how.step3.text',
      figure: t('team.guides.how.step3.figure', { tokens: number(tokensOf(GUIDE_READ.maxText)) }),
    },
  ];
  return (
    <div id={id} className="guides-how">
      <ol className="guides-steps">
        {steps.map((s) => (
          <li key={s.title}>
            <span className="guides-step-ico">
              <Icon icon={s.icon} />
            </span>
            <span className="guides-step-title">{t(s.title)}</span>
            <span className="guides-step-text">{t(s.text)}</span>
            <span className="guides-step-figure tnum">{s.figure}</span>
          </li>
        ))}
      </ol>
      <div className="guides-lines">
        <button
          type="button"
          className="btn btn-small btn-ghost guides-lines-toggle"
          aria-expanded={lines}
          aria-controls={lines ? linesId : undefined}
          onClick={() => setLines(!lines)}
        >
          <Icon icon={ChevronDown} className="guides-chevron" />
          {t('team.guides.how.showLines')}
        </button>
        {lines && (
          <div id={linesId} className="guides-lines-body">
            <p className="muted small">{t('team.guides.how.linesNote')}</p>
            <pre className="guides-lines-text" tabIndex={0} aria-label={t('team.guides.how.showLines')}>
              {assistantLines(guides)}
            </pre>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * A guide in the list: the whole row opens it in the reader (one real link,
 * stretched over the row), the other actions wait in its menu. Only the first
 * line of the description shows; the reader shows it whole.
 */
function GuideRow(props: {
  team: string;
  guide: TeamGuideSummary;
  busy: boolean;
  onEdit: () => void;
  onDownload: () => void;
  onReplace: () => void;
  onDelete: () => void;
}) {
  const { team, guide: g } = props;
  const locale = currentLanguage();
  const total = g.size + g.files_size;
  const tokens = messageTokens(g);
  const item = (key: MessageKey, icon: LucideIcon, run: () => void, close: () => void, danger = false) => (
    <button
      type="button"
      role="menuitem"
      className={danger ? 'menu-item danger' : 'menu-item'}
      disabled={props.busy}
      onClick={() => {
        close();
        run();
      }}
    >
      <Icon icon={icon} />
      <span>{t(key)}</span>
    </button>
  );
  return (
    <li className="guide-row">
      <span className="guide-row-ico">
        <Icon icon={BookOpen} />
      </span>
      <div className="guide-row-main">
        <Link className="guide-row-link" href={guideUrl(team, g.name)} aria-label={t('team.guides.openNamed', { name: g.name })}>
          {g.name}
        </Link>
        <p className="guide-row-desc">{g.description}</p>
        <p className="guide-row-meta">
          {g.files > 0 ? (
            <span>
              <Icon icon={Files} />
              {plural(g.files, 'count.files.one', 'count.files.other', { n: number(g.files) })}
            </span>
          ) : (
            <span>
              <Icon icon={FileText} />
              {t('team.guides.list.instructionsOnly')}
            </span>
          )}
          <span title={t('team.guides.reader.sizeTitle', { size: number(total) })}>
            <Icon icon={LetterText} />
            {t('team.guides.reader.sizeTitle', { size: compactSize(total, locale) })}
          </span>
          <span title={t('team.guides.list.tokensHint', { tokens: number(tokens) })}>
            <Icon icon={MessageSquareText} />
            {t('team.guides.list.tokens', { tokens: number(tokens) })}
            <span className="sr-only"> {t('team.guides.list.perMessage')}</span>
          </span>
          <span>
            <Icon icon={History} />
            <time dateTime={g.updated_at} title={t('team.guides.list.changedHint', { date: formatDate(g.updated_at) })}>
              {t('team.guides.list.changed', { who: g.updated_by ?? '–', when: relativeTime(g.updated_at) })}
            </time>
          </span>
          {g.unmentioned > 0 && (
            <Link className="guide-row-unmentioned" href={guideUrl(team, g.name, null, { unmentioned: true })} title={t('team.guides.list.unmentionedHint')}>
              <span className="guide-dot" aria-hidden="true" />
              {t('team.guides.list.unmentioned', { n: number(g.unmentioned) })}
            </Link>
          )}
        </p>
      </div>
      <Popover
        className="btn btn-small btn-ghost btn-icon guide-row-more"
        label={<Icon icon={Ellipsis} />}
        title={t('team.guides.actionsFor', { name: g.name })}
        role="menu"
        align="end"
        panelClass="menu guide-row-menu"
      >
        {(close) => (
          <>
            {item('team.guides.edit', Pencil, props.onEdit, close)}
            {item(g.files > 0 ? 'team.guides.downloadZip' : 'team.guides.download', Download, props.onDownload, close)}
            {item('team.guides.replace', FolderSync, props.onReplace, close)}
            <hr className="menu-sep" />
            {item('team.guides.delete', Trash2, props.onDelete, close, true)}
          </>
        )}
      </Popover>
    </li>
  );
}

/** No guides yet: what one is, the two ways to add one, and where the format they use is described. */
function GuidesEmpty() {
  // One line: the section says what a guide is (its ⓘ), and its buttons are at its top.
  return (
    <p className="set-empty">
      {t('sec.guides.none')}{' '}
      <a className="guides-empty-link" href={AGENT_SKILLS_URL} target="_blank" rel="noopener noreferrer">
        {t('team.guides.empty.formatLink')}
        <Icon icon={ExternalLink} />
      </a>
    </p>
  );
}

/** What an import did: the files kept, and those left out and why; and a way to open the guide and review it. */
function ImportSummary({ team, result, onClose }: { team: string; result: GuideImport; onClose: () => void }) {
  const SHOWN = 12;
  const files = plural(result.files, 'count.files.one', 'count.files.other');
  return (
    <Notice tone={result.skipped.length ? 'warn' : 'good'} onClose={onClose}>
      <p>{t(result.status === 'created' ? 'team.guides.folder.created' : 'team.guides.folder.replaced', { name: result.name, files, size: number(result.characters) })}</p>
      {result.skipped.length > 0 && (
        <>
          <p>{t('team.guides.folder.skipped')}</p>
          <ul className="guide-skipped small">
            {result.skipped.slice(0, SHOWN).map((s) => (
              <li key={s.path}>
                <code>{s.path}</code>: {skipReason(s.reason)}
              </li>
            ))}
          </ul>
          {result.skipped.length > SHOWN && <p className="small">{t('team.guides.folder.more', { n: result.skipped.length - SHOWN })}</p>}
        </>
      )}
      <p>
        <Link className="btn btn-small" href={guideUrl(team, result.name)}>
          {t('team.guides.openNamed', { name: result.name })}
        </Link>
      </p>
    </Notice>
  );
}

/** Writes a new guide, or changes one (name is '' for a new one); onDone gets the name it was saved with. */
export function GuideForm({ team, name, onDone, onCancel }: { team: string; name: string; onDone: (saved: string) => Promise<void>; onCancel: () => void }) {
  const uid = useId();
  const isNew = name === '';
  const [form, setForm] = useState<GuideText | null>(isNew ? { name: '', description: '', body: '' } : null);
  // Typed or imported and not saved: closing the tab asks first.
  const [touched, setTouched] = useState(false);
  const markSaved = useUnsaved(touched);
  const [note, setNote] = useState('');
  const load = useAction();
  const save = useAction();
  const file = useRef<HTMLInputElement>(null);
  const started = useRef(false);

  if (!isNew && !form && !started.current) {
    started.current = true;
    void load.run(async () => {
      const g = await admin.guide(team, name);
      setForm({ name: g.name, description: g.description, body: g.body });
    });
  }

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!form) return;
    void save.run(async () => {
      const saved = isNew ? await admin.createGuide(team, form) : await admin.updateGuide(team, name, form);
      setTouched(false);
      markSaved();
      await onDone(saved.name);
    });
  };

  const importFile = async (f: File) => {
    const parsed = parseSkillFile(await f.text());
    setForm((cur) => ({
      name: parsed.name || cur?.name || guideNameFrom(f.name.replace(/(\.skill)?\.md$/i, '')),
      description: parsed.description || cur?.description || '',
      body: parsed.body,
    }));
    setNote(t('team.guides.imported', { file: f.name }));
    setTouched(true);
  };

  if (!form) {
    return (
      <div className="panel">
        <ErrorText>{load.error}</ErrorText>
        {!load.error && <p className="muted">{t('app.loading')}</p>}
        <div className="row">
          <button type="button" className="btn btn-ghost" onClick={onCancel}>
            {t('common.cancel')}
          </button>
        </div>
      </div>
    );
  }

  const set = (key: keyof GuideText) => (e: { target: { value: string } }) => {
    setForm({ ...form, [key]: e.target.value });
    setTouched(true);
  };

  return (
    <form className="panel" onSubmit={submit}>
      <div className="row spread">
        <h2>{isNew ? t('team.guides.new') : t('team.guides.editTitle', { name })}</h2>
        <span>
          <input
            ref={file}
            type="file"
            accept=".md,text/markdown,text/plain"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void importFile(f);
              e.target.value = '';
            }}
          />
          <button type="button" className="btn btn-small" onClick={() => file.current?.click()}>
            {t('team.guides.import')}
          </button>
        </span>
      </div>
      {note && (
        <Notice>
          <p>{note}</p>
        </Notice>
      )}
      <label className="field">
        <span>{t('team.guides.name')}</span>
        <input
          required
          maxLength={GUIDE_LIMITS.name}
          pattern="[a-z0-9]+(-[a-z0-9]+)*"
          placeholder="sales-drop"
          value={form.name}
          onChange={set('name')}
          aria-describedby={`${uid}-guide-name-hint`}
        />
      </label>
      <p id={`${uid}-guide-name-hint`} className="muted small">
        {t('team.guides.nameHint')}
      </p>
      <label className="field">
        <span>{t('team.guides.description')}</span>
        <input
          required
          maxLength={GUIDE_LIMITS.description}
          placeholder={t('team.guides.descriptionPlaceholder')}
          value={form.description}
          onChange={set('description')}
          aria-describedby={`${uid}-guide-description-hint`}
        />
      </label>
      <p id={`${uid}-guide-description-hint`} className="muted small">
        {t('team.guides.descriptionHint')}
      </p>
      <label className="field">
        <span>{t('team.guides.body')}</span>
        <textarea
          className="guide-body"
          required
          rows={16}
          maxLength={GUIDE_LIMITS.body}
          placeholder={t('team.guides.bodyPlaceholder')}
          value={form.body}
          onChange={set('body')}
        />
        <span className="muted small">{t('team.guides.count', { n: form.body.length.toLocaleString(currentLanguage()), max: GUIDE_LIMITS.body.toLocaleString(currentLanguage()) })}</span>
      </label>
      <FormActions end busy={save.busy} error={save.error} submit={t('common.save')} busyLabel={t('team.guides.saving')} onCancel={onCancel} />
    </form>
  );
}
