import { ChartColumn, ChartLine, ChevronDown, ChevronUp, Hash, Table2, Type, type LucideIcon } from 'lucide-react';
import { useState, useId } from 'react';
import type { FrameComponents } from '../../api';
import { BlockLibrary, type BlockInsert } from './BlockLibrary';
import { t, type MessageKey } from '../../i18n';
import { Icon } from '../../ui';
import type { OutlineBlock } from './outline';
import { TextBlockDialog } from './TextBlockDialog';

/** What the palette offers: a component opens the library on it; text opens a box to write it in. */
const ELEMENTS: { id: string; icon: LucideIcon; label: MessageKey; tag?: string }[] = [
  { id: 'kpi', icon: Hash, label: 'studio.el.kpi', tag: 'pt-kpi' },
  { id: 'bar', icon: ChartColumn, label: 'studio.el.bar', tag: 'pt-bar-chart' },
  { id: 'line', icon: ChartLine, label: 'studio.el.line', tag: 'pt-line-chart' },
  { id: 'table', icon: Table2, label: 'studio.el.table', tag: 'pt-table' },
  { id: 'text', icon: Type, label: 'studio.el.text' },
];

/** The studio's left side while editing: the blocks of the tab on screen, and the palette that adds one. */
export function StudioOutline(props: {
  blocks: OutlineBlock[];
  picked: string | null;
  onPick: (block: string) => void;
  /** The assistant is on: a component can be asked for instead of added by hand. */
  canAsk: boolean;
  /** Opens the assistant with a request ready to finish and send. */
  onPrepare: (text: string) => void;
  /** Adds a block by hand: after the one picked, or last. */
  onInsert: (insert: BlockInsert) => void;
  /** The page's data sources and every block's name (of all its tabs), for a new block to read and to be named. */
  sources: Record<string, { dataset: string }>;
  names: string[];
  plugins: string[];
  components?: FrameComponents | null | undefined;
  locale: string;
  /** No room for a column of its own: it folds above the canvas, closed until opened. */
  folds?: boolean | undefined;
}) {
  const uid = useId();
  const [open, setOpen] = useState(false);
  /** The library, open on a component (a tile's) or on the first. */
  const [library, setLibrary] = useState<{ start?: string } | null>(null);
  const [writing, setWriting] = useState(false);
  const shut = Boolean(props.folds) && !open;
  const tile = (el: (typeof ELEMENTS)[number]) => {
    if (el.tag) {
      setLibrary({ start: el.tag });
      return;
    }
    setWriting(true);
  };
  return (
    <aside className={`studio-outline${props.folds ? ' folds' : ''}`} aria-label={t('studio.outline')}>
      {props.folds && (
        <button type="button" className="studio-fold" aria-expanded={open} aria-controls={`${uid}-studio-outline-body`} onClick={() => setOpen((o) => !o)}>
          <Icon icon={open ? ChevronUp : ChevronDown} />
          <span>{t('studio.outlineCount', { n: props.blocks.length })}</span>
        </button>
      )}
      <div id={`${uid}-studio-outline-body`} className="studio-outline-body" hidden={shut}>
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
        <div className="studio-section">
          <p className="nav-label">{t('studio.elements')}</p>
          <div className="block-palette">
            {ELEMENTS.map((el) => (
              <button key={el.id} type="button" className="block-tile" onClick={() => tile(el)}>
                <Icon icon={el.icon} />
                <span>{t(el.label)}</span>
              </button>
            ))}
          </div>
          <p className="muted small">{t('studio.elementsHint')}</p>
          <button type="button" className="btn btn-small" onClick={() => setLibrary({})}>
            {t('lib.open')}
          </button>
          {writing && <TextBlockDialog names={props.names} onInsert={props.onInsert} onClose={() => setWriting(false)} />}
          {library && (
            <BlockLibrary
              start={library.start}
              sources={props.sources}
              blocks={props.names}
              plugins={props.plugins}
              components={props.components}
              locale={props.locale}
              canAsk={props.canAsk}
              onPrepare={props.onPrepare}
              onInsert={props.onInsert}
              onClose={() => setLibrary(null)}
            />
          )}
        </div>
      </div>
    </aside>
  );
}
