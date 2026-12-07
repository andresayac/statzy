import { useState } from 'react';
import { Archive, CircleCheck, FilePen, History, MousePointerClick, Pencil, TriangleAlert, X } from 'lucide-react';
import type { Dashboard } from '../../api';
import { relativeTime, t } from '../../i18n';
import { Icon } from '../../ui';
import type { EditStatus } from './useDraftHistory';

/** One line says what state the page is in, the most important first: archived, an earlier version, editing, selecting, a notice, a draft. */
export function StatusStrip(props: {
  dash: Dashboard;
  editing: boolean;
  editStatus: EditStatus | null;
  selecting: boolean;
  notice: string;
  /** Assumptions of the draft still to check. */
  assumptions: number;
  /** A housekeeping action is running: its buttons wait. */
  busy: boolean;
  onRestoreArchived: () => void;
  onDelete: () => void;
  onRestoreVersion: (n: number) => void;
  onToDraft: () => void;
  onStopSelecting: () => void;
  onDismissNotice: () => void;
  onShowAssumptions: () => void;
}) {
  const { dash } = props;
  if (dash.archived) {
    return (
      <div className="strip neutral" role="status">
        <Icon icon={Archive} />
        <span className="strip-text">{t('dash.archived.notice', { who: dash.archived_by ?? '–', when: dash.archived_at ? relativeTime(dash.archived_at) : '' })}</span>
        <span className="strip-actions">
          <button type="button" className="btn btn-primary" onClick={props.onRestoreArchived} disabled={props.busy}>
            {t('dash.restore')}
          </button>
          {dash.can_delete && (
            <button type="button" className="btn btn-danger" onClick={props.onDelete} disabled={props.busy}>
              {t('dash.delete')}
            </button>
          )}
        </span>
      </div>
    );
  }
  if (dash.version.kind === 'history') {
    return (
      <div className="strip neutral" role="status">
        <Icon icon={History} />
        <span className="strip-text">{t('hist.notice', { n: dash.version.number, when: relativeTime(dash.version.saved_at), draft: dash.draft_version })}</span>
        <span className="strip-actions">
          <button type="button" className="btn btn-primary" onClick={() => props.onRestoreVersion(dash.version.number)}>
            {t('hist.restore')}
          </button>
          <button type="button" className="btn" onClick={props.onToDraft}>
            {t('hist.toDraft')}
          </button>
        </span>
      </div>
    );
  }
  if (props.editing) {
    return <EditingStrip editStatus={props.editStatus} />;
  }
  return <OtherStrips {...props} />;
}

/** Whether this browser was told the editing tips are known: they shrink to one line, with a link to show them. */
const TIPS_KEY = 'edit-tips';
function tipsHidden() {
  try {
    return localStorage.getItem(TIPS_KEY) === 'hidden';
  } catch {
    return false;
  }
}

/** Editing: the tips (until hidden, then one line) and how saving went. */
function EditingStrip(props: { editStatus?: EditStatus | null | undefined }) {
  const [hidden, setHidden] = useState(tipsHidden);
  const toggle = () => {
    const next = !hidden;
    setHidden(next);
    try {
      if (next) localStorage.setItem(TIPS_KEY, 'hidden');
      else localStorage.removeItem(TIPS_KEY);
    } catch {
      // Storage blocked: for this visit only.
    }
  };
  return (
    <div className="strip accent" role="status">
      <Icon icon={Pencil} />
      <span className="strip-text">{hidden ? t('edit.noticeShort') : t('edit.notice')}</span>
      <button type="button" className="btn btn-ghost btn-small" onClick={toggle} aria-expanded={!hidden}>
        {hidden ? t('edit.tipsShow') : t('edit.tipsHide')}
      </button>
      {props.editStatus && (
        <strong className={`edit-status ${props.editStatus.kind}`}>
          {props.editStatus.kind === 'error' && <Icon icon={TriangleAlert} />}
          {props.editStatus.text}
        </strong>
      )}
    </div>
  );
}

/** The states after editing: selecting, a notice, a draft. */
function OtherStrips(props: Parameters<typeof StatusStrip>[0]) {
  const { dash } = props;
  if (props.selecting) {
    return (
      <div className="strip accent" role="status">
        <Icon icon={MousePointerClick} />
        <span className="strip-text">{t('sel.modeNotice')}</span>
        <span className="strip-actions">
          <button type="button" className="btn" onClick={props.onStopSelecting}>
            {t('sel.cancel')}
          </button>
        </span>
      </div>
    );
  }
  if (props.notice) {
    return (
      <div className="strip good" role="status">
        <Icon icon={CircleCheck} />
        <span className="strip-text">{props.notice}</span>
        <button type="button" className="btn btn-icon btn-ghost" onClick={props.onDismissNotice} aria-label={t('common.dismiss')}>
          <Icon icon={X} />
        </button>
      </div>
    );
  }
  if (dash.version.kind === 'draft') {
    return (
      <div className="strip neutral" role="status">
        <Icon icon={FilePen} />
        <span className="strip-text">{t('dash.draftNotice')}</span>
        {props.assumptions > 0 && (
          <span className="strip-actions">
            <button type="button" className="btn" onClick={props.onShowAssumptions}>
              {t('dash.assumptions', { n: props.assumptions })}
            </button>
          </span>
        )}
      </div>
    );
  }
  return null;
}
