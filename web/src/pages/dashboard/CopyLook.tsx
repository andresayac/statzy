import { useMemo, useState } from 'react';
import { api, errorText, type Look } from '../../api';
import { useDashboards } from '../../queries';
import { t } from '../../i18n';
import { ErrorText } from '../../ui';

/**
 * Copies the look of another dashboard the person sees (CRE-14): its design
 * system, accent, density and page format, into this draft; the content
 * stays as it is. A dashboard with no look of its own copies the team's.
 */
export function CopyLook(props: { current: string; disabled?: boolean | undefined; onCopy: (look: Look, from: string) => void }) {
  // Read when the list is first opened (the menu's lists are not this one: it has every dashboard the person sees).
  const [wanted, setWanted] = useState(false);
  const all = useDashboards(wanted ? 'all' : null);
  const { current } = props;
  const list = useMemo(() => all.data?.filter((d) => d.name !== current) ?? null, [all.data, current]);
  const [chosen, setChosen] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = () => setWanted(true);
  const copy = () => {
    if (!chosen) return;
    setBusy(true);
    setError('');
    api.dashboard(chosen).then(
      (d) => {
        setBusy(false);
        props.onCopy(d.doc.look ?? {}, d.doc.title);
        setChosen('');
      },
      (err: unknown) => {
        setBusy(false);
        setError(errorText(err, t('app.error')));
      },
    );
  };
  return (
    <div className="stack-tight copy-look">
      <label className="field">
        <span>{t('look.copyFrom')}</span>
        <select value={chosen} onFocus={load} onPointerDown={load} onChange={(e) => setChosen(e.target.value)} disabled={props.disabled || busy}>
          <option value="">{list ? t('look.copyChoose') : t('app.loading')}</option>
          {(list ?? []).map((d) => (
            <option key={d.name} value={d.name}>
              {d.title}
            </option>
          ))}
        </select>
      </label>
      <div className="row">
        <button type="button" className="btn btn-small" disabled={!chosen || busy || props.disabled} onClick={copy}>
          {t('look.copy')}
        </button>
        <span className="muted small">{t('look.copyHint')}</span>
      </div>
      <ErrorText small>{error || all.error}</ErrorText>
    </div>
  );
}
