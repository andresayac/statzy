import { useEffect, useRef, useState } from 'react';
import { Maximize, Minimize, X } from 'lucide-react';
import { t } from '../../i18n';
import { Icon } from '../../ui';

/**
 * A dashboard on a wall screen (?present=1): nothing of the app around it,
 * its title, a clock and how fresh its data is on one line; the screen kept
 * awake; the data read again every few minutes (through the server's cache,
 * so never more often than it keeps it); and, if asked, its tabs or several
 * dashboards one after another.
 *
 *   present=1        the mode
 *   refresh=N        minutes between reads of the data (1 to 240, 5 by default)
 *   rotate=tabs      the page's tabs one after another
 *   rotate=a,b,c     these dashboards one after another, by name (the app only)
 *   every=N          seconds on each tab or dashboard (10 to 3600, 30 by default)
 */
export const PRESENT_KEYS = ['present', 'refresh', 'rotate', 'every'] as const;
export interface PresentOptions {
  refreshMinutes: number;
  rotateTabs: boolean;
  list: string[];
  everySeconds: number;
}

const clamp = (value: string | null, min: number, max: number, fallback: number) => {
  const n = Number(value);
  return value && Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
};

/** The presentation's own part of an address, kept when the page writes its filters there. */
export function presentParams(query: URLSearchParams): [string, string][] {
  return PRESENT_KEYS.flatMap((k) => (query.has(k) ? [[k, query.get(k)!] as [string, string]] : []));
}

/** The presentation an address asks for; null when it asks for none. */
export function presentOptions(query: URLSearchParams): PresentOptions | null {
  if (query.get('present') !== '1') return null;
  return {
    refreshMinutes: clamp(query.get('refresh'), 1, 240, 5),
    rotateTabs: query.get('rotate') === 'tabs',
    list: (query.get('rotate') === 'tabs' ? '' : (query.get('rotate') ?? ''))
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 20),
    everySeconds: clamp(query.get('every'), 10, 3600, 30),
  };
}

/** The address of a dashboard presented with these options. */
export function presentAddress(base: string, o: { refreshMinutes: number; rotateTabs: boolean; everySeconds: number; list?: string[] }): string {
  const q = new URLSearchParams({ present: '1', refresh: String(o.refreshMinutes) });
  if (o.rotateTabs) q.set('rotate', 'tabs');
  else if (o.list?.length) q.set('rotate', o.list.join(','));
  if (o.rotateTabs || o.list?.length) q.set('every', String(o.everySeconds));
  return `${base}?${q.toString()}`;
}

type WakeLock = { release: () => Promise<void> };

/**
 * What presenting does while the page is on screen: marks the document (the
 * app's frame hides), keeps the screen awake, reads the data again, and moves
 * to the next tab or dashboard.
 */
export function usePresentation(
  o: PresentOptions | null,
  page: { tabs: { id: string }[]; activeTab: string | undefined; setTab: (id: string) => void; reread: () => void; next?: (() => void) | undefined },
) {
  const latest = useRef(page);
  latest.current = page;

  useEffect(() => {
    if (!o) return;
    document.documentElement.dataset['present'] = '';
    let lock: WakeLock | null = null;
    let gone = false;
    const nav = navigator as Navigator & { wakeLock?: { request: (kind: 'screen') => Promise<WakeLock> } };
    const awake = () => {
      if (gone || document.visibilityState !== 'visible' || !nav.wakeLock) return;
      nav.wakeLock.request('screen').then(
        (l) => {
          if (gone) void l.release();
          else lock = l;
        },
        () => undefined,
      );
    };
    awake();
    // The lock goes when the page is hidden: taken again when it shows.
    document.addEventListener('visibilitychange', awake);
    const reading = setInterval(() => latest.current.reread(), o.refreshMinutes * 60_000);
    return () => {
      gone = true;
      delete document.documentElement.dataset['present'];
      document.removeEventListener('visibilitychange', awake);
      clearInterval(reading);
      void lock?.release().catch(() => undefined);
    };
  }, [o]);

  useEffect(() => {
    if (!o || (!o.rotateTabs && !o.list.length)) return;
    const turn = setInterval(() => {
      const { tabs, activeTab, setTab, next } = latest.current;
      if (o.rotateTabs && tabs.length > 1) {
        const at = tabs.findIndex((x) => x.id === activeTab);
        // Past the last tab, the next dashboard of the list (if any), else the first tab again.
        if (at === tabs.length - 1 && next) next();
        else setTab(tabs[(at + 1) % tabs.length]!.id);
      } else next?.();
    }, o.everySeconds * 1000);
    return () => clearInterval(turn);
  }, [o]);
}

/** The line over a presented dashboard: its title, the time, how fresh the data is, full screen and a way out. */
export function PresentBar({ title, dataAsOf, locale, exit }: { title: string; dataAsOf: string; locale: string; exit?: string | undefined }) {
  const [now, setNow] = useState(() => new Date());
  const [full, setFull] = useState(() => Boolean(document.fullscreenElement));
  useEffect(() => {
    const tick = setInterval(() => setNow(new Date()), 15_000);
    const onFull = () => setFull(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFull);
    return () => {
      clearInterval(tick);
      document.removeEventListener('fullscreenchange', onFull);
    };
  }, []);
  const toggle = () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else void document.documentElement.requestFullscreen?.().catch(() => undefined);
  };
  return (
    <div className="present-bar" role="banner">
      <strong className="present-title ellipsis">{title}</strong>
      <span className="present-clock" aria-label={t('present.time')}>
        {new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(now)}
      </span>
      <span className="muted small present-fresh" role="status">
        {dataAsOf}
      </span>
      <span className="present-actions">
        <button type="button" className="btn btn-icon btn-ghost btn-small" onClick={toggle} aria-label={t(full ? 'present.exitFull' : 'present.full')} title={t(full ? 'present.exitFull' : 'present.full')}>
          <Icon icon={full ? Minimize : Maximize} />
        </button>
        {exit && (
          <a className="btn btn-icon btn-ghost btn-small" href={exit} aria-label={t('present.exit')} title={t('present.exit')}>
            <Icon icon={X} />
          </a>
        )}
      </span>
    </div>
  );
}
