import { useState, type FormEvent, useId } from 'react';
import { MonitorPlay } from 'lucide-react';
import { t } from '../../i18n';
import { Dialog, Icon } from '../../ui';
import { presentAddress } from './present';

const REFRESH = [1, 5, 15, 30, 60];
const EVERY = [15, 30, 60, 120, 300];

/** How to put a dashboard on a wall screen: how often its data is read again and whether its tabs take turns. It opens in a browser tab of its own. */
export function PresentDialog({ name, tabs, onClose }: { name: string; tabs: number; onClose: () => void }) {
  const uid = useId();
  const [refreshMinutes, setRefresh] = useState(5);
  const [rotateTabs, setRotate] = useState(tabs > 1);
  const [everySeconds, setEvery] = useState(30);
  const open = (e: FormEvent) => {
    e.preventDefault();
    window.open(presentAddress(`/d/${encodeURIComponent(name)}`, { refreshMinutes, rotateTabs, everySeconds }), '_blank', 'noopener');
    onClose();
  };
  return (
    <Dialog onClose={onClose} labelledBy={`${uid}-present-title`} className="present-dialog">
      <form onSubmit={open}>
        <div className="modal-head">
          <div className="stack-tight">
            <h2 id={`${uid}-present-title`}>{t('present.title')}</h2>
            <span className="muted small">{t('present.intro')}</span>
          </div>
          <button type="button" className="btn" onClick={onClose}>
            {t('drill.close')}
          </button>
        </div>
        <div className="modal-body stack">
          <label className="field">
            <span>{t('present.refresh')}</span>
            <select value={refreshMinutes} onChange={(e) => setRefresh(Number(e.target.value))}>
              {REFRESH.map((m) => (
                <option key={m} value={m}>
                  {t('present.minutes', { n: m })}
                </option>
              ))}
            </select>
          </label>
          {tabs > 1 && (
            <label className="views-option">
              <input type="checkbox" checked={rotateTabs} onChange={(e) => setRotate(e.target.checked)} />
              {t('present.rotate')}
            </label>
          )}
          {rotateTabs && tabs > 1 && (
            <label className="field">
              <span>{t('present.every')}</span>
              <select value={everySeconds} onChange={(e) => setEvery(Number(e.target.value))}>
                {EVERY.map((s) => (
                  <option key={s} value={s}>
                    {t('present.seconds', { n: s })}
                  </option>
                ))}
              </select>
            </label>
          )}
          <p className="muted small">{t('present.hint')}</p>
          <button type="submit" className="btn btn-primary">
            <Icon icon={MonitorPlay} />
            {t('present.open')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
