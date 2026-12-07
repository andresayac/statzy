import { useEffect, useLayoutEffect, useState } from 'react';

export type ThemeChoice = 'system' | 'light' | 'dark';
const KEY = 'theme';
const DARK = '(prefers-color-scheme: dark)';
/** The frame's colour (--frame in styles.css), for the phone's browser bar. */
const THEME_COLORS = { light: '#f6f7f9', dark: '#101216' };

function readChoice(): ThemeChoice {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system';
  }
}

const resolve = (choice: ThemeChoice, systemDark: boolean): 'light' | 'dark' => (choice === 'system' ? (systemDark ? 'dark' : 'light') : choice);

/** A page embedded in another site may be asked for a theme (?theme=light or dark), whatever this browser chose. */
function askedTheme(): 'light' | 'dark' | null {
  if (!location.pathname.startsWith('/embed/')) return null;
  const v = new URLSearchParams(location.search).get('theme');
  return v === 'light' || v === 'dark' ? v : null;
}

/**
 * Puts the theme on the page. web/public/theme.js, loaded in the page's head, does the same before the app's
 * script runs, so a dark page never flashes white while the app loads: keep the two rules alike.
 */
export function applyStoredTheme() {
  document.documentElement.dataset['theme'] = askedTheme() ?? resolve(readChoice(), matchMedia(DARK).matches);
}

/** The chosen theme (system, light or dark) and the one actually shown. */
export function useTheme() {
  const [choice, setChoice] = useState<ThemeChoice>(readChoice);
  const [systemDark, setSystemDark] = useState(() => matchMedia(DARK).matches);

  useEffect(() => {
    const mq = matchMedia(DARK);
    const update = () => setSystemDark(mq.matches);
    mq.addEventListener('change', update);
    // A theme chosen in another tab of this app applies here too.
    const onStorage = (e: StorageEvent) => {
      if (e.key === KEY || e.key === null) setChoice(readChoice());
    };
    window.addEventListener('storage', onStorage);
    return () => {
      mq.removeEventListener('change', update);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const [asked] = useState(askedTheme);
  const resolved = asked ?? resolve(choice, systemDark);

  // Before the browser paints the change.
  useLayoutEffect(() => {
    document.documentElement.dataset['theme'] = resolved;
    // The phone's browser bar takes the frame's colour.
    document.querySelector('meta[name="theme-color"]:not([media])')?.setAttribute('content', resolved === 'dark' ? THEME_COLORS.dark : THEME_COLORS.light);
  }, [resolved]);

  const set = (next: ThemeChoice) => {
    setChoice(next);
    try {
      if (next === 'system') localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, next);
    } catch {
      // Storage blocked: the choice lasts for this visit.
    }
  };

  return { choice, resolved, set };
}
