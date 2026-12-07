import { ChartColumn, ChartLine, ChevronDown, ChevronUp, Hash, Table2, Type, type LucideIcon } from 'lucide-react';
import { useState } from 'react';
import { BlockLibrary } from './BlockLibrary';
import { t, type MessageKey } from '../../i18n';
import { Icon } from '../../ui';
import type { OutlineBlock } from './outline';

/** What the palette offers: each one starts a request to the assistant. */
const ELEMENTS: { id: string; icon: LucideIcon; label: MessageKey; prompt: MessageKey }[] = [
  { id: 'kpi', icon: Hash, label: 'studio.el.kpi', prompt: 'studio.el.kpi.prompt' },
  { id: 'bar', icon: ChartColumn, label: 'studio.el.bar', prompt: 'studio.el.bar.prompt' },
  { id: 'line', icon: ChartLine, label: 'studio.el.line', prompt: 'studio.el.line.prompt' },
  { id: 'table', icon: Table2, label: 'studio.el.table', prompt: 'studio.el.table.prompt' },
  { id: 'text', icon: Type, label: 'studio.el.text', prompt: 'studio.el.text.prompt' },
];

/** The studio's left side while editing: the blocks of the tab on screen, and the palette that starts requests to the assistant. */
export function StudioOutline(props: {
  blocks: OutlineBlock[];
  picked: string | null;
  onPick: (block: string) => void;
  /** The assistant is on: the palette shows. */
  canAsk: boolean;
  /** Opens the assistant with a request ready to finish and send. */
  onPrepare: (text: string) => void;
  /** No room for a column of its own: it folds above the canvas, closed until opened. */
  folds?: boolean | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [library, setLibrary] = useState(false);
  const shut = Boolean(props.folds) && !open;
  return (
    <aside className={`studio-outline${props.folds ? ' folds' : ''}`} aria-label={t('studio.outline')}>
      {props.folds && (
        <button type="button" className="studio-fold" aria-expanded={open} aria-controls="studio-outline-body" onClick={() => setOpen((o) => !o)}>
          <Icon icon={open ? ChevronUp : ChevronDown} />
          <span>{t('studio.outlineCount', { n: props.blocks.length })}</span>
        </button>
      )}
      <div id="studio-outline-body" className="studio-outline-body" hidden={shut}>
      <div className="studio-section">
        <p className="nav-label">{t('studio.outline')}</p>
        <ol className="outline-list">
          {props.blocks.map((b, i) => (
            <li key={`${b.name}-${i}`}>
              <button type="button" className="outline-item" aria-current={props.picked === b.name ? 'true' : undefined} onClick={() => props.onPick(b.name)}>
                <span className="outline-kind">{b.kind}</span>
                <span className="outline-label ellipsis">{b.label}</span>
                <span className="outline-width" title={t('studio.width')}>
                  {t(`studio.width.${b.width}` as MessageKey)}
                </span>
              </button>
            </li>
          ))}
        </ol>
      </div>
      {props.canAsk && (
        <div className="studio-section">
          <p className="nav-label">{t('studio.elements')}</p>
          <div className="palette-grid">
            {ELEMENTS.map((el) => (
              <button key={el.id} type="button" className="palette-tile" onClick={() => props.onPrepare(t(el.prompt))}>
                <Icon icon={el.icon} />
                <span>{t(el.label)}</span>
              </button>
            ))}
          </div>
          <p className="muted small">{t('studio.elementsHint')}</p>
          <button type="button" className="btn btn-small" onClick={() => setLibrary(true)}>
            {t('lib.open')}
          </button>
          {library && <BlockLibrary onPrepare={props.onPrepare} onClose={() => setLibrary(false)} />}
        </div>
      )}
      </div>
    </aside>
  );
}
