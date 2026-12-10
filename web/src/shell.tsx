import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import {
  ChevronsUpDown,
  CircleHelp,
  Clock,
  Database,
  FileSpreadsheet,
  House,
  LayoutDashboard,
  LogOut,
  MessageSquare,
  Monitor,
  Moon,
  PanelLeft,
  Plug,
  Plus,
  ScanSearch,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Sun,
  UserPlus,
  WandSparkles,
  X,
  type LucideIcon,
} from 'lucide-react';
import { api, chat, type DashboardSummary, type Me } from './api';
import { StatzyMark } from './brand';
import { currentLanguage, LANGUAGES, pickLanguage, t, type Language, type MessageKey } from './i18n';
import { Link, navigate } from './router';
import type { ThemeChoice } from './theme';
import { Icon, initials, Popover, shortcutLabel, useDialogFocus } from './ui';
import { MEDIA } from './breakpoints';
import { fold } from './lib/text';
import { conversationHref } from './pages/chat/links';

/** What pages may ask of the frame around them. */
interface ShellApi {
  /**
   * Hides the menu while a page is a canvas (a dashboard) and wants the width, for the reason given ('reading',
   * 'editing'…); false gives the menu back as the person left it. The menu button still shows it on that page; a new
   * reason, or another page, hides it again.
   */
  setCompact(reason: string | false): void;
  /** The dashboards changed (published, created): the navigation counts again. */
  refreshLibrary(): void;
}

const ShellContext = createContext<ShellApi>({ setCompact: () => undefined, refreshLibrary: () => undefined });
export const useShell = () => useContext(ShellContext);

/** The top bar, for the workspace tabs: where they draw, and the search they open a new tab from. */
export interface TopBar {
  slot: HTMLElement | null;
  /** Opens the search; with newTab, what is picked opens in a tab of its own. */
  search(newTab: boolean): void;
}
export const TopBarContext = createContext<TopBar>({ slot: null, search: () => undefined });

/** How a part of the app looks in the navigation and on its tabs: its icon and its colour. */
export interface ModuleLook {
  icon: LucideIcon;
  hue: string;
}

export function moduleOf(path: string): ModuleLook {
  if (path.startsWith('/d/') || path.startsWith('/from/')) return { icon: LayoutDashboard, hue: 'var(--hue-dashboard)' };
  if (path === '/new') return { icon: WandSparkles, hue: 'var(--hue-create)' };
  if (path === '/assistant') return { icon: Sparkles, hue: 'var(--hue-create)' };
  if (path === '/analysis') return { icon: ScanSearch, hue: 'var(--hue-analysis)' };
  if (path === '/files') return { icon: FileSpreadsheet, hue: 'var(--hue-files)' };
  if (path === '/connect') return { icon: Plug, hue: 'var(--hue-connect)' };
  if (path === '/data' || path.startsWith('/data/')) return { icon: Database, hue: 'var(--hue-data)' };
  if (path === '/security') return { icon: ShieldCheck, hue: 'var(--hue-settings)' };
  if (path.startsWith('/admin')) return { icon: Settings, hue: 'var(--hue-settings)' };
  if (path !== '/') return { icon: CircleHelp, hue: 'var(--hue-settings)' };
  return { icon: House, hue: 'var(--hue-home)' };
}

/** An icon in its colour: the style carries the hue for the CSS. */
export const hueStyle = (hue: string) => ({ '--hue': hue }) as CSSProperties;

/*
 * What this browser keeps per team (the tabs, the dashboards opened lately) is
 * kept per person too: whoever signs in next on the same browser sees their own.
 */

let storageUser = '';

/** The person signed in, whose things the browser's storage holds now. */
export function setStorageUser(user: string) {
  storageUser = user;
}

/** A storage key for something kept per person and team. */
export const userKey = (prefix: string, team: string) => `${prefix}:${storageUser}:${team}`;

/**
 * Forgets what earlier versions kept per team only (it could be anyone's), and
 * on signing out, the creation wizard's drafts of this browser tab.
 */
export function forgetStoredWork(signingOut: boolean) {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i) ?? '';
      // Old keys: "recent:org/team", "workspace-tabs:org/team" (a team ref has no colon).
      if (/^(recent|workspace-tabs):[^:]+$/.test(key)) localStorage.removeItem(key);
    }
    if (signingOut) {
      for (let i = sessionStorage.length - 1; i >= 0; i--) {
        const key = sessionStorage.key(i) ?? '';
        if (key === 'create-wizard' || key.startsWith('create-wizard:')) sessionStorage.removeItem(key);
      }
    }
  } catch {
    // Storage blocked: there is nothing kept either.
  }
}

/*
 * Dashboards opened lately, per person and team. The server keeps them with the
 * account (they follow the person to every browser); this browser keeps a copy
 * to show at once, and adds a dashboard as soon as it opens.
 */

const RECENT_EVENT = 'recent-dashboards';
const recentKey = (team: string) => userKey('recent', team);

export interface RecentDashboard {
  name: string;
  title: string;
  at: string;
}

export function recentDashboards(team: string): RecentDashboard[] {
  try {
    const raw = JSON.parse(localStorage.getItem(recentKey(team)) ?? '[]') as unknown;
    return Array.isArray(raw)
      ? raw.filter((r): r is RecentDashboard => Boolean(r) && typeof r.name === 'string' && typeof r.title === 'string' && typeof r.at === 'string')
      : [];
  } catch {
    return [];
  }
}

export function rememberDashboard(team: string, name: string, title: string) {
  const list = [{ name, title, at: new Date().toISOString() }, ...recentDashboards(team).filter((r) => r.name !== name)].slice(0, 8);
  try {
    localStorage.setItem(recentKey(team), JSON.stringify(list));
  } catch {
    // Storage blocked: nothing is remembered.
  }
  window.dispatchEvent(new Event(RECENT_EVENT));
}

export function forgetDashboard(team: string, name: string) {
  try {
    localStorage.setItem(recentKey(team), JSON.stringify(recentDashboards(team).filter((r) => r.name !== name)));
  } catch {
    // Storage blocked.
  }
  window.dispatchEvent(new Event(RECENT_EVENT));
}

function useRecent(team: string | null): RecentDashboard[] {
  const [list, setList] = useState<RecentDashboard[]>(() => (team ? recentDashboards(team) : []));
  useEffect(() => {
    const read = () => setList(team ? recentDashboards(team) : []);
    read();
    window.addEventListener(RECENT_EVENT, read);
    let live = true;
    // The account's list: what was opened in another browser shows here too.
    if (team) {
      api.recentDashboards().then(
        (r) => {
          if (!live) return;
          try {
            localStorage.setItem(recentKey(team), JSON.stringify(r.dashboards));
          } catch {
            // Storage blocked: the list still shows.
          }
          setList(r.dashboards);
        },
        () => undefined,
      );
    }
    return () => {
      live = false;
      window.removeEventListener(RECENT_EVENT, read);
    };
  }, [team]);
  return list;
}

/** Colour of an area, the same everywhere: the chart palette in order of the area list. */
const AREA_HUES = [1, 3, 4, 5, 6, 7];

export function areaColor(index: number): string {
  // The palette without its orange (2) and red (8): those read as warnings, and an area is not one.
  return `var(--chart-${AREA_HUES[index % AREA_HUES.length]})`;
}

/** Every dashboard the person can open in the active team: theirs and the team's. */
export async function loadLibrary(): Promise<DashboardSummary[]> {
  const [mine, team, shared] = await Promise.all([api.dashboards('mine', ''), api.dashboards('team', ''), api.dashboards('shared', '')]);
  const all = new Map<string, DashboardSummary>();
  for (const d of [...mine.dashboards, ...team.dashboards, ...shared.dashboards]) all.set(d.name, d);
  return [...all.values()];
}

/** The areas of the active team that have dashboards, in name order, with how many. */
export function areasOf(list: DashboardSummary[]): { id: string; name: string; count: number }[] {
  const map = new Map<string, { id: string; name: string; count: number }>();
  for (const d of list) {
    if (!d.area) continue;
    const a = map.get(d.area.id) ?? { id: d.area.id, name: d.area.name, count: 0 };
    a.count += 1;
    map.set(d.area.id, a);
  }
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Kept in this browser: 'closed' when the person hid the menu; shown otherwise. */
const NAV_KEY = 'nav';
/**
 * From this size the menu sits beside the page; below it (phones, upright or on
 * their side) there is no room, and it opens over the page. The same as the
 * phone rule in styles.css.
 */
const BESIDE_QUERY = MEDIA.menuBeside;
/**
 * Up to this width the studio has no room for its three columns: the outline folds
 * above the canvas and the picked block's properties float over it, on the right
 * (styles.css, the same width).
 */
export const STUDIO_NARROW = MEDIA.studioNarrow;

/** Whether a media query matches now, following it as the window changes. */
export function useMedia(query: string): boolean {
  const [on, setOn] = useState(() => typeof matchMedia === 'function' && matchMedia(query).matches);
  useEffect(() => {
    const mq = matchMedia(query);
    const update = () => setOn(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, [query]);
  return on;
}

/** A key press typed into a field or an editable text, which a shortcut should leave alone. */
export function typing(e: KeyboardEvent): boolean {
  const el = e.target as HTMLElement | null;
  return Boolean(el && (el.isContentEditable || /^(input|textarea|select)$/i.test(el.tagName)));
}

export function Shell(props: {
  me: Me;
  team: Me['teams'][number] | null;
  canAdmin: boolean;
  path: string;
  area: string | null;
  theme: { choice: ThemeChoice; set: (c: ThemeChoice) => void };
  onSwitchTeam: (id: string) => void;
  onSignOut: () => void;
  children: ReactNode;
}) {
  const { me, team, canAdmin, path } = props;
  // The menu sits beside the page, shown or hidden as the person last left it (shown at first).
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(NAV_KEY) !== 'closed';
    } catch {
      return true;
    }
  });
  const beside = useMedia(BESIDE_QUERY);
  // A page that is a canvas (a dashboard, read or edited) hides it; the button still shows it there, for that page only.
  const [compact, setCompact] = useState<string | false>(false);
  const [compactOpen, setCompactOpen] = useState(false);
  // On a phone it opens over the page, and closes on choosing.
  const [phoneOpen, setPhoneOpen] = useState(false);
  const menuRef = useRef<HTMLElement>(null);
  // The button that shows the menu is in the top bar while it is hidden; the one that hides it, at the menu's top.
  const barButton = useRef<HTMLButtonElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  /** The search: closed, to go somewhere, or to open what is picked in a new tab. */
  const [palette, setPalette] = useState<false | 'go' | 'tab'>(false);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [library, setLibrary] = useState<DashboardSummary[]>([]);
  const [libraryKey, setLibraryKey] = useState(0);
  const [assistant, setAssistant] = useState(false);
  const recent = useRecent(team?.id ?? null);

  useEffect(() => {
    if (!team) return;
    let live = true;
    loadLibrary().then(
      (list) => live && setLibrary(list),
      () => live && setLibrary([]),
    );
    return () => {
      live = false;
    };
  }, [team, libraryKey]);

  useEffect(() => {
    if (!team) return;
    chat.status().then(
      (u) => setAssistant(u.enabled),
      () => setAssistant(false),
    );
  }, [team]);

  // Opening a dashboard (another one, or the same for another reason, as editing) hides the menu again.
  useEffect(() => {
    if (compact) setCompactOpen(false);
  }, [compact, path]);
  const shown = !beside ? phoneOpen : compact ? compactOpen : open;
  const over = !beside && phoneOpen;

  // The menu's buttons, and Ctrl+B (⌘B): show or hide it. Beside the page, the choice is remembered (not on a dashboard).
  const toggle = useCallback(() => {
    // The button pressed goes away with the change: the focus moves to the one that takes its place. So it does when
    // the menu closes around the focus.
    const at = document.activeElement;
    refocus.current = Boolean(at && (at === barButton.current || menuRef.current?.contains(at)));
    if (!beside) setPhoneOpen((v) => !v);
    else if (compact) setCompactOpen((v) => !v);
    else
      setOpen((v) => {
        try {
          localStorage.setItem(NAV_KEY, v ? 'closed' : 'open');
        } catch {
          // Storage blocked: the choice lasts for this visit.
        }
        return !v;
      });
  }, [beside, compact]);
  useEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    // On a phone the menu is a dialog over the page, which takes and gives back the focus itself.
    if (beside) (shown ? menuButton.current : barButton.current)?.focus();
  }, [shown, beside]);

  // Ctrl+K (⌘K) searches from anywhere; Ctrl+B (⌘B) shows or hides the menu.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      const key = e.key.toLowerCase();
      if (key === 'k') {
        e.preventDefault();
        setPalette((v) => (v ? false : 'go'));
      } else if (key === 'b' && !typing(e)) {
        e.preventDefault();
        toggle();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggle]);

  // Over the page (a phone), choosing a page closes the menu; so do Escape and a tap beside it.
  useEffect(() => setPhoneOpen(false), [path, props.area, beside]);
  useEffect(() => {
    if (!over) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setPhoneOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [over]);
  // Open over the page, the menu keeps the focus until it closes; then it goes back to where it was.
  useDialogFocus(menuRef, over);

  const shellApi = useMemo<ShellApi>(() => ({ setCompact, refreshLibrary: () => setLibraryKey((n) => n + 1) }), []);

  // After going to another page from the menu or the search, screen readers hear its name and the focus is on its
  // heading, not left on the link (or the menu button) far from the content. A click on a tab keeps its focus.
  const [arrived, setArrived] = useState('');
  const firstPath = useRef(true);
  useEffect(() => {
    if (firstPath.current) {
      firstPath.current = false;
      return;
    }
    const timer = setTimeout(() => {
      setArrived(document.title.replace(/ · [^·]*$/, ''));
      const from = document.activeElement;
      if (from && from !== document.body && !from.closest('.sidebar, .palette, .topbar-menu, .topbar-brand')) return;
      const heading = document.querySelector<HTMLElement>('.tab-page:not([hidden]) h1');
      if (!heading) return;
      if (!heading.hasAttribute('tabindex')) heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
    }, 400);
    return () => clearTimeout(timer);
  }, [path]);
  const topBar = useMemo<TopBar>(() => ({ slot, search: (newTab) => setPalette(newTab ? 'tab' : 'go') }), [slot]);

  const areas = areasOf(library);
  const known = new Set(library.map((d) => d.name));
  const recentShown = recent.filter((r) => library.length === 0 || known.has(r.name)).slice(0, 5);
  const onHome = path === '/';
  const section = path.startsWith('/admin') ? 'admin' : path.startsWith('/analysis') ? 'analysis' : path === '/new' || path === '/assistant' ? 'new' : path === '/connect' ? 'connect' : path === '/files' || path === '/data' || path.startsWith('/data/') ? 'data' : 'home';

  const nav = (
    <nav className="sidebar" id="app-menu" aria-label={t('nav.main')} ref={menuRef} inert={!shown} {...(over ? { role: 'dialog', 'aria-modal': true } : {})}>
      {/* The app's name heads the menu, at the height of the page's top bar, with the button that hides the menu. */}
      <div className="sidebar-brand">
        <Link href="/" className="brand-link">
          <StatzyMark className="brand-mark" />
          <span className="brand-name">{t('app.name')}</span>
        </Link>
        <button
          ref={menuButton}
          type="button"
          className="btn btn-ghost btn-icon sidebar-hide"
          onClick={toggle}
          aria-label={t('nav.hide')}
          title={`${t('nav.hide')} (${shortcutLabel('b')})`}
          aria-keyshortcuts="Control+B Meta+B"
        >
          <Icon icon={PanelLeft} />
        </button>
        <button data-autofocus type="button" className="btn btn-ghost btn-small btn-icon sidebar-close" onClick={() => setPhoneOpen(false)} aria-label={t('nav.menuClose')} title={t('nav.menuClose')}>
          <Icon icon={X} />
        </button>
      </div>
      {team && (
        <div className="sidebar-top">
          <Popover
            className="team-switch"
            align="start"
            label={
              <>
                <span className="team-mark" aria-hidden="true">
                  {initials(team.organization).slice(0, 1)}
                </span>
                <span className="team-names">
                  <span className="team-name ellipsis">{team.name}</span>
                  <span className="team-org ellipsis">{team.organization}</span>
                </span>
                {(me.teams.length > 1 || team.role === 'lead') && <Icon icon={ChevronsUpDown} className="team-chevron" />}
              </>
            }
          >
            {(close) => (
              <>
                <p className="menu-label">{t('nav.team')}</p>
                {me.teams.map((x) => (
                  <button
                    key={x.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={x.id === me.active_team}
                    className="menu-item"
                    onClick={() => {
                      close();
                      if (x.id !== me.active_team) props.onSwitchTeam(x.id);
                    }}
                  >
                    <span className="team-mark small" aria-hidden="true">
                      {initials(x.organization).slice(0, 1)}
                    </span>
                    <span className="stack-tight">
                      <span>{x.name}</span>
                      <span className="muted small">
                        {x.organization} · {t(`role.${x.role}` as MessageKey)}
                      </span>
                    </span>
                  </button>
                ))}
                {/* The current team's own settings, one click from its name, for its leads. */}
                {team.role === 'lead' && (
                  <>
                    <hr className="menu-sep" />
                    <Link href={`/admin/t/${team.id}`} role="menuitem" className="menu-item" onClick={() => close()}>
                      <Icon icon={Settings} />
                      {t('nav.teamSettings')}
                    </Link>
                    <Link href={`/admin/t/${team.id}?tab=members`} role="menuitem" className="menu-item" onClick={() => close()}>
                      <Icon icon={UserPlus} />
                      {t('nav.invite')}
                    </Link>
                  </>
                )}
              </>
            )}
          </Popover>
        </div>
      )}

      {team && assistant && (
        <Link href="/new" className="btn btn-primary sidebar-new" aria-current={section === 'new' ? 'page' : undefined}>
          <Icon icon={Plus} />
          {t('nav.new')}
        </Link>
      )}
      {/* Without the assistant a dashboard still starts from a template, and an admin can turn the assistant on. */}
      {team && !assistant && team.role !== 'viewer' && (
        <Popover
          className="btn btn-primary sidebar-new"
          align="start"
          label={
            <>
              <Icon icon={Plus} />
              {t('nav.new')}
            </>
          }
        >
          {(close) => (
            <>
              <Link href="/?scope=templates" role="menuitem" className="menu-item" onClick={() => close()}>
                <Icon icon={LayoutDashboard} />
                {t('nav.newFromTemplate')}
              </Link>
              {me.admin.organizations.some((o) => team.id.startsWith(`${o.id}/`)) && (
                <Link href={`/admin/o/${team.id.split('/')[0]}?tab=assistant`} role="menuitem" className="menu-item" onClick={() => close()}>
                  <Icon icon={Sparkles} />
                  {t('nav.newTurnOnAssistant')}
                </Link>
              )}
              <p className="menu-note">{t('nav.newNoAssistant')}</p>
            </>
          )}
        </Popover>
      )}

      {team && (
        <div className="nav-group">
          <NavLink href="/" look={moduleOf('/')} label={t('nav.home')} current={section === 'home' && onHome && !props.area} />
          <NavLink href="/analysis" look={moduleOf('/analysis')} label={t('nav.analysis')} current={section === 'analysis'} />
          {/* Where the data comes from, in one place for everyone in the team: datasets, connections and files. */}
          <NavLink href="/data" look={moduleOf('/data')} label={t('nav.data')} current={section === 'data'} />
        </div>
      )}

      {team && areas.length > 0 && (
        <div className="nav-group">
          <p className="nav-label">{t('nav.areas')}</p>
          {areas.map((a, i) => (
            <Link key={a.id} href={`/?area=${encodeURIComponent(a.id)}`} className="nav-item sub" aria-current={onHome && props.area === a.id ? 'page' : undefined}>
              <span className="area-dot" style={{ background: areaColor(i) }} aria-hidden="true" />
              <span className="nav-text ellipsis">{a.name}</span>
              <span className="count">{a.count}</span>
            </Link>
          ))}
        </div>
      )}

      {team && recentShown.length > 0 && (
        <div className="nav-group">
          <p className="nav-label">{t('nav.recent')}</p>
          {recentShown.map((r) => {
            const href = `/d/${encodeURIComponent(r.name)}`;
            return (
              <Link key={r.name} href={href} className="nav-item sub" aria-current={path === href ? 'page' : undefined}>
                <span className="nav-ico" aria-hidden="true">
                  <Icon icon={LayoutDashboard} />
                </span>
                <span className="nav-text ellipsis">{r.title}</span>
              </Link>
            );
          })}
        </div>
      )}

      {canAdmin && (
        <div className="sidebar-foot">
          {/* Settings open on the current team for its leads, the part they change most; the scope row there leads up. */}
          <NavLink href={team && team.role === 'lead' ? `/admin/t/${team.id}` : '/admin'} look={moduleOf('/admin')} label={t('nav.settings')} current={section === 'admin'} />
        </div>
      )}
    </nav>
  );

  // The person, at the end of the top bar: who is signed in, the theme, the language, signing out.
  const person = (
    <Popover
      className="person"
      align="end"
      title={me.user.name}
      // Named by its content: the initials are only seen, the name only read out.
      ariaLabel={null}
      label={
        <>
          <span className="avatar small" aria-hidden="true">
            {initials(me.user.name)}
          </span>
          <span className="sr-only">{me.user.name}</span>
        </>
      }
    >
          {(close) => (
            <>
              <div className="person-card">
                <span className="ellipsis">{me.user.name}</span>
                <span className="muted small ellipsis">{me.user.email}</span>
              </div>
              <hr className="menu-sep" />
              <p className="menu-label">{t('nav.theme')}</p>
              {(
                [
                  ['system', Monitor],
                  ['light', Sun],
                  ['dark', Moon],
                ] as const
              ).map(([c, glyph]) => (
                <button key={c} type="button" role="menuitemradio" aria-checked={props.theme.choice === c} className="menu-item" onClick={() => props.theme.set(c)}>
                  <Icon icon={glyph} />
                  {t(`nav.theme.${c}` as MessageKey)}
                </button>
              ))}
              <hr className="menu-sep" />
              <p className="menu-label">{t('nav.language')}</p>
              {(Object.keys(LANGUAGES) as Language[]).map((code) => (
                <button key={code} type="button" role="menuitemradio" aria-checked={currentLanguage() === code} className="menu-item" lang={code} onClick={() => void pickLanguage(code)}>
                  <span className="menu-code" aria-hidden="true">
                    {code.toUpperCase()}
                  </span>
                  {LANGUAGES[code]}
                </button>
              ))}
              <hr className="menu-sep" />
              <Link href="/security" role="menuitem" className="menu-item" onClick={() => close()}>
                <Icon icon={ShieldCheck} />
                {t('nav.security')}
              </Link>
              {team && (
                <Link
                  href="/connect"
                  role="menuitem"
                  className="menu-item"
                  onClick={() => {
                    close();
                  }}
                >
                  <Icon icon={Plug} />
                  {t('nav.connect')}
                </Link>
              )}
              <button
                type="button"
                role="menuitem"
                className="menu-item"
                onClick={() => {
                  close();
                  props.onSignOut();
                }}
              >
                <Icon icon={LogOut} />
                {t('nav.signOut')}
              </button>
            </>
          )}
    </Popover>
  );

  return (
    <ShellContext.Provider value={shellApi}>
      <TopBarContext.Provider value={topBar}>
        <div className="shell" data-menu={shown ? 'shown' : 'hidden'}>
          <a className="skip-link" href="#main">
            {t('nav.skip')}
          </a>
          <div className="sidebar-slot">{nav}</div>
          {over && <div className="drawer-scrim" onClick={() => setPhoneOpen(false)} aria-hidden="true" />}
          <div className="shell-body">
            <header className="topbar">
              {/* With the menu hidden, the app's mark stays where the menu put it, before the button that shows it. */}
              <Link href="/" className="topbar-brand" aria-label={t('app.name')} title={t('app.name')}>
                <StatzyMark className="brand-mark" />
              </Link>
              <button
                ref={barButton}
                type="button"
                className="btn btn-ghost btn-icon topbar-menu"
                onClick={toggle}
                aria-expanded={shown}
                aria-controls="app-menu"
                aria-label={t('nav.menu')}
                title={`${shown ? t('nav.hide') : t('nav.show')} (${shortcutLabel('b')})`}
                aria-keyshortcuts="Control+B Meta+B"
              >
                <Icon icon={PanelLeft} />
              </button>
              <span className="topbar-sep" aria-hidden="true" />
              <div className="topbar-tabs" ref={setSlot} />
              {team && (
                <button type="button" className="topbar-search" onClick={() => setPalette('go')} title={`${t('nav.search')} (${shortcutLabel('k')})`} aria-keyshortcuts="Control+K Meta+K">
                  <Icon icon={Search} />
                  <span className="topbar-search-text">{t('nav.search')}</span>
                  <span className="kbd topbar-search-text" aria-hidden="true">
                    {shortcutLabel('k')}
                  </span>
                </button>
              )}
              {person}
            </header>
            <main className="content" id="main" tabIndex={-1}>
              {props.children}
            </main>
            <div className="sr-only" aria-live="polite">
              {arrived}
            </div>
          </div>
          {palette && team && (
            <CommandPalette library={library} assistant={assistant} canAdmin={canAdmin} team={team} newTab={palette === 'tab'} onClose={() => setPalette(false)} />
          )}
        </div>
      </TopBarContext.Provider>
    </ShellContext.Provider>
  );
}

function NavLink(props: { href: string; look: ModuleLook; label: string; current: boolean }) {
  return (
    <Link href={props.href} className="nav-item" style={hueStyle(props.look.hue)} aria-current={props.current ? 'page' : undefined}>
      <span className="nav-ico" aria-hidden="true">
        <Icon icon={props.look.icon} />
      </span>
      <span className="nav-text">{props.label}</span>
    </Link>
  );
}

interface PaletteItem {
  key: string;
  label: string;
  hint?: string;
  icon: LucideIcon;
  hue: string;
  href: string;
  /** Other words it is found by. */
  keywords?: string;
}

/** Ctrl+K: jump to a dashboard or a page by typing part of its name. */
function CommandPalette(props: { library: DashboardSummary[]; assistant: boolean; canAdmin: boolean; team: Me['teams'][number]; newTab: boolean; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [at, setAt] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const { onClose } = props;
  // The search box takes the focus, Tab stays in the dialog, and closing it gives the focus back.
  useDialogFocus(box);

  const norm = fold;
  const needle = norm(q.trim());

  const page = (key: string, label: string, href: string, look = moduleOf(href)): PaletteItem => ({ key, label, icon: look.icon, hue: look.hue, href });
  const pages: PaletteItem[] = [
    page('home', t('nav.home'), '/'),
    ...(props.assistant ? [page('new', t('nav.new'), '/new')] : []),
    page('analysis', t('nav.analysis'), '/analysis'),
    // What is typed is the question, asked in Analysis.
    ...(props.assistant && q.trim() ? [page('ask', t('palette.ask'), `/analysis?q=${encodeURIComponent(q.trim())}`, { icon: Sparkles, hue: 'var(--hue-create)' })] : []),
    ...(props.canAdmin ? [page('settings', t('nav.settings'), '/admin')] : []),
    ...(props.team.role === 'lead' ? [{ ...page('team-settings', t('nav.teamSettings'), `/admin/t/${props.team.id}`, moduleOf('/admin')), keywords: t('palette.teamKeywords') }] : []),
    { ...page('data', t('nav.data'), '/data'), keywords: t('palette.dataKeywords') },
    page('files', t('nav.files'), '/files'),
    page('security', t('nav.security'), '/security'),
    page('connect', t('nav.connect'), '/connect'),
  ];
  // The person's conversations whose title or first question has the words: asked as they type.
  const [talks, setTalks] = useState<PaletteItem[]>([]);
  const words = q.trim();
  useEffect(() => {
    if (!props.assistant || words.length < 2) {
      setTalks([]);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      chat.list({ q: words, limit: 5 }, controller.signal).then(
        (r) =>
          setTalks(
            r.conversations.map((c) => ({
              key: `c:${c.id}`,
              label: c.title,
              hint: c.dashboard ?? undefined,
              icon: MessageSquare,
              hue: 'var(--hue-create)',
              href: conversationHref(c),
            })),
          ),
        () => undefined,
      );
    }, 200);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [words, props.assistant]);
  const recent = recentDashboards(props.team.id);
  const dashboards: PaletteItem[] = props.library
    .filter((d) => !needle || norm(`${d.title} ${d.area?.name ?? ''} ${d.owner}`).includes(needle))
    .sort((a, b) => {
      const ra = recent.findIndex((r) => r.name === a.name);
      const rb = recent.findIndex((r) => r.name === b.name);
      if (ra !== rb) return (ra === -1 ? 99 : ra) - (rb === -1 ? 99 : rb);
      return b.updated_at.localeCompare(a.updated_at);
    })
    .slice(0, needle ? 12 : 6)
    .map((d) => ({
      key: `d:${d.name}`,
      label: d.title,
      hint: [d.area?.name, d.published ? null : t('home.card.draft')].filter(Boolean).join(' · '),
      icon: LayoutDashboard,
      hue: 'var(--hue-dashboard)',
      href: `/d/${encodeURIComponent(d.name)}${d.published ? '' : '?version=draft'}`,
    }));
  const shownPages = pages.filter((p) => p.key === 'ask' || !needle || norm(`${p.label} ${p.keywords ?? ''}`).includes(needle));
  const items = [...dashboards, ...talks, ...shownPages];
  const current = Math.min(at, Math.max(items.length - 1, 0));

  const go = useCallback(
    (item: PaletteItem | undefined) => {
      if (!item) return;
      onClose();
      navigate(item.href, props.newTab ? { tab: 'focus' } : undefined);
    },
    [onClose, props.newTab],
  );

  useEffect(() => {
    list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [current]);

  const onKey = (e: ReactKeyboardEvent) => {
    if (e.key === 'Escape') onClose();
    else if (e.key === 'ArrowDown') setAt((current + 1) % Math.max(items.length, 1));
    else if (e.key === 'ArrowUp') setAt((current - 1 + items.length) % Math.max(items.length, 1));
    else if (e.key === 'Enter') go(items[current]);
    else return;
    e.preventDefault();
  };

  const row = (item: PaletteItem, index: number) => (
    <li
      key={item.key}
      id={`pal-${index}`}
      role="option"
      aria-selected={index === current}
      className="palette-item"
      onMouseMove={() => setAt(index)}
      onClick={() => go(item)}
    >
      <span className="palette-ico" style={hueStyle(item.hue)} aria-hidden="true">
        <Icon icon={item.icon} />
      </span>
      <span className="ellipsis">{item.label}</span>
      {item.hint && <span className="palette-hint ellipsis">{item.hint}</span>}
    </li>
  );

  return (
    <div className="palette-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="palette" role="dialog" aria-modal="true" aria-label={t('palette.title')} onKeyDown={onKey} ref={box}>
        <div className="palette-input">
          <Icon icon={Search} />
          <input
            data-autofocus
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setAt(0);
            }}
            placeholder={props.newTab ? t('palette.placeholderTab') : t('palette.placeholder')}
            aria-label={props.newTab ? t('palette.placeholderTab') : t('palette.placeholder')}
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={items.length ? `pal-${current}` : undefined}
          />
          <span className="kbd">Esc</span>
        </div>
        <ul className="palette-list" id="palette-list" role="listbox" ref={list}>
          {dashboards.length > 0 && (
            <li className="palette-group" role="presentation">
              {needle ? t('palette.dashboards') : t('palette.recent')}
            </li>
          )}
          {dashboards.map((d, i) => row(d, i))}
          {talks.length > 0 && (
            <li className="palette-group" role="presentation">
              {t('palette.conversations')}
            </li>
          )}
          {talks.map((c, i) => row(c, dashboards.length + i))}
          {shownPages.length > 0 && (
            <li className="palette-group" role="presentation">
              {t('palette.pages')}
            </li>
          )}
          {shownPages.map((p, i) => row(p, dashboards.length + talks.length + i))}
          {items.length === 0 && (
            <li className="palette-empty" role="presentation">
              <Icon icon={Clock} />
              {t('palette.none', { query: q.trim() })}
            </li>
          )}
        </ul>
      </div>
    </div>
  );
}
