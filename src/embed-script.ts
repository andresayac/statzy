/**
 * The embed script (/embed.js): what a site loads to show a dashboard of an embedding link, in one call instead of
 * a frame and hand-written message code. Statzy.embed(element, { url, jwt?, filters?, theme?, lang?, title?,
 * showFilters?, height?, label?, onReady?, onHeight?, onFilters? }) puts the frame in the element, fits its height
 * as it changes, tells the site when the page is ready and what the viewer filters, and returns { element,
 * setFilters(values), reload(), destroy() }. A view's signed token keeps fixing its filters: the page refuses to
 * change those. Plain JavaScript, no dependency, sent as it is.
 */
export const EMBED_SCRIPT = `(function () {
  'use strict';
  var S = (window.Statzy = window.Statzy || {});
  S.embed = function (target, o) {
    o = o || {};
    var el = typeof target === 'string' ? document.querySelector(target) : target;
    if (!el) throw new Error('Statzy.embed: there is no element ' + target);
    if (!o.url) throw new Error('Statzy.embed: give the url of an embedding link');
    var url = new URL(o.url, location.href);
    var filters = o.filters || {};
    Object.keys(filters).forEach(function (k) {
      var v = filters[k];
      url.searchParams.delete(k);
      if (Array.isArray(v)) v.forEach(function (x) { url.searchParams.append(k, String(x)); });
      else if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    });
    if (o.theme) url.searchParams.set('theme', o.theme);
    if (o.lang) url.searchParams.set('lang', o.lang);
    if (o.title === false) url.searchParams.set('title', '0');
    if (o.showFilters === false) url.searchParams.set('filters', '0');
    var frame = document.createElement('iframe');
    frame.src = url.toString() + (o.jwt ? '#jwt=' + encodeURIComponent(o.jwt) : '');
    frame.title = o.label || 'Dashboard';
    frame.setAttribute('loading', 'lazy');
    frame.style.width = '100%';
    frame.style.border = '0';
    frame.style.display = 'block';
    frame.style.height = (o.height || 600) + 'px';
    el.appendChild(frame);
    var call = function (fn, value) {
      if (typeof fn === 'function') {
        try { fn(value); } catch (err) { setTimeout(function () { throw err; }); }
      }
    };
    var listen = function (e) {
      if (e.source !== frame.contentWindow || e.origin !== url.origin || !e.data || typeof e.data.type !== 'string') return;
      var d = e.data;
      if (d.type === 'pt-embed-height' && typeof d.height === 'number') {
        frame.style.height = d.height + 'px';
        call(o.onHeight, d.height);
      } else if (d.type === 'pt-embed-ready') call(o.onReady, { filters: d.filters || {} });
      else if (d.type === 'pt-embed-filters') call(o.onFilters, d.filters || {});
    };
    addEventListener('message', listen);
    return {
      element: frame,
      setFilters: function (values) {
        if (frame.contentWindow) frame.contentWindow.postMessage({ type: 'pt-embed-set-filters', filters: values || {} }, url.origin);
      },
      reload: function () {
        var src = frame.src;
        frame.src = 'about:blank';
        frame.src = src;
      },
      destroy: function () {
        removeEventListener('message', listen);
        if (frame.parentNode) frame.parentNode.removeChild(frame);
      },
    };
  };
})();
`;
