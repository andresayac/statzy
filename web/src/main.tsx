import '@fontsource-variable/geist/index.css';
import '@fontsource-variable/geist-mono/index.css';
import '@fontsource/space-grotesk/500.css';
import '@fontsource/space-grotesk/600.css';
import './styles.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App, preloadPage, type FirstMe } from './App';
import { account, api } from './api';
import { chooseLanguage, loadLanguage, setLanguage, toLanguage } from './i18n';
import { sizeSelects } from './selectWidth';
import { watchStrips } from './stripFades';
import { forgetStoredWork } from './shell';
import { applyStoredTheme } from './theme';
import { ConfirmHost, PageErrorBoundary } from './ui';

// The theme goes on the page before anything is drawn: a dark page never flashes white.
applyStoredTheme();
forgetStoredWork(false);
// Selects keep the width of their longest option, as the browser's own do.
sizeSelects();
watchStrips();

const root = createRoot(document.getElementById('root')!);

// Who is signed in is asked at once, together with the installation's options: neither waits for the other.
const firstMe: Promise<FirstMe> = api.me().then(
  (me) => ({ me }),
  (error: unknown) => ({ error }),
);

// Each page is a file of its own: the one at this address starts loading now, while the rest is asked.
preloadPage(location.pathname);

/**
 * The language the person keeps with their account, else the installation's,
 * decides the default, so both are read before the first paint, and so is
 * that language's text (English is already here). If it cannot be loaded,
 * the app starts in English.
 */
async function start(installationLocale: string | null, accountLanguage: string | null) {
  // A page embedded in another site may be asked for a language (?lang=es), whatever this browser chose.
  const asked = location.pathname.startsWith('/embed/') ? toLanguage(new URLSearchParams(location.search).get('lang')) : null;
  const language = asked ?? chooseLanguage(installationLocale, accountLanguage);
  try {
    await loadLanguage(language);
    setLanguage(language);
  } catch {
    setLanguage('en');
  }
  root.render(
    <StrictMode>
      {/* Anything a page does not catch ends here, with a way out, instead of a blank window. */}
      <PageErrorBoundary resetKey="app">
        <App first={firstMe} />
        <ConfirmHost />
      </PageErrorBoundary>
    </StrictMode>,
  );
}

void Promise.all([account.options().catch(() => null), firstMe]).then(([o, first]) => start(o?.locale ?? null, 'me' in first ? (first.me.user.language ?? null) : null));
