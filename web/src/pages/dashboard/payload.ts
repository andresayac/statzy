import { useMemo, useRef } from 'react';
import type { DashboardData, DesignSystemInfo, DesignTokens, Look } from '../../api';
import type { RenderMessage } from '../../../../src/shared/frame-protocol';
import { currentLanguage } from '../../i18n';

/** What the page sends the frame to draw: the shared render message (src/shared/frame-protocol.ts), with the web app's types for its data and look. */
export type FramePayload = Omit<RenderMessage, 'type' | 'data' | 'filters' | 'look' | 'design'> & {
  data: DashboardData['data'];
  filters: DashboardData['filters'];
  /** Format, accent and density of the page. */
  look?: Look;
  /** Tokens of the design system it is drawn with; left out: the platform's look. */
  design?: DesignTokens;
};

/** What a page needs to be drawn: a dashboard, or what a share link shows of one. */
export interface FramePage {
  frame_html: string;
  locale: string;
  currency: string;
  doc: { look?: Look };
  /** The design system it is drawn with; null or left out: the platform's look. */
  design?: DesignSystemInfo | null;
  /** The images its page shows, as data: addresses by their id. */
  assets?: Record<string, string> | undefined;
}

/** Data for the page, with the tab and the version it was read for. */
export type PageData = DashboardData & { tab?: string | undefined; version?: string | undefined };

/** What the frame draws while a dashboard's first data loads: its blocks, without numbers. */
export function skeletonPayload(dash: FramePage, theme: 'light' | 'dark', tab?: string): FramePayload {
  return {
    html: dash.frame_html,
    data: {},
    filters: {},
    theme,
    locale: dash.locale,
    language: currentLanguage(),
    ...(tab ? { tab } : {}),
    ...(dash.doc.look ? { look: dash.doc.look } : {}),
    ...(dash.design ? { design: dash.design.tokens } : {}),
    ...(dash.assets && Object.keys(dash.assets).length ? { assets: dash.assets } : {}),
    currency: dash.currency,
    skeleton: true,
  };
}

/**
 * What the frame is asked to draw. Each new payload rebuilds the page and every
 * chart in the frame (and forgets how a table was sorted), so a new one is made
 * only when what is drawn changes: the page, its data, the theme, the marked
 * blocks. Waiting for data, or a reload that brings the same page or the same
 * figures (a live page reads its data every few seconds), sends nothing.
 * Data read for another version than the page on screen is not drawn with it:
 * the frame keeps what it has until the matching data comes.
 */
export function useFramePayload(
  page: FramePage | null,
  data: PageData | null,
  o: {
    theme: 'light' | 'dark';
    loading: boolean;
    tab?: string | undefined;
    version?: string | undefined;
    rev?: number | undefined;
    highlight?: string[] | undefined;
    /** What the person may change (the page's "edits"), when they may. */
    edits?: Record<string, { key: string[]; columns: string[] }> | undefined;
    /** The page's what-if parameters as the viewer set them: drawn over the data on screen, never read from the server. */
    parameters?: Record<string, number> | undefined;
  },
): FramePayload | null {
  // The page by what is drawn of it, not by the object: a page read again unchanged makes no new payload.
  const hasPage = page !== null;
  const html = page?.frame_html ?? '';
  const locale = page?.locale ?? '';
  const currency = page?.currency ?? '';
  const lookKey = page?.doc.look ? JSON.stringify(page.doc.look) : '';
  const designKey = page?.design ? JSON.stringify(page.design.tokens) : '';
  const fresh = data && (o.version === undefined || data.version === o.version) ? data : null;
  // Data read again with the same figures is the data drawn: the frame keeps how a table was sorted, searched or
  // opened, and which lines a legend hid. Compared once per read, not per drawing of this page.
  const freshKey = useMemo(() => (fresh ? JSON.stringify([fresh.data, fresh.filters, fresh.tab ?? null, fresh.events ?? null]) : ''), [fresh]);
  const same = useRef<{ key: string; data: PageData } | null>(null);
  if (fresh && same.current?.key !== freshKey) same.current = { key: freshKey, data: fresh };
  const current = fresh ? (same.current?.data ?? fresh) : null;
  const highlightKey = (o.highlight ?? []).join('\n');
  const { theme, tab, rev } = o;
  // Only what a cell needs: the columns that name a row and the ones that change.
  const editsKey =
    o.edits && Object.keys(o.edits).length ? JSON.stringify(Object.fromEntries(Object.entries(o.edits).map(([n, e]) => [n, { key: e.key, columns: e.columns }]))) : '';
  const parametersKey = o.parameters && Object.keys(o.parameters).length ? JSON.stringify(o.parameters) : '';
  // Images by their ids, which name their content (a hash): the same ids are the same images, so a page read again draws nothing new.
  const assetsKey = Object.keys(page?.assets ?? {})
    .sort()
    .join(',');
  const assetsRef = useRef<Record<string, string> | undefined>(undefined);
  if (assetsKey !== Object.keys(assetsRef.current ?? {}).sort().join(',')) assetsRef.current = page?.assets;
  const language = currentLanguage();
  const drawn = useMemo<FramePayload | null>(() => {
    if (!hasPage || !current) return null;
    const look = lookKey ? (JSON.parse(lookKey) as Look) : undefined;
    const highlight = highlightKey ? highlightKey.split('\n') : [];
    return {
      html,
      data: current.data,
      filters: parametersKey ? { ...current.filters, ...(JSON.parse(parametersKey) as Record<string, number>) } : current.filters,
      theme,
      locale,
      language,
      ...(current.tab ? { tab: current.tab } : {}),
      ...(highlight.length ? { highlight } : {}),
      ...(look ? { look } : {}),
      ...(designKey ? { design: JSON.parse(designKey) as DesignTokens } : {}),
      ...(assetsKey && assetsRef.current ? { assets: assetsRef.current } : {}),
      ...(current.events?.length ? { events: current.events } : {}),
      currency,
      ...(rev !== undefined ? { rev } : {}),
      ...(editsKey ? { edits: JSON.parse(editsKey) as FramePayload['edits'] } : {}),
    };
  }, [hasPage, html, locale, language, currency, lookKey, designKey, current, theme, highlightKey, rev, editsKey, parametersKey, assetsKey]);
  const waiting = !data && o.loading;
  const skeleton = useMemo<FramePayload | null>(() => {
    if (!hasPage || !waiting) return null;
    const look = lookKey ? (JSON.parse(lookKey) as Look) : undefined;
    const design = designKey ? { id: '', name: '', tokens: JSON.parse(designKey) as DesignTokens } : null;
    return skeletonPayload({ frame_html: html, locale, currency, doc: look ? { look } : {}, design, assets: assetsRef.current }, theme, tab);
    // A new language draws the pages again, so the placeholders' words follow without it here. The images are
    // read through their ids (assetsKey): the ref holds the ones those ids name.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasPage, html, locale, currency, lookKey, designKey, theme, tab, waiting, assetsKey]);
  const last = useRef<FramePayload | null>(null);
  if (drawn) last.current = drawn;
  return drawn ?? (data ? last.current : skeleton);
}

/** An entry of a record the page wrote (its data sources, its detail lists), by its own name only. */
export function own<T>(record: Record<string, T> | undefined, key: string): T | undefined {
  return record && Object.hasOwn(record, key) ? record[key] : undefined;
}

/** The frame's wrapper: placeholders while the first data loads, the page softened while new data comes. */
export function frameWrapClass(loading: boolean, hasData: boolean): string {
  if (loading) return hasData ? 'frame-wrap is-refreshing' : 'frame-wrap is-waiting';
  return hasData ? 'frame-wrap' : 'frame-wrap is-empty';
}
