/* global document, location, localStorage, matchMedia, URLSearchParams */
// Puts the theme on the page before anything is drawn, so a dark page never flashes white while the app loads.
// The same rule as applyStoredTheme in web/src/theme.ts: a page embedded in another site may ask for a theme
// (?theme=light or dark); otherwise the person's choice in this browser, else the system's.
(function () {
  var asked = null;
  if (location.pathname.indexOf('/embed/') === 0) {
    var v = new URLSearchParams(location.search).get('theme');
    if (v === 'light' || v === 'dark') asked = v;
  }
  var stored = null;
  try {
    stored = localStorage.getItem('theme');
  } catch (e) {
    // Storage blocked: the system's theme.
  }
  var dark = stored === 'dark' || (stored !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = asked || (dark ? 'dark' : 'light');
})();
