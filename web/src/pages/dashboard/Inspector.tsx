import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, useId } from 'react';
import { ArrowDown, ArrowUp, Check, ChevronDown, Copy, MousePointerClick, PanelRightClose, Sparkles, Trash2, X } from 'lucide-react';
import { useMedia } from '../../shell';
import type { TouchEdit } from '../../api';
import { t, type MessageKey } from '../../i18n';
import { Icon, Popover, useDialogFocus } from '../../ui';
import { WIDTHS, type OutlineBlock } from './outline';
import { DescriptionField } from './ReadingPanel';
import { MEDIA } from '../../breakpoints';

/** The panels of the side panel: one is open at a time. */
export type Panel = 'block' | 'look' | 'assistant' | 'selection' | 'comments' | 'share' | 'versions' | 'assumptions' | 'reading' | 'page';

export interface PanelTab {
  id: Panel;
  label: string;
  count?: number;
}

/** The panels this person has on this page now: the studio's while editing, the others while reading. */
export function inspectorPanels(o: {
  studio: boolean;
  assistant: boolean;
  archived: boolean;
  canEdit: boolean;
  assumptions: number;
  reading: boolean;
  comments?: number;
  /** A page made outside the platform: nothing to select in it; its files have a panel of their own. */
  outside?: { files: boolean };
}): PanelTab[] {
  return [
    ...(o.studio
      ? [
          { id: 'block' as const, label: t('studio.props') },
          { id: 'look' as const, label: t('look.button') },
        ]
      : []),
    ...(o.assistant && !o.archived ? [{ id: 'assistant' as const, label: t('chat.title') }] : []),
    ...(o.studio || o.outside ? [] : [{ id: 'selection' as const, label: t('sel.title') }]),
    ...(o.outside?.files ? [{ id: 'page' as const, label: t('page.panel') }] : []),
    // Comments on the blocks, with the threads still open.
    ...(o.comments !== undefined ? [{ id: 'comments' as const, label: t('cm.title'), ...(o.comments ? { count: o.comments } : {}) }] : []),
    ...(o.reading ? [{ id: 'reading' as const, label: t('read.title') }] : []),
    ...(o.canEdit && !o.archived && !o.studio ? [{ id: 'share' as const, label: t('share.button') }] : []),
    ...(o.canEdit ? [{ id: 'versions' as const, label: t('hist.title') }] : []),
    ...(o.assumptions ? [{ id: 'assumptions' as const, label: t('insp.assumptions'), count: o.assumptions }] : []),
  ];
}

/**
 * The one side panel next to the dashboard, with a tab per panel. Once opened,
 * the assistant stays alive behind the other panels (chat), so a running
 * answer is not cut; children is the body of any other panel open.
 */
export function Inspector(props: {
  panels: PanelTab[];
  shown: Panel | null;
  studio: boolean;
  onShow: (panel: Panel | null) => void;
  chat: ReactNode;
  children: ReactNode;
}) {
  // Ids of its tabs and panels, this page's own: two dashboards open in two tabs do not share them.
  const uid = useId();
  const { shown, onShow } = props;
  // On a phone the panel is a sheet from the bottom: it closes with an X, not a side panel's glyph.
  const sheet = useMedia(MEDIA.phone);
  // Below 1024 px, reading, the panel covers the page with a scrim: it is a dialog then, which keeps the focus
  // until it closes and gives it back to the button that opened it.
  const covers = useMedia(MEDIA.covered) && !props.studio && Boolean(shown);
  const aside = useRef<HTMLElement>(null);
  useDialogFocus(aside, covers);
  // Escape closes it, docked or not, unless something inside used the key (a thread being written, a menu).
  useEffect(() => {
    if (!shown) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (!covers && !aside.current?.contains(document.activeElement)) return;
      onShow(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [shown, covers, onShow]);
  // The tabs as a tab list is used: only the selected one in the Tab order, the arrows move between them.
  const onTabsKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const ids = props.panels.map((p) => p.id);
    const at = ids.indexOf(shown ?? ids[0]!);
    const next = e.key === 'ArrowRight' ? at + 1 : e.key === 'ArrowLeft' ? at - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? ids.length - 1 : null;
    if (next === null || !ids.length) return;
    e.preventDefault();
    const id = ids[(next + ids.length) % ids.length]!;
    onShow(id);
    requestAnimationFrame(() => document.getElementById(`${uid}-insp-tab-${id}`)?.focus());
  };
  return (
    <>
      {shown && <div className="inspector-scrim" onClick={() => onShow(null)} aria-hidden="true" />}
      {(shown || props.chat) && (
        <aside
          ref={aside}
          className="inspector"
          aria-label={t('insp.label')}
          hidden={!shown}
          {...(covers ? { role: 'dialog', 'aria-modal': true } : {})}
        >
          <div className="inspector-head">
            <InspectorTabs ids={uid} panels={props.panels} shown={shown} onShow={onShow} onKeyDown={onTabsKey} />
            <button type="button" className="btn btn-icon btn-ghost" onClick={() => onShow(null)} aria-label={t('insp.close')} title={t('insp.close')}>
              <Icon icon={sheet ? X : PanelRightClose} />
            </button>
          </div>
          {props.chat && (
            <div className="inspector-body chat-body" role="tabpanel" id={`${uid}-insp-assistant`} aria-labelledby={`${uid}-insp-tab-assistant`} hidden={shown !== 'assistant'}>
              {props.chat}
            </div>
          )}
          {shown && shown !== 'assistant' && (
            <div className="inspector-body" role="tabpanel" id={`${uid}-insp-${shown}`} aria-labelledby={`${uid}-insp-tab-${shown}`}>
              {props.children}
            </div>
          )}
        </aside>
      )}
    </>
  );
}

/**
 * The panels' tabs, in one row. Those that do not fit go into a «More» menu at its end, so none is past an edge
 * without a sign: the open one always stays in the row, and one chosen from the menu comes into it. The widths come
 * from a hidden copy of every tab, so the row is worked out before it is drawn, and again when its room changes.
 */
function InspectorTabs(props: {
  /** The prefix of the inspector's ids. */
  ids: string;
  panels: PanelTab[];
  shown: Panel | null;
  onShow: (panel: Panel) => void;
  onKeyDown: (e: ReactKeyboardEvent<HTMLDivElement>) => void;
}) {
  const { panels, shown, onShow } = props;
  const row = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLDivElement>(null);
  // The panels in the row; null: all of them.
  const [inRow, setInRow] = useState<Panel[] | null>(null);
  const key = panels.map((p) => `${p.id}:${p.label}:${p.count ?? ''}`).join('|');

  useLayoutEffect(() => {
    const room = row.current;
    const copies = measure.current;
    if (!room || !copies) return;
    const place = () => {
      const widths = Array.from(copies.children, (c) => (c as HTMLElement).offsetWidth);
      const more = widths.pop() ?? 0;
      const gap = parseFloat(getComputedStyle(copies).columnGap) || 0;
      const width = room.clientWidth;
      if (widths.reduce((a, b) => a + b, 0) + gap * (widths.length - 1) <= width) return setInRow(null);
      // The open one first, then the others in their order, while they fit beside «More».
      const open = panels.findIndex((p) => p.id === shown);
      const all = panels.map((_, i) => i);
      const order = open > 0 ? [open, ...all.filter((i) => i !== open)] : all;
      const keep = new Set<number>();
      let used = more;
      for (const i of order) {
        const w = widths[i]! + gap;
        if (keep.size && used + w > width) break;
        keep.add(i);
        used += w;
      }
      const next = panels.filter((_, i) => keep.has(i)).map((p) => p.id);
      setInRow((was) => (was && was.join() === next.join() ? was : next));
    };
    place();
    const watch = new ResizeObserver(place);
    watch.observe(room);
    watch.observe(copies);
    return () => watch.disconnect();
    // key stands for panels: their ids, names and counts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, shown]);

  const visible = inRow ? panels.filter((p) => inRow.includes(p.id)) : panels;
  const hidden = inRow ? panels.filter((p) => !inRow.includes(p.id)) : [];
  const hiddenCount = hidden.reduce((n, p) => n + (p.count ?? 0), 0);
  const label = (p: PanelTab) => (
    <>
      {p.label}
      {p.count ? <span className="count">{p.count}</span> : null}
    </>
  );
  const moreLabel = (
    <>
      {t('insp.more')}
      {hiddenCount ? <span className="count">{hiddenCount}</span> : null}
      <Icon icon={ChevronDown} />
    </>
  );

  return (
    <div className="insp-tabs" ref={row}>
      <div className="tabs inspector-tabs" role="tablist" aria-label={t('insp.label')} onKeyDown={props.onKeyDown}>
        {visible.map((p) => (
          <button
            key={p.id}
            type="button"
            role="tab"
            id={`${props.ids}-insp-tab-${p.id}`}
            aria-selected={shown === p.id}
            aria-controls={`${props.ids}-insp-${p.id}`}
            tabIndex={shown === p.id ? 0 : -1}
            onClick={() => onShow(p.id)}
          >
            {label(p)}
          </button>
        ))}
      </div>
      {hidden.length > 0 && (
        <Popover className="insp-more" title={t('insp.moreLabel')} ariaLabel={t('insp.moreLabel')} align="end" label={moreLabel}>
          {(close) =>
            hidden.map((p) => (
              <button
                key={p.id}
                type="button"
                role="menuitem"
                className="menu-item"
                onClick={() => {
                  close();
                  onShow(p.id);
                  requestAnimationFrame(() => document.getElementById(`${props.ids}-insp-tab-${p.id}`)?.focus());
                }}
              >
                <span>{p.label}</span>
                {p.count ? <span className="count menu-hint">{p.count}</span> : null}
              </button>
            ))
          }
        </Popover>
      )}
      {/* Every tab and «More» as they would be drawn, out of sight: their widths say what fits. */}
      <div className="tabs inspector-tabs insp-measure" ref={measure} aria-hidden="true" inert>
        {panels.map((p) => (
          <button key={p.id} type="button" tabIndex={-1}>
            {label(p)}
          </button>
        ))}
        <button type="button" tabIndex={-1} className="insp-more">
          {moreLabel}
        </button>
      </div>
    </div>
  );
}

/** A panel with nothing to show yet: what it is for, and a way to start. */
export function InspectorEmpty({ children }: { children: ReactNode }) {
  return (
    <div className="inspector-empty">
      <Icon icon={MousePointerClick} />
      {children}
    </div>
  );
}

/** What the assistant assumed in the draft, each to be marked as checked. */
export function AssumptionsBody(props: { assumptions: string[]; busy: boolean; onChecked: (keep: string[]) => void }) {
  const { assumptions } = props;
  return (
    <>
      <p className="muted small">{t('assume.intro')}</p>
      <ul className="assume-list">
        {assumptions.map((a, i) => (
          <li key={i}>
            <span>{a}</span>
            <button type="button" className="btn btn-small" disabled={props.busy} onClick={() => props.onChecked(assumptions.filter((x) => x !== a))}>
              <Icon icon={Check} />
              {t('assume.checked')}
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

/** The picked block in the studio: its width, its place, a copy, removing it, or asking for more. */
export function BlockProperties(props: {
  block: OutlineBlock;
  index: number;
  blocks: OutlineBlock[];
  busy: boolean;
  canAsk: boolean;
  onEdit: (edit: TouchEdit) => void;
  onAsk: () => void;
  /** The settings of its components, when it has any. */
  children?: ReactNode;
}) {
  const { block, index, blocks, busy } = props;
  const before = blocks[index - 1];
  const after = blocks[index + 1];
  return (
    <div className="block-props stack">
      <div className="stack-tight">
        <span className="muted small">{block.kind}</span>
        <strong className="block-props-title">{block.label}</strong>
        <code className="muted small">{block.name}</code>
      </div>
      <div className="prop">
        <span className="prop-label">{t('studio.width')}</span>
        <div className="seg prop-widths" role="radiogroup" aria-label={t('studio.width')}>
          {WIDTHS.map((w) => (
            <button
              key={w}
              type="button"
              role="radio"
              aria-checked={block.width === w}
              disabled={busy}
              onClick={() => block.width !== w && props.onEdit({ op: 'width', block: block.name, width: w })}
            >
              {t(`studio.width.${w}` as MessageKey)}
            </button>
          ))}
        </div>
      </div>
      <div className="prop">
        <span className="prop-label">{t('studio.position')}</span>
        <div className="row">
          <button
            type="button"
            className="btn btn-small"
            disabled={busy || !before}
            onClick={() => before && props.onEdit({ op: 'move', block: block.name, target: before.name, place: 'before' })}
          >
            <Icon icon={ArrowUp} />
            {t('studio.up')}
          </button>
          <button
            type="button"
            className="btn btn-small"
            disabled={busy || !after}
            onClick={() => after && props.onEdit({ op: 'move', block: block.name, target: after.name, place: 'after' })}
          >
            <Icon icon={ArrowDown} />
            {t('studio.down')}
          </button>
        </div>
      </div>
      <div className="prop">
        <span className="prop-label">{t('studio.block')}</span>
        <div className="row">
          <button type="button" className="btn btn-small" disabled={busy} onClick={() => props.onEdit({ op: 'duplicate', block: block.name })}>
            <Icon icon={Copy} />
            {t('studio.duplicate')}
          </button>
          <button type="button" className="btn btn-small btn-danger" disabled={busy} onClick={() => props.onEdit({ op: 'remove', block: block.name })}>
            <Icon icon={Trash2} />
            {t('studio.remove')}
          </button>
        </div>
      </div>
      <div className="prop">
        <DescriptionField block={block.name} value={block.description} busy={busy} onSave={(text) => props.onEdit({ op: 'describe', block: block.name, text })} />
      </div>
      {props.children}
      {props.canAsk && (
        <button type="button" className="btn btn-ai" onClick={props.onAsk}>
          <Icon icon={Sparkles} />
          {t('studio.ask')}
        </button>
      )}
      <p className="muted small">{t('studio.textHint')}</p>
    </div>
  );
}
